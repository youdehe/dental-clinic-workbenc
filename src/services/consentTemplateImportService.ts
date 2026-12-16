import * as XLSX from 'xlsx';
import { unzipSync } from 'fflate';
import pdfWorkerUrl from 'pdfjs-dist/legacy/build/pdf.worker.mjs?url';
import { db } from '@/data/db';
import type { ConsentCategory, ConsentTemplate } from '@/domain/types';
import { CONSENT_CATEGORIES } from './recordSettingsService';
import { DEFAULT_CONSENT_SOURCE, DEFAULT_CONSENT_TEMPLATES } from '@/data/defaultConsentTemplates';
import { hasPermission } from '@/domain/permissions';
import { nowIso } from './id';
import { recordAudit } from './audit';
import { baseFields, BusinessError, queueUpsert, requireActor } from './repository';

/**
 * 知情同意书模板导入。
 *
 * 支持单份 DOCX / PDF / TXT / MD，以及 Excel、CSV、JSON 批量清单。
 * 所有文件均在本机解析；确认前不写数据库，不生成患者签署或存证记录。
 * 同名但版本不同的模板视为新版本，不覆盖旧版本。
 */

export const CONSENT_IMPORT_HEADERS = ['同意书名称', '分类', '版本号', '状态', '正文'] as const;
const MAX_FILE_BYTES = 20 * 1024 * 1024;
const MAX_CONTENT_LENGTH = 30000;
const MAX_ROWS = 200;

export interface ParsedConsentRow {
  /** 在一次选择中的稳定标识，重新对比时保持不变。 */
  key: string;
  sourceName: string;
  rowNumber: number;
  name: string;
  category: ConsentCategory | '';
  version: string;
  content: string;
  active: boolean;
  /** 由用户在确认前勾选：已对照原件完成门诊内部复核。 */
  reviewed?: boolean;
  /** 文件损坏、格式不支持等无法通过编辑名称解决的问题。 */
  sourceError?: string;
  sourcePages?: number[];
  recognitionMethod?: ConsentTemplate['recognitionMethod'];
  reviewStatus?: ConsentTemplate['reviewStatus'];
  brandCleaned?: boolean;
  categoryDefault?: boolean;
  /** OCR 置信度低于阈值或来源为扫描页时，提示必须对照原件复核。 */
  needsReview?: boolean;
  brandNotes?: string[];
  errors: string[];
}

export type ConsentComparisonStatus = 'new' | 'identical' | 'different' | 'invalid';
export type ConsentImportAction = 'skip' | 'create' | 'overwrite';

export interface ConsentComparisonRow extends ParsedConsentRow {
  status: ConsentComparisonStatus;
  existingId?: string;
  existingName?: string;
  existingVersion?: string;
  existingContent?: string;
  contentChanged: boolean;
  activeChanged: boolean;
  /** 同名称但不同版本的现有模板，用于提示“将保留旧版本”。 */
  relatedVersions: string[];
  action: ConsentImportAction;
}

export interface ConsentImportParseResult {
  rows: ParsedConsentRow[];
  fileName: string;
  /** 文本型 PDF 中文字体缺失时，建议切换到本地 OCR。 */
  suggestOcr?: boolean;
}

const HEADER_ALIASES: Record<string, string> = {
  同意书名称: 'name', 名称: 'name', 模板名称: 'name', 同意书: 'name', 标题: 'name',
  consentname: 'name', templatename: 'name', name: 'name', title: 'name',
  分类: 'category', 类型: 'category', 同意书分类: 'category', 模板分类: 'category',
  category: 'category', type: 'category',
  版本: 'version', 版本号: 'version', 模板版本: 'version', version: 'version', ver: 'version',
  状态: 'active', 启用状态: 'active', 是否启用: 'active', active: 'active',
  正文: 'content', 内容: 'content', 同意书正文: 'content', 模板正文: 'content',
  同意书内容: 'content', content: 'content', body: 'content', text: 'content',
};

function normalizeHeader(value: unknown) {
  return String(value ?? '').replace(/^\uFEFF/, '').replace(/[\s*：:]/g, '').trim();
}

function headerTarget(value: string) {
  const normalized = normalizeHeader(value);
  return HEADER_ALIASES[normalized] ?? HEADER_ALIASES[normalized.toLocaleLowerCase('zh-CN')];
}

function cellText(value: unknown): string {
  if (value === null || value === undefined) return '';
  return String(value).trim();
}

function parseActive(value: unknown): boolean {
  const text = cellText(value);
  if (!text) return true;
  return !/^(停用|禁用|否|0|false|inactive|n)$/i.test(text);
}

