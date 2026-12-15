import { parseAmountToFen } from './financeService';
import type { ParsedPriceRow } from './labPriceService';
import type { WorkBook } from 'xlsx';

const MAX_FILE_BYTES = 20 * 1024 * 1024;
const MAX_IMPORT_ROWS = 500;

export interface LabPriceImportRow {
  /** 仅用于本次编辑表格的稳定键，不写入数据库。 */
  key: string;
  projectId?: string;
  sourceRow: number;
  itemName: string;
  priceYuan: string;
  unit: string;
  note: string;
  /** 阻断导入的校验错误。 */
  issue?: string;
  /** AI 低置信度等复核提醒，修正该行后清除。 */
  warning?: string;
}

export interface LabPriceWorkbookResult {
  rows: LabPriceImportRow[];
  sheetName: string;
}

interface PriceRecord {
  sourceRow: number;
  itemName: string;
  priceYuan: string;
  unit: string;
  note: string;
}

let draftSequence = 0;

function nextKey(): string {
  draftSequence += 1;
  return `price-import-${Date.now()}-${draftSequence}`;
}

export function createPriceImportRow(record: Partial<PriceRecord> = {}): LabPriceImportRow {
  return {
    key: nextKey(),
    sourceRow: record.sourceRow ?? 0,
    itemName: record.itemName ?? '',
    priceYuan: record.priceYuan ?? '',
    unit: record.unit ?? '颗',
    note: record.note ?? '',
  };
}

export function normalizeImportHeader(value: unknown): string {
  return String(value ?? '').replace(/\uFEFF/g, '').replace(/[\s()（）[\]【】]/g, '');
}

function normalizeCell(value: unknown): string {
  return String(value ?? '').replace(/\uFEFF/g, '').replace(/\u00a0/g, ' ').trim();
}

/** 文件中的价格允许 ¥、逗号和“元/颗”等后缀；无法唯一确定的区间价不猜。 */
export function normalizeImportPrice(value: unknown): string {
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  let text = normalizeCell(value);
  if (!text || /面议|待定|暂无|询价|未定价/.test(text)) return '';
  text = text.replace(/[¥￥,，\s]/g, '');
  text = text.replace(/元(?:\/.*)?$/, '').replace(/\/.*$/, '');
  if (!/^\d+(?:\.\d{1,2})?$/.test(text)) return '';
  return text;
}

export function priceYuanToFen(value: string): number | null {
  return parseAmountToFen(normalizeImportPrice(value));
}

function findColumn(headers: string[], aliases: string[], pattern?: RegExp): number {
  const normalized = headers.map(normalizeImportHeader);
  for (const alias of aliases) {
    const index = normalized.indexOf(normalizeImportHeader(alias));
    if (index >= 0) return index;
  }
  if (pattern) return normalized.findIndex((header) => pattern.test(header));
  return -1;
}

function cell(row: unknown[], index: number): unknown {
  return index >= 0 ? row[index] : '';
}

const NAME_ALIASES = ['产品名称', '项目名称', '加工项目', '修复项目', '义齿名称', '产品', '项目', '名称', '材料名称'];
const PRICE_ALIASES = ['加工单价', '加工厂价', '单价', '价格', '加工费', '收费标准', '参考价', '金额'];
const UNIT_ALIASES = ['单位', '计价单位', '数量单位'];
const NOTE_ALIASES = ['备注', '说明', '工艺说明', '备注说明'];
const NAME_HEADER_PATTERN = /产品名称|项目名称|加工项目|修复项目|产品|项目|名称/;
const PRICE_HEADER_PATTERN = /加工单价|加工厂价|单价|加工费|价格|收费标准/;

function isPriceHeader(value: string): boolean {
  const header = normalizeImportHeader(value);
  return PRICE_HEADER_PATTERN.test(header) && !/备注|说明/.test(header);
}

function findPriceColumn(headers: unknown[]): number {
  const headerTexts = headers.map((value) => String(value ?? ''));
  const exact = findColumn(headerTexts, PRICE_ALIASES);
  if (exact >= 0 && isPriceHeader(String(headers[exact] ?? ''))) return exact;
  return headers.findIndex((header) => isPriceHeader(String(header ?? '')));
}

