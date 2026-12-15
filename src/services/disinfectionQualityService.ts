import type { DisinfectionCycle, DisinfectionMonitoring, DisinfectionPack, DisinfectionUsage } from '@/domain/disinfection';
import { dateKeyLocal } from './id';
import { isOpenException } from './disinfectionService';

export interface DisinfectionQualitySummary {
  total: number;
  pass: number;
  fail: number;
  pending: number;
  released: number;
  pendingRelease: number;
  openExceptions: number;
  monitoringTotal: number;
  monitoringFail: number;
  monitoringPending: number;
  packCount: number;
  usageCount: number;
  patientCount: number;
  recalledPacks: number;
}

/** 仅汇总所选批次开始日期内的数据；使用记录按实际使用日期归属，避免跨期重复计入。 */
export function buildDisinfectionQualitySummary(input: {
  cycles: DisinfectionCycle[];
  monitoring: DisinfectionMonitoring[];
  packs: DisinfectionPack[];
  usages: DisinfectionUsage[];
  from: string;
  to: string;
}): DisinfectionQualitySummary {
  const cycles = input.cycles.filter((cycle) => !cycle.deletedAt && (() => {
    const day = dateKeyLocal(cycle.startedAt);
    return day >= input.from && day <= input.to;
  })());
  const cycleIds = new Set(cycles.map((cycle) => cycle.id));
  const monitoring = input.monitoring.filter((item) => !item.deletedAt && (() => {
    const day = dateKeyLocal(item.sampledAt);
    return day >= input.from && day <= input.to;
  })());
  const packs = input.packs.filter((pack) => !pack.deletedAt && cycleIds.has(pack.cycleId));
  const usages = input.usages.filter((usage) => !usage.deletedAt && usage.status === 'ACTIVE'
    && dateKeyLocal(usage.usedAt) >= input.from && dateKeyLocal(usage.usedAt) <= input.to);
  return {
    total: cycles.length,
    pass: cycles.filter((item) => item.result === 'PASS').length,
    fail: cycles.filter((item) => item.result === 'FAIL').length,
    pending: cycles.filter((item) => item.result === 'PENDING').length,
    released: cycles.filter((item) => item.releaseStatus === 'RELEASED').length,
    pendingRelease: cycles.filter((item) => item.result === 'PASS' && item.releaseStatus === 'PENDING').length,
    openExceptions: cycles.filter(isOpenException).length,
    monitoringTotal: monitoring.length,
    monitoringFail: monitoring.filter((item) => item.result === 'FAIL').length,
    monitoringPending: monitoring.filter((item) => item.result === 'PENDING').length,
    packCount: packs.length,
    usageCount: usages.length,
    patientCount: new Set(usages.map((item) => item.patientId)).size,
    recalledPacks: packs.filter((item) => item.status === 'RECALLED').length,
  };
}
