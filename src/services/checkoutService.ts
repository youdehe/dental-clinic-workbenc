import { db } from '@/data/db';
import type {
  FinanceCategory,
  FinancePaymentMethod,
  MemberSettlement,
  Receivable,
  ReceivableItem,
} from '@/domain/types';
import { createId, nowIso, todayLocal } from './id';
import { recordAudit } from './audit';
import { baseFields, BusinessError, queueUpsert, requireActor } from './repository';
import { saveFinanceTransaction } from './financeService';
import {
  earnedPointsForSettlement, emptyMemberAccount, getMemberAccount,
  pointsDiscountForRedemption, postMemberLedger,
} from './memberWalletService';
import { currentMembership, getMemberSettings } from './membershipService';

/** 划价明细输入；金额统一由元换算成整数分后传入，避免浮点累计误差。 */
export interface PricingLineInput {
  key: string;
  code?: string;
  name: string;
  category: string;
  tooth?: string;
  region?: string;
  dentistId?: string;
  nurseId?: string;
  unit?: string;
  quantity: number;
  unitPriceFen: number;
  discountPercent: number;
}

export interface CreateReceivableInput {
  patientId: string;
  encounterId?: string;
  dentistId: string;
  note?: string;
  wholeDiscountPercent: number;
  lines: PricingLineInput[];
  /** 本次划价实际采用的会员权益快照；未使用时留空。 */
  membershipLevel?: Receivable['membershipLevel'];
  membershipDiscountPercent?: number;
}

