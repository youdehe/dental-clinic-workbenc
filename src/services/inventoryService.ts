import { db } from '@/data/db';
import type {
  InventoryBatch, InventoryCategory, InventoryItem, InventoryMovement, InventoryMovementType, MaterialCatalogItem,
} from '@/domain/types';
import { createId, nowIso } from './id';
import { recordAudit } from './audit';
import { baseFields, BusinessError, queueUpsert, requireActor } from './repository';

/** 未单独设置时，按剩余 90 天提示近效期。 */
export const DEFAULT_EXPIRY_WARN_DAYS = 90;

export interface InventoryItemInput {
  id?: string;
  sku: string;
  barcode?: string;
  name: string;
  category: InventoryItem['category'];
  specification?: string;
  brand?: string;
  unit: string;
  lowStockThreshold: number;
  upperStockThreshold?: number;
  expiryWarnDays?: number;
  trackBatch?: boolean;
  manufacturer?: string;
  approvalNo?: string;
  location?: string;
  supplier?: string;
  note?: string;
  active?: boolean;
  initialStock?: number;
  /** 采购参考价，单位分；不传保留原值，null 清空，未知价格不要填 0。 */
  purchasePriceFen?: number | null;
}

export interface InventoryMovementInput {
  itemId: string;
  type: InventoryMovementType;
  /** 入库 / 出库 / 报损为变动数量；盘点为目标库存。 */
  quantity: number;
  reason: string;
  note?: string;
  batchId?: string;
  batchNo?: string;
  producedAt?: string;
  expiryDate?: string;
  supplier?: string;
  documentNo?: string;
  patientId?: string;
  /** 本次采购单价（IN）或指定出库成本（OUT），单位分。 */
  unitCostFen?: number;
  receivableId?: string;
  receivableItemId?: string;
  treatmentItemId?: string;
  /** 收费内部出库使用；跳过手工原因必填和操作人重复校验。 */
  actorId?: string;
}

function normalizeOptional(value?: string): string | undefined {
  const trimmed = value?.trim();
  return trimmed || undefined;
}

function validateNonNegative(value: number, label: string): number {
  if (!Number.isFinite(value) || value < 0) throw new BusinessError('INVALID_NUMBER', `${label}不能为负数。`);
  return Math.round(value * 1000) / 1000;
}