function parseWithHeader(matrix: unknown[][], headerIndex: number): PriceRecord[] {
  const headers = (matrix[headerIndex] ?? []).map((value) => String(value ?? ''));
  const nameIndex = findColumn(headers, NAME_ALIASES, NAME_HEADER_PATTERN);
  const priceIndex = findPriceColumn(headers);
  const unitIndex = findColumn(headers, UNIT_ALIASES);
  const noteIndex = findColumn(headers, NOTE_ALIASES, /备注|说明/);
  if (nameIndex < 0 || priceIndex < 0) {
    throw new Error('已找到表头，但未识别到“产品名称”和“单价 / 加工费”两列。请调整列名后重试。');
  }
  const priceColumns = headers.reduce<number[]>((columns, header, index) => {
    if (isPriceHeader(header)) columns.push(index);
    return columns;
  }, []);
  if (priceColumns.length > 1) {
    const labels = priceColumns.map((index) => normalizeCell(headers[index])).filter(Boolean).join('、');
    throw new Error(`检测到多个价格列（${labels}）。为避免选错价格，请只保留本次要导入的一列“单价 / 加工费”，或拆成多个文件。`);
  }

  const records: PriceRecord[] = [];
  matrix.slice(headerIndex + 1).forEach((row, offset) => {
    const itemName = normalizeCell(cell(row, nameIndex));
    const priceYuan = normalizeImportPrice(cell(row, priceIndex));
    const rawUnit = normalizeCell(cell(row, unitIndex));
    const unit = rawUnit || '颗';
    const note = normalizeCell(cell(row, noteIndex));
    if (!itemName && !priceYuan) return;
    // 单独的分类标题行没有价格，也没有单位或备注，不作为错误价格行导入。
    if (itemName && !priceYuan && !rawUnit && !note && row.filter((value) => normalizeCell(value)).length <= 1) return;
    records.push({ sourceRow: headerIndex + offset + 2, itemName, priceYuan, unit, note });
  });
  return records;
}

const COMMON_PRICE_UNITS = /^(颗|牙|件|个|副|套|例|次|单|盒|支|块|颗牙)$/;

function parseWithoutHeader(matrix: unknown[][]): PriceRecord[] {
  const records: PriceRecord[] = [];
  matrix.forEach((row, index) => {
    const values = row.map(normalizeCell);
    const nonEmpty = values.filter(Boolean);
    if (nonEmpty.length < 2) return;
    const hasSequence = /^\d+$/.test(values[0] ?? '') && Boolean(values[1]);
    const offset = hasSequence ? 1 : 0;
    const name = values[offset] ?? '';
    const price = normalizeImportPrice(values[offset + 1]);
    let unit = values[offset + 2] ?? '';
    let note = values[offset + 3] ?? '';
    // 只有三列且第三列明显不是单位时，把它视为备注，例如“全冠,800,含饰面”。
    if (unit && !note && !COMMON_PRICE_UNITS.test(unit) && values.slice(offset + 3).every((value) => !value)) {
      note = unit;
      unit = '';
    }
    if (!name) return;
    records.push({ sourceRow: index + 1, itemName: name, priceYuan: price, unit: unit || '颗', note });
  });
  return records;
}

export function priceRecordsToRows(records: PriceRecord[], source: 'file' | 'image' | 'text'): LabPriceImportRow[] {
  return records.slice(0, MAX_IMPORT_ROWS).map((record) => {
    const row = createPriceImportRow(record);
    if (!row.itemName.trim()) row.issue = '缺少产品名称';
    else if (!priceYuanToFen(row.priceYuan)) row.issue = '单价为空或无法确认，请填写大于 0、最多两位小数的金额';
    else if (row.unit.length > 12) row.issue = '单位过长，请改为 12 个字符以内';
    else if (row.note.length > 500) row.issue = '备注不能超过 500 个字符';
    if (source === 'image' && /[?？]/.test(row.itemName)) row.warning = '图片中的产品名称不确定，请核对';
    return row;
  });
}

