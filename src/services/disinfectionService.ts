import { db } from '@/data/db';
import {
  MONITORING_TYPE_LABELS,
  type CycleResult,
  type DisinfectionCycle,
  type DisinfectionDevice,
  type DisinfectionDeviceType,
  type DisinfectionKind,
  type DisinfectionMethod,
  type DisinfectionMonitoring,
  type DisinfectionReport,
  type DisinfectionReportSummary,
  type IndicatorResult,
  type MonitoringResult,
  type MonitoringType,
  type ReleaseStatus,
  type DisinfectionConnectionMode,
} from '@/domain/disinfection';
import { storeDisinfectionAttachments, type PendingDisinfectionAttachment } from './disinfectionAttachmentService';
import { createId, dateKeyLocal, nowIso, todayLocal } from './id';
import { baseFields, BusinessError, queueUpsert, requireActor } from './repository';
import { recordAudit } from './audit';
import { recallAvailablePacksForCycle, syncPacksAfterRelease } from './disinfectionPackService';

export interface DeviceInput {
  id?: string;
  name: string;
  code: string;
  type: DisinfectionDeviceType;
  model?: string;
  location?: string;
  manufacturer?: string;
  commissionDate?: string;
  nextMonitoringAt?: string;
  note?: string;
  active?: boolean;
  connectionMode?: DisinfectionConnectionMode;
  externalDeviceId?: string;
  adapterId?: string;
}

export interface CycleInput {
  id?: string;
  deviceId: string;
  kind: DisinfectionKind;
  method: DisinfectionMethod;
  startedAt: string;
  completedAt?: string;
  loadDescription?: string;
  instrumentCount?: number;
  temperatureC?: number;
  durationMinutes?: number;
  physicalResult?: IndicatorResult;
  chemicalResult?: IndicatorResult;
  result: CycleResult;
  exceptionNote?: string;
  note?: string;
  attachments?: PendingDisinfectionAttachment[];
}

export interface MonitoringInput {
  id?: string;
  type: MonitoringType;
  deviceId: string;
  cycleId?: string;
  sampledAt: string;
  result: MonitoringResult;
  completedAt?: string;
  lotNo?: string;
  note?: string;
  nextMonitoringAt?: string;
  attachments?: PendingDisinfectionAttachment[];
}

export interface ReportPeriod {
  from: string;
  to: string;
}

function text(value?: string): string | undefined {
  const trimmed = value?.trim();
  return trimmed || undefined;
}

function integer(value: number | undefined, label: string, min: number, max: number): number | undefined {
  if (value === undefined || Number.isNaN(value)) return undefined;
  if (!Number.isInteger(value) || value < min || value > max) throw new BusinessError('VALIDATION', `${label}需为 ${min}–${max} 之间的整数。`);
  return value;
}

function optionalDate(value?: string): string | undefined {
  if (!value) return undefined;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isNaN(new Date(value).getTime())) {
    throw new BusinessError('VALIDATION', '请填写有效的日期或日期时间。');
  }
  return value;
}

export function cycleBusinessDate(cycle: DisinfectionCycle): string {
  return dateKeyLocal(cycle.startedAt);
}

export function monitoringBusinessDate(record: DisinfectionMonitoring): string {
  return dateKeyLocal(record.sampledAt);
}

export function isOpenException(cycle: DisinfectionCycle): boolean {
  if (cycle.exceptionOpen !== undefined) return cycle.exceptionOpen;
  if (cycle.quarantineReason) return true;
  if (cycle.result !== 'FAIL') return false;
  return !cycle.actionNote?.trim() || !cycle.handledAt;
}

export function canRelease(cycle: DisinfectionCycle): boolean {
  if (isOpenException(cycle)) return false;
  if (cycle.result !== 'PASS') return false;
  return cycle.physicalResult !== 'FAIL' && cycle.chemicalResult !== 'FAIL';
}

export function validateReportPeriod(period: ReportPeriod): ReportPeriod {
  if (!period.from || !period.to) throw new BusinessError('PERIOD_REQUIRED', '请选择报告开始和结束日期。');
  if (period.from > period.to) throw new BusinessError('PERIOD_INVALID', '开始日期不能晚于结束日期。');
  return period;
}

