import 'fake-indexeddb/auto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CLINIC_ID, TENANT_ID, db } from '@/data/db';
import { nowIso } from './id';
import { analyzeImport, commitImport, detectImportEntity, parseCsv } from './importService';

const ACTOR = 'test-user-import';

beforeAll(async () => {
  const timestamp = nowIso();
  await db.users.put({
    id: ACTOR, tenantId: TENANT_ID, clinicId: CLINIC_ID, createdAt: timestamp, updatedAt: timestamp,
    syncVersion: 1, name: '测试医生', role: 'DENTIST', title: '医师', active: true, initials: '测', color: '#000000',
  });
  await db.clinics.put({
    id: CLINIC_ID, tenantId: TENANT_ID, clinicId: CLINIC_ID, createdAt: timestamp, updatedAt: timestamp,
    syncVersion: 1, name: '测试门诊', code: 'TEST-001',
    periodontalThresholds: { attentionPpd: 4, deepPpd: 6, stableChangeMm: 1 },
  });
});

afterAll(async () => {
  await db.delete();
});

describe('CSV 解析', () => {
  it('支持 BOM、引号内的逗号与换行', () => {
    const rows = parseCsv('\uFEFF门诊编号,姓名,备注\r\nA1,"张三","含,逗号"\r\nA2,李四,"两行\n文本"\r\n');
    expect(rows).toHaveLength(3);
    expect(rows[1]).toEqual(['A1', '张三', '含,逗号']);
    expect(rows[2][2]).toBe('两行\n文本');
  });
});

describe('文件类型自动识别', () => {
  it('按表头识别各类文件，无法识别时返回 null', () => {
    expect(detectImportEntity('门诊编号,姓名,性别\nA1,张三,男\n')).toBe('PATIENT');
    expect(detectImportEntity('门诊编号,就诊时间,医生\nA1,2025-01-01 09:00,林医生\n')).toBe('ENCOUNTER');
    expect(detectImportEntity('门诊编号,就诊日期,主诉\nA1,2025-01-01,牙痛\n')).toBe('MEDICAL_RECORD');
    expect(detectImportEntity('日期,类型,金额（元）,摘要\n2025-01-01,收入,100,洁牙\n')).toBe('FINANCE');
    expect(detectImportEntity('门诊编号,计划日期\nA1,2025-02-01\n')).toBe('FOLLOW_UP');
    expect(detectImportEntity('物资编号,物资名称,单位\nS1,手套,盒\n')).toBe('INVENTORY');
    expect(detectImportEntity('加工厂名称,联系人\n示例加工厂,王师傅\n')).toBe('LAB_FACTORY');
    expect(detectImportEntity('随便,两列\n1,2\n')).toBeNull();
  });
});

describe('患者导入', () => {
  const csv = '门诊编号,姓名,性别,出生日期,手机号\nIMP-0001,导入甲,男,1990-02-03,13900000001\nIMP-0002,导入乙,女,,13900000002\n';

  it('预览识别可新增行并写入，第二遍自动跳过', async () => {
    const preview = await analyzeImport('PATIENT', csv, 'patients.csv');
    expect(preview.headerErrors).toEqual([]);
    expect(preview.rows.map((row) => row.status)).toEqual(['NEW', 'NEW']);
    expect(preview.rows[0].label).toBe('导入甲（IMP-0001）');

    const result = await commitImport(preview, ACTOR);
    expect(result.created).toBe(2);
    expect(result.failed).toEqual([]);
    const patients = await db.patients.toArray();
    expect(patients.map((patient) => patient.name).sort()).toEqual(['导入乙', '导入甲']);
    expect(patients.find((patient) => patient.name === '导入甲')?.birthDate).toBe('1990-02-03');

    const again = await analyzeImport('PATIENT', csv, 'patients.csv');
    expect(again.rows.every((row) => row.status === 'SKIP')).toBe(true);
  });

  it('缺少必填列时给出表头错误', async () => {
    const preview = await analyzeImport('PATIENT', '姓名,性别\n无编号,男\n', 'bad.csv');
    expect(preview.headerErrors).toContain('缺少必填列「门诊编号」。');
  });
});

describe('库房物资导入', () => {
  it('写入期初库存并跳过重复编号', async () => {
    const csv = '物资编号,物资名称,分类,单位,期初库存,低库存阈值,批号管理\nIMP-SKU-1,导入耗材,一次性耗材,盒,12,5,是\n';
    const preview = await analyzeImport('INVENTORY', csv, 'inventory.csv');
    expect(preview.rows[0].status).toBe('NEW');
    const result = await commitImport(preview, ACTOR);
    expect(result.created).toBe(1);
    const item = await db.inventoryItems.where('sku').equals('IMP-SKU-1').first();
    expect(item?.stock).toBe(12);
    expect(item?.trackBatch).toBe(true);

    const duplicate = await analyzeImport('INVENTORY', csv, 'inventory.csv');
    expect(duplicate.rows[0].status).toBe('SKIP');
  });
});

describe('病历记录导入', () => {
  it('按门诊编号与就诊日期写入同日就诊病历', async () => {
    await db.patients.put({
      id: 'patient-record-1', tenantId: TENANT_ID, clinicId: CLINIC_ID, createdAt: nowIso(), updatedAt: nowIso(),
      syncVersion: 1, chartNo: 'IMP-REC-1', name: '病历测试', gender: 'UNKNOWN', tags: [],
      status: 'ACTIVE', primaryDentistId: ACTOR,
    });
    const encounterCsv = '门诊编号,就诊时间,医生,就诊类型,状态\nIMP-REC-1,2025-03-01 10:00,测试医生,复诊,已完成\n';
    const encounterPreview = await analyzeImport('ENCOUNTER', encounterCsv, 'encounters.csv');
    expect(encounterPreview.rows[0].status).toBe('NEW');
    await commitImport(encounterPreview, ACTOR);

    const recordCsv = '门诊编号,就诊日期,医生,主诉,诊断,治疗计划\nIMP-REC-1,2025-03-01,测试医生,右下后牙痛,慢性牙髓炎,根管治疗\n';
    const recordPreview = await analyzeImport('MEDICAL_RECORD', recordCsv, 'records.csv');
    expect(recordPreview.rows[0].status).toBe('NEW');
    const result = await commitImport(recordPreview, ACTOR);
    expect(result.created).toBe(1);
    const encounters = await db.encounters.where('patientId').equals('patient-record-1').toArray();
    expect(encounters).toHaveLength(1);
    expect(encounters[0].chiefComplaint).toBe('右下后牙痛');
    expect(encounters[0].diagnosis).toBe('慢性牙髓炎');
  });
});
