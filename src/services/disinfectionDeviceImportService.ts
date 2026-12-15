import { db } from '@/data/db';
import {
  type CycleResult, type DisinfectionCycle, type DisinfectionImportError, type DisinfectionImport,
  type DisinfectionImportEntity, type DisinfectionMethod, type DisinfectionMonitoring,
  type MonitoringResult, type MonitoringType,
} from '@/domain/disinfection';
import { createId, nowIso, sha256 } from './id';
import { baseFields, BusinessError, queueUpsert, requireActor } from './repository';
import { recordAudit } from './audit';
import { nextDisinfectionNumber, quarantineCycle } from './disinfectionService';

export interface DeviceImportRow {
  row: number;
  externalRecordId: string;
  entity: DisinfectionImportEntity;
  deviceId: string;
  startedAt?: string;
  sampledAt?: string;
  completedAt?: string;
  cycleNo?: string;
  monitoringNo?: string;
  kind?: 'STERILIZATION' | 'DISINFECTION';
  method?: DisinfectionMethod;
  type?: MonitoringType;
  result: CycleResult | MonitoringResult;
  physicalResult?: 'PASS' | 'FAIL';
  chemicalResult?: 'PASS' | 'FAIL';
  temperatureC?: number;
  durationMinutes?: number;
  instrumentCount?: number;
  loadDescription?: string;
  exceptionNote?: string;
  lotNo?: string;
  note?: string;
  cycleId?: string;
  cycleExternalRecordId?: string;
  rawPayload?: string;
  existingId?: string;
  status: 'CREATE' | 'SKIP' | 'CONFLICT' | 'ERROR';
  message?: string;
}

export interface DeviceImportPreview {
  fileName: string;
  format: 'CSV_V1' | 'JSON_V1';
  sha256: string;
  size: number;
  adapterId: string;
  deviceId?: string;
  rows: DeviceImportRow[];
  errors: DisinfectionImportError[];
  createdCount: number;
  skippedCount: number;
  conflictCount: number;
}

export interface DeviceImportCommitResult {
  importId: string;
  createdCount: number;
  skippedCount: number;
  conflictCount: number;
}

const METHODS: DisinfectionMethod[] = ['STEAM', 'FLASH_STEAM', 'CHEMICAL', 'ULTRASONIC', 'UV', 'OTHER'];
const MONITORING_TYPES: MonitoringType[] = ['BIOLOGICAL', 'CHEMICAL', 'BOWIE_DICK', 'PROCESS'];
const RESULTS = new Set(['PASS', 'FAIL', 'PENDING']);
const MAX_ROWS = 1000;

function text(value: unknown): string { return String(value ?? '').trim(); }
function optionalNumber(value: string, label: string, errors: string[], min: number, max: number): number | undefined {
  if (!value.trim()) return undefined;
  const number = Number(value);
  if (!Number.isFinite(number) || number < min || number > max) { errors.push(`${label}需为 ${min}–${max} 的数字`); return undefined; }
  return number;
}
function normalizeDateTime(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) return '';
  if (/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(:\d{2})?$/.test(trimmed)) return trimmed.slice(0, 16).replace(' ', 'T');
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return `${trimmed}T00:00`;
  const date = new Date(trimmed);
  return Number.isNaN(date.getTime()) ? trimmed : date.toISOString().slice(0, 16);
}

