import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ImagePlus, RotateCw, ScanLine, X } from 'lucide-react';
import { Button, IconButton, Notice } from '@/components/ui';
import { formatBytes } from '@/services/id';
import {
  collectWechatImagesFromWebview, DEFAULT_WECHAT_TRANSFER_URL, getArchivedWechatKeys,
  getWechatTransferUrl, isWechatWebviewAvailable, readDownloadedWechatImage, rememberArchivedWechatKeys,
  revealWechatFile, setWechatTransferUrl, subscribeWechatDownloads, wechatImageToFile, type WechatCollectedImage,
} from '@/services/wechatImageService';

interface WechatImagePickerProps {
  open: boolean;
  onClose?: () => void;
  /** 归档选中照片；调用成功后会记住这些照片，下次不再提示。 */
  onPick: (files: File[]) => void | Promise<void>;
  title?: string;
  backdropClassName?: string;
}

// webview 是 Electron 内置标签，React 没有类型定义，这里按任意元素处理。
const WebviewTag = 'webview' as unknown as React.ElementType;

interface WebviewElement extends HTMLElement {
  reload: () => void;
  getURL: () => string;
  executeJavaScript: (code: string, userGesture?: boolean) => Promise<unknown>;
}

const POLL_INTERVAL_MS = 2500;
const TRAY_LIMIT = 60;

/**
 * 影像对接：内嵌微信网页版文件传输助手。
 * 你在页面里扫码登录、点开或下载手机发来的图片后，图片会自动进入底部“待选照片”；
 * 归档过的照片会被记住，之后不再提示。
 */
