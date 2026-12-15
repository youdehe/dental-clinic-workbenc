import { db } from '@/data/db';
import type { ChargeCategory, ChargeMethod, ChargePackage, ChargePackageLine } from '@/domain/types';
import { nowIso } from './id';
import { recordAudit } from './audit';
import { baseFields, BusinessError, queueUpsert, requireActor } from './repository';

function requiredName(value: string, label: string, max = 40): string {
  const name = value.trim();
  if (!name) throw new BusinessError('CHARGE_NAME_REQUIRED', `请填写${label}。`);
  if (name.length > max) throw new BusinessError('CHARGE_NAME_TOO_LONG', `${label}不能超过 ${max} 个字符。`);
  return name;
}

async function assertAdmin(actorId: string) {
  const actor = await requireActor(actorId);
  if (actor.role !== 'ADMIN') throw new BusinessError('FORBIDDEN', '仅门诊管理员可维护收费目录。');
}

/** 新增或重命名收费分类。 */
export async function saveChargeCategory(input: { id?: string; name: string }, actorId: string): Promise<ChargeCategory> {
  await assertAdmin(actorId);
  const name = requiredName(input.name, '分类名称');
  return db.transaction('rw', [db.chargeCategories, db.outbox, db.auditEvents], async () => {
    const duplicated = await db.chargeCategories.filter((item) => item.name === name && item.id !== input.id).first();
    if (duplicated) throw new BusinessError('CHARGE_CATEGORY_DUPLICATED', `已存在分类「${name}」，请直接编辑该分类。`);
    const before = input.id ? await db.chargeCategories.get(input.id) : undefined;
    if (input.id && !before) throw new BusinessError('CHARGE_CATEGORY_NOT_FOUND', '分类不存在，可能已被删除。');
    const saved: ChargeCategory = before
      ? { ...before, name, updatedAt: nowIso(), syncVersion: before.syncVersion + 1 }
      : { ...baseFields(), name, sortOrder: await db.chargeCategories.count() };
    await db.chargeCategories.put(saved);
    await queueUpsert('ChargeCategory', saved);
    await recordAudit({
      actorId, action: before ? 'UPDATE' : 'CREATE', entityType: 'ChargeCategory', entityId: saved.id,
      summary: `${before ? '编辑' : '新增'}收费分类「${name}」`, before, after: saved,
    });
    return saved;
  });
}

/** 删除分类；分类下仍有收费项目时禁止删除，避免项目失去归类。 */
export async function deleteChargeCategory(id: string, actorId: string): Promise<void> {
  await assertAdmin(actorId);
  await db.transaction('rw', [db.chargeCategories, db.treatmentItems, db.outbox, db.auditEvents], async () => {
    const before = await db.chargeCategories.get(id);
    if (!before) throw new BusinessError('CHARGE_CATEGORY_NOT_FOUND', '分类不存在，可能已被删除。');
    const used = await db.treatmentItems.where('category').equals(id).count();
    if (used > 0) throw new BusinessError('CHARGE_CATEGORY_IN_USE', `该分类下还有 ${used} 个收费项目，请先调整项目分类。`);
    await db.chargeCategories.delete(id);
    await db.outbox.add({
      ...baseFields(), entityType: 'ChargeCategory', entityId: id, operation: 'DELETE',
      payload: before, attemptCount: 0, status: 'PENDING',
    });
    await recordAudit({
      actorId, action: 'DELETE', entityType: 'ChargeCategory', entityId: id,
      summary: `删除收费分类「${before.name}」`, before, after: undefined,
    });
  });
}

export async function reorderChargeCategories(ids: string[], actorId: string): Promise<void> {
  await requireActor(actorId);
  const timestamp = nowIso();
  await db.transaction('rw', [db.chargeCategories, db.outbox], async () => {
    for (let index = 0; index < ids.length; index += 1) {
      const item = await db.chargeCategories.get(ids[index]);
      if (!item || item.sortOrder === index) continue;
      const saved = { ...item, sortOrder: index, updatedAt: timestamp, syncVersion: item.syncVersion + 1 };
      await db.chargeCategories.put(saved);
      await queueUpsert('ChargeCategory', saved);
    }
  });
}

export async function saveChargeMethod(input: { id?: string; name: string }, actorId: string): Promise<ChargeMethod> {
  await assertAdmin(actorId);
  const name = requiredName(input.name, '收费方式名称', 20);
  return db.transaction('rw', [db.chargeMethods, db.outbox, db.auditEvents], async () => {
    const duplicated = await db.chargeMethods.filter((item) => item.name === name && item.id !== input.id).first();
    if (duplicated) throw new BusinessError('CHARGE_METHOD_DUPLICATED', `已存在收费方式「${name}」。`);
    const before = input.id ? await db.chargeMethods.get(input.id) : undefined;
    if (input.id && !before) throw new BusinessError('CHARGE_METHOD_NOT_FOUND', '收费方式不存在，可能已被删除。');
    const saved: ChargeMethod = before
      ? { ...before, name, updatedAt: nowIso(), syncVersion: before.syncVersion + 1 }
      : { ...baseFields(), name, sortOrder: await db.chargeMethods.count() };
    await db.chargeMethods.put(saved);
    await queueUpsert('ChargeMethod', saved);
    await recordAudit({
      actorId, action: before ? 'UPDATE' : 'CREATE', entityType: 'ChargeMethod', entityId: saved.id,
      summary: `${before ? '编辑' : '新增'}收费方式「${name}」`, before, after: saved,
    });
    return saved;
  });
}

