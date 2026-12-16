import * as XLSX from 'xlsx';
import { CLINIC_ID, TENANT_ID, db } from '@/data/db';
import type {
  Encounter, FinanceCategory, FinancePaymentMethod, FinanceTransaction, FollowUp,
  LabOrder, Patient, Receivable, ReceivableItem, User,
} from '@/domain/types';
import { nowIso, todayLocal } from './id';
import { recordAudit } from './audit';
import { requirePermission } from './repository';
import { LEGACY_PRICE_SUPPRESSED_META_KEY } from './technicalPriceRegionService';
import { advancePriceSyncEpochInTransaction } from './officialPriceSyncService';
import type {
  ImportEntity, ImportPreview, ImportRowResult, ImportResult,
} from './importService';

/** 旧门诊系统导出的一个工作表；表头已转换为首行对应的对象。 */
export interface LegacySheet {
  name: string;
  headers: string[];
  rows: Array<Record<string, string>>;
}

export interface LegacyWorkbook {
  sheets: LegacySheet[];
}

export type LegacyKind = 'PATIENT' | 'ENCOUNTER' | 'MEDICAL_RECORD' | 'FINANCE' | 'FOLLOW_UP' | 'LAB_ORDER';

interface LegacyWrite {
  table: string;
  value: Record<string, unknown>;
}

interface LegacyPayload {
  writes: LegacyWrite[];
  users?: Array<{ id: string; name: string }>;
}

type ParsedRow = {
  errors: string[];
  skip?: boolean;
  update?: boolean;
  label: string;
  payload?: LegacyPayload;
};

const KIND_SHEET: Record<LegacyKind, string> = {
  PATIENT: '患者信息',
  ENCOUNTER: '就诊记录',
  MEDICAL_RECORD: '病历记录',
  FINANCE: '收费记录',
  FOLLOW_UP: '回访记录',
  LAB_ORDER: '技加工记录',
};

const KIND_ORDER: LegacyKind[] = ['PATIENT', 'ENCOUNTER', 'MEDICAL_RECORD', 'FOLLOW_UP', 'FINANCE', 'LAB_ORDER'];

export function isLegacyWorkbookFile(fileName: string): boolean {
  return /\.(xlsx|xls)$/i.test(fileName);
}

/** 读取旧系统 Excel；使用格式化文本，避免手机号、病历号被转成科学计数法。 */
export async function readLegacyWorkbook(file: File): Promise<LegacyWorkbook> {
  const workbook = XLSX.read(await file.arrayBuffer(), { type: 'array', cellDates: true });
  const sheets = workbook.SheetNames.map((name) => {
    const worksheet = workbook.Sheets[name];
    const matrix = XLSX.utils.sheet_to_json<unknown[]>(worksheet, {
      header: 1, raw: false, defval: '', blankrows: false, dateNF: 'yyyy-mm-dd hh:mm:ss',
    });
    const nonEmpty = matrix.filter((row) => row.some((cell) => text(cell).trim()));
    if (!nonEmpty.length) return { name, headers: [], rows: [] };
    const headers = nonEmpty[0].map((cell) => text(cell).replace(/^\uFEFF/, '').trim());
    const rows = nonEmpty.slice(1).map((row) => {
      const record: Record<string, string> = {};
      headers.forEach((header, index) => {
        if (header) record[header] = text(row[index]).trim();
      });
      return record;
    });
    return { name, headers, rows };
  });
  return { sheets };
}

export function detectLegacyKind(workbook: LegacyWorkbook): LegacyKind | null {
  const names = new Set(workbook.sheets.map((sheet) => sheet.name));
  if (names.has('收费记录') && names.has('收费记录明细')) return 'FINANCE';
  for (const kind of KIND_ORDER) {
    if (kind === 'FINANCE') continue;
    if (names.has(KIND_SHEET[kind])) return kind;
  }
  const headerSet = new Set(workbook.sheets.flatMap((sheet) => sheet.headers));
  if (headerSet.has('收费单号') && headerSet.has('已支付金额')) return 'FINANCE';
  if (headerSet.has('计划回访时间')) return 'FOLLOW_UP';
  if (headerSet.has('加工单位') && headerSet.has('加工内容')) return 'LAB_ORDER';
  if (headerSet.has('主诉') && headerSet.has('治疗方案')) return 'MEDICAL_RECORD';
  if (headerSet.has('预约开始时间')) return 'ENCOUNTER';
  if (headerSet.has('生日') && headerSet.has('患者姓名')) return 'PATIENT';
  return null;
}

export function legacyKindForEntity(entity: ImportEntity): LegacyKind | null {
  return entity in KIND_SHEET ? entity as LegacyKind : null;
}

function text(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    const p = (n: number) => String(n).padStart(2, '0');
    return `${value.getFullYear()}-${p(value.getMonth() + 1)}-${p(value.getDate())} ${p(value.getHours())}:${p(value.getMinutes())}:${p(value.getSeconds())}`;
  }
  return String(value);
}

function value(row: Record<string, string>, ...names: string[]): string {
  let first = '';
  for (const name of names) {
    if (row[name] !== undefined && !first) first = row[name];
    if (row[name]?.trim()) return row[name];
    const found = Object.keys(row).find((key) => key.replace(/\s/g, '') === name.replace(/\s/g, ''));
    if (found && row[found]?.trim()) return row[found];
  }
  return first;
}

function p(n: number): string { return String(n).padStart(2, '0'); }

function dateParts(raw: string): { date: string; clock: string } | null {
  const match = raw.trim().match(/^(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})日?(?:[ T]+(\d{1,2}):(\d{1,2})(?::(\d{1,2}))?)?/);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = `${year}-${p(month)}-${p(day)}`;
  const test = new Date(`${date}T12:00:00`);
  if (test.getFullYear() !== year || test.getMonth() + 1 !== month || test.getDate() !== day) return null;
  return { date, clock: `${p(Number(match[4] ?? 9))}:${p(Number(match[5] ?? 0))}:${p(Number(match[6] ?? 0))}` };
}

