/** Electron preload 暴露的本机目录 / 网络读取能力；普通浏览器不存在该桥接。 */
export interface IntegrationLocalFile {
  name: string;
  relativePath: string;
  absolutePath: string;
  size: number;
  lastModified: number;
}

export interface IntegrationIpcResult<T = undefined> {
  ok: boolean;
  error?: string;
  files?: IntegrationLocalFile[];
  truncated?: boolean;
  data?: ArrayBuffer;
  contentType?: string;
  finalUrl?: string;
  value?: T;
}

export interface DesktopIntegrationBridge {
  pickLocalDirectory?: () => Promise<{ canceled: boolean; path?: string }>;
  listLocalFiles?: (root: string, recursive: boolean) => Promise<IntegrationIpcResult>;
  readLocalFile?: (root: string, filePath: string, maxBytes?: number) => Promise<IntegrationIpcResult>;
  imageThumbnail?: (root: string, filePath: string) => Promise<IntegrationIpcResult & { dataUrl?: string }>;
  /** 主窗口是否启用了内嵌 webview（影像对接需要在弹窗内打开微信网页）。 */
  supportsWebview?: boolean;
  /** 微信内嵌页面下载完成回调，payload 为实际保存路径；小图会直接带上图片内容。 */
  onWechatDownloaded?: (callback: (payload: { filePath: string; fileName: string; dataUrl?: string; size?: number }) => void) => void;
  offWechatDownloaded?: () => void;
  revealWechatFile?: (filePath: string) => Promise<{ ok: boolean }>;
  /** 读取微信下载到本机收件目录的图片，返回 data URL。 */
  readWechatFile?: (filePath: string) => Promise<{ ok: boolean; dataUrl?: string; size?: number; error?: string }>;
  fetchIntegration?: (input: {
    url: string;
    credential?: string;
    accept?: string;
    maxBytes?: number;
  }) => Promise<IntegrationIpcResult>;
}

export function getDesktopIntegrationBridge(): DesktopIntegrationBridge | undefined {
  return (window as unknown as { clinicDesktop?: DesktopIntegrationBridge }).clinicDesktop;
}

export function isDesktopIntegrationAvailable(): boolean {
  const bridge = getDesktopIntegrationBridge();
  return Boolean(bridge?.listLocalFiles && bridge?.readLocalFile);
}