function normalizeName(value: string) {
  return value.normalize('NFKC').replace(/\s+/g, '').toLocaleLowerCase('zh-CN');
}

function normalizeContent(value: string) {
  return value.replace(/\r\n?/g, '\n').replace(/[\t ]+\n/g, '\n').trim();
}

function normalizeVersion(value: string) {
  return value.normalize('NFKC').replace(/\s+/g, '').toLocaleLowerCase('zh-CN');
}

function normalizeCategory(value: string): ConsentCategory | '' {
  const normalized = value.normalize('NFKC').replace(/\s+/g, '');
  if ((CONSENT_CATEGORIES as readonly string[]).includes(normalized)) return normalized as ConsentCategory;
  const alias: Record<string, ConsentCategory> = {
    口腔外科: '拔牙', 外科: '拔牙', 拔牙术: '拔牙', 拔除: '拔牙', 智齿: '拔牙',
    牙体牙髓: '根管', 牙体牙髓病学: '根管', 牙髓: '根管', 根管治疗: '根管',
    口腔种植: '种植', 种植修复: '种植', 口腔正畸: '正畸', 正畸治疗: '正畸',
    牙周病学: '牙周', 牙周治疗: '牙周', 口腔修复: '修复', 修复科: '修复',
    儿童: '儿童治疗', 儿童牙科: '儿童治疗', 儿童口腔: '儿童治疗', 乳牙: '儿童治疗',
    牙齿美白: '美白', 冷光美白: '美白', 口腔麻醉: '麻醉', 局部麻醉: '麻醉',
    小手术: '口腔手术', 口腔小手术: '口腔手术',
    通用: '治疗通用', 治疗: '治疗通用', 其他: '其他',
  };
  // 未识别分类不擅自归为“其他”，交由用户在预览中选择。
  return alias[normalized] ?? '';
}

function inferCategory(fileName: string): ConsentCategory {
  const name = fileName.toLocaleLowerCase('zh-CN');
  if (/种植|implant/.test(name)) return '种植';
  if (/正畸|隐形矫治|矫治|orthodont/.test(name)) return '正畸';
  if (/牙周|洁治|刮治|periodont/.test(name)) return '牙周';
  if (/根管|牙髓|rootcanal|endodont/.test(name)) return '根管';
  if (/拔牙|拔除|智齿|extraction/.test(name)) return '拔牙';
  if (/儿童|患儿|乳牙|年轻恒牙|间隙保持|窝沟封闭/.test(name)) return '儿童治疗';
  if (/美白/.test(name)) return '美白';
  if (/麻醉|镇静|笑氧/.test(name)) return '麻醉';
  if (/小手术/.test(name)) return '口腔手术';
  if (/修复|义齿|全冠|烤瓷|全瓷|denture|crown/.test(name)) return '修复';
  return '治疗通用';
}

const SOURCE_BRAND_PATTERNS: Array<{ label: string; pattern: RegExp }> = [
  // OCR 可能把“口腔”识别成“口鹏”等，因此以明确的机构字号为清理锚点。
  { label: '原机构中文名', pattern: /[牙下]\s*世\s*佳(?:\s*口\s*[腔鹏])?/g },
  { label: '原机构英文名', pattern: /(?:Y\s*A\s*)?S\s*H\s*I\s*J\s*I/gi },
  { label: '原机构英文页眉', pattern: /M\s*o\s*u\s*t\s*h\s*c\s*a\s*v\s*i\s*t\s*[yi]/gi },
];

/** 只清除明确的原机构页眉/名称，不删除治疗风险、费用、签字等通用条款。 */
export function cleanConsentBrandText(value: string): { content: string; removed: string[] } {
  const removed: string[] = [];
  let content = value;
  for (const item of SOURCE_BRAND_PATTERNS) {
    if (item.pattern.test(content)) removed.push(item.label);
    item.pattern.lastIndex = 0;
    content = content.replace(item.pattern, '');
  }
  content = content
    .replace(/本机构|该机构|本店|本院/g, '{{诊所名称}}')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/ ?\n ?/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return { content, removed: [...new Set(removed)] };
}

function inferVersion(fileName: string) {
  const match = fileName.match(/(?:版本|version|(?:^|[^a-z])v)\s*[:：]?\s*(\d+(?:\.\d+){0,2})/i);
  return match?.[1] ?? '1.0';
}

function fileBaseName(fileName: string) {
  return fileName.replace(/\.[^.]+$/, '')
    .replace(/[\s._-]*(?:版本|version|v)\s*[:：]?\s*\d+(?:\.\d+){0,2}\s*$/i, '')
    .replace(/_+/g, ' ').replace(/\s+/g, ' ').trim();
}

