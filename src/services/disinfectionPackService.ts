import { db } from '@/data/db';
import type { DisinfectionPack, DisinfectionUsage } from '@/domain/disinfection';
import { hasPermission } from '@/domain/permissions';
import { nowIso } from './id';
import { baseFields, BusinessError, queueUpsert, requireActor, requirePermission } from './repository';
import { recordAudit } from './audit';
import { storeDisinfectionAttachments, type PendingDisinfectionAttachment } from './disinfectionAttachmentService';

export interface PackInput {
  id?: string;
  packNo: string;
  name: string;
  cycleId: string;
  packedAt: string;
  expiresAt?: string;
  note?: string;
  attachments?: PendingDisinfectionAttachment[];
}

export interface UsageInput {
  packId: string;
  patientId: string;
  encounterId: string;
  usedAt: string;
  note?: string;
  attachments?: PendingDisinfectionAttachment[];
}

function validDateTime(value: string, label: string): void {
  if (!value || Number.isNaN(new Date(value).getTime())) throw new BusinessError('DATE_INVALID', `请填写有效的${label}。`);
}

function isCycleUsable(cycle: { releaseStatus: string; result: string; exceptionOpen?: boolean; quarantineReason?: string; physicalResult?: string; chemicalResult?: string }): boolean {
  return cycle.releaseStatus === 'RELEASED'
    && cycle.result === 'PASS'
    && cycle.physicalResult !== 'FAIL'
    && cycle.chemicalResult !== 'FAIL'
    && !cycle.exceptionOpen
    && !cycle.quarantineReason;
}

async function persistPack(pack: DisinfectionPack, action: 'CREATE' | 'UPDATE' | 'CONFIRM' | 'VOID', actorId: string, summary: string, before?: DisinfectionPack): Promise<void> {
  await db.disinfectionPacks.put(pack);
  await queueUpsert('DisinfectionPack', pack);
  await recordAudit({ actorId, action, entityType: 'DisinfectionPack', entityId: pack.id, summary, before, after: pack });
}

export async function savePack(input: PackInput, actorId: string): Promise<DisinfectionPack> {
  await requireActor(actorId);
  const packNo = input.packNo.trim();
  const name = input.name.trim();
  if (!packNo) throw new BusinessError('PACK_NO_REQUIRED', '请填写器械包编号或条码。');
  if (!name) throw new BusinessError('PACK_NAME_REQUIRED', '请填写器械包名称。');
  validDateTime(input.packedAt, '打包时间');
  if (input.expiresAt && !/^\d{4}-\d{2}-\d{2}$/.test(input.expiresAt) && Number.isNaN(new Date(input.expiresAt).getTime())) {
    throw new BusinessError('EXPIRY_INVALID', '请填写有效的失效日期。');
  }
  const cycle = await db.disinfectionCycles.get(input.cycleId);
  if (!cycle || cycle.deletedAt) throw new BusinessError('CYCLE_REQUIRED', '请选择有效的灭菌批次。');
  const duplicate = await db.disinfectionPacks.where('packNo').equals(packNo).first();
  if (duplicate && duplicate.id !== input.id && !duplicate.deletedAt) {
    throw new BusinessError('PACK_NO_DUPLICATE', '器械包编号已存在，请核对条码，避免重复建档。');
  }
  const before = input.id ? await db.disinfectionPacks.get(input.id) : undefined;
  if (input.id && !before) throw new BusinessError('PACK_NOT_FOUND', '器械包不存在。');
  if (before?.status === 'USED') throw new BusinessError('PACK_USED', '已使用器械包不能直接更正打包信息；如有误用请先撤销使用登记。');
  const attachments = await storeDisinfectionAttachments(input.attachments, actorId);
  const timestamp = nowIso();
  const status = before?.status === 'RECALLED' || before?.status === 'SCRAPPED'
    ? before.status
    : isCycleUsable(cycle) ? 'AVAILABLE' : 'PACKED';
  const saved: DisinfectionPack = {
    ...(before ?? baseFields()),
    packNo, name, cycleId: cycle.id, deviceId: cycle.deviceId,
    packedById: before?.packedById ?? actorId,
    packedAt: input.packedAt,
    expiresAt: input.expiresAt || undefined,
    status,
    note: input.note?.trim() || undefined,
    attachments: [...(before?.attachments ?? []), ...attachments],
    recalledAt: before?.recalledAt, recallReason: before?.recallReason,
    scrappedAt: before?.scrappedAt, scrapReason: before?.scrapReason,
    updatedAt: timestamp, syncVersion: (before?.syncVersion ?? 0) + 1,
  };
  await persistPack(saved, before ? 'UPDATE' : 'CREATE', actorId, `${before ? '更新' : '登记'}器械包 ${packNo}（批次 ${cycle.cycleNo}）`, before);
  return saved;
}

