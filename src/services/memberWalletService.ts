import { db } from '@/data/db';
import type {
  FinancePaymentMethod, MemberAccount, MemberLedgerEntry, MemberLedgerKind,
  MemberSettlement, Patient, Receivable,
} from '@/domain/types';
import { createId, nowIso, todayLocal } from './id';
import { recordAudit } from './audit';
import { baseFields, BusinessError, queueUpsert, requireActor, requirePermission } from './repository';
import { saveFinanceTransaction } from './financeService';
import { actorIsAdmin } from './membershipService';
import { returnCouponAfterReversal } from './couponService';

export function emptyMemberAccount(patientId: string): MemberAccount {
  return {
    ...baseFields(),
    id: createId('ma'),
    patientId,
    balanceFen: 0,
    points: 0,
    totalRechargeFen: 0,
    totalConsumeFen: 0,
    totalRefundFen: 0,
    totalPointsEarned: 0,
    totalPointsRedeemed: 0,
  };
}

export async function getMemberAccount(patientId: string): Promise<MemberAccount | undefined> {
  return db.memberAccounts.where('patientId').equals(patientId).first();
}

export async function listPatientLedger(patientId: string, limit = 100): Promise<MemberLedgerEntry[]> {
  const rows = await db.memberLedger.where('patientId').equals(patientId).toArray();
  return rows.filter((item) => !item.deletedAt)
    .sort((a, b) => b.occurredAt.localeCompare(a.occurredAt) || b.createdAt.localeCompare(a.createdAt))
    .slice(0, limit);
}

export async function listPatientSettlements(patientId: string): Promise<MemberSettlement[]> {
  const rows = await db.memberSettlements.where('patientId').equals(patientId).toArray();
  return rows.filter((item) => !item.deletedAt)
    .sort((a, b) => b.occurredAt.localeCompare(a.occurredAt) || b.createdAt.localeCompare(a.createdAt));
}

interface LedgerPosting {
  kind: MemberLedgerKind;
  balanceChangeFen?: number;
  pointsChange?: number;
  note?: string;
  settlementId?: string;
  membershipId?: string;
  financeTransactionId?: string;
}

/** 必须在包含 memberAccounts / memberLedger 的事务内调用。 */
export async function postMemberLedger(
  account: MemberAccount,
  posting: LedgerPosting,
  actorId: string,
): Promise<{ account: MemberAccount; entry: MemberLedgerEntry }> {
  const balanceChangeFen = posting.balanceChangeFen ?? 0;
  const pointsChange = posting.pointsChange ?? 0;
  const balanceFen = account.balanceFen + balanceChangeFen;
  const points = account.points + pointsChange;
  if (!Number.isSafeInteger(balanceChangeFen) || !Number.isSafeInteger(pointsChange)) {
    throw new BusinessError('MEMBER_LEDGER_AMOUNT_INVALID', '会员账户变动金额或积分无效。');
  }
  if (balanceFen < 0) throw new BusinessError('MEMBER_BALANCE_INSUFFICIENT', '会员储值余额不足。');
  if (points < 0) throw new BusinessError('MEMBER_POINTS_INSUFFICIENT', '会员可用积分不足，或本次冲正会造成负积分。');

  const timestamp = nowIso();
  const updated: MemberAccount = {
    ...account,
    balanceFen,
    points,
    totalRechargeFen: account.totalRechargeFen + (posting.kind === 'RECHARGE' ? balanceChangeFen : 0),
    totalConsumeFen: account.totalConsumeFen + (posting.kind === 'BALANCE_PAYMENT' ? -balanceChangeFen : 0),
    totalRefundFen: account.totalRefundFen + (posting.kind === 'BALANCE_REFUND' ? balanceChangeFen : 0),
    totalPointsEarned: account.totalPointsEarned + (
      posting.kind === 'POINTS_EARN' || (posting.kind === 'POINTS_ADJUST' && pointsChange > 0)
        ? pointsChange : 0
    ),
    totalPointsRedeemed: account.totalPointsRedeemed + (posting.kind === 'POINTS_REDEEM' ? -pointsChange : 0),
    updatedAt: timestamp,
    syncVersion: account.syncVersion + 1,
  };
  const entry: MemberLedgerEntry = {
    ...baseFields(),
    accountId: account.id,
    patientId: account.patientId,
    kind: posting.kind,
    occurredAt: timestamp,
    balanceChangeFen,
    pointsChange,
    balanceAfterFen: balanceFen,
    pointsAfter: points,
    operatorId: actorId,
    note: posting.note,
    settlementId: posting.settlementId,
    membershipId: posting.membershipId,
    financeTransactionId: posting.financeTransactionId,
  };
  await db.memberLedger.put(entry);
  await db.memberAccounts.put(updated);
  await queueUpsert('MemberAccount', updated);
  await queueUpsert('MemberLedgerEntry', entry);
  return { account: updated, entry };
}

