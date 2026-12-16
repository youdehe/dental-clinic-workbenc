import type { OfficialPriceAttachment } from '@/domain/types';

/** 天津市医保局公开政策列表；只读取第一页，不模拟登录或绕过访问限制。 */
export const TIANJIN_OFFICIAL_PRICE_LIST_URL = 'https://ylbz.tj.gov.cn/xxgk/zcfg/ybjwj/';
export const OFFICIAL_PRICE_LIST_URL = TIANJIN_OFFICIAL_PRICE_LIST_URL;
export const TIANJIN_OFFICIAL_PRICE_HOST = 'ylbz.tj.gov.cn';
export const OFFICIAL_PRICE_NOTICE_LIMIT = 30;
export const OFFICIAL_PRICE_ATTACHMENT_LIMIT = 30;

export interface OfficialNoticeListItem {
  /** 规范化后的官方 URL，同时作为地区内稳定来源键。 */
  sourceKey: string;
  title: string;
  publishedAt?: string;
  url: string;
}

export interface OfficialNoticeDetail {
  attachments: OfficialPriceAttachment[];
  executionDate?: string;
}

const NAMED_ENTITIES: Record<string, string> = {
  amp: '&',
  apos: "'",
  gt: '>',
  lt: '<',
  nbsp: ' ',
  quot: '"',
  ldquo: '“',
  rdquo: '”',
  lsquo: '‘',
  rsquo: '’',
  mdash: '—',
  ndash: '–',
  hellip: '…',
  middot: '·',
};

function decodeHtmlEntities(value: string): string {
  return value.replace(/&(?:#x([0-9a-f]+)|#([0-9]+)|([a-z][a-z0-9]+));/gi, (
    entity,
    hexCode?: string,
    decimalCode?: string,
    name?: string,
  ) => {
    if (name) return NAMED_ENTITIES[name.toLowerCase()] ?? entity;
    const codePoint = Number.parseInt(hexCode ?? decimalCode ?? '', hexCode ? 16 : 10);
    if (!Number.isInteger(codePoint) || codePoint <= 0 || codePoint > 0x10ffff) return entity;
    try {
      return String.fromCodePoint(codePoint);
    } catch {
      return entity;
    }
  });
}

function compactText(value: string): string {
  return decodeHtmlEntities(value).replace(/[\s\u3000]+/g, ' ').trim();
}

function parseAttributes(tag: string): Record<string, string> {
  const attributes: Record<string, string> = {};
  const pattern = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(tag))) {
    const name = match[1].toLowerCase();
    const rawValue = match[2] ?? match[3] ?? match[4] ?? '';
    attributes[name] = decodeHtmlEntities(rawValue);
  }
  return attributes;
}

/** 删除脚本、样式、内嵌框架和注释；解析器从不执行页面脚本或加载图片。 */
function removeNonContent(html: string): string {
  return html
    .replace(/<!--[\s\S]*?-->/gi, ' ')
    .replace(/<(script|style|noscript|template|svg|iframe|object|embed|head)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, ' ')
    // 未闭合的 script 之后的内容也不能当作可信正文或链接解析。
    .replace(/<script\b[^>]*>[\s\S]*$/i, ' ');
}

function htmlToText(html: string): string {
  const withoutImages = removeNonContent(html).replace(/<img\b[^>]*>/gi, (tag) => {
    const alt = parseAttributes(tag).alt;
    return alt ? ` ${alt} ` : ' ';
  });
  return compactText(withoutImages.replace(/<[^>]*>/g, ' '));
}

function validDate(yearValue: string, monthValue: string, dayValue: string): string | undefined {
  const year = Number(yearValue);
  const month = Number(monthValue);
  const day = Number(dayValue);
  if (year < 1000 || year > 9999 || month < 1 || month > 12 || day < 1 || day > 31) return undefined;
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) {
    return undefined;
  }
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

const LIST_DATE_PATTERN = /(\d{4})\s*(?:[-/.]\s*(\d{1,2})\s*[-/.]\s*(\d{1,2})|年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日?)/g;

function findLastListDate(text: string): string | undefined {
  let result: string | undefined;
  let match: RegExpExecArray | null;
  LIST_DATE_PATTERN.lastIndex = 0;
  while ((match = LIST_DATE_PATTERN.exec(text))) {
    const date = validDate(
      match[1],
      match[2] ?? match[4],
      match[3] ?? match[5],
    );
    if (date) result = date;
  }
  return result;
}

const EXECUTION_DATE_PATTERN = /自\s*(\d{4})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日\s*起\s*执行/g;

