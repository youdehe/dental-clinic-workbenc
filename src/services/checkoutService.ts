import { db } from '@/data/db';
import type {
  ChargeItemKind,
  FinanceCategory,
  FinancePaymentMethod,
  MemberSettlement,
  Membership,
  Receivable,
  ReceivableItem,
} from '@/domain/types';
import { allocateIntegerAmounts, calculateDiscounts, clampPercent, discountScopeMatches, discountSnapshots, PricingSelectionError, resolvePricingSelection, type PricingOption } from '@/domain/chargePricing';
import { allocateInventoryCost, assertChargeInventoryScope, createInventoryCostPool, postInventoryMovement } from './inventoryService';
import { createId, nowIso, todayLocal } from './id';
import { recordAudit } from './audit';
import { baseFields, BusinessError, queueUpsert, requireActor } from './repository';
import { saveFinanceTransaction } from './financeService';
import {
  earnedPointsForSettlement, emptyMemberAccount, getMemberAccount,
  pointsDiscountForRedemption, postMemberLedger,
} from './memberWalletService';
import { currentMembership, effectiveMembershipDiscount, getMemberSettings } from './membershipService';
import { evaluateCoupon, returnCouponAfterReversal } from './couponService';

/** 划价明细输入；金额统一由元换算成整数分后传入，避免浮点累计误差。 */
export interface PricingLineInput {
  key: string;
  code?: string;
  name: string;
  category: string;
  categoryId?: string;
  tooth?: string;
  region?: string;
  dentistId?: string;
  nurseId?: string;
  unit?: string;
  quantity: number;
  unitPriceFen: number;
  discountPercent: number;
  treatmentItemId?: string;
  kind?: ChargeItemKind;
  pricingRole?: ReceivableItem['pricingRole'];
  pricingOptionSourceRow?: number;
  pricingOptionSourceRows?: number[];
  /** 本次选择的全部官方子项；服务端据此重算，不能只提交最终金额。 */
  pricingOptionItemIds?: string[];
  pricingOptionName?: string;
  allowItemDiscount?: boolean;
  allowOrderDiscount?: boolean;
  allowMembershipDiscount?: boolean;
  inventoryItemId?: string;
  consumablePricingMode?: 'PURCHASE_COST' | 'MANUAL';
  manualPriceReason?: string;
}

export interface CreateReceivableInput {
  /** 同一次划价提交的重试必须复用；不同提交意图使用不同键。 */
  idempotencyKey?: string;
  patientId: string;
  encounterId?: string;
  dentistId: string;
  note?: string;
  wholeDiscountPercent: number;
  lines: PricingLineInput[];
  /** 本次划价实际采用的会员权益快照；未使用时留空。 */
  membershipLevel?: Receivable['membershipLevel'];
  membershipDiscountPercent?: number;
  packageDiscount?: {
    percent: number;
    scope?: import('@/domain/types').MemberDiscountScope;
    thresholdFen?: number;
  };
}

type VerifiedMembershipPricing = {
  membership?: { level: Membership['level']; discountPercent: number };
  packageDiscount?: NonNullable<CreateReceivableInput['packageDiscount']>;
};

function sameNumber(left: number | undefined, right: number | undefined): boolean {
  return left === right || (left !== undefined && right !== undefined && Math.abs(left - right) < 1e-9);
}

function sameScope(
  left: Membership['packageScope'],
  right: Membership['packageScope'],
): boolean {
  if (left?.mode !== right?.mode) return false;
  if (!left || !right) return left === right;
  const sameSet = (a: string[] | undefined, b: string[] | undefined) => {
    const leftSet = [...new Set(a ?? [])].sort();
    const rightSet = [...new Set(b ?? [])].sort();
    return leftSet.length === rightSet.length && leftSet.every((value, index) => value === rightSet[index]);
  };
  if (!sameSet(left.treatmentItemIds, right.treatmentItemIds)) return false;
  if (!sameSet(left.categories, right.categories)) return false;
  const leftItems = (left.items ?? []).map((item) => item.treatmentItemId).filter(Boolean).sort();
  const rightItems = (right.items ?? []).map((item) => item.treatmentItemId).filter(Boolean).sort();
  return leftItems.length === rightItems.length && leftItems.every((id, index) => id === rightItems[index]);
}

/** 提交的权益只用于检测过期/伪造；实际折扣始终取自患者当前有效卡及开卡快照。 */
async function verifyMembershipPricing(input: CreateReceivableInput): Promise<VerifiedMembershipPricing> {
  const claimed = input.membershipLevel !== undefined
    || input.membershipDiscountPercent !== undefined
    || input.packageDiscount !== undefined;
  if (!claimed) return {};
  const card = currentMembership(await db.memberships.where('patientId').equals(input.patientId).toArray());
  if (!card) throw new BusinessError('MEMBERSHIP_NOT_ACTIVE', '患者没有当前有效的会员卡，不能使用会员折扣。');
  if (input.membershipLevel !== undefined && input.membershipLevel !== card.level) {
    throw new BusinessError('MEMBERSHIP_CHANGED', '会员卡等级已变化，请刷新后重新确认优惠。');
  }
  const settings = card.packageDiscountPercent === undefined ? await getMemberSettings() : undefined;
  const discountPercent = effectiveMembershipDiscount(card, settings);
  if (input.membershipDiscountPercent !== undefined && !sameNumber(input.membershipDiscountPercent, discountPercent)) {
    throw new BusinessError('MEMBERSHIP_DISCOUNT_CHANGED', '会员折扣已变化，请刷新后重新确认。');
  }
  if (card.packageDiscountPercent !== undefined) {
    const actual = {
      percent: card.packageDiscountPercent,
      scope: card.packageScope ?? { mode: 'ALL' as const },
      thresholdFen: card.packageThresholdFen ?? 0,
    };
    if (!input.packageDiscount
      || !sameNumber(input.packageDiscount.percent, actual.percent)
      || !sameNumber(input.packageDiscount.thresholdFen, actual.thresholdFen)
      || !sameScope(input.packageDiscount.scope ?? { mode: 'ALL' }, actual.scope)) {
      throw new BusinessError('PACKAGE_DISCOUNT_CHANGED', '套餐优惠范围、比例或门槛已变化，请刷新后重新确认。');
    }
    return { membership: { level: card.level, discountPercent }, packageDiscount: actual };
  }
  if (input.packageDiscount !== undefined) {
    throw new BusinessError('PACKAGE_NOT_ACTIVE', '当前会员卡没有指定套餐优惠，请刷新后重新确认。');
  }
  return { membership: { level: card.level, discountPercent } };
}