export function filterCyclesByPeriod(cycles: DisinfectionCycle[], period: ReportPeriod): DisinfectionCycle[] {
  const { from, to } = validateReportPeriod(period);
  return cycles.filter((item) => !item.deletedAt && cycleBusinessDate(item) >= from && cycleBusinessDate(item) <= to);
}

export function filterMonitoringByPeriod(records: DisinfectionMonitoring[], period: ReportPeriod): DisinfectionMonitoring[] {
  const { from, to } = validateReportPeriod(period);
  return records.filter((item) => !item.deletedAt && monitoringBusinessDate(item) >= from && monitoringBusinessDate(item) <= to);
}

export function buildDisinfectionSummary(
  cycles: DisinfectionCycle[],
  monitoring: DisinfectionMonitoring[],
  devices: DisinfectionDevice[],
): DisinfectionReportSummary {
  const activeCycles = cycles.filter((item) => !item.deletedAt);
  const activeMonitoring = monitoring.filter((item) => !item.deletedAt);
  const deviceMap = new Map(devices.map((item) => [item.id, item]));
  const byDevice = new Map<string, DisinfectionReportSummary['devices'][number]>();

  for (const cycle of activeCycles) {
    const current = byDevice.get(cycle.deviceId) ?? {
      deviceId: cycle.deviceId,
      deviceName: deviceMap.get(cycle.deviceId)?.name ?? '已删除或未知设备',
      total: 0, pass: 0, fail: 0, pending: 0, instrumentCount: 0,
    };
    current.total += 1;
    if (cycle.result === 'PASS') current.pass += 1;
    else if (cycle.result === 'FAIL') current.fail += 1;
    else current.pending += 1;
    current.instrumentCount += cycle.instrumentCount ?? 0;
    byDevice.set(cycle.deviceId, current);
  }

  return {
    total: activeCycles.length,
    sterilization: activeCycles.filter((item) => item.kind === 'STERILIZATION').length,
    disinfection: activeCycles.filter((item) => item.kind === 'DISINFECTION').length,
    pass: activeCycles.filter((item) => item.result === 'PASS').length,
    fail: activeCycles.filter((item) => item.result === 'FAIL').length,
    pending: activeCycles.filter((item) => item.result === 'PENDING').length,
    released: activeCycles.filter((item) => item.releaseStatus === 'RELEASED').length,
    quarantined: activeCycles.filter((item) => item.releaseStatus === 'QUARANTINED').length,
    openExceptions: activeCycles.filter(isOpenException).length,
    handledExceptions: activeCycles.filter((item) => item.result === 'FAIL' && !!item.actionNote?.trim() && !!item.handledAt).length,
    instruments: activeCycles.reduce((sum, item) => sum + (item.instrumentCount ?? 0), 0),
    monitoringTotal: activeMonitoring.length,
    monitoringPass: activeMonitoring.filter((item) => item.result === 'PASS').length,
    monitoringFail: activeMonitoring.filter((item) => item.result === 'FAIL').length,
    monitoringPending: activeMonitoring.filter((item) => item.result === 'PENDING').length,
    devices: [...byDevice.values()].sort((a, b) => b.total - a.total || a.deviceName.localeCompare(b.deviceName, 'zh-CN')),
  };
}

export async function nextDisinfectionNumber<T>(prefix: string, table: { toArray: () => Promise<T[]> }, field: keyof T & string, date: string): Promise<string> {
  const day = date.replaceAll('-', '').slice(0, 8);
  const pattern = `${prefix}${day}-`;
  const rows = await table.toArray();
  const max = rows.reduce((value, row) => {
    const number = row[field];
    if (typeof number !== 'string' || !number.startsWith(pattern)) return value;
    const suffix = Number(number.slice(pattern.length));
    return Number.isInteger(suffix) ? Math.max(value, suffix) : value;
  }, 0);
  return `${pattern}${String(max + 1).padStart(3, '0')}`;
}