/** 源时间是门诊本地时间；转成 ISO 后仍由现有页面按本地时区显示。 */
function isoTime(raw: string, fallback?: string): string | undefined {
  const parsed = dateParts(raw);
  if (!parsed) return fallback;
  const date = new Date(`${parsed.date}T${parsed.clock}`);
  return Number.isNaN(date.getTime()) ? fallback : date.toISOString();
}

function localDateTime(raw: string, defaultHour = 9): string | undefined {
  const parsed = dateParts(raw);
  if (!parsed) return undefined;
  const [hour, minute] = parsed.clock.split(':');
  return `${parsed.date}T${p(Number(raw.match(/[:\sT](\d{1,2}):\d{2}/)?.[1] ?? defaultHour))}:${minute}`;
}

function dateOnly(raw: string): string | undefined {
  return dateParts(raw)?.date;
}

function fen(raw: string): number {
  const clean = raw.replace(/[,，¥￥\s]/g, '');
  const amount = Number(clean || 0);
  return Number.isFinite(amount) ? Math.round(amount * 100) : 0;
}

function hash(input: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < input.length; i += 1) {
    const code = input.charCodeAt(i);
    h1 = Math.imul(h1 ^ code, 0x01000193);
    h2 = Math.imul(h2 ^ code, 0x85ebca6b);
  }
  return `${(h1 >>> 0).toString(36)}${(h2 >>> 0).toString(36)}`;
}

function entityId(kind: string, key: string): string {
  return `legacy_${kind}_${hash(key)}`;
}

function now(): string { return nowIso(); }

function baseFor(id: string, createdAt?: string) {
  const timestamp = now();
  return {
    id, tenantId: TENANT_ID, clinicId: CLINIC_ID,
    createdAt: createdAt || timestamp, updatedAt: timestamp, syncVersion: 1,
  };
}

function stamp<T>(value: T, existing: { createdAt: string; syncVersion: number } | undefined, createdAt?: string): T {
  const timestamp = now();
  return {
    ...value,
    createdAt: existing?.createdAt || createdAt || timestamp,
    updatedAt: timestamp,
    syncVersion: existing ? existing.syncVersion + 1 : 1,
  } as T;
}

function sameHash(existing: { sourceHash?: string } | undefined, sourceHash: string): boolean {
  return existing?.sourceHash === sourceHash;
}

function sourceMeta(kind: string, sourceKey: string, sourceHash: string) {
  return { sourceKey: `${kind}:${sourceKey}`, sourceHash };
}

function splitTags(raw: string): string[] {
  return raw.split(/[|｜;；]/).map((item) => item.trim()).filter(Boolean);
}

function gender(raw: string): Patient['gender'] {
  if (raw.includes('男')) return 'MALE';
  if (raw.includes('女')) return 'FEMALE';
  return 'UNKNOWN';
}

interface ImportContext {
  actorId: string;
  patients: Map<string, Patient>;
  users: Map<string, User>;
  encounters: Encounter[];
  followUps: FollowUp[];
  receivables: Receivable[];
  labs: LabOrder[];
}

async function createContext(actorId: string): Promise<ImportContext> {
  const [patients, users, encounters, followUps, receivables, labs] = await Promise.all([
    db.patients.toArray(), db.users.toArray(), db.encounters.toArray(),
    db.followUps.toArray(), db.receivables.toArray(), db.labOrders.toArray(),
  ]);
  return {
    actorId,
    patients: new Map(patients.map((patient) => [patient.chartNo.trim().toLowerCase(), patient])),
    users: new Map(users.map((user) => [user.name.trim(), user])),
    encounters, followUps, receivables, labs,
  };
}

function patientOf(context: ImportContext, chartNo: string): Patient | undefined {
  return context.patients.get(chartNo.trim().toLowerCase());
}

function userId(context: ImportContext, name: string | undefined, users: Array<{ id: string; name: string }>): string | undefined {
  const clean = (name ?? '').trim();
  if (!clean || ['未指定医生', '护士', '前台', '天津河西牙世佳口腔诊所', '牙世佳'].includes(clean)) return undefined;
  const existing = context.users.get(clean);
  if (existing) return existing.id;
  const id = entityId('user', clean);
  if (!users.some((user) => user.id === id)) users.push({ id, name: clean });
  return id;
}

function resultRow(line: number, parsed: ParsedRow): ImportRowResult {
  const status = parsed.errors.length ? 'ERROR' : parsed.skip ? 'SKIP' : parsed.update ? 'UPDATE' : 'NEW';
  return {
    line, label: parsed.label, status,
    messages: parsed.errors.length ? parsed.errors : parsed.skip ? ['与已导入记录一致，跳过。'] : parsed.update ? ['源记录有更新，将同步。'] : [],
    payload: parsed.payload,
  };
}

function sheetFor(workbook: LegacyWorkbook, kind: LegacyKind): LegacySheet | undefined {
  if (kind === 'FINANCE') return workbook.sheets.find((sheet) => sheet.name === '收费记录') ?? workbook.sheets.find((sheet) => sheet.headers.includes('收费单号'));
  return workbook.sheets.find((sheet) => sheet.name === KIND_SHEET[kind])
    ?? workbook.sheets.find((sheet) => sheet.headers.includes('病历号'));
}

function followUpGroupKey(raw: Record<string, string>): string {
  return [value(raw, '病历号').trim(), value(raw, '计划回访时间'), value(raw, '回访类型')].join('|');
}

