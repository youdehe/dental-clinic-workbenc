import { db } from '@/data/db';
import type { FamilyRelationType, ID, PatientFamilyRelation } from '@/domain/types';
import { nowIso } from './id';
import { recordAudit } from './audit';
import { baseFields, BusinessError, queueUpsert, requirePermission } from './repository';

/**
 * 初始称谓按“当前患者的视角”维护：
 * name 表示亲友是当前患者的谁，reverseName 表示当前患者是亲友的谁。
 * 仅在首次使用时补齐；门诊删除或停用后不会自动恢复。
 */
export const DEFAULT_FAMILY_RELATION_TYPES: Array<Pick<FamilyRelationType, 'name' | 'reverseName'>> = [
  { name: '父亲', reverseName: '子女' },
  { name: '母亲', reverseName: '子女' },
  { name: '子女', reverseName: '父母' },
  { name: '儿子', reverseName: '父母' },
  { name: '女儿', reverseName: '父母' },
  { name: '丈夫', reverseName: '妻子' },
  { name: '妻子', reverseName: '丈夫' },
  { name: '配偶', reverseName: '配偶' },
  { name: '哥哥', reverseName: '兄弟姐妹' },
  { name: '弟弟', reverseName: '兄弟姐妹' },
  { name: '姐姐', reverseName: '兄弟姐妹' },
  { name: '妹妹', reverseName: '兄弟姐妹' },
  { name: '祖父', reverseName: '孙子女' },
  { name: '祖母', reverseName: '孙子女' },
  { name: '外祖父', reverseName: '外孙子女' },
  { name: '外祖母', reverseName: '外孙子女' },
  { name: '孙子', reverseName: '祖父母' },
  { name: '孙女', reverseName: '祖父母' },
  { name: '朋友', reverseName: '朋友' },
  { name: '其他', reverseName: '其他' },
];

const RELATION_TYPE_SEED_KEY = 'familyRelationTypes.default.v1';
const NOTE_MAX_LENGTH = 200;

export async function ensureFamilyRelationTypes(): Promise<void> {
  const seeded = await db.meta.get(RELATION_TYPE_SEED_KEY);
  if (seeded) return;
  await db.transaction('rw', [db.familyRelationTypes, db.meta], async () => {
    if (await db.meta.get(RELATION_TYPE_SEED_KEY)) return;
    const existingNames = new Set((await db.familyRelationTypes.toArray()).map((item) => item.name));
    const timestamp = nowIso();
    const existingCount = await db.familyRelationTypes.count();
    const missing = DEFAULT_FAMILY_RELATION_TYPES
      .filter((item) => !existingNames.has(item.name))
      .map((item, index) => ({
        ...baseFields(),
        name: item.name,
        reverseName: item.reverseName,
        active: true,
        sortOrder: existingCount + index,
        isPreset: true,
        createdAt: timestamp,
        updatedAt: timestamp,
      }));
    if (missing.length) await db.familyRelationTypes.bulkPut(missing);
    await db.meta.put({ key: RELATION_TYPE_SEED_KEY, value: timestamp });
  });
}

export interface FamilyRelationInput {
  /** 正在操作的患者；关系始终按该患者的视角写入。 */
  patientId: ID;
  relativePatientId: ID;
  relationTypeId?: ID;
  /** 当前患者看到的称谓；兼容历史称谓已不在字典中的情况。 */
  relationName: string;
  note?: string;
}

export interface FamilyRelationView {
  id: ID;
  /** 当前患者与亲友，字段方向已转换为当前查看者视角。 */
  patientId: ID;
  relativePatientId: ID;
  relationTypeId: ID;
  relationName: string;
  note?: string;
  direction: 'FORWARD' | 'REVERSE';
  createdAt: string;
  updatedAt: string;
}

function activeRelationQuery(patientId: string) {
  return db.familyRelations.filter((item) => !item.deletedAt && (
    item.patientId === patientId || item.relativePatientId === patientId
  ));
}

