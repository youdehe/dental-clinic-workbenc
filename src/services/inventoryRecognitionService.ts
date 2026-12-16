import { PSM, type Worker } from 'tesseract.js';
import { db } from '@/data/db';
import type {
  InventoryCategory, InventoryRecognitionFieldCorrections, InventoryRecognitionRule,
} from '@/domain/types';
import { AI_THEME_SETTINGS_META_KEY, normalizeChatCompletionsEndpoint, parseAiThemeSettings } from './aiThemeService';
import { createId, nowIso } from './id';
import { baseFields, BusinessError, requireActor } from './repository';
import {
  findInventoryByScanCode, scanInbound, searchScanMaterials, type ScanLookupResult,
} from './inventoryService';

/**
 * 照片批量入库：多张图片 → 识别文字 → 待确认清单 → 用户确认后写入库存。
 * 识别优先使用“AI 配置”中支持图片的模型；未配置或调用失败时改用内置本地中文 OCR。
 * 用户确认时把修正过的名称 / 规格 / 匹配结果保存为识别规则，下次同类材料自动套用。
 */

export const MAX_PHOTO_COUNT = 9;
const MAX_IMAGE_BYTES = 15 * 1024 * 1024;
const MAX_IMAGE_EDGE = 2200;
const THUMBNAIL_EDGE = 360;
const REQUEST_TIMEOUT_MS = 90_000;

export interface InventoryPhotoDraftFields {
  name: string;
  specification: string;
  unit: string;
  brand: string;
  manufacturer: string;
  approvalNo: string;
  barcode: string;
  category: InventoryCategory;
  quantity: string;
  batchNo: string;
  producedAt: string;
  expiryDate: string;
  supplier: string;
  documentNo: string;
  unitCost: string;
  note: string;
}

export interface InventoryPhotoDraft extends InventoryPhotoDraftFields {
  id: string;
  fileName: string;
  /** 缩略图 dataURL，仅用于待确认清单预览，不入库。 */
  thumbnail: string;
  rawText: string;
  confidence: number;
  recognizedBy: 'VISION' | 'OCR';
  itemId?: string;
  materialId?: string;
  matchSource: 'INVENTORY' | 'MATERIAL' | 'NONE';
  matchedLabel?: string;
  currentStock?: number;
  trackBatch: boolean;
  appliedRule: boolean;
  needsReview: boolean;
  warnings: string[];
  selected: boolean;
  error?: string;
  /** 识别原始值；用户确认时用于计算学习到的修正。 */
  original: InventoryPhotoDraftFields;
}

export interface InventoryPhotoProgress {
  index: number;
  total: number;
  percent: number;
  stage: 'read' | 'recognize' | 'match';
}

export interface InventoryPhotoConfirmFailure {
  draftId: string;
  name: string;
  message: string;
}

export interface InventoryPhotoConfirmResult {
  succeeded: number;
  failures: InventoryPhotoConfirmFailure[];
}

const EMPTY_FIELDS = (): InventoryPhotoDraftFields => ({
  name: '', specification: '', unit: '', brand: '', manufacturer: '', approvalNo: '', barcode: '',
  category: 'MATERIAL', quantity: '1', batchNo: '', producedAt: '', expiryDate: '', supplier: '',
  documentNo: '', unitCost: '', note: '',
});

const text = (value?: string) => value?.replace(/\s+/g, ' ').trim() ?? '';
const compact = (value?: string) => text(value).toLowerCase().replace(/[\s　()（）[\]【】,，.。;；:：/\\_\-]/g, '');

/** 识别原文签名；用于把用户修正与下次识别对应起来。 */
export function recognitionSourceKey(value: string): string {
  return compact(value);
}

function normalizeDate(raw?: string): string {
  const value = raw?.trim();
  if (!value) return '';
  const match = value.match(/(\d{4})\s*[-年./]\s*(\d{1,2})\s*[-月./]\s*(\d{1,2})/);
  if (!match) {
    const digits = value.match(/^(\d{4})(\d{2})(\d{2})$/);
    if (!digits) return '';
    return `${digits[1]}-${digits[2]}-${digits[3]}`;
  }
  return `${match[1]}-${match[2].padStart(2, '0')}-${match[3].padStart(2, '0')}`;
}

