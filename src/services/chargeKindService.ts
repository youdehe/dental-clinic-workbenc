import { db } from '@/data/db';
import type { ChargeItemKind, TreatmentItem } from '@/domain/types';
import {
  canApplySystemKind, chargeKindInventoryFields, CHARGE_KIND_LABELS, CHARGE_KIND_RULE_VERSION,
  suggestChargeKind,
} from '@/domain/chargeKindRules';
import { nowIso } from './id';
import { recordAudit } from './audit';
import { BusinessError, queueUpsert, requireActor } from './repository';
import { assertChargeInventoryScope } from './inventoryService';

const VALID_KINDS = new Set<ChargeItemKind>(['SERVICE', 'CONSUMABLE', 'PRODUCT', 'MEMBERSHIP', 'OTHER', 'UNCONFIRMED']);

export interface ChargeKindUpdate {
  id: string;
  kind: ChargeItemKind;
  /** 列表加载时的版本；批量保存时任一版本不一致都会整批回滚。 */
  expectedSyncVersion?: number;
}

export interface ChargeKindSaveResult {
  updated: number;
  unchanged: number;
}

async function requireKindAdmin(actorId: string) {
  const actor = await requireActor(actorId);
  if (actor.role !== 'ADMIN') {
    throw new BusinessError('FORBIDDEN', '只有门诊管理员可以维护收费项目的费用性质。');
  }
  return actor;
}

function kindAuditSnapshot(item: TreatmentItem) {
  return {
    kind: item.kind,
    reviewStatus: item.reviewStatus,
    inventoryItemId: item.inventoryItemId,
    consumablePricingMode: item.consumablePricingMode,
    manualPriceReason: item.manualPriceReason,
    defaultQuantity: item.defaultQuantity,
    allowItemDiscount: item.allowItemDiscount,
    allowOrderDiscount: item.allowOrderDiscount,
    allowMembershipDiscount: item.allowMembershipDiscount,
    catalogReviewedAt: item.catalogReviewedAt,
    kindConfirmedBy: item.kindConfirmedBy,
    kindConfirmedAt: item.kindConfirmedAt,
    kindConfirmedByUserId: item.kindConfirmedByUserId,
    kindRuleVersion: item.kindRuleVersion,
    kindRuleReason: item.kindRuleReason,
  };
}

/**
 * 单项/批量人工确认费用性质。
 * 已人工确认且值未变化的重复提交按幂等成功处理，不重复写审计；
 * 系统建议转人工即使值相同也会写入人工确认来源。
 */
export async function saveChargeKinds(
  updates: ChargeKindUpdate[],
  actorId: string,
): Promise<ChargeKindSaveResult> {
  await requireKindAdmin(actorId);
  if (!Array.isArray(updates) || updates.length === 0) {
    throw new BusinessError('CHARGE_KIND_EMPTY', '请至少选择一个收费项目。');
  }
  const ids = updates.map((update) => update.id);
  if (new Set(ids).size !== ids.length) {
    throw new BusinessError('CHARGE_KIND_DUPLICATE', '同一项目在批次中重复出现，请刷新后重试。');
  }
  for (const update of updates) {
    if (!update.id || !VALID_KINDS.has(update.kind)) {
      throw new BusinessError('CHARGE_KIND_INVALID', '费用性质无效，请刷新后重新选择。');
    }
    if (update.expectedSyncVersion !== undefined
      && (!Number.isInteger(update.expectedSyncVersion) || update.expectedSyncVersion < 1)) {
      throw new BusinessError('CHARGE_KIND_VERSION_INVALID', '项目版本无效，请刷新后重试。');
    }
  }

  return db.transaction('rw', [db.treatmentItems, db.inventoryItems, db.outbox, db.auditEvents], async () => {
    const currentItems = await db.treatmentItems.bulkGet(ids);
    const timestamp = nowIso();
    let updated = 0;
    let unchanged = 0;

    for (let index = 0; index < updates.length; index += 1) {
      const update = updates[index];
      const before = currentItems[index];
      if (!before) {
        throw new BusinessError('CHARGE_KIND_ITEM_MISSING', '所选项目已被删除，整批未保存，请刷新后重新选择。');
      }
      if (update.expectedSyncVersion !== undefined && before.syncVersion !== update.expectedSyncVersion) {
        throw new BusinessError(
          'CHARGE_KIND_CONFLICT',
          `项目「${before.name}」刚被修改，整批未保存；请刷新核对后重试。`,
        );
      }
      const currentKind = before.kind ?? 'UNCONFIRMED';
      const alreadyManual = before.kindConfirmedBy === 'CLINIC_MANUAL';
      const becomingConsumable = update.kind === 'CONSUMABLE' && currentKind !== 'CONSUMABLE';
      if (update.kind === 'CONSUMABLE' && !becomingConsumable && before.inventoryItemId) {
        assertChargeInventoryScope(await db.inventoryItems.get(before.inventoryItemId), before);
      }
      if (currentKind === update.kind && alreadyManual) {
        unchanged += 1;
        continue;
      }
      const fields: Partial<TreatmentItem> = {
        kind: update.kind,
        ...chargeKindInventoryFields(update.kind),
        ...(becomingConsumable ? {
          allowItemDiscount: false,
          allowOrderDiscount: false,
          allowMembershipDiscount: false,
          inventoryItemId: undefined,
          manualPriceReason: undefined,
          consumablePricingMode: 'PURCHASE_COST' as const,
          defaultQuantity: 1,
        } : {}),
        reviewStatus: update.kind !== 'UNCONFIRMED' && before.reviewStatus === 'NEEDS_REVIEW'
          ? 'CLINIC_CUSTOM'
          : before.reviewStatus,
        catalogReviewedAt: timestamp,
        kindConfirmedBy: 'CLINIC_MANUAL',
        kindConfirmedAt: timestamp,
        kindConfirmedByUserId: actorId,
        kindRuleVersion: undefined,
        kindRuleReason: `门诊人工确认：${CHARGE_KIND_LABELS[update.kind]}`,
      };
      if (update.kind === 'CONSUMABLE' && !before.inventoryItemId && !becomingConsumable) {
        // 已是耗材但历史默认数量缺失时只补默认值，不虚构库存关联或采购价。
        fields.defaultQuantity = before.defaultQuantity ?? 1;
      }
      const saved: TreatmentItem = {
        ...before,
        ...fields,
        updatedAt: timestamp,
        syncVersion: before.syncVersion + 1,
      };
      await db.treatmentItems.put(saved);
      await queueUpsert('TreatmentItem', saved);
      await recordAudit({
        actorId,
        action: 'UPDATE',
        entityType: 'TreatmentItem',
        entityId: before.id,
        summary: `确认费用性质：${before.name} ${CHARGE_KIND_LABELS[currentKind]} → ${CHARGE_KIND_LABELS[update.kind]}`,
        before: kindAuditSnapshot(before),
        after: kindAuditSnapshot(saved),
        metadata: { source: 'CHARGE_KIND_MANUAL', batchSize: updates.length },
      });
      updated += 1;
    }
    return { updated, unchanged };
  });
}