/** 同一计划回访可能因源系统重复创建而出现多行；合并业务内容，避免逐行覆盖。 */
function mergeFollowUpRows(rows: Array<Record<string, string>>): Record<string, string> {
  const merged: Record<string, string> = {};
  const keys = new Set(rows.flatMap((row) => Object.keys(row)));
  for (const key of keys) {
    const values = [...new Set(rows.map((row) => value(row, key).trim()).filter(Boolean))];
    if (!values.length) continue;
    if (key === '回访内容' || key === '沟通方式' || key === '计划回访人') {
      merged[key] = values.join('；');
    } else if (key === '回访结果') {
      merged[key] = values.sort((a, b) => b.length - a.length)[0];
    } else if (key === '实际回访时间') {
      merged[key] = values.sort((a, b) => {
        const left = Date.parse(localDateTime(a) ?? a);
        const right = Date.parse(localDateTime(b) ?? b);
        return right - left;
      })[0];
    } else if (key === '创建时间') {
      merged[key] = values.sort((a, b) => a.localeCompare(b))[0];
    } else {
      merged[key] = values[0];
    }
  }
  if (rows.some((row) => {
    const status = value(row, '回访状态');
    return status.includes('已回访') || status === '完成' || !!value(row, '实际回访时间') || !!value(row, '回访结果');
  })) merged['回访状态'] = '已回访';
  return merged;
}

export async function analyzeLegacyImport(
  entity: ImportEntity, workbook: LegacyWorkbook, fileName: string, actorId = 'user-admin',
): Promise<ImportPreview> {
  const kind = legacyKindForEntity(entity);
  if (!kind) return { entity, fileName, headerErrors: ['不支持的历史 Excel 类型。'], rows: [] };
  const sheet = sheetFor(workbook, kind);
  if (!sheet?.rows.length) return { entity, fileName, headerErrors: [`未找到「${KIND_SHEET[kind]}」工作表或没有数据行。`], rows: [] };
  const context = await createContext(actorId);
  const rows: ImportRowResult[] = [];
  const claimedMedical = new Set<string>();
  const medicalCounts = new Map<string, number>();
  const medicalSeen = new Map<string, number>();
  const followUpGroups = new Map<string, Array<Record<string, string>>>();
  const followUpHandled = new Set<string>();
  if (kind === 'FOLLOW_UP') {
    for (const raw of sheet.rows) {
      const key = followUpGroupKey(raw);
      followUpGroups.set(key, [...(followUpGroups.get(key) ?? []), raw]);
    }
  }
  if (kind === 'MEDICAL_RECORD') {
    for (const raw of sheet.rows) {
      const key = `${value(raw, '病历号')}|${value(raw, '就诊时间')}`;
      medicalCounts.set(key, (medicalCounts.get(key) ?? 0) + 1);
    }
  }
  for (let index = 0; index < sheet.rows.length; index += 1) {
    const raw = sheet.rows[index];
    let parsed: ParsedRow;
    if (kind === 'PATIENT') parsed = parsePatient(raw, context);
    else if (kind === 'ENCOUNTER') parsed = parseEncounter(raw, context);
    else if (kind === 'MEDICAL_RECORD') {
      const groupKey = `${value(raw, '病历号')}|${value(raw, '就诊时间')}`;
      const ordinal = (medicalSeen.get(groupKey) ?? 0) + 1;
      medicalSeen.set(groupKey, ordinal);
      parsed = parseMedical(raw, context, claimedMedical, (medicalCounts.get(groupKey) ?? 1) > 1 ? ordinal : undefined);
    }
    else if (kind === 'FOLLOW_UP') {
      const groupKey = followUpGroupKey(raw);
      if (followUpHandled.has(groupKey)) {
        parsed = { errors: [], skip: true, label: `${value(raw, '患者姓名') || value(raw, '病历号')} · ${value(raw, '计划回访时间')}（重复回访已合并）` };
      } else {
        followUpHandled.add(groupKey);
        parsed = parseFollowUp(mergeFollowUpRows(followUpGroups.get(groupKey) ?? [raw]), context);
      }
    }
    else if (kind === 'FINANCE') parsed = parseFinance(raw, workbook, context);    else parsed = parseLab(raw, context);
    rows.push(resultRow(index + 2, parsed));
  }
  return {
    entity, fileName, headerErrors: [], rows,
    legacy: { kind, sheetName: sheet.name, detailRows: kind === 'FINANCE' ? workbook.sheets.find((s) => s.name === '收费记录明细')?.rows.length ?? 0 : undefined },
  } as ImportPreview;
}

function parsePatient(raw: Record<string, string>, context: ImportContext): ParsedRow {
  const chartNo = value(raw, '病历号', '门诊编号').trim();
  const name = value(raw, '患者姓名', '姓名').trim();
  const label = `${name || '未填姓名'}（${chartNo || '无病历号'}）`;
  if (!chartNo) return { errors: ['缺少病历号。'], label };
  if (!name) return { errors: ['缺少患者姓名。'], label };
  const existing = patientOf(context, chartNo);
  const sourceKey = chartNo;
  const sourceHash = hash(`patient-v2:${JSON.stringify(raw)}`);
  if (sameHash(existing, sourceHash)) return { errors: [], skip: true, label };
  const users: Array<{ id: string; name: string }> = [];
  const createdAt = isoTime(value(raw, '创建时间'));
  const primaryDentistId = userId(context, value(raw, '主治医生'), users);
  const presentHistory = value(raw, '现病史');
  const pastHistory = value(raw, '既往史');
  const medicalHistory = [presentHistory ? `现病史：${presentHistory}` : '', pastHistory ? `既往史：${pastHistory}` : ''].filter(Boolean).join('\n') || undefined;
  const patient: Patient = stamp({
    ...baseFor(existing?.id ?? entityId('patient', chartNo), existing?.createdAt || createdAt),
    chartNo, name, gender: gender(value(raw, '性别')),
    birthDate: dateOnly(value(raw, '生日')),
    phone: value(raw, '手机号') || undefined,
    phoneRelation: value(raw, '手机号所属人') || undefined,
    secondaryPhone: value(raw, '备用手机号') || undefined,
    sourceChannel: value(raw, '患者来源') || undefined,
    occupation: value(raw, '职业') || undefined,
    address: value(raw, '地址') || undefined,
    allergies: value(raw, '过敏史') || undefined,
    medicalHistory,
    notes: value(raw, '备注') || undefined,
    tags: splitTags(value(raw, '患者标签')),
    status: existing?.status ?? 'ACTIVE',
    primaryDentistId,
    lastVisitAt: isoTime(value(raw, '上次就诊时间'), existing?.lastVisitAt),
    createdBy: existing?.createdBy,
    source: '历史系统导入', sourcePatientId: chartNo,
    ...sourceMeta('patient', sourceKey, sourceHash),
  }, existing, createdAt);
  context.patients.set(chartNo.toLowerCase(), patient);
  return { errors: [], update: !!existing, label, payload: { writes: [{ table: 'patients', value: patient as unknown as Record<string, unknown> }], users } };
}