function validateRow(row: ParsedConsentRow): string[] {
  const errors: string[] = [];
  if (row.sourceError) errors.push(row.sourceError);
  if (!row.name.trim()) errors.push('同意书名称为空');
  if (row.name.length > 80) errors.push('同意书名称超过 80 个字符');
  if (!row.version.trim()) errors.push('版本号为空');
  if (row.version.length > 20) errors.push('版本号超过 20 个字符');
  if (!(CONSENT_CATEGORIES as readonly string[]).includes(row.category)) errors.push('请选择有效分类');
  if (!row.content.trim()) errors.push('未提取到正文，请改用本地 OCR、可复制文字的文件或粘贴文本');
  if (row.content.length > MAX_CONTENT_LENGTH) errors.push(`正文超过 ${MAX_CONTENT_LENGTH.toLocaleString()} 个字符`);
  if (row.needsReview && !row.reviewed) errors.push('请对照原件完成复核并勾选“已复核”');
  return errors;
}

function makeRow(input: Omit<ParsedConsentRow, 'errors'> & { errors?: string[] }): ParsedConsentRow {
  const branded = cleanConsentBrandText(input.content);
  const row: ParsedConsentRow = {
    ...input,
    content: branded.content,
    brandCleaned: input.brandCleaned || branded.removed.length > 0,
    brandNotes: [...new Set([...(input.brandNotes ?? []), ...branded.removed])],
    errors: input.errors ?? [],
  };
  row.errors.push(...validateRow(row).filter((message) => !row.errors.includes(message)));
  return row;
}

async function decodeTextFile(file: File): Promise<string> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes).replace(/^\uFEFF/, '');
  } catch {
    try { return new TextDecoder('gb18030').decode(bytes); }
    catch { return new TextDecoder('utf-8').decode(bytes); }
  }
}

/** 解码 Word XML 中的文本节点与常用实体；不执行文档中的任何宏、链接或脚本。 */
export function decodeWordXmlEntities(value: string) {
  const named: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
  return value.replace(/&(#x[\da-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (whole, entity: string) => {
    if (entity[0] === '#') {
      const hex = entity[1]?.toLowerCase() === 'x';
      const code = Number.parseInt(entity.slice(hex ? 2 : 1), hex ? 16 : 10);
      if (Number.isInteger(code) && code >= 0 && code <= 0x10ffff) {
        try { return String.fromCodePoint(code); } catch { return whole; }
      }
      return whole;
    }
    return named[entity.toLowerCase()] ?? whole;
  });
}

/** 提取 DOCX 主文档正文，保留段落、表格行和单元格分隔。 */
export function extractDocxDocumentText(xml: string): string {
  let body = xml
    // 域代码、修订删除内容不属于最终可见正文，避免导入页码或重复段落。
    .replace(/<w:instrText\b[^>]*>[\s\S]*?<\/w:instrText>/gi, '')
    .replace(/<w:del\b[^>]*>[\s\S]*?<\/w:del>/gi, '')
    .replace(/<w:tab\b[^>]*\/>/gi, '\t')
    .replace(/<w:br\b[^>]*\/>/gi, '\n')
    .replace(/<\/w:tc>/gi, '\t')
    .replace(/<\/w:tr>/gi, '\n')
    .replace(/<\/w:p>/gi, '\n');
  body = body.replace(/<[^>]+>/g, '');
  const text = decodeWordXmlEntities(body)
    .replace(/\r/g, '')
    .split('\n')
    .map((line) => line.replace(/[\t ]+/g, ' ').trim())
    .filter((line, index, lines) => line || (index > 0 && lines[index - 1] !== ''));
  return text.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

async function parseDocx(file: File, fileIndex: number): Promise<ParsedConsentRow[]> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let files: ReturnType<typeof unzipSync>;
  try {
    files = unzipSync(bytes, { filter: (item) => item.name === 'word/document.xml' });
  } catch {
    throw new BusinessError('CONSENT_DOCX_CORRUPT', 'DOCX 文件无法解压，可能已损坏或被加密；请另存为未加密的 .docx 后重试。');
  }
  const documentXml = files['word/document.xml'];
  if (!documentXml) {
    throw new BusinessError('CONSENT_DOCX_EMPTY', 'DOCX 中缺少 word/document.xml，不是有效的 Word 文档。');
  }
  const content = extractDocxDocumentText(new TextDecoder('utf-8').decode(documentXml));
  const baseName = fileBaseName(file.name);
  return [makeRow({
    key: `file-${fileIndex}-row-1`, sourceName: file.name, rowNumber: 1,
    name: baseName, category: inferCategory(file.name), version: inferVersion(file.name),
    content, active: true,
  })];
}

