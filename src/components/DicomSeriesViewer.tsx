import React, { useEffect, useRef, useState } from 'react';
import {
  ChevronLeft, ChevronRight, Expand, LoaderCircle, RotateCcw, SkipBack, SkipForward,
} from 'lucide-react';
import type { ClinicalAsset } from '@/domain/types';
import { readDicomSeries, type DicomSeries, type DicomSlice } from '@/services/scanArchiveService';

interface LoadedSession {
  revoke: () => void;
  imageIds: string[];
}

let cornerstoneReady: Promise<void> | undefined;
async function initCornerstone() {
  if (!cornerstoneReady) {
    cornerstoneReady = (async () => {
      const [core, loader] = await Promise.all([
        import('@cornerstonejs/core'),
        import('@cornerstonejs/dicom-image-loader'),
      ]);
      await core.init({ rendering: { useCPURendering: false }, debug: {} });
      loader.default.init({ maxWebWorkers: Math.min(4, Math.max(1, (navigator.hardwareConcurrency || 4) - 1)) });
    })();
  }
  return cornerstoneReady;
}

export function DicomSeriesViewer({ asset }: { asset: ClinicalAsset }) {
  const hostRef = useRef<HTMLDivElement>(null);
  const viewportRef = useRef<any>(null);
  const engineRef = useRef<any>(null);
  const objectUrlsRef = useRef<string[]>([]);
  const imageIdsRef = useRef<string[]>([]);
  const [seriesList, setSeriesList] = useState<DicomSeries[]>([]);
  const [seriesUid, setSeriesUid] = useState('');
  const [loading, setLoading] = useState(true);
  const [loadMessage, setLoadMessage] = useState('正在读取 DICOM 序列…');
  const [error, setError] = useState('');
  const [sliceIndex, setSliceIndex] = useState(0);
  const [sliceCount, setSliceCount] = useState(0);
  const [currentSlice, setCurrentSlice] = useState<DicomSlice>();
  const [zoom, setZoom] = useState(1);

  useEffect(() => {
    let alive = true;
    setLoading(true); setError(''); setSeriesList([]); setSeriesUid('');
    readDicomSeries(asset).then(({ series, ignored }) => {
      if (!alive) return;
      setSeriesList(series);
      setSeriesUid(series[0]?.uid ?? '');
      if (ignored > 0) setLoadMessage(`已识别 ${series.length} 个序列，跳过 ${ignored} 个非影像文件`);
    }).catch((err: unknown) => {
      if (alive) setError(err instanceof Error ? err.message : 'DICOM 序列读取失败');
    }).finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, [asset]);

  useEffect(() => {
    if (!seriesUid || !hostRef.current) return;
    const series = seriesList.find((item) => item.uid === seriesUid);
    if (!series) return;
    let disposed = false;
    let mounted = true;
    const viewportId = `dicom-${asset.id}-${seriesUid}`.replace(/[^a-zA-Z0-9_-]/g, '');
    const element = hostRef.current;
    setError(''); setSliceIndex(0); setSliceCount(series.frameCount); setCurrentSlice(series.slices[0]);

    const build = async () => {
      try {
        setLoadMessage(`正在载入 ${series.slices.length} 个影像文件…`);
        await initCornerstone();
        if (disposed || !mounted) return;
        const core = await import('@cornerstonejs/core');
        if (disposed) return;

        for (const url of objectUrlsRef.current) URL.revokeObjectURL(url);
        objectUrlsRef.current = [];
        const imageIds: string[] = [];
        for (const slice of series.slices) {
          const blob = new Blob([slice.bytes.slice().buffer as ArrayBuffer], { type: 'application/dicom' });
          const url = URL.createObjectURL(blob);
          objectUrlsRef.current.push(url);
          const frames = Math.max(1, slice.frameCount);
          for (let frame = 1; frame <= frames; frame += 1) {
            imageIds.push(`wadouri:${url}${frames > 1 ? `&frame=${frame}` : ''}`);
          }
        }
        imageIdsRef.current = imageIds;
        if (disposed) return;

        const engine = new core.RenderingEngine(`engine-${viewportId}`);
        engineRef.current = engine;
        engine.enableElement({
          viewportId,
          element,
          type: core.Enums.ViewportType.STACK,
          defaultOptions: { background: [0.035, 0.05, 0.06] },
        });
        const viewport = engine.getViewport(viewportId) as any;
        viewportRef.current = viewport;
        await viewport.setStack(imageIds, 0);
        if (disposed) return;
        viewport.resetCamera();
        engine.render();
        setSliceCount(viewport.getNumberOfSlices?.() || imageIds.length);
        setLoading(false);

        const onNewImage = (event: Event) => {
          const detail = (event as CustomEvent).detail;
          const index = detail?.imageIdIndex ?? viewport.getCurrentImageIdIndex();
          setSliceIndex(index);
          const source = imageIds[index]?.split('?')[0].replace(/^wadouri:blob:[^/]+/, '');
          void source;
          const slice = series.slices.find((item) => imageIds[index]?.includes(objectUrlsRef.current.find((url) => imageIds[index]?.includes(url)) ?? '__none__'));
          setCurrentSlice(slice ?? series.slices[0]);
          try { setZoom(viewport.getZoom()); } catch { /* 相机尚未就绪 */ }
        };
        element.addEventListener(core.EVENTS.STACK_NEW_IMAGE, onNewImage);
        element.addEventListener(core.EVENTS.IMAGE_RENDERED, onNewImage);
        return () => {
          element.removeEventListener(core.EVENTS.STACK_NEW_IMAGE, onNewImage);
          element.removeEventListener(core.EVENTS.IMAGE_RENDERED, onNewImage);
        };
      } catch (err) {
        if (!disposed) {
          setError(err instanceof Error ? err.message : 'DICOM 影像解码失败');
          setLoading(false);
        }
      }
    };

    let cleanupEvents: (() => void) | undefined;
    void build().then((cleanup) => { cleanupEvents = cleanup; });
    const resizeObserver = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(() => {
      try { engineRef.current?.resize(true, false); } catch { /* 弹窗尺寸变化中 */ }
    }) : undefined;
    resizeObserver?.observe(element);

    return () => {
      disposed = true;
      mounted = false;
      cleanupEvents?.();
      resizeObserver?.disconnect();
      try { engineRef.current?.destroy(); } catch { /* 已销毁 */ }
      engineRef.current = undefined;
      viewportRef.current = undefined;
      for (const url of objectUrlsRef.current) URL.revokeObjectURL(url);
      objectUrlsRef.current = [];
      imageIdsRef.current = [];
    };
  }, [asset.id, seriesUid, seriesList]);

  const goTo = (index: number) => {
    const viewport = viewportRef.current;
    if (!viewport || !sliceCount) return;
    const next = Math.max(0, Math.min(sliceCount - 1, index));
    void viewport.setImageIdIndex(next).then(() => {
      setSliceIndex(viewport.getCurrentImageIdIndex());
      engineRef.current?.render();
    }).catch(() => undefined);
  };

  const changeZoom = (factor: number) => {
    const viewport = viewportRef.current;
    if (!viewport) return;
    const next = Math.max(0.2, Math.min(8, viewport.getZoom() * factor));
    viewport.setZoom(next);
    engineRef.current?.render();
    setZoom(next);
  };

  const resetView = () => {
    const viewport = viewportRef.current;
    if (!viewport) return;
    viewport.resetCamera();
    viewport.resetProperties?.();
    engineRef.current?.render();
    setZoom(1);
  };

  const currentSeries = seriesList.find((item) => item.uid === seriesUid);

  return <div className="dicom-viewer">
    <div className="scan-viewer-toolbar">
      <div className="scan-series-select">
        <label>序列</label>
        <select className="select" value={seriesUid} onChange={(event) => { setLoading(true); setSeriesUid(event.target.value); }} disabled={!seriesList.length}>
          {seriesList.map((series) => <option key={series.uid} value={series.uid}>{series.description}（{series.frameCount} 帧）</option>)}
        </select>
      </div>
      <span className="scan-viewer-spacer" />
      <div className="scan-slice-controls">
        <button type="button" onClick={() => goTo(0)} disabled={!sliceCount || sliceIndex === 0} title="第一层" aria-label="第一层"><SkipBack size={15} /></button>
        <button type="button" onClick={() => goTo(sliceIndex - 1)} disabled={!sliceCount || sliceIndex === 0} title="上一层" aria-label="上一层"><ChevronLeft size={16} /></button>
        <label><input type="number" min={1} max={sliceCount || 1} value={sliceIndex + 1} onChange={(event) => goTo(Number(event.target.value) - 1)} aria-label="当前层" /> / {sliceCount || '—'}</label>
        <button type="button" onClick={() => goTo(sliceIndex + 1)} disabled={!sliceCount || sliceIndex >= sliceCount - 1} title="下一层" aria-label="下一层"><ChevronRight size={16} /></button>
        <button type="button" onClick={() => goTo(sliceCount - 1)} disabled={!sliceCount || sliceIndex >= sliceCount - 1} title="最后一层" aria-label="最后一层"><SkipForward size={15} /></button>
      </div>
      <div className="scan-zoom-controls">
        <button type="button" onClick={() => changeZoom(1 / 1.2)} title="缩小">−</button>
        <span>{Math.round(zoom * 100)}%</span>
        <button type="button" onClick={() => changeZoom(1.2)} title="放大">+</button>
        <button type="button" onClick={resetView} title="重置视图与窗宽窗位"><RotateCcw size={14} /></button>
      </div>
    </div>
    <div className="dicom-viewport-wrap" onWheel={(event) => {
      if (!sliceCount) return;
      event.preventDefault();
      goTo(sliceIndex + (event.deltaY > 0 ? 1 : -1));
    }}>
      <div className="dicom-viewport" ref={hostRef} />
      {loading && <div className="scan-viewer-loading"><LoaderCircle size={26} className="spin" /><span>{loadMessage}</span></div>}
      {error && <div className="scan-viewer-error"><strong>DICOM 无法直接显示</strong><span>{error}</span><small>原始文件不会被修改，请下载后使用设备厂商或专业 DICOM 软件打开。</small></div>}
      {!loading && !error && <div className="dicom-viewer-overlay top-left">
        <strong>{currentSeries?.modality || 'DICOM'}</strong>
        <span>{currentSlice?.patientName || asset.title}</span>
        {currentSlice?.rows && currentSlice?.columns && <span>{currentSlice.columns} × {currentSlice.rows}</span>}
      </div>}
      {!loading && !error && <div className="dicom-viewer-overlay bottom-right">滚轮切层 · 左键调节窗宽窗位 · 右键平移</div>}
    </div>
    <input className="dicom-layer-range" type="range" min={1} max={Math.max(1, sliceCount)} value={Math.min(sliceIndex + 1, Math.max(1, sliceCount))} onChange={(event) => goTo(Number(event.target.value) - 1)} disabled={!sliceCount} aria-label="DICOM 切片位置" />
  </div>;
}
