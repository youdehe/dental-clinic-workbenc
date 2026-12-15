import * as XLSX from 'xlsx';
import { db } from '@/data/db';
import type { RecordTemplate, RecordTemplateType, RecordTextField } from '@/domain/types';
import { nowIso } from './id';
import { RECORD_FIELD_KEYS, RECORD_FIELD_LABELS } from './recordSettingsService';
import { recordAudit } from './audit';
import { baseFields, BusinessError, queueUpsert, requireActor } from './repository';

/**
 * 外部病历模板导入：先解析为统一行，再与现有模板逐字段比较，用户确认后才写入。
 * 本服务不修改病历字段规则、不覆盖已保存病历，也不会删除门诊已有模板。
 */

export const TEMPLATE_IMPORT_HEADERS = [
  '模板名称', '模板类型', '状态', ...RECORD_FIELD_KEYS.map((key) => RECORD_FIELD_LABELS[key]),
] as const;

export interface ParsedTemplateRow {
  rowNumber: number;
  name: string;
  category: string;
  active: boolean;
  values: Record<RecordTextField, string>;
  /** 文件中实际存在的病历字段列；未提供的列不参与对比和更新，避免被误当成清空。 */
  providedFields: RecordTextField[];
  errors: string[];
}

export interface TemplateImportParseResult {
  rows: ParsedTemplateRow[];
  headers: string[];
  /** 未识别但也不影响导入的列，供向导提示。 */
  ignoredHeaders: string[];
  mapping: Partial<Record<'name' | 'category' | 'active' | RecordTextField, string>>;
  fileName: string;
}

const HEADER_ALIASES: Record<string, string> = {
  模板名称: 'name', 名称: 'name', 模板名: 'name', 病历模板名称: 'name', templateName: 'name', name: 'name',
  模板类型: 'category', 分类: 'category', 类型: 'category', 模板分类: 'category', 科室: 'category', category: 'category',
  状态: 'active', 启用状态: 'active', 是否启用: 'active', active: 'active',
};

for (const key of RECORD_FIELD_KEYS) {
  HEADER_ALIASES[RECORD_FIELD_LABELS[key]] = key;
}
Object.assign(HEADER_ALIASES, {
  主诉内容: 'chiefComplaint', 现病史内容: 'presentIllness', 既往史内容: 'pastHistory', 过敏史内容: 'allergies',
  口腔检查所见: 'oralExam', 检查: 'oralExam', 辅助检查结果: 'auxiliaryExam', 诊断结果: 'diagnosis',
  治疗计划: 'treatmentPlan', 处置内容: 'treatment', 治疗内容: 'treatment', 医嘱内容: 'orders', 备注内容: 'notes',
  chiefComplaint: 'chiefComplaint', presentIllness: 'presentIllness', pastHistory: 'pastHistory', allergies: 'allergies',
  oralExam: 'oralExam', auxiliaryExam: 'auxiliaryExam', diagnosis: 'diagnosis', treatmentPlan: 'treatmentPlan',
  treatment: 'treatment', orders: 'orders', notes: 'notes',
});

function normalizeHeader(value: unknown): string {
  return String(value ?? '').replace(/^\uFEFF/, '').replace(/[\s*：:]/g, '').trim();
}

function cellText(value: unknown): string {
  if (value === null || value === undefined) return '';
  return String(value).trim();
}

function parseActive(value: string): boolean {
  return !/^(停用|禁用|否|0|false|inactive)$/i.test(value.trim());
}

/** 名称仅用于匹配时做兼容归一；写入仍保留用户原名称。 */
function normalizeTemplateName(value: string): string {
  return value.normalize('NFKC').replace(/\s+/g, '').toLocaleLowerCase('zh-CN');
}

function normalizeCategoryName(value: string): string {
  return value.normalize('NFKC').replace(/\s+/g, '');
}

/** Excel 导出的中文 CSV 可能是 UTF-8 或 GBK；优先严格 UTF-8，失败后按 GB18030 解码。 */
function readImportWorkbook(fileName: string, buffer: ArrayBuffer) {
  if (!/\.csv$/i.test(fileName)) return XLSX.read(buffer, { type: 'array', cellDates: false });
  const bytes = new Uint8Array(buffer);
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    try { text = new TextDecoder('gb18030').decode(bytes); }
    catch { text = new TextDecoder('utf-8').decode(bytes); }
  }
  return XLSX.read(text.replace(/^\uFEFF/, ''), { type: 'string', cellDates: false });
}