function extractExecutionDate(html: string): string | undefined {
  const text = htmlToText(html);
  const dates = new Set<string>();
  let match: RegExpExecArray | null;
  EXECUTION_DATE_PATTERN.lastIndex = 0;
  while ((match = EXECUTION_DATE_PATTERN.exec(text))) {
    const date = validDate(match[1], match[2], match[3]);
    if (date) dates.add(date);
  }
  // 同一正文出现多个不同执行日期时无法可靠判断，宁可留空交由人工核对。
  return dates.size === 1 ? [...dates][0] : undefined;
}

export function isOfficialTianjinPriceUrl(value: string): boolean {
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.username || url.password) return false;
    if (url.port && url.port !== '443') return false;
    const hostname = url.hostname.toLowerCase();
    return hostname === TIANJIN_OFFICIAL_PRICE_HOST
      || hostname.endsWith(`.${TIANJIN_OFFICIAL_PRICE_HOST}`);
  } catch {
    return false;
  }
}

function normalizeParsedUrl(url: URL): string {
  url.hash = '';
  return url.toString();
}

/** 仅解析并规范化允许的官方 HTTPS URL；不发起网络请求。 */
export function normalizeOfficialTianjinPriceUrl(value: string): string | undefined {
  if (!isOfficialTianjinPriceUrl(value)) return undefined;
  try {
    return normalizeParsedUrl(new URL(value));
  } catch {
    return undefined;
  }
}

function resolveOfficialUrl(href: string, baseUrl: string): string | undefined {
  const raw = href.trim();
  if (!raw || raw.startsWith('#') || /^(?:javascript|data|vbscript|mailto|tel):/i.test(raw)) return undefined;
  try {
    const resolved = new URL(raw, baseUrl);
    if (!isOfficialTianjinPriceUrl(resolved.toString())) return undefined;
    return normalizeParsedUrl(resolved);
  } catch {
    return undefined;
  }
}

function isPriceNoticeTitle(title: string): boolean {
  const compact = title.replace(/[\s\u3000]/g, '');
  if (!compact) return false;

  // 药品通知和挂网/集采/配送类耗材信息不是本服务要同步的医疗服务价格通知。
  if (/(?:药品|药物|中成药|中药饮片|疫苗)/.test(compact)) return false;
  if (/挂网|集中采购|带量采购|集采|招标|投标|配送|入围|议价|竞价|交易结果/.test(compact)) return false;
  if (/(?:耗材|试剂|器械|种植体)/.test(compact)
    && /采购|挂网|交易|配送|入围|议价|竞价|招标|投标/.test(compact)) return false;

  return /医疗服务[^，。；;]{0,40}(?:价格|收费标准|支付标准)/.test(compact)
    || /医保[^，。；;]{0,24}支付标准/.test(compact);
}

interface AnchorData {
  title: string;
  url: string;
}

function parseAnchor(anchorHtml: string, attributes: string, baseUrl: string): AnchorData | undefined {
  const attrs = parseAttributes(attributes);
  if (!attrs.href) return undefined;
  const url = resolveOfficialUrl(attrs.href, baseUrl);
  if (!url) return undefined;
  const title = compactText(anchorHtml.replace(/<[^>]*>/g, ' '))
    || compactText(attrs.title || '');
  if (!title) return undefined;
  return { title, url };
}

const ANCHOR_PATTERN = /<a\b([^>]*)>([\s\S]*?)<\/a\s*>/gi;

function addListNotice(
  notices: Map<string, OfficialNoticeListItem>,
  anchor: AnchorData,
  publishedAt?: string,
): void {
  if (!isPriceNoticeTitle(anchor.title)) return;
  const existing = notices.get(anchor.url);
  if (existing) {
    if (!existing.publishedAt && publishedAt) existing.publishedAt = publishedAt;
    if (anchor.title.length > existing.title.length) existing.title = anchor.title;
    return;
  }
  notices.set(anchor.url, {
    sourceKey: anchor.url,
    title: anchor.title,
    ...(publishedAt ? { publishedAt } : {}),
    url: anchor.url,
  });
}

function parseListBlocks(
  html: string,
  baseUrl: string,
  notices: Map<string, OfficialNoticeListItem>,
): void {
  // 按原文顺序处理，避免先解析所有 li 再解析 tr/dd 造成列表顺序错乱。
  const pattern = /<(li|tr|dd)\b[^>]*>([\s\S]*?)<\/\1\s*>/gi;
  let block: RegExpExecArray | null;
  while ((block = pattern.exec(html))) {
    const content = block[2];
    const publishedAt = findLastListDate(htmlToText(content));
    ANCHOR_PATTERN.lastIndex = 0;
    let anchorMatch: RegExpExecArray | null;
    while ((anchorMatch = ANCHOR_PATTERN.exec(content))) {
      const anchor = parseAnchor(anchorMatch[2], anchorMatch[1], baseUrl);
      if (anchor) addListNotice(notices, anchor, publishedAt);
    }
  }
}