export function validatePriceImportRows(rows: LabPriceImportRow[]): LabPriceImportRow[] {
  const seen = new Map<string, number>();
  return rows.map((row, index) => {
    const itemName = row.itemName.trim();
    let issue: string | undefined;
    if (!itemName) issue = '缺少产品名称';
    else if (!priceYuanToFen(row.priceYuan)) issue = '请输入大于 0、最多两位小数的单价';
    else if (!row.unit.trim() || row.unit.trim().length > 12) issue = '单位需为 1–12 个字符';
    else if (row.note.length > 500) issue = '备注不能超过 500 个字符';
    if (!issue && itemName) {
      const previous = seen.get(itemName);
      if (previous) issue = `与本清单第 ${previous} 项产品重名，请合并或修改，避免同批重复覆盖`;
      else seen.set(itemName, index + 1);
    }
    return { ...row, issue };
  });
}

export function priceRowsToParsed(rows: LabPriceImportRow[]): ParsedPriceRow[] {
  return rows.map((row) => ({
    projectId: row.projectId,
    itemName: row.itemName.trim(),
    unitPriceFen: priceYuanToFen(row.priceYuan) ?? 0,
    unit: row.unit.trim() || '颗',
    note: row.note.trim() || undefined,
  }));
}

/** 本地读取 xlsx / xls / csv；只读取第一个与价格相关的工作表，避免误导入整本工作簿。 */
function decodeCsvBuffer(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes);
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes);
  const utf8 = new TextDecoder('utf-8', { fatal: true });
  try {
    return utf8.decode(bytes);
  } catch {
    try {
      // 国内加工厂导出的 CSV 常见为 GBK / GB18030；UTF-8 严格解码失败后再回退。
      return new TextDecoder('gb18030', { fatal: true }).decode(bytes);
    } catch {
      return new TextDecoder('utf-8').decode(bytes);
    }
  }
}

export async function readLabPriceWorkbook(file: File): Promise<LabPriceWorkbookResult> {
  if (!/\.(xlsx|xls|csv)$/i.test(file.name)) {
    throw new Error('请选择 .xlsx、.xls 或 .csv 价格表文件。');
  }
  if (file.size > MAX_FILE_BYTES) throw new Error('价格表文件不能超过 20MB。');
  const buffer = await file.arrayBuffer();
  const XLSX = await import('xlsx');
  let workbook: WorkBook;
  try {
    workbook = /\.csv$/i.test(file.name)
      ? XLSX.read(decodeCsvBuffer(buffer), { type: 'string', cellDates: false })
      : XLSX.read(buffer, { type: 'array', cellDates: false });
  } catch {
    throw new Error('文件无法读取或已损坏，请另存为 .xlsx / .csv 后重试。');
  }
  const sheetName = workbook.SheetNames.find((name) => /价目|价格|加工|收费/.test(name)) ?? workbook.SheetNames[0];
  if (!sheetName) throw new Error('文件中没有可读取的工作表。');
  const matrix = XLSX.utils.sheet_to_json<unknown[]>(workbook.Sheets[sheetName], {
    header: 1, raw: false, defval: '', blankrows: false,
  }) as unknown[][];
  if (!matrix.length) throw new Error('工作表为空。');

  let headerIndex = -1;
  let incompleteHeader = false;
  for (let index = 0; index < Math.min(matrix.length, 20); index += 1) {
    const headers = (matrix[index] ?? []).map((value) => String(value ?? ''));
    const nameIndex = findColumn(headers, NAME_ALIASES, NAME_HEADER_PATTERN);
    const priceIndex = findPriceColumn(headers);
    if (nameIndex >= 0 && priceIndex >= 0) { headerIndex = index; break; }
    if (nameIndex >= 0 || priceIndex >= 0) incompleteHeader = true;
  }
  if (headerIndex < 0 && incompleteHeader) {
    throw new Error('已找到表头，但未同时识别到“产品名称”和“单价 / 加工费”两列。请调整列名后重试。');
  }
  const records = headerIndex >= 0 ? parseWithHeader(matrix, headerIndex) : parseWithoutHeader(matrix);
  if (!records.length) throw new Error('没有识别到“产品名称 + 单价”行。请使用模板，或直接粘贴“产品名,单价,单位”。');
  if (records.length > MAX_IMPORT_ROWS) throw new Error(`本次识别到超过 ${MAX_IMPORT_ROWS} 行，请拆分文件后分批导入，避免误覆盖。`);
  return { rows: priceRecordsToRows(records, 'file'), sheetName };
}