export async function saveDevice(input: DeviceInput, actorId: string): Promise<DisinfectionDevice> {
  const actor = await requireActor(actorId);
  if (actor.role !== 'ADMIN') throw new BusinessError('FORBIDDEN', '仅门诊管理员可维护消毒设备档案；其他人员可登记批次和监测。');
  const name = input.name.trim();
  const code = input.code.trim();
  if (!name) throw new BusinessError('NAME_REQUIRED', '请填写设备名称。');
  if (!code) throw new BusinessError('CODE_REQUIRED', '请填写设备编号。');
  const duplicate = await db.disinfectionDevices.where('code').equals(code).first();
  if (duplicate && duplicate.id !== input.id) throw new BusinessError('CODE_DUPLICATE', '设备编号已存在，请使用唯一编号。');
  const before = input.id ? await db.disinfectionDevices.get(input.id) : undefined;
  if (input.id && !before) throw new BusinessError('DEVICE_NOT_FOUND', '设备不存在或已删除。');
  const timestamp = nowIso();
  const saved: DisinfectionDevice = {
    ...(before ?? baseFields()),
    name, code, type: input.type,
    model: text(input.model), location: text(input.location), manufacturer: text(input.manufacturer),
    commissionDate: optionalDate(input.commissionDate), nextMonitoringAt: optionalDate(input.nextMonitoringAt),
    note: text(input.note), active: input.active ?? before?.active ?? true,
    connectionMode: input.connectionMode ?? before?.connectionMode ?? 'MANUAL',
    externalDeviceId: text(input.externalDeviceId), adapterId: text(input.adapterId),
    lastImportAt: before?.lastImportAt, lastImportStatus: before?.lastImportStatus, lastImportMessage: before?.lastImportMessage,
    updatedAt: timestamp, syncVersion: (before?.syncVersion ?? 0) + 1,
  };
  await db.disinfectionDevices.put(saved);
  await queueUpsert('DisinfectionDevice', saved);
  await recordAudit({ actorId, action: before ? 'UPDATE' : 'CREATE', entityType: 'DisinfectionDevice', entityId: saved.id, summary: `${before ? '更新' : '新增'}消毒设备 ${saved.code} ${saved.name}`, before, after: saved });
  return saved;
}

export async function setDeviceActive(id: string, active: boolean, actorId: string): Promise<void> {
  const actor = await requireActor(actorId);
  if (actor.role !== 'ADMIN') throw new BusinessError('FORBIDDEN', '仅管理员可停用或启用消毒设备。');
  const before = await db.disinfectionDevices.get(id);
  if (!before) throw new BusinessError('DEVICE_NOT_FOUND', '设备不存在。');
  const updated = { ...before, active, updatedAt: nowIso(), syncVersion: before.syncVersion + 1 };
  await db.disinfectionDevices.put(updated);
  await queueUpsert('DisinfectionDevice', updated);
  await recordAudit({ actorId, action: 'UPDATE', entityType: 'DisinfectionDevice', entityId: id, summary: `${active ? '启用' : '停用'}消毒设备 ${before.code}`, before, after: updated });
}