export interface MemberPaymentInput {
  balanceFen?: number;
  pointsUsed?: number;
  membershipId?: string;
  idempotencyKey?: string;
  /** 每批次最多一张；券减免与现金/余额/积分共同完成所选项目核销。 */
  couponInstanceId?: string;
}

export interface ReceiptAllocationInput {
  itemKey: string;
  amountFen: number;
}

export interface PaymentDraftInput {
  paymentMethod: FinancePaymentMethod;
  paymentMethodLabel?: string;
  amountFen: number;
}

/** 旧应收单没有明细 id 时使用稳定的兼容键；首次收款会把它写回明细。 */
export function receivableItemKey(item: ReceivableItem, index: number): string {
  return item.id || `legacy-${index + 1}`;
}

export function itemOutstandingFen(item: ReceivableItem): number {
  return Math.max(0, item.amountFen - (item.receivedFen ?? 0));
}

export function billOutstandingFen(bill: Receivable): number {
  return Math.max(0, bill.totalFen - bill.receivedFen);
}

/**
 * 将右侧实收金额按表格顺序分配到已勾选项目：前一项收满后再收后一项。
 * 返回的金额均为正整数，未分到金额的项目不出现在结果中。
 */
export function allocatePaymentSequentially(
  amountFen: number,
  rows: Array<{ itemKey: string; outstandingFen: number }>,
): ReceiptAllocationInput[] {
  let remaining = Math.max(0, Math.round(amountFen));
  const allocations: ReceiptAllocationInput[] = [];
  for (const row of rows) {
    if (remaining <= 0) break;
    const amount = Math.min(remaining, Math.max(0, row.outstandingFen));
    if (amount > 0) allocations.push({ itemKey: row.itemKey, amountFen: amount });
    remaining -= amount;
  }
  return allocations;
}

export { allocateIntegerAmounts };

/** 统一计算单项、整单和会员折扣，并把每项实际授权与费用性质写入账单快照。 */
export function buildReceivableItems(
  lines: PricingLineInput[],
  wholeDiscountPercent: number,
  membership?: { level: NonNullable<ReceivableItem['membershipLevel']>; discountPercent: number },
  packageDiscount?: CreateReceivableInput['packageDiscount'],
): { items: ReceivableItem[]; originalFen: number; totalFen: number; discountFen: number } {
  // 套餐折扣是会员优惠的独立阶段：套餐生效或未达门槛时，都不能再叠加普通会员折扣。
  const pricing = calculateDiscounts(
    lines,
    wholeDiscountPercent,
    packageDiscount ? 100 : membership?.discountPercent ?? 100,
    packageDiscount,
  );
  const items = lines.map((line, index): ReceivableItem => ({
    id: createId('ri'),
    name: line.name.trim(),
    category: line.category || '其他',
    categoryId: line.categoryId,
    code: line.code || undefined,
    tooth: line.tooth || undefined,
    region: line.region || undefined,
    dentistId: line.dentistId || undefined,
    nurseId: line.nurseId || undefined,
    unit: line.unit || undefined,
    quantity: Math.max(1, Math.round(line.quantity)),
    unitPriceFen: Math.max(0, Math.round(line.unitPriceFen)),
    discountPercent: line.allowItemDiscount === false ? 100 : clampPercent(line.discountPercent),
    membershipLevel: membership?.level,
    membershipDiscountPercent: membership?.discountPercent,
    packageDiscountPercent: packageDiscount && pricing.packageThresholdMet
      && line.allowMembershipDiscount !== false
      && discountScopeMatches(packageDiscount.scope, line)
      ? packageDiscount.percent : undefined,
    packageScope: packageDiscount?.scope,
    packageThresholdFen: packageDiscount?.thresholdFen ?? 0,
    amountFen: pricing.itemAmountsFen[index],
    receivedFen: 0,
    treatmentItemId: line.treatmentItemId,
    kind: line.kind,
    pricingRole: line.pricingRole,
    pricingOptionSourceRow: line.pricingOptionSourceRow,
    pricingOptionSourceRows: line.pricingOptionSourceRows,
    pricingOptionName: line.pricingOptionName,
    ...discountSnapshots(line),
    inventoryItemId: line.inventoryItemId,
    inventoryDeducted: false,
    consumablePricingMode: line.consumablePricingMode,
    manualPriceReason: line.manualPriceReason,
  }));

  return {
    items,
    originalFen: pricing.originalFen,
    totalFen: pricing.totalFen,
    discountFen: Math.max(0, pricing.originalFen - pricing.totalFen),
  };
}

async function nextBillNo(issuedAt: string): Promise<string> {
  const prefix = `AR-${issuedAt.replaceAll('-', '')}-`;
  const rows = await db.receivables.filter((bill) => bill.billNo.startsWith(prefix)).toArray();
  const sequence = rows.reduce((max, bill) => {
    const value = Number(bill.billNo.slice(prefix.length));
    return Number.isInteger(value) ? Math.max(max, value) : max;
  }, 0) + 1;
  return `${prefix}${String(sequence).padStart(3, '0')}`;
}