export interface RechargeInput {
  patientId: string;
  amountFen: number;
  paymentMethod: FinancePaymentMethod;
  paymentMethodLabel?: string;
  note?: string;
}

export async function rechargeMemberAccount(input: RechargeInput, actorId: string) {
  await requireActor(actorId);
  if (!Number.isSafeInteger(input.amountFen) || input.amountFen <= 0 || input.amountFen > 10_000_000_000) {
    throw new BusinessError('RECHARGE_AMOUNT_INVALID', '充值金额需为大于 0、最多两位小数的有效数值。');
  }
  return db.transaction('rw', db.tables, async () => {
    const patient = await db.patients.get(input.patientId);
    if (!patient || patient.deletedAt) throw new BusinessError('PATIENT_NOT_FOUND', '患者档案不存在或已删除。');
    let account = await getMemberAccount(input.patientId);
    if (!account) {
      account = emptyMemberAccount(input.patientId);
      await db.memberAccounts.put(account);
    }
    const finance = await saveFinanceTransaction({
      type: 'INCOME',
      category: 'MEMBERSHIP_RECHARGE',
      amountFen: input.amountFen,
      occurredAt: todayLocal(),
      paymentMethod: input.paymentMethod,
      paymentMethodLabel: input.paymentMethodLabel,
      summary: `${patient.name} 会员储值充值`,
      patientId: patient.id,
      cashEffect: true,
      note: input.note?.trim() || '储值充值不计治疗收入，消费时再确认项目收款。',
    }, actorId);
    const result = await postMemberLedger(account, {
      kind: 'RECHARGE',
      balanceChangeFen: input.amountFen,
      financeTransactionId: finance.id,
      note: input.note?.trim() || `充值流水 ${finance.transactionNo}`,
    }, actorId);
    await recordAudit({
      actorId,
      action: 'CREATE',
      entityType: 'MemberAccount',
      entityId: account.id,
      summary: `${patient.name} 储值充值 ${input.amountFen / 100} 元，余额 ${result.account.balanceFen / 100} 元`,
      after: { finance, ledger: result.entry, account: result.account },
    });
    return { account: result.account, finance, ledger: result.entry };
  });
}

export async function adjustMemberPoints(patientId: string, points: number, reason: string, actorId: string) {
  await actorIsAdmin(actorId);
  const trimmedReason = reason.trim();
  if (!trimmedReason) throw new BusinessError('POINTS_ADJUST_REASON_REQUIRED', '请填写积分调整原因。');
  if (!Number.isSafeInteger(points) || points === 0) {
    throw new BusinessError('POINTS_ADJUST_INVALID', '调整积分需为不等于 0 的整数。');
  }
  return db.transaction('rw', db.tables, async () => {
    const patient = await db.patients.get(patientId);
    if (!patient || patient.deletedAt) throw new BusinessError('PATIENT_NOT_FOUND', '患者档案不存在或已删除。');
    let account = await getMemberAccount(patientId);
    if (!account) {
      account = emptyMemberAccount(patientId);
      await db.memberAccounts.put(account);
    }
    const result = await postMemberLedger(account, {
      kind: 'POINTS_ADJUST',
      pointsChange: points,
      note: trimmedReason,
    }, actorId);
    await recordAudit({
      actorId, action: 'UPDATE', entityType: 'MemberAccount', entityId: account.id,
      summary: `${patient.name} 积分${points > 0 ? '增加' : '扣减'} ${Math.abs(points)}：${trimmedReason}`,
      after: result,
    });
    return result.account;
  });
}

