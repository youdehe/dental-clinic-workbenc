import { db } from '@/data/db';
import type {
  Encounter, FinanceCategory, FinancePaymentMethod, FollowUp, InventoryCategory, Patient,
} from '@/domain/types';
import { downloadBlob, nowIso, todayLocal } from './id';
import { recordAudit } from './audit';
import { BusinessError, queueUpsert, requirePermission } from './repository';
import { savePatient, type EncounterInput, saveEncounter } from './patientService';
import { parseAmountToFen, saveFinanceTransaction } from './financeService';
import { saveFollowUp } from './followUpService';
import { saveInventoryItem } from './inventoryService';
import { saveLabFactory } from './labFactoryService';

export type ImportEntity =
  | 'PATIENT'
  | 'ENCOUNTER'
  | 'MEDICAL_RECORD'
  | 'FINANCE'
  | 'FOLLOW_UP'
  | 'INVENTORY'
  | 'LAB_FACTORY'
  | 'LAB_ORDER';

/** 批量导入时的处理顺序：先建档患者，再导入依赖患者的业务数据。 */
export const IMPORT_ORDER: ImportEntity[] = [
  'PATIENT', 'ENCOUNTER', 'MEDICAL_RECORD', 'FOLLOW_UP', 'FINANCE', 'INVENTORY', 'LAB_FACTORY', 'LAB_ORDER',
];

export interface ImportColumn {
  key: string;
  label: string;
  required?: boolean;
  hint?: string;
  aliases?: string[];
}

export interface ImportDefinition {
  entity: ImportEntity;
  label: string;
  description: string;
  columns: ImportColumn[];
  /** 模板示例行，列顺序与 columns 一致。 */
  samples: string[][];
}