export function disinfectionCsvTemplate(): string {
  const headers = ['external_record_id', 'entity', 'device_code', 'started_at', 'completed_at', 'kind', 'method', 'result', 'physical_result', 'chemical_result', 'temperature_c', 'duration_minutes', 'instrument_count', 'load_description', 'exception_note', 'sampled_at', 'monitoring_type', 'lot_no', 'cycle_no', 'cycle_external_record_id', 'note'];
  const cycle = ['RUN-DEMO-001', 'CYCLE', 'MJ-01', '2026-12-15 08:00', '2026-12-15 08:45', 'STERILIZATION', 'STEAM', 'PENDING', 'PASS', 'PASS', '134', '45', '12', '口腔检查器械包', '', '', '', '', '', '', ''];
  const monitoring = ['BIO-DEMO-001', 'MONITORING', 'MJ-01', '', '', '', '', 'PENDING', '', '', '', '', '', '', '', '2026-12-15 09:00', 'BIOLOGICAL', 'BIO-LOT-01', '', 'RUN-DEMO-001', '等待培养结果'];
  const escape = (value: string) => /[",\r\n]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value;
  return `\uFEFF${[headers, cycle, monitoring].map((row) => row.map(escape).join(',')).join('\r\n')}\r\n`;
}

export function disinfectionJsonTemplate(): string {
  return JSON.stringify({
    format: 'GENERIC_DEVICE_V1',
    records: [
      { entity: 'CYCLE', externalRecordId: 'RUN-001', deviceCode: 'MJ-01', startedAt: '2026-12-15T08:00', completedAt: '2026-12-15T08:45', kind: 'STERILIZATION', method: 'STEAM', result: 'PENDING', physicalResult: 'PASS', chemicalResult: 'PASS', temperatureC: 134, durationMinutes: 45, instrumentCount: 12 },
      { entity: 'MONITORING', externalRecordId: 'BIO-001', deviceCode: 'MJ-01', sampledAt: '2026-12-15T09:00', type: 'BIOLOGICAL', result: 'PENDING', lotNo: 'BIO-LOT-01' },
    ],
  }, null, 2);
}

/** 与现有 CSV 导入保持一致的轻量解析，支持引号、逗号、CRLF 和 BOM。 */
export function parseDeviceCsv(input: string): string[][] {
  const textValue = input.replace(/^\uFEFF/, '');
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let index = 0; index < textValue.length; index += 1) {
    const char = textValue[index];
    if (quoted) {
      if (char === '"' && textValue[index + 1] === '"') { cell += '"'; index += 1; }
      else if (char === '"') quoted = false;
      else cell += char;
    } else if (char === '"') quoted = true;
    else if (char === ',') { row.push(cell); cell = ''; }
    else if (char === '\n') { row.push(cell.replace(/\r$/, '')); rows.push(row); row = []; cell = ''; }
    else cell += char;
  }
  if (cell || row.length) { row.push(cell.replace(/\r$/, '')); rows.push(row); }
  return rows.filter((cells) => cells.some((cellValue) => cellValue.trim() !== ''));
}

interface RawDeviceRecord {
  externalRecordId: string;
  entity: DisinfectionImportEntity;
  deviceCode?: string;
  externalDeviceId?: string;
  startedAt?: string;
  sampledAt?: string;
  completedAt?: string;
  kind?: string;
  method?: string;
  type?: string;
  result?: string;
  physicalResult?: string;
  chemicalResult?: string;
  temperatureC?: unknown;
  durationMinutes?: unknown;
  instrumentCount?: unknown;
  loadDescription?: string;
  exceptionNote?: string;
  lotNo?: string;
  note?: string;
  cycleNo?: string;
  cycleExternalRecordId?: string;
  externalUpdatedAt?: string;
}

function recordsFromCsv(input: string): RawDeviceRecord[] {
  const rows = parseDeviceCsv(input);
  if (rows.length < 2) throw new BusinessError('IMPORT_EMPTY', 'CSV 没有可导入的数据行，请使用标准模板填写。');
  const headers = rows[0].map((item) => item.trim());
  const required = ['external_record_id', 'entity', 'result'];
  for (const column of required) if (!headers.includes(column)) throw new BusinessError('TEMPLATE_INVALID', `CSV 缺少必需列 ${column}，请下载标准模板。`);
  return rows.slice(1).map((cells) => {
    const record: Record<string, string> = {};
    headers.forEach((header, index) => { if (header) record[header] = cells[index] ?? ''; });
    return {
      externalRecordId: record.external_record_id,
      entity: record.entity as DisinfectionImportEntity,
      deviceCode: record.device_code,
      externalDeviceId: record.external_device_id,
      startedAt: record.started_at,
      sampledAt: record.sampled_at,
      completedAt: record.completed_at,
      kind: record.kind,
      method: record.method,
      type: record.monitoring_type ?? record.type,
      result: record.result,
      physicalResult: record.physical_result,
      chemicalResult: record.chemical_result,
      temperatureC: record.temperature_c,
      durationMinutes: record.duration_minutes,
      instrumentCount: record.instrument_count,
      loadDescription: record.load_description,
      exceptionNote: record.exception_note,
      lotNo: record.lot_no,
      note: record.note,
      cycleNo: record.cycle_no,
      cycleExternalRecordId: record.cycle_external_record_id ?? record.cycle_external_id,
      externalUpdatedAt: record.external_updated_at,
    };
  });
}

