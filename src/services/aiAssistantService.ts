import { db } from '@/data/db';
import type { Encounter, Patient, User } from '@/domain/types';
import {
  AI_CHAT_META_KEY, AI_PREFERENCES_META_PREFIX, DEFAULT_AI_PREFERENCES,
  parseAiPreferences, type AiAction, type AiAnalysisRange, type AiChatMessage, type AiPreferences,
} from '@/domain/aiAssistant';
import { dateKeyLocal, nowIso, todayLocal } from './id';
import { isActiveIncome, buildFinancialLinkIndex } from './clinicalFinancialLinkService';
import { hasSavedMedicalRecord, saveEncounter } from './patientService';
import { saveFollowUp, normalizeLocalDateTime } from './followUpService';
import { findPatientDuplicates, savePatient, type PatientInput } from './patientService';
import { findAppointmentConflicts } from './appointmentBoardService';
import { suggestChartNo } from './patientChartNoService';
import { recordAudit } from './audit';
import { createId } from './id';

export interface AiAnalysisSnapshot {
  range: AiAnalysisRange;
  from: string;
  to: string;
  metrics: {
    newPatients: number;
    appointments: number;
    arrivedVisits: number;
    missingRecords: number;
    followUpsPlanned: number;
    followUpsPending: number;
    followUpsOverdue: number;
    incomeFen: number;
    incomeCount: number;
    voidIncomeCount: number;
    outstandingFen: number;
    patientsWithOutstanding: number;
    lowStockKinds: number;
    unmatchedAssets: number;
    activeLabOrders: number;
  };
  notes: string[];
}

function rangeStart(range: AiAnalysisRange, today: string): string {
  if (range === 'today') return today;
  const days = range === '7d' ? 6 : 29;
  const date = new Date(`${today}T12:00:00`);
  date.setDate(date.getDate() - days);
  return dateKeyLocal(date);
}

export async function buildAiAnalysisSnapshot(range: AiAnalysisRange): Promise<AiAnalysisSnapshot> {
  const today = todayLocal();
  const from = rangeStart(range, today);
  const inRange = (value?: string) => !!value && dateKeyLocal(value) >= from && dateKeyLocal(value) <= today;
  const [patients, encounters, followUps, transactions, receivables, inventory, assets, labOrders] = await Promise.all([
    db.patients.toArray(), db.encounters.toArray(), db.followUps.toArray(), db.financeTransactions.toArray(),
    db.receivables.toArray(), db.inventoryItems.toArray(), db.assets.toArray(), db.labOrders.toArray(),
  ]);
  const activePatients = patients.filter((p) => !p.deletedAt && p.status !== 'MERGED');
  const rangeEncounters = encounters.filter((e) => !e.deletedAt && inRange(e.scheduledAt));
  const activeEncounters = rangeEncounters.filter((e) => e.status !== 'CANCELLED');
  const arrived = activeEncounters.filter((e) => e.status !== 'BOOKED');
  const recordIds = new Set(encounters.filter(hasSavedMedicalRecord).map((e) => e.id));
  const rangeFollowUps = followUps.filter((f) => !f.deletedAt && f.status !== 'CANCELLED' && inRange(f.dueDate));
  const income = transactions.filter((t) => isActiveIncome(t) && t.cashEffect !== false && t.category !== 'MEMBERSHIP_RECHARGE' && inRange(t.occurredAt));
  const voidIncome = transactions.filter((t) => !t.deletedAt && t.status === 'VOID' && t.type === 'INCOME' && inRange(t.occurredAt));
  const financial = buildFinancialLinkIndex(receivables, transactions, new Set(encounters.map((e) => e.id)));
  const outstandingPatients = new Set(financial.activeBills.filter((b) => Math.max(0, b.totalFen - b.receivedFen) > 0).map((b) => b.patientId));
  const notes: string[] = [];
  if (arrived.length && arrived.filter((e) => !recordIds.has(e.id)).length) notes.push('存在到院后尚未保存病历的就诊。');
  if (rangeFollowUps.filter((f) => ['PENDING', 'OVERDUE'].includes(f.status)).length) notes.push('区间内仍有未完成随访。');
  if (outstandingPatients.size) notes.push('欠费为有效应收单未收余额，不含无应收单的历史收费。');
  return {
    range, from, to: today,
    metrics: {
      newPatients: activePatients.filter((p) => inRange(p.createdAt)).length,
      appointments: activeEncounters.length,
      arrivedVisits: arrived.length,
      missingRecords: arrived.filter((e) => !recordIds.has(e.id)).length,
      followUpsPlanned: rangeFollowUps.length,
      followUpsPending: rangeFollowUps.filter((f) => ['PENDING', 'OVERDUE'].includes(f.status)).length,
      followUpsOverdue: rangeFollowUps.filter((f) => f.status === 'OVERDUE' || (f.status === 'PENDING' && f.dueDate.slice(0, 10) < today)).length,
      incomeFen: income.reduce((sum, t) => sum + t.amountFen, 0),
      incomeCount: income.length,
      voidIncomeCount: voidIncome.length,
      outstandingFen: financial.activeBills.reduce((sum, b) => sum + Math.max(0, b.totalFen - b.receivedFen), 0),
      patientsWithOutstanding: outstandingPatients.size,
      lowStockKinds: inventory.filter((i) => i.active && !i.deletedAt && i.stock <= i.lowStockThreshold).length,
      unmatchedAssets: assets.filter((a) => !a.deletedAt && (a.status === 'NEEDS_MATCH' || !a.patientId)).length,
      activeLabOrders: labOrders.filter((o) => !o.deletedAt && ['DRAFT', 'SENT', 'IN_PRODUCTION', 'READY_FOR_TRY_IN'].includes(o.status)).length,
    },
    notes,
  };
}