/**
 * 从公开列表第一页提取最多 30 条价格相关通知。
 * 支持 li/tr/dd 中“链接标题 + 末尾日期”的常见政府网站结构；无日期时不猜测。
 */
export function parseOfficialNoticeList(html: string, baseUrl: string): OfficialNoticeListItem[] {
  if (!isOfficialTianjinPriceUrl(baseUrl)) return [];
  const safeHtml = removeNonContent(html);
  const notices = new Map<string, OfficialNoticeListItem>();

  parseListBlocks(safeHtml, baseUrl, notices);

  // 兜底处理不在列表容器中的链接；已出现的 URL 只合并日期/标题，不改变顺序。
  ANCHOR_PATTERN.lastIndex = 0;
  let anchorMatch: RegExpExecArray | null;
  while ((anchorMatch = ANCHOR_PATTERN.exec(safeHtml))) {
    const anchor = parseAnchor(anchorMatch[2], anchorMatch[1], baseUrl);
    if (anchor) addListNotice(notices, anchor);
  }

  return [...notices.values()].slice(0, OFFICIAL_PRICE_NOTICE_LIMIT);
}

const FILE_TYPE_BY_EXTENSION: Record<string, OfficialPriceAttachment['fileType']> = {
  pdf: 'PDF',
  xlsx: 'XLSX',
  xls: 'XLS',
  csv: 'CSV',
  doc: 'OTHER',
  docx: 'OTHER',
  wps: 'OTHER',
  et: 'OTHER',
  zip: 'OTHER',
  rar: 'OTHER',
  '7z': 'OTHER',
};

function detectAttachmentType(url: string, name: string): OfficialPriceAttachment['fileType'] | undefined {
  let decodedUrl = url;
  try {
    decodedUrl = decodeURIComponent(url);
  } catch {
    // 保留原始 URL 做扩展名识别，不因为异常编码阻止合法附件。
  }
  const candidates = `${decodedUrl} ${name}`;
  const extensionPattern = /\.([a-z0-9]{2,5})(?=$|[\s?#&)）\]】。，,；;])/gi;
  let match: RegExpExecArray | null;
  let result: OfficialPriceAttachment['fileType'] | undefined;
  while ((match = extensionPattern.exec(candidates))) {
    const type = FILE_TYPE_BY_EXTENSION[match[1].toLowerCase()];
    if (type) result = type;
  }
  return result;
}

function attachmentFallbackName(url: string, index: number): string {
  try {
    const path = new URL(url).pathname;
    const last = path.split('/').filter(Boolean).pop();
    if (last) return decodeURIComponent(last);
  } catch {
    // 使用下方通用名称。
  }
  return `官方附件 ${index + 1}`;
}

/** 提取正文中的常见文档附件；HTML 导航、exe 和非官方链接不会进入附件列表。 */
export function parseOfficialNoticeDetail(html: string, baseUrl: string): OfficialNoticeDetail {
  if (!isOfficialTianjinPriceUrl(baseUrl)) return { attachments: [] };
  const safeHtml = removeNonContent(html);
  const attachments = new Map<string, OfficialPriceAttachment>();

  ANCHOR_PATTERN.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = ANCHOR_PATTERN.exec(safeHtml))) {
    const attrs = parseAttributes(match[1]);
    if (!attrs.href) continue;
    const url = resolveOfficialUrl(attrs.href, baseUrl);
    if (!url) continue;
    const anchorName = compactText(match[2].replace(/<[^>]*>/g, ' '))
      || compactText(attrs.title || '');
    const fileType = detectAttachmentType(url, anchorName);
    if (!fileType) continue;
    if (attachments.has(url)) {
      const existing = attachments.get(url)!;
      if ((!existing.name || existing.name.startsWith('官方附件 ')) && anchorName) {
        existing.name = anchorName;
      }
      continue;
    }
    const name = anchorName || attachmentFallbackName(url, attachments.size);
    attachments.set(url, { name, url, fileType });
  }

  const executionDate = extractExecutionDate(safeHtml);
  return {
    attachments: [...attachments.values()].slice(0, OFFICIAL_PRICE_ATTACHMENT_LIMIT),
    ...(executionDate ? { executionDate } : {}),
  };
}