function emptyValues(): Record<RecordTextField, string> {
  return Object.fromEntries(RECORD_FIELD_KEYS.map((key) => [key, ''])) as Record<RecordTextField, string>;
}

export function suggestHeaderMapping(headers: string[]): TemplateImportParseResult['mapping'] {
  const mapping: TemplateImportParseResult['mapping'] = {};
  const used = new Set<string>();
  for (const header of headers) {
    const normalized = normalizeHeader(header);
    const target = HEADER_ALIASES[normalized] ?? HEADER_ALIASES[normalized.toLowerCase()];
    if (!target || used.has(target)) continue;
    mapping[target as keyof NonNullable<TemplateImportParseResult['mapping']>] = header;
    used.add(target);
  }
  return mapping;
}

/** 支持 Excel 多工作表：每个工作表都按表头识别，名称/主诉等关键列缺失的工作表跳过。 */
export async function parseTemplateImportFile(file: File): Promise<TemplateImportParseResult> {
  const isJson = /\.json$/i.test(file.name);
  if (isJson) return parseTemplateJson(file);
  if (!/\.(xlsx|xls|csv)$/i.test(file.name)) {
    throw new BusinessError('TEMPLATE_FILE_FORMAT', '请选择 .xlsx、.xls、.csv 或 .json 文件。');
  }
  const workbook = readImportWorkbook(file.name, await file.arrayBuffer());
  const allRows: ParsedTemplateRow[] = [];
  const allHeaders: string[] = [];
  const mapping: TemplateImportParseResult['mapping'] = {};
  let ignoredHeaders: string[] = [];
  let rowOffset = 0;

  for (const sheetName of workbook.SheetNames) {
    const sheet = workbook.Sheets[sheetName];
    const matrix = XLSX.utils.sheet_to_json<unknown[]>(sheet, {
      header: 1, raw: false, defval: '', blankrows: false,
    });
    const nonEmpty = matrix.filter((row) => row.some((cell) => cellText(cell)));
    if (nonEmpty.length < 2) continue;
    const headers = nonEmpty[0].map(cellText);
    const sheetMapping = suggestHeaderMapping(headers);
    if (!sheetMapping.name) continue;
    Object.entries(sheetMapping).forEach(([key, header]) => {
      if (header && !mapping[key as keyof typeof mapping]) mapping[key as keyof typeof mapping] = header;
    });
    allHeaders.push(...headers);
    ignoredHeaders = headers.filter((header) => {
      const normalized = normalizeHeader(header);
      return header && !HEADER_ALIASES[normalized] && !HEADER_ALIASES[normalized.toLowerCase()];
    });

    for (let index = 1; index < nonEmpty.length; index += 1) {
      const raw = nonEmpty[index];
      const record: Record<string, string> = {};
      headers.forEach((header, column) => { if (header) record[header] = cellText(raw[column]); });
      const get = (key: string) => {
        const header = sheetMapping[key as keyof typeof sheetMapping];
        return header ? record[header] ?? '' : '';
      };
      const name = get('name');
      const values = emptyValues();
      const providedFields: RecordTextField[] = [];
      for (const field of RECORD_FIELD_KEYS) {
        values[field] = get(field);
        if (sheetMapping[field]) providedFields.push(field);
      }
      const errors: string[] = [];
      if (!name) errors.push('模板名称为空');
      if (name.length > 60) errors.push('模板名称超过 60 个字符');
      if (!Object.values(values).some(Boolean)) errors.push('所有病历字段均为空');
      for (const field of RECORD_FIELD_KEYS) {
        if (values[field].length > 4000) errors.push(`${RECORD_FIELD_LABELS[field]}超过 4000 个字符`);
      }
      allRows.push({
        rowNumber: rowOffset + index + 1,
        name,
        category: get('category'),
        active: get('active') ? parseActive(get('active')) : true,
        values,
        providedFields,
        errors,
      });
    }
    rowOffset += nonEmpty.length - 1;
  }

  if (!allRows.length) {
    throw new BusinessError('TEMPLATE_FILE_EMPTY', '未识别到可导入的模板行。请确认首行包含“模板名称”和至少一个病历字段列。');
  }
  return { rows: allRows, headers: [...new Set(allHeaders)], ignoredHeaders: [...new Set(ignoredHeaders)], mapping, fileName: file.name };
}

