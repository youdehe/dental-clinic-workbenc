import { db } from '@/data/db';
import type { ChargeItemKind, ConsumablePricingMode, TreatmentItem } from '@/domain/types';
import { nowIso } from './id';
import { recordAudit } from './audit';
import { assertPermission, baseFields, BusinessError, queueUpsert, requireActor } from './repository';
import { markPriceBookRowDeleted } from '@/data/seed';
import { TENANT_ID, CLINIC_ID } from '@/data/db';
import { chargeKindInventoryFields } from '@/domain/chargeKindRules';
import { assertChargeInventoryScope } from './inventoryService';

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
  allowMembershipDiscount?: boolean;
  kind?: ChargeItemKind;
  reviewStatus?: TreatmentItem['reviewStatus'];
  inventoryItemId?: string;
  consumablePricingMode?: ConsumablePricingMode;
  manualPriceReason?: string;
  defaultQuantity?: number;
  sortOrder?: number;
  /** 编辑弹窗中明确点击“采纳当前性质”时才确认同值系统建议。 */
  confirmKind?: boolean;
}

function required(value: string, code: string, message: string): string {
  const trimmed = value.trim();
  if (!trimmed) throw new BusinessError(code, message);
  return trimmed;
}

export async function saveTreatmentItem(input: TreatmentItemInput, actorId: string): Promise<TreatmentItem> {
  const actor = await requireActor(actorId);
  const code = required(input.code, 'TREATMENT_CODE_REQUIRED', '请填写项目编码。');
  const name = required(input.name, 'TREATMENT_NAME_REQUIRED', '请填写项目名称。');
  const unit = input.unit.trim() || '次';
  if (!(await db.chargeCategories.get(input.category))) {
    throw new BusinessError('TREATMENT_CATEGORY_INVALID', '请选择有效的收费分类。');
  }
  if (!Number.isFinite(input.price) || input.price < 0) {
    throw new BusinessError('TREATMENT_PRICE_INVALID', '价格需为不小于 0 的数字。');
  }
  if (input.defaultQuantity !== undefined
    && (!Number.isInteger(input.defaultQuantity) || input.defaultQuantity <= 0)) {
    throw new BusinessError('TREATMENT_DEFAULT_QUANTITY_INVALID', '默认数量必须为正整数。');
  }

  const normalizedName = name.replace(/\s+/g, '').toLowerCase();
  const duplicated = await db.treatmentItems
    .filter((item) => item.id !== input.id
      && item.category === input.category
      && item.code.trim().toLowerCase() === code.toLowerCase()
      && item.name.replace(/\s+/g, '').toLowerCase() === normalizedName)
    .first();
  if (duplicated) {
    throw new BusinessError('TREATMENT_CODE_DUPLICATED', '该分类下已存在相同编码和名称的收费项目，请勿重复添加。');
  }

  return db.transaction('rw', [db.treatmentItems, db.inventoryItems, db.outbox, db.auditEvents], async () => {
    const timestamp = nowIso();
    const before = input.id ? await db.treatmentItems.get(input.id) : undefined;
    if (input.id && !before) throw new BusinessError('TREATMENT_ITEM_NOT_FOUND', '收费项目不存在，可能已被删除。');
    const sortOrder = input.sortOrder ?? before?.sortOrder ?? await db.treatmentItems.count();
    const hasOwn = (field: keyof TreatmentItemInput) => Object.prototype.hasOwnProperty.call(input, field);
    const kindProvided = input.kind !== undefined;
    const validKinds: ChargeItemKind[] = ['SERVICE', 'CONSUMABLE', 'PRODUCT', 'MEMBERSHIP', 'OTHER', 'UNCONFIRMED'];
    if (kindProvided && (typeof input.kind !== 'string' || !validKinds.includes(input.kind))) {
      throw new BusinessError('CHARGE_KIND_INVALID', '费用性质无效，请刷新后重新选择。');
    }
    const kind: ChargeItemKind | undefined = !before
      ? input.kind ?? 'SERVICE'
      : kindProvided ? input.kind : before.kind;
    const kindChanged = !!before && kindProvided && kind !== (before.kind ?? 'UNCONFIRMED');
    const confirmsKind = !!before && kindProvided && kind !== 'UNCONFIRMED' && input.confirmKind === true;
    const kindTouched = kindChanged || confirmsKind;
    const wasConsumable = before?.kind === 'CONSUMABLE';
    const becomingConsumable = kind === 'CONSUMABLE' && !wasConsumable;
    if (input.manualPriceReason !== undefined && typeof input.manualPriceReason !== 'string') {
      throw new BusinessError('MANUAL_PRICE_REASON_REQUIRED', '自主定价原因格式无效，请重新填写。');
    }
    const requestedInventoryId = typeof input.inventoryItemId === 'string' ? input.inventoryItemId.trim() || undefined : undefined;
    const requestedReason = input.manualPriceReason?.trim() || undefined;
    const consumableConfigTouched = !!before && kind === 'CONSUMABLE' && (
      (hasOwn('inventoryItemId') && requestedInventoryId !== before.inventoryItemId)
      || (input.consumablePricingMode !== undefined && input.consumablePricingMode !== before.consumablePricingMode)
      || (hasOwn('manualPriceReason') && requestedReason !== before.manualPriceReason)
      || (input.defaultQuantity !== undefined && input.defaultQuantity !== before.defaultQuantity)
    );
    const defaultDiscount = kind === 'CONSUMABLE' ? false : true;
    const resolveDiscount = (value: boolean | undefined, previous: boolean | undefined): boolean | undefined => {
      if (value !== undefined) return value;
      if (!before || becomingConsumable) return defaultDiscount;
      return previous;
    };
    const nextItemDiscounts = {
      allowItemDiscount: resolveDiscount(input.allowItemDiscount, before?.allowItemDiscount),
      allowOrderDiscount: resolveDiscount(input.allowOrderDiscount, before?.allowOrderDiscount),
      allowMembershipDiscount: resolveDiscount(input.allowMembershipDiscount, before?.allowMembershipDiscount),
    };
    const discountTouched = !!before && kind === 'CONSUMABLE' && (
      (input.allowItemDiscount !== undefined && input.allowItemDiscount !== before.allowItemDiscount)
      || (input.allowOrderDiscount !== undefined && input.allowOrderDiscount !== before.allowOrderDiscount)
      || (input.allowMembershipDiscount !== undefined && input.allowMembershipDiscount !== before.allowMembershipDiscount)
    );
    if (!before || kindTouched || consumableConfigTouched || discountTouched) {
      assertPermission(actor, 'action.chargeCatalogManage', '只有被授权维护收费项目的员工可以新增项目、修改费用性质及耗材折扣、库存和定价配置。');
    }
    const manuallyClassified = kindTouched || before?.kindConfirmedBy === 'CLINIC_MANUAL';
    const reviewStatus = before?.reviewStatus === 'PRICE_PENDING' && input.price > 0
      && (!input.reviewStatus || input.reviewStatus === 'PRICE_PENDING')
      ? (before.priceBookVersion ? 'OFFICIAL' : 'CLINIC_CUSTOM')
      : before?.reviewStatus === 'NEEDS_REVIEW' && kindTouched
        ? (kind === 'UNCONFIRMED' ? 'NEEDS_REVIEW' : 'CLINIC_CUSTOM')
        : input.reviewStatus ?? before?.reviewStatus;
    const kindFields = kindTouched && kind
      ? {
          ...chargeKindInventoryFields(kind),
          kindConfirmedBy: 'CLINIC_MANUAL' as const,
          kindConfirmedAt: timestamp,
          kindConfirmedByUserId: actorId,
          kindRuleVersion: undefined,
          kindRuleReason: `门诊人工确认：${kind}`,
        }
      : {};
    const nextInventoryItemId = kind === 'CONSUMABLE'
      ? hasOwn('inventoryItemId')
        ? requestedInventoryId
        : wasConsumable ? before?.inventoryItemId : undefined
      : undefined;
    if (nextInventoryItemId) {
      assertChargeInventoryScope(await db.inventoryItems.get(nextInventoryItemId), before ?? { tenantId: TENANT_ID, clinicId: CLINIC_ID });
    }
    const inventoryFields: Partial<TreatmentItem> = kind === 'CONSUMABLE' ? {
      inventoryItemId: nextInventoryItemId,
      consumablePricingMode: input.consumablePricingMode
        ?? (wasConsumable ? before?.consumablePricingMode : 'PURCHASE_COST'),
      manualPriceReason: hasOwn('manualPriceReason') || input.consumablePricingMode === 'PURCHASE_COST'
        ? requestedReason
        : wasConsumable ? before?.manualPriceReason : undefined,
      defaultQuantity: input.defaultQuantity ?? before?.defaultQuantity ?? 1,
    } : {
      inventoryItemId: undefined,
      consumablePricingMode: undefined,
      manualPriceReason: undefined,
      defaultQuantity: undefined,
    };
    const fields = {
      category: input.category, code, name, price: input.price, unit, active: input.active, sortOrder,
      ...nextItemDiscounts,
      ...(kindProvided || !before ? { kind } : {}),
      reviewStatus,
      clinicPriceLevel: before && input.price === before.price ? before.clinicPriceLevel : undefined,
      priceAdoptedAt: before && input.price === before.price ? before.priceAdoptedAt : undefined,
      catalogReviewedAt: manuallyClassified ? timestamp : before?.catalogReviewedAt,
      ...inventoryFields,
      ...kindFields,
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
  await db.transaction('rw', [db.treatmentItems, db.outbox, db.auditEvents, db.meta], async () => {
    const before = await db.treatmentItems.get(id);
    if (!before) throw new BusinessError('TREATMENT_ITEM_NOT_FOUND', '收费项目不存在，可能已被删除。');
    if (before.priceBookVersion && before.sourceRow) await markPriceBookRowDeleted(before.sourceRow);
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
  field: 'allowItemDiscount' | 'allowOrderDiscount' | 'allowMembershipDiscount',
  value: boolean,
  actorId: string,
): Promise<TreatmentItem> {
  const actor = await requireActor(actorId);
  return db.transaction('rw', [db.treatmentItems, db.outbox, db.auditEvents], async () => {
    const before = await db.treatmentItems.get(id);
    if (!before) throw new BusinessError('TREATMENT_ITEM_NOT_FOUND', '收费项目不存在，可能已被删除。');
    if (before.kind === 'CONSUMABLE') {
      assertPermission(actor, 'action.chargeCatalogManage', '只有被授权维护收费项目的员工可以修改耗材的折扣授权。');
    }
    const saved: TreatmentItem = {
      ...before, [field]: value,
      catalogReviewedAt: before.priceBookVersion ? before.catalogReviewedAt : nowIso(),
      updatedAt: nowIso(), syncVersion: before.syncVersion + 1,
    };
    await db.treatmentItems.put(saved);
    await queueUpsert('TreatmentItem', saved);
    await recordAudit({
      actorId,
      action: 'UPDATE',
      entityType: 'TreatmentItem',
      entityId: id,
      summary: `${value ? '开启' : '关闭'}${field === 'allowItemDiscount' ? '单项折扣' : field === 'allowOrderDiscount' ? '整单折扣' : '会员折扣'}：${before.name}`,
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
