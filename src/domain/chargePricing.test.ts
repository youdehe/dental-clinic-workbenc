import { describe, expect, it } from 'vitest';
import { CHARGE_PRICE_BOOK } from './chargePriceBook20261214';
import { calculateDiscounts, chargeDisplayGroup, mergeLoadedPurchaseCost, resolveBillItemReceivedFen, resolvePricingOption, resolvePricingSelection, summarizeChargeDisplayGroups, summarizeChargeKinds, type PricingOption } from './chargePricing';
import { buildReceivableItems, type PricingLineInput } from '@/services/checkoutService';

function option(row: number): PricingOption {
  const entry = CHARGE_PRICE_BOOK.find((item) => item.sourceRow === row)!;
  if (!entry.level1Fen) throw new Error(`Row ${row} has no level 1 price`);
  return {
    sourceRow: entry.sourceRow, parentSourceRow: entry.parentSourceRow, role: entry.role, name: entry.name, code: entry.code,
    priceFen: entry.level1Fen, unit: entry.unit, pricingNote: entry.pricingNote, addonText: entry.addonText,
  };
}

const root = { name: '根管预备费', code: '13105010050000', price: 112, pricingRole: 'BASE' as const, sourceRow: 150, reviewStatus: 'OFFICIAL' as const };

function line(patch: Partial<PricingLineInput> = {}): PricingLineInput {
  return { key: 'a', name: '服务', category: '成人治疗', quantity: 1, unitPriceFen: 10000, discountPercent: 100, ...patch };
}

describe('charge display groups', () => {
  it('separates technical services and consumables without forcing legacy items', () => {
    expect(chargeDisplayGroup('SERVICE')).toBe('TECH');
    expect(chargeDisplayGroup('CONSUMABLE')).toBe('CONSUMABLE');
    expect(chargeDisplayGroup('PRODUCT')).toBe('OTHER');
    expect(chargeDisplayGroup('UNCONFIRMED')).toBe('UNCONFIRMED');
    expect(chargeDisplayGroup(undefined)).toBe('UNCONFIRMED');
    const rows = summarizeChargeDisplayGroups([
      { kind: 'SERVICE', originalFen: 10000, amountFen: 9000, quantity: 1 },
      { kind: 'CONSUMABLE', originalFen: 2000, amountFen: 2000, quantity: 2 },
      { kind: 'PRODUCT', originalFen: 500, amountFen: 500, quantity: 1 },
      { kind: 'UNCONFIRMED', originalFen: 800, amountFen: 700, quantity: 1 },
    ]);
    expect(rows.filter((row) => row.itemCount).map((row) => [row.group, row.originalFen, row.amountFen])).toEqual([
      ['TECH', 10000, 9000], ['CONSUMABLE', 2000, 2000], ['OTHER', 500, 500], ['UNCONFIRMED', 800, 700],
    ]);
    expect(rows.reduce((sum, row) => sum + row.amountFen, 0)).toBe(12200);
  });

  it('allocates legacy bill-level receipts once for technical and consumable summaries', () => {
    const items = [
      { name: '技术', category: '技术', quantity: 1, unitPriceFen: 10000, amountFen: 9000, kind: 'SERVICE' as const },
      { name: '耗材', category: '耗材', quantity: 1, unitPriceFen: 1000, amountFen: 1000, kind: 'CONSUMABLE' as const },
    ];
    expect(resolveBillItemReceivedFen(items, 5000, 10000)).toEqual([4500, 500]);
    expect(resolveBillItemReceivedFen([
      { ...items[0], receivedFen: 1000 }, { ...items[1], receivedFen: undefined },
    ], 5000, 10000)).toEqual([1000, 0]);
  });
});

describe('purchase cost async merge', () => {
  const current = {
    key: 'consumable-1', quantity: 2, price: 10, unitPriceFen: 1000,
    purchasePriceFen: 1000, purchasePriceLoading: true, manualReason: '保留',
  };

  it('restores the arrived cost price when manual pricing was turned off while loading', () => {
    const merged = mergeLoadedPurchaseCost(current, 2, { purchasePriceFen: 1100 }, false);
    expect(merged.unitPriceFen).toBe(1100);
    expect(merged.price).toBe(11);
    expect(merged.purchasePriceFen).toBe(1100);
    expect(merged.purchasePriceLoading).toBe(false);
  });

  it('preserves manual sale price and ignores a response for an older quantity', () => {
    const manual = mergeLoadedPurchaseCost(current, 2, { purchasePriceFen: 1100 }, true);
    expect(manual.unitPriceFen).toBe(1000);
    expect(manual.price).toBe(10);
    const stale = mergeLoadedPurchaseCost({ ...current, quantity: 3 }, 2, { purchasePriceFen: 1200 }, false);
    expect(stale).toEqual({ ...current, quantity: 3 });
  });
});