async function parseTemplateJson(file: File): Promise<TemplateImportParseResult> {
  let data: unknown;
  try { data = JSON.parse(await file.text()); } catch {
    throw new BusinessError('TEMPLATE_JSON_INVALID', 'JSON 文件格式不正确，无法解析。');
  }
  const rawRows = Array.isArray(data)
    ? data
    : Array.isArray((data as { templates?: unknown[] })?.templates)
      ? (data as { templates: unknown[] }).templates
      : Array.isArray((data as { rows?: unknown[] })?.rows) ? (data as { rows: unknown[] }).rows : null;
  if (!rawRows) throw new BusinessError('TEMPLATE_JSON_STRUCTURE', 'JSON 需为模板数组，或包含 templates / rows 数组。');

  const rows = rawRows.map((raw, index) => {
    const item = (raw ?? {}) as Record<string, unknown>;
    const get = (...keys: string[]) => {
      for (const key of keys) if (item[key] !== undefined) return cellText(item[key]);
      return '';
    };
    const values = emptyValues();
    const providedFields: RecordTextField[] = [];
    for (const field of RECORD_FIELD_KEYS) {
      const header = [field, RECORD_FIELD_LABELS[field]].find((key) => item[key] !== undefined);
      values[field] = get(field, RECORD_FIELD_LABELS[field]);
      if (header) providedFields.push(field);
    }
    const name = get('name', '模板名称', '模板名');
    const errors: string[] = [];
    if (!name) errors.push('模板名称为空');
    if (!Object.values(values).some(Boolean)) errors.push('所有病历字段均为空');
    return {
      rowNumber: index + 2, name, category: get('category', '模板类型', '分类'),
      active: item.active === undefined ? true : !['false', '0', '停用', '禁用'].includes(String(item.active).toLowerCase()),
      values, providedFields, errors,
    };
  });
  return { rows, headers: [], ignoredHeaders: [], mapping: {}, fileName: file.name };
}

export type TemplateComparisonStatus = 'new' | 'identical' | 'different' | 'invalid';
export type TemplateImportAction = 'skip' | 'create' | 'overwrite' | 'fill-empty';

export interface TemplateFieldDiff {
  field: RecordTextField;
  label: string;
  before: string;
  after: string;
  provided: boolean;
  changed: boolean;
  willChange: boolean;
}

export interface TemplateComparisonRow extends ParsedTemplateRow {
  key: string;
  status: TemplateComparisonStatus;
  existingId?: string;
  existingName?: string;
  existingCategory?: string;
  fieldDiffs: TemplateFieldDiff[];
  /** 用户在向导中选择的处理方式。 */
  action: TemplateImportAction;
  selectedCategory: string;
}

function normalizeContent(value: string) {
  return value.replace(/\r\n/g, '\n').trim();
}

function contentSignature(values: Record<RecordTextField, string>) {
  return RECORD_FIELD_KEYS.map((key) => normalizeContent(values[key])).join('\u0001');
}

/** 同分类同名优先；若名称不同但正文完全一致，也标记为“内容重复”，避免重复导入。 */
export function compareTemplateRows(
  rows: ParsedTemplateRow[],
  existing: RecordTemplate[],
  options?: { defaultCategory?: string },
): TemplateComparisonRow[] {
  const sameName = new Map<string, RecordTemplate>();
  const sameContent = new Map<string, RecordTemplate>();
  const fileNameCounts = new Map<string, number>();
  for (const row of rows) {
    const category = row.category || options?.defaultCategory || '外部导入';
    const key = `${normalizeCategoryName(category)}|${normalizeTemplateName(row.name)}`;
    fileNameCounts.set(key, (fileNameCounts.get(key) ?? 0) + 1);
  }
  for (const template of existing) {
    sameName.set(`${normalizeCategoryName(template.category)}|${normalizeTemplateName(template.name)}`, template);
    const values = Object.fromEntries(RECORD_FIELD_KEYS.map((key) => [key, template[key] ?? ''])) as Record<RecordTextField, string>;
    sameContent.set(contentSignature(values), template);
  }

  return rows.map((row, index) => {
    const category = row.category || options?.defaultCategory || '外部导入';
    const values = Object.fromEntries(RECORD_FIELD_KEYS.map((key) => [key, row.values[key] ?? ''])) as Record<RecordTextField, string>;
    const nameMatch = sameName.get(`${normalizeCategoryName(category)}|${normalizeTemplateName(row.name)}`);
    const contentMatch = sameContent.get(contentSignature(values));
    const match = nameMatch ?? (Object.values(values).some(Boolean) ? contentMatch : undefined);
    const duplicateInFile = row.name.trim()
      && (fileNameCounts.get(`${category}|${row.name.trim()}`) ?? 0) > 1;
    if (duplicateInFile) row.errors.push('文件内存在同分类同名重复行，请先合并或改名');
    const fieldDiffs = RECORD_FIELD_KEYS.map((field) => {
      const before = match?.[field] ?? '';
      // 文件没有该列时标记为“未提供”，不参与差异统计，也不会清空现有内容。
      const provided = row.providedFields.includes(field);
      const after = provided ? values[field] ?? '' : before;
      return {
        field, label: RECORD_FIELD_LABELS[field], before, after, provided,
        changed: provided && normalizeContent(before) !== normalizeContent(after),
        willChange: false,
      };
    });
    const status: TemplateComparisonStatus = row.errors.length
      ? 'invalid'
      : !match ? 'new'
        : fieldDiffs.some((item) => item.changed) ? 'different' : 'identical';
    return {
      ...row,
      key: `import-${row.rowNumber}-${index}`,
      status,
      existingId: match?.id,
      existingName: match?.name,
      existingCategory: match?.category,
      fieldDiffs,
      action: status === 'new' ? 'create' : 'skip',
      selectedCategory: category,
    };
  });
}

