import 'fake-indexeddb/auto';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { db } from '@/data/db';
import type { RecordTemplate, User } from '@/domain/types';
import { RECORD_FIELD_KEYS } from './recordSettingsService';
import {
  compareTemplateRows, executeTemplateImport, parseTemplateImportFile,
  summarizeTemplateImport, type ParsedTemplateRow, type TemplateComparisonRow,
} from './recordTemplateImportService';

const actor: User = {
  id: 'u-template-import', tenantId: 't', clinicId: 'c', createdAt: '', updatedAt: '', syncVersion: 1,
  name: '导入测试管理员', role: 'ADMIN', title: '管理员', active: true, initials: '导', color: '#0c8f80',
};

function template(id: string, name: string, category: string, patch: Partial<RecordTemplate> = {}): RecordTemplate {
  return {
    id, tenantId: 't', clinicId: 'c', createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z', syncVersion: 2, name, category, active: true, sortOrder: 1,
    ...patch,
  };
}

function row(rowNumber: number, name: string, category: string, values: Partial<Record<string, string>> = {}): ParsedTemplateRow {
  const empty = Object.fromEntries(RECORD_FIELD_KEYS.map((key) => [key, ''])) as ParsedTemplateRow['values'];
  return {
    rowNumber, name, category, active: true,
    values: { ...empty, ...values },
    providedFields: RECORD_FIELD_KEYS.filter((key) => values[key] !== undefined),
    errors: [],
  };
}

beforeEach(async () => {
  await db.open();
  await Promise.all(db.tables.map((table) => table.clear()));
  await db.users.put(actor);
});

afterAll(async () => {
  await db.close();
  await db.delete();
});

describe('recordTemplateImportService', () => {
  it('识别同名差异、完全一致、新模板和同内容重复', () => {
    const existing = [
      template('t1', '根管复诊', '牙体牙髓病学', { chiefComplaint: '原主诉', orders: '原医嘱' }),
      template('t2', '一致模板', '口腔内科', { diagnosis: '定期复查' }),
      template('t3', '同内容模板', '修复科', { diagnosis: '牙列缺损' }),
    ];
    const compared = compareTemplateRows([
      row(2, '根管复诊', '牙体牙髓病学', { chiefComplaint: '新主诉', orders: '原医嘱' }),
      row(3, '一致模板', '口腔内科', { diagnosis: '定期复查' }),
      row(4, '全新模板', '外科', { diagnosis: '残根' }),
      row(5, '外部名称不同', '其他', { diagnosis: '牙列缺损' }),
    ], existing);

    expect(compared[0].status).toBe('different');
    expect(compared[0].fieldDiffs.find((item) => item.field === 'chiefComplaint')?.changed).toBe(true);
    expect(compared[0].fieldDiffs.find((item) => item.field === 'orders')?.changed).toBe(false);
    expect(compared[1].status).toBe('identical');
    expect(compared[2].status).toBe('new');
    expect(compared[3].existingId).toBe('t3');

    const summary = summarizeTemplateImport(compared);
    expect(summary.newCount).toBe(1);
    expect(summary.differentCount).toBe(1);
    expect(summary.identicalCount).toBe(2);
  });

  it('覆盖保留原 ID，仅补空字段保留已有正文，create 始终新增', async () => {
    await db.recordTemplates.bulkPut([
      template('t1', '根管复诊', '牙体牙髓病学', { chiefComplaint: '原主诉', orders: '' }),
      template('t2', '修复模板', '修复科', { chiefComplaint: '保留我' }),
    ]);
    const existing = await db.recordTemplates.toArray();
    const base = compareTemplateRows([
      row(2, '根管复诊', '牙体牙髓病学', { chiefComplaint: '覆盖后的主诉', orders: '新医嘱' }),
      row(3, '修复模板', '修复科', { chiefComplaint: '不应覆盖', orders: '补上的医嘱' }),
      row(4, '根管复诊-另存', '牙体牙髓病学', { chiefComplaint: '另存的新模板' }),
    ], existing);

    base[0].action = 'overwrite';
    base[1].action = 'fill-empty';
    base[2].action = 'create';
    const result = await executeTemplateImport(base, actor.id);
    expect(result.created).toBe(1);
    expect(result.updated).toBe(2);

    const overwritten = await db.recordTemplates.get('t1');
    expect(overwritten?.chiefComplaint).toBe('覆盖后的主诉');
    expect(overwritten?.orders).toBe('新医嘱');
    expect(overwritten?.syncVersion).toBe(3);

    const filled = await db.recordTemplates.get('t2');
    expect(filled?.chiefComplaint).toBe('保留我');
    expect(filled?.orders).toBe('补上的医嘱');

    const created = await db.recordTemplates.filter((item) => item.name === '根管复诊-另存').first();
    expect(created?.chiefComplaint).toBe('另存的新模板');
  });

  it('文件内同分类同名重复行被标记错误且不会写入', async () => {
    const compared = compareTemplateRows([
      row(2, '重复', '外科', { diagnosis: '残根' }),
      row(3, '重复', '外科', { diagnosis: '残根' }),
    ], []);
    expect(compared[0].status).toBe('invalid');
    expect(compared[1].status).toBe('invalid');
    expect(compared[1].errors.join()).toContain('文件内');
    await expect(executeTemplateImport(compared, actor.id)).rejects.toThrow('请至少选择');
    expect(await db.recordTemplates.count()).toBe(0);
  });

  it('解析 CSV 的常见中文列名、状态和多行文本', async () => {
    const csv = '\uFEFF模板名称,模板类型,状态,主诉,诊断,医嘱\n外部模板,口腔外科,启用,牙痛,残根,拔牙后注意事项\n';
    const file = new File([csv], 'templates.csv', { type: 'text/csv' });
    const parsed = await parseTemplateImportFile(file);
    expect(parsed.rows).toHaveLength(1);
    expect(parsed.rows[0]).toMatchObject({ name: '外部模板', category: '口腔外科', active: true });
    expect(parsed.rows[0].values).toMatchObject({ chiefComplaint: '牙痛', diagnosis: '残根', orders: '拔牙后注意事项' });
    expect(parsed.rows[0].errors).toEqual([]);
  });

  it('名称全角半角括号和空格差异不影响同名匹配', () => {
    const existing = [template('t1', '根管治疗-开髓引流（急诊）', '牙体牙髓病学', { diagnosis: '牙髓炎' })];
    const compared = compareTemplateRows([
      row(2, '根管治疗-开髓引流(急诊)', '牙体牙髓病学', { diagnosis: '根尖周炎' }),
    ], existing);
    expect(compared[0].status).toBe('different');
    expect(compared[0].existingId).toBe('t1');
  });

  it('文件未提供的病历字段列不会被视为清空或差异', async () => {
    const existing = [template('t1', '根管复诊', '牙体牙髓病学', { chiefComplaint: '保留主诉', orders: '保留医嘱' })];
    await db.recordTemplates.bulkPut(existing);
    const [compared] = compareTemplateRows([
      row(2, '根管复诊', '牙体牙髓病学', { chiefComplaint: '新主诉' }),
    ], existing);
    expect(compared.status).toBe('different');
    expect(compared.fieldDiffs.find((item) => item.field === 'orders')?.changed).toBe(false);

    compared.action = 'overwrite';
    await executeTemplateImport([compared], actor.id);
    const saved = await db.recordTemplates.get('t1');
    expect(saved?.chiefComplaint).toBe('新主诉');
    expect(saved?.orders).toBe('保留医嘱');
  });
});