interface PdfTextItem {
  str?: string;
  hasEOL?: boolean;
  transform?: number[];
}

async function parsePdf(file: File, fileIndex: number): Promise<ParsedConsentRow[]> {
  let pdfjs: typeof import('pdfjs-dist/legacy/build/pdf.mjs');
  try {
    pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
    if (typeof Worker !== 'undefined') pdfjs.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;
  } catch (error) {
    console.warn('[consent-import] PDF 核心组件加载失败', error);
    throw new BusinessError('CONSENT_PDF_RUNTIME', 'PDF 解析组件加载失败，请改用 DOCX、TXT 或 Excel 导入。');
  }

  let pdf: import('pdfjs-dist/legacy/build/pdf.mjs').PDFDocumentProxy;
  try {
    const data = new Uint8Array(await file.arrayBuffer());
    const task = pdfjs.getDocument({ data, isEvalSupported: false });
    pdf = await task.promise;
  } catch (error) {
    console.warn('[consent-import] PDF 文档解析失败', error);
    throw new BusinessError('CONSENT_PDF_CORRUPT', 'PDF 无法读取，可能已损坏、加密、为扫描图片或不是有效文件；请解除密码、进行文字识别，或另存为 DOCX/TXT。');
  }

  try {
    const pages: string[] = [];
    for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber += 1) {
      const page = await pdf.getPage(pageNumber);
      const textContent = await page.getTextContent();
      const lines: string[] = [];
      let line = '';
      let lastY: number | undefined;
      for (const rawItem of textContent.items as PdfTextItem[]) {
        const value = rawItem.str ?? '';
        if (!value) continue;
        const y = rawItem.transform?.[5];
        if (line && y !== undefined && lastY !== undefined && Math.abs(y - lastY) > 1.5) {
          lines.push(line.trim());
          line = '';
        }
        if (line && /[A-Za-z0-9]$/.test(line) && /^[A-Za-z0-9]/.test(value)) line += ' ';
        line += value;
        lastY = y ?? lastY;
        if (rawItem.hasEOL) {
          if (line.trim()) lines.push(line.trim());
          line = '';
          lastY = undefined;
        }
      }
      if (line.trim()) lines.push(line.trim());
      pages.push(lines.filter(Boolean).join('\n'));
    }
    const content = pages.filter(Boolean).join('\n\n').trim();
    const baseName = fileBaseName(file.name);
    return [makeRow({
      key: `file-${fileIndex}-row-1`, sourceName: file.name, rowNumber: 1,
      name: baseName, category: inferCategory(file.name), version: inferVersion(file.name),
      content, active: true,
    })];
  } finally {
    await pdf.destroy();
  }
}

async function parseText(file: File, fileIndex: number): Promise<ParsedConsentRow[]> {
  const content = normalizeContent(await decodeTextFile(file));
  const baseName = fileBaseName(file.name);
  return [makeRow({
    key: `file-${fileIndex}-row-1`, sourceName: file.name, rowNumber: 1,
    name: baseName, category: inferCategory(file.name), version: inferVersion(file.name),
    content, active: true,
  })];
}

function readWorkbook(fileName: string, buffer: ArrayBuffer) {
  if (!/\.csv$/i.test(fileName)) return XLSX.read(buffer, { type: 'array', cellDates: false });
  const bytes = new Uint8Array(buffer);
  let text: string;
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
  catch {
    try { text = new TextDecoder('gb18030').decode(bytes); }
    catch { text = new TextDecoder('utf-8').decode(bytes); }
  }
  return XLSX.read(text.replace(/^\uFEFF/, ''), { type: 'string' });
}