export async function saveChargeKind(
  id: string,
  kind: ChargeItemKind,
  actorId: string,
  expectedSyncVersion?: number,
): Promise<ChargeKindSaveResult> {
  return saveChargeKinds([{ id, kind, expectedSyncVersion }], actorId);
}

/**
 * 重新扫描尚未人工确认的待确认项目。
 * 返回实际写入数量；无把握的项目保持 UNCONFIRMED，由门诊逐项处理。
 */
export async function applySystemChargeKindSuggestions(actorId: string): Promise<{ updated: number; remaining: number }> {
  await requireKindAdmin(actorId);
  return db.transaction('rw', [db.chargeCategories, db.treatmentItems, db.outbox, db.auditEvents], async () => {
    const [items, categories] = await Promise.all([
      db.treatmentItems.toArray(),
      db.chargeCategories.toArray(),
    ]);
    const categoryNames = new Map(categories.map((category) => [category.id, category.name]));
    const timestamp = nowIso();
    const changed: TreatmentItem[] = [];
    for (const item of items) {
      if (!canApplySystemKind(item)) continue;
      const suggestion = suggestChargeKind(item, categoryNames.get(item.category));
      if (!suggestion || suggestion.kind === 'UNCONFIRMED') continue;
      changed.push({
        ...item,
        kind: suggestion.kind,
        kindConfirmedBy: 'SYSTEM_RULE',
        kindConfirmedAt: timestamp,
        kindConfirmedByUserId: undefined,
        kindRuleVersion: suggestion.ruleVersion,
        kindRuleReason: suggestion.reason,
        updatedAt: timestamp,
        syncVersion: item.syncVersion + 1,
      });
    }
    for (const item of changed) {
      await db.treatmentItems.put(item);
      await queueUpsert('TreatmentItem', item);
    }
    if (changed.length) {
      await recordAudit({
        actorId,
        action: 'UPDATE',
        entityType: 'ChargeKindRule',
        entityId: CHARGE_KIND_RULE_VERSION,
        summary: `重新识别待确认费用性质：${changed.length} 项采用系统建议`,
        metadata: {
          ruleVersion: CHARGE_KIND_RULE_VERSION,
          itemIdsJson: JSON.stringify(changed.map((item) => item.id)),
          reasonsJson: JSON.stringify(changed.map((item) => ({ id: item.id, name: item.name, kind: item.kind, reason: item.kindRuleReason }))),
        },
      });
    }
    const remaining = await db.treatmentItems.filter((item) => (item.kind ?? 'UNCONFIRMED') === 'UNCONFIRMED').count();
    return { updated: changed.length, remaining };
  });
}
