import 'fake-indexeddb/auto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { db } from '@/data/db';
import type { User } from '@/domain/types';
import type { DisinfectionCycle, DisinfectionDevice, DisinfectionReport } from '@/domain/disinfection';
import { nowIso } from './id';
import { localDateTimeInput } from '@/domain/disinfection';
import {
  buildDisinfectionSummary, canRelease, filterCyclesByPeriod, generateReport,
  handleCycleException, isOpenException, releaseCycle, saveCycle, saveDevice, saveMonitoring,
} from './disinfectionService';

const admin: User = {
  id: 'u-disinfect-admin', tenantId: 't', clinicId: 'c', createdAt: '', updatedAt: '', syncVersion: 1,
  name: '消毒管理员', role: 'ADMIN', title: '护士', active: true, initials: '消', color: '#0a8',
};
const assistant: User = { ...admin, id: 'u-disinfect-assistant', name: '消毒护士', role: 'ASSISTANT' };

beforeAll(async () => { await db.open(); });
beforeEach(async () => { await db.users.bulkPut([admin, assistant]); });
afterEach(async () => {
  await Promise.all(db.tables.map((table) => table.clear()));
});
afterAll(async () => { await db.close(); await db.delete(); });

async function device(): Promise<DisinfectionDevice> {
  return saveDevice({ name: '一号灭菌器', code: 'MJ-01', type: 'AUTOCLAVE', nextMonitoringAt: '2026-12-20' }, admin.id);
}

function cycleInput(deviceId: string, startedAt = '2026-12-15T09:00', result: 'PASS' | 'FAIL' | 'PENDING' = 'PASS') {
  return {
    deviceId, kind: 'STERILIZATION' as const, method: 'STEAM' as const, startedAt,
    completedAt: localDateTimeInput(new Date(new Date(startedAt).getTime() + 45 * 60_000)), instrumentCount: 12, physicalResult: 'PASS' as const,
    chemicalResult: 'PASS' as const, result, exceptionNote: result === 'FAIL' ? '温度曲线异常' : undefined,
  };
}