export async function listFamilyRelations(patientId: ID): Promise<FamilyRelationView[]> {
  const rows = await activeRelationQuery(patientId).toArray();
  return rows.map((row) => {
    const forward = row.patientId === patientId;
    return {
      id: row.id,
      patientId,
      relativePatientId: forward ? row.relativePatientId : row.patientId,
      relationTypeId: row.relationTypeId,
      relationName: forward ? row.relationName : row.reverseRelationName,
      note: row.note,
      direction: forward ? 'FORWARD' as const : 'REVERSE' as const,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

export async function findFamilyRelationBetween(patientId: ID, relativePatientId: ID, excludeId?: ID) {
  const rows = await db.familyRelations.filter((item) =>
    !item.deletedAt && item.id !== excludeId && (
      (item.patientId === patientId && item.relativePatientId === relativePatientId) ||
      (item.patientId === relativePatientId && item.relativePatientId === patientId)
    )).toArray();
  return rows[0];
}

async function assertLinkablePatient(patientId: ID, relativePatientId: ID) {
  if (!patientId || !relativePatientId) throw new BusinessError('FAMILY_PATIENT_REQUIRED', '请选择要绑定的亲友患者。');
  if (patientId === relativePatientId) throw new BusinessError('FAMILY_SELF_FORBIDDEN', '不能将患者本人添加为亲友。');
  const [patient, relative] = await Promise.all([
    db.patients.get(patientId),
    db.patients.get(relativePatientId),
  ]);
  if (!patient || patient.deletedAt || patient.status === 'MERGED') {
    throw new BusinessError('FAMILY_CURRENT_PATIENT_INVALID', '当前患者档案不存在或已合并，无法维护亲友关系。');
  }
  if (!relative || relative.deletedAt || relative.status === 'MERGED') {
    throw new BusinessError('FAMILY_RELATIVE_INVALID', '所选亲友档案不存在、已删除或已合并，请重新选择。');
  }
  return { patient, relative };
}

function normalizeNote(note?: string) {
  const value = note?.trim() ?? '';
  if (value.length > NOTE_MAX_LENGTH) {
    throw new BusinessError('FAMILY_NOTE_TOO_LONG', `亲友关系备注不能超过 ${NOTE_MAX_LENGTH} 个字符。`);
  }
  return value || undefined;
}

async function resolveNames(
  input: FamilyRelationInput,
  before: PatientFamilyRelation | undefined,
  existingView?: { relationName: string; reverseRelationName: string },
) {
  const relationName = input.relationName.trim();
  if (!relationName) throw new BusinessError('FAMILY_RELATION_REQUIRED', '请选择亲友关系。');
  if (relationName.length > 20) throw new BusinessError('FAMILY_RELATION_TOO_LONG', '亲友关系称谓不能超过 20 个字符。');

  let type = input.relationTypeId ? await db.familyRelationTypes.get(input.relationTypeId) : undefined;
  if (type?.deletedAt) type = undefined;
  // 下拉只传称谓时也能匹配字典；兼容同一称谓在不同方向的维护方式。
  if (!type) {
    type = await db.familyRelationTypes.filter((item) => !item.deletedAt && item.name === relationName).first();
  }
  if (type) {
    if (!type.active && type.id !== before?.relationTypeId) {
      throw new BusinessError('FAMILY_RELATION_INACTIVE', '该亲友称谓已停用，请选择其他关系。');
    }
    // 称谓未改变时保留原记录中更具体的快照（如“儿子”而不是泛称“子女”）。
    if (existingView && type.id === before?.relationTypeId && relationName === existingView.relationName) {
      return { relationTypeId: type.id, relationName, reverseRelationName: existingView.reverseRelationName };
    }
    const reverseName = relationName === type.reverseName && relationName !== type.name
      ? type.name
      : type.reverseName;
    return { relationTypeId: type.id, relationName, reverseRelationName: reverseName };
  }

  if (before && existingView && relationName === existingView.relationName) {
    return { relationTypeId: before.relationTypeId, relationName, reverseRelationName: existingView.reverseRelationName };
  }
  throw new BusinessError('FAMILY_RELATION_TYPE_REQUIRED', '请选择有效的亲友关系；如新称谓尚未维护，请先点击右侧设置添加。');
}

export async function saveFamilyRelation(input: FamilyRelationInput, actorId: string, relationId?: ID): Promise<PatientFamilyRelation> {
  await requirePermission(actorId, 'module.patients', '当前员工没有维护患者亲友关系的权限。');
  await assertLinkablePatient(input.patientId, input.relativePatientId);
  const note = normalizeNote(input.note);
  const duplicate = await findFamilyRelationBetween(input.patientId, input.relativePatientId, relationId);
  if (duplicate) throw new BusinessError('FAMILY_RELATION_DUPLICATED', '这两位患者已经存在亲友关系，请直接编辑原关系。');

  const timestamp = nowIso();
  let saved!: PatientFamilyRelation;
  await db.transaction('rw', [db.familyRelations, db.familyRelationTypes, db.patients, db.outbox, db.auditEvents], async () => {
    const before = relationId ? await db.familyRelations.get(relationId) : undefined;
    if (relationId && (!before || before.deletedAt)) {
      throw new BusinessError('FAMILY_RELATION_NOT_FOUND', '亲友关系不存在或已解除，请刷新后重试。');
    }
    const reverseEditing = !!before && before.patientId === input.relativePatientId && before.relativePatientId === input.patientId;
    if (before && !reverseEditing && (before.patientId !== input.patientId || before.relativePatientId !== input.relativePatientId)) {
      throw new BusinessError('FAMILY_RELATION_PATIENT_MISMATCH', '该亲友关系不属于当前患者，或亲友对象已变更；请解除后重新添加。');
    }
    const existingView = before ? {
      relationName: reverseEditing ? before.reverseRelationName : before.relationName,
      reverseRelationName: reverseEditing ? before.relationName : before.reverseRelationName,
    } : undefined;
    const names = await resolveNames(input, before, existingView);
    // 从反向查看者一侧编辑时仍保留原记录方向，只把双向称谓互换后存储。
    const storedNames = reverseEditing
      ? { relationName: names.reverseRelationName, reverseRelationName: names.relationName }
      : names;
    saved = before
      ? {
        ...before,
        ...storedNames,
        note,
        updatedAt: timestamp,
        syncVersion: before.syncVersion + 1,
      }
      : {
        ...baseFields(),
        patientId: input.patientId,
        relativePatientId: input.relativePatientId,
        ...names,
        note,
      };
    await db.familyRelations.put(saved);
    await queueUpsert('PatientFamilyRelation', saved);
    const [patient, relative] = await Promise.all([
      db.patients.get(saved.patientId),
      db.patients.get(saved.relativePatientId),
    ]);
    await recordAudit({
      actorId,
      action: before ? 'UPDATE' : 'CREATE',
      entityType: 'PatientFamilyRelation',
      entityId: saved.id,
      summary: `${before ? '编辑' : '添加'}亲友关系：${patient?.name ?? saved.patientId} 的${saved.relationName}为 ${relative?.name ?? saved.relativePatientId}${note ? `（${note}）` : ''}`,
      before,
      after: saved,
    });
  });
  return saved;
}

/** 解除关系采用软删除，审计与历史备份仍可追溯；两位患者侧都会同时消失。 */
export async function removeFamilyRelation(relationId: ID, actorId: string): Promise<void> {
  await requirePermission(actorId, 'module.patients', '当前员工没有解除患者亲友关系的权限。');
  const timestamp = nowIso();
  await db.transaction('rw', [db.familyRelations, db.outbox, db.auditEvents], async () => {
    const before = await db.familyRelations.get(relationId);
    if (!before || before.deletedAt) throw new BusinessError('FAMILY_RELATION_NOT_FOUND', '亲友关系不存在或已解除。');
    const after: PatientFamilyRelation = {
      ...before,
      deletedAt: timestamp,
      updatedAt: timestamp,
      syncVersion: before.syncVersion + 1,
    };
    await db.familyRelations.put(after);
    await db.outbox.add({
      ...baseFields(),
      entityType: 'PatientFamilyRelation',
      entityId: relationId,
      operation: 'DELETE',
      payload: before,
      attemptCount: 0,
      status: 'PENDING',
    });
    await recordAudit({
      actorId,
      action: 'DELETE',
      entityType: 'PatientFamilyRelation',
      entityId: relationId,
      summary: `解除亲友关系：${before.patientId} 与 ${before.relativePatientId}（${before.relationName}）`,
      before,
      after,
    });
  });
}

export interface FamilyRelationTypeInput {
  id?: ID;
  name: string;
  reverseName: string;
  active: boolean;
}

export async function saveFamilyRelationType(input: FamilyRelationTypeInput, actorId: string): Promise<FamilyRelationType> {
  await requirePermission(actorId, 'action.familyRelationManage', '仅门诊管理员或被单独授权的员工可维护亲友关系称谓。');
  const name = input.name.trim();
  const reverseName = input.reverseName.trim();
  if (!name) throw new BusinessError('FAMILY_TYPE_NAME_REQUIRED', '请填写关系名称。');
  if (!reverseName) throw new BusinessError('FAMILY_TYPE_REVERSE_REQUIRED', '请填写反向称谓。');
  if (name.length > 20 || reverseName.length > 20) {
    throw new BusinessError('FAMILY_TYPE_NAME_TOO_LONG', '关系称谓不能超过 20 个字符。');
  }
  const duplicated = await db.familyRelationTypes.filter((item) =>
    !item.deletedAt && item.name === name && item.id !== input.id).first();
  if (duplicated) throw new BusinessError('FAMILY_TYPE_DUPLICATED', `关系名称「${name}」已存在。`);

  const timestamp = nowIso();
  let saved!: FamilyRelationType;
  await db.transaction('rw', [db.familyRelationTypes, db.outbox, db.auditEvents], async () => {
    const before = input.id ? await db.familyRelationTypes.get(input.id) : undefined;
    if (input.id && (!before || before.deletedAt)) {
      throw new BusinessError('FAMILY_TYPE_NOT_FOUND', '关系称谓不存在或已删除。');
    }
    saved = before
      ? { ...before, name, reverseName, active: input.active, updatedAt: timestamp, syncVersion: before.syncVersion + 1 }
      : {
        ...baseFields(),
        name,
        reverseName,
        active: input.active,
        sortOrder: await db.familyRelationTypes.count(),
      };
    await db.familyRelationTypes.put(saved);
    await queueUpsert('FamilyRelationType', saved);
    await recordAudit({
      actorId,
      action: before ? 'UPDATE' : 'CREATE',
      entityType: 'FamilyRelationType',
      entityId: saved.id,
      summary: `${before ? '编辑' : '新增'}亲友关系称谓「${name}」，反向称谓「${reverseName}」`,
      before,
      after: saved,
    });
  });
  return saved;
}

export async function deleteFamilyRelationType(id: ID, actorId: string): Promise<void> {
  await requirePermission(actorId, 'action.familyRelationManage', '仅门诊管理员或被单独授权的员工可维护亲友关系称谓。');
  await db.transaction('rw', [db.familyRelationTypes, db.familyRelations, db.outbox, db.auditEvents], async () => {
    const before = await db.familyRelationTypes.get(id);
    if (!before || before.deletedAt) throw new BusinessError('FAMILY_TYPE_NOT_FOUND', '关系称谓不存在或已删除。');
    const used = await db.familyRelations.filter((item) => !item.deletedAt && item.relationTypeId === id).count();
    if (used > 0) throw new BusinessError('FAMILY_TYPE_IN_USE', `还有 ${used} 条有效亲友关系使用该称谓，不能删除；可改为停用。`);
    const after: FamilyRelationType = { ...before, deletedAt: nowIso(), updatedAt: nowIso(), syncVersion: before.syncVersion + 1 };
    await db.familyRelationTypes.put(after);
    await db.outbox.add({
      ...baseFields(),
      entityType: 'FamilyRelationType',
      entityId: id,
      operation: 'DELETE',
      payload: before,
      attemptCount: 0,
      status: 'PENDING',
    });
    await recordAudit({
      actorId, action: 'DELETE', entityType: 'FamilyRelationType', entityId: id,
      summary: `删除亲友关系称谓「${before.name}」`, before, after,
    });
  });
}