export const IMPORT_DEFINITIONS: Record<ImportEntity, ImportDefinition> = {
  PATIENT: {
    entity: 'PATIENT',
    label: '患者档案',
    description: '按门诊编号导入患者基本信息；门诊编号已存在的行自动跳过，不会覆盖现有档案。',
    columns: [
      { key: 'chartNo', label: '门诊编号', required: true, hint: '唯一编号，如 A0001' },
      { key: 'name', label: '姓名', required: true },
      { key: 'gender', label: '性别', aliases: ['性別'] },
      { key: 'birthDate', label: '出生日期', hint: '如 1990-05-01' },
      { key: 'age', label: '年龄', hint: '无出生日期时填写' },
      { key: 'phone', label: '手机号', aliases: ['电话'] },
      { key: 'secondaryPhone', label: '备用电话' },
      { key: 'idNumber', label: '证件号', aliases: ['身份证号'] },
      { key: 'sourceChannel', label: '来源渠道' },
      { key: 'groupName', label: '患者分组', aliases: ['分组'] },
      { key: 'occupation', label: '职业' },
      { key: 'address', label: '联系地址', aliases: ['地址'] },
      { key: 'allergies', label: '过敏史' },
      { key: 'medicalHistory', label: '全身病史' },
      { key: 'notes', label: '备注' },
      { key: 'tags', label: '标签', hint: '多个用 | 分隔' },
    ],
    samples: [[
      'A0001', '张小明', '男', '1988-03-12', '', '13800000000', '', '', '老患者转介绍',
      '', '教师', '示例地址', '青霉素过敏', '高血压', '', '重点患者',
    ]],
  },
  ENCOUNTER: {
    entity: 'ENCOUNTER',
    label: '就诊记录',
    description: '导入历史就诊；需先存在对应门诊编号的患者。医生按姓名匹配员工，未匹配时记为当前操作人。',
    columns: [
      { key: 'chartNo', label: '门诊编号', required: true },
      { key: 'scheduledAt', label: '就诊时间', required: true, hint: '如 2025-08-01 09:30' },
      { key: 'doctor', label: '医生', aliases: ['接诊医生'] },
      { key: 'visitType', label: '就诊类型', hint: '初诊 / 复诊 / 急诊 / 牙周复查' },
      { key: 'status', label: '状态', hint: '默认已完成；可填已预约 / 已到院 / 就诊中 / 已完成 / 已取消' },
      { key: 'chair', label: '椅位' },
      { key: 'treatmentTags', label: '诊疗项目', hint: '多个用 | 分隔' },
      { key: 'notes', label: '备注' },
    ],
    samples: [['A0001', '2025-08-01 09:30', '李医生', '复诊', '已完成', '1 号椅', '洁牙', '示例：历史就诊']],
  },
  MEDICAL_RECORD: {
    entity: 'MEDICAL_RECORD',
    label: '病历记录',
    description: '按门诊编号 + 就诊日期写入病历文本；能匹配到同日就诊则更新该次病历，匹配不到时补建一条已完成就诊。',
    columns: [
      { key: 'chartNo', label: '门诊编号', required: true },
      { key: 'date', label: '就诊日期', required: true, hint: '如 2025-08-01' },
      { key: 'doctor', label: '医生' },
      { key: 'chiefComplaint', label: '主诉' },
      { key: 'diagnosis', label: '诊断', aliases: ['现病史/诊断'] },
      { key: 'treatment', label: '治疗计划', aliases: ['处置', '治疗方案'] },
      { key: 'notes', label: '医嘱', aliases: ['备注'] },
    ],
    samples: [['A0001', '2025-08-01', '李医生', '右下后牙冷热痛 3 天', '46 慢性牙髓炎', '建议根管治疗', '避免患侧咀嚼']],
  },
  FINANCE: {
    entity: 'FINANCE',
    label: '收费记录',
    description: '导入实际收付款流水，金额按元填写并转换为整数分；重复行（同日期+金额+摘要）自动跳过。',
    columns: [
      { key: 'occurredAt', label: '日期', required: true, hint: '如 2025-08-01，不晚于今天' },
      { key: 'type', label: '类型', required: true, hint: '收入 / 支出' },
      { key: 'category', label: '分类', hint: '如 治疗/修复收入、技工加工费；留空按其他处理' },
      { key: 'amount', label: '金额（元）', required: true, hint: '最多两位小数' },
      { key: 'paymentMethod', label: '支付方式', hint: '现金 / 微信 / 支付宝 / 银行卡 / 银行转账' },
      { key: 'summary', label: '摘要', aliases: ['事项'], required: true },
      { key: 'counterparty', label: '往来单位', aliases: ['经办人'] },
      { key: 'chartNo', label: '门诊编号' },
      { key: 'referenceNo', label: '关联单号' },
      { key: 'note', label: '备注' },
    ],
    samples: [['2025-08-01', '收入', '治疗 / 修复收入', '1200', '微信', '46 根管治疗首期', '', 'A0001', 'RC-20250801', '']],
  },
  FOLLOW_UP: {
    entity: 'FOLLOW_UP',
    label: '回访记录',
    description: '导入随访计划或已完成回访；已完成的行需填写回访结果。',
    columns: [
      { key: 'chartNo', label: '门诊编号', required: true },
      { key: 'dueDate', label: '计划日期', required: true, hint: '如 2025-09-01' },
      { key: 'type', label: '类型', hint: '牙周复查 / 复诊 / 报告沟通 / 资料补充' },
      { key: 'assignee', label: '负责员工' },
      { key: 'status', label: '状态', hint: '待随访 / 已完成 / 已取消；默认待随访' },
      { key: 'result', label: '回访结果', hint: '状态为已完成时必填' },
      { key: 'note', label: '备注' },
    ],
    samples: [['A0001', '2025-09-01', '牙周复查', '李医生', '待随访', '', '洁牙后 1 个月复查']],
  },
  INVENTORY: {
    entity: 'INVENTORY',
    label: '库房物资',
    description: '导入物资档案与期初库存；物资编号已存在的行自动跳过。批号与有效期请在建档后通过入库登记。',
    columns: [
      { key: 'sku', label: '物资编号', required: true },
      { key: 'name', label: '物资名称', required: true },
      { key: 'category', label: '分类', hint: '一次性耗材 / 口腔材料 / 药品 / 器械 / 办公用品 / 其他' },
      { key: 'specification', label: '规格' },
      { key: 'unit', label: '单位', required: true },
      { key: 'initialStock', label: '期初库存' },
      { key: 'lowStockThreshold', label: '低库存阈值' },
      { key: 'upperStockThreshold', label: '库存上限' },
      { key: 'location', label: '存放库位', aliases: ['库位'] },
      { key: 'supplier', label: '供货者', aliases: ['供应商'] },
      { key: 'manufacturer', label: '生产企业' },
      { key: 'approvalNo', label: '注册证号', aliases: ['注册证/备案编号'] },
      { key: 'trackBatch', label: '批号管理', hint: '是 / 否' },
      { key: 'expiryWarnDays', label: '效期预警天数' },
      { key: 'note', label: '备注' },
    ],
    samples: [['CONS-GLOVE-M', '一次性检查手套', '一次性耗材', 'M 码 / 100 只盒', '盒', '20', '10', '100', '一楼耗材柜 A02', '示例供货商', '示例生产企业', '', '否', '90', '']],
  },
  LAB_FACTORY: {
    entity: 'LAB_FACTORY',
    label: '加工厂档案',
    description: '导入合作加工厂名单；同名加工厂自动跳过。',
    columns: [
      { key: 'name', label: '加工厂名称', required: true },
      { key: 'contactName', label: '联系人' },
      { key: 'phone', label: '电话' },
      { key: 'address', label: '地址' },
      { key: 'defaultLeadDays', label: '默认加工周期（天）' },
      { key: 'note', label: '备注' },
    ],
    samples: [['示例义齿加工厂', '王师傅', '13800000000', '示例地址', '7', '']],
  },
  LAB_ORDER: {
    entity: 'LAB_ORDER',
    label: '技加工记录',
    description: '兼容旧门诊系统「技加工记录」Excel；CSV 请使用历史 Excel 或按页面预览字段整理。',
    columns: [
      { key: 'chartNo', label: '病历号', required: true },
      { key: 'visitAt', label: '就诊时间', required: true },
      { key: 'labName', label: '加工单位', required: true },
      { key: 'content', label: '加工内容' },
    ],
    samples: [['A0001', '2026-08-01 09:30', '示例义齿加工厂', '全瓷冠 1 颗']],
  },
};

export type ImportRowStatus = 'NEW' | 'UPDATE' | 'SKIP' | 'ERROR';

export interface ImportRowResult {
  line: number;
  label: string;
  status: ImportRowStatus;
  messages: string[];
  payload?: unknown;
}

export interface ImportPreview {
  entity: ImportEntity;
  fileName: string;
  headerErrors: string[];
  rows: ImportRowResult[];
  /** 旧门诊系统 Excel 的附加信息。 */
  legacy?: { kind: string; sheetName: string; detailRows?: number };
}

export interface ImportResult {
  created: number;
  /** 历史 Excel 中发生更新的行数；原 CSV 导入不区分更新。 */
  updated?: number;
  skipped: number;
  failed: Array<{ line: number; label: string; message: string }>;
}