export interface MemberPaymentInput {
  balanceFen?: number;
  pointsUsed?: number;
  membershipId?: string;
  idempotencyKey?: string;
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

function clampPercent(value: number): number {
  if (!Number.isFinite(value)) return 100;
  return Math.min(100, Math.max(0, value));
}

/**
 * 按权重把整数总额分摊到各明细，尾差按最大余数分配，保证分项之和恰好等于总额。
 * 用于整单折扣分摊和旧账单已收金额初始化。
 */
export function allocateIntegerAmounts(weights: number[], total: number): number[] {
  const safeTotal = Math.max(0, Math.round(total));
  if (!weights.length) return [];
  const safeWeights = weights.map((weight) => Math.max(0, Math.round(weight)));
  const weightSum = safeWeights.reduce((sum, weight) => sum + weight, 0);
  if (weightSum <= 0 || safeTotal <= 0) return weights.map(() => 0);

  const raw = safeWeights.map((weight) => weight * safeTotal / weightSum);
  const result = raw.map((value) => Math.floor(value));
  let remainder = safeTotal - result.reduce((sum, value) => sum + value, 0);
  const order = raw
    .map((value, index) => ({ index, fraction: value - Math.floor(value) }))
    .sort((a, b) => b.fraction - a.fraction || a.index - b.index);
  for (let cursor = 0; remainder > 0; cursor += 1, remainder -= 1) {
    result[order[cursor % order.length].index] += 1;
  }
  return result;
}

/** 将单项折扣后的金额再按比例分摊整单折扣，形成应收明细。 */
export function buildReceivableItems(
  lines: PricingLineInput[],
  wholeDiscountPercent: number,
  membership?: { level: NonNullable<ReceivableItem['membershipLevel']>; discountPercent: number },
): { items: ReceivableItem[]; originalFen: number; totalFen: number; discountFen: number } {
  const originalFen = lines.reduce((sum, line) => (
    sum + Math.max(0, Math.round(line.unitPriceFen)) * Math.max(1, Math.round(line.quantity))
  ), 0);
  const lineNetFen = lines.map((line) => Math.round(
    Math.max(0, Math.round(line.unitPriceFen))
    * Math.max(1, Math.round(line.quantity))
    * clampPercent(line.discountPercent) / 100,
  ));
  const afterItemDiscountFen = lineNetFen.reduce((sum, value) => sum + value, 0);
  const whole = clampPercent(wholeDiscountPercent);
  const totalFen = Math.round(afterItemDiscountFen * whole / 100);
  const allocated = whole === 100
    ? lineNetFen
    : allocateIntegerAmounts(lineNetFen, totalFen);

  const items = lines.map((line, index): ReceivableItem => ({
    id: createId('ri'),
    name: line.name.trim(),
    category: line.category || '其他',
    code: line.code || undefined,
    tooth: line.tooth || undefined,
    region: line.region || undefined,
    dentistId: line.dentistId || undefined,
    nurseId: line.nurseId || undefined,
    unit: line.unit || undefined,
    quantity: Math.max(1, Math.round(line.quantity)),
    unitPriceFen: Math.max(0, Math.round(line.unitPriceFen)),
    discountPercent: clampPercent(line.discountPercent),
    membershipLevel: membership?.level,
    membershipDiscountPercent: membership?.discountPercent,
    amountFen: allocated[index],
    receivedFen: 0,
  }));

  return {
    items,
    originalFen,
    totalFen,
    discountFen: Math.max(0, originalFen - totalFen),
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
  if (!(await db.patients.get(input.patientId))) {
    throw new BusinessError('PATIENT_NOT_FOUND', '关联患者不存在。');
  }
  if (input.encounterId && !(await db.encounters.get(input.encounterId))) {
    throw new BusinessError('ENCOUNTER_NOT_FOUND', '就诊记录不存在，请关闭弹窗后重新进入。');
  }
  if (!input.lines.length) throw new BusinessError('RECEIVABLE_ITEMS_REQUIRED', '请至少添加一个处置项目。');
  const built = buildReceivableItems(input.lines, input.wholeDiscountPercent, input.membershipLevel && input.membershipDiscountPercent !== undefined
    ? { level: input.membershipLevel, discountPercent: input.membershipDiscountPercent }
    : undefined);
  if (built.totalFen <= 0) {
    throw new BusinessError('RECEIVABLE_AMOUNT_INVALID', '应收金额需大于 0，请检查数量与折扣。');
  }
  const issuedAt = todayLocal();
  const note = input.note?.trim() || undefined;

  return db.transaction('rw', db.receivables, db.patients, db.encounters, db.outbox, db.auditEvents, async () => {
    const before = input.encounterId
      ? await db.receivables.where('encounterId').equals(input.encounterId)
        .and((bill) => bill.status !== 'VOID')
        .reverse().sortBy('createdAt')
        .then((rows) => rows[0])
      : undefined;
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
        membershipLevel: input.membershipLevel ?? before.membershipLevel,
        membershipDiscountPercent: input.membershipDiscountPercent ?? before.membershipDiscountPercent,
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
        membershipLevel: input.membershipLevel,
        membershipDiscountPercent: input.membershipDiscountPercent,
      };
    }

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
    if (!Number.isSafeInteger(allocation.amountFen) || allocation.amountFen <= 0) continue;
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
  if (!positivePayments.length && balanceFen === 0 && pointsUsed === 0) {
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
    for (const [key, amountFen] of allocationMap) {
      const index = items.findIndex((item, itemIndex) => receivableItemKey(item, itemIndex) === key);
      if (index < 0) throw new BusinessError('PAYMENT_ITEM_NOT_FOUND', '所选收费项目已变化，请刷新后重新选择。');
      const item = items[index];
      if (amountFen > itemOutstandingFen(item)) {
        throw new BusinessError('PAYMENT_ITEM_OVER', `「${item.name}」本次收款不能超过未收金额 ${itemOutstandingFen(item) / 100} 元。`);
      }
      items[index] = { ...item, receivedFen: (item.receivedFen ?? 0) + amountFen };
      selectedItems.push(item);
    }

    const outstanding = billOutstandingFen(current);
    if (selectedTotal > outstanding) {
      throw new BusinessError('PAYMENT_BILL_OVER', `本次收款不能超过整单欠费 ${outstanding / 100} 元。`);
    }

    const settings = await getMemberSettings();
    const balanceFen = input.memberPayment?.balanceFen ?? 0;
    const pointsUsed = input.memberPayment?.pointsUsed ?? 0;
    let pointsDiscountFen = 0;
    if (pointsUsed > 0) {
      if (!settings.redeemEnabled) throw new BusinessError('POINTS_REDEEM_DISABLED', '门诊尚未启用积分抵扣。');
      pointsDiscountFen = pointsDiscountForRedemption(pointsUsed, settings.pointsPerYuanForRedemption);
      const maxDiscountFen = Math.floor(selectedTotal * settings.maxRedeemPercent / 100);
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
    const receivedFen = current.receivedFen + selectedTotal;
    const totalFen = current.totalFen;
    const updated: Receivable = {
      ...current,
      items,
      receivedFen,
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
      totalFen: selectedTotal,
      status: 'ACTIVE',
      occurredAt: timestamp,
      operatorId: input.actorId,
      idempotencyKey: input.memberPayment?.idempotencyKey,
    };
    await db.memberSettlements.put(settlement);
    await queueUpsert('MemberSettlement', settlement);

    await db.receivables.put(updated);
    await queueUpsert('Receivable', updated);
    await recordAudit({
      actorId: input.actorId,
      action: 'UPDATE',
      entityType: 'Receivable',
      entityId: updated.id,
      summary: `应收单 ${current.billNo} 本次收款 ${selectedTotal / 100} 元（现金 ${cashFen / 100}、余额 ${balanceFen / 100}、积分抵 ${pointsDiscountFen / 100}），累计已收 ${receivedFen / 100} 元`,
      before: current,
      after: { bill: updated, settlement },
    });
    return { bill: updated, settlement };
  });
}
