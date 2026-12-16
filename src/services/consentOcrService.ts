import { PSM, type Worker } from 'tesseract.js';
import type { ConsentCategory } from '@/domain/types';
import { BusinessError } from './repository';
import { cleanConsentBrandText } from './consentTemplateImportService';

/**
 * 本地同意书 OCR。
 *
 * Worker、WASM 与中文训练数据均来自 public/ocr，不访问第三方 CDN。
 * 识别结果仅为待复核草稿，不能视为逐字准确的法律/医学文本。
 */

export interface ConsentOcrPage {
  page: number;
  text: string;
  confidence: number;
  title: string;
  category: ConsentCategory;
  /** 新治疗项目首页；连续的方案/签字页合并到上一份同意书。 */
  startsDocument: boolean;
}

export interface ConsentOcrProgress {
  stage: 'render' | 'recognize' | 'group';
  page: number;
  total: number;
  percent: number;
}

export interface OcrConsentDocument {
  key: string;
  name: string;
  category: ConsentCategory;
  content: string;
  sourcePages: number[];
  confidence: number;
  needsReview: true;
  brandNotes: string[];
}

const TITLE_RULES: Array<{ pattern: RegExp; title: string; category: ConsentCategory }> = [
  { pattern: /牙\s*周\s*基\s*础\s*治\s*疗\s*知\s*情\s*同\s*意\s*书/, title: '牙周基础治疗知情同意书', category: '牙周' },
  { pattern: /牙\s*齿\s*美\s*容\s*修\s*复\s*知\s*情\s*同\s*意\s*书/, title: '牙齿美容修复知情同意书', category: '修复' },
  { pattern: /美\s*白\s*知\s*情\s*同\s*意\s*书/, title: '牙齿美白知情同意书', category: '美白' },
  { pattern: /麻\s*醉\s*知\s*情\s*同\s*意\s*书/, title: '麻醉知情同意书', category: '麻醉' },
  { pattern: /口\s*腔\s*活\s*动\s*修\s*复\s*知\s*情\s*同\s*意\s*书/, title: '口腔活动修复知情同意书', category: '修复' },
  { pattern: /固\s*定\s*修\s*复\s*知\s*情\s*同\s*意\s*书/, title: '固定修复知情同意书', category: '修复' },
  { pattern: /乳\s*牙\s*根\s*管\s*治\s*疗\s*知\s*情\s*同\s*意\s*书/, title: '乳牙根管治疗知情同意书', category: '儿童治疗' },
  { pattern: /根\s*管\s*治\s*疗\s*知\s*情\s*同\s*意\s*书/, title: '根管治疗知情同意书', category: '根管' },
  { pattern: /儿\s*童\s*治\s*疗\s*知\s*情\s*同\s*意\s*书/, title: '儿童治疗知情同意书', category: '儿童治疗' },
  { pattern: /种\s*植\s*术?\s*知\s*情\s*同\s*意\s*书/, title: '种植手术知情同意书', category: '种植' },
  { pattern: /正\s*畸\s*产\s*品\s*质\s*保\s*协\s*议/, title: '正畸产品质保协议', category: '正畸' },
  { pattern: /口\s*腔\s*正\s*畸\s*治\s*疗\s*知\s*情\s*同\s*意\s*书/, title: '口腔正畸治疗知情同意书', category: '正畸' },
  { pattern: /正\s*畸\s*知\s*情\s*同\s*意\s*书/, title: '正畸知情同意书', category: '正畸' },
  { pattern: /牙\s*齿\s*充\s*填\s*知\s*情\s*同\s*意\s*书/, title: '牙齿充填知情同意书', category: '修复' },
  { pattern: /拔\s*牙\s*知\s*情\s*同\s*意\s*书/, title: '拔牙知情同意书', category: '拔牙' },
  { pattern: /牙\s*体\s*修\s*复\s*知\s*情\s*同\s*意\s*书/, title: '牙体修复知情同意书', category: '修复' },
  { pattern: /全\s*口\s*义\s*齿\s*修\s*复\s*知\s*情\s*同\s*意\s*书/, title: '全口义齿修复知情同意书', category: '修复' },
  { pattern: /年\s*轻\s*恒\s*牙\s*根\s*尖\s*诱\s*导\s*知\s*情\s*同\s*意\s*书/, title: '年轻恒牙根尖诱导知情同意书', category: '儿童治疗' },
  { pattern: /间\s*隙\s*保\s*持\s*治\s*疗\s*知\s*情\s*同\s*意\s*书/, title: '间隙保持治疗知情同意书', category: '儿童治疗' },
  { pattern: /笑\s*氧\s*吸\s*入\s*镇\s*静\s*牙\s*科\s*治\s*疗\s*同\s*意\s*书/, title: '笑氧吸入镇静牙科治疗同意书', category: '麻醉' },
  { pattern: /口\s*腔\s*小\s*手\s*术\s*知\s*情\s*同\s*意\s*书/, title: '口腔小手术知情同意书', category: '口腔手术' },
  { pattern: /窝\s*沟\s*封\s*闭\s*知\s*情\s*同\s*意\s*书/, title: '窝沟封闭知情同意书', category: '儿童治疗' },
];

function compact(value: string) {
  return value.replace(/\s+/g, '');
}