describe('official pricing variants', () => {
  it('adds child and abnormal surcharges to the parent price', () => {
    const child = resolvePricingOption(root, option(151));
    const abnormal = resolvePricingOption(root, option(157), child.unitPriceFen);
    expect(child.unitPriceFen).toBe(12880);
    expect(abnormal.unitPriceFen).toBe(18480);
    expect(abnormal.pricingOptionSourceRow).toBe(157);
    expect(abnormal.code).toBe(root.code);
  });

  it('uses the reduction row as the final variant total, not a negative amount or subtraction', () => {
    const filling = { ...root, name: '牙体缺损直接粘接修复费', sourceRow: 179, price: 128 };
    const provisional = resolvePricingOption(filling, option(182));
    expect(provisional.unitPriceFen).toBe(10240);
    expect(provisional.pricingRole).toBe('REDUCTION');
    const pulp = { ...root, name: '活髓保存治疗费', sourceRow: 175, price: 120 };
    expect(resolvePricingOption(pulp, option(176)).unitPriceFen).toBe(6000);
  });

  it('replaces the base with an extension variant rather than charging both', () => {
    const irrigation = { ...root, name: '根管冲洗费', sourceRow: 158, code: '13105010060000', price: 16.2 };
    const extended = resolvePricingOption(irrigation, option(159));
    expect(extended.unitPriceFen).toBe(1440);
    expect(extended.name).toContain('根管封药费');
    expect(extended.code).toBe('13105010060100');
    expect(extended.pricingRole).toBe('EXTENSION');
  });

  it('adds multiple surcharges once and rejects foreign, pending or conflicting options', () => {
    const selected = resolvePricingSelection(root, [option(151), option(157)]);
    expect(selected.unitPriceFen).toBe(18480);
    expect(selected.pricingOptionSourceRows).toEqual([151, 157]);
    expect(() => resolvePricingSelection(root, [option(182)])).toThrow(/不属于/);
    expect(() => resolvePricingSelection(root, [{ ...option(151), reviewStatus: 'PRICE_PENDING' }])).toThrow(/尚未定价/);
    expect(() => resolvePricingSelection(root, [{ ...option(151), active: false }])).toThrow(/停用/);
    expect(() => resolvePricingSelection(root, [option(151), option(151)])).toThrow(/重复选择/);
    expect(() => resolvePricingSelection({ ...root, pricingRole: 'SURCHARGE', sourceRow: 151 }, [])).toThrow(/不能单独收费/);
    expect(() => resolvePricingSelection({ ...root, pricingRole: 'EXTENSION', sourceRow: 160 }, [])).toThrow(/不能单独收费/);
    const irrigation = { ...root, name: '根管冲洗费', sourceRow: 158, code: '13105010060000', price: 16.2 };
    expect(() => resolvePricingSelection(irrigation, [option(151), option(159)])).toThrow(/不属于/);
    expect(() => resolvePricingSelection(irrigation, [{ ...option(159), role: 'EXTENSION' }, { ...option(159), sourceRow: 160 }])).toThrow(/互斥|不属于/);
    expect(() => resolvePricingSelection({ ...root, reviewStatus: 'PRICE_PENDING' }, [])).toThrow(/尚未定价/);
  });
});

