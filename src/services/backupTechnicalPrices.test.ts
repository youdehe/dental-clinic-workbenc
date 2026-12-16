import 'fake-indexeddb/auto';
import { strToU8, zipSync } from 'fflate';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { db, DATA_FORMAT_VERSION } from '@/data/db';
import type { User } from '@/domain/types';
import { baseFields } from './repository';
import { sha256 } from './id';
import { createBackup, inspectBackup, restoreBackup } from './backupService';

vi.mock('./id', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./id')>();
  return { ...actual, downloadBlob: vi.fn() };
});
import { downloadBlob } from './id';

const actor: User = {
  id: 'u-backup-admin', tenantId: 't', clinicId: 'c', createdAt: '', updatedAt: '', syncVersion: 1,
  name: '备份管理员', role: 'ADMIN', title: '管理员', active: true, initials: '备', color: '#000',
};

function zipBytes(files: Record<string, Uint8Array>): Uint8Array {
  return zipSync(files, { level: 0 });
}

beforeAll(async () => { await db.open(); });
beforeEach(async () => {
  await Promise.all(db.tables.map((table) => table.clear()));
  await db.users.put(actor);
  vi.mocked(downloadBlob).mockReset();
});
afterEach(async () => { await Promise.all(db.tables.map((table) => table.clear())); });
afterAll(async () => { await db.close(); await db.delete(); });