describe('disinfection device and cycle service', () => {
  it('设备编号唯一，且只有管理员可以维护设备档案', async () => {
    const saved = await device();
    expect(saved.code).toBe('MJ-01');
    await expect(saveDevice({ name: '重复编号', code: 'MJ-01', type: 'OTHER' }, admin.id)).rejects.toThrow('设备编号已存在');
    await expect(saveDevice({ name: '护士新建', code: 'MJ-02', type: 'OTHER' }, assistant.id)).rejects.toThrow('仅门诊管理员');
  });

  it('按业务日期统计并排除软删除记录，无数据时合格率由界面显示为破折号', async () => {
    const item = await device();
    const included = await saveCycle(cycleInput(item.id, '2026-12-15T23:30'), assistant.id);
    await saveCycle(cycleInput(item.id, '2026-11-30T23:30'), assistant.id);
    const deleted = await saveCycle(cycleInput(item.id, '2026-12-16T01:00'), assistant.id);
    await db.disinfectionCycles.update(deleted.id, { deletedAt: nowIso() });
    const rows = filterCyclesByPeriod(await db.disinfectionCycles.toArray(), { from: '2026-12-15', to: '2026-12-15' });
    expect(rows.map((row) => row.id)).toEqual([included.id]);
    const summary = buildDisinfectionSummary(rows, [], [item]);
    expect(summary).toMatchObject({ total: 1, pass: 1, instruments: 12, released: 0 });
    expect(buildDisinfectionSummary([], [], [item]).total).toBe(0);
  });

  it('异常批次必须填写情况，处理后仍隔离；复查填写依据后才允许放行', async () => {
    const item = await device();
    const input = cycleInput(item.id, '2026-12-15T10:00', 'FAIL');
    await expect(saveCycle({ ...input, exceptionNote: '' }, assistant.id)).rejects.toThrow('必须填写异常情况');
    const cycle = await saveCycle(input, assistant.id);
    expect(cycle.releaseStatus).toBe('QUARANTINED');
    expect(isOpenException(cycle)).toBe(true);
    await expect(releaseCycle(cycle.id, '直接放行', admin.id)).rejects.toThrow('异常或隔离事项尚未闭环');
    await expect(saveCycle({ ...input, id: cycle.id, result: 'PASS' }, admin.id)).resolves.toMatchObject({ exceptionOpen: true, releaseStatus: 'QUARANTINED' });
    await handleCycleException(cycle.id, '召回该装载批次并重新清洗灭菌，设备待检修', assistant.id);
    const handled = await db.disinfectionCycles.get(cycle.id);
    expect(handled?.releaseStatus).toBe('QUARANTINED');
    expect(handled?.handledById).toBe(assistant.id);
    expect(isOpenException(handled!)).toBe(true);
    await expect(releaseCycle(cycle.id, '尝试直接放行异常批次', admin.id)).rejects.toThrow('尚未闭环');
    await saveCycle({ ...input, id: cycle.id, result: 'PASS' }, admin.id);
    const reviewed = await db.disinfectionCycles.get(cycle.id);
    expect(reviewed?.exceptionOpen).toBeUndefined();
    expect(reviewed?.releaseStatus).toBe('PENDING');
    await releaseCycle(cycle.id, '复查重新灭菌合格，批准放行', admin.id);
    expect((await db.disinfectionCycles.get(cycle.id))?.releaseStatus).toBe('RELEASED');
  });

  it('合格批次须填写放行依据；关联异常监测会自动隔离已放行批次', async () => {
    const item = await device();
    const cycle = await saveCycle(cycleInput(item.id), assistant.id);
    expect(canRelease(cycle)).toBe(true);
    await expect(releaseCycle(cycle.id, '', admin.id)).rejects.toThrow('放行必须填写');
    await releaseCycle(cycle.id, '核对打印曲线、化学指示卡及器械包标识', admin.id);
    expect((await db.disinfectionCycles.get(cycle.id))?.releaseStatus).toBe('RELEASED');

    await saveMonitoring({
      type: 'BIOLOGICAL', deviceId: item.id, cycleId: cycle.id,
      sampledAt: '2026-12-15T10:00', result: 'FAIL', lotNo: 'BIO-001',
    }, assistant.id);
    const quarantined = await db.disinfectionCycles.get(cycle.id);
    expect(quarantined?.releaseStatus).toBe('QUARANTINED');
    expect(quarantined?.actionNote).toContain('自动隔离');
    await expect(releaseCycle(cycle.id, '忽略异常监测直接放行', admin.id)).rejects.toThrow('异常或隔离事项尚未闭环');
  });

  it('监测待结果可回填，报告保存期间汇总快照并写审计', async () => {
    const item = await device();
    const cycle = await saveCycle(cycleInput(item.id), assistant.id);
    const pending = await saveMonitoring({
      type: 'BIOLOGICAL', deviceId: item.id, cycleId: cycle.id,
      sampledAt: '2026-12-15T10:00', result: 'PENDING',
    }, assistant.id);
    const completed = await saveMonitoring({
      id: pending.id, type: 'BIOLOGICAL', deviceId: item.id, cycleId: cycle.id,
      sampledAt: pending.sampledAt, result: 'PASS', lotNo: 'BIO-002',
    }, assistant.id);
    expect(completed.result).toBe('PASS');
    expect(completed.completedAt).toBeTruthy();

    const report = await generateReport({ from: '2026-12-15', to: '2026-12-15' }, '本月抽查无其他异常', admin.id);
    expect(report.reportNo).toMatch(/^BG\d{8}-001$/);
    expect(report.summary).toMatchObject({ total: 1, pass: 1, monitoringTotal: 1, monitoringPass: 1, instruments: 12 });
    expect(report.generatedBy).toBe(admin.id);
    const audit = await db.auditEvents.where('entityType').equals('DisinfectionReport').first();
    expect(audit?.summary).toContain(report.reportNo);

    await saveCycle(cycleInput(item.id, '2026-12-15T11:00'), assistant.id);
    const snapshots: DisinfectionReport[] = await db.disinfectionReports.toArray();
    expect(snapshots[0].summary.total).toBe(1);
  });

  it('非法日期区间和非整数数量会被拒绝', async () => {
    const item = await device();
    await expect(generateReport({ from: '2026-12-16', to: '2026-12-15' }, '', admin.id)).rejects.toThrow('开始日期不能晚于结束日期');
    await expect(saveCycle({ ...cycleInput(item.id), instrumentCount: 1.5 }, assistant.id)).rejects.toThrow('器械数量需为');
  });
});