export async function saveCycle(input: CycleInput, actorId: string): Promise<DisinfectionCycle> {
  const actor = await requireActor(actorId);
  const device = await db.disinfectionDevices.get(input.deviceId);
  if (!device || device.deletedAt) throw new BusinessError('DEVICE_REQUIRED', '请选择有效设备；如尚未建档，请先到「监测与设备」新增。');
  if (!input.startedAt || Number.isNaN(new Date(input.startedAt).getTime())) throw new BusinessError('START_REQUIRED', '请选择批次开始时间。');
  if (input.completedAt && Date.parse(input.completedAt) < Date.parse(input.startedAt)) throw new BusinessError('TIME_INVALID', '完成时间不能早于开始时间。');
  if (input.result === 'FAIL' && !input.exceptionNote?.trim()) throw new BusinessError('EXCEPTION_REQUIRED', '结果异常时必须填写异常情况，便于追溯。');
  if (input.physicalResult === 'FAIL' || input.chemicalResult === 'FAIL') {
    if (input.result !== 'FAIL') throw new BusinessError('RESULT_MISMATCH', '物理或化学监测异常时，批次结果必须登记为异常。');
  }
  const instrumentCount = integer(input.instrumentCount, '器械数量', 0, 100_000);
  const durationMinutes = integer(input.durationMinutes, '运行时长', 0, 10_080);
  if (input.id) {
    const before = await db.disinfectionCycles.get(input.id);
    if (!before) throw new BusinessError('CYCLE_NOT_FOUND', '批次记录不存在。');
    if (before.releaseStatus === 'RELEASED' && actor.role !== 'ADMIN') {
      throw new BusinessError('FORBIDDEN', '已放行批次仅管理员可更正；如需召回，请登记异常监测并隔离。');
    }
    const newAttachments = await storeDisinfectionAttachments(input.attachments, actor.id);
    const hadException = before.result === 'FAIL' || !!before.exceptionOpen || !!before.quarantineReason;
    const closingException = actor.role === 'ADMIN' && hadException && !!before.actionNote?.trim() && !!before.handledAt
      && input.result === 'PASS' && input.physicalResult !== 'FAIL' && input.chemicalResult !== 'FAIL';
    const updated: DisinfectionCycle = {
      ...before,
      deviceId: input.deviceId, kind: input.kind, method: input.method, startedAt: input.startedAt,
      completedAt: input.completedAt || undefined,
      loadDescription: text(input.loadDescription),
      instrumentCount,
      temperatureC: input.temperatureC, durationMinutes,
      physicalResult: input.physicalResult, chemicalResult: input.chemicalResult,
      result: input.result, exceptionNote: text(input.exceptionNote), note: text(input.note),
      exceptionOpen: input.result === 'FAIL' || (before.exceptionOpen && !closingException) || (before.quarantineReason && !closingException) ? true : undefined,
      quarantineReason: closingException ? undefined : before.quarantineReason,
      releaseStatus: input.result === 'FAIL' || ((before.exceptionOpen || before.quarantineReason) && !closingException)
        ? 'QUARANTINED'
        : input.result !== 'PASS' || input.physicalResult === 'FAIL' || input.chemicalResult === 'FAIL'
          ? (before.releaseStatus === 'RELEASED' || input.physicalResult === 'FAIL' || input.chemicalResult === 'FAIL' ? 'QUARANTINED' : 'PENDING')
          : before.releaseStatus === 'RELEASED' && before.result === 'PASS' && before.physicalResult !== 'FAIL' && before.chemicalResult !== 'FAIL' && !closingException
            ? 'RELEASED'
            : 'PENDING',
      releasedById: input.result !== 'PASS' ? undefined : before.releasedById,
      releasedAt: input.result !== 'PASS' ? undefined : before.releasedAt,
      releaseNote: input.result !== 'PASS' ? undefined : before.releaseNote,
      attachments: [...(before.attachments ?? []), ...newAttachments],
      external: before.external, importedNeedsReview: undefined,
      updatedAt: nowIso(), syncVersion: before.syncVersion + 1,
    };
    await db.disinfectionCycles.put(updated);
    await queueUpsert('DisinfectionCycle', updated);
    if (updated.releaseStatus === 'QUARANTINED') {
      await recallAvailablePacksForCycle(updated.id, `批次 ${updated.cycleNo} 更正后隔离或异常，未使用器械包暂停使用`, actorId);
    }
    await recordAudit({ actorId, action: 'UPDATE', entityType: 'DisinfectionCycle', entityId: updated.id, summary: `更正消毒批次 ${updated.cycleNo}`, before, after: updated });
    return updated;
  }

  const timestamp = nowIso();
  const newAttachments = await storeDisinfectionAttachments(input.attachments, actor.id);
  const cycleNo = await nextDisinfectionNumber('XH', db.disinfectionCycles, 'cycleNo', input.startedAt);
  const saved: DisinfectionCycle = {
    ...baseFields(),
    cycleNo, deviceId: input.deviceId, kind: input.kind, method: input.method,
    startedAt: input.startedAt, completedAt: input.completedAt || undefined,
    operatorId: actor.id, loadDescription: text(input.loadDescription),
    instrumentCount: integer(input.instrumentCount, '器械数量', 0, 100_000),
    temperatureC: input.temperatureC, durationMinutes: integer(input.durationMinutes, '运行时长', 0, 10_080),
    physicalResult: input.physicalResult, chemicalResult: input.chemicalResult,
    result: input.result, exceptionNote: text(input.exceptionNote), note: text(input.note),
    attachments: newAttachments,
    exceptionOpen: input.result === 'FAIL' || input.physicalResult === 'FAIL' || input.chemicalResult === 'FAIL' ? true : undefined,
    releaseStatus: input.result === 'FAIL' ? 'QUARANTINED' : 'PENDING',
    updatedAt: timestamp,
  };
  await db.disinfectionCycles.put(saved);
  await queueUpsert('DisinfectionCycle', saved);
  await recordAudit({ actorId, action: 'CREATE', entityType: 'DisinfectionCycle', entityId: saved.id, summary: `登记消毒批次 ${saved.cycleNo}（${saved.result === 'PASS' ? '合格' : saved.result === 'FAIL' ? '异常' : '待确认'}）`, after: saved });
  return saved;
}