async function parseSpreadsheet(file: File, fileIndex: number): Promise<ParsedConsentRow[]> {
  const workbook = readWorkbook(file.name, await file.arrayBuffer());
  const rows: ParsedConsentRow[] = [];
  for (const [sheetIndex, sheetName] of workbook.SheetNames.entries()) {
    const matrix = XLSX.utils.sheet_to_json<unknown[]>(workbook.Sheets[sheetName], {
      header: 1, raw: false, defval: '', blankrows: false,
    });
    const nonEmpty = matrix.filter((row) => row.some((cell) => cellText(cell)));
    if (nonEmpty.length < 2) continue;
    const headers = nonEmpty[0].map(cellText);
    const mapping: Partial<Record<'name' | 'category' | 'version' | 'active' | 'content', string>> = {};
    const used = new Set<string>();
    for (const header of headers) {
      const target = headerTarget(header) as keyof typeof mapping | undefined;
      if (!target || used.has(target)) continue;
      mapping[target] = header;
      used.add(target);
    }
    if (!mapping.name || !mapping.content) continue;

    for (let index = 1; index < nonEmpty.length; index += 1) {
      const raw = nonEmpty[index];
      const record: Record<string, string> = {};
      headers.forEach((header, column) => { if (header) record[header] = cellText(raw[column]); });
      const get = (key: keyof typeof mapping) => mapping[key] ? record[mapping[key]!] ?? '' : '';
      const name = get('name');
      const categoryText = get('category');
      rows.push(makeRow({
        key: `file-${fileIndex}-sheet-${sheetIndex}-row-${index + 1}`,
        sourceName: `${file.name} / ${sheetName}`,
        rowNumber: index + 1,
        name,
        category: categoryText ? normalizeCategory(categoryText) : inferCategory(name),
        version: get('version') || '1.0',
        content: get('content'),
        active: parseActive(get('active')),
        recognitionMethod: 'TEXT',
        reviewStatus: 'REVIEWED',
        brandCleaned: false,
      }));
      if (rows.length > MAX_ROWS) {
        throw new BusinessError('CONSENT_IMPORT_TOO_MANY', `单批最多导入 ${MAX_ROWS} 行，请拆分文件后重试。`);
      }
    }
  }
  if (!rows.length) {
    throw new BusinessError('CONSENT_SHEET_EMPTY', '未识别到可导入的数据。请确认首行包含“同意书名称”和“正文”列。');
  }
  return rows;
}

async function parseJson(file: File, fileIndex: number): Promise<ParsedConsentRow[]> {
  let data: unknown;
  try { data = JSON.parse(await file.text()); } catch {
    throw new BusinessError('CONSENT_JSON_INVALID', 'JSON 文件格式不正确，无法解析。');
  }
  const object = data as { templates?: unknown[]; rows?: unknown[]; consents?: unknown[]; tables?: { consentTemplates?: unknown[] } };
  const rawRows = Array.isArray(data) ? data
    : Array.isArray(object?.templates) ? object.templates
      : Array.isArray(object?.rows) ? object.rows
        : Array.isArray(object?.consents) ? object.consents
          : Array.isArray(object?.tables?.consentTemplates) ? object.tables.consentTemplates : null;
  if (!rawRows) {
    throw new BusinessError('CONSENT_JSON_STRUCTURE', 'JSON 需为同意书数组，或包含 templates / rows / consents 数组。');
  }
  if (rawRows.length > MAX_ROWS) throw new BusinessError('CONSENT_IMPORT_TOO_MANY', `单批最多导入 ${MAX_ROWS} 行。`);
  return rawRows.map((raw, index) => {
    const item = (raw ?? {}) as Record<string, unknown>;
    const get = (...keys: string[]) => {
      for (const key of keys) if (item[key] !== undefined) return cellText(item[key]);
      return '';
    };
    const name = get('name', '同意书名称', '模板名称');
    const categoryText = get('category', '分类');
    return makeRow({
      key: `file-${fileIndex}-row-${index + 2}`,
      sourceName: file.name,
      rowNumber: index + 2,
      name,
      category: categoryText ? normalizeCategory(categoryText) : inferCategory(name),
      version: get('version', '版本号') || '1.0',
      content: get('content', '正文', '同意书正文'),
      active: item.active === undefined ? true : parseActive(item.active),
    });
  });
}

/** 逐个解析用户选择的文件；单个文件损坏不会吞掉其他文件的解析结果。 */
async function sha256File(file: File): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', await file.arrayBuffer());
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('').toUpperCase();
}

/** 同一原始 PDF 再次上传：复用已按页面人工校正的 22 个项目，避免 OCR 标题误分组。 */
export async function parseKnownConsentSource(file: File, fileIndex: number): Promise<ParsedConsentRow[] | null> {
  if (!/\.pdf$/i.test(file.name) || file.size < 1000) return null;
  let hash = '';
  try { hash = await sha256File(file); } catch { return null; }
  if (hash !== DEFAULT_CONSENT_SOURCE.sha256) return null;
  return DEFAULT_CONSENT_TEMPLATES.map((item, index) => makeRow({
    key: `file-${fileIndex}-known-${index + 1}`,
    sourceName: `${file.name} / 第 ${item.sourcePages?.join('、')} 页`,
    rowNumber: item.sourcePages?.[0] ?? index + 1,
    name: item.name,
    category: item.category,
    version: item.version,
    content: item.content,
    active: false,
    sourcePages: item.sourcePages,
    recognitionMethod: 'OCR',
    reviewStatus: 'DRAFT',
    needsReview: true,
    reviewed: false,
    brandCleaned: true,
    brandNotes: ['原机构中文名', '原机构英文名与 Logo 页眉'],
    categoryDefault: item.categoryDefault,
    errors: [],
  }));
}