export function detectConsentTitle(text: string): { title: string; category: ConsentCategory } | null {
  const normalized = compact(text);
  for (const rule of TITLE_RULES) {
    if (rule.pattern.test(normalized)) return { title: rule.title, category: rule.category };
  }
  // 通用兜底只提取明确含“知情同意书/治疗同意书”的短标题，避免把正文句子当标题。
  const match = normalized.match(/[\u4e00-\u9fa5A-Za-z]{2,24}(?:知情同意书|治疗同意书|质保协议)/);
  if (match && match[0].length <= 28) {
    const value = match[0];
    let category: ConsentCategory = '其他';
    if (/正畸/.test(value)) category = '正畸';
    else if (/牙\s*周/.test(value)) category = '牙周';
    else if (/拔\s*牙/.test(value)) category = '拔牙';
    else if (/种\s*植/.test(value)) category = '种植';
    else if (/根\s*管|牙\s*髓/.test(value)) category = '根管';
    else if (/修\s*复|义\s*齿|充\s*填/.test(value)) category = '修复';
    else if (/儿\s*童|乳\s*牙|窝\s*沟/.test(value)) category = '儿童治疗';
    else if (/麻\s*醉|镇\s*静/.test(value)) category = '麻醉';
    else if (/美\s*白/.test(value)) category = '美白';
    return { title: value, category };
  }
  return null;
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
        tessedit_pageseg_mode: PSM.SINGLE_BLOCK,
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

/** 渲染并识别整份 PDF；只在用户主动触发时调用，避免大文件意外占用资源。 */
export async function recognizeConsentPdf(
  file: File,
  onProgress?: (progress: ConsentOcrProgress) => void,
): Promise<ConsentOcrPage[]> {
  if (!/\.pdf$/i.test(file.name)) throw new BusinessError('CONSENT_OCR_PDF_ONLY', 'OCR 分页识别目前仅支持 PDF。');
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const workerUrl = (await import('pdfjs-dist/legacy/build/pdf.worker.mjs?url')).default;
  pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;
  const data = new Uint8Array(await file.arrayBuffer());
  const pdf = await pdfjs.getDocument({ data, isEvalSupported: false }).promise;
  const ocr = await getOcrWorker();
  const pages: ConsentOcrPage[] = [];
  try {
    for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber += 1) {
      onProgress?.({ stage: 'render', page: pageNumber, total: pdf.numPages, percent: Math.round(((pageNumber - 1) / pdf.numPages) * 100) });
      const page = await pdf.getPage(pageNumber);
      const viewport = page.getViewport({ scale: 2.4 });
      const canvas = document.createElement('canvas');
      canvas.width = Math.ceil(viewport.width);
      canvas.height = Math.ceil(viewport.height);
      const context = canvas.getContext('2d', { willReadFrequently: true });
      if (!context) throw new BusinessError('CONSENT_OCR_CANVAS', '浏览器无法创建页面画布，请改用文本 PDF 或 DOCX。');
      context.fillStyle = '#ffffff';
      context.fillRect(0, 0, canvas.width, canvas.height);
      await page.render({ canvasContext: context, viewport }).promise;
      onProgress?.({ stage: 'recognize', page: pageNumber, total: pdf.numPages, percent: Math.round(((pageNumber - 1) / pdf.numPages) * 100) });
      const result = await ocr.recognize(canvas);
      const text = result.data.text ?? '';
      const title = detectConsentTitle(text);
      const previous = pages[pages.length - 1];
      const startsDocument = !!title && (!previous?.title || title.title !== previous.title || pageNumber === 1);
      pages.push({
        page: pageNumber,
        text,
        confidence: result.data.confidence ?? 0,
        title: title?.title ?? '',
        category: title?.category ?? '其他',
        startsDocument,
      });
      onProgress?.({ stage: 'recognize', page: pageNumber, total: pdf.numPages, percent: Math.round((pageNumber / pdf.numPages) * 100) });
      canvas.width = 0; canvas.height = 0;
    }
  } catch (error) {
    console.warn('[consent-ocr] 本地识别失败', error);
    throw new BusinessError('CONSENT_OCR_FAILED', '本地 OCR 未能完成。请确认浏览器支持 WebAssembly，或改用清晰的 DOCX / 可复制文字 PDF。');
  } finally {
    await pdf.destroy();
    releaseOcrWorker();
  }
  return pages;
}

/** 新标题页开启新文档；无标题的方案、签字、附件页并入上一份，空页跳过。 */
export function groupOcrConsentPages(pages: ConsentOcrPage[]): OcrConsentDocument[] {
  const groups: Array<OcrConsentDocument & { rawTexts: string[] }> = [];
  for (const page of pages) {
    const cleaned = cleanConsentBrandText(page.text);
    if (!cleaned.content.replace(/[\s_\-—]+/g, '')) continue;
    const detected = detectConsentTitle(page.text);
    const previous = groups[groups.length - 1];
    // 保守分组：只有明确识别到同一治疗标题的连续分页（如正畸 -1/-3）才合并；
    // 无标题页先独立保留，避免把儿童治疗、修复等不同项目静默并入上一份。
    const previousHasSequentialTitle = previous?.name === detected?.title && previous.sourcePages.length > 0;
    const starts = !previous || !detected || !previousHasSequentialTitle;
    if (!previous || starts) {
      groups.push({
        key: `ocr-page-${page.page}`,
        name: detected?.title ?? `未命名同意书（第 ${page.page} 页）`,
        category: detected?.category ?? '其他',
        content: '',
        sourcePages: [page.page],
        confidence: page.confidence,
        needsReview: true,
        brandNotes: cleaned.removed,
        rawTexts: [cleaned.content],
      });
    } else {
      previous.sourcePages.push(page.page);
      previous.rawTexts.push(cleaned.content);
      previous.confidence = Math.min(previous.confidence, page.confidence);
      previous.brandNotes = [...new Set([...previous.brandNotes, ...cleaned.removed])];
    }
  }
  return groups.map(({ rawTexts, ...group }) => ({
    ...group,
    content: rawTexts.join('\n\n'),
  }));
}