function recordsFromJson(input: string): RawDeviceRecord[] {
  let parsed: unknown;
  try { parsed = JSON.parse(input.replace(/^\uFEFF/, '')); }
  catch { throw new BusinessError('JSON_INVALID', 'JSON 格式不正确，请检查逗号、引号和括号。'); }
  const records = Array.isArray(parsed) ? parsed : (parsed as { records?: unknown[] })?.records;
  if (!Array.isArray(records)) throw new BusinessError('TEMPLATE_INVALID', 'JSON 必须是记录数组，或包含 records 数组。');
  return records as RawDeviceRecord[];
}

function numberValue(value: unknown): number | undefined {
  if (value === '' || value === undefined || value === null) return undefined;
  const number = Number(value);
  return Number.isFinite(number) ? number : Number.NaN;
}

async function buildRows(records: RawDeviceRecord[], fallbackDeviceId?: string): Promise<DeviceImportRow[]> {
  if (records.length > MAX_ROWS) throw new BusinessError('TOO_MANY_ROWS', `单批最多 ${MAX_ROWS} 行，请拆分文件。`);
  const devices = await db.disinfectionDevices.toArray();
  const cycles = await db.disinfectionCycles.toArray();
  const monitoring = await db.disinfectionMonitoring.toArray();
  const externalKeys = new Map<string, DisinfectionCycle | DisinfectionMonitoring>();
  for (const item of cycles) {
    if (item.external?.recordId) externalKeys.set(`CYCLE:${item.deviceId}:${item.external.recordId}`, item);
  }
  for (const item of monitoring) {
    if (item.external?.recordId) externalKeys.set(`MONITORING:${item.deviceId}:${item.external.recordId}`, item);
  }
  const seenInFile = new Set<string>();
  return records.map((raw, index) => {
    const rowNumber = index + 2;
    const errors: string[] = [];
    const externalRecordId = text(raw.externalRecordId);
    const entity = raw.entity;
    if (!externalRecordId) errors.push('缺少 externalRecordId / external_record_id');
    if (!['CYCLE', 'MONITORING'].includes(entity)) errors.push('entity 必须为 CYCLE 或 MONITORING');
    const device = devices.find((item) => !item.deletedAt && (
      (raw.deviceCode && item.code === raw.deviceCode.trim())
      || (raw.externalDeviceId && item.externalDeviceId === raw.externalDeviceId.trim())
    )) ?? devices.find((item) => item.id === fallbackDeviceId);
    if (!device) errors.push('未匹配到设备，请填写已建档的 deviceCode 或先绑定设备');
    const result = text(raw.result).toUpperCase();
    if (!RESULTS.has(result)) errors.push('result 必须为 PASS / FAIL / PENDING');
    const physicalResult = text(raw.physicalResult).toUpperCase();
    const chemicalResult = text(raw.chemicalResult).toUpperCase();
    if (physicalResult && !['PASS', 'FAIL'].includes(physicalResult)) errors.push('physicalResult 必须为 PASS / FAIL');
    if (chemicalResult && !['PASS', 'FAIL'].includes(chemicalResult)) errors.push('chemicalResult 必须为 PASS / FAIL');
    if ((physicalResult === 'FAIL' || chemicalResult === 'FAIL') && result !== 'FAIL') errors.push('物理/化学异常时 result 必须为 FAIL');
    const startedAt = normalizeDateTime(text(raw.startedAt));
    const sampledAt = normalizeDateTime(text(raw.sampledAt));
    const completedAt = normalizeDateTime(text(raw.completedAt));
    let relatedCycle: DisinfectionCycle | undefined;
    if (entity === 'CYCLE') {
      if (!startedAt || Number.isNaN(new Date(startedAt).getTime())) errors.push('批次缺少有效 startedAt');
      if (completedAt && startedAt && Date.parse(completedAt) < Date.parse(startedAt)) errors.push('完成时间不能早于开始时间');
      if (raw.kind && !['STERILIZATION', 'DISINFECTION'].includes(raw.kind)) errors.push('kind 无效');
      if (raw.method && !METHODS.includes(raw.method as DisinfectionMethod)) errors.push('method 无效');
      if (result === 'FAIL' && !text(raw.exceptionNote)) errors.push('异常批次必须填写 exceptionNote');
    } else if (entity === 'MONITORING') {
      if (!sampledAt || Number.isNaN(new Date(sampledAt).getTime())) errors.push('监测缺少有效 sampledAt');
      if (raw.type && !MONITORING_TYPES.includes(raw.type as MonitoringType)) errors.push('monitoringType / type 无效');
      if (raw.cycleNo || raw.cycleExternalRecordId) {
        relatedCycle = cycles.find((cycle) => cycle.deviceId === device?.id && (
          (raw.cycleNo && cycle.cycleNo === raw.cycleNo)
          || (raw.cycleExternalRecordId && cycle.external?.recordId === raw.cycleExternalRecordId)
        ));
        const plannedInSameFile = !!raw.cycleExternalRecordId && records.some((candidate) => {
          if (candidate.entity !== 'CYCLE' || candidate.externalRecordId !== raw.cycleExternalRecordId) return false;
          return !device || !candidate.deviceCode || candidate.deviceCode === device.code
            || !!candidate.externalDeviceId && candidate.externalDeviceId === device.externalDeviceId
            || (!candidate.deviceCode && !candidate.externalDeviceId && fallbackDeviceId === device.id);
        });
        if (!relatedCycle && !plannedInSameFile) errors.push('关联批次不存在或不属于当前设备，请先导入/登记批次并核对 cycleNo');
      }
    }
    const temperatureC = numberValue(raw.temperatureC);
    const durationMinutes = numberValue(raw.durationMinutes);
    const instrumentCount = numberValue(raw.instrumentCount);
    if (temperatureC !== undefined && (!Number.isFinite(temperatureC) || temperatureC < -50 || temperatureC > 300)) errors.push('温度需为 -50–300 的数字');
    if (durationMinutes !== undefined && (!Number.isInteger(durationMinutes) || durationMinutes < 0 || durationMinutes > 10080)) errors.push('时长需为 0–10080 的整数');
    if (instrumentCount !== undefined && (!Number.isInteger(instrumentCount) || instrumentCount < 0 || instrumentCount > 100000)) errors.push('数量需为 0–100000 的整数');
    const dedupeKey = device && externalRecordId ? `${device.id}:${externalRecordId}` : '';
    const fileKey = `${entity}:${dedupeKey}`;
    if (dedupeKey && seenInFile.has(fileKey)) errors.push('同一文件内记录类型 + 设备 + 外部记录号重复');
    if (dedupeKey) seenInFile.add(fileKey);
    const existing = dedupeKey ? externalKeys.get(`${entity}:${dedupeKey}`) : undefined;
    let status: DeviceImportRow['status'] = errors.length ? 'ERROR' : 'CREATE';
    let message = errors.join('；');
    if (!errors.length && existing) {
      const signature = JSON.stringify({ entity, result, startedAt, sampledAt, completedAt, temperatureC, durationMinutes, instrumentCount, physicalResult, chemicalResult, note: text(raw.note), lotNo: text(raw.lotNo) });
      const previousSignature = JSON.stringify({
        entity: 'cycleNo' in existing ? 'CYCLE' : 'MONITORING',
        result: existing.result,
        startedAt: 'startedAt' in existing ? existing.startedAt : undefined,
        sampledAt: 'sampledAt' in existing ? existing.sampledAt : undefined,
        completedAt: existing.completedAt,
        temperatureC: 'temperatureC' in existing ? existing.temperatureC : undefined,
        durationMinutes: 'durationMinutes' in existing ? existing.durationMinutes : undefined,
        instrumentCount: 'instrumentCount' in existing ? existing.instrumentCount : undefined,
        physicalResult: 'physicalResult' in existing ? existing.physicalResult : undefined,
        chemicalResult: 'chemicalResult' in existing ? existing.chemicalResult : undefined,
        note: existing.note,
        lotNo: 'lotNo' in existing ? existing.lotNo : undefined,
      });
      if (signature === previousSignature || existing.external?.rawPayload === JSON.stringify(raw)) status = 'SKIP';
      else { status = 'CONFLICT'; message = '外部记录内容与本机已导入记录不同；为避免覆盖人工复核或放行结论，需人工核对后另行更正。'; }
    }
    return {
      row: rowNumber, externalRecordId, entity, deviceId: device?.id ?? fallbackDeviceId ?? '',
      startedAt: startedAt || undefined, sampledAt: sampledAt || undefined, completedAt: completedAt || undefined,
      kind: raw.kind as DeviceImportRow['kind'], method: raw.method as DisinfectionMethod | undefined,
      type: raw.type as MonitoringType | undefined, result: result as CycleResult | MonitoringResult,
      physicalResult: physicalResult as 'PASS' | 'FAIL' | undefined,
      chemicalResult: chemicalResult as 'PASS' | 'FAIL' | undefined,
      temperatureC: Number.isFinite(temperatureC) ? temperatureC : undefined,
      durationMinutes, instrumentCount, loadDescription: text(raw.loadDescription) || undefined,
      exceptionNote: text(raw.exceptionNote) || undefined, lotNo: text(raw.lotNo) || undefined,
      note: text(raw.note) || undefined, cycleId: relatedCycle?.id, cycleExternalRecordId: text(raw.cycleExternalRecordId) || undefined, rawPayload: JSON.stringify(raw),
      existingId: existing?.id, status, message: message || undefined,
    };
  });
}

