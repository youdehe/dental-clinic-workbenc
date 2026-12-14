import { db } from '@/data/db';
import type { TreatmentItem } from '@/domain/types';
import { nowIso } from './id';
import { recordAudit } from './audit';
import { baseFields, BusinessError, queueUpsert, requireActor } from './repository';

export interface TreatmentItemInput {
  id?: string;
  category: string;
  code: string;
  name: string;
  price: number;
  unit: string;
  active: boolean;
  allowItemDiscount?: boolean;
  allowOrderDiscount?: boolean;
  sortOrder?: number;
}

function required(value: string, code: string, message: string): string {
  const trimmed = value.trim();
  if (!trimmed) throw new BusinessError(code, message);
  return trimmed;
}

export async function saveTreatmentItem(input: TreatmentItemInput, actorId: string): Promise<TreatmentItem> {
  await requireActor(actorId);
  const code = required(input.code, 'TREATMENT_CODE_REQUIRED', '请填写项目编码。');
  const name = required(input.name, 'TREATMENT_NAME_REQUIRED', '请填写项目名称。');
  const unit = input.unit.trim() || '次';
  if (!(await db.chargeCategories.get(input.category))) {
    throw new BusinessError('TREATMENT_CATEGORY_INVALID', '请选择有效的收费分类。');
  }
  if (!Number.isFinite(input.price) || input.price < 0) {
    throw new BusinessError('TREATMENT_PRICE_INVALID', '价格需为不小于 0 的数字。');
  }

  const duplicated = await db.treatmentItems
    .filter((item) => item.code.trim().toLowerCase() === code.toLowerCase() && item.id !== input.id)
    .first();
  if (duplicated) {
    throw new BusinessError('TREATMENT_CODE_DUPLICATED', `已存在相同编码「${duplicated.code}」，请直接编辑该项目或更换编码。`);
  }

  return db.transaction('rw', [db.treatmentItems, db.outbox, db.auditEvents], async () => {
    const timestamp = nowIso();
    const before = input.id ? await db.treatmentItems.get(input.id) : undefined;
    if (input.id && !before) throw new BusinessError('TREATMENT_ITEM_NOT_FOUND', '收费项目不存在，可能已被删除。');
    const sortOrder = input.sortOrder ?? before?.sortOrder ?? await db.treatmentItems.count();
    const fields = {
      category: input.category, code, name, price: input.price, unit, active: input.active, sortOrder,
      allowItemDiscount: input.allowItemDiscount ?? before?.allowItemDiscount ?? true,
      allowOrderDiscount: input.allowOrderDiscount ?? before?.allowOrderDiscount ?? true,
    };
    const saved: TreatmentItem = before
      ? { ...before, ...fields, updatedAt: timestamp, syncVersion: before.syncVersion + 1 }
      : { ...baseFields(), ...fields };
    await db.treatmentItems.put(saved);
    await queueUpsert('TreatmentItem', saved);
    await recordAudit({
      actorId,
      action: before ? 'UPDATE' : 'CREATE',
      entityType: 'TreatmentItem',
      entityId: saved.id,
      summary: `${before ? '编辑' : '新建'}收费项目 ${saved.name}（${saved.code}）`,
      before,
      after: saved,
    });
    return saved;
  });
}

export async function setTreatmentItemActive(id: string, active: boolean, actorId: string): Promise<TreatmentItem> {
  await requireActor(actorId);
  return db.transaction('rw', [db.treatmentItems, db.outbox, db.auditEvents], async () => {
    const before = await db.treatmentItems.get(id);
    if (!before) throw new BusinessError('TREATMENT_ITEM_NOT_FOUND', '收费项目不存在，可能已被删除。');
    const saved: TreatmentItem = { ...before, active, updatedAt: nowIso(), syncVersion: before.syncVersion + 1 };
    await db.treatmentItems.put(saved);
    await queueUpsert('TreatmentItem', saved);
    await recordAudit({
      actorId,
      action: 'UPDATE',
      entityType: 'TreatmentItem',
      entityId: id,
      summary: `${active ? '启用' : '停用'}收费项目 ${before.name}（${before.code}）`,
      before,
      after: saved,
    });
    return saved;
  });
}

export async function deleteTreatmentItem(id: string, actorId: string): Promise<void> {
  await requireActor(actorId);
  await db.transaction('rw', [db.treatmentItems, db.outbox, db.auditEvents], async () => {
    const before = await db.treatmentItems.get(id);
    if (!before) throw new BusinessError('TREATMENT_ITEM_NOT_FOUND', '收费项目不存在，可能已被删除。');
    await db.treatmentItems.delete(id);
    await db.outbox.add({
      ...baseFields(),
      entityType: 'TreatmentItem',
      entityId: id,
      operation: 'DELETE',
      payload: before,
      attemptCount: 0,
      status: 'PENDING',
    });
    await recordAudit({
      actorId,
      action: 'DELETE',
      entityType: 'TreatmentItem',
      entityId: id,
      summary: `删除收费项目 ${before.name}（${before.code}）`,
      before,
      after: undefined,
    });
  });
}

/** 切换允许单项折扣 / 允许整单折扣；写审计以便追溯价格规则变化。 */
export async function setTreatmentItemDiscount(
  id: string,
  field: 'allowItemDiscount' | 'allowOrderDiscount',
  value: boolean,
  actorId: string,
): Promise<TreatmentItem> {
  await requireActor(actorId);
  return db.transaction('rw', [db.treatmentItems, db.outbox, db.auditEvents], async () => {
    const before = await db.treatmentItems.get(id);
    if (!before) throw new BusinessError('TREATMENT_ITEM_NOT_FOUND', '收费项目不存在，可能已被删除。');
    const saved: TreatmentItem = { ...before, [field]: value, updatedAt: nowIso(), syncVersion: before.syncVersion + 1 };
    await db.treatmentItems.put(saved);
    await queueUpsert('TreatmentItem', saved);
    await recordAudit({
      actorId,
      action: 'UPDATE',
      entityType: 'TreatmentItem',
      entityId: id,
      summary: `${value ? '开启' : '关闭'}${field === 'allowItemDiscount' ? '单项折扣' : '整单折扣'}：${before.name}`,
      before,
      after: saved,
    });
    return saved;
  });
}

/** 按给定顺序重写项目排序（拖拽调整列表顺序）。 */
export async function reorderTreatmentItems(ids: string[], actorId: string): Promise<void> {
  await requireActor(actorId);
  const timestamp = nowIso();
  await db.transaction('rw', [db.treatmentItems, db.outbox], async () => {
    for (let index = 0; index < ids.length; index += 1) {
      const item = await db.treatmentItems.get(ids[index]);
      if (!item || item.sortOrder === index) continue;
      const saved = { ...item, sortOrder: index, updatedAt: timestamp, syncVersion: item.syncVersion + 1 };
      await db.treatmentItems.put(saved);
      await queueUpsert('TreatmentItem', saved);
    }
  });
}
