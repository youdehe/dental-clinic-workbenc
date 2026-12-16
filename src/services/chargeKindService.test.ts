import 'fake-indexeddb/auto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { db } from '@/data/db';
import type { InventoryItem, Patient, TreatmentItem, User } from '@/domain/types';
import { applySystemChargeKindSuggestions, saveChargeKinds, saveChargeKind } from './chargeKindService';
import { saveTreatmentItem, setTreatmentItemDiscount } from './treatmentItemService';
import { createOrAppendReceivable, type PricingLineInput } from './checkoutService';
import { createInventoryMovement } from './inventoryService';

const admin: User = { id: 'u-kind-admin', tenantId: 't', clinicId: 'c', createdAt: '', updatedAt: '', syncVersion: 1, name: '管理员', role: 'ADMIN', title: '管理员', active: true, initials: '管', color: '#000' };
const reception: User = { ...admin, id: 'u-kind-front', name: '前台', role: 'RECEPTION' };
const patient: Patient = { id: 'p-kind', tenantId: 't', clinicId: 'c', createdAt: '', updatedAt: '', syncVersion: 1, chartNo: 'KIND-1', name: '归类患者', gender: 'FEMALE', tags: [], status: 'ACTIVE' };

function item(id: string, name: string, patch: Partial<TreatmentItem> = {}): TreatmentItem {
  return {
    id, tenantId: 't', clinicId: 'c', createdAt: '2026-01-01', updatedAt: '2026-01-01', syncVersion: 1,
    category: 'cc-adult', code: id, name, price: 10, unit: '次', active: true, sortOrder: 1,
    kind: 'UNCONFIRMED', reviewStatus: 'NEEDS_REVIEW', allowItemDiscount: true,
    allowOrderDiscount: true, allowMembershipDiscount: true, ...patch,
  };
}

async function seedUsers(): Promise<void> {
  await db.users.bulkPut([admin, reception]);
  await db.patients.put(patient);
  await db.chargeCategories.put({ id: 'cc-adult', tenantId: 't', clinicId: 'c', createdAt: '', updatedAt: '', syncVersion: 1, name: '成人治疗', sortOrder: 1 });
}

beforeAll(async () => { await db.open(); });
afterEach(async () => { await Promise.all(db.tables.map((table) => table.clear())); await seedUsers(); });
beforeEach(async () => { await seedUsers(); });
afterAll(async () => { await db.close(); await db.delete(); });