function inferUnit(source: string): string {
  const bracketed = source.match(/[（(]\s*(瓶|支|盒|包|袋|片|卷|套|双|只|个|桶|罐|台|把|根)\s*[)）]/);
  if (bracketed) return bracketed[1];
  const per = source.match(/每\s*(瓶|支|盒|包|袋|片|卷|套|双|只|个|桶|罐|台|把|根)/);
  return per?.[1] ?? '';
}

function inferCategory(source: string): InventoryCategory {
  if (/麻醉|利多卡因|阿替卡因|麻药|注射剂|药品|片剂|胶囊|漱口液|氯己定/.test(source)) return 'MEDICINE';
  if (/手套|口罩|纱布|棉球|一次性|隔离衣|帽子|鞋套/.test(source)) return 'CONSUMABLE';
  if (/车针|器械|钳|剪|镊|探针|充填器|钻头|刀片/.test(source)) return 'INSTRUMENT';
  if (/办公|打印|纸张|文件夹/.test(source)) return 'OFFICE';
  return 'MATERIAL';
}

/** 从包装、随货单等标签文字中提取物资字段；无法确认的字段留空，不推测。 */
export function parseInventoryLabelText(raw: string): Partial<InventoryPhotoDraftFields> {
  const content = raw.replace(/\r/g, '');
  const lines = content.split('\n').map((line) => text(line)).filter(Boolean);
  const result: Partial<InventoryPhotoDraftFields> = {};

  const labeledBarcode = content.match(/(?:商品条码|条形码|条码|barcode|EAN|UPC)\s*[:：]?\s*([0-9]{8,14})/i)?.[1];
  const genericCodes = Array.from(content.matchAll(/(?:^|[^\d])(\d{8,14})(?!\d)/g)).map((match) => match[1]);
  // 优先读取明确标注的条码；否则取 12~14 位标准商品码，避免把 8 位批号误当条码。
  const barcode = labeledBarcode ?? genericCodes.find((code) => code.length >= 12) ?? (labeledBarcode ? undefined : genericCodes.length === 1 ? genericCodes[0] : undefined);
  if (barcode) result.barcode = barcode;

  const approvalNo = content.match(/(?:国械注准|国械注进|国械注许|国械备|[\u4e00-\u9fa5]{1,2}械注准|[\u4e00-\u9fa5]{1,2}械备)\s*\d{6,}/)?.[0];
  if (approvalNo) result.approvalNo = approvalNo.replace(/\s+/g, '');

  const batchNo = content.match(/(?:生产批号|批\s*号|批次号|LOT|Lot|lot)\s*[:：]?\s*([A-Za-z0-9][A-Za-z0-9\-/.]{2,24})/)?.[1];
  if (batchNo) result.batchNo = batchNo;

  const produced = content.match(/(?:生产日期|制造日期|MFG|Mfg|mfg)\s*(?:DATE)?\s*[:：]?\s*([0-9]{4}\s*[-年./]\s*[0-9]{1,2}\s*[-月./]\s*[0-9]{1,2}|\d{8})/)?.[1];
  if (produced) result.producedAt = normalizeDate(produced);

  const expiry = content.match(/(?:有效期至|有效期限至|有效期限|失效日期|有效期|EXP|Exp|exp)\s*(?:DATE)?\s*[:：]?\s*([0-9]{4}\s*[-年./]\s*[0-9]{1,2}\s*[-月./]\s*[0-9]{1,2}|\d{8})/)?.[1];
  if (expiry) result.expiryDate = normalizeDate(expiry);

  const specification = content.match(/(?:规\s*格|型号|净含量|内容量|装量|SPEC|Spec|spec)\s*[:：]?\s*([^\n]{1,40})/)?.[1];
  if (specification) result.specification = text(specification).slice(0, 40);

  const brand = content.match(/(?:品牌|商标|Brand|BRAND|brand)\s*[:：]?\s*([^\s，,;；]{1,24})/)?.[1];
  if (brand) result.brand = brand;

  const manufacturer = content.match(/(?:生产企业名称|生产企业|生产厂家|生产单位|注册人名称|注册人|制造商)\s*[:：]?\s*([^\n]{2,50})/)?.[1];
  if (manufacturer) result.manufacturer = text(manufacturer).slice(0, 50);

  const quantity = content.match(/(?:数\s*量|QTY|Qty|qty)\s*[:：]?\s*([0-9]+(?:\.[0-9]+)?)/)?.[1];
  if (quantity) result.quantity = quantity;

  const named = content.match(/(?:产品名称|商品名称|品名|材料名称|名\s*称)\s*[:：]?\s*([^\n]{2,50})/)?.[1];
  const skip = /注册证|备案|说明书|地址|电话|生产日期|有效期|批号|规格|型号|净含量|生产企业|生产厂家|医疗器械|注意事项|贮存|储运/;
  const candidate = text(named)
    || lines.find((line) => {
      if (line.length < 2 || line.length > 40) return false;
      if (skip.test(line)) return false;
      if (!/[\u4e00-\u9fa5A-Za-z]/.test(line)) return false;
      return true;
    })
    || '';
  if (candidate) result.name = candidate.slice(0, 50);

  const source = [result.name, result.specification, ...lines].filter(Boolean).join(' ');
  const unit = inferUnit(content) || inferUnit(source);
  if (unit) result.unit = unit;
  result.category = inferCategory(source);
  return result;
}

