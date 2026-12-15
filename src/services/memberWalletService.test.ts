import 'fake-indexeddb/auto';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { db } from '@/data/db';
import type { Encounter, Patient, User } from '@/domain/types';
import { createOrAppendReceivable, receivableItemKey, receiveReceivablePaymentWithSettlement } from './checkoutService';
import { getMemberAccount, rechargeMemberAccount, reverseMemberSettlement } from './memberWalletService';
import {
  deleteMemberPlan, effectiveMembershipDiscount, saveMemberPlan, saveMemberSettings, saveMembership,
} from './membershipService';
import { summarizeCashFlow } from './financeReportService';

const actor: User = {
  id: 'u-member-test', tenantId: 't', clinicId: 'c', createdAt: '', updatedAt: '', syncVersion: 1,
  name: '会员管理员', role: 'ADMIN', title: '管理员', active: true, initials: '会', color: '#000',
};
const patient: Patient = {
  id: 'p-member-test', tenantId: 't', clinicId: 'c', createdAt: '', updatedAt: '', syncVersion: 1,
  chartNo: 'TEST-MEMBER', name: '会员测试患者', gender: 'FEMALE', tags: [], status: 'ACTIVE',
};
const encounter: Encounter = {
  id: 'e-member-test', tenantId: 't', clinicId: 'c', createdAt: '', updatedAt: '', syncVersion: 1,
  patientId: patient.id, dentistId: actor.id, visitType: 'NEW', scheduledAt: '2026-12-14T09:00', status: 'COMPLETED',
};
const settings = {
  levels: {
    BASIC: { discountPercent: 100, pointsMultiplier: 1 },
    VIP: { discountPercent: 90, pointsMultiplier: 2 },
    FAMILY: { discountPercent: 85, pointsMultiplier: 1.5 },
  },
  earnEnabled: true, pointsPerYuan: 1, redeemEnabled: true,
  pointsPerYuanForRedemption: 100, maxRedeemPercent: 50,
};

function lines() {
  return [{ key: 'a', treatmentItemId: 'ti-wallet-a', code: 'A', name: '洁牙治疗', category: '洁牙', quantity: 1, unitPriceFen: 10_000, discountPercent: 100 }];
}

beforeAll(async () => {
  await db.open();
});

afterEach(async () => {
  await Promise.all(db.tables.map((table) => table.clear()));
  await db.users.put(actor); await db.patients.put(patient); await db.encounters.put(encounter);
});

afterAll(async () => {
  await db.close(); await db.delete();
});

async function setupMember() {
  await saveMemberSettings(settings, actor.id);
  await saveMembership({
    patientId: patient.id, level: 'VIP', planName: 'VIP 测试卡',
    startDate: '2026-01-01', endDate: '2027-12-31', feeFen: 0,
    isRenewal: false, feePaid: false,
  }, actor.id);
  await rechargeMemberAccount({ patientId: patient.id, amountFen: 50_000, paymentMethod: 'WECHAT' }, actor.id);
  // 管理员人工补入 1000 积分，仅用于验证抵扣与冲正；测试数据在内存库中。
  const { adjustMemberPoints } = await import('./memberWalletService');
  await adjustMemberPoints(patient.id, 1_000, '测试积分', actor.id);
}

async function createBill() {
  await db.treatmentItems.put({
    id: 'ti-wallet-a', tenantId: 't', clinicId: 'c', createdAt: '', updatedAt: '', syncVersion: 1,
    code: 'A', name: '洁牙治疗', category: '洁牙', price: 100, unit: '次', active: true, sortOrder: 1,
    kind: 'SERVICE', reviewStatus: 'CLINIC_CUSTOM', allowItemDiscount: true, allowOrderDiscount: true, allowMembershipDiscount: true,
  });
  const created = await createOrAppendReceivable({
    patientId: patient.id, encounterId: encounter.id, dentistId: actor.id,
    wholeDiscountPercent: 100, lines: lines(),
  }, actor.id);
  return created.bill;
}