/**
 * 同一就诊重复划价时追加到当前未作废应收单，保留已有明细的已收金额。
 * 这样分次处置不会生成一串无法区分的账单，也不会覆盖既往收款。
 */
export async function createOrAppendReceivable(
  input: CreateReceivableInput,
  actorId: string,
): Promise<{ bill: Receivable; appended: boolean }> {
  await requireActor(actorId);
  // 后续会按权威目录补全行字段；先深拷贝，确保幂等哈希基于调用方原始内容且不改写调用对象。
  input = { ...input, lines: input.lines.map((line) => ({ ...line })) };
  if (!(await db.patients.get(input.patientId))) {
    throw new BusinessError('PATIENT_NOT_FOUND', '关联患者不存在。');
  }
  if (input.encounterId) {
    const encounter = await db.encounters.get(input.encounterId);
    if (!encounter) throw new BusinessError('ENCOUNTER_NOT_FOUND', '就诊记录不存在，请关闭弹窗后重新进入。');
    if (encounter.patientId !== input.patientId) {
      throw new BusinessError('ENCOUNTER_PATIENT_MISMATCH', '就诊记录与患者不一致，请刷新后重新选择。');
    }
  }
  if (!input.lines.length) throw new BusinessError('RECEIVABLE_ITEMS_REQUIRED', '请至少添加一个处置项目。');
  for (const line of input.lines) {
    if (!Number.isFinite(line.quantity) || line.quantity <= 0 || Math.round(line.quantity) !== line.quantity) {
      throw new BusinessError('INVALID_QUANTITY', `项目「${line.name}」的数量必须为正整数。`);
    }
    if (!Number.isFinite(line.unitPriceFen) || line.unitPriceFen < 0) {
      throw new BusinessError('INVALID_PRICE', `项目「${line.name}」的单价无效。`);
    }
    // 在任何 JSON.stringify（幂等哈希）之前拦截异常原因，避免 BigInt/循环对象产生原生 TypeError。
    if (line.manualPriceReason !== undefined && typeof line.manualPriceReason !== 'string') {
      throw new BusinessError('MANUAL_PRICE_REASON_REQUIRED', `项目「${line.name}」的自主定价原因格式无效，请重新填写。`);
    }
  }
  let membership = input.membershipLevel && input.membershipDiscountPercent !== undefined
    ? { level: input.membershipLevel, discountPercent: input.membershipDiscountPercent }
    : undefined;
  let packageDiscount = input.packageDiscount;
  let built = buildReceivableItems(input.lines, input.wholeDiscountPercent, membership, packageDiscount);
  if (built.totalFen <= 0) {
    throw new BusinessError('RECEIVABLE_AMOUNT_INVALID', '应收金额需大于 0，请检查数量与折扣。');
  }
  const issuedAt = todayLocal();
  const note = input.note?.trim() || undefined;
  const requestHash = JSON.stringify({
    patientId: input.patientId, encounterId: input.encounterId, dentistId: input.dentistId,
    wholeDiscountPercent: input.wholeDiscountPercent, note, lines: input.lines,
    membershipLevel: input.membershipLevel, membershipDiscountPercent: input.membershipDiscountPercent,
    packageDiscount: input.packageDiscount,
  });

  return db.transaction('rw', [
    db.receivables, db.receivableSubmissions, db.patients, db.encounters, db.outbox, db.auditEvents,
    db.inventoryItems, db.inventoryBatches, db.inventoryMovements, db.treatmentItems, db.chargeCategories,
    db.memberships, db.memberSettings,
  ], async () => {
    if (input.idempotencyKey) {
      const previous = await db.receivableSubmissions.get(input.idempotencyKey);
      if (previous) {
        if (previous.requestHash !== requestHash) {
          throw new BusinessError('IDEMPOTENCY_KEY_REUSED', '该提交标识已用于不同收费内容，请刷新后重新确认。');
        }
        const bill = await db.receivables.get(previous.receivableId);
        if (!bill) throw new BusinessError('RECEIVABLE_NOT_FOUND', '已提交的应收单不存在，请核对数据备份。');
        return { bill, appended: previous.appended, idempotent: true };
      }
    }
    const verifiedMembership = await verifyMembershipPricing(input);
    membership = verifiedMembership.membership;
    packageDiscount = verifiedMembership.packageDiscount;
    // 所有新收费行必须来自有效目录；旧账单只在读取/收款时兼容无ID明细。
    const costPools = new Map<string, Awaited<ReturnType<typeof createInventoryCostPool>>>();
    for (const line of input.lines) {
      if (!line.treatmentItemId) {
        throw new BusinessError('TREATMENT_ITEM_REQUIRED', `项目「${line.name}」缺少有效收费项目ID，请从收费目录重新添加。`);
      }
      const catalogItem = await db.treatmentItems.get(line.treatmentItemId);
      if (!catalogItem) throw new BusinessError('TREATMENT_ITEM_NOT_FOUND', `收费项目「${line.name}」不存在，请刷新后重新选择。`);
      if (!catalogItem.active) throw new BusinessError('TREATMENT_ITEM_INACTIVE', `收费项目「${catalogItem.name}」已停用，请移除后重新选择。`);
      let resolved;
      try {
        const optionIds = line.pricingOptionItemIds ?? [];
        const optionItems = optionIds.length ? await db.treatmentItems.bulkGet(optionIds) : [];
        if (optionItems.some((option) => !option)) {
          throw new PricingSelectionError('PRICING_OPTION_NOT_FOUND', `「${catalogItem.name}」的计价选项不存在，请重新选择。`);
        }
        const options: PricingOption[] = optionItems.filter((option): option is NonNullable<typeof option> => !!option).map((option) => ({
          sourceRow: option.sourceRow!, parentSourceRow: option.parentSourceRow, role: option.pricingRole ?? 'BASE',
          name: option.name, code: option.code, priceFen: Math.round(option.price * 100),
          reviewStatus: option.reviewStatus, active: option.active,
        }));
        resolved = resolvePricingSelection(catalogItem, options);
      } catch (error) {
        if (error instanceof PricingSelectionError) throw new BusinessError(error.code, error.message);
        throw error;
      }
      const inventoryItemId = catalogItem.inventoryItemId;
      const isConsumable = catalogItem.kind === 'CONSUMABLE';
      if (isConsumable && inventoryItemId) {
        assertChargeInventoryScope(await db.inventoryItems.get(inventoryItemId), catalogItem);
      }
      const stockedConsumable = isConsumable && !!inventoryItemId;
      const pricingMode = isConsumable
        ? (catalogItem.consumablePricingMode === 'MANUAL' || line.consumablePricingMode === 'MANUAL'
          ? 'MANUAL' : 'PURCHASE_COST')
        : undefined;
      let expectedUnitPriceFen = pricingMode === 'MANUAL' ? Math.round(line.unitPriceFen) : resolved.unitPriceFen;
      if (stockedConsumable && inventoryItemId) {
        let pool = costPools.get(inventoryItemId);
        if (pool === undefined) {
          pool = await createInventoryCostPool(inventoryItemId);
          costPools.set(inventoryItemId, pool);
        }
        if (!pool) throw new BusinessError('INVENTORY_ITEM_NOT_FOUND', `耗材「${catalogItem.name}」关联的库存物资不存在，请重新关联。`);
        const allocated = allocateInventoryCost(pool, line.quantity);
        if (!allocated) {
          throw new BusinessError('INSUFFICIENT_STOCK', `耗材「${catalogItem.name}」可用库存不足，本次全部项目未收费、未出库。`);
        }
        if (pricingMode === 'PURCHASE_COST') {
          if (allocated.unitCostFen === undefined) {
            throw new BusinessError('PURCHASE_COST_REQUIRED', `耗材「${catalogItem.name}」尚未登记采购价。请先入库补录，或改为自主定价并填写原因。`);
          }
          expectedUnitPriceFen = allocated.unitCostFen;
        }
      }
      if (pricingMode !== 'MANUAL' && Math.round(line.unitPriceFen) !== expectedUnitPriceFen) {
        throw new BusinessError('PRICE_CHANGED', `项目「${catalogItem.name}」的价格、采购成本或计价选项已变化，请刷新后重新确认。`);
      }
      line.name = resolved.pricingRole === 'EXTENSION' || resolved.pricingRole === 'REDUCTION' ? resolved.name : catalogItem.name;
      line.code = resolved.code;
      line.unitPriceFen = expectedUnitPriceFen;
      line.pricingRole = resolved.pricingRole;
      line.pricingOptionSourceRow = resolved.pricingOptionSourceRow;
      line.pricingOptionSourceRows = resolved.pricingOptionSourceRows;
      line.pricingOptionName = resolved.pricingOptionName;
      line.kind = catalogItem.kind ?? 'UNCONFIRMED';
      const categoryId = typeof catalogItem.category === 'string' && catalogItem.category ? catalogItem.category : undefined;
      line.categoryId = categoryId;
      // 历史目录可能缺少 category；不能把 undefined 传给 Dexie Table.get。
      if (categoryId) {
        line.category = (await db.chargeCategories.get(categoryId))?.name ?? line.category;
      }
      line.inventoryItemId = stockedConsumable ? inventoryItemId : undefined;
      line.consumablePricingMode = pricingMode;
      const rawReason: unknown = line.manualPriceReason;
      line.manualPriceReason = isConsumable && pricingMode === 'MANUAL'
        ? rawReason === undefined
          ? typeof catalogItem.manualPriceReason === 'string' ? catalogItem.manualPriceReason : undefined
          : typeof rawReason === 'string' ? rawReason.trim() || undefined : undefined
        : undefined;
      line.allowItemDiscount = catalogItem.allowItemDiscount;
      line.allowOrderDiscount = catalogItem.allowOrderDiscount;
      line.allowMembershipDiscount = catalogItem.allowMembershipDiscount;
    }
    built = buildReceivableItems(input.lines, input.wholeDiscountPercent, membership, packageDiscount);
    if (built.totalFen <= 0 || built.items.some((item) => !Number.isInteger(item.amountFen) || item.amountFen < 0)) {
      throw new BusinessError('RECEIVABLE_AMOUNT_INVALID', '应收金额需大于0，且分摊明细不能为负数；请检查价格、数量与折扣。');
    }
    for (const line of input.lines) {
      if (line.kind === 'CONSUMABLE' && line.consumablePricingMode === 'MANUAL'
        && !line.manualPriceReason?.trim()) {
        throw new BusinessError('MANUAL_PRICE_REASON_REQUIRED', `耗材「${line.name}」采用自主定价时必须填写原因。`);
      }
    }
    const before = input.encounterId
      ? await db.receivables.where('encounterId').equals(input.encounterId)
        .and((bill) => bill.status !== 'VOID' && !bill.deletedAt && bill.patientId === input.patientId)
        .reverse().sortBy('createdAt')
        .then((rows) => rows[0])
      : undefined;
    if (input.encounterId) {
      const conflictingBill = await db.receivables.where('encounterId').equals(input.encounterId)
        .and((bill) => bill.status !== 'VOID' && !bill.deletedAt && bill.patientId !== input.patientId)
        .first();
      if (conflictingBill) {
        throw new BusinessError('RECEIVABLE_PATIENT_MISMATCH', '该就诊已关联其他患者的应收单，已停止追加；请核对患者和就诊记录。');
      }
    }
    const timestamp = nowIso();
    let saved: Receivable;

    if (before) {
      const existingItems = normalizeLegacyReceived(before).items;
      const originalFen = (before.originalFen
        ?? existingItems.reduce((sum, item) => sum + item.unitPriceFen * item.quantity, before.totalFen))
        + built.originalFen;
      const totalFen = before.totalFen + built.totalFen;
      const receivedFen = before.receivedFen;
      saved = {
        ...before,
        items: [...existingItems, ...built.items],
        originalFen,
        totalFen,
        discountFen: Math.max(0, originalFen - totalFen),
        wholeDiscountPercent: undefined,
        receivedFen,
        status: receivedFen <= 0 ? 'OPEN' : receivedFen >= totalFen ? 'PAID' : 'PARTIAL',
        note: note || before.note,
        membershipLevel: membership?.level ?? before.membershipLevel,
        membershipDiscountPercent: membership?.discountPercent ?? before.membershipDiscountPercent,
        paidAt: receivedFen >= totalFen ? before.paidAt : undefined,
        updatedAt: timestamp,
        syncVersion: before.syncVersion + 1,
      };
    } else {
      saved = {
        ...baseFields(),
        billNo: await nextBillNo(issuedAt),
        patientId: input.patientId,
        encounterId: input.encounterId,
        dentistId: input.dentistId,
        issuedAt,
        items: built.items,
        originalFen: built.originalFen,
        totalFen: built.totalFen,
        receivedFen: 0,
        discountFen: built.discountFen,
        wholeDiscountPercent: clampPercent(input.wholeDiscountPercent),
        status: 'OPEN',
        note,
        openedAt: timestamp,
        membershipLevel: membership?.level,
        membershipDiscountPercent: membership?.discountPercent,
      };
    }

    for (const item of built.items) {
      if (item.kind !== 'CONSUMABLE' || !item.inventoryItemId) continue;
      await postInventoryMovement({
        itemId: item.inventoryItemId,
        type: 'OUT',
        quantity: item.quantity,
        reason: `收费划价出库：${item.name}`,
        note: `应收单 ${saved.billNo}`,
        patientId: input.patientId,
        receivableId: saved.id,
        receivableItemId: item.id,
        treatmentItemId: item.treatmentItemId,
        documentNo: saved.billNo,
      }, actorId);
      item.inventoryDeducted = true;
    }
    // 出库成功后再持久化“已出库”快照；若任一步失败，整个事务连同应收一起回滚。
    await db.receivables.put(saved);
    await queueUpsert('Receivable', saved);
    await recordAudit({
      actorId,
      action: before ? 'UPDATE' : 'CREATE',
      entityType: 'Receivable',
      entityId: saved.id,
      summary: `${before ? '追加划价项目到' : '建立'}应收单 ${saved.billNo}，本次应收 ${built.totalFen / 100} 元`,
      before,
      after: saved,
    });
    if (input.idempotencyKey) {
      const timestamp = nowIso();
      await db.receivableSubmissions.put({
        id: input.idempotencyKey, tenantId: saved.tenantId, clinicId: saved.clinicId,
        createdAt: timestamp, updatedAt: timestamp, syncVersion: 1,
        patientId: input.patientId, encounterId: input.encounterId, requestHash,
        receivableId: saved.id, appended: !!before,
      });
    }
    return { bill: saved, appended: !!before };
  });
}

