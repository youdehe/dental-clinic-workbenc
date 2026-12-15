import 'fake-indexeddb/auto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { db } from '@/data/db';
import type { Encounter, Patient, TreatmentItem, User } from '@/domain/types';
import { saveCouponTemplate, issueCouponInstances, type CouponTemplateInput } from './couponService';
import {
  createOrAppendReceivable, receiveReceivablePaymentWithSettlement, receivableItemKey,
} from './checkoutService';
import { saveMemberPlan, saveMembership, addDays } from './membershipService';
import { reverseMemberSettlement } from './memberWalletService';
import { summarizeCashFlow } from './financeReportService';
import { todayLocal } from './id';

const actor: User = {
  id: 'u-coupon-checkout', tenantId: 't', clinicId: 'c', createdAt: '', updatedAt: '', syncVersion: 1,
  name: '券收费管理员', role: 'ADMIN', title: '管理员', active: true, initials: '收', color: '#000',
};
const patient: Patient = {
  id: 'p-coupon-checkout', tenantId: 't', clinicId: 'c', createdAt: '', updatedAt: '', syncVersion: 1,
  chartNo: 'TEST-COUPON-PAY', name: '券收费患者', gender: 'FEMALE', tags: [], status: 'ACTIVE',
};
const otherPatient: Patient = {
  ...patient, id: 'p-coupon-pay-other', chartNo: 'TEST-COUPON-PAY-2', name: '其他持券患者',
};
const encounter: Encounter = {
  id: 'e-coupon-checkout', tenantId: 't', clinicId: 'c', createdAt: '', updatedAt: '', syncVersion: 1,
  patientId: patient.id, dentistId: actor.id, visitType: 'NEW', scheduledAt: '2026-12-14T09:00', status: 'COMPLETED',
};
const itemA: TreatmentItem = {
  id: 'ti-pay-a', tenantId: 't', clinicId: 'c', createdAt: '', updatedAt: '', syncVersion: 1,
  code: 'A', name: '洁牙 A', category: '洁牙', price: 100, unit: '次', active: true, sortOrder: 1,
};

function couponInput(overrides: Partial<CouponTemplateInput> = {}): CouponTemplateInput {
  return {
    name: '收费测试券', kind: 'CASH', amountFen: 2_000, minSpendFen: 0, scope: { mode: 'ALL' },
    validityType: 'FIXED', startDate: '2026-01-01', endDate: '2027-12-31',
    allowMembershipStack: true, perPatientLimit: 20, active: true, ...overrides,
  };
}

async function createIssuedCoupon(overrides: Partial<CouponTemplateInput> = {}, patientId = patient.id) {
  const template = await saveCouponTemplate(couponInput(overrides), actor.id);
  const [coupon] = await db.transaction('rw', db.tables, () => issueCouponInstances({
    templateId: template.id, patientId, sourceType: 'MANUAL',
    idempotencyKey: `manual:${template.id}:${patientId}`, actorId: actor.id,
  }));
  return { template, coupon };
}

async function createBill(lines: Array<{ amountFen: number; category?: string; code?: string }> = [{ amountFen: 10_000 }]) {
  await db.treatmentItems.bulkPut(lines.map((line, index) => ({
    ...itemA,
    id: `ti-coupon-${index}-${line.amountFen}-${line.category ?? 'default'}`,
    code: line.code ?? `M${index}`, name: `手工项目 ${index + 1}`,
    category: line.category ?? (index === 0 ? '洁牙' : '修复'), price: line.amountFen / 100,
    allowItemDiscount: true, allowOrderDiscount: true, allowMembershipDiscount: true,
  })));
  const created = await createOrAppendReceivable({
    patientId: patient.id, encounterId: encounter.id, dentistId: actor.id, wholeDiscountPercent: 100,
    lines: lines.map((line, index) => ({
      key: `manual-${index}`, treatmentItemId: `ti-coupon-${index}-${line.amountFen}-${line.category ?? 'default'}`, code: line.code ?? `M${index}`, name: `手工项目 ${index + 1}`,
      category: line.category ?? (index === 0 ? '洁牙' : '修复'), quantity: 1,
      unitPriceFen: line.amountFen, discountPercent: 100,
    })),
  }, actor.id);
  return created.bill;
}

function itemKey(bill: Awaited<ReturnType<typeof createBill>>, index = 0): string {
  return receivableItemKey(bill.items[index], index);
}

beforeAll(async () => {
  await db.open();
});

