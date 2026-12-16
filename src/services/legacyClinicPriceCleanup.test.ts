import 'fake-indexeddb/auto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { db } from '@/data/db';
import type { User } from '@/domain/types';
import { baseFields } from './repository';
import { clearBusinessDataForLegacyImport } from './legacyClinicImportService';
import { ensureLegacyRegionalPrices, LEGACY_PRICE_SUPPRESSED_META_KEY } from './technicalPriceRegionService';

const admin: User = {
  id: 'u-cleanup-admin', tenantId: 't', clinicId: 'c', createdAt: '', updatedAt: '', syncVersion: 1,
  name: '数据管理员', role: 'ADMIN', title: '管理员', active: true, initials: '数', color: '#000',
};

beforeAll(async () => { await db.open(); });
beforeEach(async () => { await db.users.put(admin); });
afterEach(async () => {
  await Promise.all(db.tables.map((table) => table.clear()));
  await db.users.put(admin);
});
afterAll(async () => { await db.close(); await db.delete(); });

describe('legacy replacement cleanup', () => {
  it('clears price archives and sync state but preserves treatment item master data', async () => {
    const item = {
      ...baseFields(), category: 'check', code: 'a', name: '保留项目', price: 18,
      unit: '次', active: true, sortOrder: 1, kind: 'SERVICE' as const, reviewStatus: 'OFFICIAL' as const,
      level1PriceFen: 1500, level2PriceFen: 1800, level3PriceFen: 2200,
    };
    await db.treatmentItems.put(item);
    await db.technicalRegionalPrices.add({ ...baseFields(), regionId: 'TIANJIN', treatmentItemId: item.id, level2PriceFen: 2000 });
    await db.technicalPriceBatches.add({ ...baseFields(), regionId: 'TIANJIN', version: 'v1', fileName: 'a.xlsx', fileHash: '', updated: 1, created: 0, skipped: 0, importedAt: '2026-12-15' });
    await db.officialPriceNotices.add({ ...baseFields(), regionId: 'TIANJIN', sourceKey: 'n1', title: '通知', url: 'https://ylbz.tj.gov.cn/n1', attachments: [], firstSeenAt: '2026-12-15', lastSeenAt: '2026-12-15' });
    await db.technicalPriceSyncStates.add({ ...baseFields(), regionId: 'TIANJIN', autoCheckEnabled: true, intervalHours: 12 });

    await clearBusinessDataForLegacyImport(admin.id);

    expect(await db.treatmentItems.get(item.id)).toMatchObject({ name: '保留项目', price: 18 });
    expect(await db.technicalRegionalPrices.count()).toBe(0);
    expect(await db.technicalPriceBatches.count()).toBe(0);
    expect(await db.officialPriceNotices.count()).toBe(0);
    expect(await db.technicalPriceSyncStates.count()).toBe(0);
    expect(await db.meta.get(LEGACY_PRICE_SUPPRESSED_META_KEY)).toBeTruthy();
    const rerunSeed = await ensureLegacyRegionalPrices();
    expect(rerunSeed.created).toBe(0);
    expect(await db.technicalRegionalPrices.count()).toBe(0);
  });
});