/** 旧账单只有账单级已收金额；首次按项目收款前按明细金额比例补全，避免把历史已收当成欠费。 */
export function normalizeLegacyReceived(bill: Receivable): Receivable {
  const missingReceived = bill.items.some((item) => item.receivedFen === undefined);
  if (!missingReceived) return bill;
  const allMissing = bill.items.every((item) => item.receivedFen === undefined);
  if (!allMissing) {
    return {
      ...bill,
      items: bill.items.map((item) => ({ ...item, id: item.id || createId('ri'), receivedFen: item.receivedFen ?? 0 })),
    };
  }
  const amounts = bill.items.map((item) => item.amountFen);
  const distributed = allocateIntegerAmounts(amounts, Math.min(bill.receivedFen, bill.totalFen));
  return {
    ...bill,
    items: bill.items.map((item, index) => ({
      ...item,
      id: item.id || `legacy-${index + 1}`,
      receivedFen: distributed[index] ?? 0,
    })),
  };
}

function categoryForItems(items: ReceivableItem[]): FinanceCategory {
  const categories = new Set(items.map((item) => item.category));
  if (categories.size !== 1) return 'TREATMENT';
  const category = [...categories][0];
  if (/影像|检查|检验/.test(category)) return 'EXAM';
  if (/牙周|洁牙/.test(category)) return 'HYGIENE';
  if (/药品|耗材|商品/.test(category)) return 'MEDICINE';
  return 'TREATMENT';
}