function encounterStatus(raw: Record<string, string>): Encounter['status'] {
  const appointment = value(raw, '预约状态');
  const visit = value(raw, '就诊状态');
  const all = `${appointment}/${visit}`;
  if (all.includes('取消')) return 'CANCELLED';
  if (all.includes('治疗中')) return 'IN_PROGRESS';
  if (all.includes('已到院') || all.includes('已挂号')) return 'ARRIVED';
  if (['已离店', '治疗完成', '已完成', '待收费'].some((term) => all.includes(term))) return 'COMPLETED';
  const appointmentDay = dateOnly(value(raw, '预约开始时间', '预约日期'));
  if (appointmentDay && appointmentDay >= todayLocal()) return 'BOOKED';
  if (all.includes('预约未到')) return 'CANCELLED';
  return 'BOOKED';
}

function parseEncounter(raw: Record<string, string>, context: ImportContext): ParsedRow {
  const chartNo = value(raw, '病历号').trim();
  const patient = patientOf(context, chartNo);
  const startRaw = value(raw, '预约开始时间', '预约日期', '就诊时间');
  const scheduledAt = isoTime(startRaw);
  const label = `${value(raw, '患者姓名') || patient?.name || chartNo} · ${startRaw}`;
  if (!patient) return { errors: ['未找到病历号对应的患者。'], label };
  if (!scheduledAt) return { errors: ['预约开始时间无法识别。'], label };
  const sourceKey = [chartNo, startRaw, value(raw, '预约结束时间'), value(raw, '创建时间')].join('|');
  const id = entityId('encounter', sourceKey);
  const existing = context.encounters.find((item) => item.id === id || item.sourceKey === `encounter:${sourceKey}`);
  const sourceHash = hash(JSON.stringify(raw));
  if (sameHash(existing, sourceHash)) return { errors: [], skip: true, label };
  const users: Array<{ id: string; name: string }> = [];
  const dentistId = userId(context, value(raw, '医生'), users) ?? existing?.dentistId ?? context.actorId;
  const nurseId = userId(context, value(raw, '护士'), users);
  const end = isoTime(value(raw, '预约结束时间'));
  let durationMinutes = existing?.durationMinutes ?? 30;
  if (end) {
    const minutes = Math.round((new Date(end).getTime() - new Date(scheduledAt).getTime()) / 60000);
    if (minutes >= 5 && minutes <= 480) durationMinutes = minutes;
  }
  const status = encounterStatus(raw);
  const note = value(raw, '备注');
  const missed = value(raw, '就诊状态').includes('预约未到');
  const createdAt = isoTime(value(raw, '创建时间'));
  const encounter: Encounter = stamp({
    ...baseFor(existing?.id ?? id, existing?.createdAt || createdAt),
    patientId: patient.id, dentistId, nurseId: nurseId ?? existing?.nurseId,
    scheduledAt, durationMinutes,
    status, visitType: value(raw, '就诊类型').includes('初诊') ? 'NEW' : 'FOLLOW_UP',
    registeredAt: isoTime(value(raw, '挂号时间'), existing?.registeredAt),
    completedAt: status === 'COMPLETED' ? existing?.completedAt : undefined,
    treatmentTags: splitTags(value(raw, '预约项目')),
    notes: missed ? `预约未到${note ? `；${note}` : ''}` : (note || existing?.notes),
    chiefComplaint: existing?.chiefComplaint,
    presentIllness: existing?.presentIllness,
    pastHistory: existing?.pastHistory,
    allergies: existing?.allergies,
    oralExam: existing?.oralExam,
    auxiliaryExam: existing?.auxiliaryExam,
    diagnosis: existing?.diagnosis,
    treatmentPlan: existing?.treatmentPlan,
    treatment: existing?.treatment,
    orders: existing?.orders,
    recordWrittenAt: existing?.recordWrittenAt,
    recordHasContent: existing?.recordHasContent,
    ...(existing?.sourceKey ? {} : sourceMeta('encounter', sourceKey, sourceHash)),
  }, existing, createdAt);
  if (!existing?.sourceKey) Object.assign(encounter, sourceMeta('encounter', sourceKey, sourceHash));
  if (existing) {
    const index = context.encounters.findIndex((item) => item.id === existing.id);
    if (index >= 0) context.encounters[index] = encounter;
  } else context.encounters.push(encounter);
  return { errors: [], update: !!existing, label, payload: { writes: [{ table: 'encounters', value: encounter as unknown as Record<string, unknown> }], users } };
}

const CLINICAL_KEYS = ['chiefComplaint', 'presentIllness', 'pastHistory', 'allergies', 'oralExam', 'auxiliaryExam', 'diagnosis', 'treatmentPlan', 'treatment', 'orders', 'notes'] as const;