export function pointsDiscountForRedemption(pointsUsed: number, pointsPerYuan: number): number {
  if (!Number.isSafeInteger(pointsUsed) || pointsUsed <= 0) return 0;
  if (!Number.isSafeInteger(pointsPerYuan) || pointsPerYuan <= 0) {
    throw new BusinessError('POINTS_RATE_INVALID', '积分抵扣比例未正确配置。');
  }
  if (pointsUsed % pointsPerYuan !== 0) {
    throw new BusinessError('POINTS_MULTIPLE_REQUIRED', `积分需按 ${pointsPerYuan} 的整数倍使用，剩余积分可下次使用。`);
  }
  return pointsUsed / pointsPerYuan * 100;
}

export function earnedPointsForSettlement(cashFen: number, balanceFen: number, pointsPerYuan: number, multiplier: number): number {
  if (!(pointsPerYuan > 0) || !(multiplier > 0)) return 0;
  return Math.max(0, Math.floor((cashFen + balanceFen) * pointsPerYuan * multiplier / 100));
}

export interface ReverseSettlementInput {
  settlementId: string;
  reason: string;
  actorId: string;
}

function itemOutstanding(item: Receivable['items'][number]): number {
  return Math.max(0, item.amountFen - (item.receivedFen ?? 0));
}