const VISION_PROMPT = `你是口腔诊所库房入库助手。请读取图片中每一件实际到货材料的信息，输出 JSON，不要输出 Markdown 或解释。
格式：{"items":[{"name":"","specification":"","brand":"","manufacturer":"","approvalNo":"","barcode":"","batchNo":"","producedAt":"YYYY-MM-DD","expiryDate":"YYYY-MM-DD","quantity":"","unit":"","supplier":"","documentNo":"","unitCost":"","category":"MATERIAL","confidence":"high","note":""}]}
规则：
1. 一张图片可能包含多个产品或一张随货单的多行，请逐项返回；随货单每行算一项。
2. name 取包装或单据上的产品名称，不要带品牌前缀以外的宣传语；看不清返回空字符串。
3. 只读取图片中真实存在的内容，不要推测批号、效期、数量和价格；缺失字段返回空字符串，confidence 设为 low。
4. 日期统一为 YYYY-MM-DD；数量取该行到货数量；unitCost 为单价数字（元），没有则留空。
5. category 只能取 MATERIAL、MEDICINE、CONSUMABLE、INSTRUMENT、OFFICE、OTHER。
6. 最多返回 50 项，不得增加图片中不存在的材料。`;

interface VisionProvider {
  endpoint: string;
  model: string;
  apiKey: string;
}

async function readVisionProvider(): Promise<VisionProvider | null> {
  const settings = parseAiThemeSettings((await db.meta.get(AI_THEME_SETTINGS_META_KEY))?.value);
  const provider = settings.provider;
  if (!provider.model.trim()) return null;
  const endpoint = normalizeChatCompletionsEndpoint(provider.endpoint);
  if (!provider.apiKey && endpoint.startsWith('https://')) return null;
  return { ...provider, endpoint };
}

function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new BusinessError('PHOTO_UNREADABLE', '图片无法读取，请重新选择清晰的 JPG / PNG / WebP 照片。'));
    image.src = url;
  });
}

function validateImage(file: File) {
  if (!file.type.startsWith('image/')) {
    throw new BusinessError('PHOTO_FORMAT', `「${file.name}」不是图片，请选择 JPG、PNG、WebP 或 HEIC 照片。`);
  }
  if (file.size > MAX_IMAGE_BYTES) {
    throw new BusinessError('PHOTO_SIZE', `「${file.name}」超过 15MB，请压缩后再上传。`);
  }
}

