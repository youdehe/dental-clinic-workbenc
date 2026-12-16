import { PSM, type Worker } from 'tesseract.js';
import { db } from '@/data/db';
import type { FinanceCategory, FinanceReceiptAttachment } from '@/domain/types';
import { AI_THEME_SETTINGS_META_KEY, normalizeChatCompletionsEndpoint, parseAiThemeSettings } from './aiThemeService';
import { createId, downloadBlob, nowIso, sha256 } from './id';
import { BusinessError } from './repository';

/** 支出发票/收据/付款截图：识别结果仅为待核对草稿，用户确认后才写入财务流水。 */

const MAX_IMAGE_BYTES = 15 * 1024 * 1024;
const MAX_IMAGE_EDGE = 2200;
const REQUEST_TIMEOUT_MS = 90_000;

export interface ExpenseReceiptDraft {
  amount: string;
  occurredAt: string;
  counterparty: string;
  referenceNo: string;
  summary: string;
  category?: FinanceCategory;
  paymentMethod?: 'CASH' | 'WECHAT' | 'ALIPAY' | 'BANK_CARD' | 'BANK_TRANSFER' | 'OTHER';
  rawText: string;
  recognizedBy: 'VISION' | 'OCR';
  confidence: number;
  warnings: string[];
}

export interface PendingExpenseReceipt {
  localId: string;
  file: File;
  preview: string;
  draft?: ExpenseReceiptDraft;
  recognizing?: boolean;
  error?: string;
}

function compact(value: unknown): string {
  return String(value ?? '').replace(/\s+/g, ' ').trim();
}

function normalizeDate(raw?: string): string {
  const value = compact(raw);
  const match = value.match(/(\d{4})\s*[-年./]\s*(\d{1,2})\s*[-月./]\s*(\d{1,2})/);
  if (!match) {
    const digits = value.match(/^(20\d{2})(\d{2})(\d{2})$/);
    if (!digits) return '';
    return `${digits[1]}-${digits[2]}-${digits[3]}`;
  }
  return `${match[1]}-${match[2].padStart(2, '0')}-${match[3].padStart(2, '0')}`;
}

function normalizeAmount(raw: unknown): string {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) return raw.toFixed(2);
  const value = compact(raw).replace(/[,，¥￥\s]/g, '');
  const match = value.match(/(?:合计|价税合计|金额|实收|实付|支付金额|总金额)?[^\d]{0,12}(\d+(?:\.\d{1,2})?)/);
  if (!match) return '';
  const amount = Number(match[1]);
  return Number.isFinite(amount) && amount > 0 ? amount.toFixed(2) : '';
}

function inferCategory(text: string): FinanceCategory | undefined {
  if (/加工费|义齿|技工所|牙冠加工/.test(text)) return 'LAB';
  if (/房租|租金|物业费/.test(text)) return 'RENT';
  if (/工资|薪酬|奖金|社保|公积金/.test(text)) return 'SALARY';
  if (/水费|电费|燃气|水电费|网络费|电话费/.test(text)) return 'UTILITIES';
  if (/推广|广告|美团|抖音|宣传|印刷/.test(text)) return 'MARKETING';
  if (/设备|牙椅|灭菌器|检测仪|器械设备/.test(text)) return 'EQUIPMENT';
  if (/材料|耗材|药品|手套|口罩|车针|采购/.test(text)) return 'MATERIAL';
  return 'OTHER_EXPENSE';
}

function inferPayment(text: string): ExpenseReceiptDraft['paymentMethod'] {
  if (/微信|WeChat/i.test(text)) return 'WECHAT';
  if (/支付宝|Alipay/i.test(text)) return 'ALIPAY';
  if (/银行转账|网银|对公转账|汇款/.test(text)) return 'BANK_TRANSFER';
  if (/银行卡|刷卡|POS/.test(text)) return 'BANK_CARD';
  if (/现金/.test(text)) return 'CASH';
  return undefined;
}