/** 整批冲正：恢复应收欠费，退回余额/积分，扣回赠送积分；现金部分登记患者退款。 */
export async function reverseMemberSettlement(input: ReverseSettlementInput): Promise<Receivable> {
  await requirePermission(input.actorId, 'action.chargeReverse', '当前员工没有整批收费冲正与患者退款冲正权限。');
  const reason = input.reason.trim();
  if (!reason) throw new BusinessError('REVERSAL_REASON_REQUIRED', '请填写退费冲正原因。');

  return db.transaction('rw', db.tables, async () => {
    const settlement = await db.memberSettlements.get(input.settlementId);
    if (!settlement || settlement.deletedAt) throw new BusinessError('SETTLEMENT_NOT_FOUND', '会员结算批次不存在。');
    if (settlement.status === 'REVERSED') throw new BusinessError('SETTLEMENT_ALREADY_REVERSED', '该结算批次已冲正，不能重复退款。');
    const bill = await db.receivables.get(settlement.billId);
    if (!bill || bill.deletedAt) throw new BusinessError('RECEIVABLE_NOT_FOUND', '原应收单不存在，无法恢复欠费。');
    const patient = await db.patients.get(settlement.patientId);
    if (!patient) throw new BusinessError('PATIENT_NOT_FOUND', '患者档案不存在。');
    // 旧账单可能含历史已收；有后续批次时不能直接回退当前项目金额，避免覆盖其他收款。
    const allBatches = await db.memberSettlements.where('billId').equals(bill.id).toArray();
    const activeBatchTotal = allBatches
      .filter((row) => row.status === 'ACTIVE' && !row.deletedAt)
      .reduce((sum, row) => sum + row.totalFen, 0);
    if (activeBatchTotal !== bill.receivedFen) {
      throw new BusinessError(
        'SETTLEMENT_BILL_CHANGED',
        `账单累计核销 ${bill.receivedFen / 100} 元与有效结算批次 ${activeBatchTotal / 100} 元（含券核销）不一致，可能包含历史收款或已发生其他调整；请先核对收费明细，暂不能自动整批冲正。`,
      );
    }

    const items = bill.items.map((item) => ({ ...item }));
    for (const allocation of settlement.allocations) {
      const item = items.find((candidate, index) => (
        candidate.id === allocation.itemKey || (!candidate.id && `legacy-${index + 1}` === allocation.itemKey)
      ));
      if (!item) throw new BusinessError('SETTLEMENT_ITEM_NOT_FOUND', `原收费项目 ${allocation.itemKey} 已无法匹配，请核对账单后处理。`);
      const receivedFen = item.receivedFen ?? 0;
      if (receivedFen < allocation.amountFen) {
        throw new BusinessError('SETTLEMENT_ALREADY_CHANGED', `「${item.name}」当前已收金额不足，可能已部分冲正或调整，请先核对账目。`);
      }
      item.receivedFen = receivedFen - allocation.amountFen;
    }
    for (const couponAllocation of settlement.couponAllocations ?? []) {
      const item = items.find((candidate, index) => (
        candidate.id === couponAllocation.itemKey || (!candidate.id && `legacy-${index + 1}` === couponAllocation.itemKey)
      ));
      if (!item) throw new BusinessError('SETTLEMENT_COUPON_ITEM_NOT_FOUND', `原优惠券分摊项目 ${couponAllocation.itemKey} 无法匹配，请先核对账目。`);
      if ((item.couponDiscountFen ?? 0) < couponAllocation.amountFen) {
        throw new BusinessError('SETTLEMENT_COUPON_ALREADY_CHANGED', `「${item.name}」的优惠券核销已变化，不能重复冲正。`);
      }
      item.couponDiscountFen = (item.couponDiscountFen ?? 0) - couponAllocation.amountFen;
      item.receivedFen = (item.receivedFen ?? 0) - couponAllocation.amountFen;
    }
    const receivedFen = bill.receivedFen - settlement.totalFen;
    if (receivedFen < 0) throw new BusinessError('SETTLEMENT_AMOUNT_MISMATCH', '应收单累计已收不足本批次金额，请核对历史数据。');
    const timestamp = nowIso();
    const updatedBill: Receivable = {
      ...bill,
      items,
      receivedFen,
      couponDiscountFen: Math.max(0, (bill.couponDiscountFen ?? 0) - (settlement.couponDiscountFen ?? 0)),
      status: receivedFen <= 0 ? 'OPEN' : receivedFen >= bill.totalFen ? 'PAID' : 'PARTIAL',
      paidAt: receivedFen >= bill.totalFen ? bill.paidAt : undefined,
      updatedAt: timestamp,
      syncVersion: bill.syncVersion + 1,
    };
    await db.receivables.put(updatedBill);
    await queueUpsert('Receivable', updatedBill);

    const account = await getMemberAccount(settlement.patientId);
    if (settlement.balanceFen > 0 || settlement.pointsUsed > 0 || settlement.pointsEarned > 0) {
      if (!account) throw new BusinessError('MEMBER_ACCOUNT_NOT_FOUND', '会员账户不存在，无法冲正余额或积分。');
      let current = account;
      if (settlement.pointsUsed > 0) {
        current = (await postMemberLedger(current, {
          kind: 'POINTS_RETURN', pointsChange: settlement.pointsUsed,
          settlementId: settlement.id, note: `退费冲正返还积分：${reason}`,
        }, input.actorId)).account;
      }
      if (settlement.balanceFen > 0) {
        current = (await postMemberLedger(current, {
          kind: 'BALANCE_REFUND', balanceChangeFen: settlement.balanceFen,
          settlementId: settlement.id, note: `退费冲正退回储值：${reason}`,
        }, input.actorId)).account;
      }
      if (settlement.pointsEarned > 0) {
        await postMemberLedger(current, {
          kind: 'POINTS_REVOKE', pointsChange: -settlement.pointsEarned,
          settlementId: settlement.id, note: `退费冲正扣回本次赠送积分：${reason}`,
        }, input.actorId);
      }
    }

    // 原批次的现金、余额、积分收入流水全部作废并保留；现金部分按原支付方式登记患者退款。
    const originalFinanceRows = await db.financeTransactions.filter((row) => row.settlementId === settlement.id).toArray();
    for (const row of originalFinanceRows) {
      if (row.status === 'VOID') continue;
      const voided = {
        ...row,
        status: 'VOID' as const,
        voidedAt: timestamp,
        voidedBy: input.actorId,
        voidReason: `结算批次冲正：${reason}`,
        updatedAt: timestamp,
        syncVersion: row.syncVersion + 1,
      };
      await db.financeTransactions.put(voided);
      await queueUpsert('FinanceTransaction', voided);
    }
    const refundRows = [
      ...settlement.cashPayments.filter((payment) => payment.amountFen > 0).map((payment) => ({
        amountFen: payment.amountFen,
        paymentMethod: payment.paymentMethod,
        paymentMethodLabel: payment.paymentMethodLabel,
        cashEffect: true,
        note: `${reason}；请按原支付方式核对实际退款。`,
      })),
      ...(settlement.balanceFen > 0 ? [{
        amountFen: settlement.balanceFen,
        paymentMethod: 'OTHER' as const,
        paymentMethodLabel: '储值余额退回',
        cashEffect: false,
        note: `${reason}；退回会员储值账户。`,
      }] : []),
      ...(settlement.pointsDiscountFen > 0 ? [{
        amountFen: settlement.pointsDiscountFen,
        paymentMethod: 'OTHER' as const,
        paymentMethodLabel: '积分抵扣返还',
        cashEffect: false,
        note: `${reason}；返还本次使用的积分。`,
      }] : []),
    ];
    for (const refund of refundRows) {
      await saveFinanceTransaction({
        type: 'EXPENSE',
        category: 'REFUND',
        amountFen: refund.amountFen,
        occurredAt: todayLocal(),
        paymentMethod: refund.paymentMethod,
        paymentMethodLabel: refund.paymentMethodLabel,
        summary: `${patient.name} 退费冲正 ${settlement.settlementNo}`,
        patientId: patient.id,
        receivableId: bill.id,
        settlementId: settlement.id,
        cashEffect: refund.cashEffect,
        note: refund.note,
      }, input.actorId);
    }

    const reversed: MemberSettlement = {
      ...settlement,
      status: 'REVERSED',
      reversedAt: timestamp,
      reversedBy: input.actorId,
      reversalReason: reason,
      updatedAt: timestamp,
      syncVersion: settlement.syncVersion + 1,
    };
    await db.memberSettlements.put(reversed);
    await queueUpsert('MemberSettlement', reversed);
    if (settlement.couponInstanceId) {
      await returnCouponAfterReversal(settlement.couponInstanceId, settlement.id, reason, input.actorId);
    }
    await recordAudit({
      actorId: input.actorId,
      action: 'VOID',
      entityType: 'MemberSettlement',
      entityId: settlement.id,
      summary: `冲正 ${settlement.settlementNo}：恢复应收 ${settlement.totalFen / 100} 元，现金退款 ${settlement.cashFen / 100} 元，余额退回 ${settlement.balanceFen / 100} 元，积分返还 ${settlement.pointsUsed}、扣回赠送 ${settlement.pointsEarned}`,
      before: settlement,
      after: { settlement: reversed, bill: updatedBill, reason },
    });
    return updatedBill;
  });
}

export function settlementPaymentLabel(settlement: MemberSettlement): string {
  const parts: string[] = [];
  if (settlement.cashFen > 0) parts.push(`现金 ${settlement.cashFen / 100} 元`);
  if (settlement.balanceFen > 0) parts.push(`余额 ${settlement.balanceFen / 100} 元`);
  if (settlement.pointsDiscountFen > 0) parts.push(`积分抵 ${settlement.pointsDiscountFen / 100} 元`);
  return parts.join(' + ') || '0 元';
}

export type { Patient };