function escapeCsv(value: string): string {
  return /[",\n\r]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value;
}

export function downloadImportTemplate(entity: ImportEntity): void {
  const definition = IMPORT_DEFINITIONS[entity];
  const content = '\uFEFF' + [
    definition.columns.map((column) => column.label),
    ...definition.samples,
  ].map((row) => row.map(escapeCsv).join(',')).join('\r\n');
  downloadBlob(new Blob([content], { type: 'text/csv;charset=utf-8' }), `导入模板_${definition.label}.csv`);
}

/** 按表头自动识别文件属于哪类导入；识别不了返回 null，由用户手动指定。 */
export function detectImportEntity(text: string): ImportEntity | null {
  const table = parseCsv(text);
  if (!table.length) return null;
  const headers = table[0].map((header) => normalizeHeader(header.replace(/^\uFEFF/, '')));
  let best: { entity: ImportEntity; score: number } | null = null;
  for (const definition of Object.values(IMPORT_DEFINITIONS)) {
    let matched = 0;
    let requiredMatched = 0;
    let requiredTotal = 0;
    for (const column of definition.columns) {
      const names = [column.label, column.key, ...(column.aliases ?? [])].map(normalizeHeader);
      const hit = headers.some((header) => names.includes(header));
      if (column.required) {
        requiredTotal += 1;
        if (hit) requiredMatched += 1;
      }
      if (hit) matched += 1;
    }
    if (requiredTotal > 0 && requiredMatched < requiredTotal) continue;
    const score = matched / definition.columns.length;
    if (!best || score > best.score) best = { entity: definition.entity, score };
  }
  return best?.entity ?? null;
}

/** 读取 CSV 文件：优先按 UTF-8 解码，失败时回退 GBK，兼容 Excel 导出的中文文件。 */
export async function readCsvFile(file: File): Promise<string> {
  const buffer = await file.arrayBuffer();
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buffer);
  } catch {
    try { return new TextDecoder('gbk').decode(buffer); }
    catch { return new TextDecoder('utf-8').decode(buffer); }
  }
}

/** 支持逗号分隔、双引号转义、CRLF 与 BOM 的轻量 CSV 解析。 */
export function parseCsv(text: string): string[][] {
  const clean = text.replace(/^\uFEFF/, '');
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  for (let index = 0; index < clean.length; index += 1) {
    const char = clean[index];
    if (quoted) {
      if (char === '"') {
        if (clean[index + 1] === '"') { field += '"'; index += 1; } else { quoted = false; }
      } else {
        field += char;
      }
      continue;
    }
    if (char === '"') { quoted = true; continue; }
    if (char === ',') { row.push(field); field = ''; continue; }
    if (char === '\n') { row.push(field); rows.push(row); row = []; field = ''; continue; }
    if (char === '\r') continue;
    field += char;
  }
  if (field || row.length) { row.push(field); rows.push(row); }
  return rows.filter((cells) => cells.some((cell) => cell.trim()));
}

function normalizeHeader(value: string): string {
  return value.replace(/[\s\u3000]/g, '').replace(/[（）()]/g, '').toLowerCase();
}

function pad(value: string | number): string {
  return String(value).padStart(2, '0');
}

function validDate(year: number, month: number, day: number): string | null {
  const date = new Date(year, month - 1, day, 12);
  if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day) return null;
  return `${year}-${pad(month)}-${pad(day)}`;
}

function parseDate(raw: string): string | null {
  const value = raw.trim();
  if (!value) return null;
  const compact = /^(\d{4})(\d{2})(\d{2})$/.exec(value);
  if (compact) return validDate(Number(compact[1]), Number(compact[2]), Number(compact[3]));
  const normalized = value.replace(/[年月/.]/g, '-').replace(/日/g, '').trim();
  const match = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(normalized);
  if (!match) return null;
  return validDate(Number(match[1]), Number(match[2]), Number(match[3]));
}

function parseDateTime(raw: string): string | null {
  const value = raw.trim();
  if (!value) return null;
  const [datePart, ...rest] = value.split(/[\sT]+/);
  const date = parseDate(datePart);
  if (!date) return null;
  const timePart = rest.join(' ');
  if (!timePart) return new Date(`${date}T09:00:00`).toISOString();
  const time = /^(\d{1,2}):(\d{1,2})(?::(\d{1,2}))?$/.exec(timePart);
  if (!time) return null;
  const hours = Number(time[1]);
  const minutes = Number(time[2]);
  const seconds = Number(time[3] ?? 0);
  if (hours > 23 || minutes > 59 || seconds > 59) return null;
  return new Date(`${date}T${pad(hours)}:${pad(minutes)}:${pad(seconds)}`).toISOString();
}