export async function parseConsentImportFiles(files: File[]): Promise<ConsentImportParseResult> {
  if (!files.length) throw new BusinessError('CONSENT_IMPORT_NO_FILE', '请先选择要导入的文件。');
  if (files.length > MAX_ROWS) throw new BusinessError('CONSENT_IMPORT_TOO_MANY', `一次最多选择 ${MAX_ROWS} 个文件。`);
  const allRows: ParsedConsentRow[] = [];

  for (const [fileIndex, file] of files.entries()) {
    const knownRows = await parseKnownConsentSource(file, fileIndex);
    if (knownRows) {
      allRows.push(...knownRows);
      continue;
    }
    const baseName = fileBaseName(file.name);
    const invalid = (message: string): ParsedConsentRow => makeRow({
      key: `file-${fileIndex}-error`, sourceName: file.name, rowNumber: 1,
      name: baseName, category: inferCategory(file.name), version: inferVersion(file.name),
      content: '', active: true, sourceError: message, errors: [message],
    });
    if (file.size > MAX_FILE_BYTES) {
      allRows.push(invalid('文件超过 20 MB，请压缩或拆分后重试'));
      continue;
    }
    try {
      let rows: ParsedConsentRow[];
      if (/\.docx$/i.test(file.name)) rows = await parseDocx(file, fileIndex);
      else if (/\.pdf$/i.test(file.name)) rows = await parsePdf(file, fileIndex);
      else if (/\.(txt|md)$/i.test(file.name)) rows = await parseText(file, fileIndex);
      else if (/\.(xlsx|xls|csv)$/i.test(file.name)) rows = await parseSpreadsheet(file, fileIndex);
      else if (/\.json$/i.test(file.name)) rows = await parseJson(file, fileIndex);
      else if (/\.doc$/i.test(file.name)) {
        allRows.push(invalid('暂不支持旧版 .doc，请用 Word 另存为 .docx，或将正文保存为 .txt'));
        continue;
      } else {
        allRows.push(invalid('不支持该文件格式，请选择 DOCX、PDF、TXT、MD、Excel、CSV 或 JSON'));
        continue;
      }
      allRows.push(...rows);
    } catch (error) {
      const message = error instanceof Error ? error.message : '文件解析失败';
      allRows.push(invalid(message));
    }
  }
  if (!allRows.length) throw new BusinessError('CONSENT_IMPORT_EMPTY', '没有可导入的内容。');
  if (allRows.length > MAX_ROWS) throw new BusinessError('CONSENT_IMPORT_TOO_MANY', `单批最多导入 ${MAX_ROWS} 行，请拆分后重试。`);
  return { rows: allRows, fileName: files.length === 1 ? files[0].name : `${files.length} 个文件` };
}

/** 同分类、同名称、同版本才命中同一模板；同名称的其他版本仅提示，不覆盖。 */
export function compareConsentRows(rows: ParsedConsentRow[], existing: ConsentTemplate[]): ConsentComparisonRow[] {
  const matches = new Map<string, ConsentTemplate>();
  for (const template of existing) {
    const identity = `${normalizeCategory(template.category)}|${normalizeName(template.name)}|${normalizeVersion(template.version)}`;
    if (!matches.has(identity)) matches.set(identity, template);
  }

  // 名称索引单独建立，避免把“名称 + 版本”的键与名称键混用。
  const byName = new Map<string, ConsentTemplate[]>();
  for (const template of existing) {
    const key = `${normalizeCategory(template.category)}|${normalizeName(template.name)}`;
    byName.set(key, [...(byName.get(key) ?? []), template]);
  }

  const fileCounts = new Map<string, number>();
  for (const row of rows) {
    const key = `${normalizeCategory(row.category)}|${normalizeName(row.name)}|${normalizeVersion(row.version)}`;
    if (row.name.trim() && row.version.trim()) fileCounts.set(key, (fileCounts.get(key) ?? 0) + 1);
  }

  return rows.map((row) => {
    // 名称、版本、正文在向导中可编辑，每次对比都重新计算校验结果。
    const errors = validateRow(row);
    const identity = `${normalizeCategory(row.category)}|${normalizeName(row.name)}|${normalizeVersion(row.version)}`;
    const nameKey = `${normalizeCategory(row.category)}|${normalizeName(row.name)}`;
    if (row.name.trim() && row.version.trim() && (fileCounts.get(identity) ?? 0) > 1) {
      errors.push('本批存在同分类、同名称、同版本的重复行，请删除或修改后再导入');
    }
    const exact = matches.get(identity);
    const related = (byName.get(nameKey) ?? []).filter((item) => item.id !== exact?.id);
    const contentChanged = !!exact && normalizeContent(exact.content) !== normalizeContent(row.content);
    const activeChanged = !!exact && exact.active !== row.active;
    if (row.needsReview && !row.reviewed) errors.push('请展开正文校对，对照原件并勾选“已复核”');
    const status: ConsentComparisonStatus = errors.length
      ? 'invalid'
      : !exact ? 'new'
        : contentChanged || activeChanged ? 'different' : 'identical';
    return {
      ...row,
      errors: [...new Set(errors)],
      status,
      existingId: exact?.id,
      existingName: exact?.name,
      existingVersion: exact?.version,
      existingContent: exact?.content,
      contentChanged,
      activeChanged,
      relatedVersions: related.map((item) => item.version),
      action: status === 'new' ? 'create' : 'skip',
    };
  });
}