export async function syncPacksAfterRelease(cycleId: string, actorId: string): Promise<void> {
  const cycle = await db.disinfectionCycles.get(cycleId);
  if (!cycle || !isCycleUsable(cycle)) return;
  const packs = await db.disinfectionPacks.where('cycleId').equals(cycleId).toArray();
  for (const pack of packs.filter((item) => !item.deletedAt && item.status === 'PACKED')) {
    const updated = { ...pack, status: 'AVAILABLE' as const, updatedAt: nowIso(), syncVersion: pack.syncVersion + 1 };
    await persistPack(updated, 'CONFIRM', actorId, `批次 ${cycle.cycleNo} 已放行，器械包 ${pack.packNo} 转为可用`, pack);
  }
}

/** 只召回尚未使用的 PACKED / AVAILABLE 包；已使用关系留给患者追溯。 */
export async function recallAvailablePacksForCycle(cycleId: string, reason: string, actorId: string): Promise<number> {
  const packs = await db.disinfectionPacks.where('cycleId').equals(cycleId).toArray();
  let count = 0;
  for (const pack of packs.filter((item) => !item.deletedAt && ['PACKED', 'AVAILABLE'].includes(item.status))) {
    const timestamp = nowIso();
    const updated: DisinfectionPack = {
      ...pack, status: 'RECALLED', recalledAt: timestamp, recallReason: reason,
      updatedAt: timestamp, syncVersion: pack.syncVersion + 1,
    };
    await persistPack(updated, 'VOID', actorId, `召回未使用器械包 ${pack.packNo}：${reason}`, pack);
    count += 1;
  }
  return count;
}

export async function recallPack(id: string, reason: string, actorId: string): Promise<void> {
  await requireActor(actorId);
  if (!reason.trim()) throw new BusinessError('REASON_REQUIRED', '请填写召回或停用原因。');
  const before = await db.disinfectionPacks.get(id);
  if (!before || before.deletedAt) throw new BusinessError('PACK_NOT_FOUND', '器械包不存在。');
  if (before.status === 'USED') throw new BusinessError('PACK_USED', '该包已有使用登记，不能按“未使用包”召回；请在批次异常中核查已使用患者，必要时撤销误用登记。');
  const timestamp = nowIso();
  const updated: DisinfectionPack = {
    ...before, status: 'RECALLED', recalledAt: timestamp, recallReason: reason.trim(),
    updatedAt: timestamp, syncVersion: before.syncVersion + 1,
  };
  await persistPack(updated, 'VOID', actorId, `召回 / 停用器械包 ${before.packNo}：${reason.trim()}`, before);
}

export async function scrapPack(id: string, reason: string, actorId: string): Promise<void> {
  const actor = await requireActor(actorId);
  if (!hasPermission(actor, 'action.disinfectionPackManage')) throw new BusinessError('FORBIDDEN', '仅管理员、授权质控人员或被单独授权的员工可报废器械包。');
  if (!reason.trim()) throw new BusinessError('REASON_REQUIRED', '请填写报废原因。');
  const before = await db.disinfectionPacks.get(id);
  if (!before || before.deletedAt) throw new BusinessError('PACK_NOT_FOUND', '器械包不存在。');
  if (before.status === 'USED') throw new BusinessError('PACK_USED', '已使用器械包不能重复报废；请保留使用记录。');
  const timestamp = nowIso();
  const updated: DisinfectionPack = {
    ...before, status: 'SCRAPPED', scrappedAt: timestamp, scrapReason: reason.trim(),
    updatedAt: timestamp, syncVersion: before.syncVersion + 1,
  };
  await persistPack(updated, 'VOID', actorId, `报废器械包 ${before.packNo}：${reason.trim()}`, before);
}