async function imageToDataUrl(file: File, maxEdge: number, quality: number): Promise<string> {
  const ownUrl = URL.createObjectURL(file);
  try {
    const image = await loadImage(ownUrl);
    const scale = Math.min(1, maxEdge / Math.max(image.naturalWidth, image.naturalHeight));
    const width = Math.max(1, Math.round(image.naturalWidth * scale));
    const height = Math.max(1, Math.round(image.naturalHeight * scale));
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext('2d');
    if (!context) throw new BusinessError('PHOTO_CANVAS', '当前浏览器无法处理图片，请改用桌面端或更换图片。');
    context.fillStyle = '#ffffff';
    context.fillRect(0, 0, width, height);
    context.imageSmoothingEnabled = true;
    context.imageSmoothingQuality = 'high';
    context.drawImage(image, 0, 0, width, height);
    return canvas.toDataURL('image/jpeg', quality);
  } finally {
    URL.revokeObjectURL(ownUrl);
  }
}

function responseText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content.map((part) => {
      if (typeof part === 'string') return part;
      if (part && typeof part === 'object' && typeof (part as { text?: unknown }).text === 'string') {
        return (part as { text: string }).text;
      }
      return '';
    }).join('');
  }
  return '';
}

function extractJson(raw: string): unknown {
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/i)?.[1];
  const content = (fenced ?? raw).trim();
  const start = content.indexOf('{');
  const end = content.lastIndexOf('}');
  if (start < 0 || end <= start) throw new BusinessError('PHOTO_VISION_JSON', 'AI 未返回可读的识别结果。');
  return JSON.parse(content.slice(start, end + 1));
}

const CATEGORY_VALUES: InventoryCategory[] = ['MATERIAL', 'MEDICINE', 'CONSUMABLE', 'INSTRUMENT', 'OFFICE', 'OTHER'];

function normalizeCategory(value: unknown): InventoryCategory {
  return CATEGORY_VALUES.includes(value as InventoryCategory) ? value as InventoryCategory : 'MATERIAL';
}

interface VisionItemResult {
  fields: InventoryPhotoDraftFields;
  confidence: number;
}

async function recognizeWithVision(file: File, provider: VisionProvider): Promise<VisionItemResult[]> {
  const dataUrl = await imageToDataUrl(file, MAX_IMAGE_EDGE, 0.9);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const response = await fetch(provider.endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(provider.apiKey ? { Authorization: `Bearer ${provider.apiKey}` } : {}),
      },
      body: JSON.stringify({
        model: provider.model,
        messages: [{
          role: 'user',
          content: [
            { type: 'text', text: VISION_PROMPT },
            { type: 'image_url', image_url: { url: dataUrl, detail: 'high' } },
          ],
        }],
        temperature: 0.1,
        max_tokens: 4000,
        stream: false,
      }),
      signal: controller.signal,
    });
    if (!response.ok) {
      throw new BusinessError('PHOTO_VISION_HTTP', `图片识别服务返回 HTTP ${response.status}。`);
    }
    const payload = await response.json() as { choices?: Array<{ message?: { content?: unknown } }> };
    const content = responseText(payload.choices?.[0]?.message?.content);
    if (!content.trim()) throw new BusinessError('PHOTO_VISION_EMPTY', '图片识别服务没有返回内容。');
    const parsed = extractJson(content) as {
      items?: Array<Record<string, unknown>>;
    };
    const items = Array.isArray(parsed.items) ? parsed.items : [];
    return items.map((item) => {
      const confidenceRaw = String(item.confidence ?? '').toLowerCase();
      const confidence = confidenceRaw === 'high' ? 96 : confidenceRaw === 'low' ? 60 : 82;
      return {
        fields: {
          ...EMPTY_FIELDS(),
          name: text(item.name as string),
          specification: text(item.specification as string),
          unit: text(item.unit as string),
          brand: text(item.brand as string),
          manufacturer: text(item.manufacturer as string),
          approvalNo: text(item.approvalNo as string).replace(/\s+/g, ''),
          barcode: text(item.barcode as string),
          category: normalizeCategory(item.category),
          quantity: text(String(item.quantity ?? '')) || '1',
          batchNo: text(item.batchNo as string),
          producedAt: normalizeDate(item.producedAt as string),
          expiryDate: normalizeDate(item.expiryDate as string),
          supplier: text(item.supplier as string),
          documentNo: text(item.documentNo as string),
          unitCost: text(String(item.unitCost ?? '')),
          note: text(item.note as string),
        },
        confidence,
      };
    });
  } finally {
    clearTimeout(timer);
  }
}