function parseMedical(raw: Record<string, string>, context: ImportContext, claimed?: Set<string>, ordinal?: number): ParsedRow {
  const chartNo = value(raw, '病历号').trim();
  const patient = patientOf(context, chartNo);
  const visitRaw = value(raw, '就诊时间');
  const scheduledAt = isoTime(visitRaw);
  const label = `${value(raw, '患者姓名') || patient?.name || chartNo} · ${visitRaw}`;
  if (!patient) return { errors: ['未找到病历号对应的患者。'], label };
  if (!scheduledAt) return { errors: ['就诊时间无法识别。'], label };
  const sourceKey = [chartNo, visitRaw, ordinal ? `#${ordinal}` : ''].join('|');
  const sourceHash = hash(JSON.stringify(raw));
  const users: Array<{ id: string; name: string }> = [];
  const dentistId = userId(context, value(raw, '医生'), users) ?? context.actorId;
  const nurseId = userId(context, value(raw, '护士'), users);
  const samePatient = context.encounters.filter((item) => item.patientId === patient.id && !item.deletedAt);
  const ownId = entityId('medical', sourceKey);
  const own = samePatient.find((item) => item.id === ownId || item.medicalSourceKey === `medical:${sourceKey}`);
  const exact = samePatient.find((item) => item.scheduledAt === scheduledAt && !claimed?.has(item.id)
    && !item.medicalSourceKey && !item.recordWrittenAt && !CLINICAL_KEYS.some((key) => item[key]?.trim()));
  const day = dateOnly(visitRaw);
  const available = samePatient.filter((item) => dateOnly(item.scheduledAt) === day && !claimed?.has(item.id)
    && !item.medicalSourceKey && !item.recordWrittenAt && !CLINICAL_KEYS.some((key) => item[key]?.trim()));
  available.sort((a, b) => Math.abs(new Date(a.scheduledAt).getTime() - new Date(scheduledAt).getTime()) - Math.abs(new Date(b.scheduledAt).getTime() - new Date(scheduledAt).getTime()));
  const existing = own ?? exact ?? available[0];
  const clinical = {
    chiefComplaint: value(raw, '主诉') || undefined,
    presentIllness: value(raw, '现病史') || undefined,
    pastHistory: value(raw, '既往史') || undefined,
    allergies: value(raw, '过敏史') || undefined,
    oralExam: value(raw, '口腔检查') || undefined,
    auxiliaryExam: value(raw, '辅助检查') || undefined,
    diagnosis: value(raw, '诊断') || undefined,
    treatmentPlan: value(raw, '治疗方案') || undefined,
    treatment: value(raw, '处置') || undefined,
    orders: value(raw, '医嘱') || undefined,
    notes: value(raw, '备注') || undefined,
  };
  if (existing && existing.medicalSourceHash === sourceHash && CLINICAL_KEYS.every((key) => (existing[key] ?? '') === (clinical[key] ?? ''))) {
    claimed?.add(existing.id);
    return { errors: [], skip: true, label };
  }
  const createdAt = isoTime(value(raw, '创建时间'));
  const hasContent = Object.values(clinical).some((item) => item?.trim());
  const encounter: Encounter = stamp({
    ...baseFor(existing?.id ?? ownId, existing?.createdAt || createdAt),
    patientId: patient.id,
    dentistId: existing?.dentistId ?? dentistId,
    nurseId: existing?.nurseId ?? nurseId,
    scheduledAt: existing?.scheduledAt ?? scheduledAt,
    durationMinutes: existing?.durationMinutes ?? 30,
    status: existing?.status ?? 'COMPLETED',
    visitType: existing?.visitType ?? (value(raw, '就诊类型').includes('初诊') ? 'NEW' : 'FOLLOW_UP'),
    registeredAt: existing?.registeredAt,
    completedAt: existing?.completedAt,
    treatmentTags: existing?.treatmentTags,
    ...clinical,
    recordWrittenAt: existing?.recordWrittenAt ?? createdAt ?? now(),
    recordHasContent: hasContent,
    medicalSourceKey: `medical:${sourceKey}`, medicalSourceHash: sourceHash,
    ...(existing ? {} : sourceMeta('medical', sourceKey, sourceHash)),
  }, existing, createdAt);
  if (claimed && encounter.id) claimed.add(encounter.id);
  if (existing) {
    const index = context.encounters.findIndex((item) => item.id === existing!.id);
    if (index >= 0) context.encounters[index] = encounter;
  } else context.encounters.push(encounter);
  return { errors: [], update: !!existing, label, payload: { writes: [{ table: 'encounters', value: encounter as unknown as Record<string, unknown> }], users } };
}

function followUpType(raw: string): FollowUp['type'] {
  if (raw.includes('术后')) return 'POST_OP';
  if (raw.includes('牙周')) return 'PERIODONTAL';
  if (raw.includes('报告')) return 'REPORT';
  if (raw.includes('资料')) return 'MATERIAL';
  return 'VISIT';
}

function parseFollowUp(raw: Record<string, string>, context: ImportContext): ParsedRow {
  const chartNo = value(raw, '病历号').trim();
  const patient = patientOf(context, chartNo);
  const dueRaw = value(raw, '计划回访时间');
  const dueDate = localDateTime(dueRaw);
  const label = `${value(raw, '患者姓名') || patient?.name || chartNo} · ${dueRaw}`;
  if (!patient) return { errors: ['未找到病历号对应的患者。'], label };
  if (!dueDate) return { errors: ['计划回访时间无法识别。'], label };
  const sourceKey = [chartNo, dueRaw, value(raw, '回访类型')].join('|');
  const id = entityId('follow', sourceKey);
  const existing = context.followUps.find((item) => item.id === id || item.sourceKey === `follow:${sourceKey}`);
  const sourceHash = hash(JSON.stringify(raw));
  if (sameHash(existing, sourceHash)) return { errors: [], skip: true, label };
  const statusRaw = value(raw, '回访状态');
  const actualRaw = value(raw, '实际回访时间');
  const resultRaw = value(raw, '回访结果');
  const content = value(raw, '回访内容');
  const done = statusRaw.includes('已回访') || statusRaw === '完成' || !!actualRaw || !!resultRaw;
  const users: Array<{ id: string; name: string }> = [];
  const completedById = userId(context, value(raw, '实际回访人'), users);
  const assigneeId = userId(context, value(raw, '计划回访人'), users);
  const result = resultRaw || content || '原系统标记为已回访，未填写具体结果。';
  const encounter = context.encounters.find((item) => item.patientId === patient.id && dateOnly(item.scheduledAt) === dateOnly(value(raw, '就诊时间')));
  const followUp: FollowUp = stamp({
    ...baseFor(existing?.id ?? id, existing?.createdAt || isoTime(value(raw, '创建时间'))),
    patientId: patient.id, encounterId: existing?.encounterId ?? encounter?.id,
    type: followUpType(value(raw, '回访类型')),
    dueDate, assigneeId: assigneeId ?? existing?.assigneeId,
    note: [content ? `回访内容：${content}` : '', value(raw, '沟通方式') ? `沟通方式：${value(raw, '沟通方式')}` : '', value(raw, '计划回访人') ? `原计划人：${value(raw, '计划回访人')}` : ''].filter(Boolean).join('；') || existing?.note,
    status: done ? 'DONE' : existing?.status ?? 'PENDING',
    result: done ? result : existing?.result,
    completedAt: done ? isoTime(actualRaw, existing?.completedAt) : existing?.completedAt,
    completedById: done ? completedById ?? existing?.completedById : existing?.completedById,
    ...sourceMeta('follow', sourceKey, sourceHash),
  }, existing);
  if (existing) {
    const businessFields = ['patientId', 'encounterId', 'type', 'dueDate', 'assigneeId', 'note', 'status', 'result', 'completedAt', 'completedById'] as const;
    if (businessFields.every((field) => (followUp[field] ?? '') === (existing[field] ?? ''))) {
      return { errors: [], skip: true, label };
    }
  }
  return { errors: [], update: !!existing, label, payload: { writes: [{ table: 'followUps', value: followUp as unknown as Record<string, unknown> }], users } };
}