export interface TemplateImportPlanSummary {
  total: number;
  valid: number;
  invalid: number;
  newCount: number;
  identicalCount: number;
  differentCount: number;
  createCount: number;
  overwriteCount: number;
  fillEmptyCount: number;
  skipCount: number;
}

export function summarizeTemplateImport(rows: TemplateComparisonRow[]): TemplateImportPlanSummary {
  const summary: TemplateImportPlanSummary = {
    total: rows.length, valid: 0, invalid: 0, newCount: 0, identicalCount: 0, differentCount: 0,
    createCount: 0, overwriteCount: 0, fillEmptyCount: 0, skipCount: 0,
  };
  for (const row of rows) {
    if (row.status === 'invalid') { summary.invalid += 1; continue; }
    summary.valid += 1;
    if (row.status === 'new') summary.newCount += 1;
    if (row.status === 'identical') summary.identicalCount += 1;
    if (row.status === 'different') summary.differentCount += 1;
    if (row.action === 'create') summary.createCount += 1;
    if (row.action === 'overwrite') summary.overwriteCount += 1;
    if (row.action === 'fill-empty') summary.fillEmptyCount += 1;
    if (row.action === 'skip') summary.skipCount += 1;
  }
  return summary;
}

export interface ExecuteTemplateImportResult {
  created: number;
  updated: number;
  skipped: number;
  categoriesCreated: number;
}