describe('charge kind persistence and audit', () => {
  it('saves one manual classification with actor, time and before/after audit; repeated submit is idempotent', async () => {
    await db.treatmentItems.put(item('ti-check', '口腔检查费'));
    const first = await saveChargeKind('ti-check', 'SERVICE', admin.id, 1);
    expect(first).toEqual({ updated: 1, unchanged: 0 });
    const saved = await db.treatmentItems.get('ti-check');
    expect(saved).toMatchObject({
      kind: 'SERVICE', reviewStatus: 'CLINIC_CUSTOM', kindConfirmedBy: 'CLINIC_MANUAL',
      kindConfirmedByUserId: admin.id, kindConfirmedAt: expect.any(String),
      catalogReviewedAt: expect.any(String), kindRuleReason: expect.stringContaining('人工确认'),
    });
    const audit = await db.auditEvents.where('entityId').equals('ti-check').first();
    expect(audit).toMatchObject({ actorId: admin.id, action: 'UPDATE', entityType: 'TreatmentItem' });
    expect(audit?.before).toMatchObject({ kind: 'UNCONFIRMED' });
    expect(audit?.after).toMatchObject({ kind: 'SERVICE', kindConfirmedBy: 'CLINIC_MANUAL' });

    const repeated = await saveChargeKind('ti-check', 'SERVICE', admin.id, saved!.syncVersion);
    expect(repeated).toEqual({ updated: 0, unchanged: 1 });
    expect(await db.auditEvents.where('entityId').equals('ti-check').count()).toBe(1);
  });

  it('rejects non-admin and invalid kinds without writes through both save paths', async () => {
    await db.chargeCategories.put({ id: 'cc-adult', tenantId: 't', clinicId: 'c', createdAt: '', updatedAt: '', syncVersion: 1, name: '成人治疗', sortOrder: 1 });
    await db.treatmentItems.put(item('ti-forbidden', '口腔检查费'));
    await expect(saveChargeKind('ti-forbidden', 'SERVICE', reception.id)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    const before = await db.treatmentItems.get('ti-forbidden');
    await expect(saveTreatmentItem({ ...before!, kind: 'SERVICE' }, reception.id)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(saveChargeKinds([{ id: 'ti-forbidden', kind: 'INVALID' as never }], admin.id)).rejects.toMatchObject({ code: 'CHARGE_KIND_INVALID' });
    expect((await db.treatmentItems.get('ti-forbidden'))?.kind).toBe('UNCONFIRMED');
    expect(await db.auditEvents.count()).toBe(0);
  });

  it('requires admin for new non-service items and for changing stock or pricing config without changing kind', async () => {
    await db.chargeCategories.put({ id: 'cc-adult', tenantId: 't', clinicId: 'c', createdAt: '', updatedAt: '', syncVersion: 1, name: '成人治疗', sortOrder: 1 });
    const base = item('ti-new-forbidden', '某耗材', { kind: 'SERVICE' });
    const { id: _omit, ...newItem } = base;
    await expect(saveTreatmentItem({
      ...newItem, kind: 'CONSUMABLE', inventoryItemId: 'inv-fake', consumablePricingMode: 'MANUAL',
      manualPriceReason: '越权原因', defaultQuantity: 2,
    }, reception.id)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(await db.treatmentItems.count()).toBe(0);

    await db.treatmentItems.put(item('ti-existing-consumable', '已有耗材', {
      kind: 'CONSUMABLE', inventoryItemId: 'inv-old', consumablePricingMode: 'PURCHASE_COST', defaultQuantity: 1,
    }));
    const existing = await db.treatmentItems.get('ti-existing-consumable');
    for (const patch of [
      { inventoryItemId: 'inv-new' },
      { consumablePricingMode: 'MANUAL' as const, manualPriceReason: '越权改自主价' },
      { defaultQuantity: 4 },
    ]) {
      await expect(saveTreatmentItem({ ...existing!, ...patch }, reception.id)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    }
    expect(await db.treatmentItems.get('ti-existing-consumable')).toMatchObject({
      inventoryItemId: 'inv-old', consumablePricingMode: 'PURCHASE_COST', defaultQuantity: 1,
    });
  });

  it('allows ordinary partial price edits without interpreting omitted kind or stock fields as changes', async () => {
    await db.chargeCategories.put({ id: 'cc-adult', tenantId: 't', clinicId: 'c', createdAt: '', updatedAt: '', syncVersion: 1, name: '成人治疗', sortOrder: 1 });
    await db.treatmentItems.put(item('ti-no-kind', '旧无性质项目', { kind: undefined, price: 10 }));
    await saveTreatmentItem({ id: 'ti-no-kind', category: 'cc-adult', code: 'ti-no-kind', name: '旧无性质项目', price: 12, unit: '次', active: true }, reception.id);
    const noKindSaved = await db.treatmentItems.get('ti-no-kind');
    expect(noKindSaved?.price).toBe(12);
    expect(noKindSaved?.kind).toBeUndefined();
    expect(noKindSaved?.kindConfirmedBy).not.toBe('CLINIC_MANUAL');
    expect(noKindSaved?.catalogReviewedAt).toBeUndefined();

    await db.inventoryItems.put({
      id: 'inv-partial', tenantId: 't', clinicId: 'c', createdAt: '', updatedAt: '', syncVersion: 1,
      sku: 'PARTIAL', name: '部分更新耗材', category: 'MATERIAL', unit: '支', lowStockThreshold: 1,
      expiryWarnDays: 30, trackBatch: false, stock: 1, active: true,
    });
    await db.treatmentItems.put(item('ti-partial-consumable', '部分更新耗材', {
      kind: 'CONSUMABLE', inventoryItemId: 'inv-partial', consumablePricingMode: 'MANUAL', manualPriceReason: '保留原因',
    }));
    await saveTreatmentItem({ id: 'ti-partial-consumable', category: 'cc-adult', code: 'ti-partial-consumable', name: '部分更新耗材', price: 10, unit: '支', active: true }, reception.id);
    expect(await db.treatmentItems.get('ti-partial-consumable')).toMatchObject({
      inventoryItemId: 'inv-partial', consumablePricingMode: 'MANUAL', manualPriceReason: '保留原因',
    });
  });

  it('preserves legacy undefined discount flags during ordinary partial price edits', async () => {
    await db.chargeCategories.put({ id: 'cc-adult', tenantId: 't', clinicId: 'c', createdAt: '', updatedAt: '', syncVersion: 1, name: '成人治疗', sortOrder: 1 });
    await db.treatmentItems.put(item('ti-legacy-discounts', '历史耗材折扣兼容', {
      kind: 'CONSUMABLE', inventoryItemId: undefined, consumablePricingMode: 'PURCHASE_COST',
      allowItemDiscount: undefined, allowOrderDiscount: undefined, allowMembershipDiscount: undefined,
    }));
    await saveTreatmentItem({ id: 'ti-legacy-discounts', category: 'cc-adult', code: 'ti-legacy-discounts', name: '历史耗材折扣兼容', price: 12, unit: '支', active: true }, reception.id);
    const saved = await db.treatmentItems.get('ti-legacy-discounts');
    expect(saved?.allowItemDiscount).toBeUndefined();
    expect(saved?.allowOrderDiscount).toBeUndefined();
    expect(saved?.allowMembershipDiscount).toBeUndefined();
  });

  it('keeps ordinary service discount switch permission consistent with full save', async () => {
    await db.treatmentItems.put(item('ti-service-discount', '普通服务折扣', { kind: 'SERVICE', allowItemDiscount: true }));
    await expect(setTreatmentItemDiscount('ti-service-discount', 'allowItemDiscount', false, reception.id)).resolves.toMatchObject({ allowItemDiscount: false });
  });

  it('rejects all reception creates and all consumable discount changes through both service paths', async () => {
    await db.chargeCategories.put({ id: 'cc-adult', tenantId: 't', clinicId: 'c', createdAt: '', updatedAt: '', syncVersion: 1, name: '成人治疗', sortOrder: 1 });
    const base = item('ti-create-default', '新建默认性质');
    const { id: _omit, ...newItem } = base;
    await expect(saveTreatmentItem(newItem, reception.id)).rejects.toMatchObject({ code: 'FORBIDDEN' });

    await db.treatmentItems.put(item('ti-discount-auth', '耗材折扣', {
      kind: 'CONSUMABLE', allowItemDiscount: false, allowOrderDiscount: false, allowMembershipDiscount: false,
    }));
    const before = await db.treatmentItems.get('ti-discount-auth');
    await expect(saveTreatmentItem({ ...before!, allowItemDiscount: true }, reception.id)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(setTreatmentItemDiscount(before!.id, 'allowOrderDiscount', true, reception.id)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(await db.treatmentItems.get(before!.id)).toMatchObject({ allowItemDiscount: false, allowOrderDiscount: false });
  });

  it('validates explicitly selected inventory and does not revive hidden stock on kind conversion', async () => {
    await db.chargeCategories.put({ id: 'cc-adult', tenantId: 't', clinicId: 'c', createdAt: '', updatedAt: '', syncVersion: 1, name: '成人治疗', sortOrder: 1 });
    await db.treatmentItems.put(item('ti-hidden-stock', '服务残留库存', {
      kind: 'SERVICE', inventoryItemId: 'inv-hidden', consumablePricingMode: 'MANUAL', manualPriceReason: '旧原因', defaultQuantity: 4,
    }));
    const before = await db.treatmentItems.get('ti-hidden-stock');
    await saveTreatmentItem({
      ...before!, kind: 'CONSUMABLE', inventoryItemId: '', consumablePricingMode: 'PURCHASE_COST', manualPriceReason: '', defaultQuantity: 1,
    }, admin.id);
    expect(await db.treatmentItems.get('ti-hidden-stock')).toMatchObject({
      inventoryItemId: undefined, manualPriceReason: undefined, defaultQuantity: 1,
    });
    const converted = await db.treatmentItems.get('ti-hidden-stock');
    const auditBefore = await db.auditEvents.count();
    await expect(saveTreatmentItem({ ...converted!, inventoryItemId: 'inv-missing' }, admin.id))
      .rejects.toMatchObject({ code: 'TREATMENT_INVENTORY_INVALID' });
    expect(await db.auditEvents.count()).toBe(auditBefore);
  });

  it('requires an active admin for system suggestion scans', async () => {
    await db.treatmentItems.put(item('ti-suggest-auth', '口腔检查费'));
    await expect(applySystemChargeKindSuggestions(undefined as never)).rejects.toMatchObject({ code: 'ACTOR_INACTIVE' });
    await expect(applySystemChargeKindSuggestions(reception.id)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect((await db.treatmentItems.get('ti-suggest-auth'))?.kind).toBe('UNCONFIRMED');
    expect(await db.auditEvents.count()).toBe(0);
  });

  it('confirms a same-value system suggestion without making ordinary price edits a kind confirmation', async () => {
    await db.chargeCategories.put({ id: 'cc-adult', tenantId: 't', clinicId: 'c', createdAt: '', updatedAt: '', syncVersion: 1, name: '成人治疗', sortOrder: 1 });
    await db.treatmentItems.put(item('ti-suggested', '口腔检查费', {
      kind: 'SERVICE', kindConfirmedBy: 'SYSTEM_RULE', kindRuleVersion: 'rules-v1', kindRuleReason: '明确诊疗名称',
    }));
    const suggested = await db.treatmentItems.get('ti-suggested');
    await saveTreatmentItem({ ...suggested!, price: 12 }, admin.id);
    expect(await db.treatmentItems.get('ti-suggested')).toMatchObject({
      price: 12, kindConfirmedBy: 'SYSTEM_RULE', kindRuleReason: '明确诊疗名称',
    });
    await saveChargeKind('ti-suggested', 'SERVICE', admin.id);
    expect(await db.treatmentItems.get('ti-suggested')).toMatchObject({
      kind: 'SERVICE', kindConfirmedBy: 'CLINIC_MANUAL', kindConfirmedByUserId: admin.id,
    });
  });

  it('rolls back the whole batch when one item is missing or version conflicts', async () => {
    await db.treatmentItems.bulkPut([
      item('ti-a', '口腔检查费'), item('ti-b', '牙髓活力测验费'),
    ]);
    await expect(saveChargeKinds([
      { id: 'ti-a', kind: 'SERVICE', expectedSyncVersion: 1 },
      { id: 'ti-b', kind: 'OTHER', expectedSyncVersion: 99 },
    ], admin.id)).rejects.toMatchObject({ code: 'CHARGE_KIND_CONFLICT' });
    expect((await db.treatmentItems.get('ti-a'))?.kind).toBe('UNCONFIRMED');
    expect(await db.outbox.count()).toBe(0);
    expect(await db.auditEvents.count()).toBe(0);

    await expect(saveChargeKinds([
      { id: 'ti-a', kind: 'SERVICE' }, { id: 'missing', kind: 'OTHER' },
    ], admin.id)).rejects.toMatchObject({ code: 'CHARGE_KIND_ITEM_MISSING' });
    expect((await db.treatmentItems.get('ti-a'))?.kind).toBe('UNCONFIRMED');
  });

  it('disables discounts for newly consumable items and clears stock configuration when leaving consumable', async () => {
    await db.inventoryItems.put({
      id: 'inv-kind', tenantId: 't', clinicId: 'c', createdAt: '', updatedAt: '', syncVersion: 1,
      sku: 'KIND', name: '测试耗材', category: 'MATERIAL', unit: '支', lowStockThreshold: 1,
      expiryWarnDays: 30, trackBatch: false, stock: 5, active: true, purchasePriceFen: 100,
    });
    await db.treatmentItems.put(item('ti-material', '某特殊材料', {
      kind: 'CONSUMABLE', inventoryItemId: 'inv-kind', consumablePricingMode: 'MANUAL',
      manualPriceReason: '门诊核对后自主定价', defaultQuantity: 2,
      allowItemDiscount: false, allowOrderDiscount: false, allowMembershipDiscount: false,
    }));
    await saveChargeKind('ti-material', 'SERVICE', admin.id);
    expect(await db.treatmentItems.get('ti-material')).toMatchObject({
      kind: 'SERVICE', inventoryItemId: undefined, consumablePricingMode: undefined,
      manualPriceReason: undefined, defaultQuantity: undefined,
    });

    await saveTreatmentItem({
      ...(await db.treatmentItems.get('ti-material'))!, kind: 'CONSUMABLE',
    }, admin.id);
    const again = await db.treatmentItems.get('ti-material');
    expect(again).toMatchObject({
      kind: 'CONSUMABLE', inventoryItemId: undefined, consumablePricingMode: 'PURCHASE_COST',
      defaultQuantity: 1, allowItemDiscount: false, allowOrderDiscount: false, allowMembershipDiscount: false,
    });
  });

  it('does not inherit stale inventory when batch-converting a non-consumable to consumable', async () => {
    await db.treatmentItems.put(item('ti-stale-to-consumable', '旧服务残留关联', {
      kind: 'SERVICE', inventoryItemId: 'inv-stale', consumablePricingMode: 'MANUAL',
      manualPriceReason: '旧原因', defaultQuantity: 3,
    }));
    await saveChargeKind('ti-stale-to-consumable', 'CONSUMABLE', admin.id);
    expect(await db.treatmentItems.get('ti-stale-to-consumable')).toMatchObject({
      kind: 'CONSUMABLE', inventoryItemId: undefined, manualPriceReason: undefined,
      consumablePricingMode: 'PURCHASE_COST', defaultQuantity: 1,
    });
  });

  it('rejects cross-clinic inventory in item save, batch save and checkout without stock movement', async () => {
    const foreign: InventoryItem = {
      id: 'inv-foreign', tenantId: 'other-tenant', clinicId: 'other-clinic', createdAt: '', updatedAt: '', syncVersion: 1,
      sku: 'FOREIGN', name: '其他门诊物资', category: 'MATERIAL', unit: '支', lowStockThreshold: 1,
      expiryWarnDays: 30, trackBatch: false, stock: 5, active: true,
    };
    await db.inventoryItems.put(foreign);
    await db.treatmentItems.put(item('ti-foreign-link', '跨门诊关联', { kind: 'CONSUMABLE', inventoryItemId: undefined }));
    const before = await db.treatmentItems.get('ti-foreign-link');
    await expect(saveTreatmentItem({ ...before!, inventoryItemId: 'inv-foreign' }, admin.id))
      .rejects.toMatchObject({ code: 'TREATMENT_INVENTORY_INVALID' });

    await db.treatmentItems.update('ti-foreign-link', { inventoryItemId: 'inv-foreign', kindConfirmedBy: 'SYSTEM_RULE' });
    const linked = await db.treatmentItems.get('ti-foreign-link');
    const audits = await db.auditEvents.count();
    await expect(saveChargeKind(linked!.id, 'CONSUMABLE', admin.id, linked!.syncVersion))
      .rejects.toMatchObject({ code: 'TREATMENT_INVENTORY_INVALID' });
    expect(await db.auditEvents.count()).toBe(audits);

    const line: PricingLineInput = {
      key: 'foreign', treatmentItemId: linked!.id, name: linked!.name, category: '成人治疗',
      quantity: 1, unitPriceFen: 100, discountPercent: 100,
    };
    await expect(createOrAppendReceivable({ patientId: patient.id, dentistId: admin.id, wholeDiscountPercent: 100, lines: [line] }, admin.id))
      .rejects.toMatchObject({ code: 'TREATMENT_INVENTORY_INVALID' });
    expect((await db.inventoryItems.get('inv-foreign'))?.stock).toBe(5);
    expect(await db.receivables.count()).toBe(0);
    expect(await db.inventoryMovements.count()).toBe(0);
  });

  it('validates unchanged manually confirmed rows before committing a mixed batch', async () => {
    const foreign: InventoryItem = {
      id: 'inv-foreign-manual', tenantId: 'other', clinicId: 'other', createdAt: '', updatedAt: '', syncVersion: 1,
      sku: 'FOREIGN-M', name: '外部门诊物资', category: 'MATERIAL', unit: '支', lowStockThreshold: 1,
      expiryWarnDays: 30, trackBatch: false, stock: 5, active: true,
    };
    await db.inventoryItems.put(foreign);
    await db.treatmentItems.bulkPut([
      item('ti-mixed-a', '待转换A', { kind: 'UNCONFIRMED' }),
      item('ti-mixed-b', '已确认B', {
        kind: 'CONSUMABLE', kindConfirmedBy: 'CLINIC_MANUAL', inventoryItemId: 'inv-foreign-manual',
      }),
    ]);
    await expect(saveChargeKinds([
      { id: 'ti-mixed-a', kind: 'CONSUMABLE', expectedSyncVersion: 1 },
      { id: 'ti-mixed-b', kind: 'CONSUMABLE', expectedSyncVersion: 1 },
    ], admin.id)).rejects.toMatchObject({ code: 'TREATMENT_INVENTORY_INVALID' });
    expect((await db.treatmentItems.get('ti-mixed-a'))?.kind).toBe('UNCONFIRMED');
    expect(await db.auditEvents.count()).toBe(0);
    expect(await db.outbox.count()).toBe(0);
  });

  it('rejects missing tenant/clinic scope instead of skipping ownership comparison', async () => {
    const foreign: InventoryItem = {
      id: 'inv-missing-scope', tenantId: 'other', clinicId: 'c', createdAt: '', updatedAt: '', syncVersion: 1,
      sku: 'MISSING-SCOPE', name: '跨租户物资', category: 'MATERIAL', unit: '支', lowStockThreshold: 1,
      expiryWarnDays: 30, trackBatch: false, stock: 5, active: true,
    };
    await db.inventoryItems.put(foreign);
    await db.treatmentItems.put(item('ti-missing-scope', '缺租户归属', {
      kind: 'CONSUMABLE', tenantId: undefined, inventoryItemId: undefined,
    }));
    const before = await db.treatmentItems.get('ti-missing-scope');
    await expect(saveTreatmentItem({ ...before!, inventoryItemId: 'inv-missing-scope' }, admin.id))
      .rejects.toMatchObject({ code: 'TREATMENT_INVENTORY_INVALID' });
    expect((await db.treatmentItems.get('ti-missing-scope'))?.inventoryItemId).toBeUndefined();
  });

  it.each([
    ['array', ['SERVICE']],
    ['boxed string', new String('SERVICE')],
    ['object', { toString: () => 'SERVICE' }],
    ['null prototype object', Object.create(null)],
  ])('rejects non-string kind: %s without writes', async (_label, kind) => {
    await db.chargeCategories.put({ id: 'cc-adult', tenantId: 't', clinicId: 'c', createdAt: '', updatedAt: '', syncVersion: 1, name: '成人治疗', sortOrder: 1 });
    const base = item(`ti-kind-${_label}`, '非法性质');
    const { id: _omit, ...newItem } = base;
    await expect(saveTreatmentItem({ ...newItem, kind: kind as never }, admin.id))
      .rejects.toMatchObject({ code: 'CHARGE_KIND_INVALID' });
    expect(await db.treatmentItems.count()).toBe(0);
    expect(await db.outbox.count()).toBe(0);
    expect(await db.auditEvents.count()).toBe(0);
  });

  it.each([
    ['bigint', 1n],
    ['circular', (() => { const value: Record<string, unknown> = {}; value.self = value; return value; })()],
  ])('rejects non-serializable request reason before idempotency hash: %s', async (_label, reason) => {
    await db.treatmentItems.put(item('ti-nonserializable-reason', '异常请求原因', { kind: 'CONSUMABLE', consumablePricingMode: 'MANUAL' }));
    const line: PricingLineInput = {
      key: 'nonserializable-reason', treatmentItemId: 'ti-nonserializable-reason', name: '异常请求原因',
      category: '成人治疗', quantity: 1, unitPriceFen: 1000, discountPercent: 100,
      manualPriceReason: reason as never,
    };
    await expect(createOrAppendReceivable({
      idempotencyKey: `bad-reason-${_label}`, patientId: patient.id, dentistId: admin.id,
      wholeDiscountPercent: 100, lines: [line],
    }, admin.id)).rejects.toMatchObject({ code: 'MANUAL_PRICE_REASON_REQUIRED' });
    expect(await db.receivables.count()).toBe(0);
    expect(await db.receivableSubmissions.count()).toBe(0);
  });

  it('handles non-string catalog reason values without TypeError', async () => {
    await db.treatmentItems.put(item('ti-catalog-reason-object', '异常目录原因', {
      kind: 'CONSUMABLE', consumablePricingMode: 'MANUAL', manualPriceReason: { bad: true } as never,
    }));
    const line: PricingLineInput = {
      key: 'bad-catalog-reason', treatmentItemId: 'ti-catalog-reason-object', name: '异常目录原因',
      category: '成人治疗', quantity: 1, unitPriceFen: 1000, discountPercent: 100,
    };
    await expect(createOrAppendReceivable({ patientId: patient.id, dentistId: admin.id, wholeDiscountPercent: 100, lines: [line] }, admin.id))
      .rejects.toMatchObject({ code: 'MANUAL_PRICE_REASON_REQUIRED' });
    const before = await db.treatmentItems.get('ti-catalog-reason-object');
    await expect(saveTreatmentItem({ ...before!, manualPriceReason: 42 as never }, admin.id))
      .rejects.toMatchObject({ code: 'MANUAL_PRICE_REASON_REQUIRED' });
    expect(await db.receivables.count()).toBe(0);
  });

  it('rejects invalid kind values and null manual reason with business errors', async () => {
    await db.chargeCategories.put({ id: 'cc-adult', tenantId: 't', clinicId: 'c', createdAt: '', updatedAt: '', syncVersion: 1, name: '成人治疗', sortOrder: 1 });
    const base = item('ti-invalid-kind', '非法性质');
    const { id: _omit, ...newItem } = base;
    await expect(saveTreatmentItem({ ...newItem, kind: 'BOGUS' as never }, admin.id))
      .rejects.toMatchObject({ code: 'CHARGE_KIND_INVALID' });
    expect(await db.treatmentItems.count()).toBe(0);

    await db.treatmentItems.put(item('ti-null-reason', '空原因耗材', { kind: 'CONSUMABLE', consumablePricingMode: 'MANUAL', manualPriceReason: '旧原因' }));
    const line: PricingLineInput = {
      key: 'null-reason', treatmentItemId: 'ti-null-reason', name: '空原因耗材', category: '成人治疗',
      quantity: 1, unitPriceFen: 1000, discountPercent: 100, manualPriceReason: null as never,
    };
    await expect(createOrAppendReceivable({ patientId: patient.id, dentistId: admin.id, wholeDiscountPercent: 100, lines: [line] }, admin.id))
      .rejects.toMatchObject({ code: 'MANUAL_PRICE_REASON_REQUIRED' });
    expect(await db.receivables.count()).toBe(0);
  });

  it('applies system suggestions only to untouched unconfirmed items and preserves manual decisions', async () => {
    await db.treatmentItems.bulkPut([
      item('ti-auto', '口腔检查费'),
      item('ti-manual', '牙髓活力测验费', {
        kind: 'PRODUCT', kindConfirmedBy: 'CLINIC_MANUAL', catalogReviewedAt: '2026-01-02',
        inventoryItemId: 'keep', manualPriceReason: '保留人工配置',
      }),
      item('ti-vague', '瑞士百丹特'),
    ]);
    const result = await applySystemChargeKindSuggestions(admin.id);
    expect(result).toMatchObject({ updated: 1, remaining: 1 });
    expect(await db.treatmentItems.get('ti-auto')).toMatchObject({
      kind: 'SERVICE', kindConfirmedBy: 'SYSTEM_RULE', kindRuleVersion: expect.any(String),
    });
    expect(await db.treatmentItems.get('ti-manual')).toMatchObject({
      kind: 'PRODUCT', inventoryItemId: 'keep', manualPriceReason: '保留人工配置', kindConfirmedBy: 'CLINIC_MANUAL',
    });
    expect(await db.treatmentItems.get('ti-vague')).toMatchObject({ kind: 'UNCONFIRMED' });
  });
});

describe('non-consumable stock association cannot cause checkout outbound', () => {
  it('preserves manual price mode, reason and price for a consumable without inventory binding', async () => {
    await db.treatmentItems.put(item('ti-manual-no-stock', '未关联库存自主价耗材', {
      kind: 'CONSUMABLE', inventoryItemId: undefined, consumablePricingMode: 'MANUAL',
      manualPriceReason: '门诊核对自主定价', price: 30,
      allowItemDiscount: false, allowOrderDiscount: false, allowMembershipDiscount: false,
    }));
    const line: PricingLineInput = {
      key: 'manual-no-stock', treatmentItemId: 'ti-manual-no-stock', name: '未关联库存自主价耗材',
      category: '成人治疗', quantity: 1, unitPriceFen: 3500, discountPercent: 100,
      consumablePricingMode: 'MANUAL', manualPriceReason: '门诊核对自主定价',
      allowItemDiscount: false, allowOrderDiscount: false, allowMembershipDiscount: false,
    };
    await expect(createOrAppendReceivable({ patientId: patient.id, dentistId: admin.id, wholeDiscountPercent: 100, lines: [{ ...line, manualPriceReason: '' }] }, admin.id))
      .rejects.toMatchObject({ code: 'MANUAL_PRICE_REASON_REQUIRED' });
    expect(await db.receivables.count()).toBe(0);
    const created = await createOrAppendReceivable({ patientId: patient.id, dentistId: admin.id, wholeDiscountPercent: 100, lines: [line] }, admin.id);
    expect(created.bill.totalFen).toBe(3500);
    expect(created.bill.items[0]).toMatchObject({
      kind: 'CONSUMABLE', consumablePricingMode: 'MANUAL', manualPriceReason: '门诊核对自主定价',
      unitPriceFen: 3500, inventoryItemId: undefined,
    });
    expect(await db.inventoryMovements.where('receivableId').equals(created.bill.id).count()).toBe(0);
  });

  it('clears an explicit inventory unlink so later checkout does not deduct or retain stale manual reason', async () => {
    await db.inventoryItems.put({
      id: 'inv-unlink', tenantId: 't', clinicId: 'c', createdAt: '', updatedAt: '', syncVersion: 1,
      sku: 'UNLINK', name: '待解除耗材', category: 'MATERIAL', unit: '支', lowStockThreshold: 1,
      expiryWarnDays: 30, trackBatch: false, stock: 5, active: true, purchasePriceFen: 100,
    });
    await createInventoryMovement({ itemId: 'inv-unlink', type: 'IN', quantity: 5, reason: '期初', unitCostFen: 100 }, admin.id);
    await db.treatmentItems.put(item('ti-unlink', '待解除耗材', {
      kind: 'CONSUMABLE', inventoryItemId: 'inv-unlink', consumablePricingMode: 'MANUAL',
      manualPriceReason: '旧自主价原因', defaultQuantity: 1, price: 1,
      allowItemDiscount: false, allowOrderDiscount: false, allowMembershipDiscount: false,
    }));
    const before = await db.treatmentItems.get('ti-unlink');
    await saveTreatmentItem({
      ...before!, price: 1, inventoryItemId: '', consumablePricingMode: 'PURCHASE_COST', manualPriceReason: '',
    }, admin.id);
    expect(await db.treatmentItems.get('ti-unlink')).toMatchObject({
      inventoryItemId: undefined, manualPriceReason: undefined, consumablePricingMode: 'PURCHASE_COST',
    });
    const line: PricingLineInput = {
      key: 'unlink', treatmentItemId: 'ti-unlink', name: '待解除耗材', category: '成人治疗',
      quantity: 1, unitPriceFen: 100, discountPercent: 100,
    };
    const created = await createOrAppendReceivable({ patientId: patient.id, dentistId: admin.id, wholeDiscountPercent: 100, lines: [line] }, admin.id);
    expect(created.bill.items[0]).toMatchObject({ inventoryItemId: undefined, manualPriceReason: undefined });
    expect((await db.inventoryItems.get('inv-unlink'))?.stock).toBe(10);
    expect(await db.inventoryMovements.where('receivableId').equals(created.bill.id).count()).toBe(0);
  });

  it('ignores stale inventory fields for service and writes no movement', async () => {
    await db.inventoryItems.put({
      id: 'inv-stale', tenantId: 't', clinicId: 'c', createdAt: '', updatedAt: '', syncVersion: 1,
      sku: 'STALE', name: '残留关联物资', category: 'MATERIAL', unit: '支', lowStockThreshold: 1,
      expiryWarnDays: 30, trackBatch: false, stock: 5, active: true, purchasePriceFen: 100,
    });
    await createInventoryMovement({ itemId: 'inv-stale', type: 'IN', quantity: 5, reason: '期初', unitCostFen: 100 }, admin.id);
    await db.treatmentItems.put(item('ti-service-stale', '口腔检查费', {
      kind: 'SERVICE', inventoryItemId: 'inv-stale', consumablePricingMode: 'PURCHASE_COST',
      allowItemDiscount: true, allowOrderDiscount: true, allowMembershipDiscount: true,
    }));
    const line: PricingLineInput = {
      key: 'service', treatmentItemId: 'ti-service-stale', name: '口腔检查费', category: '成人治疗',
      quantity: 1, unitPriceFen: 1000, discountPercent: 100,
      inventoryItemId: 'inv-stale', consumablePricingMode: 'PURCHASE_COST',
    };
    const created = await createOrAppendReceivable({ patientId: patient.id, dentistId: admin.id, wholeDiscountPercent: 100, lines: [line] }, admin.id);
    expect(created.bill.items[0]).toMatchObject({ kind: 'SERVICE', inventoryItemId: undefined, consumablePricingMode: undefined });
    expect((await db.inventoryItems.get('inv-stale'))?.stock).toBe(10);
    expect(await db.inventoryMovements.where('receivableId').equals(created.bill.id).count()).toBe(0);
  });
});