function financeCategory(details: Array<Record<string, string>>): FinanceCategory {
  const text = details.map((row) => `${value(row, '项目分类')}${value(row, '项目名称')}`).join('');
  if (/放射|影像|检查/.test(text)) return 'EXAM';
  if (/牙周|洁牙/.test(text)) return 'HYGIENE';
  if (/西药|药品|耗材/.test(text)) return 'MEDICINE';
  return 'TREATMENT';
}

function paymentMethod(raw: string): FinancePaymentMethod {
  if (raw.includes('现金')) return 'CASH';
  if (raw.includes('微信')) return 'WECHAT';
  if (raw.includes('支付宝')) return 'ALIPAY';
  if (raw.includes('银行') || raw.includes('转账')) return 'BANK_TRANSFER';
  if (raw.includes('刷卡') || raw.includes('银行卡')) return 'BANK_CARD';
  return 'OTHER';
}

function allocate(amounts: number[], total: number): number[] {
  if (!amounts.length) return [];
  const sum = amounts.reduce((a, b) => a + b, 0);
  if (sum <= 0) {
    const each = Math.floor(total / amounts.length);
    const result = amounts.map(() => each);
    for (let i = 0; i < total - each * amounts.length; i += 1) result[i % result.length] += 1;
    return result;
  }
  const result = amounts.map((amount) => Math.floor(total * amount / sum));
  let left = total - result.reduce((a, b) => a + b, 0);
  const order = amounts.map((amount, index) => ({ index, rest: total * amount / sum - result[index] })).sort((a, b) => b.rest - a.rest);
  for (let i = 0; i < left; i += 1) result[order[i % order.length].index] += 1;
  left = 0;
  return result;
}

