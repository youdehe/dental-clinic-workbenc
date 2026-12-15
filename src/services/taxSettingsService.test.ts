import 'fake-indexeddb/auto';
import { beforeEach, afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '@/data/db';
import type { User } from '@/domain/types';
import { getTaxPeriodInput, saveTaxPeriodInput, saveTaxProfile } from './taxSettingsService';

const admin: User = {
  id: 'u-tax-admin', tenantId: 't', clinicId: 'c', createdAt: '', updatedAt: '', syncVersion: 1,
  name: '税务管理员', role: 'ADMIN', title: '管理员', active: true, initials: '税', color: '#000',
};
const dentist: User = { ...admin, id: 'u-tax-dentist', name: '医生', role: 'DENTIST' };

beforeAll(async () => { await db.open(); });
beforeEach(async () => {
  await Promise.all(db.tables.map((table) => table.clear()));
  await db.users.bulkPut([admin, dentist]);
});
afterAll(async () => { await db.close(); await db.delete(); });

describe('财税档案保存与权限', () => {
  it('管理员保存档案，非管理员被服务层拒绝', async () => {
    const input = {
      entityType: 'COMPANY' as const, taxpayerType: 'SMALL_SCALE' as const,
      filingPeriod: 'QUARTER' as const, medicalVatExemption: 'PARTIAL' as const,
      collectionMethod: 'AUDIT' as const, smallLowProfitConfirmed: false, sixTaxRelief: 'UNKNOWN' as const,
    };
    await saveTaxProfile(input, admin.id);
    await expect(saveTaxProfile(input, dentist.id)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    const saved = await db.taxProfiles.get('current');
    expect(saved?.entityType).toBe('COMPANY');
    expect(saved?.medicalVatExemption).toBe('PARTIAL');
    expect(await db.auditEvents.where('entityType').equals('TaxProfile').count()).toBe(1);
  });

  it('同一年度同一所属期重复保存为同一主键，不产生重复记录', async () => {
    const draft = {
      vatTotalSalesFen: 30_000_000, vatTaxableSalesFen: 30_000_000,
      vatExemptSalesFen: 0, specialInvoiceSalesFen: 0, vatDataConfirmed: true,
    };
    await saveTaxPeriodInput(2026, 'VAT', '2026-Q4', draft, admin.id);
    await saveTaxPeriodInput(2026, 'VAT', '2026-Q4', { ...draft, vatTotalSalesFen: 29_000_000 }, admin.id);
    const rows = await db.taxPeriodInputs.where('periodKey').equals('2026-Q4').toArray();
    expect(rows).toHaveLength(1);
    expect(rows[0].vatTotalSalesFen).toBe(29_000_000);
    expect((await getTaxPeriodInput(2026, 'VAT', '2026-Q4'))?.id).toBe('vat-2026-2026-Q4');
  });

  it('非法负数金额与非管理员年度录入被拦截', async () => {
    await expect(saveTaxPeriodInput(2026, 'ANNUAL', '2026', { accountingRevenueFen: -1 }, admin.id)).rejects.toMatchObject({ code: 'TAX_AMOUNT_INVALID' });
    await expect(saveTaxPeriodInput(2026, 'ANNUAL', '2026', { accountingRevenueFen: 1 }, dentist.id)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(await db.taxPeriodInputs.count()).toBe(0);
  });

  it('年度利润允许保存负数', async () => {
    await saveTaxPeriodInput(2026, 'ANNUAL', '2026', { accountingProfitFen: -12_345 }, admin.id);
    expect((await getTaxPeriodInput(2026, 'ANNUAL', '2026'))?.accountingProfitFen).toBe(-12_345);
  });
});