let workerPromise: Promise<Worker> | null = null;

async function getOcrWorker(): Promise<Worker> {
  if (!workerPromise) {
    workerPromise = import('tesseract.js').then(async ({ createWorker, OEM }) => {
      const worker = await createWorker('chi_sim', OEM.LSTM_ONLY, {
        workerPath: `${import.meta.env.BASE_URL}ocr/worker.min.js`,
        corePath: `${import.meta.env.BASE_URL}ocr`,
        langPath: `${import.meta.env.BASE_URL}ocr/lang`,
        gzip: true,
        cacheMethod: 'none',
        workerBlobURL: false,
      });
      await worker.setParameters({
        tessedit_pageseg_mode: PSM.SPARSE_TEXT,
        preserve_interword_spaces: '1',
        user_defined_dpi: '300',
      });
      return worker;
    }).catch((error) => {
      workerPromise = null;
      throw error;
    });
  }
  return workerPromise;
}

function releaseOcrWorker() {
  if (!workerPromise) return;
  const current = workerPromise;
  workerPromise = null;
  void current.then((worker) => worker.terminate()).catch(() => undefined);
}

async function recognizeWithLocalOcr(file: File): Promise<{ text: string; confidence: number }> {
  const dataUrl = await imageToDataUrl(file, MAX_IMAGE_EDGE, 0.92);
  const image = await loadImage(dataUrl);
  const canvas = document.createElement('canvas');
  canvas.width = image.naturalWidth;
  canvas.height = image.naturalHeight;
  const context = canvas.getContext('2d');
  if (!context) throw new BusinessError('PHOTO_CANVAS', '当前浏览器无法处理图片。');
  context.drawImage(image, 0, 0);
  const worker = await getOcrWorker();
  const result = await worker.recognize(canvas);
  canvas.width = 0;
  canvas.height = 0;
  return { text: result.data.text ?? '', confidence: result.data.confidence ?? 0 };
}

function isStrongNameMatch(candidate: string, target: string): boolean {
  const a = compact(candidate);
  const b = compact(target);
  if (!a || !b) return false;
  if (a === b) return true;
  if (a.length >= 3 && b.length >= 3 && (a.includes(b) || b.includes(a))) return true;
  // 允许 OCR 少量错字：共同前缀至少 4 个字符且长度接近。
  let prefix = 0;
  while (prefix < Math.min(a.length, b.length) && a[prefix] === b[prefix]) prefix += 1;
  return prefix >= 4 && Math.abs(a.length - b.length) <= 3;
}

function findRule(parsed: InventoryPhotoDraftFields, rules: InventoryRecognitionRule[]): InventoryRecognitionRule | undefined {
  const keys = [recognitionSourceKey(parsed.name), recognitionSourceKey(parsed.barcode)].filter((key) => key.length >= 2);
  for (const key of keys) {
    const exact = rules.find((rule) => rule.sourceKey === key);
    if (exact) return exact;
  }
  return rules.find((rule) => {
    const key = recognitionSourceKey(parsed.name);
    return key.length >= 4
      && rule.sourceKey.length >= 4
      && (key.includes(rule.sourceKey) || rule.sourceKey.includes(key));
  });
}

function applyCorrections(
  parsed: InventoryPhotoDraftFields,
  corrections?: InventoryRecognitionFieldCorrections,
): InventoryPhotoDraftFields {
  if (!corrections) return parsed;
  const next = { ...parsed };
  for (const [key, value] of Object.entries(corrections) as Array<[keyof InventoryRecognitionFieldCorrections, string | undefined]>) {
    if (value && (key as string) in next) {
      (next as unknown as Record<string, string>)[key as string] = value;
    }
  }
  return next;
}