function parseFinance(raw: Record<string, string>, workbook: LegacyWorkbook, context: ImportContext): ParsedRow {
  const billNo = value(raw, '收费单号').trim();
  const chartNo = value(raw, '病历号').trim();
  const patient = patientOf(context, chartNo);
  const label = `${value(raw, '患者姓名') || chartNo || '无患者'} · ${billNo}`;
  if (!billNo) return { errors: ['缺少收费单号。'], label };
  if (chartNo && !patient) return { errors: ['未找到病历号对应的患者。'], label };
  const detailSheet = workbook.sheets.find((sheet) => sheet.name === '收费记录明细');
  const details = detailSheet?.rows.filter((row) => value(row, '收费单号') === billNo) ?? [];
  const existing = context.receivables.find((item) => item.billNo === billNo || item.sourceKey === `finance:${billNo}`);
  const sourceHash = hash(JSON.stringify({ raw, details }));
  if (sameHash(existing, sourceHash)) return { errors: [], skip: true, label };
  const statusRaw = value(raw, '状态');
  const voided = statusRaw.includes('作废');
  const gross = fen(value(raw, '应收金额'));
  const net = fen(value(raw, '实收金额'));
  const paid = fen(value(raw, '已支付金额'));
  const due = fen(value(raw, '欠费金额'));
  const relief = fen(value(raw, '减免金额'));
  const refund = fen(value(raw, '退费金额'));
  const total = net || paid + due;
  const issuedDate = dateOnly(value(raw, '开单时间')) ?? dateOnly(value(raw, '收费时间')) ?? todayLocal();
  const paidAt = isoTime(value(raw, '收费时间'));
  const encounter = patient ? context.encounters.find((item) => item.patientId === patient.id && dateOnly(item.scheduledAt) === issuedDate) : undefined;
  const dentistId = encounter?.dentistId || context.actorId;
  const originalAmounts = details.map((line) => fen(value(line, '应收')) || fen(value(line, '实收金额')) || fen(value(line, '单价')));
  const netAmounts = allocate(originalAmounts, total);
  const receivedAmounts = allocate(netAmounts, Math.min(paid, total));
  const items: ReceivableItem[] = details.map((line, index) => ({
    id: `legacy-item-${index + 1}`,
    name: value(line, '项目名称') || '历史收费项目',
    category: value(line, '项目分类') || '未分类',
    code: value(line, '项目编码') || undefined,
    dentistId: undefined,
    unit: value(line, '单位') || undefined,
    quantity: Number(value(line, '数量') || 1) || 1,
    unitPriceFen: fen(value(line, '单价')),
    amountFen: netAmounts[index] ?? 0,
    receivedFen: receivedAmounts[index] ?? 0,
  }));
  if (!items.length) items.push({ id: 'legacy-item-1', name: '历史收费', category: '未分类', quantity: 1, unitPriceFen: total, amountFen: total, receivedFen: Math.min(paid, total) });
  const discount = Math.max(0, gross - total);
  const unknownPatientId = 'legacy-walk-in-patient';
  const receivable: Receivable = stamp({
    ...baseFor(existing?.id ?? entityId('receivable', billNo), existing?.createdAt || isoTime(value(raw, '创建时间'))),
    billNo, patientId: patient?.id ?? existing?.patientId ?? unknownPatientId,
    encounterId: encounter?.id ?? existing?.encounterId,
    dentistId, issuedAt: issuedDate,
    items, totalFen: total, receivedFen: paid,
    originalFen: gross || total, discountFen: discount,
    status: voided ? 'VOID' : due > 0 || (statusRaw !== '完结' && paid < total) ? 'PARTIAL' : total > 0 && paid <= 0 && statusRaw !== '完结' ? 'OPEN' : 'PAID',
    note: [
      `原系统状态：${statusRaw || '未填写'}`,
      `已支付 ${(paid / 100).toFixed(2)} 元；欠费 ${(due / 100).toFixed(2)} 元；退费 ${(refund / 100).toFixed(2)} 元；减免 ${(relief / 100).toFixed(2)} 元`,
      value(raw, '收费人姓名') ? `原收费人：${value(raw, '收费人姓名')}` : '',
      value(raw, '备注'),
    ].filter(Boolean).join('；'),
    openedAt: isoTime(value(raw, '开单时间'), existing?.openedAt),
    paidAt: paid > 0 && due === 0 ? paidAt : undefined,
    ...sourceMeta('finance', billNo, sourceHash),
  }, existing, isoTime(value(raw, '创建时间')));
  const transactionId = entityId('finance', billNo);
  const transaction: FinanceTransaction | undefined = paid > 0 ? {
    ...baseFor(transactionId, isoTime(value(raw, '收费时间'))),
    transactionNo: billNo,
    type: 'INCOME', category: financeCategory(details), amountFen: paid,
    occurredAt: dateOnly(value(raw, '收费时间')) ?? issuedDate,
    paymentMethod: paymentMethod(value(raw, '支付类型')),
    summary: `历史收费 ${billNo}${details[0] ? ` · ${value(details[0], '项目名称')}` : ''}`,
    patientId: patient?.id, referenceNo: billNo, receivableId: receivable.id,
    note: `原系统实收（已支付）金额；收费人：${value(raw, '收费人姓名') || '未填写'}`,
    status: voided ? 'VOID' : 'ACTIVE', recordedBy: context.actorId,
    voidedAt: voided ? paidAt : undefined, voidReason: voided ? `原系统作废${value(raw, '备注') ? `：${value(raw, '备注')}` : ''}` : undefined,
    ...sourceMeta('finance-payment', billNo, sourceHash),
  } : undefined;
  const refundTransaction: FinanceTransaction | undefined = refund > 0 ? {
    ...baseFor(entityId('refund', billNo), paidAt),
    transactionNo: `REFUND-${billNo}`, type: 'EXPENSE', category: 'REFUND', amountFen: refund,
    occurredAt: dateOnly(value(raw, '收费时间')) ?? issuedDate, paymentMethod: paymentMethod(value(raw, '支付类型')),
    summary: `历史退费 ${billNo}`, patientId: patient?.id, referenceNo: billNo, receivableId: receivable.id,
    status: voided ? 'VOID' : 'ACTIVE', recordedBy: context.actorId,
    ...sourceMeta('finance-refund', billNo, sourceHash),
  } : undefined;
  const writes: LegacyWrite[] = [];
  if (!patient && !existing?.patientId) {
    const walkIn: Patient = {
      ...baseFor(unknownPatientId, isoTime(value(raw, '创建时间'))),
      chartNo: 'LEGACY-WALK-IN', name: '历史散客（无病历号）', gender: 'UNKNOWN',
      tags: ['历史导入'], status: 'ACTIVE', source: '历史系统导入', sourcePatientId: '',
    };
    writes.push({ table: 'patients', value: walkIn as unknown as Record<string, unknown> });
  }
  writes.push({ table: 'receivables', value: receivable as unknown as Record<string, unknown> });
  if (transaction) writes.push({ table: 'financeTransactions', value: transaction as unknown as Record<string, unknown> });
  if (refundTransaction) writes.push({ table: 'financeTransactions', value: refundTransaction as unknown as Record<string, unknown> });
  return { errors: [], update: !!existing, label, payload: { writes } };
}