export async function handleCycleException(id: string, actionNote: string, actorId: string, attachments?: PendingDisinfectionAttachment[]): Promise<void> {
  const actor = await requireActor(actorId);
  if (!actionNote.trim()) throw new BusinessError('ACTION_REQUIRED', '请填写异常处理、召回或复查措施。');
  const before = await db.disinfectionCycles.get(id);
  if (!before) throw new BusinessError('CYCLE_NOT_FOUND', '批次不存在。');
  if (before.result !== 'FAIL' && !before.exceptionOpen && !before.quarantineReason) throw new BusinessError('NOT_EXCEPTION', '当前批次没有待处理的异常或隔离事项。');
  const newAttachments = await storeDisinfectionAttachments(attachments, actor.id);
  const timestamp = nowIso();
  const updated: DisinfectionCycle = {
    ...before, actionNote: actionNote.trim(), handledById: actor.id, handledAt: timestamp,
    attachments: [...(before.attachments ?? []), ...newAttachments],
    // 异常处置完成不等于器械已放行；保持隔离，由有权限人员复查后单独放行。
    releaseStatus: 'QUARANTINED', updatedAt: timestamp, syncVersion: before.syncVersion + 1,
  };
  await db.disinfectionCycles.put(updated);
  await queueUpsert('DisinfectionCycle', updated);
  await recordAudit({ actorId, action: 'CONFIRM', entityType: 'DisinfectionCycle', entityId: id, summary: `登记异常批次 ${before.cycleNo} 的处理措施；器械仍隔离，未自动放行`, before, after: updated });
}

export async function releaseCycle(id: string, releaseNote: string, actorId: string, attachments?: PendingDisinfectionAttachment[]): Promise<void> {
  const actor = await requireActor(actorId);
  if (!['ADMIN', 'DENTIST', 'QUALITY'].includes(actor.role)) throw new BusinessError('FORBIDDEN', '仅管理员、医生或授权质控人员可复查并放行批次。');
  if (!releaseNote.trim()) throw new BusinessError('RELEASE_NOTE_REQUIRED', '放行必须填写核对依据或备注。');
  const before = await db.disinfectionCycles.get(id);
  if (!before) throw new BusinessError('CYCLE_NOT_FOUND', '批次不存在。');
  if (isOpenException(before)) throw new BusinessError('EXCEPTION_OPEN', '异常或隔离事项尚未闭环；请先处理并由管理员复查更正为合格，再放行。');
  if (!canRelease(before)) throw new BusinessError('RELEASE_BLOCKED', '批次结果或物理/化学监测尚未合格，不能放行。');
  const relatedFailedMonitoring = await db.disinfectionMonitoring.where('cycleId').equals(id).filter((item) => !item.deletedAt && item.result === 'FAIL').count();
  if (relatedFailedMonitoring > 0) throw new BusinessError('MONITORING_FAILED', '该批次存在异常监测记录，需先完成复查并由管理员更正，不能直接放行。');
  const newAttachments = await storeDisinfectionAttachments(attachments, actor.id);
  const timestamp = nowIso();
  const updated: DisinfectionCycle = {
    ...before, releaseStatus: 'RELEASED', releaseNote: releaseNote.trim(),
    attachments: [...(before.attachments ?? []), ...newAttachments],
    releasedById: actor.id, releasedAt: timestamp,
    updatedAt: timestamp, syncVersion: before.syncVersion + 1,
  };
  await db.disinfectionCycles.put(updated);
  await queueUpsert('DisinfectionCycle', updated);
  await syncPacksAfterRelease(id, actorId);
  await recordAudit({ actorId, action: 'CONFIRM', entityType: 'DisinfectionCycle', entityId: id, summary: `复查并放行消毒批次 ${before.cycleNo}`, before, after: updated });
}