async function matchCatalog(fields: InventoryPhotoDraftFields): Promise<{
  itemId?: string;
  materialId?: string;
  matchSource: 'INVENTORY' | 'MATERIAL' | 'NONE';
  matchedLabel?: string;
  currentStock?: number;
  trackBatch: boolean;
}> {
  const assign = (match: ScanLookupResult) => ({
    itemId: match.item?.id,
    materialId: match.material?.id,
    matchSource: match.item ? 'INVENTORY' as const : 'MATERIAL' as const,
    matchedLabel: match.item ? `${match.item.name}${match.item.specification ? ` · ${match.item.specification}` : ''}` : match.material?.name,
    currentStock: match.item?.stock,
    trackBatch: match.item?.trackBatch ?? match.material?.category === 'MEDICINE',
  });

  if (fields.barcode && /^\d{8,14}$/.test(fields.barcode.trim())) {
    const exact = await findInventoryByScanCode(fields.barcode.trim());
    if (exact) return assign(exact);
  }
  const keywords = [fields.name, [fields.brand, fields.name].filter(Boolean).join(' '), fields.approvalNo]
    .map((value) => value?.trim())
    .filter((value): value is string => Boolean(value));
  for (const keyword of keywords) {
    const results = await searchScanMaterials(keyword, 8);
    const strong = results.find((result) => isStrongNameMatch(result.item?.name ?? result.material?.name ?? '', fields.name || keyword));
    if (strong) return assign(strong);
  }
  return { matchSource: 'NONE', trackBatch: fields.category === 'MEDICINE' };
}

function buildWarnings(draft: InventoryPhotoDraft): string[] {
  const warnings: string[] = [];
  if (!draft.name.trim()) warnings.push('未识别到材料名称，请手动填写');
  if (!draft.unit.trim()) warnings.push('未识别到单位，请确认');
  if (draft.matchSource === 'NONE') warnings.push('未匹配库房材料，确认后将按新物资建档');
  if (draft.trackBatch && (!draft.batchNo.trim() || !draft.expiryDate)) warnings.push('按批号管理，请补填批号和有效期');
  if (Number(draft.quantity) <= 0) warnings.push('数量需大于 0');
  return warnings;
}

function assembleDraft(init: {
  fileName: string;
  thumbnail: string;
  rawText: string;
  confidence: number;
  recognizedBy: 'VISION' | 'OCR';
  original: InventoryPhotoDraftFields;
  appliedRule: boolean;
  match: Awaited<ReturnType<typeof matchCatalog>>;
}): InventoryPhotoDraft {
  const merged: InventoryPhotoDraftFields = {
    ...init.original,
    specification: init.original.specification,
    unit: init.original.unit || '件',
  };
  const draft: InventoryPhotoDraft = {
    ...merged,
    id: createId(),
    fileName: init.fileName,
    thumbnail: init.thumbnail,
    rawText: init.rawText,
    confidence: Math.round(init.confidence),
    recognizedBy: init.recognizedBy,
    ...init.match,
    appliedRule: init.appliedRule,
    needsReview: true,
    warnings: [],
    selected: true,
    original: { ...init.original },
  };
  draft.needsReview = draft.confidence < 90
    || !draft.name.trim()
    || !draft.original.unit.trim()
    || draft.matchSource === 'NONE';
  draft.warnings = buildWarnings(draft);
  return draft;
}

/**
 * 识别多张照片，返回待确认清单。
 * 一张照片可能拆出多行材料；照片仅用于本次识别，结果不含照片数据入库。
 */