describe('member wallet checkout', () => {
  it('充值逐笔入账，余额不足拒绝且不产生收款流水', async () => {
    await db.users.put(actor); await db.patients.put(patient);
    await rechargeMemberAccount({ patientId: patient.id, amountFen: 10_000, paymentMethod: 'CASH' }, actor.id);
    await expect(rechargeMemberAccount({ patientId: patient.id, amountFen: 0, paymentMethod: 'CASH' }, actor.id))
      .rejects.toMatchObject({ code: 'RECHARGE_AMOUNT_INVALID' });
    const account = await getMemberAccount(patient.id);
    expect(account).toMatchObject({ balanceFen: 10_000, totalRechargeFen: 10_000, points: 0 });
    expect(await db.financeTransactions.where('category').equals('MEMBERSHIP_RECHARGE').count()).toBe(1);
  });

  it('现金、余额、积分组合支付生成批次，幂等键不重复扣款', async () => {
    await setupMember();
    const bill = await createBill();
    const key = receivableItemKey(bill.items[0], 0);
    const input = {
      billId: bill.id, actorId: actor.id,
      allocations: [{ itemKey: key, amountFen: 7_300 }],
      payments: [{ paymentMethod: 'CASH' as const, amountFen: 4_000 }],
      memberPayment: { balanceFen: 3_000, pointsUsed: 300, idempotencyKey: 'checkout-once-1' },
    };
    const first = await receiveReceivablePaymentWithSettlement(input);
    expect(first.bill.receivedFen).toBe(7_300);
    expect(first.settlement).toMatchObject({ cashFen: 4_000, balanceFen: 3_000, pointsUsed: 300, pointsDiscountFen: 300, status: 'ACTIVE' });
    // 现金 40 元 + 余额 30 元 = 70 元，VIP 2 倍、每元 1 分，得 140 分。
    expect(first.settlement.pointsEarned).toBe(140);
    const account = await getMemberAccount(patient.id);
    expect(account?.balanceFen).toBe(47_000);
    expect(account?.points).toBe(840);

    const duplicate = await receiveReceivablePaymentWithSettlement(input);
    expect(duplicate.settlement.id).toBe(first.settlement.id);
    expect((await getMemberAccount(patient.id))?.balanceFen).toBe(47_000);
    expect(await db.memberSettlements.count()).toBe(1);

    const report = summarizeCashFlow(await db.financeTransactions.toArray());
    // 充值 500 元 + 现金治疗 40 元；余额与积分结算均不增加现金流。
    expect(report.incomeFen).toBe(54_000);
    expect(report.incomeByCategory.MEMBERSHIP_RECHARGE).toBe(50_000);
    expect(report.incomeByCategory.HYGIENE).toBe(4_000);
  });

  it('冲正恢复项目与账单欠费、退回余额和积分、扣回赠送并登记现金退款', async () => {
    await setupMember();
    const bill = await createBill();
    const key = receivableItemKey(bill.items[0], 0);
    const paid = await receiveReceivablePaymentWithSettlement({
      billId: bill.id, actorId: actor.id,
      allocations: [{ itemKey: key, amountFen: 7_300 }],
      payments: [{ paymentMethod: 'WECHAT', amountFen: 4_000 }],
      memberPayment: { balanceFen: 3_000, pointsUsed: 300 },
    });
    const reversedBill = await reverseMemberSettlement({ settlementId: paid.settlement.id, reason: '患者退费', actorId: actor.id });
    expect(reversedBill.receivedFen).toBe(0);
    expect(reversedBill.status).toBe('OPEN');
    expect(reversedBill.items[0].receivedFen).toBe(0);
    const account = await getMemberAccount(patient.id);
    // 原 1000 + 获得 140 - 使用 300 = 840；返还 300、扣回 140 = 1000。
    expect(account?.points).toBe(1_000);
    expect(account?.balanceFen).toBe(50_000);
    const refunds = await db.financeTransactions.filter((row) => row.category === 'REFUND').toArray();
    expect(refunds.find((row) => row.cashEffect === true)).toMatchObject({ amountFen: 4_000, settlementId: paid.settlement.id });
    expect(refunds.find((row) => row.paymentMethodLabel === '储值余额退回')).toMatchObject({ amountFen: 3_000, cashEffect: false });
    expect(refunds.find((row) => row.paymentMethodLabel === '积分抵扣返还')).toMatchObject({ amountFen: 300, cashEffect: false });
    expect((await db.financeTransactions.filter((row) => row.settlementId === paid.settlement.id && row.type === 'INCOME').toArray()).every((row) => row.status === 'VOID')).toBe(true);
    await expect(reverseMemberSettlement({ settlementId: paid.settlement.id, reason: '重复退款', actorId: actor.id }))
      .rejects.toMatchObject({ code: 'SETTLEMENT_ALREADY_REVERSED' });
  });

  it('指定套餐保存折扣快照，已使用套餐只能停用不能删除', async () => {
    const plan = await saveMemberPlan({
      name: 'VIP 年卡测试', level: 'VIP', durationMonths: 12, feeFen: 9900,
      discountEnabled: true, discountPercent: 85, active: true,
    }, actor.id);
    const card = await saveMembership({
      patientId: patient.id, level: plan.level, planName: plan.name,
      startDate: '2026-01-01', endDate: '2026-12-31', feeFen: plan.feeFen,
      isRenewal: false, packageId: plan.id,
    }, actor.id);
    expect(card.packageDiscountPercent).toBe(85);
    expect(effectiveMembershipDiscount(card, undefined)).toBe(85);

    await saveMemberPlan({
      id: plan.id, name: plan.name, level: plan.level, durationMonths: plan.durationMonths,
      feeFen: plan.feeFen, discountEnabled: true, discountPercent: 80, active: false,
    }, actor.id);
    expect((await db.memberships.get(card.id))?.packageDiscountPercent).toBe(85);
    await expect(deleteMemberPlan(plan.id, actor.id)).rejects.toMatchObject({ code: 'MEMBER_PLAN_IN_USE' });
    await expect(saveMembership({
      patientId: patient.id, level: plan.level, planName: plan.name,
      startDate: '2027-01-01', endDate: '2027-12-31', feeFen: plan.feeFen,
      isRenewal: true, packageId: plan.id,
    }, actor.id)).rejects.toMatchObject({ code: 'MEMBER_PLAN_INACTIVE' });
  });

  it('无优惠套餐明确为 100%，有优惠套餐必须小于 100%', async () => {
    const plan = await saveMemberPlan({
      name: '无优惠年卡', level: 'BASIC', durationMonths: 12, feeFen: 0,
      discountEnabled: false, discountPercent: 95, active: true,
    }, actor.id);
    expect(plan.discountPercent).toBe(100);
    await expect(saveMemberPlan({
      name: '错误折扣套餐', level: 'VIP', durationMonths: 12, feeFen: 0,
      discountEnabled: true, discountPercent: 100, active: true,
    }, actor.id)).rejects.toMatchObject({ code: 'MEMBER_PLAN_DISCOUNT_INVALID' });
  });

  it('积分超过抵扣上限或余额不足时整笔拒绝', async () => {
    await setupMember();
    const bill = await createBill();
    const key = receivableItemKey(bill.items[0], 0);
    await expect(receiveReceivablePaymentWithSettlement({
      billId: bill.id, actorId: actor.id,
      allocations: [{ itemKey: key, amountFen: 10_000 }],
      payments: [{ paymentMethod: 'CASH', amountFen: 4_000 }],
      memberPayment: { balanceFen: 1_000, pointsUsed: 6_000 },
    })).rejects.toMatchObject({ code: 'POINTS_REDEEM_LIMIT' });
    expect((await db.receivables.get(bill.id))?.receivedFen).toBe(0);
    expect((await getMemberAccount(patient.id))?.balanceFen).toBe(50_000);
  });
});
