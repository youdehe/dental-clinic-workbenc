import { db } from '@/data/db';
import type { PatientTag } from '@/domain/types';
import { nowIso } from './id';
import { recordAudit } from './audit';
import { baseFields, BusinessError, queueUpsert, requireActor, requirePermission } from './repository';
import { MEMBERSHIP_TAG_NAME } from './membershipTagService';

/** 标签可选颜色；与患者列表徽标保持一致的低饱和色板。 */
export const PATIENT_TAG_COLORS = ['#12b3b3', '#3f8cff', '#f0a020', '#e5484d', '#8b5cf6', '#5bbf6a', '#7a8b99', '#d96a9a'];

async function assertAdmin(actorId: string) {
  await requirePermission(actorId, 'action.tagManage', '仅门诊管理员或被单独授权的员工可修改标签。');
}

export interface PatientTagInput {
  id?: string;
  name: string;
  color: string;
  note?: string;
  active: boolean;
}

/** 新增或编辑患者标签；改名会同步替换患者档案中的标签名称。 */
export async function savePatientTag(input: PatientTagInput, actorId: string): Promise<PatientTag> {
  await assertAdmin(actorId);
  return db.transaction('rw', [db.patientTags, db.patients, db.outbox, db.auditEvents], async () => {
    const name = input.name.trim();
    if (!name) throw new BusinessError('TAG_NAME_REQUIRED', '请填写标签名称。');
    if (name.length > 20) throw new BusinessError('TAG_NAME_TOO_LONG', '标签名称不能超过 20 个字符。');
    const duplicated = await db.patientTags.filter((item) => item.name === name && item.id !== input.id).first();
    if (duplicated) throw new BusinessError('TAG_DUPLICATED', `已存在标签「${name}」，请直接编辑该标签。`);
    const before = input.id ? await db.patientTags.get(input.id) : undefined;
    if (input.id && !before) throw new BusinessError('TAG_NOT_FOUND', '标签不存在，可能已被删除。');
    if (before?.name === MEMBERSHIP_TAG_NAME && name !== MEMBERSHIP_TAG_NAME) {
      throw new BusinessError('MEMBERSHIP_TAG_RESERVED', '“会员”是系统动态标签，不能改名；仅可调整颜色和说明。');
    }
    if (!before && name === MEMBERSHIP_TAG_NAME && await db.patientTags.filter((item) => item.name === name).first()) {
      throw new BusinessError('TAG_DUPLICATED', `已存在标签「${name}」，请直接编辑该标签。`);
    }

    const timestamp = nowIso();
    const saved: PatientTag = before
      ? { ...before, name, color: input.color, note: input.note?.trim() || undefined, active: before.name === MEMBERSHIP_TAG_NAME ? true : input.active, updatedAt: timestamp, syncVersion: before.syncVersion + 1 }
      : { ...baseFields(), name, color: input.color, note: input.note?.trim() || undefined, active: input.active, sortOrder: await db.patientTags.count() };
    await db.patientTags.put(saved);
    await queueUpsert('PatientTag', saved);

    // 改名后同步患者档案，避免患者标签指向已不存在的旧名称。
    let movedCount = 0;
    if (before && before.name !== name) {
      const affected = await db.patients.filter((patient) => patient.tags.includes(before.name)).toArray();
      for (const patient of affected) {
        const updated = {
          ...patient,
          tags: Array.from(new Set(patient.tags.map((tag) => (tag === before.name ? name : tag)))),
          updatedAt: timestamp,
          syncVersion: patient.syncVersion + 1,
        };
        await db.patients.put(updated);
        await queueUpsert('Patient', updated);
      }
      movedCount = affected.length;
    }

    await recordAudit({
      actorId,
      action: before ? 'UPDATE' : 'CREATE',
      entityType: 'PatientTag',
      entityId: saved.id,
      summary: `${before ? '编辑' : '新增'}患者标签「${name}」${movedCount ? `，同步更新 ${movedCount} 位患者的标签` : ''}`,
      before,
      after: saved,
    });
    return saved;
  });
}

/**
 * 患者在档新增标签时自动登记到标签字典，保证患者标签与「设置 → 标签管理」数据相通。
 * 已存在（含停用）时保留原记录，不覆盖管理员维护的颜色、说明与状态。
 */
export async function ensurePatientTag(name: string, actorId: string): Promise<PatientTag | undefined> {
  await requireActor(actorId);
  const trimmed = name.trim();
  if (!trimmed) return undefined;
  const existing = await db.patientTags.filter((item) => item.name === trimmed).first();
  if (existing) return existing;
  return db.transaction('rw', [db.patientTags, db.outbox, db.auditEvents], async () => {
    const duplicated = await db.patientTags.filter((item) => item.name === trimmed).first();
    if (duplicated) return duplicated;
    const total = await db.patientTags.count();
    const saved: PatientTag = {
      ...baseFields(),
      name: trimmed,
      color: PATIENT_TAG_COLORS[total % PATIENT_TAG_COLORS.length],
      active: true,
      sortOrder: total,
    };
    await db.patientTags.put(saved);
    await queueUpsert('PatientTag', saved);
    await recordAudit({
      actorId, action: 'CREATE', entityType: 'PatientTag', entityId: saved.id,
      summary: `患者档案新增标签「${trimmed}」，已同步到标签管理`, after: saved,
    });
    return saved;
  });
}

export async function deletePatientTag(id: string, actorId: string): Promise<void> {
  await assertAdmin(actorId);
  await db.transaction('rw', [db.patientTags, db.patients, db.outbox, db.auditEvents], async () => {
    const before = await db.patientTags.get(id);
    if (!before) throw new BusinessError('TAG_NOT_FOUND', '标签不存在，可能已被删除。');
    if (before.name === MEMBERSHIP_TAG_NAME) {
      throw new BusinessError('MEMBERSHIP_TAG_RESERVED', '“会员”是系统动态标签，不能删除；没有有效会员卡时会自动从患者身上移除。');
    }
    const used = await db.patients.filter((patient) => patient.tags.includes(before.name)).count();
    if (used > 0) throw new BusinessError('TAG_IN_USE', `还有 ${used} 位患者使用该标签，请先在患者档案中移除后再删除。`);
    await db.patientTags.delete(id);
    await db.outbox.add({
      ...baseFields(),
      entityType: 'PatientTag',
      entityId: id,
      operation: 'DELETE',
      payload: before,
      attemptCount: 0,
      status: 'PENDING',
    });
    await recordAudit({
      actorId, action: 'DELETE', entityType: 'PatientTag', entityId: id,
      summary: `删除患者标签「${before.name}」`, before, after: undefined,
    });
  });
}