export async function restoreRecalledPack(id: string, reason: string, actorId: string): Promise<void> {
  const actor = await requireActor(actorId);
  if (!hasPermission(actor, 'action.disinfectionPackManage')) throw new BusinessError('FORBIDDEN', '仅管理员、授权质控人员或被单独授权的员工可解除召回。');
  if (!reason.trim()) throw new BusinessError('REASON_REQUIRED', '解除召回必须填写复查依据。');
  const before = await db.disinfectionPacks.get(id);
  if (!before || before.deletedAt) throw new BusinessError('PACK_NOT_FOUND', '器械包不存在。');
  if (before.status !== 'RECALLED') throw new BusinessError('STATUS_INVALID', '只有已召回 / 停用的器械包可以解除召回。');
  const cycle = await db.disinfectionCycles.get(before.cycleId);
  if (!cycle || !isCycleUsable(cycle)) throw new BusinessError('CYCLE_NOT_RELEASED', '所属批次尚未完成异常复查和放行，不能解除召回。');
  const timestamp = nowIso();
  const updated: DisinfectionPack = {
    ...before, status: 'AVAILABLE', recallReason: undefined, recalledAt: undefined,
    note: `${before.note ? `${before.note}\n` : ''}解除召回复查：${reason.trim()}`,
    updatedAt: timestamp, syncVersion: before.syncVersion + 1,
  };
  await persistPack(updated, 'CONFIRM', actorId, `复查后解除器械包 ${before.packNo} 召回：${reason.trim()}`, before);
}

export async function registerPackUsage(input: UsageInput, actorId: string): Promise<DisinfectionUsage> {
  const actor = await requireActor(actorId);
  const pack = await db.disinfectionPacks.get(input.packId);
  if (!pack || pack.deletedAt) throw new BusinessError('PACK_NOT_FOUND', '请选择有效器械包。');
  if (pack.status === 'USED') throw new BusinessError('PACK_USED', '该器械包已有有效使用登记；如为误扫，请先撤销原登记。');
  if (pack.status === 'RECALLED') throw new BusinessError('PACK_RECALLED', '器械包已召回 / 停用，不能登记使用。');
  if (pack.status === 'SCRAPPED') throw new BusinessError('PACK_SCRAPPED', '器械包已报废，不能登记使用。');
  if (pack.status !== 'AVAILABLE') throw new BusinessError('PACK_NOT_RELEASED', '器械包尚未随批次放行，不能登记使用。');
  const cycle = await db.disinfectionCycles.get(pack.cycleId);
  if (!cycle || cycle.deletedAt || !isCycleUsable(cycle)) throw new BusinessError('CYCLE_NOT_RELEASED', '所属批次未处于合格放行状态，请先完成监测、异常复查和放行。');
  validDateTime(input.usedAt, '使用时间');
  if (Number.isNaN(new Date(input.usedAt).getTime()) || new Date(input.usedAt).getTime() > Date.now() + 5 * 60_000) {
    throw new BusinessError('USED_AT_FUTURE', '使用时间不能晚于当前时间。');
  }
  if (pack.expiresAt && input.usedAt.slice(0, 10) > pack.expiresAt) {
    throw new BusinessError('PACK_EXPIRED', `器械包已于 ${pack.expiresAt} 到期，不能登记使用。`);
  }
  const patient = await db.patients.get(input.patientId);
  if (!patient || patient.deletedAt || patient.status === 'MERGED') throw new BusinessError('PATIENT_INVALID', '请选择有效患者。');
  const encounter = await db.encounters.get(input.encounterId);
  if (!encounter || encounter.deletedAt || encounter.patientId !== input.patientId) {
    throw new BusinessError('ENCOUNTER_MISMATCH', '就诊不存在或与所选患者不匹配。');
  }
  if (encounter.status === 'CANCELLED') throw new BusinessError('ENCOUNTER_CANCELLED', '已取消就诊不能登记器械包使用。');
  const activeUsage = await db.disinfectionUsages.where('packId').equals(pack.id).filter((item) => !item.deletedAt && item.status === 'ACTIVE').first();
  if (activeUsage) throw new BusinessError('PACK_USED', '该器械包已有有效使用登记，不能重复登记。');
  const attachments = await storeDisinfectionAttachments(input.attachments, actor.id);
  const timestamp = nowIso();
  const usage: DisinfectionUsage = {
    ...baseFields(), packId: pack.id, cycleId: cycle.id, deviceId: cycle.deviceId,
    patientId: patient.id, encounterId: encounter.id, usedAt: input.usedAt,
    usedById: actor.id, note: input.note?.trim() || undefined,
    status: 'ACTIVE', attachments, updatedAt: timestamp,
  };
  const updatedPack: DisinfectionPack = { ...pack, status: 'USED', updatedAt: timestamp, syncVersion: pack.syncVersion + 1 };
  await db.transaction('rw', db.disinfectionUsages, db.disinfectionPacks, db.outbox, db.auditEvents, async () => {
    await db.disinfectionUsages.add(usage);
    await db.disinfectionPacks.put(updatedPack);
    await queueUpsert('DisinfectionUsage', usage);
    await queueUpsert('DisinfectionPack', updatedPack);
    await recordAudit({ actorId, action: 'CREATE', entityType: 'DisinfectionUsage', entityId: usage.id, summary: `登记器械包 ${pack.packNo} 用于患者 ${patient.name}（批次 ${cycle.cycleNo}）`, after: usage });
  });
  return usage;
}

