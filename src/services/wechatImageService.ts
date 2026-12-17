import { getDesktopIntegrationBridge } from './desktopIntegration';

/**
 * 影像对接：把用户粘贴的「微信网页版文件传输助手」网址内嵌到工作台弹窗里。
 * 用户在内嵌页面扫码登录、点开/下载图片后，工作台自动把这些图片收集到“待选照片”托盘；
 * 已归档过的图片会被记住，下次不再提示。只读取页面已显示的图片，不解析微信本地数据。
 */

const URL_KEY = 'clinic.wechatTransferUrl';
const ARCHIVED_KEY = 'clinic.wechatArchivedImages';
export const DEFAULT_WECHAT_TRANSFER_URL = 'https://filehelper.weixin.qq.com/';

export interface WechatCollectedImage {
  /** 图片在微信页面里的标识，用于去重：归档过就不再提示。 */
  key: string;
  name: string;
  size: number;
  dataUrl: string;
}

export interface WechatCollectResult {
  images: WechatCollectedImage[];
  detected: number;
  pageTitle: string;
  pageUrl: string;
}

export function getWechatTransferUrl(): string {
  try { return localStorage.getItem(URL_KEY) || DEFAULT_WECHAT_TRANSFER_URL; } catch { return DEFAULT_WECHAT_TRANSFER_URL; }
}

export function setWechatTransferUrl(url: string) {
  try {
    if (url.trim()) localStorage.setItem(URL_KEY, url.trim());
    else localStorage.removeItem(URL_KEY);
  } catch { /* 隐私模式下仅本次会话有效。 */ }
}

export function isWechatWebviewAvailable(): boolean {
  return Boolean(getDesktopIntegrationBridge()?.supportsWebview);
}

/** 已归档图片的标识集合：命中后不再进入待选照片。 */
export function getArchivedWechatKeys(): Set<string> {
  try {
    const raw = JSON.parse(localStorage.getItem(ARCHIVED_KEY) || '[]');
    return new Set(Array.isArray(raw) ? raw.filter((item) => typeof item === 'string') : []);
  } catch {
    return new Set();
  }
}

export function rememberArchivedWechatKeys(keys: string[]) {
  if (!keys.length) return;
  try {
    const merged = new Set([...getArchivedWechatKeys(), ...keys]);
    // 只保留最近 800 条，避免本地存储无限增长。
    localStorage.setItem(ARCHIVED_KEY, JSON.stringify([...merged].slice(-800)));
  } catch { /* 存储不可用时仅本次会话去重。 */ }
}

/**
 * 在微信页面内部执行：把“还没归档过”的已显示图片转成 data URL。
 * skip 为已归档或已在托盘中的图片标识；在页面内用 fetch（自带登录 Cookie）取图，避免加密链接被拒。
 */
export function buildCollectScript(skip: string[]) {
  return `(async () => {
    const skip = new Set(${JSON.stringify(skip)});
    const seen = new Set();
    const sources = [];
    const push = (source) => {
      if (!source || seen.has(source)) return;
      seen.add(source);
      sources.push(source);
    };
    const collectFrom = (root) => {
      for (const image of root.querySelectorAll('img')) {
        const source = image.currentSrc || image.src || '';
        if (!source) continue;
        const width = image.naturalWidth || image.width || 0;
        const height = image.naturalHeight || image.height || 0;
        // 排除头像、图标等装饰图：尺寸过小，或位于头像/昵称容器内。
        if (width < 120 || height < 120) continue;
        if (image.closest('[class*="avatar"],[class*="headimg"],[class*="head-img"],[class*="profile"],[id*="avatar"],[class*="emoji"]')) continue;
        push(source);
      }
      for (const element of root.querySelectorAll('*')) {
        const background = getComputedStyle(element).backgroundImage || '';
        const match = /url\\(["']?(https?:[^"')]+)["']?\\)/.exec(background);
        if (match) push(match[1]);
      }
    };
    collectFrom(document);
    for (const frame of Array.from(document.querySelectorAll('iframe'))) {
      try { if (frame.contentDocument) collectFrom(frame.contentDocument); } catch {}
    }

    const images = [];
    for (const source of sources) {
      if (images.length >= 8) break;
      try {
        const response = await fetch(source, { credentials: 'include' });
        if (!response.ok) continue;
        const blob = await response.blob();
        if (!blob.size || blob.size > 30 * 1024 * 1024) continue;
        const dataUrl = await new Promise((resolve) => {
          const reader = new FileReader();
          reader.onload = () => resolve(String(reader.result || ''));
          reader.onerror = () => resolve('');
          reader.readAsDataURL(blob);
        });
        if (!dataUrl) continue;
        const key = source.length > 120 ? source.slice(0, 60) + ':' + source.slice(-40) : source;
        if (skip.has(key)) continue;
        const mime = /^data:(.*?);/.exec(dataUrl)?.[1] || 'image/jpeg';
        const extension = mime.includes('png') ? 'png' : mime.includes('webp') ? 'webp' : mime.includes('gif') ? 'gif' : 'jpg';
        images.push({
          key,
          name: 'wechat-' + Date.now() + '-' + images.length + '.' + extension,
          size: blob.size,
          dataUrl,
        });
      } catch {}
    }
    return { images, detected: sources.length, pageTitle: document.title || '', pageUrl: location.href };
  })()`;
}

interface WebviewLike {
  executeJavaScript: (code: string, userGesture?: boolean) => Promise<unknown>;
}

export async function collectWechatImagesFromWebview(webview: WebviewLike, skip: string[]): Promise<WechatCollectResult> {
  const result = await webview.executeJavaScript(buildCollectScript(skip), true) as Partial<WechatCollectResult> | null;
  return {
    images: Array.isArray(result?.images) ? result!.images! : [],
    detected: Number(result?.detected) || 0,
    pageTitle: String(result?.pageTitle || ''),
    pageUrl: String(result?.pageUrl || ''),
  };
}

/** 订阅微信内嵌页面的下载完成事件，返回取消订阅函数。 */
export function subscribeWechatDownloads(callback: (payload: { filePath: string; fileName: string; dataUrl?: string; size?: number }) => void): () => void {
  const bridge = getDesktopIntegrationBridge();
  bridge?.onWechatDownloaded?.(callback);
  return () => bridge?.offWechatDownloaded?.();
}

/** 在资源管理器中定位下载好的文件（为空则打开下载目录）。 */
export async function revealWechatFile(filePath: string) {
  await getDesktopIntegrationBridge()?.revealWechatFile?.(filePath);
}

/** 把微信里点“下载”得到的图片读成待选照片，即使页面里没有显示也能直接归档。 */
export async function readDownloadedWechatImage(filePath: string, fileName: string): Promise<WechatCollectedImage | null> {
  const result = await getDesktopIntegrationBridge()?.readWechatFile?.(filePath);
  if (!result?.ok || !result.dataUrl) return null;
  return { key: `file:${filePath}`, name: fileName, size: result.size ?? 0, dataUrl: result.dataUrl };
}

/** data URL 转 File，交给现有影像导入链路；全程在内存中完成，不落临时文件。 */export function wechatImageToFile(image: WechatCollectedImage): File {
  const [meta, base64 = ''] = image.dataUrl.split(',');
  const mime = /data:(.*?);/.exec(meta)?.[1] || 'image/jpeg';
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return new File([bytes], image.name || `wechat-${Date.now()}.jpg`, { type: mime });
}
