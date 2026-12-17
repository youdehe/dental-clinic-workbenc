import 'fake-indexeddb/auto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { db } from '@/data/db';
import type { ClinicalAsset, Encounter, Patient } from '@/domain/types';
import { nowIso } from './id';
import { loadCasePresentation } from './casePresentationService';
import {
  buildCaseDeck, caseDeckFileName, findCaseDeckCandidates, maskPatientName, setDeckAnonymize,
} from './caseDeckService';

const time = nowIso();

function patient(id: string, patch: Partial<Patient> = {}): Patient {
  return {
    id, tenantId: 't', clinicId: 'c', createdAt: time, updatedAt: time, syncVersion: 1,
    name: '李文华', chartNo: 'CASE-100', gender: 'FEMALE', birthDate: '1990-05-06', tags: [], status: 'ACTIVE',
    ...patch,
  };
}

function encounter(id: string, patientId: string, scheduledAt: string, patch: Partial<Encounter> = {}): Encounter {
  return {
    id, tenantId: 't', clinicId: 'c', createdAt: time, updatedAt: time, syncVersion: 1,
    patientId, dentistId: 'u-1', scheduledAt, status: 'COMPLETED', visitType: 'FOLLOW_UP',
    ...patch,
  };
}

function asset(id: string, patientId: string, examinedAt: string, patch: Partial<ClinicalAsset> = {}): ClinicalAsset {
  return {
    id, tenantId: 't', clinicId: 'c', createdAt: time, updatedAt: time, syncVersion: 1,
    patientId, category: 'INTRAORAL_CAMERA', title: id, examinedAt, status: 'READY',
    fileName: `${id}.jpg`, mimeType: 'image/jpeg', size: 100, sha256: id, blobId: `blob-${id}`, ...patch,
  };
}

const fullAccess = { encounters: true, assets: true, followUps: true, labOrders: true };

beforeAll(async () => { await db.open(); });
beforeEach(async () => {
  await db.patients.bulkPut([
    patient('p-ortho', { tags: ['正畸'] }),
    patient('p-implant', { id: 'p-implant', name: '王建国', chartNo: 'CASE-200' }),
  ]);
  await db.encounters.bulkPut([
    encounter('e1', 'p-ortho', '2026-01-05T09:00', {
      chiefComplaint: '牙列拥挤要求矫治', diagnosis: '安氏II类错颌畸形', treatment: '粘接固定矫治器', treatmentTags: ['正畸复诊'],
    }),
    encounter('e2', 'p-ortho', '2026-03-20T09:00', {
      diagnosis: '安氏II类错颌畸形', treatment: '更换弓丝加力', treatmentPlan: '全口固定矫治 24 个月', treatmentTags: ['正畸复诊'],
    }),
    encounter('e3', 'p-implant', '2026-02-10T09:00', {
      chiefComplaint: '右下后牙缺失', diagnosis: '46 缺失', treatment: '种植体植入', treatmentTags: ['种植'],
    }),
  ]);
  await db.assets.bulkPut([
    asset('a-before', 'p-ortho', '2026-01-05'),
    asset('a-after', 'p-ortho', '2026-03-20'),
    asset('a-scan', 'p-ortho', '2026-03-20', { category: 'SCAN', mimeType: 'application/octet-stream', fileName: 'scan.stl' }),
  ]);
});
afterEach(async () => { await Promise.all(db.tables.map((table) => table.clear())); });
afterAll(async () => { await db.close(); await db.delete(); });

describe('case deck candidate search', () => {
  it('按正畸主题检索时优先返回病历中记录矫治的患者', async () => {
    const rows = await findCaseDeckCandidates({ topicId: 'ortho', access: { encounters: true, assets: true } });
    expect(rows[0].patient.id).toBe('p-ortho');
    expect(rows[0].matchKeywords.length).toBeGreaterThan(0);
    expect(rows[0].matchKeywords.some((keyword) => ['正畸', '矫治'].includes(keyword))).toBe(true);
    expect(rows[0].recordCount).toBe(2);
    expect(rows.every((row) => row.patient.id !== 'p-implant')).toBe(true);
  });

  it('关键词筛选支持患者姓名，也支持空主题返回全部有记录的病例', async () => {
    const byName = await findCaseDeckCandidates({ topicId: 'general', keyword: '王建国', access: { encounters: true, assets: true } });
    expect(byName.map((row) => row.patient.id)).toEqual(['p-implant']);
    const all = await findCaseDeckCandidates({ topicId: 'general', access: { encounters: true, assets: true } });
    expect(all).toHaveLength(2);
  });
});

