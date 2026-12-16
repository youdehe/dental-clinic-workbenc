import 'fake-indexeddb/auto';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { db } from '@/data/db';
import type { Encounter, Patient, TreatmentItem, User } from '@/domain/types';
import {
  allocateIntegerAmounts, allocatePaymentSequentially, buildReceivableItems,
  createOrAppendReceivable, itemOutstandingFen, normalizeLegacyReceived,
  receiveReceivablePayment, receivableItemKey,
} from './checkoutService';

const actor: User = {
  id: 'u-checkout-test', tenantId: 't', clinicId: 'c', createdAt: '', updatedAt: '', syncVersion: 1,
  name: '测试收费员', role: 'ADMIN', title: '管理员', active: true, initials: '测', color: '#000',
};
const patient: Patient = {
  id: 'p-checkout-test', tenantId: 't', clinicId: 'c', createdAt: '', updatedAt: '', syncVersion: 1,
  chartNo: 'TEST-CHECKOUT', name: '测试患者', gender: 'FEMALE', tags: [], status: 'ACTIVE',
};
const encounter: Encounter = {
  id: 'e-checkout-test', tenantId: 't', clinicId: 'c', createdAt: '', updatedAt: '', syncVersion: 1,
  patientId: patient.id, dentistId: actor.id, visitType: 'NEW', scheduledAt: '2026-12-13T09:00',
  status: 'COMPLETED',
};

function lines() {
  return [
    { key: 'a', treatmentItemId: 'ti-a', code: 'A', name: '项目甲', category: '种植', quantity: 1, unitPriceFen: 10_000, discountPercent: 100 },
    { key: 'b', treatmentItemId: 'ti-b', code: 'B', name: '项目乙', category: '修复', quantity: 1, unitPriceFen: 20_001, discountPercent: 100 },
  ];
}

async function seedCatalogForCheckout(): Promise<void> {
  const items: TreatmentItem[] = lines().map((line) => ({
    id: line.treatmentItemId!, tenantId: 't', clinicId: 'c', createdAt: '', updatedAt: '', syncVersion: 1,
    category: line.category, code: line.code!, name: line.name, price: line.unitPriceFen / 100,
    unit: '次', active: true, sortOrder: 1, kind: 'SERVICE', reviewStatus: 'CLINIC_CUSTOM',
    allowItemDiscount: true, allowOrderDiscount: true, allowMembershipDiscount: true,
  }));
  await db.treatmentItems.bulkPut(items);
}

beforeAll(async () => {
  await db.open();
  await db.users.put(actor);
  await db.patients.put(patient);
  await db.encounters.put(encounter);
  await seedCatalogForCheckout();
});

afterEach(async () => {
  await Promise.all(db.tables.map((table) => table.clear()));
  await db.users.put(actor);
  await db.patients.put(patient);
  await db.encounters.put(encounter);
  await seedCatalogForCheckout();
});

afterAll(async () => {
  await db.close();
  await db.delete();
});

describe('checkout amount allocation', () => {
  it('按权重分摊且尾差不丢失', () => {
    expect(allocateIntegerAmounts([1, 1, 1], 100)).toEqual([34, 33, 33]);
    expect(allocateIntegerAmounts([0, 0], 100)).toEqual([0, 0]);
    const built = buildReceivableItems(lines(), 90);
    expect(built.originalFen).toBe(30_001);
    expect(built.totalFen).toBe(27_001);
    expect(built.discountFen).toBe(3_000);
    expect(built.items.map((item) => item.amountFen)).toEqual([9_000, 18_001]);
    expect(built.items.reduce((sum, item) => sum + item.amountFen, 0)).toBe(built.totalFen);
  });

  it('实收金额按勾选项目顺序自动核销', () => {
    expect(allocatePaymentSequentially(1_000, [
      { itemKey: 'a', outstandingFen: 900 },
      { itemKey: 'b', outstandingFen: 800 },
    ])).toEqual([
      { itemKey: 'a', amountFen: 900 },
      { itemKey: 'b', amountFen: 100 },
    ]);
    expect(allocatePaymentSequentially(500, [
      { itemKey: 'a', outstandingFen: 900 },
      { itemKey: 'b', outstandingFen: 800 },
    ])).toEqual([{ itemKey: 'a', amountFen: 500 }]);
  });

  it('旧账单按金额比例补全已收，不把历史已收再次计为欠费', () => {
    const legacy = buildReceivableItems(lines(), 100).items;
    const normalized = normalizeLegacyReceived({
      id: 'ar-legacy', tenantId: 't', clinicId: 'c', createdAt: '', updatedAt: '', syncVersion: 1,
      billNo: 'AR-OLD', patientId: patient.id, dentistId: actor.id, issuedAt: '2026-12-01',
      items: legacy.map(({ receivedFen: _receivedFen, ...item }) => item),
      totalFen: 30_001, receivedFen: 10_000, status: 'PARTIAL',
    });
    expect(normalized.items.reduce((sum, item) => sum + (item.receivedFen ?? 0), 0)).toBe(10_000);
    expect(normalized.items.reduce((sum, item) => sum + itemOutstandingFen(item), 0)).toBe(20_001);
  });
});

