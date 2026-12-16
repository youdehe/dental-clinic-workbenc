/**
 * AI 助手动作协议。
 * 模型只能产生这里列出的固定动作；URL、患者 ID、日期和枚举均在本机再次校验。
 * 未知字段一律拒绝，模型输出永远不能直接成为数据库写入参数。
 */
export const AI_CHAT_META_KEY = 'ai.assistant.chat.v1';
export const AI_PREFERENCES_META_PREFIX = 'ai.assistant.preferences.v1.';
export const AI_MAX_MESSAGE_LENGTH = 2000;
export const AI_MAX_MESSAGES = 20;

export const AI_PAGE_PATHS = [
  '/today', '/schedule', '/appointments', '/patients', '/members', '/encounters', '/follow-ups',
  '/assets', '/reports', '/inventory/overview', '/inventory/stock', '/inventory/batches',
  '/inventory/movements', '/inventory/materials', '/disinfection', '/disinfection/records',
  '/disinfection/monitoring', '/disinfection/packs', '/disinfection/reports', '/routine', '/analytics', '/finance', '/expenses',
  '/performance', '/online-ops', '/lab', '/lab/factories', '/lab/tasks', '/lab/resources', '/lab/reconciliation', '/lab/costs', '/lab/projects',
  '/management/clinic', '/management/hr', '/management/charge-items',
  '/management/members', '/management/records', '/management/cases', '/management/consents', '/management/tags',
  '/management/integrations', '/management/imaging-ai', '/management/data', '/management/security', '/management/assets',
  '/ai-theme',
] as const;

export type AiPagePath = typeof AI_PAGE_PATHS[number];
export type AiAnalysisRange = 'today' | '7d' | '30d';
export type AiHomeMetric = 'newPatients' | 'appointments' | 'visits' | 'records' | 'followUps' | 'income';
export type AiHomeShortcut = 'newAppointment' | 'newVisit' | 'newPatient' | 'newFollowUp' | 'uploadAsset' | 'finance';
export type AiPatientCreatedRange = 'ALL' | 'TODAY' | '7' | '30';
export type AiPatientGender = 'ALL' | 'MALE' | 'FEMALE' | 'UNKNOWN';
export type AiAssetCategory = 'ALL' | 'PANORAMIC' | 'CEPHALOGRAM' | 'PERIAPICAL' | 'CBCT' | 'INTRAORAL_CAMERA' | 'SCAN' | 'WHITENING' | 'ORTHODONTIC' | 'LAB_WORK' | 'OTHER';
export type AiFollowUpType = 'PERIODONTAL' | 'VISIT' | 'MATERIAL' | 'REPORT' | 'POST_OP';

export type AiListFilters = {
  patient: {
    q?: string;
    gender?: AiPatientGender;
    createdRange?: AiPatientCreatedRange;
    arrears?: boolean;
  };
  assets: {
    category?: AiAssetCategory;
    patientId?: string;
    unmatched?: boolean;
  };
};

export interface AiPreferences {
  schemaVersion: 1;
  hiddenHomeMetrics: AiHomeMetric[];
  homeShortcuts: AiHomeShortcut[];
  defaultFilters: AiListFilters;
  updatedAt: string;
}

export const DEFAULT_AI_PREFERENCES: AiPreferences = {
  schemaVersion: 1,
  hiddenHomeMetrics: [],
  homeShortcuts: ['newAppointment', 'newVisit', 'newPatient', 'newFollowUp'],
  defaultFilters: { patient: {}, assets: { category: 'ALL' } },
  updatedAt: '',
};

export type AiAction =
  | { type: 'navigate'; path: AiPagePath }
  | { type: 'analyze'; range: AiAnalysisRange; focus?: string }
  | { type: 'findPatient'; query: string }
  | { type: 'setPatientFilters'; filters: AiListFilters['patient'] }
  | { type: 'setAssetFilters'; filters: AiListFilters['assets'] }
  | { type: 'preparePatient'; input: { name: string; gender: 'MALE' | 'FEMALE' | 'UNKNOWN'; phone?: string; birthDate?: string; age?: number; notes?: string } }
  | { type: 'prepareAppointment'; input: { patientId?: string; patientName?: string; dentistId?: string; dentistName?: string; dateTime: string; durationMinutes?: number; visitType?: 'NEW' | 'FOLLOW_UP' | 'EMERGENCY' | 'HYGIENE'; notes?: string } }
  | { type: 'prepareFollowUp'; input: { patientId?: string; patientName?: string; dueDate: string; type: AiFollowUpType; note?: string } }
  | { type: 'updatePreferences'; patch: Partial<Pick<AiPreferences, 'hiddenHomeMetrics' | 'homeShortcuts' | 'defaultFilters'>> }
  | { type: 'draftChangeProposal'; title: string; requirement: string };