export interface ConsentImportSummary {
  total: number;
  invalid: number;
  newCount: number;
  identicalCount: number;
  differentCount: number;
  createCount: number;
  overwriteCount: number;
  skipCount: number;
}

export function summarizeConsentImport(rows: ConsentComparisonRow[]): ConsentImportSummary {
  const summary: ConsentImportSummary = {
    total: rows.length, invalid: 0, newCount: 0, identicalCount: 0, differentCount: 0,
    createCount: 0, overwriteCount: 0, skipCount: 0,
  };
  for (const row of rows) {
    if (row.status === 'invalid') { summary.invalid += 1; continue; }
    if (row.status === 'new') summary.newCount += 1;
    if (row.status === 'identical') summary.identicalCount += 1;
    if (row.status === 'different') summary.differentCount += 1;
    if (row.action === 'create') summary.createCount += 1;
    if (row.action === 'overwrite') summary.overwriteCount += 1;
    if (row.action === 'skip') summary.skipCount += 1;
  }
  return summary;
}

export interface ExecuteConsentImportResult {
  created: number;
  updated: number;
  skipped: number;
}

/** 仅写入用户确认的行；覆盖保留原 ID、创建时间，并保留旧版本的其他模板。 */
export async function executeConsentImport(
  rows: ConsentComparisonRow[],
  actorId: string,
): Promise<ExecuteConsentImportResult> {
  const actor = await requireActor(actorId);
  if (!hasPermission(actor, 'action.recordSettingsManage')) throw new BusinessError('FORBIDDEN', '当前员工无知情同意书模板导入权限。');
  // 只要清单中仍有错误行就停止整批写入；用户可修正或移除该行，避免部分导入后才发现遗漏。
  for (const row of rows) {
    const errors = validateRow(row);
    if (!(CONSENT_CATEGORIES as readonly string[]).includes(row.category)) errors.push('请选择有效分类');
    if (row.needsReview && !row.reviewed) errors.push('请先对照原件完成复核');
    if (row.status === 'invalid' || errors.length) {
      throw new BusinessError('CONSENT_IMPORT_INVALID', `「${row.name || row.sourceName}」：${[...new Set(errors)].join('；') || '该行存在重复或其他待处理问题'}`);
    }
  }
  const identities = new Map<string, number>();
  for (const row of rows) {
    const identity = `${normalizeCategory(row.category)}|${normalizeName(row.name)}|${normalizeVersion(row.version)}`;
    identities.set(identity, (identities.get(identity) ?? 0) + 1);
  }
  const duplicated = rows.find((row) => {
    const identity = `${normalizeCategory(row.category)}|${normalizeName(row.name)}|${normalizeVersion(row.version)}`;
    return (identities.get(identity) ?? 0) > 1;
  });
  if (duplicated) {
    throw new BusinessError('CONSENT_IMPORT_INVALID', `「${duplicated.name} v${duplicated.version}」在本批中存在同分类、同名称、同版本的重复行，请先移除或修改。`);
  }

  const selected = rows.filter((row) => row.action !== 'skip');
  if (!selected.length) throw new BusinessError('CONSENT_IMPORT_NONE', '请至少选择一条要导入或更新的同意书。');

  const result: ExecuteConsentImportResult = { created: 0, updated: 0, skipped: 0 };
  const timestamp = nowIso();
  await db.transaction('rw', [db.consentTemplates, db.outbox, db.auditEvents], async () => {
    const current = await db.consentTemplates.toArray();
    const usedIdentities = new Set(current.map((item) => `${normalizeCategory(item.category)}|${normalizeName(item.name)}|${normalizeVersion(item.version)}`));
    const batchIdentities = new Set<string>();

    for (const row of selected) {
      // 上方已逐行校验分类；事务内使用收窄后的局部值，避免写入空分类。
      const category = row.category as ConsentCategory;
      const before = row.existingId ? await db.consentTemplates.get(row.existingId) : undefined;
      if (row.action === 'overwrite') {
        if (!before) throw new BusinessError('CONSENT_IMPORT_CONFLICT', `「${row.name}」的现有模板已不存在，请重新对比。`);
        const sameIdentity = normalizeCategory(before.category) === normalizeCategory(category)
          && normalizeName(before.name) === normalizeName(row.name)
          && normalizeVersion(before.version) === normalizeVersion(row.version);
        if (!sameIdentity) {
          throw new BusinessError('CONSENT_IMPORT_IDENTITY_CHANGED', `「${row.name} ${row.version}」未命中同分类、同名称、同版本的现有模板，不能覆盖其他版本。`);
        }
      }
      const identity = `${normalizeCategory(category)}|${normalizeName(row.name)}|${normalizeVersion(row.version)}`;
      if (row.action === 'create') {
        if (usedIdentities.has(identity) || batchIdentities.has(identity)) {
          throw new BusinessError('CONSENT_IMPORT_DUPLICATE', `「${row.category} / ${row.name} / v${row.version}」已存在；如需更新，请选择覆盖现有同版本模板。`);
        }
        batchIdentities.add(identity);
      }

      const cleanedContent = cleanConsentBrandText(row.content).content;
      const metadata = {
        sourcePages: row.sourcePages,
        sourceFileName: row.sourceName,
        recognitionMethod: row.recognitionMethod ?? 'TEXT',
        reviewStatus: (row.needsReview && !row.reviewed ? 'DRAFT' : (row.reviewStatus ?? 'REVIEWED')) as ConsentTemplate['reviewStatus'],
        brandCleaned: row.brandCleaned ?? false,
        categoryDefault: row.categoryDefault ?? before?.categoryDefault ?? false,
      };
      const saved: ConsentTemplate = before && row.action === 'overwrite' ? {
        ...before,
        ...metadata,
        name: row.name.trim(),
        category,
        version: row.version.trim(),
        content: cleanedContent,
        active: row.active,
        updatedAt: timestamp,
        syncVersion: before.syncVersion + 1,
      } : {
        ...baseFields(),
        ...metadata,
        name: row.name.trim(),
        category,
        version: row.version.trim(),
        content: cleanedContent,
        active: row.active,
      };
      await db.consentTemplates.put(saved);
      await queueUpsert('ConsentTemplate', saved);
      await recordAudit({
        actorId,
        action: before && row.action === 'overwrite' ? 'UPDATE' : 'CREATE',
        entityType: 'ConsentTemplate',
        entityId: saved.id,
        summary: `${before && row.action === 'overwrite' ? '导入更新' : '外部导入'}知情同意书「${saved.name} v${saved.version}」`,
        before: before && row.action === 'overwrite' ? before : undefined,
        after: saved,
        metadata: { source: row.sourceName, rowNumber: row.rowNumber },
      });
      if (before && row.action === 'overwrite') result.updated += 1; else result.created += 1;
    }
    result.skipped = rows.length - selected.length;
  });
  return result;
}