function localDateKey(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function parseGender(raw: string): Patient['gender'] | null {
  const value = raw.trim();
  if (!value) return 'UNKNOWN';
  if (['男', '男性', 'M', 'MALE'].includes(value)) return 'MALE';
  if (['女', '女性', 'F', 'FEMALE'].includes(value)) return 'FEMALE';
  if (['未知', 'UNKNOWN', '其他'].includes(value)) return 'UNKNOWN';
  return null;
}

function parseEncounterStatus(raw: string): Encounter['status'] | null {
  const value = raw.trim();
  if (!value) return 'COMPLETED';
  const map: Record<string, Encounter['status']> = {
    已预约: 'BOOKED', 预约: 'BOOKED', 待就诊: 'BOOKED', BOOKED: 'BOOKED',
    已到院: 'ARRIVED', 已挂号: 'ARRIVED', ARRIVED: 'ARRIVED',
    就诊中: 'IN_PROGRESS', IN_PROGRESS: 'IN_PROGRESS',
    已完成: 'COMPLETED', 已就诊: 'COMPLETED', COMPLETED: 'COMPLETED',
    已取消: 'CANCELLED', CANCELLED: 'CANCELLED',
  };
  return map[value.toUpperCase()] ?? map[value] ?? null;
}

function parseVisitType(raw: string): Encounter['visitType'] | null {
  const value = raw.trim();
  if (!value) return 'NEW';
  const map: Record<string, Encounter['visitType']> = {
    初诊: 'NEW', NEW: 'NEW', 复诊: 'FOLLOW_UP', FOLLOW_UP: 'FOLLOW_UP',
    急诊: 'EMERGENCY', EMERGENCY: 'EMERGENCY', 牙周复查: 'HYGIENE', 洁牙: 'HYGIENE', HYGIENE: 'HYGIENE',
  };
  return map[value.toUpperCase()] ?? map[value] ?? null;
}

const FINANCE_CATEGORY_ENTRIES: Array<{ value: FinanceCategory; label: string; type: 'INCOME' | 'EXPENSE' }> = [
  { value: 'TREATMENT', label: '治疗/修复收入', type: 'INCOME' },
  { value: 'EXAM', label: '检查/影像收入', type: 'INCOME' },
  { value: 'HYGIENE', label: '洁牙/牙周收入', type: 'INCOME' },
  { value: 'MEDICINE', label: '药品/耗材销售收入', type: 'INCOME' },
  { value: 'OTHER_INCOME', label: '其他收入', type: 'INCOME' },
  { value: 'REFUND', label: '患者退款', type: 'EXPENSE' },
  { value: 'LAB', label: '技工加工费', type: 'EXPENSE' },
  { value: 'MATERIAL', label: '耗材/药品采购', type: 'EXPENSE' },
  { value: 'SALARY', label: '人员薪酬', type: 'EXPENSE' },
  { value: 'RENT', label: '房租/物业', type: 'EXPENSE' },
  { value: 'UTILITIES', label: '水电/网络', type: 'EXPENSE' },
  { value: 'MARKETING', label: '市场推广', type: 'EXPENSE' },
  { value: 'EQUIPMENT', label: '设备/维修', type: 'EXPENSE' },
  { value: 'OTHER_EXPENSE', label: '其他支出', type: 'EXPENSE' },
];

function normalizeText(value: string): string {
  return value.replace(/[\s\u3000]/g, '');
}

function parsePayment(raw: string): FinancePaymentMethod | null {
  const value = normalizeText(raw);
  if (!value) return 'OTHER';
  const map: Record<string, FinancePaymentMethod> = {
    现金: 'CASH', CASH: 'CASH', 微信: 'WECHAT', 微信支付: 'WECHAT', WECHAT: 'WECHAT',
    支付宝: 'ALIPAY', ALIPAY: 'ALIPAY', 银行卡: 'BANK_CARD', 刷卡: 'BANK_CARD', BANK_CARD: 'BANK_CARD',
    银行转账: 'BANK_TRANSFER', 转账: 'BANK_TRANSFER', BANK_TRANSFER: 'BANK_TRANSFER',
    其他: 'OTHER', 其他方式: 'OTHER', OTHER: 'OTHER',
  };
  return map[value] ?? map[value.toUpperCase()] ?? null;
}

function parseFollowUpType(raw: string): FollowUp['type'] | null {
  const value = normalizeText(raw);
  if (!value) return 'PERIODONTAL';
  const map: Record<string, FollowUp['type']> = {
    牙周复查: 'PERIODONTAL', 牙周: 'PERIODONTAL', PERIODONTAL: 'PERIODONTAL',
    复诊: 'VISIT', 回访: 'VISIT', 就诊回访: 'VISIT', VISIT: 'VISIT',
    术后回访: 'POST_OP', 术后: 'POST_OP', POST_OP: 'POST_OP',
    报告沟通: 'REPORT', 报告: 'REPORT', REPORT: 'REPORT',
    资料补充: 'MATERIAL', 资料: 'MATERIAL', MATERIAL: 'MATERIAL',
  };
  return map[value] ?? map[value.toUpperCase()] ?? null;
}

function parseFollowUpStatus(raw: string): FollowUp['status'] | null {
  const value = normalizeText(raw);
  if (!value) return 'PENDING';
  const map: Record<string, FollowUp['status']> = {
    待随访: 'PENDING', 未完成: 'PENDING', 待办: 'PENDING', PENDING: 'PENDING',
    已完成: 'DONE', 完成: 'DONE', DONE: 'DONE', 已取消: 'CANCELLED', CANCELLED: 'CANCELLED',
  };
  return map[value] ?? map[value.toUpperCase()] ?? null;
}

function parseInventoryCategory(raw: string): InventoryCategory {
  const value = normalizeText(raw);
  if (!value) return 'CONSUMABLE';
  if (value.includes('一次性') || value.includes('耗材')) return 'CONSUMABLE';
  if (value.includes('材料')) return 'MATERIAL';
  if (value.includes('药')) return 'MEDICINE';
  if (value.includes('器械') || value.includes('工具')) return 'INSTRUMENT';
  if (value.includes('办公')) return 'OFFICE';
  if (value.includes('其他')) return 'OTHER';
  const map: Record<string, InventoryCategory> = {
    CONSUMABLE: 'CONSUMABLE', MATERIAL: 'MATERIAL', MEDICINE: 'MEDICINE',
    INSTRUMENT: 'INSTRUMENT', OFFICE: 'OFFICE', OTHER: 'OTHER',
  };
  return map[value.toUpperCase()] ?? 'OTHER';
}

function parseBool(raw: string): boolean {
  const value = normalizeText(raw).toLowerCase();
  return ['是', 'yes', 'y', 'true', '1', '开启'].includes(value);
}

function parseNumberOrNull(raw: string, label: string, errors: string[]): number | undefined {
  const value = raw.trim();
  if (!value) return undefined;
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 0) { errors.push(`${label}需为不小于 0 的数字。`); return undefined; }
  return parsed;
}