/** 本地 OCR 保守解析：优先价税合计/实付，无法确定总金额时不返回金额。 */
export function parseExpenseReceiptText(raw: string): ExpenseReceiptDraft {
  const content = raw.replace(/\r/g, '');
  const totalPatterns = [
    /价税合计[^0-9¥￥]{0,20}[¥￥]?\s*([0-9]+(?:[,，][0-9]{3})*(?:\.[0-9]{1,2})?)/,
    /(?:合计金额|合计|总金额|实付金额|实收金额|支付金额|付款金额|实付|实收|应付)[^0-9¥￥]{0,16}[¥￥]?\s*([0-9]+(?:[,，][0-9]{3})*(?:\.[0-9]{1,2})?)/,
    /[¥￥]\s*([0-9]+(?:[,，][0-9]{3})*(?:\.[0-9]{1,2})?)/,
  ];
  let amount = '';
  for (const pattern of totalPatterns) {
    const matched = content.match(pattern)?.[1];
    if (matched) { amount = normalizeAmount(matched); break; }
  }
  const dateMatch = content.match(/(?:开票日期|交易日期|付款日期|支付时间|日期|时间)\s*[:：]?\s*(20\d{2}\s*[-年./]\s*\d{1,2}\s*[-月./]\s*\d{1,2})/)?.[1]
    ?? content.match(/(20\d{2}\s*[-年./]\s*\d{1,2}\s*[-月./]\s*\d{1,2})/)?.[1];
  const referenceNo = content.match(/(?:发票号码|发票号|票据号码|单据编号|交易单号|支付单号|订单号|流水号|No\.?)\s*[:：]?\s*([A-Za-z0-9][A-Za-z0-9\-_]{5,40})/i)?.[1] ?? '';
  const counterparty = content.match(/(?:销售方名称|销售方|收款方|收款人|商户名称|商户|供应商|开票单位)\s*[:：]?\s*([^\n]{2,50})/)?.[1]
    ?? content.split('\n').map((line) => compact(line)).find((line) => /(?:有限公司|有限责任公司|商行|经营部|诊所|门诊|商店|药店|技工所|供应商)/.test(line) && line.length <= 50)
    ?? '';
  const cleanCounterparty = compact(counterparty)
    .replace(/^(?:销?售?方名称|收?款方|收款人|商户名称|商户|供应商|开票单位)\s*[:：]\s*/, '')
    .slice(0, 80);
  const summary = inferCategory(content) === 'OTHER_EXPENSE'
    ? (counterparty ? `票据支出 · ${counterparty.slice(0, 30)}` : '')
    : '';
  const warnings: string[] = [];
  if (!amount) warnings.push('未可靠识别合计/实付金额，请手动填写并核对票据总额');
  if (!dateMatch) warnings.push('未识别付款/开票日期，请确认实际付款日期');
  if (!counterparty) warnings.push('未识别收款方，请补充');
  if (/发票|收据|账单|付款|支付/.test(content) === false) warnings.push('请确认照片是本次经营支出的发票、收据或付款截图');
  return {
    amount,
    occurredAt: normalizeDate(dateMatch),
    counterparty: cleanCounterparty,
    referenceNo: compact(referenceNo),
    summary,
    category: inferCategory(content),
    paymentMethod: inferPayment(content),
    rawText: content.slice(0, 20_000),
    recognizedBy: 'OCR',
    confidence: amount && dateMatch ? 72 : 45,
    warnings,
  };
}

export function validateExpenseImage(file: File): void {
  if (!file.type.startsWith('image/')) throw new BusinessError('RECEIPT_IMAGE_ONLY', `「${file.name}」不是图片，请选择 JPG、PNG 或 WebP 照片。`);
  if (file.size === 0) throw new BusinessError('RECEIPT_EMPTY', `「${file.name}」为空文件。`);
  if (file.size > MAX_IMAGE_BYTES) throw new BusinessError('RECEIPT_TOO_LARGE', `「${file.name}」超过 15 MB，请压缩后上传。`);
}

export async function makeExpenseReceiptPreview(file: File): Promise<string> {
  const url = URL.createObjectURL(file);
  try {
    const image = await new Promise<HTMLImageElement>((resolve, reject) => {
      const element = new Image();
      element.onload = () => resolve(element);
      element.onerror = () => reject(new BusinessError('RECEIPT_UNREADABLE', '图片无法读取，请重新选择清晰照片。'));
      element.src = url;
    });
    const scale = Math.min(1, 720 / Math.max(image.naturalWidth, image.naturalHeight));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
    const context = canvas.getContext('2d');
    if (!context) return url;
    context.fillStyle = '#fff'; context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL('image/jpeg', 0.82);
  } finally {
    URL.revokeObjectURL(url);
  }
}

async function imageToDataUrl(file: File): Promise<string> {
  const url = URL.createObjectURL(file);
  try {
    const image = await new Promise<HTMLImageElement>((resolve, reject) => {
      const element = new Image();
      element.onload = () => resolve(element);
      element.onerror = () => reject(new BusinessError('RECEIPT_UNREADABLE', '图片无法读取，请重新选择清晰照片。'));
      element.src = url;
    });
    const scale = Math.min(1, MAX_IMAGE_EDGE / Math.max(image.naturalWidth, image.naturalHeight));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
    const context = canvas.getContext('2d');
    if (!context) throw new BusinessError('RECEIPT_CANVAS', '浏览器无法处理该图片。');
    context.fillStyle = '#fff'; context.fillRect(0, 0, canvas.width, canvas.height);
    context.imageSmoothingEnabled = true; context.imageSmoothingQuality = 'high';
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL('image/jpeg', 0.9);
  } finally { URL.revokeObjectURL(url); }
}