beforeEach(async () => {
  await Promise.all(db.tables.map((table) => table.clear()));
  await db.users.put(actor);
  await db.patients.bulkPut([patient, otherPatient]);
  await db.encounters.put(encounter);
  await db.treatmentItems.put(itemA);
});

afterAll(async () => {
  await db.close();
  await db.delete();
});

describe('membership plan coupon grants', () => {
  it('按数量赠券、requestKey 重试不重复，并保存开卡时套餐快照', async () => {
    const cash = await saveCouponTemplate(couponInput({ name: '开卡代金券' }), actor.id);
    const percent = await saveCouponTemplate(couponInput({
      name: '开卡折扣券', kind: 'PERCENT', amountFen: undefined, discountPercent: 90,
    }), actor.id);
    const planInput = {
      name: '赠券 VIP 套餐', level: 'VIP' as const, durationMonths: 12, feeFen: 0,
      discountEnabled: true, discountPercent: 90,
      discountScope: { mode: 'ITEMS' as const, treatmentItemIds: [itemA.id] },
      discountThresholdFen: 5_000,
      couponGrants: [{ templateId: cash.id, quantity: 2 }, { templateId: percent.id, quantity: 1 }],
      active: true,
    };
    const plan = await saveMemberPlan(planInput, actor.id);
    const request = {
      patientId: patient.id, level: plan.level, planName: plan.name,
      startDate: '2026-01-01', endDate: '2027-12-31', feeFen: 0,
      isRenewal: false, packageId: plan.id, requestKey: 'membership-open-request-1',
    };
    const card = await saveMembership(request, actor.id);
    expect(card).toMatchObject({
      packageId: plan.id, packageDiscountPercent: 90, packageThresholdFen: 5_000,
    });
    expect(card.packageScope).toMatchObject({ mode: 'ITEMS', treatmentItemIds: [itemA.id] });
    expect(card.packageCouponGrants).toEqual([
      { templateId: cash.id, quantity: 2, name: cash.name },
      { templateId: percent.id, quantity: 1, name: percent.name },
    ]);
    const issued = await db.couponInstances.where('membershipId').equals(card.id).toArray();
    expect(issued).toHaveLength(3);
    expect(issued.filter((row) => row.templateId === cash.id)).toHaveLength(2);
    expect(issued.every((row) => row.sourceType === 'PLAN' && row.status === 'ISSUED')).toBe(true);

    const duplicate = await saveMembership(request, actor.id);
    expect(duplicate.id).toBe(card.id);
    expect(await db.memberships.count()).toBe(1);
    expect(await db.couponInstances.count()).toBe(3);

    await saveMemberPlan({
      ...planInput, id: plan.id, discountPercent: 80,
      discountScope: { mode: 'CATEGORIES', categories: ['修复'] }, discountThresholdFen: 6_000,
      couponGrants: [{ templateId: cash.id, quantity: 1 }, { templateId: percent.id, quantity: 2 }],
    }, actor.id);
    const oldCard = await db.memberships.get(card.id);
    expect(oldCard?.packageDiscountPercent).toBe(90);
    expect(oldCard?.packageThresholdFen).toBe(5_000);
    expect(oldCard?.packageScope?.mode).toBe('ITEMS');
    expect(oldCard?.packageCouponGrants?.map((grant) => grant.quantity)).toEqual([2, 1]);

    const renewal = await saveMembership({
      ...request, startDate: '2028-01-01', endDate: '2028-12-31', isRenewal: true,
      previousId: card.id, requestKey: 'membership-renew-request-1',
    }, actor.id);
    expect(renewal.packageDiscountPercent).toBe(80);
    expect(renewal.packageThresholdFen).toBe(6_000);
    expect(renewal.packageScope).toMatchObject({ mode: 'CATEGORIES', categories: ['修复'] });
    expect(renewal.packageCouponGrants?.map((grant) => grant.quantity)).toEqual([1, 2]);
    expect(await db.couponInstances.where('membershipId').equals(renewal.id).count()).toBe(3);
    expect(await db.couponInstances.count()).toBe(6);
  });
});