interface ImportContext {
  patients: Patient[];
  users: Map<string, string>;
  factors: Set<string>;
  encounters: Encounter[];
  financeKeys: Set<string>;
  inventorySkus: Set<string>;
  labNames: Set<string>;
  followUpKeys: Set<string>;
}

function blank(raw: string): boolean {
  return !raw.trim();
}

function parsePatientRow(get: (key: string) => string, context: ImportContext): {
  errors: string[]; skip?: string; payload?: unknown; label: string;
} {
  const errors: string[] = [];
  const chartNo = get('chartNo').trim();
  const name = get('name').trim();
  const label = `${name || '未填姓名'}（${chartNo || '无编号'}）`;
  if (blank(chartNo)) errors.push('缺少门诊编号。');
  if (blank(name)) errors.push('缺少姓名。');
  const gender = parseGender(get('gender'));
  if (gender === null) errors.push('性别只能填写 男 / 女 / 未知。');
  const birthDateRaw = get('birthDate').trim();
  const birthDate = birthDateRaw ? parseDate(birthDateRaw) : undefined;
  if (birthDateRaw && !birthDate) errors.push('出生日期格式无法识别，请用 1990-05-01。');
  if (birthDate && birthDate > todayLocal()) errors.push('出生日期不能晚于今天。');
  const ageRaw = get('age').trim();
  const age = ageRaw ? Number(ageRaw) : undefined;
  if (ageRaw && (!Number.isInteger(age) || (age ?? 0) < 0 || (age ?? 0) > 120)) errors.push('年龄需为 0–120 的整数。');
  if (errors.length) return { errors, label };
  const key = chartNo.toLowerCase();
  if (context.patients.some((patient) => patient.chartNo.toLowerCase() === key)) {
    return { errors: [], skip: '门诊编号已存在，跳过。', label };
  }
  if (context.factors.has(`chart:${key}`)) return { errors: ['文件内门诊编号重复。'], label };
  context.factors.add(`chart:${key}`);
  return {
    errors: [],
    label,
    payload: {
      chartNo,
      name,
      gender: gender ?? 'UNKNOWN',
      birthDate,
      age: birthDate ? undefined : age,
      phone: get('phone').trim() || undefined,
      secondaryPhone: get('secondaryPhone').trim() || undefined,
      idNumber: get('idNumber').trim() || undefined,
      sourceChannel: get('sourceChannel').trim() || undefined,
      groupName: get('groupName').trim() || undefined,
      occupation: get('occupation').trim() || undefined,
      address: get('address').trim() || undefined,
      allergies: get('allergies').trim() || undefined,
      medicalHistory: get('medicalHistory').trim() || undefined,
      notes: get('notes').trim() || undefined,
      tags: get('tags').split(/[|｜,，]/).map((tag) => tag.trim()).filter(Boolean),
      source: '批量导入',
    },
  };
}

function findPatient(context: ImportContext, chartNo: string): Patient | undefined {
  const key = chartNo.trim().toLowerCase();
  if (!key) return undefined;
  return context.patients.find((patient) => patient.chartNo.toLowerCase() === key && patient.status !== 'MERGED');
}

function parseEncounterRow(get: (key: string) => string, context: ImportContext): {
  errors: string[]; skip?: string; payload?: unknown; label: string;
} {
  const errors: string[] = [];
  const chartNo = get('chartNo').trim();
  const patient = findPatient(context, chartNo);
  const scheduledRaw = get('scheduledAt').trim();
  const scheduledAt = scheduledRaw ? parseDateTime(scheduledRaw) : null;
  const label = `${patient?.name ?? (chartNo || '未知患者')}（${chartNo || '无编号'}）`;
  if (!patient) errors.push('未找到该门诊编号的患者，请先导入患者档案。');
  if (!scheduledAt) errors.push('就诊时间格式无法识别，请用 2025-08-01 09:30。');
  const visitType = parseVisitType(get('visitType'));
  if (visitType === null) errors.push('就诊类型只能填写 初诊 / 复诊 / 急诊 / 牙周复查。');
  const status = parseEncounterStatus(get('status'));
  if (status === null) errors.push('就诊状态无法识别。');
  if (errors.length) return { errors, label };
  const duplicate = context.encounters.some((encounter) =>
    encounter.patientId === patient!.id && encounter.scheduledAt === scheduledAt);
  if (duplicate) return { errors: [], skip: '同一患者该时间点已有就诊记录，跳过。', label };
  const doctorName = get('doctor').trim();
  const dentistId = context.users.get(doctorName) ?? '';
  return {
    errors: [],
    label: `${label} · ${scheduledRaw}`,
    payload: {
      patientId: patient!.id,
      dentistId,
      scheduledAt: scheduledAt!,
      visitType: visitType ?? 'NEW',
      status: status ?? 'COMPLETED',
      chair: get('chair').trim() || undefined,
      notes: get('notes').trim() || undefined,
      treatmentTags: get('treatmentTags').split(/[|｜,，]/).map((tag) => tag.trim()).filter(Boolean),
    } satisfies EncounterInput,
  };
}