const VISION_PROMPT = `你是口腔诊所运营支出票据录入助手。读取发票、收据、账单或付款截图，只返回 JSON，不要 Markdown。
格式：{"amount":"","occurredAt":"YYYY-MM-DD","counterparty":"","referenceNo":"","summary":"","category":"OTHER_EXPENSE","paymentMethod":"","rawText":"","warnings":[]}
规则：
1. amount 只取票据的价税合计、实付金额或支付总额；若存在多个金额且无法确定合计，留空，不要选择明细行单价。
2. occurredAt 取实际付款/交易日期；没有则取开票日期，并在 warnings 说明。不得使用今天代替。
3. counterparty 取销售方、收款方或商户全称；referenceNo 取发票号码、交易单号等。
4. summary 用简短中文概括费用事项；无法判断具体事项时留空。
5. category 只能是 LAB、MATERIAL、SALARY、RENT、UTILITIES、MARKETING、EQUIPMENT、OTHER_EXPENSE；不确定用 OTHER_EXPENSE。
6. paymentMethod 只能是 CASH、WECHAT、ALIPAY、BANK_CARD、BANK_TRANSFER、OTHER 或空字符串。
7. rawText 保留识别到的关键文字；warnings 列出缺失、模糊、金额不一致等需要人工核对的问题。不得推测图片中不存在的内容。`;

interface VisionProvider { endpoint: string; model: string; apiKey: string }

async function readVisionProvider(): Promise<VisionProvider | null> {
  const settings = parseAiThemeSettings((await db.meta.get(AI_THEME_SETTINGS_META_KEY))?.value);
  if (!settings.provider.model.trim()) return null;
  const endpoint = normalizeChatCompletionsEndpoint(settings.provider.endpoint);
  if (!settings.provider.apiKey && endpoint.startsWith('https://')) return null;
  return { ...settings.provider, endpoint };
}

function responseText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.map((part) => {
    if (typeof part === 'string') return part;
    if (part && typeof part === 'object' && typeof (part as { text?: unknown }).text === 'string') return (part as { text: string }).text;
    return '';
  }).join('');
  return '';
}

function extractJson(raw: string): Record<string, unknown> {
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/i)?.[1];
  const content = (fenced ?? raw).trim();
  const start = content.indexOf('{'); const end = content.lastIndexOf('}');
  if (start < 0 || end <= start) throw new BusinessError('RECEIPT_VISION_JSON', 'AI 未返回可解析的票据字段。');
  return JSON.parse(content.slice(start, end + 1)) as Record<string, unknown>;
}

async function recognizeWithVision(file: File, provider: VisionProvider): Promise<ExpenseReceiptDraft> {
  const dataUrl = await imageToDataUrl(file);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const response = await fetch(provider.endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(provider.apiKey ? { Authorization: `Bearer ${provider.apiKey}` } : {}) },
      body: JSON.stringify({
        model: provider.model,
        messages: [{ role: 'user', content: [
          { type: 'text', text: VISION_PROMPT },
          { type: 'image_url', image_url: { url: dataUrl, detail: 'high' } },
        ] }],
        temperature: 0.1, max_tokens: 2000, stream: false,
      }),
      signal: controller.signal,
    });
    if (!response.ok) throw new BusinessError('RECEIPT_VISION_HTTP', `图片识别服务返回 HTTP ${response.status}。`);
    const payload = await response.json() as { choices?: Array<{ message?: { content?: unknown } }> };
    const content = responseText(payload.choices?.[0]?.message?.content);
    if (!content.trim()) throw new BusinessError('RECEIPT_VISION_EMPTY', '图片识别服务没有返回内容。');
    const result = extractJson(content);
    const allowedCategories: FinanceCategory[] = ['LAB', 'MATERIAL', 'SALARY', 'RENT', 'UTILITIES', 'MARKETING', 'EQUIPMENT', 'OTHER_EXPENSE'];
    const category = allowedCategories.includes(result.category as FinanceCategory) ? result.category as FinanceCategory : 'OTHER_EXPENSE';
    const payment = inferPayment(compact(result.paymentMethod));
    const warnings = Array.isArray(result.warnings) ? result.warnings.map((item) => compact(item)).filter(Boolean).slice(0, 6) : [];
    if (!normalizeAmount(result.amount)) warnings.push('未可靠识别合计/实付金额，请手动填写并核对票据总额');
    const occurredAt = normalizeDate(compact(result.occurredAt));
    if (!occurredAt) warnings.push('未识别付款/开票日期，请确认实际付款日期');
    warnings.push('AI 识别结果仅为草稿，请对照原图核对后保存');
    return {
      amount: normalizeAmount(result.amount),
      occurredAt,
      counterparty: compact(result.counterparty).slice(0, 80),
      referenceNo: compact(result.referenceNo),
      summary: compact(result.summary).slice(0, 100),
      category,
      paymentMethod: payment,
      rawText: compact(result.rawText).slice(0, 20_000),
      recognizedBy: 'VISION',
      confidence: 88,
      warnings,
    };
  } finally { clearTimeout(timer); }
}