/** 仅写入用户明确选择的行；覆盖保留原 id、创建时间和排序，并递增同步版本。 */
export async function executeTemplateImport(
  rows: TemplateComparisonRow[],
  actorId: string,
): Promise<ExecuteTemplateImportResult> {
  await requireActor(actorId);
  const selected = rows.filter((row) => row.status !== 'invalid' && row.action !== 'skip');
  if (!selected.length) throw new BusinessError('TEMPLATE_IMPORT_NONE', '请至少选择一条要导入或更新的模板。');
  for (const row of selected) {
    if (!row.name.trim()) throw new BusinessError('TEMPLATE_NAME_REQUIRED', `第 ${row.rowNumber} 行模板名称为空。`);
    if (!row.selectedCategory.trim()) throw new BusinessError('TEMPLATE_CATEGORY_REQUIRED', `第 ${row.rowNumber} 行模板类型为空。`);
  }

  const result: ExecuteTemplateImportResult = { created: 0, updated: 0, skipped: 0, categoriesCreated: 0 };
  const timestamp = nowIso();
  await db.transaction('rw', [db.recordTemplates, db.recordTemplateTypes, db.outbox, db.auditEvents], async () => {
    const types = await db.recordTemplateTypes.toArray();
    const typeNames = new Set(types.map((item) => item.name));
    const newCategories = [...new Set(selected.map((row) => row.selectedCategory.trim()).filter((name) => !typeNames.has(name)))];
    for (const [index, name] of newCategories.entries()) {
      const type: RecordTemplateType = {
        ...baseFields(), name, sortOrder: types.length + index,
      };
      await db.recordTemplateTypes.put(type);
      await queueUpsert('RecordTemplateType', type);
      result.categoriesCreated += 1;
    }

    const count = await db.recordTemplates.count();
    let createIndex = 0;
    const usedNames = new Set((await db.recordTemplates.toArray()).map((item) => `${normalizeCategoryName(item.category)}|${normalizeTemplateName(item.name)}`));
    for (const row of selected) {
      const before = row.existingId ? await db.recordTemplates.get(row.existingId) : undefined;
      if (row.action === 'overwrite' && !before) throw new BusinessError('TEMPLATE_IMPORT_CONFLICT', `「${row.name}」的现有模板已不存在，请重新对比。`);
      // 仅补空/覆盖必须仍命中同分类同名模板；仅正文相同的跨名称/跨分类重复只能跳过或另存，避免误改。
      const sameNameTarget = before
        && normalizeCategoryName(before.category) === normalizeCategoryName(row.selectedCategory)
        && normalizeTemplateName(before.name) === normalizeTemplateName(row.name);
      if (row.action !== 'create' && !sameNameTarget) {
        throw new BusinessError('TEMPLATE_IMPORT_NAME_MISMATCH', `「${row.name}」未命中同分类同名模板，不能更新其他名称或分类的内容；请改回原分类，或选择“另存为新模板”。`);
      }
      const updateExisting = !!before && row.action !== 'create' && sameNameTarget;
      const target = updateExisting ? before : undefined;
      if (!target) {
        const nameKey = `${normalizeCategoryName(row.selectedCategory)}|${normalizeTemplateName(row.name)}`;
        if (usedNames.has(nameKey)) {
          throw new BusinessError('TEMPLATE_IMPORT_DUPLICATE_NAME', `「${row.selectedCategory} / ${row.name}」已存在同名模板，请选择跳过或覆盖现有模板。`);
        }
        usedNames.add(nameKey);
      }
      const values = Object.fromEntries(RECORD_FIELD_KEYS.map((key) => {
        // 未提供的列始终保留；仅补空模式还会保留所有已有内容。
        if (!row.providedFields.includes(key)) return [key, target?.[key] ?? undefined];
        if (row.action === 'fill-empty' && target?.[key]?.trim()) return [key, target[key]];
        return [key, row.values[key].trim() || undefined];
      })) as Partial<Record<RecordTextField, string | undefined>>;

      const saved: RecordTemplate = target ? {
        ...target,
        ...values,
        name: row.name.trim(),
        category: row.selectedCategory.trim(),
        active: row.active,
        updatedAt: timestamp,
        syncVersion: target.syncVersion + 1,
      } : {
        ...baseFields(),
        name: row.name.trim(),
        category: row.selectedCategory.trim(),
        active: row.active,
        sortOrder: count + createIndex++,
        ...values,
      } as RecordTemplate;
      await db.recordTemplates.put(saved);
      await queueUpsert('RecordTemplate', saved);
      await recordAudit({
        actorId, action: target ? 'UPDATE' : 'CREATE', entityType: 'RecordTemplate', entityId: saved.id,
        summary: `${target ? '导入更新' : '外部导入'}病历模板「${saved.name}」`,
        before: target, after: saved,
      });
      if (target) result.updated += 1; else result.created += 1;
    }
    result.skipped = rows.length - selected.length;
  });
  return result;
}

/** 标准导入模板：一行一个模板，字段列与系统病历字段一致。 */
export function downloadTemplateImportSample() {
  const sample = [{
    模板名称: '示例-根管治疗复诊',
    模板类型: '牙体牙髓病学',
    状态: '启用',
    主诉: '__ 牙根管治疗后复诊，无明显不适。',
    现病史: '根管预备后按约复诊，无自发痛及咬合痛。',
    既往史: '否认系统疾病史及长期用药史。',
    过敏史: '否认药物及材料过敏史。',
    口腔检查: '__ 牙暂封完好，叩诊（-），牙龈无明显红肿。',
    辅助检查: '本次未复查影像。',
    诊断: '__ 牙根管治疗中。',
    治疗方案: '完成根管充填后建议冠修复。',
    处置: '去除暂封，根管冲洗、干燥，根管充填。',
    医嘱: '避免患侧咬硬物，如出现疼痛或肿胀及时复诊。',
    备注: '示例行，导入前可删除。',
  }];
  const worksheet = XLSX.utils.json_to_sheet(sample, { header: [...TEMPLATE_IMPORT_HEADERS] });
  worksheet['!cols'] = TEMPLATE_IMPORT_HEADERS.map((header) => ({ wch: header === '模板名称' ? 30 : header === '模板类型' ? 18 : 42 }));
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, worksheet, '病历模板');
  XLSX.writeFile(workbook, '病历模板导入格式.xlsx');
}