function parseLab(raw: Record<string, string>, context: ImportContext): ParsedRow {
  const chartNo = value(raw, '病历号').trim();
  const patient = patientOf(context, chartNo);
  const visitRaw = value(raw, '就诊时间');
  const label = `${value(raw, '患者姓名') || patient?.name || chartNo} · ${visitRaw}`;
  if (!patient) return { errors: ['未找到病历号对应的患者。'], label };
  const sourceKey = [chartNo, visitRaw, value(raw, '订单编号'), value(raw, '创建时间')].join('|');
  const orderNo = value(raw, '订单编号') || `LEGACY-${entityId('lab-no', sourceKey).slice(-10).toUpperCase()}`;
  const existing = context.labs.find((item) => item.orderNo === orderNo || item.sourceKey === `lab:${sourceKey}`);
  const sourceHash = hash(JSON.stringify(raw));
  if (sameHash(existing, sourceHash)) return { errors: [], skip: true, label };
  const users: Array<{ id: string; name: string }> = [];
  const content = value(raw, '加工内容');
  const itemName = content.match(/加工项目[:：]\s*([^,，;；]+)/)?.[1]?.trim() || content.slice(0, 80) || '历史加工项目';
  const shade = content.match(/色号[:：]\s*([^,，;；]*)/)?.[1]?.trim();
  const quantity = Math.max(1, Math.round(Number(value(raw, '总数量')) || 1));
  const orderStatus = value(raw, '订单状态');
  const status: LabOrder['status'] = orderStatus.includes('取消') ? 'CANCELLED'
    : orderStatus.includes('完成') ? 'COMPLETED'
      : value(raw, '收件时间') ? 'READY_FOR_TRY_IN'
        : value(raw, '送件时间') ? 'SENT' : 'DRAFT';
  const visitAt = isoTime(visitRaw);
  const encounter = context.encounters.find((item) => item.patientId === patient.id && item.scheduledAt === visitAt)
    ?? context.encounters.find((item) => item.patientId === patient.id && dateOnly(item.scheduledAt) === dateOnly(visitRaw));
  const labName = value(raw, '加工单位') || '未填写加工厂';
  const note = [
    value(raw, '加工费') ? `原加工费：${value(raw, '加工费')} 元` : '',
    value(raw, '结算状态') ? `结算状态：${value(raw, '结算状态')}` : '',
    value(raw, '取件人') ? `取件人：${value(raw, '取件人')}` : '',
    value(raw, '备注'),
  ].filter(Boolean).join('；');
  const order: LabOrder = stamp({
    ...baseFor(existing?.id ?? entityId('lab', sourceKey), existing?.createdAt || isoTime(value(raw, '创建时间'))),
    orderNo, patientId: patient.id, encounterId: encounter?.id,
    dentistId: userId(context, value(raw, '医生姓名'), users) ?? encounter?.dentistId,
    labName, category: '其他加工', itemName, shade, quantity, status,
    sentAt: isoTime(value(raw, '送件时间'), existing?.sentAt),
    receivedAt: isoTime(value(raw, '收件时间'), existing?.receivedAt),
    completedAt: status === 'COMPLETED' ? isoTime(value(raw, '收件时间')) ?? existing?.completedAt : undefined,
    note: note || existing?.note,
    ...sourceMeta('lab', sourceKey, sourceHash),
  }, existing);
  return {
    errors: [], update: !!existing, label,
    payload: { writes: [{ table: 'labOrders', value: order as unknown as Record<string, unknown> }], users },
  };
}

export async function commitLegacyImport(preview: ImportPreview, actorId: string): Promise<ImportResult> {
  await requirePermission(actorId, 'action.dataManage', '当前员工没有批量导入历史数据权限。');
  const result: ImportResult = { created: 0, updated: 0, skipped: 0, failed: [] };
  const writes = new Map<string, Map<string, Record<string, unknown>>>();
  const users = new Map<string, { id: string; name: string }>();
  for (const row of preview.rows) {
    if (row.status === 'SKIP') { result.skipped += 1; continue; }
    if (row.status === 'ERROR' || !row.payload) { result.skipped += 1; continue; }
    const payload = row.payload as LegacyPayload;
    for (const user of payload.users ?? []) users.set(user.id, user);
    for (const write of payload.writes) {
      if (!writes.has(write.table)) writes.set(write.table, new Map());
      writes.get(write.table)!.set(String(write.value.id), write.value);
    }
    if (row.status === 'UPDATE') result.updated = (result.updated ?? 0) + 1;
    else result.created += 1;
  }
  const timestamp = nowIso();
  await db.transaction('rw', db.tables, async () => {
    for (const user of users.values()) {
      if (!(await db.users.get(user.id))) {
        const record: User = {
          ...baseFor(user.id, timestamp), name: user.name, role: 'DENTIST', title: '历史系统医生',
          active: true, initials: user.name.slice(-2), color: '#64748b',
        };
        await db.users.put(record);
      }
    }
    for (const [table, values] of writes) {
      await (db[table as keyof typeof db] as unknown as { bulkPut: (rows: unknown[]) => Promise<void> }).bulkPut(Array.from(values.values()));
    }
  });
  await recordAudit({
    actorId, action: 'IMPORT', entityType: 'DataImport', entityId: `legacy-${preview.legacy?.kind}-${Date.now()}`,
    summary: `历史 Excel 导入${preview.fileName}：新增 ${result.created}，更新 ${result.updated ?? 0}，跳过 ${result.skipped}，失败 ${result.failed.length}`,
    after: { fileName: preview.fileName, ...result }, source: 'IMPORT',
  });
  return result;
}

/** 替换临床/经营业务记录；员工、诊所、收费项目主表、模板与标签字典保留。
 *  地区价格档案、导入批次、通知和同步状态随替换清空；调用方必须先导出完整备份。
 */
export async function clearBusinessDataForLegacyImport(actorId: string): Promise<void> {
  await requirePermission(actorId, 'action.dataManage', '当前员工没有清空业务数据并重新导入的权限。');
  const tables = [
    'patients', 'familyRelations', 'encounters', 'oralExams', 'exams', 'examVersions', 'teeth', 'sites',
    'assets', 'reports', 'reportVersions', 'followUps', 'inventoryItems', 'inventoryMovements',
    'inventoryBatches', 'labOrders', 'labProgressEvents', 'financeTransactions', 'receivables',
    'memberships', 'memberAccounts', 'memberLedger', 'memberSettlements', 'couponInstances', 'couponGrantRuns', 'taxPeriodInputs', 'consultations', 'disinfectionCycles', 'disinfectionMonitoring', 'disinfectionReports', 'disinfectionPacks', 'disinfectionUsages', 'disinfectionImports', 'integrationIngestRuns', 'fileBlobs', 'outbox',
    'technicalRegionalPrices', 'technicalPriceBatches', 'officialPriceNotices', 'technicalPriceSyncStates',
  ];
  await db.transaction('rw', db.tables, async () => {
    for (const table of tables) {
      await (db[table as keyof typeof db] as unknown as { clear: () => Promise<void> }).clear();
    }
    // 使清理前发出的官方检查响应失效，并禁止 seed 将旧镜像复制回已清空的原表地区。
    await advancePriceSyncEpochInTransaction();
    await db.meta.put({ key: LEGACY_PRICE_SUPPRESSED_META_KEY, value: nowIso() });
    await db.meta.delete('demo.dataset.v1');
  });
}