describe('coupon checkout accounting', () => {
  it('100 元账单用 20 元券和 80 元现金结清，账目一致且重复幂等', async () => {
    const bill = await createBill();
    const { coupon } = await createIssuedCoupon();
    const input = {
      billId: bill.id, actorId: actor.id,
      allocations: [{ itemKey: itemKey(bill), amountFen: 8_000 }],
      payments: [{ paymentMethod: 'CASH' as const, amountFen: 8_000 }],
      memberPayment: { couponInstanceId: coupon.id, idempotencyKey: 'coupon-pay-once-1' },
    };
    const first = await receiveReceivablePaymentWithSettlement(input);
    expect(first.bill).toMatchObject({
      receivedFen: 10_000, couponDiscountFen: 2_000, totalFen: 10_000, status: 'PAID',
    });
    expect(first.bill.items[0]).toMatchObject({ receivedFen: 10_000, couponDiscountFen: 2_000 });
    expect(first.settlement).toMatchObject({
      totalFen: 10_000, couponDiscountFen: 2_000, cashFen: 8_000,
      couponInstanceId: coupon.id, status: 'ACTIVE',
    });
    expect(first.settlement.couponAllocations).toEqual([
      { itemKey: itemKey(bill), itemName: bill.items[0].name, amountFen: 2_000 },
    ]);
    const income = await db.financeTransactions.filter((row) => (
      row.settlementId === first.settlement.id && row.type === 'INCOME'
    )).toArray();
    expect(income).toHaveLength(1);
    expect(income[0]).toMatchObject({ amountFen: 8_000, cashEffect: true, status: 'ACTIVE' });
    const report = summarizeCashFlow(await db.financeTransactions.toArray());
    expect(report.incomeFen).toBe(8_000);
    expect(await db.couponInstances.get(coupon.id)).toMatchObject({
      status: 'USED', usedSettlementId: first.settlement.id, usedBillId: bill.id,
    });

    const duplicate = await receiveReceivablePaymentWithSettlement(input);
    expect(duplicate.settlement.id).toBe(first.settlement.id);
    expect(duplicate.bill.receivedFen).toBe(10_000);
    expect(duplicate.bill.couponDiscountFen).toBe(2_000);
    expect(await db.memberSettlements.count()).toBe(1);
    expect(await db.financeTransactions.filter((row) => row.settlementId === first.settlement.id).count()).toBe(1);
    expect((await db.receivables.get(bill.id))?.receivedFen).toBe(10_000);
  });

  it('100 元账单可由 100 元券全额核销，零现金且重复请求保持幂等', async () => {
    const bill = await createBill();
    const { coupon } = await createIssuedCoupon({ amountFen: 10_000 });
    const input = {
      billId: bill.id, actorId: actor.id,
      // 用券时仍须保留所选项目；现金/余额/积分实际核销金额为 0。
      allocations: [{ itemKey: itemKey(bill), amountFen: 0 }],
      payments: [],
      memberPayment: { couponInstanceId: coupon.id, idempotencyKey: 'coupon-pay-full-1' },
    };

    const first = await receiveReceivablePaymentWithSettlement(input);
    expect(first.bill).toMatchObject({
      status: 'PAID', totalFen: 10_000, receivedFen: 10_000, couponDiscountFen: 10_000,
    });
    expect(first.bill.items[0]).toMatchObject({ receivedFen: 10_000, couponDiscountFen: 10_000 });
    expect(first.settlement).toMatchObject({
      totalFen: 10_000, cashFen: 0, balanceFen: 0, pointsDiscountFen: 0,
      couponDiscountFen: 10_000, couponInstanceId: coupon.id, status: 'ACTIVE',
    });
    expect(first.settlement.allocations).toEqual([{ itemKey: itemKey(bill), amountFen: 0 }]);
    expect(await db.financeTransactions.count()).toBe(0);
    expect(await db.couponInstances.get(coupon.id)).toMatchObject({
      status: 'USED', usedSettlementId: first.settlement.id, usedBillId: bill.id,
    });

    const duplicate = await receiveReceivablePaymentWithSettlement(input);
    expect(duplicate.settlement.id).toBe(first.settlement.id);
    expect(duplicate.bill.receivedFen).toBe(10_000);
    expect(duplicate.bill.couponDiscountFen).toBe(10_000);
    expect(await db.memberSettlements.count()).toBe(1);
    expect(await db.financeTransactions.count()).toBe(0);
    expect(await db.couponInstances.get(coupon.id)).toMatchObject({
      status: 'USED', usedSettlementId: first.settlement.id,
    });
  });

  it('整批冲正恢复应收并把未过期券恢复为 ISSUED', async () => {
    const bill = await createBill();
    const { coupon } = await createIssuedCoupon();
    const paid = await receiveReceivablePaymentWithSettlement({
      billId: bill.id, actorId: actor.id,
      allocations: [{ itemKey: itemKey(bill), amountFen: 8_000 }],
      payments: [{ paymentMethod: 'CASH', amountFen: 8_000 }],
      memberPayment: { couponInstanceId: coupon.id, idempotencyKey: 'coupon-reverse-1' },
    });
    const reversed = await reverseMemberSettlement({
      settlementId: paid.settlement.id, reason: '整单退费', actorId: actor.id,
    });
    expect(reversed).toMatchObject({ receivedFen: 0, couponDiscountFen: 0, status: 'OPEN' });
    expect(reversed.items[0]).toMatchObject({ receivedFen: 0, couponDiscountFen: 0 });
    expect(await db.couponInstances.get(coupon.id)).toMatchObject({
      status: 'ISSUED', usedAt: undefined, usedSettlementId: undefined, usedBillId: undefined,
    });
    expect(await db.memberSettlements.get(paid.settlement.id)).toMatchObject({ status: 'REVERSED' });
    expect(await db.financeTransactions.filter((row) => (
      row.settlementId === paid.settlement.id && row.type === 'EXPENSE' && row.category === 'REFUND'
    )).toArray()).toHaveLength(1);
  });

  it('冲正时已过期的券作废且不恢复', async () => {
    const bill = await createBill();
    const { coupon } = await createIssuedCoupon();
    const paid = await receiveReceivablePaymentWithSettlement({
      billId: bill.id, actorId: actor.id,
      allocations: [{ itemKey: itemKey(bill), amountFen: 8_000 }],
      payments: [{ paymentMethod: 'CASH', amountFen: 8_000 }],
      memberPayment: { couponInstanceId: coupon.id },
    });
    await db.couponInstances.update(coupon.id, { validUntil: addDays(todayLocal(), -1) });
    const reversed = await reverseMemberSettlement({
      settlementId: paid.settlement.id, reason: '隔日退费', actorId: actor.id,
    });
    expect(reversed.receivedFen).toBe(0);
    expect(reversed.couponDiscountFen).toBe(0);
    expect(reversed.items[0].receivedFen).toBe(0);
    expect((await db.couponInstances.get(coupon.id))?.status).toBe('VOID');
    expect((await db.couponInstances.get(coupon.id))?.voidReason).toContain('已过期');
  });

  it('不适用项目不能用券，且失败时不核销、不改账单', async () => {
    const bill = await createBill([
      { amountFen: 3_000, category: '洁牙' }, { amountFen: 7_000, category: '修复' },
    ]);
    const { coupon } = await createIssuedCoupon({
      scope: { mode: 'CATEGORIES', categories: ['洁牙'] },
    });
    await expect(receiveReceivablePaymentWithSettlement({
      billId: bill.id, actorId: actor.id,
      allocations: [{ itemKey: itemKey(bill, 1), amountFen: 7_000 }],
      payments: [{ paymentMethod: 'CASH', amountFen: 7_000 }],
      memberPayment: { couponInstanceId: coupon.id },
    })).rejects.toMatchObject({ code: 'COUPON_NOT_USABLE' });
    const stored = await db.receivables.get(bill.id);
    expect(stored?.receivedFen).toBe(0);
    expect(stored?.couponDiscountFen ?? 0).toBe(0);
    expect(await db.couponInstances.get(coupon.id)).toMatchObject({ status: 'ISSUED' });
    expect(await db.memberSettlements.count()).toBe(0);
    expect(await db.financeTransactions.count()).toBe(0);
  });

  it('混合账单只抵扣适用行，不适用行按原欠费现金结清', async () => {
    const bill = await createBill([
      { amountFen: 3_000, category: '洁牙' }, { amountFen: 7_000, category: '修复' },
    ]);
    const { coupon } = await createIssuedCoupon({
      amountFen: 1_000, scope: { mode: 'CATEGORIES', categories: ['洁牙'] },
    });
    const paid = await receiveReceivablePaymentWithSettlement({
      billId: bill.id, actorId: actor.id,
      allocations: [
        { itemKey: itemKey(bill, 0), amountFen: 2_000 },
        { itemKey: itemKey(bill, 1), amountFen: 7_000 },
      ],
      payments: [{ paymentMethod: 'CASH', amountFen: 9_000 }],
      memberPayment: { couponInstanceId: coupon.id },
    });
    expect(paid.bill).toMatchObject({ receivedFen: 10_000, couponDiscountFen: 1_000, status: 'PAID' });
    expect(paid.bill.items.map((item) => item.receivedFen)).toEqual([3_000, 7_000]);
    expect(paid.bill.items.map((item) => item.couponDiscountFen ?? 0)).toEqual([1_000, 0]);
    expect(paid.settlement.couponAllocations).toHaveLength(1);
    expect(paid.settlement.couponAllocations?.[0]).toMatchObject({
      itemKey: itemKey(bill, 0), amountFen: 1_000,
    });
  });

  it('用券时勾选项目必须结清，部分现金核销整笔拒绝', async () => {
    const bill = await createBill();
    const { coupon } = await createIssuedCoupon();
    await expect(receiveReceivablePaymentWithSettlement({
      billId: bill.id, actorId: actor.id,
      allocations: [{ itemKey: itemKey(bill), amountFen: 7_000 }],
      payments: [{ paymentMethod: 'CASH', amountFen: 7_000 }],
      memberPayment: { couponInstanceId: coupon.id },
    })).rejects.toMatchObject({ code: 'COUPON_SETTLE_FULL_ITEM' });
    const stored = await db.receivables.get(bill.id);
    expect(stored?.receivedFen).toBe(0);
    expect(stored?.items[0].receivedFen).toBe(0);
    expect(stored?.items[0].couponDiscountFen ?? 0).toBe(0);
    expect(await db.couponInstances.get(coupon.id)).toMatchObject({ status: 'ISSUED' });
    expect(await db.financeTransactions.count()).toBe(0);
  });

  it('无 id 的多项目旧账单按 legacy key 分摊用券，并可整批冲正', async () => {
    const created = await createBill([
      { amountFen: 3_333, category: '洁牙' },
      { amountFen: 3_333, category: '修复' },
      { amountFen: 3_334, category: '检查' },
    ]);
    const legacyItems = created.items.map(({ id: _id, ...item }) => ({ ...item }));
    await db.receivables.update(created.id, { items: legacyItems });
    const { coupon } = await createIssuedCoupon({ amountFen: 1_000 });
    const expectedCoupon = [333, 333, 334];
    const expectedCash = legacyItems.map((item, index) => item.amountFen - expectedCoupon[index]);
    const paid = await receiveReceivablePaymentWithSettlement({
      billId: created.id, actorId: actor.id,
      allocations: legacyItems.map((_, index) => ({
        itemKey: `legacy-${index + 1}`, amountFen: expectedCash[index],
      })),
      payments: [{ paymentMethod: 'CASH', amountFen: 9_000 }],
      memberPayment: { couponInstanceId: coupon.id, idempotencyKey: 'coupon-legacy-pay-1' },
    });
    expect(paid.bill).toMatchObject({ receivedFen: 10_000, couponDiscountFen: 1_000, status: 'PAID' });
    expect(paid.bill.items.map((item) => item.receivedFen)).toEqual([3_333, 3_333, 3_334]);
    expect(paid.bill.items.map((item) => item.couponDiscountFen)).toEqual(expectedCoupon);
    expect(paid.settlement.couponAllocations?.map((row) => row.itemKey)).toEqual([
      'legacy-1', 'legacy-2', 'legacy-3',
    ]);
    expect(paid.settlement.couponAllocations?.map((row) => row.amountFen)).toEqual(expectedCoupon);

    // 冲正兼容没有持久化明细 ID 的历史账单，继续走 legacy-N 回退匹配。
    await db.receivables.update(created.id, {
      items: paid.bill.items.map(({ id: _id, ...item }) => ({ ...item })),
    });
    const reversed = await reverseMemberSettlement({
      settlementId: paid.settlement.id, reason: '旧账单退费', actorId: actor.id,
    });
    expect(reversed).toMatchObject({ receivedFen: 0, couponDiscountFen: 0, status: 'OPEN' });
    expect(reversed.items.map((item) => item.receivedFen)).toEqual([0, 0, 0]);
    expect(reversed.items.map((item) => item.couponDiscountFen)).toEqual([0, 0, 0]);
    expect(await db.couponInstances.get(coupon.id)).toMatchObject({
      status: 'ISSUED', usedSettlementId: undefined, usedBillId: undefined,
    });
  });

  it('收费服务端拒绝其他患者的券', async () => {
    const bill = await createBill();
    const { coupon } = await createIssuedCoupon({}, otherPatient.id);
    await expect(receiveReceivablePaymentWithSettlement({
      billId: bill.id, actorId: actor.id,
      allocations: [{ itemKey: itemKey(bill), amountFen: 8_000 }],
      payments: [{ paymentMethod: 'CASH', amountFen: 8_000 }],
      memberPayment: { couponInstanceId: coupon.id },
    })).rejects.toMatchObject({ code: 'COUPON_PATIENT_MISMATCH' });
    expect(await db.receivables.get(bill.id)).toMatchObject({ receivedFen: 0 });
    expect(await db.couponInstances.get(coupon.id)).toMatchObject({ status: 'ISSUED' });
  });
});