function parseMedicalRecordRow(get: (key: string) => string, context: ImportContext): {
  errors: string[]; skip?: string; payload?: unknown; label: string;
} {
  const errors: string[] = [];
  const chartNo = get('chartNo').trim();
  const patient = findPatient(context, chartNo);
  const date = parseDate(get('date'));
  const label = `${patient?.name ?? (chartNo || '未知患者')}（${chartNo || '无编号'}）`;
  if (!patient) errors.push('未找到该门诊编号的患者，请先导入患者档案。');
  if (!date) errors.push('就诊日期格式无法识别，请用 2025-08-01。');
  if (date && date > todayLocal()) errors.push('就诊日期不能晚于今天。');
  const chiefComplaint = get('chiefComplaint').trim();
  const diagnosis = get('diagnosis').trim();
  const treatment = get('treatment').trim();
  if (!chiefComplaint && !diagnosis && !treatment) errors.push('主诉、诊断、治疗计划至少填写一项。');
  if (errors.length) return { errors, label };
  const key = `${patient!.id}:${date}`;
  if (context.factors.has(`record:${key}`)) return { errors: ['文件内同一患者同一天出现多条病历。'], label };
  context.factors.add(`record:${key}`);
  const existing = context.encounters.find((encounter) =>
    encounter.patientId === patient!.id && localDateKey(encounter.scheduledAt) === date);
  const doctorName = get('doctor').trim();
  return {
    errors: [],
    label: `${label} · ${date}`,
    payload: {
      encounterId: existing?.id,
      patientId: patient!.id,
      dentistId: context.users.get(doctorName) ?? '',
      scheduledAt: existing?.scheduledAt ?? new Date(`${date}T09:00:00`).toISOString(),
      chiefComplaint: chiefComplaint || undefined,
      diagnosis: diagnosis || undefined,
      treatment: treatment || undefined,
      notes: get('notes').trim() || undefined,
    },
  };
}

function parseFinanceRow(get: (key: string) => string, context: ImportContext): {
  errors: string[]; skip?: string; payload?: unknown; label: string;
} {
  const errors: string[] = [];
  const typeRaw = normalizeText(get('type'));
  const type = typeRaw === '收入' || typeRaw.toUpperCase() === 'INCOME' ? 'INCOME'
    : typeRaw === '支出' || typeRaw.toUpperCase() === 'EXPENSE' ? 'EXPENSE' : null;
  if (!type) errors.push('类型只能填写 收入 或 支出。');
  const occurredAt = parseDate(get('occurredAt'));
  if (!occurredAt) errors.push('日期格式无法识别，请用 2025-08-01。');
  if (occurredAt && occurredAt > todayLocal()) errors.push('日期不能晚于今天。');
  const amountRaw = get('amount').trim();
  const amountFen = parseAmountToFen(amountRaw);
  if (amountFen === null) errors.push('金额需为大于 0、最多两位小数的数字。');
  const summary = get('summary').trim();
  if (!summary) errors.push('请填写摘要。');
  const categoryRaw = normalizeText(get('category'));
  let category: FinanceCategory | undefined;
  if (categoryRaw) {
    const matched = FINANCE_CATEGORY_ENTRIES.find((entry) =>
      normalizeText(entry.label) === categoryRaw
      || normalizeText(entry.label).includes(categoryRaw)
      || categoryRaw.includes(normalizeText(entry.label))
      || entry.value === categoryRaw.toUpperCase());
    if (!matched || (type && matched.type !== type)) {
      errors.push('分类与收支类型不匹配，请核对分类名称。');
    } else {
      category = matched.value;
    }
  }
  const paymentMethod = parsePayment(get('paymentMethod'));
  if (paymentMethod === null) errors.push('支付方式无法识别。');
  const label = `${get('occurredAt').trim() || '无日期'} · ${summary || '无摘要'}`;
  if (errors.length) return { errors, label };
  const patient = findPatient(context, get('chartNo'));
  if (get('chartNo').trim() && !patient) return { errors: ['未找到该门诊编号的患者；如为无关患者收入请留空。'], label };
  const duplicateKey = `${occurredAt}|${amountFen}|${summary}`;
  if (context.financeKeys.has(duplicateKey)) return { errors: [], skip: '同日期、同金额、同摘要已存在，跳过。', label };
  context.financeKeys.add(duplicateKey);
  return {
    errors: [],
    label,
    payload: {
      type: type!,
      category: category ?? (type === 'INCOME' ? 'OTHER_INCOME' : 'OTHER_EXPENSE'),
      amountFen: amountFen!,
      occurredAt: occurredAt!,
      paymentMethod: paymentMethod ?? 'OTHER',
      summary,
      counterparty: get('counterparty').trim() || undefined,
      patientId: patient?.id,
      referenceNo: get('referenceNo').trim() || undefined,
      note: get('note').trim() || undefined,
    },
  };
}

function parseFollowUpRow(get: (key: string) => string, context: ImportContext): {
  errors: string[]; skip?: string; payload?: unknown; label: string;
} {
  const errors: string[] = [];
  const chartNo = get('chartNo').trim();
  const patient = findPatient(context, chartNo);
  const dueDate = parseDate(get('dueDate'));
  const label = `${patient?.name ?? (chartNo || '未知患者')}（${chartNo || '无编号'}）`;
  if (!patient) errors.push('未找到该门诊编号的患者，请先导入患者档案。');
  if (!dueDate) errors.push('计划日期格式无法识别，请用 2025-09-01。');
  const type = parseFollowUpType(get('type'));
  if (type === null) errors.push('随访类型无法识别。');
  const status = parseFollowUpStatus(get('status'));
  if (status === null) errors.push('随访状态无法识别。');
  const result = get('result').trim();
  if (status === 'DONE' && !result) errors.push('状态为已完成时必须填写回访结果。');
  if (status === 'CANCELLED') return { errors: [], skip: '已取消的随访不导入。', label };
  if (errors.length) return { errors, label };
  const key = `${patient!.id}:${dueDate}:${type}`;
  if (context.followUpKeys.has(key)) return { errors: [], skip: '同一患者同类型同计划日期已存在，跳过。', label };
  context.followUpKeys.add(key);
  return {
    errors: [],
    label: `${label} · ${dueDate}`,
    payload: {
      patientId: patient!.id,
      dueDate: dueDate!,
      type: type!,
      status: status ?? 'PENDING',
      assigneeId: context.users.get(get('assignee').trim()),
      note: get('note').trim() || undefined,
      result: result || undefined,
    },
  };
}

