import 'fake-indexeddb/auto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { db } from '@/data/db';
import type { Encounter, Patient, User } from '@/domain/types';
import { releaseCycle, saveCycle, saveDevice } from './disinfectionService';
import {
  registerPackUsage, recallPack, restoreRecalledPack, savePack, voidPackUsage,
} from './disinfectionPackService';

const admin: User = {
  id: 'u-pack-admin', tenantId: 't', clinicId: 'c', createdAt: '', updatedAt: '', syncVersion: 1,
  name: '消毒管理员', role: 'ADMIN', title: '护士', active: true, initials: '消', color: '#0a8',
};
const patient: Patient = {
  id: 'p-pack-1', tenantId: 't', clinicId: 'c', createdAt: '', updatedAt: '', syncVersion: 1,
  chartNo: 'PACK-001', name: '追溯患者', gender: 'FEMALE', phone: '13800000000', status: 'ACTIVE', tags: [],
};
const encounter: Encounter = {
  id: 'e-pack-1', tenantId: 't', clinicId: 'c', createdAt: '', updatedAt: '', syncVersion: 1,
  patientId: patient.id, dentistId: admin.id, scheduledAt: '2026-12-15T09:00', status: 'ARRIVED', visitType: 'NEW',
};

beforeAll(async () => { await db.open(); });
beforeEach(async () => {
  await db.users.put(admin);
  await db.patients.put(patient);
  await db.encounters.put(encounter);
});
afterEach(async () => { await Promise.all(db.tables.map((table) => table.clear())); });
afterAll(async () => { await db.close(); await db.delete(); });

async function releasedCycle() {
  const device = await saveDevice({ name: '灭菌器', code: 'MJ-PACK', type: 'AUTOCLAVE' }, admin.id);
  const cycle = await saveCycle({
    deviceId: device.id, kind: 'STERILIZATION', method: 'STEAM', startedAt: '2026-12-15T08:00',
    completedAt: '2026-12-15T08:45', physicalResult: 'PASS', chemicalResult: 'PASS', result: 'PASS',
  }, admin.id);
  await releaseCycle(cycle.id, '核对打印曲线及化学指示卡', admin.id);
  return cycle;
}

describe('disinfection pack traceability', () => {
  it('未放行、过期和召回的器械包不能使用，患者与就诊必须匹配', async () => {
    const device = await saveDevice({ name: '灭菌器二', code: 'MJ-PACK-2', type: 'AUTOCLAVE' }, admin.id);
    const pending = await saveCycle({
      deviceId: device.id, kind: 'STERILIZATION', method: 'STEAM', startedAt: '2026-12-15T08:00', result: 'PASS',
    }, admin.id);
    const blocked = await savePack({ packNo: 'PACK-PENDING', name: '检查包', cycleId: pending.id, packedAt: '2026-12-15T09:00' }, admin.id);
    await expect(registerPackUsage({ packId: blocked.id, patientId: patient.id, encounterId: encounter.id, usedAt: '2026-12-15T10:00' }, admin.id)).rejects.toThrow('尚未随批次放行');

    const cycle = await releasedCycle();
    const expired = await savePack({ packNo: 'PACK-EXPIRED', name: '检查包', cycleId: cycle.id, packedAt: '2026-12-15T09:00', expiresAt: '2026-12-14' }, admin.id);
    await expect(registerPackUsage({ packId: expired.id, patientId: patient.id, encounterId: encounter.id, usedAt: '2026-12-15T10:00' }, admin.id)).rejects.toThrow('到期');
    const recalled = await savePack({ packNo: 'PACK-RECALLED', name: '检查包', cycleId: cycle.id, packedAt: '2026-12-15T09:00' }, admin.id);
    await recallPack(recalled.id, '包装破损', admin.id);
    await expect(registerPackUsage({ packId: recalled.id, patientId: patient.id, encounterId: encounter.id, usedAt: '2026-12-15T10:00' }, admin.id)).rejects.toThrow('已召回');

    const available = await savePack({ packNo: 'PACK-OK', name: '拔牙包', cycleId: cycle.id, packedAt: '2026-12-15T09:00' }, admin.id);
    await expect(registerPackUsage({ packId: available.id, patientId: patient.id, encounterId: 'other-encounter', usedAt: '2026-12-15T10:00' }, admin.id)).rejects.toThrow('就诊不存在或与所选患者不匹配');
  });

  it('使用后不可重复登记；撤销保留历史并允许更正，异常仍可追溯患者', async () => {
    const cycle = await releasedCycle();
    const pack = await savePack({ packNo: 'PACK-USE-1', name: '拔牙包', cycleId: cycle.id, packedAt: '2026-12-15T09:00' }, admin.id);
    const usage = await registerPackUsage({
      packId: pack.id, patientId: patient.id, encounterId: encounter.id, usedAt: '2026-12-15T10:00', note: '拔牙手术',
    }, admin.id);
    expect((await db.disinfectionPacks.get(pack.id))?.status).toBe('USED');
    await expect(registerPackUsage({ packId: pack.id, patientId: patient.id, encounterId: encounter.id, usedAt: '2026-12-15T10:05' }, admin.id)).rejects.toThrow('已有有效使用登记');

    await voidPackUsage(usage.id, '误扫条码，实际未用于该患者', admin.id);
    expect((await db.disinfectionUsages.get(usage.id))).toMatchObject({ status: 'VOIDED', voidReason: '误扫条码，实际未用于该患者' });
    expect((await db.disinfectionPacks.get(pack.id))?.status).toBe('AVAILABLE');
    const corrected = await registerPackUsage({ packId: pack.id, patientId: patient.id, encounterId: encounter.id, usedAt: '2026-12-15T10:10' }, admin.id);
    expect(corrected.status).toBe('ACTIVE');
    const history = await db.disinfectionUsages.where('packId').equals(pack.id).toArray();
    expect(history).toHaveLength(2);
    expect(history.filter((item) => item.status === 'VOIDED')).toHaveLength(1);
  });

  it('召回复查需重新核对批次，不删除使用记录', async () => {
    const cycle = await releasedCycle();
    const pack = await savePack({ packNo: 'PACK-RECALL-1', name: '检查包', cycleId: cycle.id, packedAt: '2026-12-15T09:00' }, admin.id);
    await recallPack(pack.id, '指示卡存疑', admin.id);
    await expect(restoreRecalledPack(pack.id, '', admin.id)).rejects.toThrow('复查依据');
    await restoreRecalledPack(pack.id, '重新核对指示卡及批次记录', admin.id);
    expect((await db.disinfectionPacks.get(pack.id))?.status).toBe('AVAILABLE');
  });
});
