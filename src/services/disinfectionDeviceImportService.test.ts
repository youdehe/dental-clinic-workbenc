import 'fake-indexeddb/auto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { db } from '@/data/db';
import type { User } from '@/domain/types';
import { saveDevice } from './disinfectionService';
import { commitDeviceImport, disinfectionCsvTemplate, previewDeviceImport } from './disinfectionDeviceImportService';

const admin: User = {
  id: 'u-import-admin', tenantId: 't', clinicId: 'c', createdAt: '', updatedAt: '', syncVersion: 1,
  name: '导入管理员', role: 'ADMIN', title: '护士', active: true, initials: '导', color: '#0a8',
};

beforeAll(async () => { await db.open(); });
beforeEach(async () => { await db.users.put(admin); });
afterEach(async () => { await Promise.all(db.tables.map((table) => table.clear())); });
afterAll(async () => { await db.close(); await db.delete(); });

function csvFile(content: string, name = 'device.csv') {
  return new File([content], name, { type: 'text/csv' });
}

describe('disinfection device import', () => {
  it('标准模板可预览并幂等写入，重复文件不新增', async () => {
    await saveDevice({ name: '灭菌器', code: 'MJ-01', type: 'AUTOCLAVE', externalDeviceId: 'SN-001' }, admin.id);
    const file = csvFile(disinfectionCsvTemplate());
    const preview = await previewDeviceImport(file, admin.id);
    expect(preview.errors).toHaveLength(0);
    expect(preview.createdCount).toBe(2);
    const committed = await commitDeviceImport(preview, admin.id);
    expect(committed.createdCount).toBe(2);
    expect(await db.disinfectionCycles.count()).toBe(1);
    expect(await db.disinfectionMonitoring.count()).toBe(1);
    const cycle = (await db.disinfectionCycles.toArray())[0];
    expect(cycle).toMatchObject({ releaseStatus: 'PENDING', importedNeedsReview: true, external: { recordId: 'RUN-DEMO-001' } });
    const second = await previewDeviceImport(file, admin.id);
    expect(second.createdCount).toBe(0);
    expect(second.skippedCount).toBe(2);
    await commitDeviceImport(second, admin.id);
    expect(await db.disinfectionCycles.count()).toBe(1);
  });

  it('错误行阻止整批写入，外部内容变化标记冲突且不覆盖', async () => {
    await saveDevice({ name: '灭菌器', code: 'MJ-01', type: 'AUTOCLAVE' }, admin.id);
    const invalid = disinfectionCsvTemplate().replace('RUN-DEMO-001', 'RUN-BAD').replace('PENDING,PASS,PASS', 'PASS,FAIL,PASS');
    const preview = await previewDeviceImport(csvFile(invalid), admin.id);
    expect(preview.errors.some((item) => item.message.includes('result 必须为 FAIL'))).toBe(true);
    await expect(commitDeviceImport(preview, admin.id)).rejects.toThrow('整批未写入');
    expect(await db.disinfectionCycles.count()).toBe(0);

    const valid = await previewDeviceImport(csvFile(disinfectionCsvTemplate()), admin.id);
    await commitDeviceImport(valid, admin.id);
    const changed = disinfectionCsvTemplate().replace('134,45,12', '135,45,12');
    const conflict = await previewDeviceImport(csvFile(changed), admin.id);
    expect(conflict.conflictCount).toBe(1);
    await commitDeviceImport(conflict, admin.id);
    expect((await db.disinfectionCycles.toArray())[0]?.temperatureC).toBe(134);
  });

  it('异常监测按外部批次号关联并隔离已导入批次', async () => {
    await saveDevice({ name: '灭菌器', code: 'MJ-01', type: 'AUTOCLAVE' }, admin.id);
    const cyclePreview = await previewDeviceImport(csvFile(disinfectionCsvTemplate()), admin.id);
    await commitDeviceImport(cyclePreview, admin.id);
    const monitoringCsv = 'external_record_id,entity,device_code,sampled_at,monitoring_type,result,cycle_external_record_id,exception_note\nBIO-FAIL-1,MONITORING,MJ-01,2026-12-15 10:00,BIOLOGICAL,FAIL,RUN-DEMO-001,阳性对照待复查\n';
    const preview = await previewDeviceImport(csvFile(monitoringCsv, 'bio.csv'), admin.id);
    expect(preview.errors).toHaveLength(0);
    expect(preview.rows[0].cycleId).toBeTruthy();
    await commitDeviceImport(preview, admin.id);
    const cycles = await db.disinfectionCycles.toArray();
    expect(cycles[0].releaseStatus).toBe('QUARANTINED');
    expect(cycles[0].quarantineReason).toContain('BIO');
  });

  it('批次与监测使用相同外部记录号时不会互相判重', async () => {
    await saveDevice({ name: '灭菌器', code: 'MJ-01', type: 'AUTOCLAVE' }, admin.id);
    const csv = [
      'external_record_id,entity,device_code,started_at,sampled_at,result,kind,method,monitoring_type',
      'SAME-1,CYCLE,MJ-01,2026-12-15T08:00,,PENDING,STERILIZATION,STEAM,',
      'SAME-1,MONITORING,MJ-01,,2026-12-15T09:00,PENDING,,,BIOLOGICAL',
    ].join('\n');
    const preview = await previewDeviceImport(csvFile(csv, 'same.csv'), admin.id);
    expect(preview.errors).toHaveLength(0);
    expect(preview.createdCount).toBe(2);
    await commitDeviceImport(preview, admin.id);
    expect(await db.disinfectionCycles.count()).toBe(1);
    expect(await db.disinfectionMonitoring.count()).toBe(1);
  });

  it('未匹配设备明确报错，不使用假设备兜底', async () => {
    const preview = await previewDeviceImport(csvFile(disinfectionCsvTemplate()), admin.id);
    expect(preview.errors.length).toBeGreaterThan(0);
    expect(preview.errors[0].message).toContain('未匹配到设备');
    expect(await db.disinfectionCycles.count()).toBe(0);
  });
});