export async function quarantineCycle(id: string, reason: string, actorId: string, attachments?: PendingDisinfectionAttachment[]): Promise<void> {
  await requireActor(actorId);
  if (!reason.trim()) throw new BusinessError('REASON_REQUIRED', '请填写隔离或暂停放行原因。');
  const before = await db.disinfectionCycles.get(id);
  if (!before) throw new BusinessError('CYCLE_NOT_FOUND', '批次不存在。');
  const newAttachments = await storeDisinfectionAttachments(attachments, actorId);
  const timestamp = nowIso();
  const updated: DisinfectionCycle = {
    ...before, releaseStatus: 'QUARANTINED', quarantineReason: reason.trim(), exceptionOpen: true,
    attachments: [...(before.attachments ?? []), ...newAttachments],
    actionNote: before.actionNote ? `${before.actionNote}\n再次隔离：${reason.trim()}` : `再次隔离：${reason.trim()}`,
    updatedAt: timestamp, syncVersion: before.syncVersion + 1,
  };
  await db.disinfectionCycles.put(updated);
  await queueUpsert('DisinfectionCycle', updated);
  await recallAvailablePacksForCycle(id, reason.trim(), actorId);
  await recordAudit({ actorId, action: 'VOID', entityType: 'DisinfectionCycle', entityId: id, summary: `隔离批次 ${before.cycleNo}：${reason.trim()}`, before, after: updated });
}