/** 只返回当前患者的最小必要上下文；是否发送由界面上的显式开关决定。 */
export async function buildCurrentPatientContext(patientId: string): Promise<Record<string, unknown>> {
  const patient = await db.patients.get(patientId);
  if (!patient || patient.deletedAt || patient.status === 'MERGED') throw new Error('当前患者档案不可用。');
  const [encounters, followUps, receivables] = await Promise.all([
    db.encounters.where('patientId').equals(patientId).toArray(),
    db.followUps.where('patientId').equals(patientId).toArray(),
    db.receivables.where('patientId').equals(patientId).toArray(),
  ]);
  const financial = buildFinancialLinkIndex(receivables);
  const summary = financial.byPatient.get(patientId);
  return {
    patientId: patient.id,
    gender: patient.gender, age: patient.age, allergies: patient.allergies,
    visits: encounters.filter((e) => !e.deletedAt && e.status !== 'CANCELLED').length,
    pendingFollowUps: followUps.filter((f) => !f.deletedAt && ['PENDING', 'OVERDUE'].includes(f.status)).length,
    outstandingFen: summary?.outstandingFen ?? 0,
    // 按界面授权仅发送人口学少量信息和计数；不发送姓名、手机号、病史备注、病历正文或影像。
  };
}

export async function findPatientsForAi(query: string): Promise<Array<{ id: string; name: string; chartNo: string; phone?: string }>> {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const patients = await db.patients.filter((p) => !p.deletedAt && p.status !== 'MERGED').toArray();
  return patients.filter((p) => [p.name, p.chartNo, p.phone].some((v) => v?.toLowerCase().includes(q)))
    .slice(0, 8).map((p) => ({ id: p.id, name: p.name, chartNo: p.chartNo, ...(p.phone ? { phone: p.phone } : {}) }));
}

/** 原业务服务已有审计；附加 AI 来源审计失败时不回滚已成功的业务保存，但必须在结果中提示。 */
async function recordAiSourceAudit(actorId: string, action: 'CONFIRM' | 'UPDATE', entityType: string, entityId: string, summary: string): Promise<boolean> {
  try {
    await recordAudit({ actorId, action, entityType, entityId, summary, metadata: { source: 'AI_ASSISTANT' } });
    return true;
  } catch { return false; }
}

