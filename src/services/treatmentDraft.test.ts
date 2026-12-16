import 'fake-indexeddb/auto';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { db } from '@/data/db';
import type { Encounter, Patient, TreatmentDraft, User } from '@/domain/types';
import { saveEncounter } from './patientService';

const actor: User = {
  id: 'u-draft-dentist', tenantId: 't', clinicId: 'c', createdAt: '', updatedAt: '', syncVersion: 1,
  name: '草稿测试医生', role: 'DENTIST', title: '医师', active: true, initials: '草', color: '#000',
};

const patient: Patient = {
  id: 'p-draft-test', tenantId: 't', clinicId: 'c', createdAt: '', updatedAt: '', syncVersion: 1,
  chartNo: 'DRAFT-P-1', name: '草稿患者', gender: 'MALE', phone: '13800000001', status: 'ACTIVE', tags: [],
};

function encounter(id: string, overrides: Partial<Encounter> = {}): Encounter {
  return {
    id, tenantId: 't', clinicId: 'c', createdAt: '2026-12-16T00:00:00.000Z',
    updatedAt: '2026-12-16T00:00:00.000Z', syncVersion: 1,
    patientId: patient.id, dentistId: actor.id, visitType: 'FOLLOW_UP',
    scheduledAt: '2026-12-16T09:00:00.000Z', durationMinutes: 30, status: 'IN_PROGRESS',
    ...overrides,
  };
}

const draft: TreatmentDraft = {
  items: [{
    catalogItemId: 'ti-resin', code: 'F001', name: '树脂充填', unit: '次',
    tooth: '46', region: 'O', quantity: 1, discount: 100,
    nurseId: '', dentistId: actor.id, optionIds: [], unitPriceFen: 18000,
  }],
  wholeDiscount: 100,
  note: '右下后牙',
  savedAt: '2026-12-16T09:30:00.000Z',
};

beforeEach(async () => {
  await db.open();
  await Promise.all(db.tables.map((table) => table.clear()));
  await db.users.put(actor);
  await db.patients.put(patient);
});

afterAll(async () => {
  await db.close();
  await db.delete();
});

describe('处置草稿保存', () => {
  it('保存处置时落库草稿，普通更新保留，收费完成后传 null 清理', async () => {
    const original = encounter('e-draft');
    await db.encounters.put(original);

    const saved = await saveEncounter({
      ...original,
      treatment: '树脂充填×1',
      treatmentDraft: draft,
    }, actor.id);
    expect(saved.treatmentDraft?.items[0]).toMatchObject({
      catalogItemId: 'ti-resin', tooth: '46', quantity: 1, unitPriceFen: 18000,
    });
    expect(saved.treatmentDraft?.note).toBe('右下后牙');

    const untouched = await saveEncounter({
      id: original.id,
      patientId: original.patientId,
      dentistId: original.dentistId,
      scheduledAt: original.scheduledAt,
      visitType: original.visitType,
      notes: '仅更新预约备注',
    }, actor.id);
    expect(untouched.treatmentDraft?.items).toHaveLength(1);

    const cleared = await saveEncounter({ ...untouched, treatmentDraft: null }, actor.id);
    expect(cleared.treatmentDraft).toBeUndefined();
  });
});