export async function recognizeInventoryPhotos(
  files: File[],
  actorId: string,
  onProgress?: (progress: InventoryPhotoProgress) => void,
): Promise<InventoryPhotoDraft[]> {
  await requireActor(actorId);
  if (!files.length) throw new BusinessError('PHOTO_EMPTY', '请先选择要识别的照片。');
  if (files.length > MAX_PHOTO_COUNT) throw new BusinessError('PHOTO_LIMIT', `一次最多识别 ${MAX_PHOTO_COUNT} 张照片，请分批上传。`);
  files.forEach(validateImage);

  const rules = await db.inventoryRecognitionRules.toArray();
  const provider = await readVisionProvider().catch(() => null);
  const drafts: InventoryPhotoDraft[] = [];

  try {
    for (let index = 0; index < files.length; index += 1) {
      const file = files[index];
      onProgress?.({ index, total: files.length, percent: Math.round((index / files.length) * 100), stage: 'read' });
      const thumbnail = await imageToDataUrl(file, THUMBNAIL_EDGE, 0.7);
      let rawText = '';
      let confidence = 0;
      let recognizedBy: 'VISION' | 'OCR' = 'OCR';
      let items: InventoryPhotoDraftFields[] = [];

      if (provider) {
        try {
          const vision = await recognizeWithVision(file, provider);
          recognizedBy = 'VISION';
          items = vision.map((entry) => entry.fields);
          confidence = vision.length
            ? Math.round(vision.reduce((sum, entry) => sum + entry.confidence, 0) / vision.length)
            : 0;
        } catch (error) {
          console.warn('[inventory-photo] 视觉模型识别失败，改用本地 OCR', error);
          items = [];
        }
      }
      if (!items.length) {
        const ocr = await recognizeWithLocalOcr(file);
        rawText = ocr.text;
        confidence = ocr.confidence;
        items = [{ ...EMPTY_FIELDS(), ...parseInventoryLabelText(ocr.text) }];
      }
      onProgress?.({ index, total: files.length, percent: Math.round(((index + 0.6) / files.length) * 100), stage: 'recognize' });

      for (const parsed of items) {
        const { fields, rule } = applyRecognitionRules(parsed, rules);
        const original = { ...parsed };
        const match = (await matchCatalogFromRule(rule)) ?? await matchCatalog(fields);
        const draft = assembleDraft({ fileName: file.name, thumbnail, rawText, confidence, recognizedBy, original, appliedRule: Boolean(rule), match });
        if (rule) {
          draft.warnings = [...draft.warnings, '已套用上次的人工修正'];
        }
        drafts.push(draft);
      }
      onProgress?.({ index: index + 1, total: files.length, percent: Math.round(((index + 1) / files.length) * 100), stage: 'match' });
    }
  } finally {
    releaseOcrWorker();
  }
  return drafts;
}

async function matchCatalogFromRule(rule?: InventoryRecognitionRule) {
  if (!rule) return undefined;
  const item = rule.itemId ? await db.inventoryItems.get(rule.itemId) : undefined;
  const material = rule.materialId ? await db.materialCatalog.get(rule.materialId) : undefined;
  if (!item && !material) return undefined;
  return {
    itemId: item?.id ?? rule.itemId,
    materialId: material?.id ?? rule.materialId,
    matchSource: item ? 'INVENTORY' as const : 'MATERIAL' as const,
    matchedLabel: item
      ? `${item.name}${item.specification ? ` · ${item.specification}` : ''}`
      : material?.name,
    currentStock: item?.stock,
    trackBatch: item?.trackBatch ?? material?.category === 'MEDICINE',
  };
}

/** 把历史修正套用到本次识别字段；供识别流程与测试共用。 */
export function applyRecognitionRules(
  parsed: InventoryPhotoDraftFields,
  rules: InventoryRecognitionRule[],
): { fields: InventoryPhotoDraftFields; rule?: InventoryRecognitionRule } {
  const rule = findRule(parsed, rules);
  return { fields: applyCorrections(parsed, rule?.corrections), rule };
}

/** 手动把待确认项匹配到库房材料 / 库存档案。 */
export async function matchPhotoDraftCandidates(keyword: string): Promise<ScanLookupResult[]> {
  return searchScanMaterials(keyword, 8);
}

function diffCorrections(original: InventoryPhotoDraftFields, confirmed: InventoryPhotoDraftFields): InventoryRecognitionFieldCorrections | undefined {
  const corrections: InventoryRecognitionFieldCorrections = {};
  const keys: Array<keyof InventoryRecognitionFieldCorrections> = [
    'name', 'specification', 'unit', 'brand', 'manufacturer', 'approvalNo', 'barcode', 'category',
  ];
  for (const key of keys) {
    const before = text(original[key]);
    const after = text(confirmed[key]);
    if (after && before !== after) {
      (corrections as Record<string, string>)[key] = after;
    }
  }
  return Object.keys(corrections).length ? corrections : undefined;
}