describe('createOrAppendReceivable robustness', () => {
  it('历史项目缺少收费分类时仍可划价，使用提交分类而不是向 Table.get 传空主键', async () => {
    await db.treatmentItems.update('ti-a', { category: undefined });
    const result = await createOrAppendReceivable({
      patientId: patient.id, encounterId: encounter.id, dentistId: actor.id,
      wholeDiscountPercent: 100, lines: lines(),
    }, actor.id);
    expect(result.bill.items).toHaveLength(2);
    expect(result.bill.items[0]).toMatchObject({ categoryId: undefined, category: '种植' });
  });
});

describe('receiveReceivablePayment', () => {
  it('按所选项目部分收款，支持组合支付并保留剩余欠费', async () => {
    const created = await createOrAppendReceivable({
      patientId: patient.id, encounterId: encounter.id, dentistId: actor.id,
      wholeDiscountPercent: 90, lines: lines(),
    }, actor.id);
    const keys = created.bill.items.map((item, index) => receivableItemKey(item, index));

    const afterFirst = await receiveReceivablePayment({
      billId: created.bill.id, actorId: actor.id,
      allocations: [{ itemKey: keys[0], amountFen: 9_000 }],
      payments: [{ paymentMethod: 'WECHAT', amountFen: 9_000 }],
    });
    expect(afterFirst.status).toBe('PARTIAL');
    expect(afterFirst.receivedFen).toBe(9_000);
    expect(afterFirst.items[0].receivedFen).toBe(9_000);
    expect(afterFirst.items[1].receivedFen).toBe(0);

    await expect(receiveReceivablePayment({
      billId: created.bill.id, actorId: actor.id,
      allocations: [{ itemKey: keys[0], amountFen: 1 }],
      payments: [{ paymentMethod: 'CASH', amountFen: 1 }],
    })).rejects.toMatchObject({ code: 'PAYMENT_ITEM_OVER' });

    const afterSecond = await receiveReceivablePayment({
      billId: created.bill.id, actorId: actor.id,
      allocations: [{ itemKey: keys[1], amountFen: 10_000 }],
      payments: [
        { paymentMethod: 'CASH', amountFen: 4_000 },
        { paymentMethod: 'ALIPAY', amountFen: 6_000, paymentMethodLabel: '支付宝' },
      ],
    });
    expect(afterSecond.receivedFen).toBe(19_000);
    expect(afterSecond.totalFen - afterSecond.receivedFen).toBe(8_001);

    const paid = await receiveReceivablePayment({
      billId: created.bill.id, actorId: actor.id,
      allocations: [{ itemKey: keys[1], amountFen: 8_001 }],
      payments: [{ paymentMethod: 'BANK_CARD', amountFen: 8_001 }],
    });
    expect(paid.status).toBe('PAID');
    expect(paid.paidAt).toBeTruthy();
    expect(paid.receivedFen).toBe(paid.totalFen);

    const transactions = await db.financeTransactions.filter((item) => item.receivableId === created.bill.id).toArray();
    expect(transactions).toHaveLength(4);
    expect(transactions.reduce((sum, item) => sum + item.amountFen, 0)).toBe(27_001);
    expect(transactions.every((item) => item.patientId === patient.id && item.referenceNo === encounter.id)).toBe(true);
  });

  it('支付合计与项目分摊不一致时整笔拒绝且不落流水', async () => {
    const created = await createOrAppendReceivable({
      patientId: patient.id, encounterId: encounter.id, dentistId: actor.id,
      wholeDiscountPercent: 100, lines: lines(),
    }, actor.id);
    const key = receivableItemKey(created.bill.items[0], 0);
    await expect(receiveReceivablePayment({
      billId: created.bill.id, actorId: actor.id,
      allocations: [{ itemKey: key, amountFen: 10_000 }],
      payments: [{ paymentMethod: 'CASH', amountFen: 9_999 }],
    })).rejects.toMatchObject({ code: 'PAYMENT_AMOUNT_MISMATCH' });
    const stored = await db.receivables.get(created.bill.id);
    expect(stored?.receivedFen).toBe(0);
    expect(await db.financeTransactions.count()).toBe(0);
  });
});