/** 粘贴文本保留原始行号，进入与文件、图片相同的可编辑预览。 */
export function parseLabPriceText(text: string): LabPriceImportRow[] {
  const records: PriceRecord[] = [];
  text.split(/\r?\n/).forEach((line, index) => {
    const raw = line.trim();
    if (!raw) return;
    const cells = raw.split(/[,\t，]/).map((value) => value.trim());
    const [name, price, unit = '颗', note] = cells;
    if (!name) return;
    if (/产品|项目|名称/.test(name) && /单价|价格/.test(cells[1] ?? '')) return;
    records.push({ sourceRow: index + 1, itemName: name, priceYuan: normalizeImportPrice(price), unit: unit || '颗', note: note || '' });
  });
  if (records.length > MAX_IMPORT_ROWS) throw new Error(`单次最多导入 ${MAX_IMPORT_ROWS} 行，请拆分后继续。`);
  return priceRecordsToRows(records, 'text');
}

/** AI 只允许返回这些字段；不确定的价格保持为空，交由用户校对。 */
export function parseLabPriceVisionResponse(content: string): LabPriceImportRow[] {
  let text = content.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  if (!text.startsWith('{') && !text.startsWith('[')) {
    const start = text.indexOf(text.includes('[') && (!text.includes('{') || text.indexOf('[') < text.indexOf('{')) ? '[' : '{');
    const end = Math.max(text.lastIndexOf('}'), text.lastIndexOf(']'));
    if (start >= 0 && end > start) text = text.slice(start, end + 1);
  }
  let payload: unknown;
  try {
    payload = JSON.parse(text);
  } catch {
    throw new Error('AI 返回内容无法解析，请重新识别或改用 Excel / 粘贴导入。');
  }
  const rawRows = Array.isArray(payload) ? payload : (payload as { rows?: unknown })?.rows;
  if (!Array.isArray(rawRows)) throw new Error('AI 未返回价格行，请重新拍摄清晰图片或改用文件导入。');
  const parsedRows = rawRows.slice(0, MAX_IMPORT_ROWS).flatMap((value, index) => {
    if (!value || typeof value !== 'object') return [];
    const row = value as Record<string, unknown>;
    const itemName = normalizeCell(row.itemName ?? row.name ?? row.product);
    const priceYuan = normalizeImportPrice(row.priceYuan ?? row.unitPrice ?? row.price ?? row.amount);
    const unit = normalizeCell(row.unit) || '颗';
    const note = normalizeCell(row.note ?? row.remark);
    const sourceRow = Number(row.sourceRow ?? row.rowNumber);
    const uncertainty = normalizeCell(row.issue ?? row.warning);
    const record: PriceRecord = {
      sourceRow: Number.isInteger(sourceRow) && sourceRow > 0 ? sourceRow : index + 1,
      itemName, priceYuan, unit, note,
    };
    if (uncertainty && !record.note) record.note = `AI 提示：${uncertainty.slice(0, 180)}`;
    return [{ record, confidence: row.confidence }];
  });
  if (!parsedRows.length) throw new Error('图片中没有识别到价格表内容，请确认图片清晰且包含产品名称与单价。');
  const rows = priceRecordsToRows(parsedRows.map((item) => item.record), 'image');
  parsedRows.forEach((item, index) => {
    if (item.confidence === 'low' && rows[index]) rows[index].warning = 'AI 对该行把握较低，请重点核对名称、规格和价格';
  });
  return rows;
}