export function WechatImagePicker({ open, onClose, onPick, title = '影像对接 · 微信文件传输助手', backdropClassName = '' }: WechatImagePickerProps) {
  const desktop = isWechatWebviewAvailable();
  const webviewRef = useRef<WebviewElement | null>(null);
  const trayRef = useRef<WechatCollectedImage[]>([]);
  const [url, setUrl] = useState(getWechatTransferUrl());
  const [loadedUrl, setLoadedUrl] = useState(getWechatTransferUrl());
  const [ready, setReady] = useState(false);
  const [tray, setTray] = useState<WechatCollectedImage[]>([]);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [importing, setImporting] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');
  const [download, setDownload] = useState<{ filePath: string; fileName: string } | null>(null);
  // 第一次打开后才挂载内嵌页面，避免软件启动就加载/弹出微信；关闭时只把弹窗移出屏幕，页面保持挂载不丢登录态。
  const [everOpened, setEverOpened] = useState(open);

  trayRef.current = tray;

  // 微信页面里点“下载”后：文件落到工作台收件目录，自动放入待选并提示实际保存位置。
  useEffect(() => {
    return subscribeWechatDownloads((payload) => {
      setDownload(payload);
      void (async () => {
        if (payload.dataUrl) {
          const key = `file:${payload.filePath}`;
          setTray((before) => (before.some((item) => item.key === key) ? before : [...before, {
            key, name: payload.fileName, size: payload.size ?? 0, dataUrl: payload.dataUrl!,
          }].slice(-TRAY_LIMIT)));
          setSelected((before) => new Set(before).add(key));
          setStatus(`已下载「${payload.fileName}」，已放入待选照片。保存在：${payload.filePath}`);
          return;
        }
        const image = await readDownloadedWechatImage(payload.filePath, payload.fileName);
        if (!image) {
          setStatus(`已下载「${payload.fileName}」，保存在：${payload.filePath}`);
          return;
        }
        setTray((before) => (before.some((item) => item.key === image.key) ? before : [...before, image].slice(-TRAY_LIMIT)));
        setSelected((before) => new Set(before).add(image.key));
        setStatus(`已下载「${payload.fileName}」，已放入待选照片。保存在：${payload.filePath}`);
      })();
    });
  }, []);

  const close = () => {
    // 关闭时记住当前网址；内嵌页面不销毁，登录态和待选照片都保留，下次点“影像对接”直接接着用。
    const next = url.trim();
    if (/^https:\/\//i.test(next)) setWechatTransferUrl(next);
    onClose?.();
  };

  useEffect(() => {
    if (!open) return;
    setEverOpened(true);
    const saved = getWechatTransferUrl();
    setUrl(saved);
    setError(''); setStatus('');
  }, [open]);

  useEffect(() => {
    const webview = webviewRef.current;
    if (!desktop || !everOpened || !webview) return;
    const onReady = () => setReady(true);
    const onFail = (event: Event) => {
      const { errorCode, errorDescription } = event as unknown as { errorCode?: number; errorDescription?: string };
      if (errorCode === -3) return; // 用户/页面主动取消的加载不算失败。
      setError(`微信页面加载失败${errorDescription ? `：${errorDescription}` : ''}。请检查网络后点“刷新页面”。`);
    };
    webview.addEventListener('dom-ready', onReady);
    webview.addEventListener('did-finish-load', onReady);
    webview.addEventListener('did-fail-load', onFail);
    return () => {
      webview.removeEventListener('dom-ready', onReady);
      webview.removeEventListener('did-finish-load', onReady);
      webview.removeEventListener('did-fail-load', onFail);
    };
  }, [everOpened, desktop, loadedUrl]);

  // 页面加载完成事件只在首次加载时触发；再次打开弹窗时主动探测一次，避免一直停在“正在加载微信页面…”。
  useEffect(() => {
    if (!open || !everOpened || !desktop) return;
    const timer = window.setTimeout(() => {
      const webview = webviewRef.current;
      if (!webview) return;
      void webview.executeJavaScript('document.readyState').then((state) => {
        if (state === 'complete' || state === 'interactive') setReady(true);
      }).catch(() => { /* 页面还没准备好，等 dom-ready 事件即可。 */ });
    }, 600);
    return () => window.clearTimeout(timer);
  }, [open, everOpened, desktop, loadedUrl]);

  const scan = useCallback(async (silent = false) => {
    const webview = webviewRef.current;
    if (!webview) return;
    if (!silent) setScanning(true);
    try {
      const archived = getArchivedWechatKeys();
      const skip = [...archived, ...trayRef.current.map((item) => item.key)];
      const result = await collectWechatImagesFromWebview(webview, skip);
      if (result.images.length) {
        setTray((before) => {
          const existing = new Set(before.map((item) => item.key));
          const merged = [...before, ...result.images.filter((item) => !existing.has(item.key))].slice(-TRAY_LIMIT);
          return merged;
        });
        setSelected((before) => {
          const next = new Set(before);
          result.images.forEach((item) => next.add(item.key));
          return next;
        });
        setStatus(`发现 ${result.images.length} 张新照片，已放入下方待选照片。`);
        setError('');
      } else if (!silent) {
        setStatus(result.detected
          ? `页面里有 ${result.detected} 张图片，但没有新的待归档照片（可能已归档过，或还没点开显示）。`
          : '页面里还没有图片。请在微信窗口里让手机发来的图片显示出来，或点一下图片的“下载”。');
      }
    } catch (reason) {
      if (!silent) setError(reason instanceof Error ? reason.message : '读取微信图片失败。');
    } finally {
      if (!silent) setScanning(false);
    }
  }, []);

  // 持续轻量轮询：不依赖页面 ready 事件，避免登录跳转/切换网址后轮询迟迟不启动。
  useEffect(() => {
    if (!open || !desktop) return;
    const timer = window.setInterval(() => { void scan(true); }, POLL_INTERVAL_MS);
    const kickoff = window.setTimeout(() => { void scan(true); }, 1500);
    return () => { window.clearInterval(timer); window.clearTimeout(kickoff); };
  }, [open, desktop, scan]);

  const reload = () => {
    setError(''); setStatus(''); setReady(false); setTray([]); setSelected(new Set());
    try { webviewRef.current?.reload(); } catch { setReady(true); }
  };

  const applyUrl = () => {
    const next = url.trim();
    if (!/^https:\/\//i.test(next)) { setError('请粘贴 https 开头的微信网页地址。'); return; }
    setWechatTransferUrl(next);
    setError(''); setStatus(''); setTray([]); setSelected(new Set()); setReady(false);
    setLoadedUrl(next);
  };

  const submit = async () => {
    if (!selected.size || importing) return;
    setImporting(true); setError('');
    const picked = tray.filter((item) => selected.has(item.key));
    try {
      await onPick(picked.map(wechatImageToFile));
      // 归档成功才记录，避免失败的照片下次不再提示。
      rememberArchivedWechatKeys(picked.map((item) => item.key));
      setTray((before) => before.filter((item) => !selected.has(item.key)));
      setSelected(new Set());
      setStatus(`已归档 ${picked.length} 张照片，下次不会再提示这些照片。`);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '归档选中照片失败。');
    } finally {
      setImporting(false);
    }
  };

  const toggleAll = () => {
    setSelected((before) => before.size === tray.length ? new Set() : new Set(tray.map((item) => item.key)));
  };

  // 从未打开过就完全不渲染；打开过之后即使关闭也保留挂载（移出屏幕），这样微信登录态不会丢。
  if (!open && !everOpened) return null;

  return <div
    className={`modal-backdrop wechat-picker${open ? '' : ' is-closed'} ${backdropClassName}`}
    onMouseDown={(event) => { if (open && event.target === event.currentTarget && !importing) close(); }}
  >
    <div className="modal" role="dialog" aria-modal="true" aria-label={title} style={{ width: 980 }}>
      <div className="modal-header">
        <div>
          <h2>{title}</h2>
          <div className="modal-description">下面是内嵌的微信网页版文件传输助手：在这里扫码登录，手机把图片发到“文件传输助手”，点开或下载图片后，工作台会自动把新照片放到下方“待选照片”，勾选后归档即可。已归档的照片下次不再提示；关闭窗口不会退出登录，下次点顶栏“影像对接”可继续使用。</div>
        </div>
        <IconButton label="关闭" onClick={() => { if (!importing) close(); }}><X size={19} /></IconButton>
      </div>
      <div className="modal-body">
    {!desktop && <Notice tone="orange">当前是浏览器预览环境，无法内嵌微信页面；请在安装的桌面版工作台中打开“影像对接”。</Notice>}
    {error && <Notice tone="red">{error}</Notice>}
    {status && <Notice tone="cyan">{status}</Notice>}
    {download && <div className="wechat-download-tip">
      <span>下载位置：</span><code title={download.filePath}>{download.filePath}</code>
      <Button size="sm" variant="link" onClick={() => void revealWechatFile(download.filePath)}>打开所在文件夹</Button>
    </div>}
    <div className="wechat-path-row">
      <input
        className="input"
        value={url}
        disabled={!desktop || importing}
        onChange={(event) => setUrl(event.target.value)}
        onKeyDown={(event) => { if (event.key === 'Enter') applyUrl(); }}
        placeholder={`微信文件传输助手网址，如 ${DEFAULT_WECHAT_TRANSFER_URL}`}
        aria-label="微信文件传输助手网址"
      />
      <Button size="sm" disabled={!desktop || !url.trim()} onClick={applyUrl}>加载网址</Button>
      <Button size="sm" variant="ghost" icon={<RotateCw size={13} />} disabled={!desktop || !ready} onClick={reload}>刷新页面</Button>
      <Button size="sm" icon={<ScanLine size={13} />} loading={scanning} disabled={!desktop || !ready || importing} onClick={() => void scan(false)}>立即扫描</Button>
    </div>
    {desktop && <div className="wechat-webview-wrap">
      <WebviewTag
        key={loadedUrl}
        ref={webviewRef}
        src={loadedUrl}
        partition="persist:wechat-transfer"
        className="wechat-webview"
      />
      {!ready && <div className="wechat-webview-loading">正在加载微信页面…</div>}
    </div>}
    {desktop && <div className="wechat-tray">
      <div className="wechat-tray-head">
        <strong><ImagePlus size={14} /> 待选照片{tray.length ? `（${tray.length}）` : ''}</strong>
        {!!tray.length && <Button size="sm" variant="link" onClick={toggleAll}>{selected.size === tray.length ? '取消全选' : '全选'}</Button>}
        <span className="wechat-tray-hint">归档后自动从待选里移除，且下次不再提示</span>
      </div>
      {tray.length
        ? <div className="wechat-image-grid wechat-image-grid-tray">
          {tray.map((image) => {
            const checked = selected.has(image.key);
            return <button
              type="button"
              key={image.key}
              className={`wechat-image-item${checked ? ' selected' : ''}`}
              onClick={() => setSelected((before) => {
                const next = new Set(before);
                if (next.has(image.key)) next.delete(image.key); else next.add(image.key);
                return next;
              })}
              title={image.name}
            >
              <span className="wechat-image-thumb"><img src={image.dataUrl} alt="" /></span>
              <span className="wechat-image-name">{formatBytes(image.size)}</span>
              <i className="wechat-check">{checked ? '✓' : ''}</i>
            </button>;
          })}
        </div>
        : <p className="wechat-tray-empty">还没有待选照片。在微信页面里点开或下载图片后，这里会自动出现。</p>}
    </div>}
      </div>
      <div className="modal-footer">
        <Button onClick={close} disabled={importing}>关闭</Button>
        <Button variant="primary" loading={importing} disabled={!selected.size} onClick={() => void submit()}>
          归档选中照片{selected.size ? `（${selected.size}）` : ''}
        </Button>
      </div>
    </div>
  </div>;
}