/** 按本机时区取当天日期字符串，避免 UTC 偏移导致效期判断差一天。 */
export function localToday(): string {
  const date = new Date();
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** 距有效期剩余天数；未填写有效期时返回 undefined。 */
export function daysToExpiry(expiryDate?: string): number | undefined {
  if (!expiryDate) return undefined;
  const target = Date.parse(`${expiryDate}T00:00:00`);
  if (Number.isNaN(target)) return undefined;
  const today = Date.parse(`${localToday()}T00:00:00`);
  return Math.round((target - today) / 86400000);
}

function isExpired(expiryDate?: string): boolean {
  const days = daysToExpiry(expiryDate);
  return days !== undefined && days < 0;
}

function warnDaysOf(item: InventoryItem): number {
  return item.expiryWarnDays && item.expiryWarnDays > 0 ? item.expiryWarnDays : DEFAULT_EXPIRY_WARN_DAYS;
}

/** 是否有可出库的批次（未过期且有余量）。 */
export function isBatchUsable(batch: InventoryBatch): boolean {
  return batch.status === 'ACTIVE' && batch.quantity > 0;
}

export function batchStatusLabel(batch: InventoryBatch): string {
  if (batch.status === 'SCRAPPED') return '已报损';
  if (batch.status === 'EXHAUSTED') return '已用完';
  return isExpired(batch.expiryDate) ? '已过期' : '可用';
}

export async function saveInventoryItem(input: InventoryItemInput, actorId: string): Promise<InventoryItem> {
  await requireActor(actorId);
  const sku = input.sku.trim();
  const name = input.name.trim();
  const unit = input.unit.trim();
  if (!sku || !name || !unit) throw new BusinessError('ITEM_REQUIRED', '物资编号、名称和单位不能为空。');
  const threshold = validateNonNegative(input.lowStockThreshold, '低库存阈值');
  const upperThreshold = validateNonNegative(input.upperStockThreshold ?? 0, '库存上限');
  if (upperThreshold > 0 && upperThreshold < threshold) {
    throw new BusinessError('THRESHOLD_INVALID', '库存上限不能小于低库存阈值。');
  }
  const warnDays = validateNonNegative(input.expiryWarnDays ?? DEFAULT_EXPIRY_WARN_DAYS, '有效期预警天数');
  if (warnDays > 3650) throw new BusinessError('WARN_DAYS_INVALID', '有效期预警天数不应超过 3650 天。');
  const initialStock = validateNonNegative(input.initialStock ?? 0, '期初库存');
  if (input.purchasePriceFen !== undefined && input.purchasePriceFen !== null
    && (!Number.isFinite(input.purchasePriceFen) || input.purchasePriceFen < 0)) {
    throw new BusinessError('INVALID_COST', '采购参考价不能为负数。');
  }

  return db.transaction('rw', [db.inventoryItems, db.inventoryMovements, db.outbox, db.auditEvents], async () => {
    const duplicate = await db.inventoryItems.where('sku').equals(sku).first();
    if (duplicate && duplicate.id !== input.id) throw new BusinessError('SKU_DUPLICATE', '物资编号已存在，请使用唯一编号。');
    const barcode = normalizeOptional(input.barcode);
    if (barcode) {
      const normalizedBarcode = barcode.toLowerCase();
      const duplicateBarcode = await db.inventoryItems.filter((item) => item.id !== input.id
        && item.barcode?.trim().toLowerCase() === normalizedBarcode).first();
      if (duplicateBarcode) throw new BusinessError('BARCODE_DUPLICATE', `商品条码已绑定物资「${duplicateBarcode.name}」，请核对后再保存。`);
    }

    const timestamp = nowIso();
    let saved: InventoryItem;
    let openingMovement: InventoryMovement | undefined;
    const before = input.id ? await db.inventoryItems.get(input.id) : undefined;
    if (input.id && !before) throw new BusinessError('ITEM_NOT_FOUND', '物资档案不存在。');

    const shared = {
      sku,
      barcode,
      name,
      category: input.category,
      specification: normalizeOptional(input.specification),
      brand: normalizeOptional(input.brand),
      unit,
      lowStockThreshold: threshold,
      upperStockThreshold: upperThreshold > 0 ? upperThreshold : undefined,
      expiryWarnDays: Math.round(warnDays) || DEFAULT_EXPIRY_WARN_DAYS,
      trackBatch: input.trackBatch ?? false,
      manufacturer: normalizeOptional(input.manufacturer),
      approvalNo: normalizeOptional(input.approvalNo),
      location: normalizeOptional(input.location),
      supplier: normalizeOptional(input.supplier),
      note: normalizeOptional(input.note),
      purchasePriceFen: input.purchasePriceFen === undefined ? before?.purchasePriceFen : input.purchasePriceFen ?? undefined,
    };

    if (before) {
      saved = {
        ...before,
        ...shared,
        active: input.active ?? before.active,
        updatedAt: timestamp,
        syncVersion: before.syncVersion + 1,
      };
    } else {
      saved = {
        ...baseFields(),
        ...shared,
        stock: initialStock,
        active: input.active ?? true,
      };
      if (initialStock > 0) {
        openingMovement = {
          ...baseFields(),
          itemId: saved.id,
          type: 'ADJUST',
          quantity: initialStock,
          stockBefore: 0,
          stockAfter: initialStock,
          reason: '新建物资：期初库存',
          operatorId: actorId,
          occurredAt: timestamp,
          note: saved.trackBatch ? '期初库存未登记批号；后续请按批次入库' : undefined,
        };
      }
    }

    await db.inventoryItems.put(saved);
    await queueUpsert('InventoryItem', saved);
    if (openingMovement) {
      await db.inventoryMovements.add(openingMovement);
      await queueUpsert('InventoryMovement', openingMovement);
    }
    await recordAudit({
      actorId,
      action: before ? 'UPDATE' : 'CREATE',
      entityType: 'InventoryItem',
      entityId: saved.id,
      summary: `${before ? '编辑' : '新建'}库房物资：${saved.name}（${saved.sku}）`,
      before,
      after: saved,
    });
    return saved;
  });
}

export async function setInventoryItemActive(id: string, active: boolean, actorId: string): Promise<void> {
  await requireActor(actorId);
  const before = await db.inventoryItems.get(id);
  if (!before) throw new BusinessError('ITEM_NOT_FOUND', '物资档案不存在。');
  const updated: InventoryItem = { ...before, active, updatedAt: nowIso(), syncVersion: before.syncVersion + 1 };
  await db.inventoryItems.put(updated);
  await queueUpsert('InventoryItem', updated);
  await recordAudit({
    actorId, action: 'UPDATE', entityType: 'InventoryItem', entityId: id,
    summary: `${active ? '启用' : '停用'}库房物资：${before.name}`, before, after: updated,
  });
}

/** 在事务内按近效期先出扣减批次；不允许出库已过期批次。 */
async function allocateBatches(
  itemId: string,
  quantity: number,
  options: { includeExpired: boolean; preferBatchId?: string; today: string },
): Promise<{ allocations: Array<{ batch: InventoryBatch; take: number }>; untracked: number }> {
  const batches = await db.inventoryBatches.where('itemId').equals(itemId).toArray();
  const candidates = batches
    .filter((batch) => batch.quantity > 0 && batch.status === 'ACTIVE')
    .filter((batch) => options.includeExpired || !batch.expiryDate || batch.expiryDate >= options.today)
    .sort((a, b) => {
      if (options.preferBatchId) {
        if (a.id === options.preferBatchId) return -1;
        if (b.id === options.preferBatchId) return 1;
      }
      const expiryA = a.expiryDate ?? '9999-12-31';
      const expiryB = b.expiryDate ?? '9999-12-31';
      if (expiryA !== expiryB) return expiryA.localeCompare(expiryB);
      return a.receivedAt.localeCompare(b.receivedAt);
    });

  let remaining = quantity;
  const allocations: Array<{ batch: InventoryBatch; take: number }> = [];
  for (const batch of candidates) {
    if (remaining <= 0) break;
    const take = Math.round(Math.min(remaining, batch.quantity) * 1000) / 1000;
    if (take <= 0) continue;
    allocations.push({ batch, take });
    remaining = Math.round((remaining - take) * 1000) / 1000;
  }
  return { allocations, untracked: Math.max(0, remaining) };
}

function validateMovementInput(input: InventoryMovementInput): void {
  const reason = input.reason.trim();
  if (!reason) throw new BusinessError('REASON_REQUIRED', '请填写本次业务原因。');
  if (!Number.isFinite(input.quantity) || input.quantity < 0) {
    throw new BusinessError('INVALID_QUANTITY', '数量必须是不小于 0 的数字。');
  }
  if (input.type !== 'ADJUST' && input.quantity <= 0) {
    throw new BusinessError('QUANTITY_REQUIRED', '入库、出库或报损数量必须大于 0。');
  }
  if (input.unitCostFen !== undefined && (!Number.isFinite(input.unitCostFen) || input.unitCostFen < 0)) {
    throw new BusinessError('INVALID_COST', '采购单价或成本不能为负数。');
  }
}

export interface InventoryCostPool {
  item: InventoryItem;
  remaining: number;
  allocations: Array<{ batch: InventoryBatch; remaining: number }>;
  untrackedCostFen?: number;
}

/** 收费项目只能关联同一租户/门诊且仍可用的物资，避免跨工作区 ID 误扣库存。 */
export function assertChargeInventoryScope(
  item: InventoryItem | undefined,
  scope?: { tenantId?: string; clinicId?: string },
): InventoryItem {
  if (!item || item.deletedAt || !item.active
    || !scope?.tenantId || !scope?.clinicId
    || item.tenantId !== scope.tenantId || item.clinicId !== scope.clinicId) {
    throw new BusinessError('TREATMENT_INVENTORY_INVALID', '关联的库存物资不存在、已停用、已删除或不属于当前门诊，请重新选择。');
  }
  return item;
}

/** 同一收费单的多行共享一个池，前一行占用的批次不会再次分配给后一行。 */
export async function createInventoryCostPool(itemId: string): Promise<InventoryCostPool | undefined> {
  const item = await db.inventoryItems.get(itemId);
  if (!item) return undefined;
  if (item.deletedAt || !item.active) return undefined;
  const { allocations } = await allocateBatches(itemId, item.stock, {
    includeExpired: false, today: localToday(),
  });
  return {
    item,
    remaining: item.stock,
    allocations: allocations.map(({ batch, take }) => ({ batch, remaining: take })),
    untrackedCostFen: item.purchasePriceFen,
  };
}

/** 从共享池按FEFO占用数量；库存不足返回undefined，成本未知时仍占用数量但不返回虚构金额。 */
export function allocateInventoryCost(
  pool: InventoryCostPool,
  quantity: number,
): { unitCostFen?: number; totalCostFen?: number } | undefined {
  if (!Number.isFinite(quantity) || quantity <= 0 || quantity > pool.remaining + 1e-6) return undefined;
  let remaining = quantity;
  let totalCostFen = 0;
  let known = true;
  for (const allocation of pool.allocations) {
    if (remaining <= 0) break;
    const take = Math.min(remaining, allocation.remaining);
    if (take <= 0) continue;
    if (allocation.batch.purchasePriceFen === undefined) known = false;
    else totalCostFen += Math.round(allocation.batch.purchasePriceFen * take);
    allocation.remaining = Math.round((allocation.remaining - take) * 1000) / 1000;
    remaining = Math.round((remaining - take) * 1000) / 1000;
  }
  if (remaining > 1e-6) {
    if (pool.untrackedCostFen === undefined) known = false;
    else totalCostFen += Math.round(pool.untrackedCostFen * remaining);
  }
  pool.remaining = Math.round((pool.remaining - quantity) * 1000) / 1000;
  return known
    ? { unitCostFen: Math.round(totalCostFen / quantity), totalCostFen }
    : {};
}

/** 零差率参考单价：按本次出库顺序汇总实际批次成本；任一来源成本未知则返回 undefined。 */
export async function resolveInventoryPurchasePrice(itemId: string, quantity = 1): Promise<number | undefined> {
  const pool = await createInventoryCostPool(itemId);
  if (!pool) return undefined;
  return allocateInventoryCost(pool, Number.isFinite(quantity) && quantity > 0 ? quantity : 1)?.unitCostFen;
}

export async function createInventoryMovement(input: InventoryMovementInput, actorId: string): Promise<InventoryMovement> {
  await requireActor(actorId);
  return postInventoryMovement(input, actorId);
}

/** 供收费等已有事务复用；调用方负责操作人校验和同一事务边界。 */
export async function postInventoryMovement(input: InventoryMovementInput, actorId: string): Promise<InventoryMovement> {
  validateMovementInput(input);
  const reason = input.reason.trim();
  const quantity = Math.round(input.quantity * 1000) / 1000;
  return db.transaction(
    'rw',
    [db.inventoryItems, db.inventoryMovements, db.inventoryBatches, db.outbox, db.auditEvents],
    async () => {
      // 在读写事务内重新读取库存，避免连续点击或多标签页造成超卖/负库存。
      const item = await db.inventoryItems.get(input.itemId);
      if (!item) throw new BusinessError('ITEM_NOT_FOUND', '物资档案不存在。');
      if (!item.active) throw new BusinessError('ITEM_INACTIVE', '该物资已停用，请先启用再操作库存。');

      const timestamp = nowIso();
      const today = localToday();
      const beforeStock = item.stock;
      let batchesToWrite: InventoryBatch[] = [];
      let batchId: string | undefined;
      let batchNo: string | undefined;
      let expiryDate: string | undefined;
      let traceNote: string | undefined;
      let allocations: Array<{ batch: InventoryBatch; take: number }> = [];
      let allocatedCostFen = 0;
      let hasAllocatedCost = true;
      let hasUntrackedCost = true;

      if (input.receivableItemId) {
        const existingMovement = await db.inventoryMovements.where('receivableItemId').equals(input.receivableItemId).first();
        if (existingMovement) return existingMovement;
      }
      const inputCost = input.unitCostFen;

      if (input.type === 'IN') {
        const inputBatchNo = normalizeOptional(input.batchNo);
        const inputExpiry = normalizeOptional(input.expiryDate);
        if (item.trackBatch && (!inputBatchNo || !inputExpiry)) {
          throw new BusinessError('BATCH_REQUIRED', '该物资按批号管理，入库必须填写批号和有效期。');
        }
        if (inputExpiry && isExpired(inputExpiry)) {
          throw new BusinessError('BATCH_EXPIRED', '有效期早于今天，过期产品不得入库；如为历史数据请走报损流程登记。');
        }
        if (inputBatchNo) {
          const existing = await db.inventoryBatches
            .where('itemId').equals(item.id)
            .and((batch) => batch.batchNo === inputBatchNo && (batch.expiryDate ?? '') === (inputExpiry ?? '') && batch.status === 'ACTIVE')
            .first();
          if (existing) {
            const updated: InventoryBatch = {
              ...existing,
              quantity: Math.round((existing.quantity + quantity) * 1000) / 1000,
              receivedQuantity: Math.round((existing.receivedQuantity + quantity) * 1000) / 1000,
              supplier: normalizeOptional(input.supplier) ?? existing.supplier,
              purchasePriceFen: inputCost ?? existing.purchasePriceFen,
              updatedAt: timestamp,
              syncVersion: existing.syncVersion + 1,
            };
            batchesToWrite = [updated];
            batchId = updated.id;
          } else {
            const created: InventoryBatch = {
              ...baseFields(),
              itemId: item.id,
              batchNo: inputBatchNo,
              quantity,
              receivedQuantity: quantity,
              producedAt: normalizeOptional(input.producedAt),
              expiryDate: inputExpiry,
              supplier: normalizeOptional(input.supplier) ?? item.supplier,
              purchasePriceFen: inputCost,
              receivedAt: timestamp,
              status: 'ACTIVE',
            };
            batchesToWrite = [created];
            batchId = created.id;
          }
          batchNo = inputBatchNo;
          expiryDate = inputExpiry;
        }
      } else if (input.type === 'OUT' || input.type === 'SCRAP') {
        const allocationResult = await allocateBatches(item.id, quantity, {
          includeExpired: input.type === 'SCRAP',
          preferBatchId: input.batchId,
          today,
        });
        allocations = allocationResult.allocations;
        const untracked = allocationResult.untracked;
        if (input.batchId && !allocations.some((entry) => entry.batch.id === input.batchId)) {
          throw new BusinessError('BATCH_NOT_USABLE', '所选批次没有可用余量，或状态不允许该操作。');
        }
        if (input.type === 'OUT' && item.trackBatch && untracked > 0) {
          const expired = (await db.inventoryBatches.where('itemId').equals(item.id).toArray())
            .some((batch) => batch.status === 'ACTIVE' && batch.quantity > 0 && isExpired(batch.expiryDate));
          if (expired) {
            throw new BusinessError('BATCH_EXPIRED', '可用批次不足，且存在已过期批次；请先对过期批次登记报损。');
          }
        }
        if (allocations.length) {
          for (const allocation of allocations) {
            if (allocation.batch.purchasePriceFen === undefined) hasAllocatedCost = false;
            else allocatedCostFen += Math.round(allocation.batch.purchasePriceFen * allocation.take);
          }
          batchesToWrite = allocations.map(({ batch, take }) => {
            const nextQuantity = Math.round((batch.quantity - take) * 1000) / 1000;
            const nextStatus = nextQuantity <= 0
              ? (input.type === 'SCRAP' ? 'SCRAPPED' : 'EXHAUSTED')
              : 'ACTIVE';
            return { ...batch, quantity: nextQuantity, status: nextStatus, updatedAt: timestamp, syncVersion: batch.syncVersion + 1 };
          });
          batchId = allocations.length === 1 ? allocations[0].batch.id : undefined;
          batchNo = allocations.map(({ batch }) => batch.batchNo).join(' / ');
          expiryDate = allocations
            .map(({ batch }) => batch.expiryDate)
            .filter((value): value is string => Boolean(value))
            .sort()[0];
        }
        if (untracked > 0) {
          traceNote = `${untracked} ${item.unit} 未关联批次（未登记批号的历史库存）`;
          if (item.purchasePriceFen === undefined) hasUntrackedCost = false;
          else allocatedCostFen += Math.round(item.purchasePriceFen * untracked);
        }
      }

      const afterStock = input.type === 'IN'
        ? beforeStock + quantity
        : input.type === 'OUT' || input.type === 'SCRAP'
          ? beforeStock - quantity
          : quantity;
      if (afterStock < 0) {
        throw new BusinessError('INSUFFICIENT_STOCK', `库存不足：当前 ${beforeStock} ${item.unit}，本次出库 ${quantity} ${item.unit}。`);
      }
      const signedQuantity = input.type === 'OUT' || input.type === 'SCRAP'
        ? -quantity
        : input.type === 'IN' ? quantity : afterStock - beforeStock;
      const resolvedUnitCost = input.type === 'IN'
        ? inputCost
        : input.type === 'OUT'
          ? (allocations.length || item.purchasePriceFen !== undefined
              ? (hasAllocatedCost && hasUntrackedCost && quantity > 0 ? Math.round(allocatedCostFen / quantity) : undefined)
              : inputCost)
          : undefined;
      const movementCost = input.type === 'OUT'
        ? (hasAllocatedCost && hasUntrackedCost && (allocations.length || item.purchasePriceFen !== undefined)
            ? allocatedCostFen
            : inputCost !== undefined ? Math.round(inputCost * quantity) : undefined)
        : input.type === 'IN' && inputCost !== undefined ? Math.round(inputCost * quantity) : undefined;
      const movement: InventoryMovement = {
        ...baseFields(),
        itemId: item.id,
        type: input.type,
        quantity: signedQuantity,
        stockBefore: beforeStock,
        stockAfter: Math.round(afterStock * 1000) / 1000,
        reason,
        note: [normalizeOptional(input.note), traceNote].filter(Boolean).join('；') || undefined,
        operatorId: actorId,
        occurredAt: timestamp,
        batchId,
        batchNo,
        expiryDate,
        patientId: input.patientId,
        documentNo: normalizeOptional(input.documentNo),
        supplier: normalizeOptional(input.supplier),
        unitCostFen: resolvedUnitCost,
        costFen: movementCost,
        receivableId: input.receivableId,
        receivableItemId: input.receivableItemId,
        treatmentItemId: input.treatmentItemId,
      };
      const updated: InventoryItem = {
        ...item,
        stock: Math.round(afterStock * 1000) / 1000,
        purchasePriceFen: input.type === 'IN' && inputCost !== undefined ? inputCost : item.purchasePriceFen,
        updatedAt: timestamp,
        syncVersion: item.syncVersion + 1,
      };
      await db.inventoryItems.put(updated);
      await db.inventoryMovements.add(movement);
      for (const batch of batchesToWrite) {
        await db.inventoryBatches.put(batch);
        await queueUpsert('InventoryBatch', batch);
      }
      await queueUpsert('InventoryItem', updated);
      await queueUpsert('InventoryMovement', movement);
      await recordAudit({
        actorId,
        action: 'UPDATE',
        entityType: 'InventoryMovement',
        entityId: movement.id,
        summary: `库房${movementTypeLabel(input.type)}：${item.name}，${beforeStock} → ${afterStock} ${item.unit}${batchNo ? `；批号 ${batchNo}` : ''}；${reason}`,
        before: { stock: beforeStock },
        after: { stock: afterStock, movement },
      });
      return movement;
    },
  );
}

export type ScanMatchSource = 'INVENTORY' | 'MATERIAL';
export type ScanMatchedBy = 'BARCODE' | 'SKU' | 'BATCH' | 'NAME' | 'MATERIAL';

export interface ScanLookupResult {
  /** 已同步的库存物资；仅命中材料目录时为空，确认入库后再建档。 */
  item?: InventoryItem;
  material?: MaterialCatalogItem;
  batch?: InventoryBatch;
  source: ScanMatchSource;
  matchedBy: ScanMatchedBy;
}

const scanText = (value?: string) => value?.trim().toLowerCase() ?? '';

function itemMatchesMaterial(item: InventoryItem, material: MaterialCatalogItem): boolean {
  return item.name.trim() === material.name.trim()
    && scanText(item.specification) === scanText(material.specification);
}

/** 已有关联优先；否则只在同名同规格唯一，或同名目录唯一时自动匹配，避免同名多规格串档。 */
function resolveMaterialForItem(
  item: InventoryItem,
  materials: MaterialCatalogItem[],
): MaterialCatalogItem | undefined {
  const linked = materials.find((material) => material.syncedItemId === item.id);
  if (linked) return linked;
  const active = materials.filter((material) => material.active);
  const exact = active.filter((material) => itemMatchesMaterial(item, material));
  if (exact.length === 1) return exact[0];
  const sameName = active.filter((material) => scanText(material.name) === scanText(item.name));
  return sameName.length === 1 ? sameName[0] : undefined;
}

/**
 * 扫码识别：优先商品条码 / 物资编号，再匹配在用批号、库存名称和库房材料目录。
 * 目录条目只提供基础资料，不代表已有库存；同名同规格物资会自动关联，避免重复建档。
 */
export async function findInventoryByScanCode(rawCode: string): Promise<ScanLookupResult | undefined> {
  const code = rawCode.trim();
  if (!code) return undefined;
  const lower = code.toLowerCase();
  const [allItems, materials, batches] = await Promise.all([
    db.inventoryItems.toArray(),
    db.materialCatalog.toArray(),
    db.inventoryBatches.filter((batch) => batch.status === 'ACTIVE').toArray(),
  ]);
  const items = allItems.filter((item) => !item.deletedAt);
  const withMaterial = (result: Omit<ScanLookupResult, 'material' | 'source'> & { item: InventoryItem }): ScanLookupResult => ({
    ...result,
    source: 'INVENTORY',
    material: resolveMaterialForItem(result.item, materials),
  });

  const byBarcode = items.find((item) => scanText(item.barcode) === lower);
  if (byBarcode) return withMaterial({ item: byBarcode, matchedBy: 'BARCODE' });
  const bySku = items.find((item) => scanText(item.sku) === lower);
  if (bySku) return withMaterial({ item: bySku, matchedBy: 'SKU' });
  const batch = batches.find((entry) => scanText(entry.batchNo) === lower);
  if (batch) {
    const item = items.find((entry) => entry.id === batch.itemId);
    if (item) return withMaterial({ item, batch, matchedBy: 'BATCH' });
  }
  const activeMaterials = materials.filter((material) => material.active);
  const barcodeMaterials = activeMaterials.filter((entry) => scanText(entry.barcode) === lower);
  const nameMaterials = activeMaterials.filter((entry) => scanText(entry.name) === lower);
  const matchedMaterials = barcodeMaterials.length ? barcodeMaterials : nameMaterials;
  if (matchedMaterials.length === 1) {
    const material = matchedMaterials[0];
    const linked = material.syncedItemId
      ? items.find((item) => item.id === material.syncedItemId)
      : items.find((item) => itemMatchesMaterial(item, material));
    if (linked) return { item: linked, material, source: 'INVENTORY', matchedBy: 'MATERIAL' };
    return { material, source: 'MATERIAL', matchedBy: 'MATERIAL' };
  }
  if (matchedMaterials.length > 1) {
    // 多个同名 / 同条码目录条目可能对应不同规格或平台来源，交给用户明确选择。
    const linked = matchedMaterials
      .map((material) => material.syncedItemId
        ? items.find((item) => item.id === material.syncedItemId)
        : items.find((item) => itemMatchesMaterial(item, material)))
      .filter((item): item is InventoryItem => Boolean(item));
    if (linked.length === 1) {
      const material = matchedMaterials.find((entry) => entry.syncedItemId === linked[0].id)
        ?? matchedMaterials.find((entry) => itemMatchesMaterial(linked[0], entry));
      if (material) return { item: linked[0], material, source: 'INVENTORY', matchedBy: 'MATERIAL' };
    }
    return undefined;
  }

  const byName = items.find((item) => scanText(item.name) === lower);
  if (byName) return withMaterial({ item: byName, matchedBy: 'NAME' });
  return undefined;
}

/**
 * 口腔材料常用叫法 / 英文商品名 / 品牌别名。
 * 只用于扩展检索词，不修改材料标准名称，也不参与库存数量或成本计算。
 */
const MATERIAL_SEARCH_ALIASES: Record<string, string[]> = {
  粘接剂: ['粘结剂', '黏结剂', '黏接剂', ' bonding agent', 'adhesive', 'single bond', ' universal'],
  粘结剂: ['粘接剂', '黏结剂', '黏接剂', ' bonding agent', 'adhesive', 'single bond', ' universal'],
  树脂: ['复合树脂', '光固化树脂', 'resin', 'composite', 'filtek', 'z350', 'z250', 'p60'],
  根管: ['根管治疗', 'root canal', 'endodontic', 'protaper', 'waveone', 'iroot'],
  扩大针: ['根管锉', '锉', 'file', 'k-file', 'h-file', 'protaper'],
  牙胶尖: ['牙胶', 'gutta percha', 'gutta-percha', 'points'],
  拔髓针: ['神经针', 'barbed broach'],
  水门汀: ['粘固剂', '粘接剂', '粘结剂', 'cement', 'glass ionomer', 'relyx'],
  玻璃离子: ['玻璃离子水门汀', 'glass ionomer', 'fuji', 'ketac'],
  氧化锌: ['丁香油水门汀', 'zinc oxide', 'eugenol'],
  临时冠: ['临时牙冠', '暂时冠', 'temporary crown', 'protemp'],
  印模材: ['印模材料', '取模材料', 'impression', 'alginate', '硅橡胶'],
  硅橡胶: ['印模材', '加聚硅橡胶', 'silicone', 'putty', 'light body'],
  手套: ['检查手套', '丁腈手套', '乳胶手套', 'glove', 'nitrile'],
  口罩: ['医用口罩', '外科口罩', 'mask'],
  麻醉: ['局麻', '麻药', 'anesthetic', 'articaine', 'lidocaine'],
  麻药: ['麻醉', '局麻', 'anesthetic', 'articaine', 'lidocaine'],
  洗牙: ['洁牙', '洁治', 'scaler', 'scaling'],
  洁牙: ['洗牙', '洁治', 'scaler', 'scaling'],
  车针: ['牙科车针', '磨头', 'bur', 'diamond bur'],
  种植: ['种植体', 'implant', 'osstem', 'straumann', 'nobel'],
};

const BRAND_SEARCH_ALIASES: Record<string, string[]> = {
  '3m': ['3m espe', '3m deutschland', 'single bond', 'filtek', 'relyx', 'ketac', 'protemp', 'z350', 'z250', 'p60'],
  登士柏: ['dentsply', 'sirona', 'densply', 'protaper', 'waveone'],
  登士柏西诺德: ['dentsply', 'sirona'],
  卡瓦: ['kavo', 'kerr'],
  科尔: ['kerr', 'kavo'],
  义获嘉: ['ivoclar', 'vivadent'],
  蔡司: ['zeiss'],
  马尼: ['mani'],
  益锐: ['edge', 'endo'],
};

/** 组合词“品牌 + 用途”中可用于确认品牌身份的名称，不包含该品牌的产品系列。 */
const BRAND_COMPANY_ALIASES: Record<string, string[]> = {
  '3m': ['3m', '3m espe', '3m deutschland', '3m 公司'],
  登士柏: ['登士柏', 'dentsply', 'sirona', '登士柏西诺德'],
  登士柏西诺德: ['登士柏西诺德', 'dentsply sirona', 'dentsply', 'sirona'],
  卡瓦: ['卡瓦', 'kavo'],
  科尔: ['科尔', 'kerr'],
  义获嘉: ['义获嘉', 'ivoclar', 'vivadent'],
  蔡司: ['蔡司', 'zeiss'],
  马尼: ['马尼', 'mani'],
  益锐: ['益锐', 'edge'],
};

interface MaterialSearchDocument {
  name: string;
  barcode?: string;
  sku?: string;
  specification?: string;
  brand?: string;
  manufacturer?: string;
  approvalNo?: string;
  category?: InventoryCategory;
  sourcePlatform?: string;
  englishName?: string;
  note?: string;
}

function materialSearchText(entry: MaterialSearchDocument): string {
  const category = entry.category
    ? CATEGORY_SEARCH_LABELS[entry.category] ?? entry.category
    : '';
  return [
    entry.name, entry.barcode, entry.sku, entry.specification, entry.brand,
    entry.manufacturer, entry.approvalNo, category, entry.sourcePlatform,
    entry.englishName, entry.note,
  ].map(scanText).filter(Boolean).join(' ');
}

const CATEGORY_SEARCH_LABELS: Record<InventoryCategory, string> = {
  MATERIAL: '口腔材料 牙科材料 耗材',
  MEDICINE: '药品 药剂',
  CONSUMABLE: '一次性耗材 耗材',
  INSTRUMENT: '器械 工具 设备 仪器',
  OFFICE: '办公 行政',
  OTHER: '其它 其他',
};

const KNOWN_SEARCH_BRANDS = Object.keys(BRAND_SEARCH_ALIASES)
  .sort((a, b) => b.length - a.length);

function normalizeMaterialQuery(rawKeyword: string): string {
  let normalized = rawKeyword.trim().toLowerCase()
    .replace(/[，,、/／+＋]/g, ' ')
    .replace(/的/g, ' ');
  // 拆开“3M粘接剂”“登士柏根管锉”等品牌 + 用途的连续输入。
  for (const brand of KNOWN_SEARCH_BRANDS) {
    normalized = normalized.split(brand).join(` ${brand} `);
  }
  return normalized.replace(/\s+/g, ' ').trim();
}

function expandMaterialKeyword(rawKeyword: string): string[] {
  const normalized = normalizeMaterialQuery(rawKeyword);
  if (!normalized) return [];
  const tokens = normalized.split(/\s+/).filter(Boolean);
  const expanded = new Set<string>(tokens);
  for (const token of tokens) {
    for (const [alias, words] of Object.entries(MATERIAL_SEARCH_ALIASES)) {
      if (token.includes(alias) || (token.length >= 2 && alias.includes(token))) {
        for (const word of words) expanded.add(word.trim().toLowerCase());
      }
    }
    for (const [brand, words] of Object.entries(BRAND_SEARCH_ALIASES)) {
      if (token === brand || token.includes(brand) || (token.length >= 2 && brand.includes(token))) {
        expanded.add(brand);
        for (const word of words) expanded.add(word);
      }
    }
    // 常见英文品牌的无空格 / 空格写法，如 3m espe、singlebond。
    if (/^[a-z0-9]+$/.test(token)) {
      for (const words of Object.values(BRAND_SEARCH_ALIASES)) {
        for (const word of words) {
          if (word.replace(/\s+/g, '') === token) expanded.add(word);
        }
      }
    }
  }
  return [...expanded].filter(Boolean);
}

interface MaterialSearchScore {
  score: number;
  matched: number;
}

function scoreMaterialSearch(rawKeyword: string, document: MaterialSearchDocument): MaterialSearchScore {
  const keyword = normalizeMaterialQuery(rawKeyword);
  if (!keyword) return { score: 0, matched: 0 };
  const text = materialSearchText(document);
  const name = scanText(document.name);
  const tokens = keyword.split(/\s+/).filter(Boolean);

  // 多关键词（如“3M 粘接剂”）：原始词必须都有对应字段命中，避免只靠品牌召回无关商品。
  if (tokens.length > 1) {
    const identityText = [document.name, document.brand, document.manufacturer].map(scanText).join(' ');
    const allOriginalTokensMatch = tokens.every((token) => {
      const brand = KNOWN_SEARCH_BRANDS.find((entry) => entry === token);
      if (brand) {
        // 品牌 + 用途组合词必须确认品牌身份；产品系列别名只用于单品牌词扩搜。
        return (BRAND_COMPANY_ALIASES[brand] ?? [brand]).some((alias) => identityText.includes(alias));
      }
      if (text.includes(token)) return true;
      return expandMaterialKeyword(token).some((word) => word && text.includes(word));
    });
    if (!allOriginalTokensMatch) return { score: -1, matched: 0 };
  }

  let score = 0;
  let matchedGroups = 0;
  for (const token of tokens) {
    const variants = expandMaterialKeyword(token);
    let tokenBest = -1;
    for (const variant of variants) {
      if (!variant) continue;
      if (name === variant) tokenBest = Math.max(tokenBest, 120);
      else if (name.startsWith(variant)) tokenBest = Math.max(tokenBest, 90);
      else if (name.includes(variant)) tokenBest = Math.max(tokenBest, 70);
      else if (scanText(document.brand)?.includes(variant)) tokenBest = Math.max(tokenBest, 52);
      else if (scanText(document.manufacturer)?.includes(variant)) tokenBest = Math.max(tokenBest, 42);
      else if (text.includes(variant)) tokenBest = Math.max(tokenBest, 32);
    }
    if (tokenBest < 0) return { score: -1, matched: 0 };
    score += tokenBest;
    matchedGroups += 1;
  }

  // 完整连续短语优先；“粘接剂/粘结剂”等别名命中略低于原文命中。
  if (name.includes(keyword)) score += 35;
  else if (text.includes(keyword)) score += 18;
  if (scanText(document.barcode) === keyword || scanText(document.sku) === keyword) score += 160;
  if (matchedGroups === tokens.length) score += tokens.length * 6;
  return { score, matched: matchedGroups };
}

/** 名称 / 品牌 / 厂家 / 规格 / 别名检索库房材料与库存档案，供无条码时手动选择。 */
export async function searchScanMaterials(rawKeyword: string, limit = 30): Promise<ScanLookupResult[]> {
  const keyword = rawKeyword.trim();
  if (!keyword) return [];
  const [items, materials] = await Promise.all([
    db.inventoryItems.filter((item) => !item.deletedAt).toArray(),
    db.materialCatalog.filter((material) => material.active).toArray(),
  ]);
  const scored: Array<{ result: ScanLookupResult; score: number }> = [];
  const seenItems = new Set<string>();

  for (const material of materials) {
    const score = scoreMaterialSearch(keyword, material);
    if (score.score < 0) continue;
    const item = material.syncedItemId
      ? items.find((entry) => entry.id === material.syncedItemId)
      : items.find((entry) => itemMatchesMaterial(entry, material));
    if (item) seenItems.add(item.id);
    scored.push({
      result: { item, material, source: item ? 'INVENTORY' : 'MATERIAL', matchedBy: 'MATERIAL' },
      score: score.score + (item ? 4 : 0),
    });
  }
  for (const item of items) {
    if (seenItems.has(item.id)) continue;
    const score = scoreMaterialSearch(keyword, item);
    if (score.score < 0) continue;
    scored.push({ result: { item, source: 'INVENTORY', matchedBy: 'NAME' }, score: score.score + 8 });
  }

  return scored
    .sort((a, b) => b.score - a.score
      || Number(Boolean(a.result.item)) - Number(Boolean(b.result.item))
      || (a.result.material?.name ?? a.result.item?.name ?? '').localeCompare(b.result.material?.name ?? b.result.item?.name ?? '', 'zh-CN'))
    .slice(0, limit)
    .map((entry) => entry.result);
}

export interface ScanInboundInput {
  code: string;
  quantity: number;
  actorId: string;
  /** 手动选择的目录材料；优先于按编码重新识别，避免同一条码多个名称时歧义。 */
  materialId?: string;
  itemId?: string;
  sku?: string;
  barcode?: string;
  name?: string;
  category?: InventoryItem['category'];
  specification?: string;
  unit?: string;
  brand?: string;
  manufacturer?: string;
  approvalNo?: string;
  location?: string;
  purchasePriceFen?: number;
  lowStockThreshold?: number;
  expiryWarnDays?: number;
  trackBatch?: boolean;
  batchNo?: string;
  producedAt?: string;
  expiryDate?: string;
  documentNo?: string;
  supplier?: string;
  note?: string;
}

export interface ScanInboundResult {
  item: InventoryItem;
  matchedBy: ScanMatchedBy;
  batchNo?: string;
  createdItem: boolean;
  linkedMaterial: boolean;
}

/**
 * 扫码入库：可关联已有物资，也可在首次入库时把材料目录自动建成库存档案。
 * 档案创建 / 关联、条码保存与入库流水在同一事务内完成；库存只随本次入库数量增加。
 */
export async function scanInbound(input: ScanInboundInput): Promise<ScanInboundResult> {
  await requireActor(input.actorId);
  const quantity = input.quantity;
  if (!Number.isFinite(quantity) || quantity <= 0) throw new BusinessError('QUANTITY_REQUIRED', '入库数量必须大于 0。');
  if (input.purchasePriceFen !== undefined
    && (!Number.isFinite(input.purchasePriceFen) || input.purchasePriceFen < 0)) {
    throw new BusinessError('INVALID_COST', '采购单价不能为负数。');
  }
  const code = input.code.trim();

  return db.transaction(
    'rw',
    [db.inventoryItems, db.materialCatalog, db.inventoryMovements, db.inventoryBatches, db.outbox, db.auditEvents, db.users],
    async () => {
      const selectedMaterial = input.materialId
        ? await db.materialCatalog.get(input.materialId)
        : undefined;
      const matched = input.itemId
        ? await db.inventoryItems.get(input.itemId).then((entry): ScanLookupResult | undefined => entry ? { item: entry, material: selectedMaterial, source: 'INVENTORY', matchedBy: 'NAME' } : undefined)
        : selectedMaterial
          ? selectedMaterial.syncedItemId
            ? await db.inventoryItems.get(selectedMaterial.syncedItemId).then((entry): ScanLookupResult | undefined => entry ? { item: entry, material: selectedMaterial, source: 'INVENTORY', matchedBy: 'MATERIAL' } : undefined)
            : undefined
          : await findInventoryByScanCode(code);
      let material = selectedMaterial ?? matched?.material;
      let item = matched?.item;
      let createdItem = false;
      if (item && !material) {
        material = resolveMaterialForItem(item, await db.materialCatalog.toArray());
      }

      if (!item && material) {
        item = material.syncedItemId
          ? await db.inventoryItems.get(material.syncedItemId)
          : await db.inventoryItems.filter((entry) => itemMatchesMaterial(entry, material)).first();
      }
      if (!item) {
        const name = input.name?.trim() || material?.name;
        const unit = input.unit?.trim() || material?.unit;
        if (!name || !unit) throw new BusinessError('ITEM_REQUIRED', '请核对材料名称和单位后再入库。');
        const sku = input.sku?.trim() || `SM-${createId().replace(/-/g, '').slice(0, 10).toUpperCase()}`;
        const skuDuplicate = await db.inventoryItems.where('sku').equals(sku).first();
        if (skuDuplicate) throw new BusinessError('SKU_DUPLICATE', '物资编号已存在，请使用唯一编号。');
        const barcode = normalizeOptional(input.barcode) ?? material?.barcode ?? (code && !material ? code : undefined);
        if (barcode) {
          const barcodeDuplicate = await db.inventoryItems.filter((entry) => scanText(entry.barcode) === scanText(barcode)).first();
          if (barcodeDuplicate) throw new BusinessError('BARCODE_DUPLICATE', `该商品条码已绑定物资「${barcodeDuplicate.name}」，请直接选择该物资入库。`);
        }
        item = {
          ...baseFields(),
          sku,
          barcode,
          name,
          category: input.category ?? material?.category ?? 'MATERIAL',
          specification: normalizeOptional(input.specification) ?? material?.specification,
          brand: normalizeOptional(input.brand) ?? material?.brand,
          unit,
          stock: 0,
          lowStockThreshold: Math.max(0, input.lowStockThreshold ?? 0),
          expiryWarnDays: input.expiryWarnDays && input.expiryWarnDays > 0 ? input.expiryWarnDays : DEFAULT_EXPIRY_WARN_DAYS,
          trackBatch: input.trackBatch ?? material?.category === 'MEDICINE',
          manufacturer: normalizeOptional(input.manufacturer) ?? material?.manufacturer ?? material?.brand,
          approvalNo: normalizeOptional(input.approvalNo) ?? material?.approvalNo,
          location: normalizeOptional(input.location),
          supplier: normalizeOptional(input.supplier) ?? material?.supplier,
          note: material?.note,
          purchasePriceFen: input.purchasePriceFen,
          active: true,
        };
        await db.inventoryItems.put(item);
        await queueUpsert('InventoryItem', item);
        createdItem = true;
        await recordAudit({
          actorId: input.actorId,
          action: 'CREATE',
          entityType: 'InventoryItem',
          entityId: item.id,
          summary: `扫码入库时自动建立物资档案「${item.name}」，初始库存 0`,
          after: item,
        });
      }
      if (!item) throw new BusinessError('SCAN_NOT_FOUND', '未找到可入库的物资，请从库房材料中选择或新增材料。');
      if (!item.active) throw new BusinessError('ITEM_INACTIVE', '该物资已停用，请先启用再入库。');

      // 只补全/更新基础档案，不在这里直接改库存；库存统一由下方入库流水更新。
      const profilePatch: Partial<InventoryItem> = {};
      const assignText = (
        key: 'barcode' | 'name' | 'specification' | 'brand' | 'manufacturer' | 'approvalNo' | 'location',
        value?: string,
        materialValue?: string,
      ) => {
        const current = normalizeOptional(item?.[key]);
        const normalized = normalizeOptional(value);
        // 显式传入的核对值优先；未传时保留库存档案，档案为空则读取材料目录。
        const next = normalized ?? current ?? normalizeOptional(materialValue);
        if (next && current !== next) profilePatch[key] = next;
      };
      assignText('barcode', input.barcode, material?.barcode);
      assignText('name', input.name, material?.name);
      assignText('specification', input.specification, material?.specification);
      assignText('brand', input.brand, material?.brand);
      assignText('manufacturer', input.manufacturer, material?.manufacturer ?? material?.brand);
      assignText('approvalNo', input.approvalNo, material?.approvalNo);
      assignText('location', input.location);
      const nextBarcode = normalizeOptional(input.barcode);
      if (nextBarcode && nextBarcode !== item.barcode) {
        const duplicateBarcode = await db.inventoryItems.filter((entry) => entry.id !== item?.id
          && scanText(entry.barcode) === scanText(nextBarcode)).first();
        if (duplicateBarcode) throw new BusinessError('BARCODE_DUPLICATE', `该商品条码已绑定物资「${duplicateBarcode.name}」，请核对后再保存。`);
      }
      if (input.sku?.trim() && input.sku.trim() !== item.sku) {
        const nextSku = input.sku.trim();
        const duplicateSku = await db.inventoryItems.filter((entry) => entry.id !== item?.id && entry.sku === nextSku).first();
        if (duplicateSku) throw new BusinessError('SKU_DUPLICATE', '物资编号已存在，请使用唯一编号。');
        profilePatch.sku = nextSku;
      }
      const nextUnit = input.unit?.trim();
      if (nextUnit && nextUnit !== item.unit) profilePatch.unit = nextUnit;
      if (input.category && input.category !== item.category) profilePatch.category = input.category;
      if (input.lowStockThreshold !== undefined && Number.isFinite(input.lowStockThreshold) && input.lowStockThreshold >= 0) {
        profilePatch.lowStockThreshold = input.lowStockThreshold;
      }
      if (input.expiryWarnDays !== undefined && Number.isFinite(input.expiryWarnDays) && input.expiryWarnDays > 0) {
        profilePatch.expiryWarnDays = Math.round(input.expiryWarnDays);
      }
      if (input.trackBatch !== undefined) profilePatch.trackBatch = input.trackBatch;
      if (input.purchasePriceFen !== undefined) profilePatch.purchasePriceFen = input.purchasePriceFen;
      if (Object.keys(profilePatch).length) {
        const before = { ...item };
        item = { ...item, ...profilePatch, updatedAt: nowIso(), syncVersion: item.syncVersion + 1 };
        await db.inventoryItems.put(item);
        await queueUpsert('InventoryItem', item);
        await recordAudit({
          actorId: input.actorId,
          action: 'UPDATE',
          entityType: 'InventoryItem',
          entityId: item.id,
          summary: `扫码入库时核对并更新物资档案「${item.name}」`,
          before,
          after: item,
        });
      }

      let linkedMaterial = false;
      if (material && material.syncedItemId !== item.id) {
        const linked: MaterialCatalogItem = {
          ...material,
          syncedItemId: item.id,
          updatedAt: nowIso(),
          syncVersion: material.syncVersion + 1,
        };
        await db.materialCatalog.put(linked);
        await queueUpsert('MaterialCatalogItem', linked);
        linkedMaterial = true;
      }

      const batchNo = input.batchNo?.trim() || matched?.batch?.batchNo;
      const expiryDate = input.expiryDate?.trim() || matched?.batch?.expiryDate;
      await createInventoryMovement({
        itemId: item.id,
        type: 'IN',
        quantity,
        reason: '扫码入库',
        note: input.note,
        batchNo,
        producedAt: input.producedAt,
        expiryDate,
        supplier: input.supplier,
        unitCostFen: input.purchasePriceFen,
        documentNo: input.documentNo,
      }, input.actorId);
      const savedItem = await db.inventoryItems.get(item.id);
      if (!savedItem) throw new BusinessError('ITEM_NOT_FOUND', '物资档案不存在。');
      return { item: savedItem, matchedBy: matched?.matchedBy ?? (selectedMaterial ? 'MATERIAL' : 'BARCODE'), batchNo, createdItem, linkedMaterial };
    },
  );
}

export function movementTypeLabel(type: InventoryMovementType): string {
  if (type === 'IN') return '入库';
  if (type === 'OUT') return '出库';
  if (type === 'SCRAP') return '报损';
  return '盘点调整';
}

/** 某一物资的效期概况：仅统计仍有余量的在用批次。 */
export function expirySummary(item: InventoryItem, batches: InventoryBatch[]): {
  nearest?: string;
  expiredCount: number;
  warnCount: number;
} {
  const usable = batches.filter((batch) => batch.itemId === item.id && isBatchUsable(batch));
  const warnDays = warnDaysOf(item);
  const nearest = usable
    .map((batch) => batch.expiryDate)
    .filter((value): value is string => Boolean(value))
    .sort()[0];
  return {
    nearest,
    expiredCount: usable.filter((batch) => isExpired(batch.expiryDate)).length,
    warnCount: usable.filter((batch) => {
      const days = daysToExpiry(batch.expiryDate);
      return days !== undefined && days >= 0 && days <= warnDays;
    }).length,
  };
}