export async function saveMonitoring(input: MonitoringInput, actorId: string): Promise<DisinfectionMonitoring> {
  const actor = await requireActor(actorId);
  const device = await db.disinfectionDevices.get(input.deviceId);
  if (!device || device.deletedAt) throw new BusinessError('DEVICE_REQUIRED', '请选择有效设备。');
  if (!input.sampledAt || Number.isNaN(new Date(input.sampledAt).getTime())) throw new BusinessError('SAMPLED_AT_REQUIRED', '请选择采样或测试时间。');
  if (input.cycleId) {
    const cycle = await db.disinfectionCycles.get(input.cycleId);
    if (!cycle || cycle.deviceId !== input.deviceId) throw new BusinessError('CYCLE_MISMATCH', '关联批次不存在或不属于所选设备。');
  }
  const before = input.id ? await db.disinfectionMonitoring.get(input.id) : undefined;
  if (input.id && !before) throw new BusinessError('MONITORING_NOT_FOUND', '监测记录不存在。');
  const shouldUpdateNextMonitoring = Object.prototype.hasOwnProperty.call(input, 'nextMonitoringAt');
  const nextMonitoringAt = optionalDate(input.nextMonitoringAt);
  const newAttachments = await storeDisinfectionAttachments(input.attachments, actor.id);
  const timestamp = nowIso();
  const saved: DisinfectionMonitoring = {
    ...(before ?? baseFields()),
    monitoringNo: before?.monitoringNo ?? await nextDisinfectionNumber('JC', db.disinfectionMonitoring, 'monitoringNo', input.sampledAt),
    type: input.type, deviceId: input.deviceId, cycleId: input.cycleId || undefined,
    sampledAt: input.sampledAt, result: input.result,
    completedAt: input.result === 'PENDING' ? undefined : input.completedAt || timestamp,
    completedById: input.result === 'PENDING' ? undefined : actor.id,
    operatorId: before?.operatorId ?? actor.id,
    lotNo: text(input.lotNo), note: text(input.note),
    attachments: [...(before?.attachments ?? []), ...newAttachments],
    external: before?.external, importedNeedsReview: undefined,
    updatedAt: timestamp, syncVersion: (before?.syncVersion ?? 0) + 1,
  };
  await db.disinfectionMonitoring.put(saved);
  await queueUpsert('DisinfectionMonitoring', saved);

  if (shouldUpdateNextMonitoring && nextMonitoringAt !== device.nextMonitoringAt) {
    const updatedDevice = {
      ...device, nextMonitoringAt, updatedAt: timestamp, syncVersion: device.syncVersion + 1,
    };
    await db.disinfectionDevices.put(updatedDevice);
    await queueUpsert('DisinfectionDevice', updatedDevice);
    await recordAudit({ actorId, action: 'UPDATE', entityType: 'DisinfectionDevice', entityId: device.id, summary: `由监测 ${saved.monitoringNo} 更新设备 ${device.code} 下次监测日期为 ${nextMonitoringAt || '未设置'}`, before: { nextMonitoringAt: device.nextMonitoringAt }, after: { nextMonitoringAt } });
  }

  // 新的异常监测可能推翻此前放行结论；立即隔离关联批次，并保留原放行审计。
  if (saved.result === 'FAIL' && saved.cycleId) {
    const cycle = await db.disinfectionCycles.get(saved.cycleId);
    if (cycle && cycle.releaseStatus !== 'QUARANTINED') {
      const quarantined: DisinfectionCycle = {
        ...cycle, releaseStatus: 'QUARANTINED', exceptionOpen: true,
        quarantineReason: `${MONITORING_TYPE_LABELS[saved.type]} ${saved.monitoringNo} 异常，待复查`,
        actionNote: `${cycle.actionNote ? `${cycle.actionNote}\n` : ''}${MONITORING_TYPE_LABELS[saved.type]} ${saved.monitoringNo} 异常，系统已自动隔离，待复查。`,
        updatedAt: timestamp, syncVersion: cycle.syncVersion + 1,
      };
      await db.disinfectionCycles.put(quarantined);
      await queueUpsert('DisinfectionCycle', quarantined);
      await recordAudit({ actorId, action: 'VOID', entityType: 'DisinfectionCycle', entityId: cycle.id, summary: `${saved.monitoringNo} 异常，自动隔离批次 ${cycle.cycleNo}`, before: cycle, after: quarantined });
      await recallAvailablePacksForCycle(cycle.id, `${saved.monitoringNo} 异常，随批次自动召回未使用器械包`, actorId);
    }
  }

  // 下次监测日期仅在操作员明确填写时更新，不用单次合格结果自动顺延。

  await recordAudit({ actorId, action: before ? 'UPDATE' : 'CREATE', entityType: 'DisinfectionMonitoring', entityId: saved.id, summary: `${before ? '更正' : '登记'}${MONITORING_TYPE_LABELS[saved.type]} ${saved.monitoringNo}：${saved.result === 'PASS' ? '合格' : saved.result === 'FAIL' ? '异常' : '待结果'}`, before, after: saved });
  return saved;
}

export async function generateReport(period: ReportPeriod, note: string, actorId: string): Promise<DisinfectionReport> {
  const actor = await requireActor(actorId);
  validateReportPeriod(period);
  const [allCycles, allMonitoring, devices] = await Promise.all([
    db.disinfectionCycles.toArray(), db.disinfectionMonitoring.toArray(), db.disinfectionDevices.toArray(),
  ]);
  const cycles = filterCyclesByPeriod(allCycles, period);
  const monitoring = filterMonitoringByPeriod(allMonitoring, period);
  const summary = buildDisinfectionSummary(cycles, monitoring, devices);
  const day = todayLocal();
  const reportNo = await nextDisinfectionNumber('BG', db.disinfectionReports, 'reportNo', day);
  const saved: DisinfectionReport = {
    ...baseFields(), reportNo, title: `消毒灭菌定期报告（${period.from} 至 ${period.to}）`,
    periodFrom: period.from, periodTo: period.to, generatedBy: actor.id, summary, note: text(note),
  };
  await db.disinfectionReports.put(saved);
  await queueUpsert('DisinfectionReport', saved);
  await recordAudit({ actorId, action: 'CREATE', entityType: 'DisinfectionReport', entityId: saved.id, summary: `生成消毒定期报告 ${saved.reportNo}：${period.from} 至 ${period.to}`, after: { reportNo, period, summary } });
  return saved;
}