export async function previewDeviceImport(file: File, actorId: string, fallbackDeviceId?: string): Promise<DeviceImportPreview> {
  await requireActor(actorId);
  if (file.size === 0) throw new BusinessError('EMPTY_FILE', '不能导入空文件。');
  if (file.size > 20 * 1024 * 1024) throw new BusinessError('FILE_TOO_LARGE', '导入文件不能超过 20 MB。');
  const isJson = /\.json$/i.test(file.name) || file.type.includes('json');
  const isCsv = /\.csv$/i.test(file.name) || /\.txt$/i.test(file.name);
  if (!isJson && !isCsv) throw new BusinessError('FILE_TYPE', '仅支持 .csv、.txt 或 .json 标准导入文件。');
  const buffer = await file.arrayBuffer();
  let content: string;
  try { content = new TextDecoder('utf-8', { fatal: true }).decode(buffer); }
  catch { content = new TextDecoder('gbk').decode(buffer); }
  const records = isJson ? recordsFromJson(content) : recordsFromCsv(content);
  const rows = await buildRows(records, fallbackDeviceId);
  const errors = rows.filter((row) => row.status === 'ERROR').map((row) => ({ row: row.row, externalRecordId: row.externalRecordId, message: row.message ?? '校验失败' }));
  return {
    fileName: file.name, format: isJson ? 'JSON_V1' : 'CSV_V1', sha256: await sha256(file), size: file.size,
    adapterId: 'GENERIC_DEVICE_V1', deviceId: fallbackDeviceId, rows, errors,
    createdCount: rows.filter((row) => row.status === 'CREATE').length,
    skippedCount: rows.filter((row) => row.status === 'SKIP').length,
    conflictCount: rows.filter((row) => row.status === 'CONFLICT').length,
  };
}