const AUDIT_WARNING = '业务已保存，但 AI 来源附加审计未写入，请检查本地存储。';

export interface AiConfirmation {
  title: string;
  summary: Array<{ label: string; value: string }>;
  warning?: string;
  execute: () => Promise<{ resultTitle: string; navigateTo?: string }>;
}

async function resolvePatient(id?: string, name?: string): Promise<Patient> {
  if (id) {
    const patient = await db.patients.get(id);
    if (!patient || patient.deletedAt || patient.status !== 'ACTIVE') throw new Error('患者不存在或不可用，请重新选择。');
    return patient;
  }
  const matches = name ? await findPatientsForAi(name) : [];
  if (matches.length !== 1) throw new Error(matches.length ? `找到 ${matches.length} 位同名/相近患者，请从患者列表精确选择后再试。` : '没有找到唯一匹配的患者，请先建档或提供完整病历号。');
  const patient = await db.patients.get(matches[0].id);
  if (!patient || patient.status !== 'ACTIVE') throw new Error('患者档案不可用。');
  return patient;
}

async function resolveDentist(actor: User, dentistId?: string, dentistName?: string): Promise<User> {
  if (!dentistId && dentistName) {
    const users = await db.users.filter((user) => user.active && ['DENTIST', 'ADMIN'].includes(user.role)).toArray();
    const exact = users.filter((user) => user.name === dentistName);
    const matches = exact.length ? exact : users.filter((user) => user.name.includes(dentistName));
    if (matches.length !== 1) throw new Error(matches.length > 1 ? '找到多位同名医生，请在预约信息中提供明确的医生 ID。' : '没有找到这位接诊医生，请核对姓名。');
    return matches[0];
  }
  const id = dentistId || actor.id;
  const dentist = await db.users.get(id);
  if (!dentist || !dentist.active || !['DENTIST', 'ADMIN'].includes(dentist.role)) throw new Error('请选择有效的接诊医生。');
  return dentist;
}

function localDateTime(value: string): string {
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value)) return value;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) throw new Error('时间格式无效。');
  const offset = date.getTimezoneOffset() * 60_000;
  return new Date(date.getTime() - offset).toISOString().slice(0, 16);
}