let workerPromise: Promise<Worker> | null = null;
async function getOcrWorker(): Promise<Worker> {
  if (!workerPromise) {
    workerPromise = import('tesseract.js').then(async ({ createWorker, OEM }) => {
      const worker = await createWorker('chi_sim', OEM.LSTM_ONLY, {
        workerPath: `${import.meta.env.BASE_URL}ocr/worker.min.js`,
        corePath: `${import.meta.env.BASE_URL}ocr`,
        langPath: `${import.meta.env.BASE_URL}ocr/lang`,
        gzip: true, cacheMethod: 'none', workerBlobURL: false,
      });
      await worker.setParameters({ tessedit_pageseg_mode: PSM.SPARSE_TEXT, preserve_interword_spaces: '1', user_defined_dpi: '300' });
      return worker;
    }).catch((error) => { workerPromise = null; throw error; });
  }
  return workerPromise;
}

async function recognizeWithOcr(file: File): Promise<ExpenseReceiptDraft> {
  const dataUrl = await imageToDataUrl(file);
  const image = await new Promise<HTMLImageElement>((resolve, reject) => {
    const element = new Image(); element.onload = () => resolve(element); element.onerror = () => reject(new BusinessError('RECEIPT_UNREADABLE', '图片无法读取')); element.src = dataUrl;
  });
  const canvas = document.createElement('canvas');
  canvas.width = image.naturalWidth; canvas.height = image.naturalHeight;
  const context = canvas.getContext('2d');
  if (!context) throw new BusinessError('RECEIPT_CANVAS', '浏览器无法处理图片。');
  context.drawImage(image, 0, 0);
  const worker = await getOcrWorker();
  const result = await worker.recognize(canvas);
  canvas.width = 0; canvas.height = 0;
  return parseExpenseReceiptText(result.data.text ?? '');
}

export async function recognizeExpenseReceipt(file: File): Promise<ExpenseReceiptDraft> {
  validateExpenseImage(file);
  const provider = await readVisionProvider();
  if (provider) {
    try { return await recognizeWithVision(file, provider); }
    catch (error) { console.warn('[expense-receipt] 视觉识别失败，改用本地 OCR', error); }
  }
  try {
    const draft = await recognizeWithOcr(file);
    if (provider) draft.warnings.unshift('AI 视觉识别暂不可用，已改用本地 OCR；请重点核对金额和收款方');
    return draft;
  } catch (error) {
    if (error instanceof BusinessError) throw error;
    throw new BusinessError('RECEIPT_OCR_FAILED', '本地 OCR 未能完成。您仍可保存照片并手动填写支出信息。');
  }
}

/** 原图在点击“确认支出”时才写入数据库，取消登记不会留下孤儿附件。 */
export async function storeExpenseReceipts(
  files: PendingExpenseReceipt[], actorId: string,
): Promise<FinanceReceiptAttachment[]> {
  const result: FinanceReceiptAttachment[] = [];
  const timestamp = nowIso();
  try {
    for (const item of files) {
      validateExpenseImage(item.file);
      const digest = await sha256(item.file);
      const blobId = createId('finance-receipt-blob');
      await db.fileBlobs.add({ id: blobId, blob: item.file, fileName: item.file.name, sha256: digest, createdAt: timestamp });
      result.push({
        id: createId('finance-receipt'), blobId, fileName: item.file.name,
        mimeType: item.file.type || 'image/jpeg', size: item.file.size, sha256: digest,
        uploadedById: actorId, uploadedAt: timestamp,
        recognizedBy: item.draft?.recognizedBy,
        ocrText: item.draft?.rawText,
      });
    }
    return result;
  } catch (error) {
    if (result.length) await db.fileBlobs.bulkDelete(result.map((item) => item.blobId)).catch(() => undefined);
    throw error;
  }
}

export async function getExpenseReceiptUrl(attachment: FinanceReceiptAttachment): Promise<string> {
  const row = await db.fileBlobs.get(attachment.blobId);
  if (!row) throw new BusinessError('RECEIPT_FILE_MISSING', `附件 ${attachment.fileName} 的原件不存在，请从备份恢复。`);
  return URL.createObjectURL(row.blob);
}

export async function downloadExpenseReceipt(attachment: FinanceReceiptAttachment): Promise<void> {
  const row = await db.fileBlobs.get(attachment.blobId);
  if (!row) throw new BusinessError('RECEIPT_FILE_MISSING', `附件 ${attachment.fileName} 的原件不存在，请从备份恢复。`);
  downloadBlob(row.blob, attachment.fileName);
}
