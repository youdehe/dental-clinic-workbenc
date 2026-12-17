import 'fake-indexeddb/auto';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { db } from '@/data/db';
import { ensureSeedData } from './seed';
import { DEFAULT_CONSENT_TEMPLATES } from './defaultConsentTemplates';
import type { ConsentTemplate } from '@/domain/types';

function legacyDraft(defaultKey: string, patch: Partial<ConsentTemplate> = {}): ConsentTemplate {
  return {
    id: `test-${defaultKey}-${Math.random()}`, tenantId: 't', clinicId: 'c',
    createdAt: '2026-12-15T00:00:00.000Z', updatedAt: '2026-12-15T00:00:00.000Z', syncVersion: 1,
    defaultKey, name: '旧草稿', category: '其他', version: '1.0', content: 'OCR 错字旧正文',
    active: false, reviewStatus: 'DRAFT', recognitionMethod: 'OCR', ...patch,
  };
}

beforeEach(async () => {
  await db.open();
  await Promise.all(db.tables.map((table) => table.clear()));
  await db.meta.put({ key: 'consent.defaults.seeded.20261215', value: 'already-seeded' });
});

afterAll(async () => {
  await db.close();
  await db.delete();
});

describe('2026-12-16 同意书原图校订版', () => {
  it('22 份模板键值唯一，26 个来源页完整且无原机构品牌/OCR 噪声', () => {
    expect(DEFAULT_CONSENT_TEMPLATES).toHaveLength(22);
    expect(new Set(DEFAULT_CONSENT_TEMPLATES.map((item) => item.defaultKey)).size).toBe(22);
    const pages = DEFAULT_CONSENT_TEMPLATES.flatMap((item) => item.sourcePages ?? []).sort((a, b) => a - b);
    expect(pages).toEqual(Array.from({ length: 26 }, (_, index) => index + 1));
    const all = DEFAULT_CONSENT_TEMPLATES.map((item) => `${item.name}\n${item.content}`).join('\n');
    expect(all).not.toMatch(/牙世佳|YA SHI JI|Mouth cavity|病例编8|正了治疗|653%|953以上|6036/);
    expect(all).not.toContain('16岁以下儿童及孕妇不能接受治疗');
    expect(all).not.toContain('所交诊疗费不予退返');
    expect(all).not.toContain('将扣除总费用的50%');
    expect(all).not.toContain('我同意将我的病历资料');
    // 患者文书正文不得残留内部编辑说明或审核提示。
    expect(all).not.toMatch(/本模板|原文件第|补全草稿|须由门诊临床负责人|不能笼统表述/);
    expect(DEFAULT_CONSENT_TEMPLATES.find((item) => item.sortPage === 24)?.name).toBe('笑气-氧气吸入镇静牙科治疗知情同意书');
  });

  it('每个分类各有一份默认同意书，作为开单时的默认选项', () => {
    const byCategory = new Map<string, number>();
    for (const item of DEFAULT_CONSENT_TEMPLATES.filter((entry) => entry.categoryDefault)) {
      byCategory.set(item.category, (byCategory.get(item.category) ?? 0) + 1);
    }
    const categories = new Set(DEFAULT_CONSENT_TEMPLATES.map((item) => item.category));
    expect([...byCategory.keys()].sort()).toEqual([...categories].sort());
    expect([...byCategory.values()].every((count) => count === 1)).toBe(true);
  });

  it('除质保协议外均包含风险、替代方案、知情选择和独立科研授权', () => {
    for (const item of DEFAULT_CONSENT_TEMPLATES.filter((entry) => entry.defaultKey !== 'source-pdf-20261215-11')) {
      expect(item.content).toContain('替代方案');
      expect(item.content).toContain('患者知情选择');
      expect(item.content).toContain('教学科研资料使用授权（自愿选择，不影响本次诊疗）');
      expect(item.active).toBe(false);
      expect(item.reviewStatus).toBe('DRAFT');
    }
  });

  it('全新安装直接写入校订版，不重复升级或生成同意书同步任务', async () => {
    await db.meta.delete('consent.defaults.seeded.20261215');

    await ensureSeedData();
    const saved = await db.consentTemplates.toArray();
    expect(saved).toHaveLength(22);
    expect(saved.every((item) => item.syncVersion === 1 && !item.active && item.reviewStatus === 'DRAFT')).toBe(true);
    expect(await db.meta.get('consent.defaults.corrected.20261216')).toBeDefined();
    expect(await db.outbox.where('entityType').equals('ConsentTemplate').count()).toBe(0);

    await ensureSeedData();
    expect((await db.consentTemplates.toArray()).every((item) => item.syncVersion === 1)).toBe(true);
    expect(await db.outbox.where('entityType').equals('ConsentTemplate').count()).toBe(0);
  });

  it('仅清理含内部编辑说明的系统草稿，门诊改动与已复核文本不受影响', async () => {
    await db.meta.put({ key: 'consent.defaults.corrected.20261216', value: 'done' });
    const key = 'source-pdf-20261215-03';
    const corrected = DEFAULT_CONSENT_TEMPLATES.find((item) => item.defaultKey === key)!;
    const withEditorialNote = legacyDraft(key, {
      syncVersion: 2, content: `原文件第 8—9 页未提供完整治疗条款，以下为通用根管治疗告知补全草稿。\n${corrected.content}`,
    });
    const clinicEdited = legacyDraft(key, { syncVersion: 3, content: '门诊自己改过的正文，未复核。' });
    const reviewed = legacyDraft(key, {
      syncVersion: 2, reviewStatus: 'REVIEWED', content: '原文件第 8—9 页说明已复核过的文本',
    });
    await db.consentTemplates.bulkPut([withEditorialNote, clinicEdited, reviewed]);

    await ensureSeedData();
    expect((await db.consentTemplates.get(withEditorialNote.id))?.content).toBe(corrected.content);
    expect((await db.consentTemplates.get(clinicEdited.id))?.content).toBe('门诊自己改过的正文，未复核。');
    expect((await db.consentTemplates.get(reviewed.id))?.content).toBe('原文件第 8—9 页说明已复核过的文本');
    expect(await db.outbox.where('entityType').equals('ConsentTemplate').count()).toBe(1);

    await ensureSeedData();
    expect(await db.outbox.where('entityType').equals('ConsentTemplate').count()).toBe(1);
  });

  it('仅升级未编辑未启用的原始草稿，保留用户修改和已启用版本且不重复升级', async () => {
    const key = 'source-pdf-20261215-01';
    const corrected = DEFAULT_CONSENT_TEMPLATES.find((item) => item.defaultKey === key)!;
    const untouched = legacyDraft(key);
    const edited = legacyDraft('source-pdf-20261215-02', { syncVersion: 2, content: '门诊自行修改内容' });
    const active = legacyDraft('source-pdf-20261215-03', { active: true, reviewStatus: 'REVIEWED', content: '门诊已启用内容' });
    await db.consentTemplates.bulkPut([untouched, edited, active]);

    await ensureSeedData();
    expect(await db.consentTemplates.get(untouched.id)).toMatchObject({
      name: corrected.name, content: corrected.content, syncVersion: 2, active: false, reviewStatus: 'DRAFT',
    });
    expect(await db.consentTemplates.get(edited.id)).toMatchObject({ content: '门诊自行修改内容', syncVersion: 2 });
    expect(await db.consentTemplates.get(active.id)).toMatchObject({ content: '门诊已启用内容', syncVersion: 1 });
    expect(await db.outbox.where('entityType').equals('ConsentTemplate').count()).toBe(1);

    await ensureSeedData();
    expect((await db.consentTemplates.get(untouched.id))?.syncVersion).toBe(2);
    expect(await db.outbox.where('entityType').equals('ConsentTemplate').count()).toBe(1);
  });
});