export async function prepareAiConfirmation(actorId: string, action: AiAction): Promise<AiConfirmation | null> {
  const actor = await db.users.get(actorId);
  if (!actor || !actor.active) throw new Error('当前操作员无效，请切换后重试。');
  if (action.type === 'preparePatient') {
    const chartNo = await suggestChartNo();
    const duplicatePhone = action.input.phone ? (await findPatientsForAi(action.input.phone)).filter((p) => p.phone === action.input.phone) : [];
    if (duplicatePhone.length) throw new Error(`该手机号已存在患者 ${duplicatePhone.map((p) => p.name).join('、')}，请先核对，避免重复建档。`);
    return {
      title: '确认新建患者档案',
      summary: [
        { label: '姓名', value: action.input.name }, { label: '病历号', value: `${chartNo}（自动生成）` },
        { label: '性别', value: ({ MALE: '男', FEMALE: '女', UNKNOWN: '未记录' })[action.input.gender] },
        ...(action.input.phone ? [{ label: '手机号', value: action.input.phone }] : []),
        ...(action.input.birthDate ? [{ label: '出生日期', value: action.input.birthDate }] : []),
        ...(action.input.age !== undefined ? [{ label: '年龄', value: `${action.input.age} 岁` }] : []),
        ...(action.input.notes ? [{ label: '备注', value: action.input.notes }] : []),
      ],
      warning: '仅创建患者基本档案，不创建病历、收费或预约。',
      execute: async () => {
        const input: PatientInput = {
          chartNo, name: action.input.name, gender: action.input.gender, phone: action.input.phone,
          birthDate: action.input.birthDate, age: action.input.birthDate ? undefined : action.input.age,
          notes: action.input.notes, tags: [],
        };
        const duplicates = await findPatientDuplicates(input);
        if (duplicates.length) throw new Error(`保存前发现门诊编号或手机号已被 ${duplicates.map((p) => p.name).join('、')} 使用，请关闭草稿并重新核对。`);
        const patient = await savePatient(input, actorId);
        const audited = await recordAiSourceAudit(actorId, 'CONFIRM', 'AiAction', patient.id, `确认 AI 起草的患者建档：${patient.name}`);
        return { resultTitle: `已为 ${patient.name} 建立档案（${patient.chartNo}）。${audited ? '' : AUDIT_WARNING}`, navigateTo: `/patients/${patient.id}` };
      },
    };
  }
  if (action.type === 'prepareAppointment') {
    const patient = await resolvePatient(action.input.patientId, action.input.patientName);
    const dentist = await resolveDentist(actor, action.input.dentistId, action.input.dentistName);
    const scheduled = localDateTime(action.input.dateTime);
    if (scheduled.slice(0, 10) < todayLocal()) throw new Error('不能把新预约安排在过去日期。');
    const duration = action.input.durationMinutes ?? 30;
    const assertAvailable = async () => {
      const patientStillAvailable = await db.patients.get(patient.id);
      if (!patientStillAvailable || patientStillAvailable.deletedAt || patientStillAvailable.status !== 'ACTIVE') throw new Error('患者档案已变化，请重新发起预约。');
      const dentistStillActive = await db.users.get(dentist.id);
      if (!dentistStillActive?.active) throw new Error('接诊医生状态已变化，请重新选择医生。');
      const encounters = await db.encounters.toArray();
      const conflicts = findAppointmentConflicts({ encounters, encounterId: '', dentistId: dentist.id, scheduledAt: new Date(scheduled).toISOString(), durationMinutes: duration });
      if (conflicts.length) throw new Error(`${dentist.name} 在该时段已有 ${conflicts.length} 个预约，请调整时间后再试。`);
    };
    await assertAvailable();
    return {
      title: '确认创建预约',
      summary: [
        { label: '患者', value: `${patient.name} · ${patient.chartNo}` }, { label: '医生', value: dentist.name },
        { label: '时间', value: scheduled.replace('T', ' ') }, { label: '时长', value: `${duration} 分钟` },
        { label: '类型', value: ({ NEW: '初诊', FOLLOW_UP: '复诊', EMERGENCY: '急诊', HYGIENE: '洁牙' })[action.input.visitType ?? 'NEW'] },
        ...(action.input.notes ? [{ label: '备注', value: action.input.notes }] : []),
      ],
      warning: '确认后会写入预约并记录审计；不会自动发送短信。',
      execute: async () => {
        await assertAvailable();
        const saved = await saveEncounter({ patientId: patient.id, dentistId: dentist.id, scheduledAt: new Date(scheduled).toISOString(), durationMinutes: duration, visitType: action.input.visitType ?? 'NEW', status: 'BOOKED', notes: action.input.notes }, actorId);
        const audited = await recordAiSourceAudit(actorId, 'CONFIRM', 'AiAction', saved.id, `确认 AI 起草的预约：${patient.name} ${scheduled}`);
        return { resultTitle: `已创建 ${patient.name} 的预约：${scheduled.replace('T', ' ')}。${audited ? '' : AUDIT_WARNING}`, navigateTo: '/appointments' };
      },
    };
  }
  if (action.type === 'prepareFollowUp') {
    const patient = await resolvePatient(action.input.patientId, action.input.patientName);
    const dueDate = normalizeLocalDateTime(action.input.dueDate);
    return {
      title: '确认新建随访计划',
      summary: [
        { label: '患者', value: `${patient.name} · ${patient.chartNo}` },
        { label: '计划日期', value: dueDate.replace('T', ' ') },
        { label: '类型', value: ({ PERIODONTAL: '牙周复查', VISIT: '就诊回访', MATERIAL: '资料/修复回访', REPORT: '报告沟通', POST_OP: '术后回访' })[action.input.type] },
        ...(action.input.note ? [{ label: '备注', value: action.input.note }] : []),
      ],
      warning: '仅创建待随访任务，不会自动联系患者或发送消息。',
      execute: async () => {
        const saved = await saveFollowUp({ patientId: patient.id, dueDate, type: action.input.type, note: action.input.note, assigneeId: actorId }, actorId);
        const audited = await recordAiSourceAudit(actorId, 'CONFIRM', 'AiAction', saved.id, `确认 AI 起草的随访：${patient.name} ${dueDate}`);
        return { resultTitle: `已为 ${patient.name} 创建随访计划。${audited ? '' : AUDIT_WARNING}`, navigateTo: '/follow-ups' };
      },
    };
  }
  if (action.type === 'updatePreferences') {
    const current = await getAiPreferences(actorId);
    const next: AiPreferences = {
      ...current,
      ...action.patch,
      defaultFilters: { ...current.defaultFilters, ...(action.patch.defaultFilters ?? {}) },
      updatedAt: nowIso(),
    };
    return {
      title: '确认保存个人工作台偏好',
      summary: [
        ...(action.patch.hiddenHomeMetrics ? [{ label: '首页显示卡片', value: `${6 - action.patch.hiddenHomeMetrics.length}/6 张` }] : []),
        ...(action.patch.homeShortcuts ? [{ label: '快捷入口', value: `${action.patch.homeShortcuts.length} 个` }] : []),
        ...(action.patch.defaultFilters?.patient ? [{ label: '患者默认筛选', value: '已更新，仅影响未带筛选条件的正常进入' }] : []),
        ...(action.patch.defaultFilters?.assets ? [{ label: '影像默认筛选', value: '已更新，仅影响未带筛选条件的正常进入' }] : []),
      ],
      execute: async () => {
        // 确认时重新读取，只合并本次授权的字段，避免覆盖等待期间的其他偏好修改。
        const latest = await getAiPreferences(actorId);
        const merged: AiPreferences = {
          ...latest,
          ...action.patch,
          defaultFilters: {
            patient: { ...latest.defaultFilters.patient, ...(action.patch.defaultFilters?.patient ?? {}) },
            assets: { ...latest.defaultFilters.assets, ...(action.patch.defaultFilters?.assets ?? {}) },
          },
          updatedAt: nowIso(),
        };
        await saveAiPreferences(actorId, merged);
        if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent('ai-preferences-updated', { detail: merged }));
        const audited = await recordAiSourceAudit(actorId, 'UPDATE', 'AiPreferences', actorId, '确认并保存 AI 调整的个人工作台偏好');
        return { resultTitle: `个人工作台偏好已保存。${audited ? '' : AUDIT_WARNING}`, navigateTo: '/today' };
      },
    };
  }
  return null;
}