export async function commitDeviceImport(preview: DeviceImportPreview, actorId: string): Promise<DeviceImportCommitResult> {
  const actor = await requireActor(actorId);
  if (preview.errors.length) throw new BusinessError('VALIDATION_FAILED', `有 ${preview.errors.length} 行校验失败；请修正后重新上传，整批未写入。`);
  const importId = createId('disinfection-import');
  const timestamp = nowIso();
  const importRecord: DisinfectionImport = {
    ...baseFields(), id: importId, fileName: preview.fileName, size: preview.size, sha256: preview.sha256,
    format: preview.format, adapterId: preview.adapterId, deviceId: preview.deviceId,
    status: 'COMMITTED', totalRows: preview.rows.length, createdCount: 0,
    skippedCount: preview.skippedCount, conflictCount: preview.conflictCount,
    errorCount: 0, errors: [], importedById: actor.id, committedAt: timestamp,
  };
  let createdCount = 0;
  const deviceUpdates = new Map<string, { success: number }>();
  await db.transaction('rw', [db.users, db.disinfectionCycles, db.disinfectionMonitoring, db.disinfectionDevices, db.disinfectionPacks, db.disinfectionImports, db.outbox, db.auditEvents], async () => {
    const importedCycleIds = new Map<string, string>();
    for (const row of preview.rows) {
      if (row.status === 'SKIP' || row.status === 'CONFLICT') continue;
      const external = { provider: row.rawPayload ? 'GENERIC_DEVICE_V1' : undefined, recordId: row.externalRecordId, importId, rawPayload: row.rawPayload };
      if (row.entity === 'CYCLE') {
        const cycle: DisinfectionCycle = {
          ...baseFields(), cycleNo: row.cycleNo || await nextDisinfectionNumber('XH', db.disinfectionCycles, 'cycleNo', row.startedAt!),
          deviceId: row.deviceId, kind: row.kind ?? 'STERILIZATION', method: row.method ?? 'OTHER',
          startedAt: row.startedAt!, completedAt: row.completedAt, operatorId: actor.id,
          loadDescription: row.loadDescription, instrumentCount: row.instrumentCount,
          temperatureC: row.temperatureC, durationMinutes: row.durationMinutes,
          physicalResult: row.physicalResult, chemicalResult: row.chemicalResult,
          result: row.result as CycleResult, exceptionNote: row.exceptionNote || (row.result === 'FAIL' ? '设备文件报告异常，原始异常说明未提供，待人工核对' : undefined),
          releaseStatus: row.result === 'FAIL' ? 'QUARANTINED' : 'PENDING',
          exceptionOpen: row.result === 'FAIL' || row.physicalResult === 'FAIL' || row.chemicalResult === 'FAIL' ? true : undefined,
          note: row.note, attachments: [], external, importedNeedsReview: true, updatedAt: timestamp,
        };
        await db.disinfectionCycles.add(cycle);
        await queueUpsert('DisinfectionCycle', cycle);
        importedCycleIds.set(row.externalRecordId, cycle.id);
      } else {
        const cycleId = row.cycleId ?? (row.cycleExternalRecordId ? importedCycleIds.get(row.cycleExternalRecordId) : undefined);
        if ((row.cycleExternalRecordId || row.cycleId) && !cycleId) throw new BusinessError('CYCLE_LINK_FAILED', `监测 ${row.externalRecordId} 的关联批次未能写入，整批事务已回滚。`);
        const monitoring: DisinfectionMonitoring = {
          ...baseFields(), monitoringNo: row.monitoringNo || await nextDisinfectionNumber('JC', db.disinfectionMonitoring, 'monitoringNo', row.sampledAt!),
          type: row.type ?? 'PROCESS', deviceId: row.deviceId, cycleId, sampledAt: row.sampledAt!,
          result: row.result as MonitoringResult, completedAt: row.result === 'PENDING' ? undefined : row.completedAt || timestamp,
          completedById: row.result === 'PENDING' ? undefined : actor.id,
          operatorId: actor.id, lotNo: row.lotNo, note: row.note, attachments: [], external, importedNeedsReview: true, updatedAt: timestamp,
        };
        await db.disinfectionMonitoring.add(monitoring);
        await queueUpsert('DisinfectionMonitoring', monitoring);
        if (monitoring.result === 'FAIL' && monitoring.cycleId) {
          await quarantineCycle(monitoring.cycleId, `设备导入监测 ${monitoring.monitoringNo}（外部号 ${row.externalRecordId}）异常，待人工复查`, actor.id);
        }
        // 未提供关联批次的异常监测先保留结果；操作员核对后可在监测编辑中关联并隔离。
      }
      createdCount += 1;
      const update = deviceUpdates.get(row.deviceId) ?? { success: 0 };
      update.success += 1;
      deviceUpdates.set(row.deviceId, update);
    }
    importRecord.createdCount = createdCount;
    await db.disinfectionImports.add(importRecord);
    await queueUpsert('DisinfectionImport', importRecord);
    for (const [deviceId, count] of deviceUpdates) {
      const device = await db.disinfectionDevices.get(deviceId);
      if (!device) continue;
      const updated = {
        ...device, connectionMode: 'FILE_IMPORT' as const, lastImportAt: timestamp,
        lastImportStatus: 'SUCCESS' as const, lastImportMessage: `本次新增 ${count} 条；重复跳过 ${preview.skippedCount} 条；冲突 ${preview.conflictCount} 条`,
        updatedAt: timestamp, syncVersion: device.syncVersion + 1,
      };
      await db.disinfectionDevices.put(updated);
      await queueUpsert('DisinfectionDevice', updated);
    }
    await recordAudit({ actorId, action: 'IMPORT', entityType: 'DisinfectionDeviceImport', entityId: importId, summary: `导入消毒设备文件 ${preview.fileName}：新增 ${createdCount}，跳过 ${preview.skippedCount}，冲突 ${preview.conflictCount}`, after: { sha256: preview.sha256, format: preview.format, rows: preview.rows.length } });
  });
  return { importId, createdCount, skippedCount: preview.skippedCount, conflictCount: preview.conflictCount };
}

export async function listDeviceImports(): Promise<DisinfectionImport[]> {
  return (await db.disinfectionImports.toArray()).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}