export async function voidPackUsage(id: string, reason: string, actorId: string): Promise<void> {
  const actor = await requireActor(actorId);
  if (!reason.trim()) throw new BusinessError('REASON_REQUIRED', '撤销使用登记必须填写误扫、选错患者或其他原因。');
  const before = await db.disinfectionUsages.get(id);
  if (!before || before.deletedAt) throw new BusinessError('USAGE_NOT_FOUND', '使用登记不存在。');
  if (before.status === 'VOIDED') throw new BusinessError('ALREADY_VOIDED', '该使用登记已撤销，不能重复操作。');
  const pack = await db.disinfectionPacks.get(before.packId);
  if (!pack) throw new BusinessError('PACK_NOT_FOUND', '器械包不存在。');
  const timestamp = nowIso();
  const usage: DisinfectionUsage = {
    ...before, status: 'VOIDED', voidedAt: timestamp, voidedById: actor.id, voidReason: reason.trim(),
    updatedAt: timestamp, syncVersion: before.syncVersion + 1,
  };
  const otherActive = await db.disinfectionUsages.where('packId').equals(pack.id)
    .filter((item) => item.id !== id && !item.deletedAt && item.status === 'ACTIVE').count();
  const cycle = await db.disinfectionCycles.get(before.cycleId);
  const nextPackStatus: DisinfectionPack['status'] = otherActive > 0
    ? 'USED'
    : cycle && isCycleUsable(cycle) && pack.status !== 'SCRAPPED'
      ? 'AVAILABLE'
      : 'RECALLED';
  const updatedPack = { ...pack, status: nextPackStatus, updatedAt: timestamp, syncVersion: pack.syncVersion + 1 };
  await db.transaction('rw', db.disinfectionUsages, db.disinfectionPacks, db.outbox, db.auditEvents, async () => {
    await db.disinfectionUsages.put(usage);
    await db.disinfectionPacks.put(updatedPack);
    await queueUpsert('DisinfectionUsage', usage);
    await queueUpsert('DisinfectionPack', updatedPack);
    await recordAudit({ actorId, action: 'VOID', entityType: 'DisinfectionUsage', entityId: id, summary: `撤销器械包 ${pack.packNo} 的患者使用登记：${reason.trim()}`, before, after: usage });
  });
}
