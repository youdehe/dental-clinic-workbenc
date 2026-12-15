import 'fake-indexeddb/auto';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { db } from '@/data/db';
import type { Encounter, InventoryItem, Membership, Patient, TreatmentItem, User } from '@/domain/types';
import { createInventoryMovement, resolveInventoryPurchasePrice } from './inventoryService';
import { createOrAppendReceivable, type PricingLineInput } from './checkoutService';
import { saveChargePackage } from './chargeCatalogService';
import { defaultMemberSettings } from './membershipService';

const actor: User = { id: 'u-stock-checkout', tenantId: 't', clinicId: 'c', createdAt: '', updatedAt: '', syncVersion: 1, name: '库管', role: 'ADMIN', title: '管理员', active: true, initials: '库', color: '#000' };
const patient: Patient = { id: 'p-stock-checkout', tenantId: 't', clinicId: 'c', createdAt: '', updatedAt: '', syncVersion: 1, chartNo: 'STOCK-1', name: '库存患者', gender: 'FEMALE', tags: [], status: 'ACTIVE' };

function inventory(id: string, patch: Partial<InventoryItem> = {}): InventoryItem {
  return {
    id, tenantId: 't', clinicId: 'c', createdAt: '', updatedAt: '', syncVersion: 1,
    sku: id, name: id, category: 'MATERIAL', unit: '支', lowStockThreshold: 1,
    expiryWarnDays: 90, trackBatch: false, stock: 0, active: true, ...patch,
  };
}

function treatmentFor(line: PricingLineInput): TreatmentItem {
  return {
    id: line.treatmentItemId!, tenantId: 't', clinicId: 'c', createdAt: '', updatedAt: '', syncVersion: 1,
    category: 'material', code: line.code ?? line.key, name: line.name, price: line.unitPriceFen / 100,
    unit: line.unit ?? '支', active: true, sortOrder: 1, kind: 'CONSUMABLE', reviewStatus: 'CLINIC_CUSTOM',
    inventoryItemId: line.inventoryItemId, consumablePricingMode: 'PURCHASE_COST',
    allowItemDiscount: false, allowOrderDiscount: false, allowMembershipDiscount: false,
  };
}

async function catalogFor(lines: PricingLineInput[]): Promise<void> {
  await db.treatmentItems.bulkPut(lines.filter((line) => line.treatmentItemId).map(treatmentFor));
}

function consumable(itemId: string, priceFen: number, patch: Partial<PricingLineInput> = {}): PricingLineInput {
  return {
    key: itemId, treatmentItemId: `ti-${itemId}`, name: itemId, category: '耗材', quantity: 2,
    unitPriceFen: priceFen, discountPercent: 100, kind: 'CONSUMABLE', inventoryItemId: itemId,
    consumablePricingMode: 'PURCHASE_COST', allowItemDiscount: false, allowOrderDiscount: false,
    allowMembershipDiscount: false, ...patch,
  };
}

beforeAll(async () => { await db.open(); await db.users.put(actor); await db.patients.put(patient); });
afterEach(async () => {
  await Promise.all(db.tables.map((table) => table.clear()));
  await db.users.put(actor); await db.patients.put(patient);
});
afterAll(async () => { await db.close(); await db.delete(); });