function parseInventoryRow(get: (key: string) => string, context: ImportContext): {
  errors: string[]; skip?: string; payload?: unknown; label: string;
} {
  const errors: string[] = [];
  const sku = get('sku').trim();
  const name = get('name').trim();
  const unit = get('unit').trim();
  const label = `${name || '未填名称'}（${sku || '无编号'}）`;
  if (!sku) errors.push('缺少物资编号。');
  if (!name) errors.push('缺少物资名称。');
  if (!unit) errors.push('缺少单位。');
  const initialStock = parseNumberOrNull(get('initialStock'), '期初库存', errors);
  const lowStockThreshold = parseNumberOrNull(get('lowStockThreshold'), '低库存阈值', errors);
  const upperStockThreshold = parseNumberOrNull(get('upperStockThreshold'), '库存上限', errors);
  const expiryWarnDays = parseNumberOrNull(get('expiryWarnDays'), '效期预警天数', errors);
  if (errors.length) return { errors, label };
  if (context.inventorySkus.has(sku.toLowerCase())) {
    return { errors: [], skip: '物资编号已存在，跳过。', label };
  }
  context.inventorySkus.add(sku.toLowerCase());
  return {
    errors: [],
    label,
    payload: {
      sku,
      name,
      category: parseInventoryCategory(get('category')),
      specification: get('specification').trim() || undefined,
      unit,
      initialStock: initialStock ?? 0,
      lowStockThreshold: lowStockThreshold ?? 0,
      upperStockThreshold: upperStockThreshold ?? 0,
      expiryWarnDays: expiryWarnDays ?? 90,
      trackBatch: parseBool(get('trackBatch')),
      location: get('location').trim() || undefined,
      supplier: get('supplier').trim() || undefined,
      manufacturer: get('manufacturer').trim() || undefined,
      approvalNo: get('approvalNo').trim() || undefined,
      note: get('note').trim() || undefined,
    },
  };
}

function parseLabFactoryRow(get: (key: string) => string, context: ImportContext): {
  errors: string[]; skip?: string; payload?: unknown; label: string;
} {
  const errors: string[] = [];
  const name = get('name').trim();
  const label = name || '未填名称';
  if (!name) errors.push('缺少加工厂名称。');
  const leadRaw = get('defaultLeadDays').trim();
  const defaultLeadDays = leadRaw ? Number(leadRaw) : undefined;
  if (leadRaw && (!Number.isInteger(defaultLeadDays) || (defaultLeadDays ?? 0) < 1 || (defaultLeadDays ?? 0) > 365)) {
    errors.push('默认加工周期需为 1–365 的整数天。');
  }
  if (errors.length) return { errors, label };
  if (context.labNames.has(name.toLowerCase())) return { errors: [], skip: '同名加工厂已存在，跳过。', label };
  context.labNames.add(name.toLowerCase());
  return {
    errors: [],
    label,
    payload: {
      name,
      contactName: get('contactName').trim() || undefined,
      phone: get('phone').trim() || undefined,
      address: get('address').trim() || undefined,
      defaultLeadDays,
      note: get('note').trim() || undefined,
      active: true,
    },
  };
}

export async function analyzeImport(
  entity: ImportEntity, text: string, fileName: string,
): Promise<ImportPreview> {
  const definition = IMPORT_DEFINITIONS[entity];
  const table = parseCsv(text);
  if (table.length < 2) {
    return { entity, fileName, headerErrors: ['文件为空或只有表头，没有可导入的数据行。'], rows: [] };
  }
  const headers = table[0].map((header) => header.replace(/^\uFEFF/, '').trim());
  const indexByKey = new Map<string, number>();
  const headerErrors: string[] = [];
  for (const column of definition.columns) {
    const names = [column.label, column.key, ...(column.aliases ?? [])].map(normalizeHeader);
    const index = headers.findIndex((header) => names.includes(normalizeHeader(header)));
    if (index >= 0) indexByKey.set(column.key, index);
    else if (column.required) headerErrors.push(`缺少必填列「${column.label}」。`);
  }

  const [patients, users, encounters, finance, inventory, factories, followUps] = await Promise.all([
    db.patients.toArray(),
    db.users.toArray(),
    db.encounters.toArray(),
    db.financeTransactions.toArray(),
    db.inventoryItems.toArray(),
    db.labFactories.toArray(),
    db.followUps.toArray(),
  ]);
  const context: ImportContext = {
    patients,
    users: new Map(users.filter((user) => user.active).map((user) => [user.name.trim(), user.id])),
    factors: new Set<string>(),
    encounters,
    financeKeys: new Set(finance.filter((item) => item.status === 'ACTIVE')
      .map((item) => `${item.occurredAt}|${item.amountFen}|${item.summary}`)),
    inventorySkus: new Set(inventory.map((item) => item.sku.toLowerCase())),
    labNames: new Set(factories.map((item) => item.name.trim().toLowerCase())),
    followUpKeys: new Set(followUps.filter((item) => item.status !== 'CANCELLED')
      .map((item) => `${item.patientId}:${item.dueDate}:${item.type}`)),
  };

  const rows: ImportRowResult[] = [];
  if (!headerErrors.length) {
    for (let index = 1; index < table.length; index += 1) {
      const cells = table[index];
      const get = (key: string) => {
        const position = indexByKey.get(key);
        return position === undefined ? '' : (cells[position] ?? '');
      };
      let parsed: { errors: string[]; skip?: string; payload?: unknown; label: string };
      switch (entity) {
        case 'PATIENT': parsed = parsePatientRow(get, context); break;
        case 'ENCOUNTER': parsed = parseEncounterRow(get, context); break;
        case 'MEDICAL_RECORD': parsed = parseMedicalRecordRow(get, context); break;
        case 'FINANCE': parsed = parseFinanceRow(get, context); break;
        case 'FOLLOW_UP': parsed = parseFollowUpRow(get, context); break;
        case 'INVENTORY': parsed = parseInventoryRow(get, context); break;
        case 'LAB_FACTORY': parsed = parseLabFactoryRow(get, context); break;
        case 'LAB_ORDER': parsed = { errors: ['技加工记录请直接选择旧系统 .xlsx 文件，以保留完整字段。'], label: get('chartNo') }; break;
        default: parsed = { errors: ['未知的导入类型。'], label: '' };
      }
      const status: ImportRowStatus = parsed.errors.length ? 'ERROR' : parsed.skip ? 'SKIP' : 'NEW';
      rows.push({
        line: index + 1,
        label: parsed.label,
        status,
        messages: parsed.errors.length ? parsed.errors : parsed.skip ? [parsed.skip] : [],
        payload: parsed.payload,
      });
    }
  }
  return { entity, fileName, headerErrors, rows };
}