/** 标准批量清单：一行一份同意书，正文内可使用换行。 */
export function downloadConsentImportSample() {
  const sample = [{
    同意书名称: '示例-拔牙知情同意书',
    分类: '拔牙',
    版本号: '1.0',
    状态: '启用',
    正文: '一、病情与诊断\n医生已向患者说明患牙情况及建议拔除的理由。\n\n二、替代方案\n患者已了解保留患牙、其他修复或暂不处理等方案及其局限。\n\n三、主要风险\n包括但不限于出血、感染、疼痛、肿胀、张口受限、邻牙损伤、牙根移位、神经损伤及必要时进一步处理等。\n\n四、术后注意事项\n请按医嘱压迫止血、进食温凉软食并保持口腔清洁；如出血不止、肿胀加重或出现发热，请及时就诊。\n\n患者意见：我已阅读并理解上述内容，有机会提问，同意在医生评估后实施相应治疗。\n患者/代理人签字：________  日期：________\n医生签字：________  日期：________\n\n注意：本示例仅用于说明导入格式，正式文本须由门诊负责人及法律顾问审核。',
  }];
  const worksheet = XLSX.utils.json_to_sheet(sample, { header: [...CONSENT_IMPORT_HEADERS] });
  worksheet['!cols'] = [{ wch: 32 }, { wch: 14 }, { wch: 12 }, { wch: 10 }, { wch: 100 }];
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, worksheet, '知情同意书');
  XLSX.writeFile(workbook, '知情同意书导入格式.xlsx');
}