export interface AiChatMessage {
  id: string;
  role: 'user' | 'assistant' | 'system';
  content: string;
  createdAt: string;
  action?: AiAction;
  status?: 'proposed' | 'confirmed' | 'cancelled' | 'executed' | 'failed';
  resultTitle?: string;
  /** 仅用于本机历史隔离，不发送给模型；切换患者或取消授权后过滤相关对话。 */
  patientContextId?: string;
}

const ACTION_TYPES = new Set([
  'navigate', 'analyze', 'findPatient', 'setPatientFilters', 'setAssetFilters',
  'preparePatient', 'prepareAppointment', 'prepareFollowUp', 'updatePreferences', 'draftChangeProposal',
]);
const HOME_METRICS = new Set(['newPatients', 'appointments', 'visits', 'records', 'followUps', 'income']);
const HOME_SHORTCUTS = new Set(['newAppointment', 'newVisit', 'newPatient', 'newFollowUp', 'uploadAsset', 'finance']);
const PATIENT_GENDERS = new Set(['ALL', 'MALE', 'FEMALE', 'UNKNOWN']);
const CREATED_RANGES = new Set(['ALL', 'TODAY', '7', '30']);
const ASSET_CATEGORIES = new Set(['ALL', 'PANORAMIC', 'CEPHALOGRAM', 'PERIAPICAL', 'CBCT', 'INTRAORAL_CAMERA', 'SCAN', 'WHITENING', 'ORTHODONTIC', 'LAB_WORK', 'OTHER']);
const FOLLOW_UP_TYPES = new Set(['PERIODONTAL', 'VISIT', 'MATERIAL', 'REPORT', 'POST_OP']);
const VISIT_TYPES = new Set(['NEW', 'FOLLOW_UP', 'EMERGENCY', 'HYGIENE']);

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function denyUnknownKeys(input: Record<string, unknown>, allowed: Set<string>, path: string, errors: string[]): void {
  Object.keys(input).forEach((key) => {
    if (!allowed.has(key)) errors.push(`${path} 包含不支持的字段 ${key}`);
  });
}

function optionalText(input: Record<string, unknown>, key: string, errors: string[], max = 500): string | undefined {
  const value = input[key];
  if (value === undefined || value === null || value === '') return undefined;
  if (typeof value !== 'string' || value.trim().length > max) {
    errors.push(`${key} 必须是不超过 ${max} 字的文本`);
    return undefined;
  }
  return value.trim();
}

function parsePatientFilters(value: unknown, errors: string[]): AiListFilters['patient'] {
  if (!isRecord(value)) { errors.push('患者筛选格式不正确'); return {}; }
  denyUnknownKeys(value, new Set(['q', 'gender', 'createdRange', 'arrears']), '患者筛选', errors);
  const q = optionalText(value, 'q', errors, 100);
  const gender = value.gender === undefined ? undefined : value.gender;
  const createdRange = value.createdRange === undefined ? undefined : value.createdRange;
  if (gender !== undefined && (typeof gender !== 'string' || !PATIENT_GENDERS.has(gender))) errors.push('患者性别筛选不受支持');
  if (createdRange !== undefined && (typeof createdRange !== 'string' || !CREATED_RANGES.has(createdRange))) errors.push('患者创建时间筛选不受支持');
  if (value.arrears !== undefined && typeof value.arrears !== 'boolean') errors.push('欠费筛选必须是布尔值');
  return {
    ...(q ? { q } : {}),
    ...(gender ? { gender: gender as AiPatientGender } : {}),
    ...(createdRange ? { createdRange: createdRange as AiPatientCreatedRange } : {}),
    ...(typeof value.arrears === 'boolean' ? { arrears: value.arrears } : {}),
  };
}

function parseAssetFilters(value: unknown, errors: string[]): AiListFilters['assets'] {
  if (!isRecord(value)) { errors.push('影像筛选格式不正确'); return {}; }
  denyUnknownKeys(value, new Set(['category', 'patientId', 'unmatched']), '影像筛选', errors);
  const category = value.category;
  if (category !== undefined && (typeof category !== 'string' || !ASSET_CATEGORIES.has(category))) errors.push('影像分类不受支持');
  const patientId = optionalText(value, 'patientId', errors, 100);
  if (value.unmatched !== undefined && typeof value.unmatched !== 'boolean') errors.push('待关联筛选必须是布尔值');
  return {
    ...(category ? { category: category as AiAssetCategory } : {}),
    ...(patientId ? { patientId } : {}),
    ...(typeof value.unmatched === 'boolean' ? { unmatched: value.unmatched } : {}),
  };
}