export async function deleteChargeMethod(id: string, actorId: string): Promise<void> {
  await assertAdmin(actorId);
  await db.transaction('rw', [db.chargeMethods, db.outbox, db.auditEvents], async () => {
    const before = await db.chargeMethods.get(id);
    if (!before) throw new BusinessError('CHARGE_METHOD_NOT_FOUND', '收费方式不存在，可能已被删除。');
    await db.chargeMethods.delete(id);
    await db.outbox.add({
      ...baseFields(), entityType: 'ChargeMethod', entityId: id, operation: 'DELETE',
      payload: before, attemptCount: 0, status: 'PENDING',
    });
    await recordAudit({
      actorId, action: 'DELETE', entityType: 'ChargeMethod', entityId: id,
      summary: `删除收费方式「${before.name}」`, before, after: undefined,
    });
  });
}

export async function reorderChargeMethods(ids: string[], actorId: string): Promise<void> {
  await requireActor(actorId);
  const timestamp = nowIso();
  await db.transaction('rw', [db.chargeMethods, db.outbox], async () => {
    for (let index = 0; index < ids.length; index += 1) {
      const item = await db.chargeMethods.get(ids[index]);
      if (!item || item.sortOrder === index) continue;
      const saved = { ...item, sortOrder: index, updatedAt: timestamp, syncVersion: item.syncVersion + 1 };
      await db.chargeMethods.put(saved);
      await queueUpsert('ChargeMethod', saved);
    }
  });
}

export interface ChargePackageInput {
  id?: string;
  name: string;
  lines: ChargePackageLine[];
}

export async function saveChargePackage(input: ChargePackageInput, actorId: string): Promise<ChargePackage> {
  await assertAdmin(actorId);
  const name = requiredName(input.name, '组合名称', 60);
  const lines = input.lines.filter((line) => line.itemId && line.quantity > 0);
  if (!lines.length) throw new BusinessError('CHARGE_PACKAGE_EMPTY', '组合收费至少需要包含一个收费项目。');
  return db.transaction('rw', [db.chargePackages, db.treatmentItems, db.outbox, db.auditEvents], async () => {
    for (const line of lines) {
      const item = await db.treatmentItems.get(line.itemId);
      if (!item) throw new BusinessError('CHARGE_PACKAGE_ITEM_MISSING', '组合中包含已不存在的收费项目，请移除后保存。');
      if (item.pricingRole && item.pricingRole !== 'BASE') {
        throw new BusinessError('CHARGE_PACKAGE_CHILD_ITEM', `计价子项「${item.name}」不能单独加入组合，请将其作为所属主项目的加收选项。`);
      }
    }
    const duplicated = await db.chargePackages.filter((item) => item.name === name && item.id !== input.id).first();
    if (duplicated) throw new BusinessError('CHARGE_PACKAGE_DUPLICATED', `已存在组合「${name}」，请直接编辑该组合。`);
    const before = input.id ? await db.chargePackages.get(input.id) : undefined;
    if (input.id && !before) throw new BusinessError('CHARGE_PACKAGE_NOT_FOUND', '组合不存在，可能已被删除。');
    const saved: ChargePackage = before
      ? { ...before, name, lines, updatedAt: nowIso(), syncVersion: before.syncVersion + 1 }
      : { ...baseFields(), name, lines, sortOrder: await db.chargePackages.count() };
    await db.chargePackages.put(saved);
    await queueUpsert('ChargePackage', saved);
    await recordAudit({
      actorId, action: before ? 'UPDATE' : 'CREATE', entityType: 'ChargePackage', entityId: saved.id,
      summary: `${before ? '编辑' : '新增'}组合收费「${name}」`, before, after: saved,
    });
    return saved;
  });
}

export async function deleteChargePackage(id: string, actorId: string): Promise<void> {
  await assertAdmin(actorId);
  await db.transaction('rw', [db.chargePackages, db.outbox, db.auditEvents], async () => {
    const before = await db.chargePackages.get(id);
    if (!before) throw new BusinessError('CHARGE_PACKAGE_NOT_FOUND', '组合不存在，可能已被删除。');
    await db.chargePackages.delete(id);
    await db.outbox.add({
      ...baseFields(), entityType: 'ChargePackage', entityId: id, operation: 'DELETE',
      payload: before, attemptCount: 0, status: 'PENDING',
    });
    await recordAudit({
      actorId, action: 'DELETE', entityType: 'ChargePackage', entityId: id,
      summary: `删除组合收费「${before.name}」`, before, after: undefined,
    });
  });
}