export async function getAiPreferences(actorId: string): Promise<AiPreferences> {
  const raw = (await db.meta.get(AI_PREFERENCES_META_PREFIX + actorId))?.value;
  if (!raw) return DEFAULT_AI_PREFERENCES;
  try { return parseAiPreferences(JSON.parse(raw)); } catch { return DEFAULT_AI_PREFERENCES; }
}

export async function saveAiPreferences(actorId: string, preferences: AiPreferences): Promise<void> {
  await db.meta.put({ key: AI_PREFERENCES_META_PREFIX + actorId, value: JSON.stringify(preferences) });
}

export async function listAiChatMessages(actorId: string): Promise<AiChatMessage[]> {
  const raw = (await db.meta.get(`${AI_CHAT_META_KEY}.${actorId}`))?.value;
  if (!raw) return [];
  try {
    const value: unknown = JSON.parse(raw);
    return Array.isArray(value) ? value.filter((m): m is AiChatMessage => !!m && typeof m.id === 'string' && typeof m.content === 'string' && ['user', 'assistant', 'system'].includes(m.role)).slice(-20) : [];
  } catch { return []; }
}

export async function saveAiChatMessages(actorId: string, messages: AiChatMessage[]): Promise<void> {
  await db.meta.put({ key: `${AI_CHAT_META_KEY}.${actorId}`, value: JSON.stringify(messages.slice(-20)) });
}

