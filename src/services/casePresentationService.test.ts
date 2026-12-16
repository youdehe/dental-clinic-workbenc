import 'fake-indexeddb/auto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { db } from '@/data/db';
import type { ClinicalAsset, Encounter, Patient } from '@/domain/types';
import { nowIso } from './id';
import {
  buildCaseChecklist, caseSummaryText, listCasePatients, loadCasePresentation,
} from './casePresentationService';

const time = nowIso();
const patient: Patient = {
  id: 'p-case', tenantId: 't', clinicId: 'c', createdAt: time, updatedAt: time, syncVersion: 1,
  name: '病例测试患者', chartNo: 'CASE-001', gender: 'FEMALE', tags: ['正畸'], status: 'ACTIVE',
};

function encounter(id: string, scheduledAt: string, patch: Partial<Encounter> = {}): Encounter {
  return {
    id, tenantId: 't', clinicId: 'c', createdAt: time, updatedAt: time, syncVersion: 1,
    patientId: patient.id, dentistId: 'u-case', scheduledAt, status: 'COMPLETED', visitType: 'FOLLOW_UP',
    treatment: '根管治疗与充填', diagnosis: '慢性牙髓炎', chiefComplaint: '后牙疼痛', ...patch,
  };
}

function asset(id: string, examinedAt: string, patch: Partial<ClinicalAsset> = {}): ClinicalAsset {
  return {
    id, tenantId: 't', clinicId: 'c', createdAt: time, updatedAt: time, syncVersion: 1,
    patientId: patient.id, category: 'PERIAPICAL', title: id, examinedAt, status: 'READY',
    fileName: `${id}.jpg`, mimeType: 'image/jpeg', size: 100, sha256: id, blobId: `blob-${id}`, ...patch,
  };
}

const fullAccess = { encounters: true, assets: true, followUps: true, labOrders: true };

beforeAll(async () => { await db.open(); });
beforeEach(async () => { await db.patients.put(patient); });
afterEach(async () => { await Promise.all(db.tables.map((table) => table.clear())); });
afterAll(async () => { await db.close(); await db.delete(); });

describe('case presentation aggregation', () => {
  it('汇总有效就诊与可预览影像，排除取消预约、失败文件和已删除资料', async () => {
    await db.encounters.bulkPut([
      encounter('e1', '2026-12-15T09:00', { treatmentTags: ['根管治疗', '树脂充填'] }),
      encounter('e2', '2026-12-10T09:00', { status: 'CANCELLED' }),
      encounter('e3', '2026-12-01T09:00', { deletedAt: time }),
    ]);
    await db.assets.bulkPut([
      asset('a1', '2026-12-15'),
      asset('a2', '2026-12-01', { blobId: undefined }),
      asset('a3', '2026-12-01', { status: 'ERROR' }),
      asset('a4', '2026-12-01', { deletedAt: time }),
    ]);
    const rows = await listCasePatients({ encounters: true, assets: true });
    expect(rows[0]).toMatchObject({ visitCount: 1, treatmentCount: 1, assetCount: 1 });
    const data = await loadCasePresentation(patient.id, fullAccess);
    expect(data?.visits).toHaveLength(1);
    expect(data?.visits[0].treatmentItems).toContain('根管治疗');
    expect(data?.assets.map((item) => item.id)).toEqual(['a1']);
  });

  it('核对清单区分有无记录和不同日期的前后影像', async () => {
    await db.encounters.put(encounter('e1', '2026-12-15T09:00'));
    await db.assets.bulkPut([asset('before', '2026-12-01'), asset('after', '2026-12-15')]);
    const data = await loadCasePresentation(patient.id, fullAccess);
    const checklist = buildCaseChecklist(data!);
    expect(checklist.find((item) => item.key === 'treatment')?.done).toBe(true);
    expect(checklist.find((item) => item.key === 'compare')?.done).toBe(true);
    expect(checklist.find((item) => item.key === 'compare')?.detail).toContain('2026-12-01 至 2026-12-15');
  });

  it('无就诊和影像权限时不返回对应敏感数据，摘要明确标记无权限', async () => {
    await db.encounters.put(encounter('e-secret', '2026-12-15T09:00'));
    await db.assets.put(asset('a-secret', '2026-12-15'));
    const data = await loadCasePresentation(patient.id, { ...fullAccess, encounters: false, assets: false, followUps: false, labOrders: false });
    expect(data?.visits).toEqual([]);
    expect(data?.assets).toEqual([]);
    expect(data?.oralExams).toEqual([]);
    const checklist = buildCaseChecklist(data!);
    expect(checklist.find((item) => item.key === 'treatment')?.detail).toContain('无就诊');
    const text = caseSummaryText(data!, checklist, '测试医生');
    expect(text).not.toContain('根管治疗与充填');
    expect(text).not.toContain('a-secret.jpg');
    expect(text).toContain('无权限查看');
  });

  it('搜索支持姓名、病历号和手机号，仅看影像不会把无影像患者混入', async () => {
    await db.patients.bulkPut([
      patient,
      { ...patient, id: 'p-case-2', name: '另一位患者', chartNo: 'CASE-002', phone: '13900000000' },
    ]);
    await db.assets.put(asset('a1', '2026-12-15'));
    const rows = await listCasePatients({ encounters: true, assets: true });
    const { filterCasePatients } = await import('./casePresentationService');
    expect(filterCasePatients(rows, 'CASE-001', false)).toHaveLength(1);
    expect(filterCasePatients(rows, '1390000', false)[0].patient.id).toBe('p-case-2');
    expect(filterCasePatients(rows, '', true).map((item) => item.patient.id)).toEqual(['p-case']);
  });
});