async function saveRecognitionRule(draft: InventoryPhotoDraft, itemId: string) {
  const sourceKey = recognitionSourceKey(draft.original.name || draft.original.barcode || draft.name);
  if (!sourceKey) return;
  const corrections = diffCorrections(draft.original, draft);
  const existing = await db.inventoryRecognitionRules.where('sourceKey').equals(sourceKey).first();
  const timestamp = nowIso();
  if (existing) {
    const next: InventoryRecognitionRule = {
      ...existing,
      itemId,
      materialId: draft.materialId ?? existing.materialId,
      corrections: corrections ?? existing.corrections,
      rawText: draft.original.name || existing.rawText,
      hitCount: existing.hitCount + 1,
      lastMatchedAt: timestamp,
      updatedAt: timestamp,
      syncVersion: existing.syncVersion + 1,
    };
    await db.inventoryRecognitionRules.put(next);
    return;
  }
  const rule: InventoryRecognitionRule = {
    ...baseFields(),
    id: createId(),
    sourceKey,
    kind: 'FIELD_CORRECTION',
    rawText: draft.original.name || draft.original.barcode || draft.name,
    itemId,
    materialId: draft.materialId,
    corrections,
    hitCount: 1,
    lastMatchedAt: timestamp,
  };
  await db.inventoryRecognitionRules.put(rule);
}

/**
 * 确认上传待确认清单：逐条写入入库流水与批次；成功的项记录识别修正，失败的项保留给用户修改。
 */
export async function confirmInventoryPhotoDrafts(
  drafts: InventoryPhotoDraft[],
  actorId: string,
): Promise<InventoryPhotoConfirmResult> {
  await requireActor(actorId);
  const selected = drafts.filter((draft) => draft.selected);
  if (!selected.length) throw new BusinessError('PHOTO_NONE_SELECTED', '请至少勾选一项待入库材料。');
  const failures: InventoryPhotoConfirmFailure[] = [];
  let succeeded = 0;

  for (const draft of selected) {
    const quantity = Number(draft.quantity);
    if (!draft.name.trim() || !draft.unit.trim()) {
      failures.push({ draftId: draft.id, name: draft.name || '未命名材料', message: '请填写材料名称和单位。' });
      continue;
    }
    if (!Number.isFinite(quantity) || quantity <= 0) {
      failures.push({ draftId: draft.id, name: draft.name, message: '入库数量必须大于 0。' });
      continue;
    }
    if (draft.trackBatch && (!draft.batchNo.trim() || !draft.expiryDate)) {
      failures.push({ draftId: draft.id, name: draft.name, message: '按批号管理，请补填批号和有效期。' });
      continue;
    }
    try {
      const result = await scanInbound({
        code: draft.barcode.trim() || draft.name.trim(),
        quantity,
        actorId,
        itemId: draft.itemId,
        materialId: draft.materialId,
        name: draft.name,
        barcode: draft.barcode,
        category: draft.category,
        specification: draft.specification,
        unit: draft.unit,
        brand: draft.brand,
        manufacturer: draft.manufacturer,
        approvalNo: draft.approvalNo,
        purchasePriceFen: draft.unitCost.trim() ? Math.round(Number(draft.unitCost) * 100) : undefined,
        trackBatch: draft.trackBatch,
        batchNo: draft.batchNo,
        producedAt: draft.producedAt,
        expiryDate: draft.expiryDate,
        documentNo: draft.documentNo,
        supplier: draft.supplier,
        note: draft.note || '照片识别入库',
      });
      succeeded += 1;
      await saveRecognitionRule(draft, result.item.id);
    } catch (error) {
      failures.push({
        draftId: draft.id,
        name: draft.name || '未命名材料',
        message: error instanceof Error ? error.message : '入库失败',
      });
    }
  }
  return { succeeded, failures };
}

/** 清空全部识别记忆；只影响照片识别的自动修正，不影响库存与物资档案。 */
export async function clearInventoryRecognitionRules(actorId: string): Promise<number> {
  await requireActor(actorId);
  const rules = await db.inventoryRecognitionRules.toArray();
  await db.inventoryRecognitionRules.bulkDelete(rules.map((rule) => rule.id));
  return rules.length;
}