export function parseAiAction(input: unknown): { ok: true; action: AiAction } | { ok: false; errors: string[] } {
  const errors: string[] = [];
  if (!isRecord(input)) return { ok: false, errors: ['动作必须是 JSON 对象'] };
  if (typeof input.type !== 'string' || !ACTION_TYPES.has(input.type)) return { ok: false, errors: ['不支持的 AI 动作类型'] };
  const type = input.type;

  if (type === 'navigate') {
    denyUnknownKeys(input, new Set(['type', 'path']), '导航', errors);
    if (typeof input.path !== 'string' || !(AI_PAGE_PATHS as readonly string[]).includes(input.path)) errors.push('目标页面不在允许清单中');
    return errors.length ? { ok: false, errors } : { ok: true, action: { type, path: input.path as AiPagePath } };
  }
  if (type === 'analyze') {
    denyUnknownKeys(input, new Set(['type', 'range', 'focus']), '分析', errors);
    const range = input.range ?? 'today';
    if (!['today', '7d', '30d'].includes(String(range))) errors.push('分析区间仅支持 today、7d、30d');
    const focus = optionalText(input, 'focus', errors, 200);
    return errors.length ? { ok: false, errors } : { ok: true, action: { type, range: range as AiAnalysisRange, ...(focus ? { focus } : {}) } };
  }
  if (type === 'findPatient') {
    denyUnknownKeys(input, new Set(['type', 'query']), '查找患者', errors);
    const query = optionalText(input, 'query', errors, 100);
    if (!query) errors.push('请提供患者姓名、病历号或手机号');
    return errors.length ? { ok: false, errors } : { ok: true, action: { type, query: query! } };
  }
  if (type === 'setPatientFilters') {
    denyUnknownKeys(input, new Set(['type', 'filters']), '患者筛选', errors);
    const filters = parsePatientFilters(input.filters, errors);
    return errors.length ? { ok: false, errors } : { ok: true, action: { type, filters } };
  }
  if (type === 'setAssetFilters') {
    denyUnknownKeys(input, new Set(['type', 'filters']), '影像筛选', errors);
    const filters = parseAssetFilters(input.filters, errors);
    return errors.length ? { ok: false, errors } : { ok: true, action: { type, filters } };
  }
  if (type === 'preparePatient') {
    denyUnknownKeys(input, new Set(['type', 'input']), '患者建档', errors);
    if (!isRecord(input.input)) errors.push('缺少患者资料');
    const value = isRecord(input.input) ? input.input : {};
    denyUnknownKeys(value, new Set(['name', 'gender', 'phone', 'birthDate', 'age', 'notes']), '患者资料', errors);
    const name = optionalText(value, 'name', errors, 40);
    if (!name) errors.push('患者姓名不能为空');
    if (!['MALE', 'FEMALE', 'UNKNOWN'].includes(String(value.gender))) errors.push('患者性别无效');
    const phone = optionalText(value, 'phone', errors, 30);
    const birthDate = optionalText(value, 'birthDate', errors, 10);
    const notes = optionalText(value, 'notes', errors, 500);
    if (birthDate && !/^\d{4}-\d{2}-\d{2}$/.test(birthDate)) errors.push('出生日期必须为 YYYY-MM-DD');
    if (value.age !== undefined && (!Number.isInteger(value.age) || Number(value.age) < 0 || Number(value.age) > 120)) errors.push('年龄必须是 0–120 的整数');
    return errors.length ? { ok: false, errors } : { ok: true, action: { type, input: { name: name!, gender: value.gender as 'MALE' | 'FEMALE' | 'UNKNOWN', ...(phone ? { phone } : {}), ...(birthDate ? { birthDate } : {}), ...(typeof value.age === 'number' ? { age: value.age } : {}), ...(notes ? { notes } : {}) } } };
  }
  if (type === 'prepareAppointment') {
    denyUnknownKeys(input, new Set(['type', 'input']), '预约', errors);
    if (!isRecord(input.input)) errors.push('缺少预约信息');
    const value = isRecord(input.input) ? input.input : {};
    denyUnknownKeys(value, new Set(['patientId', 'patientName', 'dentistId', 'dentistName', 'dateTime', 'durationMinutes', 'visitType', 'notes']), '预约信息', errors);
    const patientId = optionalText(value, 'patientId', errors, 100);
    const patientName = optionalText(value, 'patientName', errors, 40);
    const dentistId = optionalText(value, 'dentistId', errors, 100);
    const dentistName = optionalText(value, 'dentistName', errors, 40);
    const dateTime = optionalText(value, 'dateTime', errors, 32);
    const notes = optionalText(value, 'notes', errors, 500);
    if (!patientId && !patientName) errors.push('请指定患者');
    if (!dateTime || Number.isNaN(new Date(dateTime).getTime())) errors.push('预约时间无效，请提供明确的日期和时间');
    if (value.durationMinutes !== undefined && (!Number.isInteger(value.durationMinutes) || Number(value.durationMinutes) < 5 || Number(value.durationMinutes) > 480)) errors.push('预约时长需为 5–480 分钟的整数');
    if (value.visitType !== undefined && (typeof value.visitType !== 'string' || !VISIT_TYPES.has(value.visitType))) errors.push('就诊类型不受支持');
    return errors.length ? { ok: false, errors } : { ok: true, action: { type, input: { ...(patientId ? { patientId } : {}), ...(patientName ? { patientName } : {}), ...(dentistId ? { dentistId } : {}), ...(dentistName ? { dentistName } : {}), dateTime: dateTime!, ...(typeof value.durationMinutes === 'number' ? { durationMinutes: value.durationMinutes } : {}), ...(value.visitType ? { visitType: value.visitType as 'NEW' | 'FOLLOW_UP' | 'EMERGENCY' | 'HYGIENE' } : {}), ...(notes ? { notes } : {}) } } };
  }
  if (type === 'prepareFollowUp') {
    denyUnknownKeys(input, new Set(['type', 'input']), '随访', errors);
    if (!isRecord(input.input)) errors.push('缺少随访信息');
    const value = isRecord(input.input) ? input.input : {};
    denyUnknownKeys(value, new Set(['patientId', 'patientName', 'dueDate', 'type', 'note']), '随访信息', errors);
    const patientId = optionalText(value, 'patientId', errors, 100);
    const patientName = optionalText(value, 'patientName', errors, 40);
    const dueDate = optionalText(value, 'dueDate', errors, 16);
    const note = optionalText(value, 'note', errors, 500);
    if (!patientId && !patientName) errors.push('请指定患者');
    if (!dueDate || !/^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2})?$/.test(dueDate)) errors.push('随访日期必须为 YYYY-MM-DD 或 YYYY-MM-DDTHH:mm');
    if (typeof value.type !== 'string' || !FOLLOW_UP_TYPES.has(value.type)) errors.push('随访类型不受支持');
    return errors.length ? { ok: false, errors } : { ok: true, action: { type, input: { ...(patientId ? { patientId } : {}), ...(patientName ? { patientName } : {}), dueDate: dueDate!, type: value.type as AiFollowUpType, ...(note ? { note } : {}) } } };
  }
  if (type === 'updatePreferences') {
    denyUnknownKeys(input, new Set(['type', 'patch']), '个性化配置', errors);
    if (!isRecord(input.patch)) errors.push('缺少配置变更');
    const patch = isRecord(input.patch) ? input.patch : {};
    denyUnknownKeys(patch, new Set(['hiddenHomeMetrics', 'homeShortcuts', 'defaultFilters']), '个性化配置', errors);
    const result: AiAction = { type, patch: {} };
    if (Array.isArray(patch.hiddenHomeMetrics)) {
      const values = patch.hiddenHomeMetrics.filter((item): item is AiHomeMetric => typeof item === 'string' && HOME_METRICS.has(item));
      if (values.length !== patch.hiddenHomeMetrics.length) errors.push('包含不支持的首页指标');
      result.patch.hiddenHomeMetrics = Array.from(new Set(values));
    } else if (patch.hiddenHomeMetrics !== undefined) errors.push('首页指标配置必须是数组');
    if (Array.isArray(patch.homeShortcuts)) {
      const values = patch.homeShortcuts.filter((item): item is AiHomeShortcut => typeof item === 'string' && HOME_SHORTCUTS.has(item));
      if (values.length !== patch.homeShortcuts.length) errors.push('包含不支持的快捷入口');
      result.patch.homeShortcuts = Array.from(new Set(values));
    } else if (patch.homeShortcuts !== undefined) errors.push('快捷入口配置必须是数组');
    if (patch.defaultFilters !== undefined) {
      if (!isRecord(patch.defaultFilters)) errors.push('默认筛选格式不正确');
      else {
        denyUnknownKeys(patch.defaultFilters, new Set(['patient', 'assets']), '默认筛选', errors);
        const defaultFilters: AiListFilters = { patient: {}, assets: {} };
        if (patch.defaultFilters.patient !== undefined) defaultFilters.patient = parsePatientFilters(patch.defaultFilters.patient, errors);
        if (patch.defaultFilters.assets !== undefined) defaultFilters.assets = parseAssetFilters(patch.defaultFilters.assets, errors);
        result.patch.defaultFilters = defaultFilters;
      }
    }
    return errors.length ? { ok: false, errors } : { ok: true, action: result };
  }
  if (type === 'draftChangeProposal') {
    denyUnknownKeys(input, new Set(['type', 'title', 'requirement']), '功能方案', errors);
    const title = optionalText(input, 'title', errors, 100);
    const requirement = optionalText(input, 'requirement', errors, 2000);
    if (!title || !requirement) errors.push('请提供功能标题和具体需求');
    return errors.length ? { ok: false, errors } : { ok: true, action: { type, title: title!, requirement: requirement! } };
  }
  return { ok: false, errors: ['未处理的动作类型'] };
}