describe('case deck model', () => {
  it('脱敏后不出现患者姓名，概览与治疗过程来自真实记录', async () => {
    const data = (await loadCasePresentation('p-ortho', fullAccess))!;
    const deck = buildCaseDeck(data, { topicId: 'ortho', presenter: '张医生', organization: '示例口腔' });
    expect(deck.anonymize).toBe(true);
    expect(deck.title).toContain('正畸');
    expect(deck.slides[0].title).toBe(deck.title);
    expect(deck.slides[0].blocks[0].text).toContain(maskPatientName('李文华'));
    const overview = deck.slides.find((slide) => slide.id === 'overview')!;
    expect(overview.stats?.find((stat) => stat.label === '就诊次数')?.value).toBe('2');
    expect(overview.blocks.map((block) => block.text).join(' ')).not.toContain('CASE-100');
    const timeline = deck.slides.find((slide) => slide.id === 'timeline')!;
    expect(timeline.table?.rows.map((row) => row[0])).toEqual(['2026-01-05', '2026-03-20']);
    expect(timeline.table?.rows[1][2]).toContain('更换弓丝加力');
    const stats = deck.slides.find((slide) => slide.id === 'stats')!;
    expect(stats.blocks[0].text).toContain('就诊 2 次');
  });

  it('对比页默认选择最早与最近的可嵌入图片，口扫等非图片资料不进入影像页', async () => {
    const data = (await loadCasePresentation('p-ortho', fullAccess))!;
    const deck = buildCaseDeck(data, { topicId: 'ortho' });
    const comparison = deck.slides.find((slide) => slide.id === 'comparison')!;
    expect(comparison.enabled).toBe(true);
    expect(comparison.assetIds).toEqual(['a-before', 'a-after']);
    const images = deck.slides.find((slide) => slide.id === 'images')!;
    expect(images.assetIds).toEqual(['a-after', 'a-before']);
    expect(images.assetIds).not.toContain('a-scan');
  });

  it('缺少影像与病历权限时给出提示，且空页默认不导出', async () => {
    const data = (await loadCasePresentation('p-ortho', { ...fullAccess, encounters: false, assets: false }))!;
    const deck = buildCaseDeck(data, { topicId: 'ortho' });
    expect(deck.warnings.some((warning) => warning.includes('就诊与病历'))).toBe(true);
    expect(deck.warnings.some((warning) => warning.includes('影像'))).toBe(true);
    expect(deck.slides.find((slide) => slide.id === 'timeline')?.enabled).toBe(false);
    expect(deck.slides.find((slide) => slide.id === 'comparison')?.enabled).toBe(false);
    expect(deck.slides.find((slide) => slide.id === 'overview')?.enabled).toBe(false);
  });

  it('关闭脱敏后使用真实姓名，并能生成导出文件名', async () => {
    const data = (await loadCasePresentation('p-ortho', fullAccess))!;
    const deck = buildCaseDeck(data, { topicId: 'ortho', anonymize: false });
    expect(deck.slides[0].blocks[0].text).toContain('李文华');
    expect(deck.slides.find((slide) => slide.id === 'overview')?.blocks[0].text).toContain('CASE-100');
    const fileName = caseDeckFileName(deck, data.patient);
    expect(fileName.endsWith('.pptx')).toBe(true);
    expect(fileName).toContain('李文华');
  });

  it('切换脱敏开关时同步替换姓名与病历号，并保留手动编辑内容', async () => {
    const data = (await loadCasePresentation('p-ortho', fullAccess))!;
    const deck = buildCaseDeck(data, { topicId: 'ortho' });
    const edited: typeof deck = {
      ...deck,
      slides: deck.slides.map((slide) => slide.id === 'diagnosis'
        ? { ...slide, blocks: [{ label: '诊断', text: '安氏II类错颌畸形（医生补充）' }] }
        : slide),
    };
    const real = setDeckAnonymize(edited, data.patient, false);
    expect(real.anonymize).toBe(false);
    expect(real.subtitle).toContain('CASE-100');
    expect(real.slides[0].blocks[0].text).toContain('李文华');
    expect(real.slides.find((slide) => slide.id === 'overview')?.blocks[0].text).toContain('病历号 CASE-100');
    expect(real.slides.find((slide) => slide.id === 'closing')?.blocks[1].text).not.toContain('已脱敏');
    expect(real.slides.find((slide) => slide.id === 'diagnosis')?.blocks[0].text).toBe('安氏II类错颌畸形（医生补充）');
    const masked = setDeckAnonymize(real, data.patient, true);
    expect(masked.slides[0].blocks[0].text).not.toContain('李文华');
    expect(masked.slides.find((slide) => slide.id === 'overview')?.blocks[0].text).toContain('病历号已隐藏');
    expect(masked.slides.find((slide) => slide.id === 'closing')?.blocks[1].text).toContain('已脱敏');
  });
});