describe('technical price backup coverage', () => {
  it('includes regional prices, batches, notices and sync state in a real backup and restores them', async () => {
    const timestamp = '2026-12-15T10:00:00.000Z';
    await db.technicalRegionalPrices.add({
      ...baseFields(), regionId: 'TIANJIN', treatmentItemId: 'item-a', level2PriceFen: 2000,
      referencePriceVersion: 'price-v1', referencePriceUpdatedAt: timestamp,
    });
    await db.technicalPriceBatches.add({
      ...baseFields(), regionId: 'TIANJIN', version: 'price-v1', fileName: '天津价目.xlsx',
      fileHash: 'HASH', actorId: actor.id, updated: 1, created: 0, skipped: 0, importedAt: timestamp,
    });
    await db.officialPriceNotices.add({
      ...baseFields(), regionId: 'TIANJIN', sourceKey: 'notice-1', title: '价格通知',
      url: 'https://ylbz.tj.gov.cn/notice/1', attachments: [], firstSeenAt: timestamp,
      lastSeenAt: timestamp, readAt: timestamp,
    });
    await db.technicalPriceSyncStates.add({
      ...baseFields(), regionId: 'TIANJIN', autoCheckEnabled: true, intervalHours: 12,
      lastSuccessAt: timestamp, lastNewCount: 1,
    });

    await createBackup(actor.id);
    expect(downloadBlob).toHaveBeenCalledTimes(1);
    const blob = vi.mocked(downloadBlob).mock.calls[0][0];
    const file = new File([blob], 'backup.clinicbak.zip', { type: 'application/zip' });
    const inspection = await inspectBackup(file);
    expect(inspection.manifest.counts).toMatchObject({
      technicalRegionalPrices: 1, technicalPriceBatches: 1,
      officialPriceNotices: 1, technicalPriceSyncStates: 1,
    });

    await Promise.all([
      db.technicalRegionalPrices.clear(), db.technicalPriceBatches.clear(),
      db.officialPriceNotices.clear(), db.technicalPriceSyncStates.clear(),
    ]);
    await restoreBackup(inspection, actor.id, 'REPLACE');

    expect(await db.technicalRegionalPrices.toArray()).toHaveLength(1);
    expect(await db.technicalRegionalPrices.where('[regionId+treatmentItemId]').equals(['TIANJIN', 'item-a']).first())
      .toMatchObject({ level2PriceFen: 2000, referencePriceVersion: 'price-v1' });
    expect(await db.technicalPriceBatches.toArray()).toHaveLength(1);
    expect(await db.officialPriceNotices.toArray()).toHaveLength(1);
    expect(await db.officialPriceNotices.get((await db.officialPriceNotices.toArray())[0].id))
      .toMatchObject({ readAt: timestamp });
    expect(await db.technicalPriceSyncStates.toArray()).toHaveLength(1);
    expect(await db.technicalPriceSyncStates.toArray().then((rows) => rows[0]))
      .toMatchObject({ autoCheckEnabled: true, intervalHours: 12, lastSuccessAt: timestamp });
    expect(Number((await db.meta.get('technicalPrice.syncEpoch.v1'))?.value)).toBeGreaterThanOrEqual(1);

    // 再次 REPLACE 同一备份：纪元 meta 不得与刚递增的记录发生主键冲突。
    await expect(restoreBackup(inspection, actor.id, 'REPLACE')).resolves.toBeUndefined();
    expect(await db.officialPriceNotices.count()).toBe(1);
    expect(Number((await db.meta.get('technicalPrice.syncEpoch.v1'))?.value)).toBeGreaterThanOrEqual(2);
  });

  it('merges a backup with different primary keys but the same natural keys without constraint failure', async () => {
    const timestamp = '2026-12-15T10:00:00.000Z';
    await db.technicalRegionalPrices.add({ ...baseFields(), id: 'local-price', regionId: 'TIANJIN', treatmentItemId: 'same-item', level2PriceFen: 2000 });
    await db.technicalPriceBatches.add({ ...baseFields(), id: 'local-batch', regionId: 'TIANJIN', version: 'same-version', fileName: 'local.xlsx', fileHash: '', updated: 1, created: 0, skipped: 0, importedAt: timestamp });
    await db.officialPriceNotices.add({ ...baseFields(), id: 'local-notice', regionId: 'TIANJIN', sourceKey: 'same-source', title: '本机通知', url: 'https://ylbz.tj.gov.cn/n1', attachments: [], firstSeenAt: timestamp, lastSeenAt: timestamp });
    await db.technicalPriceSyncStates.add({ ...baseFields(), id: 'local-sync', regionId: 'TIANJIN', autoCheckEnabled: false, intervalHours: 12 });
    await db.officialPriceNotices.add({ ...baseFields(), id: 'notice-new', regionId: 'TIANJIN', sourceKey: 'new-source', title: '备份新增通知', url: 'https://ylbz.tj.gov.cn/n2', attachments: [], firstSeenAt: timestamp, lastSeenAt: timestamp, importedBatchId: 'local-batch' });
    await db.technicalRegionalPrices.add({ ...baseFields(), id: 'local-price-new', regionId: 'TIANJIN', treatmentItemId: 'new-item', level2PriceFen: 3000, noticeId: 'notice-new' });

    await createBackup(actor.id);
    const blob = vi.mocked(downloadBlob).mock.calls[0][0];
    const inspection = await inspectBackup(new File([blob], 'backup.clinicbak.zip'));
    // 构造“备份与本机来源键相同、主键不同”的旧备份。
    for (const table of ['technicalRegionalPrices', 'technicalPriceBatches', 'officialPriceNotices', 'technicalPriceSyncStates'] as const) {
      inspection.data.tables[table] = inspection.data.tables[table].map((row) => {
        const record = row as Record<string, unknown>;
        const prefixRef = (value: unknown) => typeof value === 'string' ? `backup-${value}` : value;
        return {
          ...record,
          id: `backup-${String(record.id)}`,
          importedBatchId: prefixRef(record.importedBatchId),
          noticeId: prefixRef(record.noticeId),
        };
      });
    }
    await db.technicalRegionalPrices.clear();
    await db.technicalPriceBatches.clear();
    await db.officialPriceNotices.clear();
    await db.technicalPriceSyncStates.clear();
    await db.technicalRegionalPrices.add({ ...baseFields(), id: 'local-price-2', regionId: 'TIANJIN', treatmentItemId: 'same-item', level2PriceFen: 2100 });
    await db.technicalPriceBatches.add({ ...baseFields(), id: 'local-batch-2', regionId: 'TIANJIN', version: 'same-version', fileName: 'local2.xlsx', fileHash: '', updated: 1, created: 0, skipped: 0, importedAt: timestamp });
    await db.officialPriceNotices.add({ ...baseFields(), id: 'local-notice-2', regionId: 'TIANJIN', sourceKey: 'same-source', title: '本机通知2', url: 'https://ylbz.tj.gov.cn/n1', attachments: [], firstSeenAt: timestamp, lastSeenAt: timestamp });
    await db.technicalPriceSyncStates.add({ ...baseFields(), id: 'local-sync-2', regionId: 'TIANJIN', autoCheckEnabled: true, intervalHours: 12 });

    await expect(restoreBackup(inspection, actor.id, 'MERGE')).resolves.toBeUndefined();
    expect(await db.technicalRegionalPrices.count()).toBe(2);
    expect((await db.technicalRegionalPrices.where('[regionId+treatmentItemId]').equals(['TIANJIN', 'same-item']).first())?.level2PriceFen).toBe(2100);
    expect(await db.technicalPriceBatches.count()).toBe(1);
    expect(await db.officialPriceNotices.count()).toBe(2);
    expect((await db.officialPriceNotices.where('sourceKey').equals('same-source').first())?.title).toBe('本机通知2');
    const addedNotice = await db.officialPriceNotices.where('sourceKey').equals('new-source').first();
    expect(addedNotice?.importedBatchId).toBe('local-batch-2');
    expect((await db.technicalRegionalPrices.where('[regionId+treatmentItemId]').equals(['TIANJIN', 'new-item']).first())?.noticeId).toBe(addedNotice?.id);
    expect(await db.technicalPriceSyncStates.count()).toBe(1);
    expect((await db.technicalPriceSyncStates.toArray())[0].autoCheckEnabled).toBe(true);
  });

  it('does not mutate inspected backup rows during MERGE, so a failed attempt can be retried as REPLACE', async () => {
    const timestamp = '2026-12-15T10:00:00.000Z';
    await db.technicalPriceBatches.add({ ...baseFields(), id: 'batch-original', regionId: 'TIANJIN', version: 'v1', fileName: 'a.xlsx', fileHash: '', updated: 1, created: 0, skipped: 0, importedAt: timestamp });
    await db.officialPriceNotices.add({ ...baseFields(), id: 'notice-original', regionId: 'TIANJIN', sourceKey: 'n1', title: '通知', url: 'https://ylbz.tj.gov.cn/n1', attachments: [], firstSeenAt: timestamp, lastSeenAt: timestamp, importedBatchId: 'batch-original' });
    await db.technicalRegionalPrices.add({ ...baseFields(), id: 'price-original', regionId: 'TIANJIN', treatmentItemId: 'item-a', level2PriceFen: 2000, noticeId: 'notice-original' });
    await createBackup(actor.id);
    const blob = vi.mocked(downloadBlob).mock.calls[0][0];
    const inspection = await inspectBackup(new File([blob], 'backup.clinicbak.zip'));

    // 制造后续表两条同主键新记录，让 MERGE 在引用改写后、事务提交前失败。
    const categoryTemplate = inspection.data.tables.chargeCategories[0] as Record<string, unknown>;
    inspection.data.tables.chargeCategories.push(
      { ...categoryTemplate, id: 'duplicate-category' },
      { ...categoryTemplate, id: 'duplicate-category' },
    );
    const originalNotice = JSON.stringify(inspection.data.tables.officialPriceNotices[0]);
    const originalPrice = JSON.stringify(inspection.data.tables.technicalRegionalPrices[0]);
    await expect(restoreBackup(inspection, actor.id, 'MERGE')).rejects.toBeTruthy();
    expect(JSON.stringify(inspection.data.tables.officialPriceNotices[0])).toBe(originalNotice);
    expect(JSON.stringify(inspection.data.tables.technicalRegionalPrices[0])).toBe(originalPrice);

    inspection.data.tables.chargeCategories = inspection.data.tables.chargeCategories.filter((row) => (row as { id: string }).id !== 'duplicate-category');
    await expect(restoreBackup(inspection, actor.id, 'REPLACE')).resolves.toBeUndefined();
    const restoredNotice = await db.officialPriceNotices.get('notice-original');
    const restoredPrice = await db.technicalRegionalPrices.get('price-original');
    expect(restoredNotice?.importedBatchId).toBe('batch-original');
    expect(restoredPrice?.noticeId).toBe('notice-original');
  });

  it('accepts older backups that predate the four technical-price tables', async () => {
    const tables = Object.fromEntries(db.tables.map((table) => [table.name, []])) as Record<string, unknown[]>;
    delete tables.technicalRegionalPrices;
    delete tables.technicalPriceBatches;
    delete tables.officialPriceNotices;
    delete tables.technicalPriceSyncStates;
    const data = { tables };
    const databaseBytes = strToU8(JSON.stringify(data));
    const manifest = {
      kind: 'clinic-workstation-local-backup', formatVersion: DATA_FORMAT_VERSION,
      appVersion: 'old', exportedAt: '2026-01-01T00:00:00.000Z', clinicName: '旧门诊',
      counts: {}, files: [], dataSha256: await sha256(new Blob([databaseBytes])),
    };
    const bytes = zipBytes({
      'manifest.json': strToU8(JSON.stringify(manifest)),
      'database.json': databaseBytes,
    });
    // inspectBackup 会为旧备份补齐新表；其他核心表也按既有兼容规则补空。
    const file = new File([bytes.slice().buffer], 'old.clinicbak.zip', { type: 'application/zip' });
    const inspection = await inspectBackup(file);
    expect(inspection.data.tables.technicalRegionalPrices).toEqual([]);
    expect(inspection.data.tables.technicalPriceBatches).toEqual([]);
    expect(inspection.data.tables.officialPriceNotices).toEqual([]);
    expect(inspection.data.tables.technicalPriceSyncStates).toEqual([]);
  });
});