describe('discount authorization and integer allocation', () => {
  it('locks item, whole-order and membership discounts independently', () => {
    const result = calculateDiscounts([
      { unitPriceFen: 10000, quantity: 1, discountPercent: 80, allowItemDiscount: false, allowOrderDiscount: true, allowMembershipDiscount: true },
      { unitPriceFen: 10000, quantity: 1, discountPercent: 80, allowItemDiscount: true, allowOrderDiscount: false, allowMembershipDiscount: true },
      { unitPriceFen: 10000, quantity: 1, discountPercent: 100, allowItemDiscount: true, allowOrderDiscount: true, allowMembershipDiscount: false },
    ], 90, 80);
    expect(result.itemAmountsFen).toEqual([7200, 6400, 9000]);
    expect(result.totalFen).toBe(22600);
    expect(result.orderDiscountFen).toBe(2000);
    expect(result.membershipDiscountFen).toBe(3400);
  });

  it('allocates rounding remainder only among eligible lines and preserves total', () => {
    const result = calculateDiscounts([
      { unitPriceFen: 10001, quantity: 1, allowOrderDiscount: true },
      { unitPriceFen: 10001, quantity: 1, allowOrderDiscount: true },
      { unitPriceFen: 5000, quantity: 1, allowOrderDiscount: false },
    ], 90, 100);
    expect(result.itemAmountsFen.slice(0, 2).reduce((a, b) => a + b, 0)).toBe(18002);
    expect(result.itemAmountsFen[2]).toBe(5000);
    expect(result.totalFen).toBe(23002);
    expect(result.itemAmountsFen.reduce((a, b) => a + b, 0)).toBe(result.totalFen);
  });

  it('writes fee kind, inventory and discount snapshots into receivable items', () => {
    const built = buildReceivableItems([
      line({ treatmentItemId: 'ti-material', kind: 'CONSUMABLE', inventoryItemId: 'inv-1', allowItemDiscount: false, allowOrderDiscount: false, allowMembershipDiscount: false }),
    ], 80, { level: 'VIP', discountPercent: 80 });
    expect(built.totalFen).toBe(10000);
    expect(built.items[0]).toMatchObject({
      treatmentItemId: 'ti-material', kind: 'CONSUMABLE', inventoryItemId: 'inv-1',
      itemDiscountAllowed: false, orderDiscountAllowed: false, membershipDiscountAllowed: false,
      membershipLevel: 'VIP', membershipDiscountPercent: 80, inventoryDeducted: false,
    });
  });

  it('summarizes all fee kinds, category/project drilldown and legacy received amounts', () => {
    const bills = [
      { status: 'OPEN', receivedFen: 8000, totalFen: 18000, items: [
        { name: '根管治疗', code: 'R1', category: '牙体', quantity: 1, unitPriceFen: 10000, amountFen: 9000, kind: 'SERVICE' },
        { name: '耗材', code: 'C1', category: '耗材', quantity: 2, unitPriceFen: 500, amountFen: 1000, kind: 'CONSUMABLE' },
        { name: '牙冠', code: 'P1', category: '修复', quantity: 1, unitPriceFen: 4000, amountFen: 4000, kind: 'PRODUCT', receivedFen: 4000 },
        { name: '会员费', category: '会员', quantity: 1, unitPriceFen: 3000, amountFen: 3000, kind: 'MEMBERSHIP', receivedFen: 3000 },
        { name: '其他', category: '其他', quantity: 1, unitPriceFen: 1000, amountFen: 1000, kind: 'OTHER', receivedFen: 1000 },
      ] },
      { status: 'OPEN', receivedFen: 1000, totalFen: 1000, items: [
        { name: '旧项目', category: '旧分类', quantity: 1, unitPriceFen: 1000, amountFen: 1000 },
      ] },
      { status: 'VOID', items: [
        { name: '作废服务', category: '牙体', quantity: 1, unitPriceFen: 8000, amountFen: 8000, kind: 'SERVICE' },
      ] },
      { deletedAt: '2026-12-14', items: [
        { name: '删除耗材', category: '耗材', quantity: 1, unitPriceFen: 900, amountFen: 900, kind: 'CONSUMABLE' },
      ] },
    ] as Parameters<typeof summarizeChargeKinds>[0];
    for (const bill of bills) {
      if (bill.status === 'VOID' || bill.deletedAt) continue;
      expect(bill.items.reduce((sum, item) => sum + item.amountFen, 0)).toBe(bill.totalFen);
    }
    const rows = summarizeChargeKinds(bills);
    expect(rows.map((row) => [row.kind, row.amountFen])).toEqual([
      ['SERVICE', 9000], ['PRODUCT', 4000], ['MEMBERSHIP', 3000],
      ['CONSUMABLE', 1000], ['OTHER', 1000], ['LEGACY', 1000],
    ]);
    expect(rows.reduce((sum, row) => sum + row.amountFen, 0)).toBe(19000);
    for (const row of rows) {
      expect(row.categories.reduce((sum, category) => sum + category.amountFen, 0)).toBe(row.amountFen);
      for (const category of row.categories) {
        expect(category.projects.reduce((sum, project) => sum + project.amountFen, 0)).toBe(category.amountFen);
      }
    }
    expect(rows.find((row) => row.kind === 'SERVICE')).toMatchObject({
      originalFen: 10000, amountFen: 9000, receivedFen: 0, outstandingFen: 9000,
      categories: [{ category: '牙体', amountFen: 9000, projects: [{ name: '根管治疗', code: 'R1' }] }],
    });
    const legacy = rows.find((row) => row.kind === 'LEGACY')!;
    expect(legacy.receivedFen).toBe(1000);
    expect(legacy.outstandingFen).toBe(0);
    expect(legacy.categories[0].projects[0]).toMatchObject({ name: '旧项目', amountFen: 1000 });
  });
});
