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