describe('charge and inventory atomicity', () => {
  it('records purchase cost, charges that price and traces every outbound to receivable item', async () => {
    await db.inventoryItems.put(inventory('inv-a'));
    await createInventoryMovement({ itemId: 'inv-a', type: 'IN', quantity: 10, reason: '采购入库', unitCostFen: 1250 }, actor.id);
    expect(await resolveInventoryPurchasePrice('inv-a')).toBe(1250);
    const lines = [consumable('inv-a', 1250), { key: 's', treatmentItemId: 'ti-check-service', name: '检查', category: '检查', quantity: 1, unitPriceFen: 1000, discountPercent: 100 }];
    await catalogFor(lines);
    await db.treatmentItems.update('ti-check-service', { kind: 'SERVICE', inventoryItemId: undefined, allowItemDiscount: true, allowOrderDiscount: true, allowMembershipDiscount: true });
    const created = await createOrAppendReceivable({
      patientId: patient.id, dentistId: actor.id, wholeDiscountPercent: 80, lines,
    }, actor.id);
    const item = created.bill.items.find((value) => value.inventoryItemId === 'inv-a')!;
    expect(item.amountFen).toBe(2500);
    expect(item.inventoryDeducted).toBe(true);
    expect(created.bill.totalFen).toBe(3300);
    expect((await db.inventoryItems.get('inv-a'))?.stock).toBe(8);
    const movement = await db.inventoryMovements.where('receivableItemId').equals(item.id!).first();
    expect(movement).toMatchObject({ receivableId: created.bill.id, patientId: patient.id, quantity: -2, unitCostFen: 1250, costFen: 2500 });
  });

  it('rejects catalog-less low prices, forged categories and zero-amount authority bypass', async () => {
    await db.inventoryItems.put(inventory('inv-forge', { stock: 5, purchasePriceFen: 100 }));
    const forged = consumable('inv-forge', 1);
    await expect(createOrAppendReceivable({ patientId: patient.id, dentistId: actor.id, wholeDiscountPercent: 100, lines: [{ ...forged, treatmentItemId: undefined }] }, actor.id))
      .rejects.toMatchObject({ code: 'TREATMENT_ITEM_REQUIRED' });
    await expect(createOrAppendReceivable({ patientId: patient.id, dentistId: actor.id, wholeDiscountPercent: 100, lines: [{ ...forged, treatmentItemId: 'missing' }] }, actor.id))
      .rejects.toMatchObject({ code: 'TREATMENT_ITEM_NOT_FOUND' });

    const service = {
      ...treatmentFor({ ...forged, treatmentItemId: 'ti-forge-service', unitPriceFen: 10000 }),
      kind: 'SERVICE' as const, inventoryItemId: undefined, allowItemDiscount: true,
      allowOrderDiscount: true, allowMembershipDiscount: true,
    };
    await db.treatmentItems.put(service);
    await db.chargeCategories.bulkPut([
      { id: 'real-category', tenantId: 't', clinicId: 'c', createdAt: '', updatedAt: '', syncVersion: 1, name: '真实分类', sortOrder: 1 },
      { id: 'material', tenantId: 't', clinicId: 'c', createdAt: '', updatedAt: '', syncVersion: 1, name: '真实材料分类', sortOrder: 2 },
    ]);
    const validLine: PricingLineInput = {
      key: 'forge-service', treatmentItemId: service.id, name: service.name, category: '伪造分类', categoryId: 'forged-category',
      quantity: 1, unitPriceFen: 10000, discountPercent: 100,
      allowItemDiscount: true, allowOrderDiscount: true, allowMembershipDiscount: true,
    };
    const zeroClaim = { ...validLine, discountPercent: 0, allowItemDiscount: false };
    await expect(createOrAppendReceivable({ patientId: patient.id, dentistId: actor.id, wholeDiscountPercent: 100, lines: [zeroClaim] }, actor.id))
      .rejects.toMatchObject({ code: 'RECEIVABLE_AMOUNT_INVALID' });
    expect(await db.receivables.count()).toBe(0);
    expect((await db.inventoryItems.get('inv-forge'))?.stock).toBe(5);

    const card: Membership = {
      id: 'm-forge-scope', tenantId: 't', clinicId: 'c', createdAt: '', updatedAt: '', syncVersion: 1,
      patientId: patient.id, planName: '范围套餐', level: 'VIP', startDate: '2026-01-01', endDate: '2099-12-31',
      feeFen: 0, status: 'ACTIVE', isRenewal: false, packageDiscountPercent: 50,
      packageScope: { mode: 'CATEGORIES', categories: ['real-category'] }, packageThresholdFen: 0,
    };
    await db.memberships.put(card);
    await expect(createOrAppendReceivable({
      patientId: patient.id, dentistId: actor.id, wholeDiscountPercent: 100, membershipLevel: 'VIP', membershipDiscountPercent: 50,
      packageDiscount: { percent: 50, scope: card.packageScope!, thresholdFen: 0 }, lines: [validLine],
    }, actor.id)).resolves.toMatchObject({ bill: { totalFen: 10000 } });
    const bill = (await db.receivables.toArray()).at(-1);
    expect(bill?.items[0]).toMatchObject({ categoryId: service.category, category: '真实材料分类', packageDiscountPercent: undefined });
  });

  it('makes concurrent retries with the same idempotency key create one bill and one outbound', async () => {
    await db.inventoryItems.put(inventory('inv-idempotent', { stock: 10, purchasePriceFen: 100 }));
    const line = consumable('inv-idempotent', 100, { quantity: 1 });
    await catalogFor([line]);
    const request = {
      idempotencyKey: 'charge-submit-concurrent', patientId: patient.id, dentistId: actor.id,
      wholeDiscountPercent: 100, lines: [line],
    };
    const originalRequest = JSON.stringify(request);
    const [first, second] = await Promise.all([
      createOrAppendReceivable(request, actor.id),
      createOrAppendReceivable(request, actor.id),
    ]);
    expect(first.bill.id).toBe(second.bill.id);
    expect(JSON.stringify(request)).toBe(originalRequest);
    const retry = await createOrAppendReceivable(request, actor.id);
    expect(retry.bill.id).toBe(first.bill.id);
    expect(retry.appended).toBe(first.appended);
    expect(await db.receivables.count()).toBe(1);
    expect((await db.inventoryItems.get('inv-idempotent'))?.stock).toBe(9);
    expect(await db.inventoryMovements.where('receivableId').equals(first.bill.id).count()).toBe(1);
    await expect(createOrAppendReceivable({ ...request, wholeDiscountPercent: 90 }, actor.id))
      .rejects.toMatchObject({ code: 'IDEMPOTENCY_KEY_REUSED' });
    await expect(createOrAppendReceivable({ ...request, note: '修改备注' }, actor.id))
      .rejects.toMatchObject({ code: 'IDEMPOTENCY_KEY_REUSED' });
    expect(await db.receivables.count()).toBe(1);
    expect((await db.inventoryItems.get('inv-idempotent'))?.stock).toBe(9);
  });

  it('allocates shared inventory cost across multiple lines in FEFO order', async () => {
    await db.inventoryItems.put(inventory('inv-shared', { trackBatch: true }));
    await createInventoryMovement({ itemId: 'inv-shared', type: 'IN', quantity: 2, reason: '首批', batchNo: 'S-B1', expiryDate: '2030-01-01', unitCostFen: 1000 }, actor.id);
    await createInventoryMovement({ itemId: 'inv-shared', type: 'IN', quantity: 8, reason: '次批', batchNo: 'S-B2', expiryDate: '2031-01-01', unitCostFen: 1200 }, actor.id);
    const first = consumable('inv-shared', 1000, { treatmentItemId: 'ti-shared-a', key: 'shared-a', quantity: 2 });
    const second = consumable('inv-shared', 1200, { treatmentItemId: 'ti-shared-b', key: 'shared-b', quantity: 2 });
    await catalogFor([first, second]);
    const created = await createOrAppendReceivable({ patientId: patient.id, dentistId: actor.id, wholeDiscountPercent: 100, lines: [first, second] }, actor.id);
    expect(created.bill.items.map((item) => item.unitPriceFen)).toEqual([1000, 1200]);
    expect(created.bill.totalFen).toBe(4400);
    const movements = await db.inventoryMovements.where('receivableId').equals(created.bill.id).toArray();
    expect(movements.reduce((sum, movement) => sum + (movement.costFen ?? 0), 0)).toBe(4400);
    expect((await db.inventoryBatches.where('itemId').equals('inv-shared').and((batch) => batch.batchNo === 'S-B1').first())?.quantity).toBe(0);
    expect((await db.inventoryBatches.where('itemId').equals('inv-shared').and((batch) => batch.batchNo === 'S-B2').first())?.quantity).toBe(6);
  });

  it('rejects encounter and receivable belonging to another patient before stock movement', async () => {
    const other: Patient = { ...patient, id: 'p-other', chartNo: 'OTHER-1', name: '其他患者' };
    await db.patients.put(other);
    const encounter: Encounter = {
      id: 'enc-other-patient', tenantId: 't', clinicId: 'c', createdAt: '', updatedAt: '', syncVersion: 1,
      patientId: other.id, dentistId: actor.id, scheduledAt: '2026-12-14T10:00', status: 'IN_PROGRESS', visitType: 'NEW',
    };
    await db.encounters.put(encounter);
    await db.inventoryItems.put(inventory('inv-patient-match', { stock: 5, purchasePriceFen: 100 }));
    const line = consumable('inv-patient-match', 100);
    await catalogFor([line]);
    await expect(createOrAppendReceivable({ patientId: patient.id, encounterId: encounter.id, dentistId: actor.id, wholeDiscountPercent: 100, lines: [line] }, actor.id))
      .rejects.toMatchObject({ code: 'ENCOUNTER_PATIENT_MISMATCH' });
    expect(await db.receivables.count()).toBe(0);
    expect((await db.inventoryItems.get('inv-patient-match'))?.stock).toBe(5);

    await db.encounters.update(encounter.id, { patientId: patient.id });
    const valid = await createOrAppendReceivable({ patientId: patient.id, encounterId: encounter.id, dentistId: actor.id, wholeDiscountPercent: 100, lines: [line] }, actor.id);
    await db.receivables.update(valid.bill.id, { patientId: other.id });
    await expect(createOrAppendReceivable({ patientId: patient.id, encounterId: encounter.id, dentistId: actor.id, wholeDiscountPercent: 100, lines: [line] }, actor.id))
      .rejects.toMatchObject({ code: 'RECEIVABLE_PATIENT_MISMATCH' });
    expect(await db.receivables.count()).toBe(1);
    expect((await db.inventoryItems.get('inv-patient-match'))?.stock).toBe(3);
  });

  it('rolls back all receivable and stock changes when a later item is short', async () => {
    await db.inventoryItems.bulkPut([inventory('inv-a', { stock: 10, purchasePriceFen: 100 }), inventory('inv-b', { stock: 1, purchasePriceFen: 200 })]);
    const beforeMovements = await db.inventoryMovements.count();
    const lines = [consumable('inv-a', 100), consumable('inv-b', 200)];
    await catalogFor(lines);
    await expect(createOrAppendReceivable({
      patientId: patient.id,
      dentistId: actor.id,
      wholeDiscountPercent: 100,
      lines,
    }, actor.id)).rejects.toMatchObject({ code: 'INSUFFICIENT_STOCK' });
    expect(await db.receivables.count()).toBe(0);
    expect(await db.inventoryMovements.count()).toBe(beforeMovements);
    expect((await db.inventoryItems.get('inv-a'))?.stock).toBe(10);
    expect((await db.inventoryItems.get('inv-b'))?.stock).toBe(1);
  });

  it('uses weighted actual batch cost and preserves total cost across batches', async () => {
    await db.inventoryItems.put(inventory('inv-batch', { trackBatch: true }));
    await createInventoryMovement({ itemId: 'inv-batch', type: 'IN', quantity: 2, reason: '第一批', batchNo: 'B1', expiryDate: '2030-01-01', unitCostFen: 1000 }, actor.id);
    await createInventoryMovement({ itemId: 'inv-batch', type: 'IN', quantity: 3, reason: '第二批', batchNo: 'B2', expiryDate: '2031-01-01', unitCostFen: 1200 }, actor.id);
    const lines = [consumable('inv-batch', 1120, { quantity: 5 })];
    await catalogFor(lines);
    const created = await createOrAppendReceivable({ patientId: patient.id, dentistId: actor.id, wholeDiscountPercent: 100, lines }, actor.id);
    const item = created.bill.items[0];
    expect(item.unitPriceFen).toBe(1120);
    expect(item.amountFen).toBe(5600);
    const movement = await db.inventoryMovements.where('receivableItemId').equals(item.id!).first();
    expect(movement).toMatchObject({ quantity: -5, unitCostFen: 1120, costFen: 5600, batchNo: 'B1 / B2' });
  });

  it('keeps equal-code catalog items separate by treatment item id', async () => {
    await db.inventoryItems.put(inventory('inv-same-code', { stock: 10, purchasePriceFen: 1250 }));
    const first = consumable('inv-same-code', 1250, { treatmentItemId: 'ti-same-a', key: 'same-a', code: 'SAME-CODE', name: '同码项目甲', quantity: 1 });
    const second = consumable('inv-same-code', 1250, { treatmentItemId: 'ti-same-b', key: 'same-b', code: 'SAME-CODE', name: '同码项目乙', quantity: 1 });
    await catalogFor([first, second]);
    const created = await createOrAppendReceivable({ patientId: patient.id, dentistId: actor.id, wholeDiscountPercent: 100, lines: [first, second] }, actor.id);
    expect(created.bill.items).toHaveLength(2);
    expect(created.bill.items.map((item) => item.treatmentItemId)).toEqual(['ti-same-a', 'ti-same-b']);
    expect(new Set(created.bill.items.map((item) => item.id)).size).toBe(2);
  });

  it('preserves FEFO batch allocation for manual outbound movements', async () => {
    await db.inventoryItems.put(inventory('inv-fefo', { trackBatch: true }));
    await createInventoryMovement({ itemId: 'inv-fefo', type: 'IN', quantity: 3, reason: '近效期批次', batchNo: 'B-EARLY', expiryDate: '2099-01-01', unitCostFen: 1000 }, actor.id);
    await createInventoryMovement({ itemId: 'inv-fefo', type: 'IN', quantity: 5, reason: '较远效期批次', batchNo: 'B-LATE', expiryDate: '2099-12-31', unitCostFen: 1200 }, actor.id);
    const out = await createInventoryMovement({ itemId: 'inv-fefo', type: 'OUT', quantity: 3, reason: '手工领用' }, actor.id);
    expect(out).toMatchObject({ quantity: -3, batchNo: 'B-EARLY', unitCostFen: 1000, costFen: 3000 });
    const batches = await db.inventoryBatches.where('itemId').equals('inv-fefo').toArray();
    expect(batches.find((batch) => batch.batchNo === 'B-EARLY')).toMatchObject({ quantity: 0, status: 'EXHAUSTED' });
    expect(batches.find((batch) => batch.batchNo === 'B-LATE')).toMatchObject({ quantity: 5, status: 'ACTIVE' });
  });

  it('returns the original movement when the same receivable item is posted twice', async () => {
    await db.inventoryItems.put(inventory('inv-idempotent', { stock: 10, purchasePriceFen: 100 }));
    const input = { itemId: 'inv-idempotent', type: 'OUT' as const, quantity: 1, reason: '收费出库', receivableId: 'ar-1', receivableItemId: 'ri-1' };
    const first = await createInventoryMovement(input, actor.id);
    const second = await createInventoryMovement(input, actor.id);
    expect(second.id).toBe(first.id);
    expect(await db.inventoryMovements.where('receivableItemId').equals('ri-1').count()).toBe(1);
    expect((await db.inventoryItems.get('inv-idempotent'))?.stock).toBe(9);
  });

  it('serializes concurrent outbound transactions without negative stock', async () => {
    await db.inventoryItems.put(inventory('inv-concurrent', { stock: 10, purchasePriceFen: 100 }));
    const results = await Promise.allSettled([
      createInventoryMovement({ itemId: 'inv-concurrent', type: 'OUT', quantity: 8, reason: '并发出库 A' }, actor.id),
      createInventoryMovement({ itemId: 'inv-concurrent', type: 'OUT', quantity: 8, reason: '并发出库 B' }, actor.id),
    ]);
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    const rejected = results.find((result) => result.status === 'rejected') as PromiseRejectedResult;
    expect(rejected.reason).toMatchObject({ code: 'INSUFFICIENT_STOCK' });
    expect((await db.inventoryItems.get('inv-concurrent'))?.stock).toBe(2);
    expect(await db.inventoryMovements.where('itemId').equals('inv-concurrent').and((movement) => movement.type === 'OUT').count()).toBe(1);
  });

  it('does not deduct stock when only saving treatment, and deducts only newly appended lines', async () => {
    await db.inventoryItems.put(inventory('inv-append', { stock: 10, purchasePriceFen: 100 }));
    const first = consumable('inv-append', 100, { quantity: 1 });
    const second = consumable('inv-append', 100, { quantity: 2, key: 'second', treatmentItemId: 'ti-inv-append-2' });
    await catalogFor([first, second]);
    const encounterId = 'enc-append';
    const encounter: Encounter = {
      id: encounterId, tenantId: 't', clinicId: 'c', createdAt: '', updatedAt: '', syncVersion: 1,
      patientId: patient.id, dentistId: actor.id, scheduledAt: '2026-12-14T10:00', status: 'IN_PROGRESS', visitType: 'NEW',
    };
    await db.encounters.put(encounter);
    const created = await createOrAppendReceivable({ patientId: patient.id, encounterId, dentistId: actor.id, wholeDiscountPercent: 100, lines: [first] }, actor.id);
    expect((await db.inventoryItems.get('inv-append'))?.stock).toBe(9);
    const appended = await createOrAppendReceivable({ patientId: patient.id, encounterId, dentistId: actor.id, wholeDiscountPercent: 100, lines: [second] }, actor.id);
    expect(appended.appended).toBe(true);
    expect(appended.bill.items).toHaveLength(2);
    expect((await db.inventoryItems.get('inv-append'))?.stock).toBe(7);
    expect(await db.inventoryMovements.where('receivableId').equals(created.bill.id).count()).toBe(2);
    expect(created.bill.items[0].inventoryDeducted).toBe(true);
    expect(appended.bill.items[0].id).toBe(created.bill.items[0].id);
    expect(appended.bill.items[1].inventoryDeducted).toBe(true);
  });

  it('rejects pending, inactive, forged-option and discounted-by-tampering lines', async () => {
    const base: TreatmentItem = {
      ...treatmentFor({ key: 'root', treatmentItemId: 'ti-root', name: '根管预备费', category: '牙体', quantity: 1, unitPriceFen: 11200, discountPercent: 100 }),
      kind: 'SERVICE', reviewStatus: 'OFFICIAL', sourceRow: 150, pricingRole: 'BASE', allowItemDiscount: false,
      allowOrderDiscount: false, allowMembershipDiscount: false,
    };
    const child: TreatmentItem = {
      ...base, id: 'ti-child', name: '根管预备费-儿童（加收）', sourceRow: 151, parentSourceRow: 150,
      pricingRole: 'SURCHARGE', price: 16.8,
    };
    await db.treatmentItems.bulkPut([base, child]);
    const line: PricingLineInput = {
      key: 'root', treatmentItemId: base.id, name: base.name, category: '牙体', quantity: 1,
      unitPriceFen: 12880, discountPercent: 10, pricingOptionItemIds: [child.id],
      allowItemDiscount: true, allowOrderDiscount: true, allowMembershipDiscount: true,
    };
    const created = await createOrAppendReceivable({ patientId: patient.id, dentistId: actor.id, wholeDiscountPercent: 50, lines: [line] }, actor.id);
    expect(created.bill.totalFen).toBe(12880);
    expect(created.bill.items[0]).toMatchObject({ itemDiscountAllowed: false, orderDiscountAllowed: false, membershipDiscountAllowed: false, packageDiscountPercent: undefined });

    await db.treatmentItems.update(base.id, { reviewStatus: 'PRICE_PENDING' });
    await expect(createOrAppendReceivable({ patientId: patient.id, dentistId: actor.id, wholeDiscountPercent: 100, lines: [{ ...line, pricingOptionItemIds: [] }] }, actor.id))
      .rejects.toMatchObject({ code: 'PRICE_PENDING' });
    await db.treatmentItems.update(base.id, { reviewStatus: 'OFFICIAL', active: false });
    await expect(createOrAppendReceivable({ patientId: patient.id, dentistId: actor.id, wholeDiscountPercent: 100, lines: [line] }, actor.id))
      .rejects.toMatchObject({ code: 'TREATMENT_ITEM_INACTIVE' });
    await db.treatmentItems.update(base.id, { active: true });
    await expect(createOrAppendReceivable({ patientId: patient.id, dentistId: actor.id, wholeDiscountPercent: 100, lines: [{ ...line, pricingOptionItemIds: ['missing'] }] }, actor.id))
      .rejects.toMatchObject({ code: 'PRICING_OPTION_NOT_FOUND' });
    await expect(createOrAppendReceivable({ patientId: patient.id, dentistId: actor.id, wholeDiscountPercent: 100, lines: [{ ...line, unitPriceFen: 100 }] }, actor.id))
      .rejects.toMatchObject({ code: 'PRICE_CHANGED' });
  });

  it('rejects child pricing roles at checkout and in charge packages without posting stock', async () => {
    await db.inventoryItems.put(inventory('inv-child', { stock: 5, purchasePriceFen: 100 }));
    const child = { ...treatmentFor(consumable('inv-child', 1680)), pricingRole: 'SURCHARGE' as const, parentSourceRow: 150, sourceRow: 151 };
    await db.treatmentItems.put(child);
    await expect(createOrAppendReceivable({
      patientId: patient.id, dentistId: actor.id, wholeDiscountPercent: 100,
      lines: [consumable('inv-child', 1680)],
    }, actor.id)).rejects.toMatchObject({ code: 'CHILD_ITEM_REQUIRES_PARENT' });
    expect((await db.inventoryItems.get('inv-child'))?.stock).toBe(5);
    expect(await db.receivables.count()).toBe(0);
    await expect(saveChargePackage({ name: '非法子项组合', lines: [{ itemId: child.id, quantity: 1 }] }, actor.id))
      .rejects.toMatchObject({ code: 'CHARGE_PACKAGE_CHILD_ITEM' });
    expect(await db.chargePackages.count()).toBe(0);
  });

  it('keeps package discount separate from ordinary membership pricing in the server bill', async () => {
    const catalog = {
      ...treatmentFor({ key: 'service', treatmentItemId: 'ti-package-service', name: '套餐测试服务', category: '会员范围', quantity: 1, unitPriceFen: 10000, discountPercent: 100 }),
      kind: 'SERVICE' as const, inventoryItemId: undefined, allowItemDiscount: true,
      allowOrderDiscount: true, allowMembershipDiscount: true,
    };
    await db.chargeCategories.put({ id: 'material', tenantId: 't', clinicId: 'c', createdAt: '', updatedAt: '', syncVersion: 1, name: '会员范围', sortOrder: 1 });
    await db.treatmentItems.put(catalog);
    const serviceLine = (): PricingLineInput => ({
      key: 'service', treatmentItemId: catalog.id, name: catalog.name, category: '前端伪造分类',
      quantity: 1, unitPriceFen: 10000, discountPercent: 100,
      allowItemDiscount: true, allowOrderDiscount: true, allowMembershipDiscount: true,
    });
    const membership = { membershipLevel: 'VIP' as const, membershipDiscountPercent: 90 };
    const card: Membership = {
      id: 'm-package-test', tenantId: 't', clinicId: 'c', createdAt: '', updatedAt: '', syncVersion: 1,
      patientId: patient.id, planName: '测试套餐', level: 'VIP', startDate: '2026-01-01', endDate: '2099-12-31',
      feeFen: 0, status: 'ACTIVE', isRenewal: false, packageDiscountPercent: 90,
      packageScope: { mode: 'ALL' }, packageThresholdFen: 20000,
    };
    await db.memberships.put(card);

    const belowThreshold = await createOrAppendReceivable({
      patientId: patient.id, dentistId: actor.id, wholeDiscountPercent: 100, ...membership,
      packageDiscount: { percent: 90, scope: { mode: 'ALL' }, thresholdFen: 20000 }, lines: [serviceLine()],
    }, actor.id);
    expect(belowThreshold.bill.totalFen).toBe(10000);
    expect(belowThreshold.bill.items[0]).toMatchObject({
      amountFen: 10000, membershipLevel: 'VIP', membershipDiscountPercent: 90, packageDiscountPercent: undefined,
    });

    await db.memberships.update(card.id, { packageScope: { mode: 'ITEMS', treatmentItemIds: ['other-item'] }, packageThresholdFen: 0 });
    const outsideScope = await createOrAppendReceivable({
      patientId: patient.id, dentistId: actor.id, wholeDiscountPercent: 100, ...membership,
      packageDiscount: { percent: 90, scope: { mode: 'ITEMS', treatmentItemIds: ['other-item'] }, thresholdFen: 0 }, lines: [serviceLine()],
    }, actor.id);
    expect(outsideScope.bill.totalFen).toBe(10000);
    expect(outsideScope.bill.items[0].amountFen).toBe(10000);

    await db.memberships.update(card.id, { packageScope: { mode: 'ITEMS', treatmentItemIds: [catalog.id] }, packageThresholdFen: 5000 });
    const eligible = await createOrAppendReceivable({
      patientId: patient.id, dentistId: actor.id, wholeDiscountPercent: 100, ...membership,
      packageDiscount: { percent: 90, scope: { mode: 'ITEMS', treatmentItemIds: [catalog.id] }, thresholdFen: 5000 }, lines: [serviceLine()],
    }, actor.id);
    expect(eligible.bill.totalFen).toBe(9000);
    expect(eligible.bill.items[0]).toMatchObject({
      amountFen: 9000, category: '会员范围', categoryId: 'material', membershipLevel: 'VIP', membershipDiscountPercent: 90,
      packageDiscountPercent: 90, packageThresholdFen: 5000,
    });

    for (const categories of [['material'], ['会员范围']]) {
      await db.memberships.update(card.id, { packageScope: { mode: 'CATEGORIES', categories }, packageThresholdFen: 0 });
      const byCategory = await createOrAppendReceivable({
        patientId: patient.id, dentistId: actor.id, wholeDiscountPercent: 100, ...membership,
        packageDiscount: { percent: 90, scope: { mode: 'CATEGORIES', categories }, thresholdFen: 0 }, lines: [serviceLine()],
      }, actor.id);
      expect(byCategory.bill.totalFen).toBe(9000);
      expect(byCategory.bill.items[0].category).toBe('会员范围');
    }
  });

  it('verifies membership claims against the active card and rolls back forged discounts', async () => {
    await db.inventoryItems.put(inventory('inv-member-guard', { stock: 5, purchasePriceFen: 100 }));
    const line = consumable('inv-member-guard', 100, { quantity: 1 });
    await catalogFor([line]);
    const request = {
      patientId: patient.id, dentistId: actor.id, wholeDiscountPercent: 100,
      membershipLevel: 'VIP' as const, membershipDiscountPercent: 50, lines: [line],
    };
    await expect(createOrAppendReceivable(request, actor.id)).rejects.toMatchObject({ code: 'MEMBERSHIP_NOT_ACTIVE' });

    const card: Membership = {
      id: 'm-guard', tenantId: 't', clinicId: 'c', createdAt: '', updatedAt: '', syncVersion: 1,
      patientId: patient.id, planName: '普通VIP', level: 'VIP', startDate: '2026-01-01', endDate: '2099-12-31',
      feeFen: 0, status: 'ACTIVE', isRenewal: false,
    };
    await db.memberships.put(card);
    await db.memberSettings.put({
      ...defaultMemberSettings(),
      levels: {
        BASIC: { discountPercent: 100, pointsMultiplier: 1 },
        VIP: { discountPercent: 80, pointsMultiplier: 1 },
        FAMILY: { discountPercent: 90, pointsMultiplier: 1 },
      },
    });
    await expect(createOrAppendReceivable({ ...request, membershipLevel: 'BASIC', membershipDiscountPercent: 80 }, actor.id))
      .rejects.toMatchObject({ code: 'MEMBERSHIP_CHANGED' });
    await expect(createOrAppendReceivable(request, actor.id)).rejects.toMatchObject({ code: 'MEMBERSHIP_DISCOUNT_CHANGED' });
    expect((await db.inventoryItems.get('inv-member-guard'))?.stock).toBe(5);
    expect(await db.receivables.count()).toBe(0);

    await db.memberships.update(card.id, { packageDiscountPercent: 90, packageScope: { mode: 'ALL' }, packageThresholdFen: 0 });
    await expect(createOrAppendReceivable({ ...request, membershipDiscountPercent: 90 }, actor.id))
      .rejects.toMatchObject({ code: 'PACKAGE_DISCOUNT_CHANGED' });
    await expect(createOrAppendReceivable({
      ...request, membershipDiscountPercent: 90,
      packageDiscount: { percent: 10, scope: { mode: 'ALL' }, thresholdFen: 0 },
    }, actor.id)).rejects.toMatchObject({ code: 'PACKAGE_DISCOUNT_CHANGED' });
    await expect(createOrAppendReceivable({
      ...request, membershipDiscountPercent: 90,
      packageDiscount: { percent: 90, scope: { mode: 'ITEMS', treatmentItemIds: ['forged'] }, thresholdFen: 0 },
    }, actor.id)).rejects.toMatchObject({ code: 'PACKAGE_DISCOUNT_CHANGED' });
    expect((await db.inventoryItems.get('inv-member-guard'))?.stock).toBe(5);
    expect(await db.receivables.count()).toBe(0);

    const valid = await createOrAppendReceivable({
      ...request, membershipDiscountPercent: 90,
      packageDiscount: { percent: 90, scope: { mode: 'ALL' }, thresholdFen: 0 },
    }, actor.id);
    expect(valid.bill.totalFen).toBe(100);
    expect((await db.inventoryItems.get('inv-member-guard'))?.stock).toBe(4);

    await db.memberships.update(card.id, { packageDiscountPercent: undefined, packageScope: undefined, packageThresholdFen: undefined });
    const ordinaryService = {
      ...treatmentFor({ key: 'vip-service', treatmentItemId: 'ti-vip-service', name: 'VIP服务', category: '会员范围', quantity: 1, unitPriceFen: 1000, discountPercent: 100 }),
      kind: 'SERVICE' as const, inventoryItemId: undefined, allowMembershipDiscount: true,
    };
    await db.treatmentItems.put(ordinaryService);
    const ordinary = await createOrAppendReceivable({
      ...request, membershipDiscountPercent: 80,
      lines: [{ key: 'vip-service', treatmentItemId: ordinaryService.id, name: ordinaryService.name, category: ordinaryService.category, quantity: 1, unitPriceFen: 1000, discountPercent: 100, allowMembershipDiscount: true }],
    }, actor.id);
    expect(ordinary.bill.totalFen).toBe(800);
    expect(ordinary.bill.items[0]).toMatchObject({ membershipLevel: 'VIP', membershipDiscountPercent: 80 });

    await db.memberships.update(card.id, { packageDiscountPercent: 90, packageScope: { mode: 'ALL' }, packageThresholdFen: 0, endDate: '2026-01-02' });
    await expect(createOrAppendReceivable({
      ...request, lines: [{ ...line, key: 'second', treatmentItemId: 'ti-second' }],
      packageDiscount: { percent: 90, scope: { mode: 'ALL' }, thresholdFen: 0 },
    }, actor.id)).rejects.toMatchObject({ code: 'MEMBERSHIP_NOT_ACTIVE' });
  });

  it('applies current package pricing only to newly appended receivable lines', async () => {
    const firstCatalog = {
      ...treatmentFor({ key: 'first', treatmentItemId: 'ti-append-first', name: '首次项目', category: '会员范围', quantity: 1, unitPriceFen: 10000, discountPercent: 100 }),
      kind: 'SERVICE' as const, inventoryItemId: undefined, allowMembershipDiscount: true,
    };
    const secondCatalog = {
      ...treatmentFor({ key: 'second', treatmentItemId: 'ti-append-second', name: '追加项目', category: '会员范围', quantity: 1, unitPriceFen: 5000, discountPercent: 100 }),
      kind: 'SERVICE' as const, inventoryItemId: undefined, allowMembershipDiscount: true,
    };
    await db.treatmentItems.bulkPut([firstCatalog, secondCatalog]);
    const encounterId = 'enc-package-append';
    await db.encounters.put({
      id: encounterId, tenantId: 't', clinicId: 'c', createdAt: '', updatedAt: '', syncVersion: 1,
      patientId: patient.id, dentistId: actor.id, scheduledAt: '2026-12-14T10:00', status: 'IN_PROGRESS', visitType: 'NEW',
    });
    const firstLine: PricingLineInput = { key: 'first', treatmentItemId: firstCatalog.id, name: firstCatalog.name, category: firstCatalog.category, quantity: 1, unitPriceFen: 10000, discountPercent: 100, allowMembershipDiscount: true };
    const secondLine: PricingLineInput = { key: 'second', treatmentItemId: secondCatalog.id, name: secondCatalog.name, category: secondCatalog.category, quantity: 1, unitPriceFen: 5000, discountPercent: 100, allowMembershipDiscount: true };
    await db.memberships.put({
      id: 'm-append-package', tenantId: 't', clinicId: 'c', createdAt: '', updatedAt: '', syncVersion: 1,
      patientId: patient.id, planName: '追加测试套餐', level: 'VIP', startDate: '2026-01-01', endDate: '2099-12-31',
      feeFen: 0, status: 'ACTIVE', isRenewal: false, packageDiscountPercent: 90,
      packageScope: { mode: 'ALL' }, packageThresholdFen: 0,
    });
    const first = await createOrAppendReceivable({
      patientId: patient.id, encounterId, dentistId: actor.id, wholeDiscountPercent: 100,
      membershipLevel: 'VIP', membershipDiscountPercent: 90,
      packageDiscount: { percent: 90, scope: { mode: 'ALL' }, thresholdFen: 0 }, lines: [firstLine],
    }, actor.id);
    const appended = await createOrAppendReceivable({
      patientId: patient.id, encounterId, dentistId: actor.id, wholeDiscountPercent: 100, lines: [secondLine],
    }, actor.id);
    expect(first.bill.items[0].amountFen).toBe(9000);
    expect(appended.bill.items).toHaveLength(2);
    expect(appended.bill.items[0].amountFen).toBe(9000);
    expect(appended.bill.items[1].amountFen).toBe(5000);
    expect(appended.bill.totalFen).toBe(14000);
  });

  it('blocks unknown purchase cost and allows manual pricing only with a reason', async () => {
    await db.inventoryItems.put(inventory('inv-unknown', { stock: 5 }));
    await catalogFor([consumable('inv-unknown', 100)]);
    await expect(createOrAppendReceivable({ patientId: patient.id, dentistId: actor.id, wholeDiscountPercent: 100, lines: [consumable('inv-unknown', 100)] }, actor.id))
      .rejects.toMatchObject({ code: 'PURCHASE_COST_REQUIRED' });
    await expect(createOrAppendReceivable({
      patientId: patient.id,
      dentistId: actor.id,
      wholeDiscountPercent: 100,
      lines: [consumable('inv-unknown', 300, { consumablePricingMode: 'MANUAL' })],
    }, actor.id)).rejects.toMatchObject({ code: 'MANUAL_PRICE_REASON_REQUIRED' });
    const created = await createOrAppendReceivable({
      patientId: patient.id,
      dentistId: actor.id,
      wholeDiscountPercent: 100,
      lines: [consumable('inv-unknown', 300, { consumablePricingMode: 'MANUAL', manualPriceReason: '门诊自主定价，已核对除外耗材范围' })],
    }, actor.id);
    expect(created.bill.items[0].manualPriceReason).toContain('自主定价');
    expect((await db.inventoryItems.get('inv-unknown'))?.stock).toBe(3);
  });
});