export function newAiMessage(role: AiChatMessage['role'], content: string): AiChatMessage {
  return { id: createId('aim'), role, content, createdAt: nowIso() };
}

export type AiProviderChatMessage = { role: 'system' | 'user' | 'assistant'; content: string };

/** 复用 AI 配置页的兼容接口与密钥，但普通操作员也可使用已配置的助手。 */
export async function getAiProviderForAssistant(): Promise<{ endpoint: string; model: string; apiKey: string }> {
  const raw = (await db.meta.get('ai.theme.settings.v1'))?.value;
  if (!raw) throw new Error('管理员尚未配置 AI 模型，请先在 AI 配置中完成接入。');
  try {
    const parsed = JSON.parse(raw) as { provider?: { endpoint?: unknown; model?: unknown; apiKey?: unknown } };
    const provider = parsed.provider;
    if (typeof provider?.endpoint !== 'string' || typeof provider.model !== 'string') throw new Error('invalid');
    return { endpoint: provider.endpoint, model: provider.model, apiKey: typeof provider.apiKey === 'string' ? provider.apiKey : '' };
  } catch { throw new Error('AI 模型配置无效，请联系管理员检查。'); }
}

export async function chatWithAiProvider(
  messages: AiProviderChatMessage[],
  maxTokens = 1800,
  options: { jsonMode?: boolean } = {},
): Promise<string> {
  const provider = await getAiProviderForAssistant();
  const endpoint = provider.endpoint.trim().replace(/\/+$/, '');
  const url = endpoint.endsWith('/chat/completions') ? endpoint : `${endpoint}/chat/completions`;
  if (!provider.apiKey && url.startsWith('https://')) throw new Error('管理员尚未配置 AI API Key。');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 45_000);
  try {
    const post = (jsonMode: boolean) => fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(provider.apiKey ? { Authorization: `Bearer ${provider.apiKey}` } : {}) },
      body: JSON.stringify({
        model: provider.model, messages, temperature: 0.2, max_tokens: maxTokens, stream: false,
        // json_object 能显著降低模型只回文字、不带 action 的概率；部分兼容服务不支持该参数，失败时自动降级重试。
        ...(jsonMode ? { response_format: { type: 'json_object' } } : {}),
      }),
      signal: controller.signal,
    });
    let response = await post(Boolean(options.jsonMode));
    if (!response.ok && options.jsonMode && [400, 422].includes(response.status)) {
      response = await post(false);
    }
    if (!response.ok) {
      const reason = [401, 403].includes(response.status) ? '鉴权失败，请联系管理员检查 API Key' : response.status === 429 ? '请求受限或额度不足' : `AI 服务返回 HTTP ${response.status}`;
      throw new Error(`${reason}。`);
    }
    const payload = await response.json() as { choices?: Array<{ message?: { content?: unknown } }> };
    const content = payload.choices?.[0]?.message?.content;
    if (typeof content !== 'string' || !content.trim()) throw new Error('AI 服务没有返回有效内容。');
    return content;
  } catch (error) {
    if (error instanceof Error && error.message.includes('AI')) throw error;
    if (error instanceof DOMException && error.name === 'AbortError') throw new Error('AI 请求超过 45 秒，请稍后重试。');
    throw new Error('无法连接 AI 服务，请检查网络、浏览器 CORS 或管理员模型配置。');
  } finally { clearTimeout(timer); }
}
