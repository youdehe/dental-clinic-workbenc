import 'fake-indexeddb/auto';
import * as XLSX from 'xlsx';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { db } from '@/data/db';
import type { TreatmentItem, User } from '@/domain/types';
import { adoptTechnicalPrices, buildPriceImportPreview, commitPriceImport, parsePriceYuan, type PriceImportPreview } from './technicalPriceService';

const actor: User = { id: 'u-price-admin', tenantId: 't', clinicId: 'c', createdAt: '', updatedAt: '', syncVersion: 1, name: '价格管理员', role: 'ADMIN', title: '管理员', active: true, initials: '价', color: '#000' };

function item(id: string, patch: Partial<TreatmentItem> = {}): TreatmentItem {
  return {
    id, tenantId: 't', clinicId: 'c', createdAt: '', updatedAt: '', syncVersion: 1,
    category: 'check', code: id, officialCode: `CODE-${id}`, name: `项目${id}`, price: 15,
    unit: '次', active: true, sortOrder: 1, kind: 'SERVICE', reviewStatus: 'OFFICIAL',
    priceBookVersion: '2026-12-14-v5', level1PriceFen: 1500, level2PriceFen: 1800, level3PriceFen: 2200,
    allowItemDiscount: true, allowOrderDiscount: true, allowMembershipDiscount: true, ...patch,
  };
}

function priceFile(rows: unknown[][]): File {
  const sheet = XLSX.utils.aoa_to_sheet([
    ['官方编码', '项目名称', '单位', '一级价格', '二级价格', '三级价格', '来源行', '分类'],
    ...rows,
  ]);
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, sheet, '技术价格');
  const data = XLSX.write(workbook, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer;
  return new File([data], '新技术价格.xlsx', { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
}

beforeAll(async () => { await db.open(); await db.users.put(actor); });
afterEach(async () => {
  await Promise.all(db.tables.map((table) => table.clear()));
  await db.users.put(actor);
});
afterAll(async () => { await db.close(); await db.delete(); });

describe('technical price maintenance', () => {
  it('parses numeric yuan safely and never turns unpriced text into zero', () => {
    expect(parsePriceYuan('12.50')).toBe(1250);
    expect(parsePriceYuan('￥1,200.00')).toBe(120000);
    expect(parsePriceYuan('20元/次')).toBe(2000);
    expect(parsePriceYuan('市场调节价')).toBeUndefined();
    expect(parsePriceYuan('')).toBeUndefined();
    expect(parsePriceYuan('abc')).toBeUndefined();
  });

  it('previews and imports references without changing current clinic price or activation', async () => {
    await db.treatmentItems.put(item('a', {
      price: 16, active: false, kind: 'SERVICE', kindConfirmedBy: 'CLINIC_MANUAL',
      kindConfirmedByUserId: actor.id, kindRuleReason: '门诊人工核对为医疗服务', catalogReviewedAt: '2026-12-15',
    }));
    await db.chargeCategories.put({ id: 'check', tenantId: 't', clinicId: 'c', createdAt: '', updatedAt: '', syncVersion: 1, name: '检查费', sortOrder: 1 });
    const preview = await buildPriceImportPreview(priceFile([
      ['CODE-a', '项目a', '次', '16.00', '19.00', '23.00', 184, '检查费'],
      ['CODE-new', '新增治疗项目', '牙', '30.00', '36.00', '42.00', 999, '检查费'],
    ]), actor.id);
    expect(preview.updateCount).toBe(1);
    expect(preview.createCount).toBe(1);
    expect(preview.errorCount).toBe(0);
    await expect(commitPriceImport(preview, actor.id)).resolves.toEqual({ updated: 1, created: 1 });
    await expect(commitPriceImport(preview, actor.id)).resolves.toEqual({ updated: 1, created: 1 });
    expect(await db.treatmentItems.count()).toBe(2);
    const existing = await db.treatmentItems.get('a');
    expect(existing).toMatchObject({
      price: 16, active: false, level1PriceFen: 1600, level2PriceFen: 1900, level3PriceFen: 2300,
      kind: 'SERVICE', kindConfirmedBy: 'CLINIC_MANUAL', kindRuleReason: '门诊人工核对为医疗服务',
    });
    expect(existing?.referencePriceVersion).toBe(preview.version);
    const created = await db.treatmentItems.where('code').equals('CODE-new').first();
    expect(created).toMatchObject({ price: 0, active: false, kind: 'SERVICE', reviewStatus: 'PRICE_PENDING', level2PriceFen: 3600 });
  });

  it('skips unpriced official rows without erasing existing references', async () => {
    await db.treatmentItems.put(item('a'));
    const preview = await buildPriceImportPreview(priceFile([
      ['CODE-a', '项目a', '次', '市场调节价', '', ''],
      ['CODE-new', '新项目', '次', '20.00', '', ''],
    ]), actor.id);
    expect(preview.rows[0].action).toBe('SKIP');
    expect(preview.rows[1].action).toBe('CREATE');
  });

  it('rejects the whole import when any row has an error', async () => {
    await db.treatmentItems.put(item('a'));
    const preview = await buildPriceImportPreview(priceFile([
      ['CODE-a', '项目a', '次', '16.00', '19.00', '23.00'],
      ['CODE-bad', '', '次', '20.00', '', ''],
    ]), actor.id);
    expect(preview.errorCount).toBe(1);
    const before = (await db.treatmentItems.get('a'))?.level2PriceFen;
    await expect(commitPriceImport(preview, actor.id)).rejects.toMatchObject({ code: 'PRICE_IMPORT_HAS_ERRORS' });
    expect((await db.treatmentItems.get('a'))?.level2PriceFen).toBe(before);
  });

  it('adopts selected level atomically and refuses stale previews or missing prices', async () => {
    await db.treatmentItems.bulkPut([
      item('a', { active: false }),
      item('b', { reviewStatus: 'PRICE_PENDING', catalogReviewedAt: 'old' }),
    ]);
    await adoptTechnicalPrices([
      { id: 'a', expectedPrice: 15, priceFen: 1800 },
      { id: 'b', expectedPrice: 15, priceFen: 2200 },
    ], 2, actor.id);
    expect(await db.treatmentItems.get('a')).toMatchObject({ price: 18, clinicPriceLevel: 2, active: false });
    expect(await db.treatmentItems.get('b')).toMatchObject({ price: 22, clinicPriceLevel: 2, reviewStatus: 'OFFICIAL' });

    await expect(adoptTechnicalPrices([{ id: 'a', expectedPrice: 15, priceFen: 2200 }], 3, actor.id))
      .rejects.toMatchObject({ code: 'PRICE_ADOPT_CONFLICT' });
    expect((await db.treatmentItems.get('a'))?.price).toBe(18);
    await expect(adoptTechnicalPrices([{ id: 'a', expectedPrice: 18, priceFen: 0 }], 1, actor.id))
      .rejects.toMatchObject({ code: 'PRICE_ADOPT_INVALID' });
    expect((await db.treatmentItems.get('a'))?.price).toBe(18);
  });
});