export async function exportReportAudit(report: DisinfectionReport, actorId: string): Promise<void> {
  await recordAudit({ actorId, action: 'EXPORT', entityType: 'DisinfectionReport', entityId: report.id, summary: `导出或打印消毒定期报告 ${report.reportNo}` });
}

export function reportHtml(report: DisinfectionReport, operatorName: string): string {
  const summary = report.summary;
  const escape = (value: unknown) => String(value ?? '').replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]!);
  const deviceRows = summary.devices.length ? summary.devices.map((item) => `<tr><td>${escape(item.deviceName)}</td><td>${item.total}</td><td>${item.pass}</td><td>${item.fail}</td><td>${item.pending}</td><td>${item.instrumentCount}</td></tr>`).join('') : '<tr><td colspan="6" class="empty">本期暂无批次记录</td></tr>';
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>${escape(report.reportNo)}</title><style>
  body{font-family:"Microsoft YaHei",sans-serif;color:#20343d;max-width:980px;margin:32px auto;padding:0 24px;line-height:1.7}h1{font-size:23px;margin:0 0 8px}h2{font-size:16px;margin-top:26px;border-left:4px solid #168d7e;padding-left:9px}.meta{color:#647783;font-size:12px}.stats{display:grid;grid-template-columns:repeat(4,1fr);gap:10px;margin:22px 0}.stat{border:1px solid #dfe8e7;border-radius:8px;padding:12px}.stat span{display:block;color:#71838d;font-size:12px}.stat strong{font-size:24px}table{width:100%;border-collapse:collapse;font-size:12px}th,td{border:1px solid #dfe6e8;padding:8px;text-align:left}th{background:#f2f8f7}.notice{padding:12px 14px;background:#f5f8f8;border-radius:8px;font-size:12px;color:#526671}.danger{color:#b42318}.footer{margin-top:30px;font-size:12px;color:#71838d;display:flex;justify-content:space-between;gap:20px}@media print{body{margin:0}button{display:none}}
  </style></head><body><h1>消毒灭菌定期报告</h1><div class="meta">报告编号：${escape(report.reportNo)} · 统计期间：${escape(report.periodFrom)} 至 ${escape(report.periodTo)} · 生成时间：${escape(report.createdAt)}</div>
  <div class="stats"><div class="stat"><span>批次总数</span><strong>${summary.total}</strong></div><div class="stat"><span>合格 / 异常 / 待确认</span><strong>${summary.pass} / <b class="danger">${summary.fail}</b> / ${summary.pending}</strong></div><div class="stat"><span>已放行 / 隔离</span><strong>${summary.released} / ${summary.quarantined}</strong></div><div class="stat"><span>异常待处理</span><strong class="danger">${summary.openExceptions}</strong></div></div>
  <h2>批次与器械</h2><p>灭菌 ${summary.sterilization} 批，消毒 ${summary.disinfection} 批；登记器械 ${summary.instruments} 件（仅统计已填写数量的记录）；异常已登记处理 ${summary.handledExceptions} 批。</p>
  <table><thead><tr><th>设备</th><th>批次</th><th>合格</th><th>异常</th><th>待确认</th><th>器械数</th></tr></thead><tbody>${deviceRows}</tbody></table>
  <h2>监测结果</h2><p>监测共 ${summary.monitoringTotal} 项：合格 ${summary.monitoringPass}，异常 ${summary.monitoringFail}，待结果 ${summary.monitoringPending}。监测项目包括生物、化学、B-D 及过程监测，具体明细请在工作台「监测与设备」按日期核对。</p>
  <h2>期间说明</h2><p>${escape(report.note || '无补充说明。')}</p>
  <div class="notice">本报告仅汇总本机已登记的消毒、灭菌和监测数据，不替代设备打印记录、原始监测单、批次追溯及院感专业判断。未登记的批次、器械数量或监测项目不计入统计；报告生成后保留当时快照，后续更正不会改写本报告。</div>
  <div class="footer"><span>生成人：${escape(operatorName)}</span><span>复核人签字：____________　日期：____________</span></div></body></html>`;
}