/**
 * 按所选明细收款。allocations 是每个项目本次收取的金额，payments 是支付方式拆分；
 * 两者必须相等，且不能超过项目未收金额或整单欠费。
 */
export interface ReceivePaymentResult {
  bill: Receivable;
  settlement: MemberSettlement;
}

export async function receiveReceivablePayment(input: {
  billId: string;
  actorId: string;
  allocations: ReceiptAllocationInput[];
  payments: PaymentDraftInput[];
  memberPayment?: MemberPaymentInput;
}): Promise<Receivable> {
  return (await receiveReceivablePaymentWithSettlement(input)).bill;
}

export async function receiveReceivablePaymentWithSettlement(input: {
  billId: string;
  actorId: string;
  allocations: ReceiptAllocationInput[];
  payments: PaymentDraftInput[];
  memberPayment?: MemberPaymentInput;
}): Promise<ReceivePaymentResult> {
  await requireActor(input.actorId);
  const allocationMap = new Map<string, number>();
  for (const allocation of input.allocations) {
    if (!Number.isSafeInteger(allocation.amountFen) || allocation.amountFen < 0) {
      throw new BusinessError('PAYMENT_AMOUNT_INVALID', '项目核销金额无效。');
    }
    if (allocation.amountFen === 0 && !input.memberPayment?.couponInstanceId) continue;
    if (allocationMap.has(allocation.itemKey)) {
      throw new BusinessError('PAYMENT_DUPLICATE_ITEM', '同一收费项目不能重复提交，请刷新后重试。');
    }
    allocationMap.set(allocation.itemKey, allocation.amountFen);
  }
  if (!allocationMap.size) throw new BusinessError('PAYMENT_ITEM_REQUIRED', '请至少选择一个要收款的项目并填写本次金额。');

  const cashFen = input.payments.reduce((sum, payment) => sum + payment.amountFen, 0);
  if (input.payments.some((payment) => (
    !Number.isSafeInteger(payment.amountFen) || payment.amountFen < 0
  ))) {
    throw new BusinessError('PAYMENT_METHOD_INVALID', '每笔收款金额需为不小于 0 的整数分。');
  }
  const positivePayments = input.payments.filter((payment) => payment.amountFen > 0);
  if (input.payments.some((payment) => payment.amountFen === 0) || positivePayments.length !== input.payments.length) {
    throw new BusinessError('PAYMENT_METHOD_INVALID', '金额为 0 的支付方式请移除，不需要提交。');
  }
  const balanceFen = input.memberPayment?.balanceFen ?? 0;
  const pointsUsed = input.memberPayment?.pointsUsed ?? 0;
  if (!Number.isSafeInteger(balanceFen) || balanceFen < 0 || !Number.isSafeInteger(pointsUsed) || pointsUsed < 0) {
    throw new BusinessError('MEMBER_PAYMENT_INVALID', '会员余额或积分使用数量无效。');
  }
  const selectedTotal = [...allocationMap.values()].reduce((sum, value) => sum + value, 0);
  if (!positivePayments.length && balanceFen === 0 && pointsUsed === 0 && !input.memberPayment?.couponInstanceId) {
    throw new BusinessError('PAYMENT_METHOD_REQUIRED', '请至少选择一种支付方式。');
  }

  return db.transaction('rw', db.tables, async () => {
    if (input.memberPayment?.idempotencyKey) {
      const duplicate = await db.memberSettlements.where('idempotencyKey')
        .equals(input.memberPayment.idempotencyKey).first();
      if (duplicate) {
        const bill = await db.receivables.get(duplicate.billId);
        if (bill) return { bill, settlement: duplicate };
        throw new BusinessError('IDEMPOTENT_BILL_NOT_FOUND', '已提交的收款批次无法找到对应账单，请刷新核对。');
      }
    }
    const current = await db.receivables.get(input.billId);
    if (!current || current.deletedAt || current.status === 'VOID') {
      throw new BusinessError('RECEIVABLE_NOT_FOUND', '应收单不存在或已作废，不能继续收款。');
    }
    const normalized = normalizeLegacyReceived(current);
    const items = normalized.items.map((item, index) => ({
      ...item,
      id: receivableItemKey(item, index),
    }));
    const selectedItems: ReceivableItem[] = [];
    const selectedIndexes: number[] = [];
    for (const [key, amountFen] of allocationMap) {
      const index = items.findIndex((item, itemIndex) => receivableItemKey(item, itemIndex) === key);
      if (index < 0) throw new BusinessError('PAYMENT_ITEM_NOT_FOUND', '所选收费项目已变化，请刷新后重新选择。');
      const item = items[index];
      if (amountFen > itemOutstandingFen(item)) {
        throw new BusinessError('PAYMENT_ITEM_OVER', `「${item.name}」本次收款不能超过未收金额 ${itemOutstandingFen(item) / 100} 元。`);
      }
      selectedItems.push(item);
      selectedIndexes.push(index);
    }

    const outstanding = billOutstandingFen(current);
    if (selectedTotal > outstanding) {
      throw new BusinessError('PAYMENT_BILL_OVER', `本次收款不能超过整单欠费 ${outstanding / 100} 元。`);
    }

    let couponDiscountFen = 0;
    let coupon = input.memberPayment?.couponInstanceId
      ? await db.couponInstances.get(input.memberPayment.couponInstanceId)
      : undefined;
    if (input.memberPayment?.couponInstanceId && (!coupon || coupon.deletedAt)) {
      throw new BusinessError('COUPON_NOT_FOUND', '所选优惠券不存在，请刷新后重试。');
    }
    const membershipRowsForCoupon = await db.memberships.where('patientId').equals(current.patientId).toArray();
    const membershipForCoupon = currentMembership(membershipRowsForCoupon);
    const settingsForCoupon = await getMemberSettings();
    const currentMemberPercent = membershipForCoupon
      ? membershipForCoupon.packageDiscountPercent ?? settingsForCoupon.levels[membershipForCoupon.level]?.discountPercent ?? 100
      : 100;
    const memberDiscountUsed = selectedItems.some((item) => {
      if (item.packageDiscountPercent !== undefined) return item.packageDiscountPercent < 100;
      if (item.membershipDiscountPercent !== undefined) return item.membershipDiscountPercent < 100;
      // 更早的账单没有折扣快照；仅在没有明确“不参与会员优惠”标记时按当前卡保守判断。
      return item.membershipDiscountAllowed !== false && currentMemberPercent < 100;
    });
    let couponEvaluations: Array<{ itemKey: string; amountFen: number }> = [];
    if (coupon) {
      if (coupon.patientId !== current.patientId) throw new BusinessError('COUPON_PATIENT_MISMATCH', '所选优惠券不属于当前患者。');
      const template = await db.couponTemplates.get(coupon.templateId);
      const evaluation = evaluateCoupon(coupon, selectedItems.map((item, position) => ({
        key: receivableItemKey(item, selectedIndexes[position]), treatmentItemId: item.treatmentItemId, code: item.code,
        category: item.category, outstandingFen: itemOutstandingFen(item),
        membershipDiscountAllowed: item.membershipDiscountAllowed,
      })), {
        patientId: current.patientId,
        templateActive: !!template?.active && !template.deletedAt,
        membershipDiscountUsed: memberDiscountUsed,
      });
      if (!evaluation.available) throw new BusinessError('COUPON_NOT_USABLE', evaluation.reason ?? '当前优惠券不可用。');
      couponDiscountFen = evaluation.discountFen;
      couponEvaluations = evaluation.allocations;
      const couponByKey = new Map(couponEvaluations.map((row) => [row.itemKey, row.amountFen]));
      for (let position = 0; position < selectedIndexes.length; position += 1) {
        const index = selectedIndexes[position];
        const item = items[index];
        const originalOutstanding = itemOutstandingFen(selectedItems[position]);
        const itemKey = receivableItemKey(item, index);
        const paidAmount = allocationMap.get(itemKey) ?? 0;
        const couponAmount = couponByKey.get(itemKey) ?? 0;
        if (paidAmount + couponAmount !== originalOutstanding) {
          throw new BusinessError('COUPON_SETTLE_FULL_ITEM', `使用优惠券时，「${item.name}」必须按券后金额一次结清，请使用“结清所选”后重试。`);
        }
      }
    }

    // allocations 表示现金/余额/积分实际核销，券减免单独累加；两者共同形成项目累计核销。
    const couponByKey = new Map(couponEvaluations.map((row) => [row.itemKey, row.amountFen]));
    for (const index of selectedIndexes) {
      const item = items[index];
      const itemKey = receivableItemKey(item, index);
      const amountFen = allocationMap.get(itemKey) ?? 0;
      const couponAmount = couponByKey.get(itemKey) ?? 0;
      items[index] = {
        ...item,
        receivedFen: (item.receivedFen ?? 0) + amountFen + couponAmount,
        couponDiscountFen: (item.couponDiscountFen ?? 0) + couponAmount,
      };
    }
    const totalSettlementFen = selectedTotal + couponDiscountFen;
    if (totalSettlementFen <= 0) throw new BusinessError('PAYMENT_AMOUNT_INVALID', '本次核销金额需大于 0。');

    const settings = await getMemberSettings();
    const balanceFen = input.memberPayment?.balanceFen ?? 0;
    const pointsUsed = input.memberPayment?.pointsUsed ?? 0;
    let pointsDiscountFen = 0;
    if (pointsUsed > 0) {
      if (!settings.redeemEnabled) throw new BusinessError('POINTS_REDEEM_DISABLED', '门诊尚未启用积分抵扣。');
      pointsDiscountFen = pointsDiscountForRedemption(pointsUsed, settings.pointsPerYuanForRedemption);
      const maxDiscountFen = Math.floor(selectedTotal * settings.maxRedeemPercent / 100);
      // selectedTotal 已是券后现金/余额/积分应付；积分上限自然按券后基数计算。
      if (pointsDiscountFen > maxDiscountFen) {
        throw new BusinessError('POINTS_REDEEM_LIMIT', `本单积分抵扣不能超过 ${maxDiscountFen / 100} 元，请减少使用积分。`);
      }
    }
    if (balanceFen + pointsDiscountFen > selectedTotal) {
      throw new BusinessError('PAYMENT_AMOUNT_OVER', '会员支付金额不能超过本次所选项目的应收金额。');
    }
    if (cashFen + balanceFen + pointsDiscountFen !== selectedTotal) {
      throw new BusinessError('PAYMENT_AMOUNT_MISMATCH', '现金、储值余额与积分抵扣合计必须等于所选项目的本次收款合计。');
    }

    let account = (balanceFen > 0 || pointsUsed > 0) ? await getMemberAccount(current.patientId) : undefined;
    if (balanceFen > 0 && (!account || account.balanceFen < balanceFen)) {
      throw new BusinessError('MEMBER_BALANCE_INSUFFICIENT', `会员储值余额不足，当前可用 ${account?.balanceFen ?? 0 / 100} 分，请调整余额支付金额。`);
    }
    if (pointsUsed > 0 && (!account || account.points < pointsUsed)) {
      throw new BusinessError('MEMBER_POINTS_INSUFFICIENT', `会员可用积分不足，当前仅有 ${account?.points ?? 0} 积分。`);
    }

    const membershipRows = await db.memberships.where('patientId').equals(current.patientId).toArray();
    const membership = input.memberPayment?.membershipId
      ? membershipRows.find((row) => row.id === input.memberPayment?.membershipId && !row.deletedAt)
      : currentMembership(membershipRows);
    if (input.memberPayment?.membershipId && !membership) {
      throw new BusinessError('MEMBERSHIP_NOT_FOUND', '会员卡不存在，请刷新后重试。');
    }
    const multiplier = membership && settings.earnEnabled ? settings.levels[membership.level]?.pointsMultiplier ?? 1 : 0;
    const pointsEarned = settings.earnEnabled
      ? earnedPointsForSettlement(cashFen, balanceFen, settings.pointsPerYuan, multiplier)
      : 0;
    if ((pointsEarned > 0 || balanceFen > 0 || pointsUsed > 0) && !account) {
      account = emptyMemberAccount(current.patientId);
      await db.memberAccounts.put(account);
    }

    const timestamp = nowIso();
    const receivedFen = current.receivedFen + totalSettlementFen;
    const totalFen = current.totalFen;
    const updated: Receivable = {
      ...current,
      items,
      receivedFen,
      couponDiscountFen: (current.couponDiscountFen ?? 0) + couponDiscountFen,
      status: receivedFen >= totalFen ? 'PAID' : 'PARTIAL',
      paidAt: receivedFen >= totalFen ? timestamp : current.paidAt,
      updatedAt: timestamp,
      syncVersion: current.syncVersion + 1,
    };
    const occurredAt = todayLocal();
    const encounterId = current.encounterId;
    const category = categoryForItems(selectedItems);
    const itemSummary = selectedItems.map((item) => item.name).join('、');
    const summary = `项目收款 ${current.billNo}：${itemSummary.length > 80 ? `${itemSummary.slice(0, 80)}…` : itemSummary}`;
    const settlementId = createId('ms');
    const settlementNo = `MS-${todayLocal().replaceAll('-', '')}-${createId('seq').slice(-6).toUpperCase()}`;
    const cashPayments: MemberSettlement['cashPayments'] = [];

    // 现金/移动支付记实际流水；余额与积分记非现金结算流水，不重复进入现金流量表。
    for (const payment of positivePayments) {
      const finance = await saveFinanceTransaction({
        type: 'INCOME',
        category,
        amountFen: payment.amountFen,
        occurredAt,
        paymentMethod: payment.paymentMethod,
        paymentMethodLabel: payment.paymentMethodLabel,
        summary,
        patientId: current.patientId,
        referenceNo: encounterId,
        receivableId: current.id,
        note: current.note,
        cashEffect: true,
        settlementId,
        membershipId: membership?.id,
      }, input.actorId);
      cashPayments.push({ ...payment, financeTransactionId: finance.id });
    }
    if (balanceFen > 0 && account) {
      const finance = await saveFinanceTransaction({
        type: 'INCOME', category, amountFen: balanceFen, occurredAt,
        paymentMethod: 'OTHER', paymentMethodLabel: '会员储值余额',
        summary: `${summary}（储值余额）`, patientId: current.patientId,
        referenceNo: encounterId, receivableId: current.id, note: current.note,
        cashEffect: false, settlementId, membershipId: membership?.id,
      }, input.actorId);
      const result = await postMemberLedger(account, {
        kind: 'BALANCE_PAYMENT', balanceChangeFen: -balanceFen,
        settlementId, membershipId: membership?.id, financeTransactionId: finance.id,
        note: `支付 ${current.billNo}`,
      }, input.actorId);
      account = result.account;
    }
    if (pointsDiscountFen > 0 && account) {
      const finance = await saveFinanceTransaction({
        type: 'INCOME', category, amountFen: pointsDiscountFen, occurredAt,
        paymentMethod: 'OTHER', paymentMethodLabel: '会员积分抵扣',
        summary: `${summary}（积分抵扣）`, patientId: current.patientId,
        referenceNo: encounterId, receivableId: current.id, note: current.note,
        cashEffect: false, settlementId, membershipId: membership?.id,
      }, input.actorId);
      const result = await postMemberLedger(account, {
        kind: 'POINTS_REDEEM', pointsChange: -pointsUsed,
        settlementId, membershipId: membership?.id, financeTransactionId: finance.id,
        note: `抵扣 ${current.billNo} ${pointsDiscountFen / 100} 元`,
      }, input.actorId);
      account = result.account;
    }
    if (pointsEarned > 0 && account) {
      await postMemberLedger(account, {
        kind: 'POINTS_EARN', pointsChange: pointsEarned,
        settlementId, membershipId: membership?.id,
        note: `本次治疗收款 ${(cashFen + balanceFen) / 100} 元获得积分`,
      }, input.actorId);
    }

    const settlement: MemberSettlement = {
      ...baseFields(),
      id: settlementId,
      settlementNo,
      billId: current.id,
      patientId: current.patientId,
      encounterId,
      membershipId: membership?.id,
      allocations: [...allocationMap.entries()].map(([itemKey, amountFen]) => ({ itemKey, amountFen })),
      cashPayments,
      cashFen,
      balanceFen,
      pointsUsed,
      pointsDiscountFen,
      pointsEarned,
      couponInstanceId: coupon?.id,
      couponTemplateName: coupon?.templateName,
      couponDiscountFen,
      couponAllocations: couponEvaluations.map((row) => {
        const item = items.find((candidate) => candidate.id === row.itemKey);
        return { itemKey: row.itemKey, itemName: item?.name, amountFen: row.amountFen };
      }),
      totalFen: totalSettlementFen,
      status: 'ACTIVE',
      occurredAt: timestamp,
      operatorId: input.actorId,
      idempotencyKey: input.memberPayment?.idempotencyKey,
    };
    await db.memberSettlements.put(settlement);
    await queueUpsert('MemberSettlement', settlement);
    if (coupon && couponDiscountFen > 0) {
      const usedCoupon = {
        ...coupon, status: 'USED' as const, usedAt: timestamp,
        usedSettlementId: settlementId, usedBillId: current.id,
        updatedAt: timestamp, syncVersion: coupon.syncVersion + 1,
      };
      await db.couponInstances.put(usedCoupon);
      await queueUpsert('CouponInstance', usedCoupon);
    }

    await db.receivables.put(updated);
    await queueUpsert('Receivable', updated);
    await recordAudit({
      actorId: input.actorId,
      action: 'UPDATE',
      entityType: 'Receivable',
      entityId: updated.id,
      summary: `应收单 ${current.billNo} 本次核销 ${totalSettlementFen / 100} 元（现金 ${cashFen / 100}、余额 ${balanceFen / 100}、积分抵 ${pointsDiscountFen / 100}、优惠券抵 ${couponDiscountFen / 100}），累计核销 ${receivedFen / 100} 元`,
      before: current,
      after: { bill: updated, settlement },
    });
    return { bill: updated, settlement };
  });
}