export function parseAiPreferences(raw: unknown): AiPreferences {
  const fallback = { ...DEFAULT_AI_PREFERENCES };
  if (!isRecord(raw) || raw.schemaVersion !== 1) return fallback;
  const hidden = Array.isArray(raw.hiddenHomeMetrics) ? raw.hiddenHomeMetrics.filter((item): item is AiHomeMetric => typeof item === 'string' && HOME_METRICS.has(item)) : [];
  const shortcuts = Array.isArray(raw.homeShortcuts) ? raw.homeShortcuts.filter((item): item is AiHomeShortcut => typeof item === 'string' && HOME_SHORTCUTS.has(item)) : fallback.homeShortcuts;
  const filters = isRecord(raw.defaultFilters) ? raw.defaultFilters : {};
  const filterErrors: string[] = [];
  return {
    schemaVersion: 1,
    hiddenHomeMetrics: Array.from(new Set(hidden)),
    homeShortcuts: Array.from(new Set(shortcuts)),
    defaultFilters: {
      patient: isRecord(filters.patient) ? parsePatientFilters(filters.patient, filterErrors) : {},
      assets: isRecord(filters.assets) ? parseAssetFilters(filters.assets, filterErrors) : { category: 'ALL' },
    },
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : '',
  };
}

/** 扫描文本中的平衡 JSON 对象（忽略字符串内的括号与转义引号）。 */
function findJsonObjectTexts(text: string): string[] {
  const results: string[] = [];
  for (let start = 0; start < text.length; start += 1) {
    if (text[start] !== '{') continue;
    let depth = 0;
    let inString = false;
    let escaped = false;
    for (let index = start; index < text.length; index += 1) {
      const char = text[index];
      if (inString) {
        if (escaped) escaped = false;
        else if (char === '\\') escaped = true;
        else if (char === '"') inString = false;
        continue;
      }
      if (char === '"') { inString = true; continue; }
      if (char === '{') depth += 1;
      else if (char === '}') {
        depth -= 1;
        if (depth === 0) { results.push(text.slice(start, index + 1)); break; }
      }
    }
  }
  return results;
}