export async function commitImport(preview: ImportPreview, actorId: string): Promise<ImportResult> {
  await requirePermission(actorId, 'action.dataManage', '当前员工没有批量导入数据权限。');
  const result: ImportResult = { created: 0, skipped: 0, failed: [] };
  for (const row of preview.rows) {
    if (row.status === 'SKIP') { result.skipped += 1; continue; }
    if (row.status === 'ERROR' || !row.payload) { result.skipped += 1; continue; }
    try {
      if (preview.entity === 'PATIENT') {
        await savePatient(row.payload as Parameters<typeof savePatient>[0], actorId);
      } else if (preview.entity === 'ENCOUNTER') {
        const input = row.payload as EncounterInput & { dentistId?: string };
        await saveEncounter({ ...input, dentistId: input.dentistId || actorId }, actorId, { historicalImport: true });
      } else if (preview.entity === 'MEDICAL_RECORD') {
        const input = row.payload as {
          encounterId?: string; patientId: string; dentistId: string; scheduledAt: string;
          chiefComplaint?: string; diagnosis?: string; treatment?: string; notes?: string;
        };
        const existing = input.encounterId ? await db.encounters.get(input.encounterId) : undefined;
        await saveEncounter({
          id: existing?.id,
          patientId: input.patientId,
          dentistId: existing?.dentistId ?? (input.dentistId || actorId),
          scheduledAt: existing?.scheduledAt ?? input.scheduledAt,
          visitType: existing?.visitType ?? 'NEW',
          status: existing?.status ?? 'COMPLETED',
          durationMinutes: existing?.durationMinutes,
          chiefComplaint: input.chiefComplaint ?? existing?.chiefComplaint,
          diagnosis: input.diagnosis ?? existing?.diagnosis,
          treatment: input.treatment ?? existing?.treatment,
          notes: input.notes ?? existing?.notes,
          chair: existing?.chair,
          recordWrittenAt: nowIso(),
          recordHasContent: [input.chiefComplaint, input.diagnosis, input.treatment, input.notes]
            .some((value) => value?.trim()),
        }, actorId, { historicalImport: true });
      } else if (preview.entity === 'FINANCE') {
        await saveFinanceTransaction(row.payload as Parameters<typeof saveFinanceTransaction>[0], actorId);
      } else if (preview.entity === 'FOLLOW_UP') {
        const input = row.payload as Parameters<typeof saveFollowUp>[0] & {
          status?: FollowUp['status']; result?: string;
        };
        const saved = await saveFollowUp(input, actorId);
        if (input.status === 'DONE') {
          const timestamp = new Date().toISOString();
          const updated: FollowUp = {
            ...saved,
            status: 'DONE',
            result: input.result,
            completedAt: timestamp,
            updatedAt: timestamp,
            syncVersion: saved.syncVersion + 1,
          };
          await db.followUps.put(updated);
          await queueUpsert('FollowUp', updated);
        }
      } else if (preview.entity === 'INVENTORY') {
        await saveInventoryItem(row.payload as Parameters<typeof saveInventoryItem>[0], actorId);
      } else if (preview.entity === 'LAB_FACTORY') {
        await saveLabFactory(row.payload as Parameters<typeof saveLabFactory>[0], actorId);
      }
      result.created += 1;
    } catch (error) {
      result.failed.push({
        line: row.line,
        label: row.label,
        message: error instanceof BusinessError ? error.message : error instanceof Error ? error.message : '导入失败',
      });
    }
  }
  await recordAudit({
    actorId,
    action: 'IMPORT',
    entityType: 'DataImport',
    entityId: `${preview.entity}-${Date.now()}`,
    summary: `批量导入${IMPORT_DEFINITIONS[preview.entity].label}：成功 ${result.created} 行，跳过 ${result.skipped} 行，失败 ${result.failed.length} 行`,
    after: { fileName: preview.fileName, entity: preview.entity, ...result },
    source: 'IMPORT',
  });
  return result;
}
