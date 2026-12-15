import 'fake-indexeddb/auto';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { db } from './db';
import { ensureChargePriceBook20261214, markPriceBookRowDeleted } from './seed';
import { CHARGE_PRICE_BOOK, CHARGE_PRICE_BOOK_VERSION } from '@/domain/chargePriceBook20261214';
import { saveTreatmentItem, setTreatmentItemDiscount } from '@/services/treatmentItemService';
import type { InventoryItem, Patient, Receivable, TreatmentItem } from '@/domain/types';
import { createOrAppendReceivable, type PricingLineInput } from '@/services/checkoutService';

function item(id: string, patch: Partial<TreatmentItem> = {}): TreatmentItem {
  return {
    id, tenantId: 't', clinicId: 'c', createdAt: '2026-01-01', updatedAt: '2026-01-01', syncVersion: 1,
    category: 'cc-adult', code: 'LOCAL-TEST', name: '旧项目', price: 88, unit: '次', active: true,
    sortOrder: 1, allowItemDiscount: true, allowOrderDiscount: true, ...patch,
  };
}

beforeAll(async () => { await db.open(); });
afterEach(async () => { await Promise.all(db.tables.map((table) => table.clear())); });
afterAll(async () => { await db.close(); await db.delete(); });

describe('2026-12 price book migration', () => {
  it('imports all effective rows once with level 1 prices and pending states', async () => {
    const summary = await ensureChargePriceBook20261214();
    expect(summary.imported).toBe(CHARGE_PRICE_BOOK.length);
    expect(summary.pendingPrice).toBe(8);
    const items = await db.treatmentItems.toArray();
    expect(items).toHaveLength(CHARGE_PRICE_BOOK.length);
    const root = items.find((value) => value.sourceRow === 150)!;
    expect(root).toMatchObject({ price: 112, code: '13105010050000', kind: 'SERVICE', reviewStatus: 'OFFICIAL' });
    const pending = items.find((value) => value.sourceRow === 184)!;
    expect(pending).toMatchObject({ price: 0, reviewStatus: 'PRICE_PENDING' });
    const second = await ensureChargePriceBook20261214();
    expect(second.imported).toBe(CHARGE_PRICE_BOOK.length);
    expect(await db.treatmentItems.count()).toBe(CHARGE_PRICE_BOOK.length);
  });

  it('preserves clinic price, code and active state while adding only official reference data', async () => {
    const modified = item('ti-existing-root', {
      code: 'MY-ROOT', name: '根管预备费', price: 199.5, active: false,
      allowItemDiscount: false, allowOrderDiscount: false,
    });
    const unpriced = item('ti-existing-unpriced', { name: '牙齿内漂白费', category: 'cc-whitening', code: '13105010170000', price: 66 });
    const custom = item('ti-custom-material', { name: '某品牌材料', category: 'cc-consumable' });
    const bill: Receivable = {
      id: 'ar-history', tenantId: 't', clinicId: 'c', createdAt: '2026-01-01', updatedAt: '2026-01-01', syncVersion: 1,
      billNo: 'AR-HISTORY', patientId: 'p', dentistId: 'u', issuedAt: '2026-01-01', status: 'OPEN',
      items: [{ name: '历史项目', category: '成人治疗', quantity: 1, unitPriceFen: 1234, amountFen: 1234 }],
      totalFen: 1234, receivedFen: 0,
    };
    await db.treatmentItems.bulkAdd([modified, unpriced, custom]);
    await db.receivables.put(bill);
    const beforeBill = await db.receivables.get(bill.id);
    await ensureChargePriceBook20261214();
    await db.meta.delete(`treatmentCatalog.${CHARGE_PRICE_BOOK_VERSION}`);
    const rerun = await ensureChargePriceBook20261214();
    expect(rerun.imported).toBe(0);
    expect(rerun.preserved).toBe(CHARGE_PRICE_BOOK.length);
    expect(rerun.pendingPrice).toBe(8);
    const saved = await db.treatmentItems.get(modified.id);
    expect(saved).toMatchObject({
      code: 'MY-ROOT', price: 199.5, active: false, allowItemDiscount: false, allowOrderDiscount: false,
      officialCode: '13105010050000', level1PriceFen: 11200, pricingRole: 'BASE',
    });
    // 旧价66元仅作参考；未经门诊明确补价，首次导入仍待定价，重跑不能误转正。
    expect(await db.treatmentItems.get(unpriced.id)).toMatchObject({ price: 66, reviewStatus: 'PRICE_PENDING' });
    await db.users.put({ id: 'u-test', tenantId: 't', clinicId: 'c', createdAt: '', updatedAt: '', syncVersion: 1, name: '测试员', role: 'ADMIN', title: '管理员', active: true, initials: '测', color: '#000' });
    await saveTreatmentItem({ ...unpriced, price: 30 }, 'u-test');
    await db.meta.delete(`treatmentCatalog.${CHARGE_PRICE_BOOK_VERSION}`);
    await ensureChargePriceBook20261214();
    expect(await db.treatmentItems.get(unpriced.id)).toMatchObject({ price: 30, reviewStatus: 'OFFICIAL' });
    expect((await db.treatmentItems.get(custom.id))?.reviewStatus).toBe('NEEDS_REVIEW');
    expect((await db.treatmentItems.get(custom.id))?.kind).toBe('UNCONFIRMED');
    expect(await db.receivables.get(bill.id)).toEqual(beforeBill);
  });

  it('does not refresh an existing system suggestion on rerun', async () => {
    const suggested = item('ti-existing-suggestion', {
      name: '口腔检查费', code: 'CLINIC-CHECK-SUGGESTED', reviewStatus: 'NEEDS_REVIEW',
      kind: 'SERVICE', kindConfirmedBy: 'SYSTEM_RULE', kindConfirmedAt: '2026-01-01T00:00:00.000Z',
      kindRuleVersion: 'rules-old', kindRuleReason: '已有系统建议', updatedAt: '2026-01-01T00:00:00.000Z',
    });
    await db.treatmentItems.put(suggested);
    await ensureChargePriceBook20261214();
    await db.meta.delete(`treatmentCatalog.${CHARGE_PRICE_BOOK_VERSION}`);
    await ensureChargePriceBook20261214();
    expect(await db.treatmentItems.get(suggested.id)).toMatchObject({
      kind: 'SERVICE', kindConfirmedBy: 'SYSTEM_RULE', kindConfirmedAt: '2026-01-01T00:00:00.000Z',
      kindRuleVersion: 'rules-old', kindRuleReason: '已有系统建议', updatedAt: '2026-01-01T00:00:00.000Z',
    });
  });

  it('never reprocesses any already suggested, manual, or non-unconfirmed legacy state after summary reset', async () => {
    const states: TreatmentItem[] = [
      item('ti-state-system-unconfirmed', {
        name: '口腔检查费', code: 'STATE-SYSTEM-U', kind: 'UNCONFIRMED', kindConfirmedBy: 'SYSTEM_RULE', reviewStatus: 'NEEDS_REVIEW',
        kindRuleVersion: 'old', kindRuleReason: '旧建议', kindConfirmedAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
      }),
      item('ti-state-system-service', {
        name: '牙髓活力测验费', code: 'STATE-SYSTEM-S', kind: 'SERVICE', kindConfirmedBy: 'SYSTEM_RULE', reviewStatus: 'NEEDS_REVIEW',
        kindRuleVersion: 'old', kindRuleReason: '旧建议', kindConfirmedAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
      }),
      item('ti-state-manual-no-reviewed-at', {
        name: '牙龈成形费', code: 'STATE-MANUAL', kind: 'UNCONFIRMED', kindConfirmedBy: 'CLINIC_MANUAL', kindConfirmedByUserId: 'u-test',
        kindConfirmedAt: '2026-01-01T00:00:00.000Z', reviewStatus: 'CLINIC_CUSTOM', updatedAt: '2026-01-01T00:00:00.000Z',
      }),
    ];
    await db.treatmentItems.bulkPut(states);
    await ensureChargePriceBook20261214();
    await db.meta.delete(`treatmentCatalog.${CHARGE_PRICE_BOOK_VERSION}`);
    await ensureChargePriceBook20261214();
    for (const before of states) {
      const saved = await db.treatmentItems.get(before.id);
      expect(saved, before.name).toBeDefined();
      for (const field of ['kind', 'reviewStatus', 'kindConfirmedBy', 'kindRuleVersion', 'kindRuleReason', 'kindConfirmedAt', 'updatedAt'] as const) {
        expect(saved?.[field], `${before.name}:${field}`).toBe(before[field]);
      }
    }
  });

  it('upgrades the two corrected truncated child rows without duplicating or overwriting clinic price', async () => {
    const legacyChild = item('ti-legacy-child', {
      name: '阻生牙拔除费-儿童（加', code: '13306020060001', price: 27.3, category: 'cc-surgery',
      priceBookVersion: '2026-12-14-v2', sourceRow: 207, pricingRole: 'BASE',
    });
    await db.treatmentItems.put(legacyChild);
    await ensureChargePriceBook20261214();
    await db.meta.delete(`treatmentCatalog.${CHARGE_PRICE_BOOK_VERSION}`);
    await ensureChargePriceBook20261214();
    const rows = await db.treatmentItems.filter((value) => value.sourceRow === 207).toArray();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ name: '阻生牙拔除费-儿童（加收）', price: 27.3, pricingRole: 'SURCHARGE', parentSourceRow: 206 });
  });

  it('upgrades rows 237 and 260 from the erroneous v4 base role without renaming clinic edits', async () => {
    const first = item('ti-row-237', {
      name: '颌骨病变刮切费（颌面部）', code: '13306020160001', price: 42, category: 'cc-surgery',
      priceBookVersion: '2026-12-14-v4', sourceRow: 237, pricingRole: 'BASE',
    });
    const second = item('ti-row-260', {
      name: '门诊自定义脓肿项目', code: '13306020230001', price: 18.9, category: 'cc-surgery',
      priceBookVersion: '2026-12-14-v4', sourceRow: 260, pricingRole: 'BASE',
    });
    await db.treatmentItems.bulkPut([first, second]);
    await ensureChargePriceBook20261214();
    await expect(db.treatmentItems.get(first.id)).resolves.toMatchObject({
      name: '颌骨病变刮切费（颌面部）-儿童（加收）', pricingRole: 'SURCHARGE', parentSourceRow: 236, price: 42,
    });
    await expect(db.treatmentItems.get(second.id)).resolves.toMatchObject({
      name: '门诊自定义脓肿项目', pricingRole: 'SURCHARGE', parentSourceRow: 259, price: 18.9,
    });
    expect(await db.treatmentItems.filter((value) => [237, 260].includes(value.sourceRow!)).count()).toBe(2);
  });

  it('never reclassifies a manually reviewed legacy consumable on import rerun', async () => {
    const material = { id: 'cc-material', tenantId: 't', clinicId: 'c', createdAt: '', updatedAt: '', syncVersion: 1, name: '常用耗材费', key: 'material', sortOrder: 1, active: true };
    await db.chargeCategories.put(material);
    const legacy = item('ti-legacy-reviewed', { name: '门诊自制特殊耗材费', code: 'CLINIC-SPECIAL-001', category: material.id, price: 10, kind: 'UNCONFIRMED', reviewStatus: 'NEEDS_REVIEW' });
    await db.treatmentItems.put(legacy);
    await db.users.put({ id: 'u-test', tenantId: 't', clinicId: 'c', createdAt: '', updatedAt: '', syncVersion: 1, name: '测试员', role: 'ADMIN', title: '管理员', active: true, initials: '测', color: '#000' });
    await db.inventoryItems.put({ id: 'inv-special', tenantId: 't', clinicId: 'c', createdAt: '', updatedAt: '', syncVersion: 1, sku: 'SPECIAL', name: '特殊耗材', category: 'MATERIAL', unit: '件', lowStockThreshold: 1, expiryWarnDays: 30, trackBatch: false, stock: 5, active: true, purchasePriceFen: 800 } satisfies InventoryItem);
    const draft = { ...legacy, kind: 'CONSUMABLE' as const, inventoryItemId: 'inv-special', consumablePricingMode: 'MANUAL' as const, manualPriceReason: '门诊核对除外耗材后自主定价', allowItemDiscount: false, allowOrderDiscount: false, allowMembershipDiscount: false };
    await saveTreatmentItem(draft, 'u-test');
    await setTreatmentItemDiscount(legacy.id, 'allowItemDiscount', false, 'u-test');
    await db.meta.delete(`treatmentCatalog.${CHARGE_PRICE_BOOK_VERSION}`);
    await ensureChargePriceBook20261214();
    await expect(db.treatmentItems.get(legacy.id)).resolves.toMatchObject({
      kind: 'CONSUMABLE', reviewStatus: 'CLINIC_CUSTOM', inventoryItemId: 'inv-special',
      consumablePricingMode: 'MANUAL', manualPriceReason: '门诊核对除外耗材后自主定价',
      allowItemDiscount: false, allowOrderDiscount: false, allowMembershipDiscount: false, price: 10,
      catalogReviewedAt: expect.any(String),
    });
    await db.patients.put({ id: 'p-legacy', tenantId: 't', clinicId: 'c', createdAt: '', updatedAt: '', syncVersion: 1, chartNo: 'L-1', name: '旧项目患者', gender: 'FEMALE', tags: [], status: 'ACTIVE' } satisfies Patient);
    const line: PricingLineInput = { key: legacy.id, treatmentItemId: legacy.id, name: legacy.name, category: legacy.category, quantity: 1, unitPriceFen: 1000, discountPercent: 100, consumablePricingMode: 'MANUAL', allowItemDiscount: false, allowOrderDiscount: false, allowMembershipDiscount: false };
    await db.treatmentItems.update(legacy.id, { manualPriceReason: undefined });
    await expect(createOrAppendReceivable({ patientId: 'p-legacy', dentistId: 'u-test', wholeDiscountPercent: 100, lines: [{ ...line, manualPriceReason: '' }] }, 'u-test'))
      .rejects.toMatchObject({ code: 'MANUAL_PRICE_REASON_REQUIRED' });
    expect((await db.inventoryItems.get('inv-special'))?.stock).toBe(5);
    await db.treatmentItems.update(legacy.id, { manualPriceReason: draft.manualPriceReason });
    const created = await createOrAppendReceivable({ patientId: 'p-legacy', dentistId: 'u-test', wholeDiscountPercent: 100, lines: [{ ...line, manualPriceReason: legacy.manualPriceReason ?? draft.manualPriceReason }] }, 'u-test');
    expect(created.bill.items[0]).toMatchObject({ kind: 'CONSUMABLE', amountFen: 1000, inventoryDeducted: true });
    expect((await db.inventoryItems.get('inv-special'))?.stock).toBe(4);
  });

  it('validates and persists consumable default quantity without replacing it on invalid input', async () => {
    await db.users.put({ id: 'u-test', tenantId: 't', clinicId: 'c', createdAt: '', updatedAt: '', syncVersion: 1, name: '测试员', role: 'ADMIN', title: '管理员', active: true, initials: '测', color: '#000' });
    await db.chargeCategories.put({ id: 'cc-material', tenantId: 't', clinicId: 'c', createdAt: '', updatedAt: '', syncVersion: 1, name: '耗材', sortOrder: 1 });
    const draft = item('ti-default-quantity', { category: 'cc-material', kind: 'CONSUMABLE', defaultQuantity: 2 });
    const { id: _newId, ...newItem } = draft;
    const saved = await saveTreatmentItem(newItem, 'u-test');
    expect(saved.defaultQuantity).toBe(2);
    for (const defaultQuantity of [0, -1, 1.5]) {
      await expect(saveTreatmentItem({ ...saved, defaultQuantity }, 'u-test'))
        .rejects.toMatchObject({ code: 'TREATMENT_DEFAULT_QUANTITY_INVALID' });
    }
    expect((await db.treatmentItems.get(saved.id))?.defaultQuantity).toBe(2);
    const updated = await saveTreatmentItem({ ...saved, defaultQuantity: 4 }, 'u-test');
    expect(updated.defaultQuantity).toBe(4);
  });

  it('does not revive a source row deleted by the clinic even after summary reset', async () => {
    await ensureChargePriceBook20261214();
    const actual = await db.treatmentItems.filter((value) => value.sourceRow === 150).first();
    await db.treatmentItems.delete(actual!.id);
    await markPriceBookRowDeleted(150);
    await db.meta.delete(`treatmentCatalog.${CHARGE_PRICE_BOOK_VERSION}`);
    await ensureChargePriceBook20261214();
    expect(await db.treatmentItems.filter((value) => value.sourceRow === 150).count()).toBe(0);
    expect(await db.treatmentItems.count()).toBe(CHARGE_PRICE_BOOK.length - 1);
  });
});