function normalizeExtractedAction(value: unknown): unknown {
  if (typeof value === 'string') {
    try { return JSON.parse(value); } catch { return undefined; }
  }
  return value;
}

/** 从模型回复中提取 JSON 协议对象；不执行其中任何内容。 */
export function extractAiActionJson(text: string): { reply: string; action?: unknown } {
  const cleaned = text.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  const candidates = findJsonObjectTexts(cleaned);
  let fallback: { reply: string; action?: unknown } | undefined;
  for (const candidate of candidates) {
    try {
      const parsed = JSON.parse(candidate) as { reply?: unknown; action?: unknown };
      if (!isRecord(parsed)) continue;
      const action = normalizeExtractedAction(parsed.action);
      if (typeof parsed.reply === 'string') {
        const result = { reply: parsed.reply, ...(action !== undefined ? { action } : {}) };
        // 优先返回同时带有协议 reply 与 action 的对象，其次是纯 reply 对象。
        if (action !== undefined) return result;
        if (!fallback) fallback = result;
        continue;
      }
      if (action !== undefined) {
        // 兼容模型省略 reply 只返回 action 的情况，仍走动作白名单校验。
        if (!fallback) fallback = { reply: '', action };
      }
    } catch { /* 继续尝试其他候选对象 */ }
  }
  if (fallback) return fallback;
  // 模型未按 JSON 协议输出时，将纯文本作为答复返回，交由上层决定是否要求重试。
  return { reply: cleaned };
}
