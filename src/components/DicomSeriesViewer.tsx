import React, { useEffect, useRef, useState } from 'react';
import {
  ChevronLeft, ChevronRight, LoaderCircle, RotateCcw, SkipBack, SkipForward,
} from 'lucide-react';
import type { ClinicalAsset } from '@/domain/types';
import { readDicomSeries, type DicomSeries, type DicomSlice } from '@/services/scanArchiveService';

let cornerstoneReady: Promise<typeof import('@cornerstonejs/core')> | undefined;

async function initCornerstone() {
  if (!cornerstoneReady) {
    cornerstoneReady = (async () => {
      const [core, loader] = await Promise.all([
        import('@cornerstonejs/core'),
        import('@cornerstonejs/dicom-image-loader'),
      ]);
      await core.init({ rendering: { useCPURendering: false }, debug: {} });
      loader.default.init({
        maxWebWorkers: Math.min(4, Math.max(1, (navigator.hardwareConcurrency || 4) - 1)),
      });
      return core;
    })();
  }
  return cornerstoneReady;
}

interface DragState {
  mode: 'window' | 'pan';
  pointerId: number;
  startX: number;
  startY: number;
  lower: number;
  upper: number;
  camera: any;
  startWorld: [number, number, number];
}

export function DicomSeriesViewer({ asset }: { asset: ClinicalAsset }) {
  const hostRef = useRef<HTMLDivElement>(null);
  const viewportRef = useRef<any>(null);
  const engineRef = useRef<any>(null);
  const objectUrlsRef = useRef<string[]>([]);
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
    setLoading(true);
    setError('');
    setSeriesList([]);
    setSeriesUid('');
    readDicomSeries(asset).then(({ series, ignored }) => {
      if (!alive) return;
      setSeriesList(series);
      setSeriesUid(series[0]?.uid ?? '');
      if (ignored > 0) {
        setLoadMessage(`已识别 ${series.length} 个序列，跳过 ${ignored} 个非影像文件`);
      }
    }).catch((err: unknown) => {
      if (alive) setError(err instanceof Error ? err.message : 'DICOM 序列读取失败');
    }).finally(() => {
      if (alive) setLoading(false);
    });
    return () => { alive = false; };
  }, [asset]);

  useEffect(() => {
    if (!seriesUid || !hostRef.current) return;
    const series = seriesList.find((item) => item.uid === seriesUid);
    if (!series) return;

    let disposed = false;
    let cleanupInteractions: (() => void) | undefined;
    let decodeTimer: ReturnType<typeof setTimeout> | undefined;
    const viewportId = `dicom-${asset.id}-${seriesUid}`.replace(/[^a-zA-Z0-9_-]/g, '');
    const element = hostRef.current;
    setLoading(true);
    setError('');
    setSliceIndex(0);
    setSliceCount(series.frameCount);
    setCurrentSlice(series.slices[0]);
    setLoadMessage(`正在载入 ${series.slices.length} 个影像文件…`);

    const build = async () => {
      try {
        const core = await initCornerstone();
        if (disposed) return;

        for (const url of objectUrlsRef.current) URL.revokeObjectURL(url);
        objectUrlsRef.current = [];

        const imageIds: string[] = [];
        const imageSliceMap = new Map<string, DicomSlice>();
        for (const slice of series.slices) {
          const blob = new Blob([slice.bytes.slice().buffer as ArrayBuffer], {
            type: 'application/dicom',
          });
          const url = URL.createObjectURL(blob);
          objectUrlsRef.current.push(url);
          const frames = Math.max(1, slice.frameCount);
          for (let frame = 1; frame <= frames; frame += 1) {
            const imageId = `wadouri:${url}${frames > 1 ? `&frame=${frame}` : ''}`;
            imageIds.push(imageId);
            imageSliceMap.set(imageId, slice);
          }
        }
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

        const firstFrame = viewport.setStack(imageIds, 0);
        const timeout = new Promise<never>((_, reject) => {
          decodeTimer = setTimeout(() => {
            reject(new Error('影像解码等待超时，请确认 DICOM 传输语法受支持，或下载后使用原厂软件打开。'));
          }, 45000);
        });
        await Promise.race([firstFrame, timeout]);
        if (decodeTimer) clearTimeout(decodeTimer);
        if (disposed) return;

        viewport.resetCamera();
        viewport.render();
        engine.render();
        setSliceCount(viewport.getNumberOfSlices?.() || imageIds.length);
        setZoom(viewport.getZoom());

        const syncSlice = () => {
          if (disposed) return;
          const index = viewport.getCurrentImageIdIndex();
          setSliceIndex(index);
          setCurrentSlice(imageSliceMap.get(viewport.getCurrentImageId()) ?? series.slices[0]);
          try { setZoom(viewport.getZoom()); } catch { /* 相机尚未就绪 */ }
        };
        element.addEventListener(core.EVENTS.STACK_NEW_IMAGE, syncSlice);
        element.addEventListener(core.EVENTS.IMAGE_RENDERED, syncSlice);

        let drag: DragState | undefined;
        let lastWheelAt = 0;

        const canvasPoint = (event: PointerEvent | WheelEvent): [number, number] => {
          const rect = element.getBoundingClientRect();
          return [event.clientX - rect.left, event.clientY - rect.top];
        };

        const onPointerDown = (event: PointerEvent) => {
          if (event.button !== 0 && event.button !== 2 && event.button !== 1) return;
          const [x, y] = canvasPoint(event);
          const voiRange = viewport.getProperties().voiRange ?? { lower: 0, upper: 1 };
          drag = {
            mode: event.button === 0 ? 'window' : 'pan',
            pointerId: event.pointerId,
            startX: x,
            startY: y,
            lower: voiRange.lower,
            upper: voiRange.upper,
            camera: { ...viewport.getCamera() },
            startWorld: viewport.canvasToWorld([x, y]),
          };
          element.setPointerCapture(event.pointerId);
          element.style.cursor = event.button === 0 ? 'ns-resize' : 'grabbing';
          event.preventDefault();
        };

        const onPointerMove = (event: PointerEvent) => {
          if (!drag || event.pointerId !== drag.pointerId) return;
          const [x, y] = canvasPoint(event);
          const dx = x - drag.startX;
          const dy = y - drag.startY;

          if (drag.mode === 'window') {
            const oldWidth = Math.max(1, drag.upper - drag.lower);
            const center = (drag.lower + drag.upper) / 2;
            // 水平方向改变窗宽，垂直方向改变窗位；指数变化避免窗宽被拖成负数。
            const width = Math.max(1, oldWidth * Math.exp(dx / 240));
            const nextCenter = center - (dy * oldWidth) / 500;
            viewport.setProperties({
              voiRange: {
                lower: nextCenter - width / 2,
                upper: nextCenter + width / 2,
              },
            });
          } else {
            const world = viewport.canvasToWorld([x, y]);
            const shift = drag.startWorld.map((value, index) => value - world[index]);
            const camera = { ...drag.camera };
            camera.position = drag.camera.position.map((value: number, index: number) => value + shift[index]);
            camera.focalPoint = drag.camera.focalPoint.map((value: number, index: number) => value + shift[index]);
            viewport.setCamera(camera);
          }
          viewport.render();
          engine.render();
          event.preventDefault();
        };

        const endDrag = (event: PointerEvent) => {
          if (!drag || event.pointerId !== drag.pointerId) return;
          if (element.hasPointerCapture(event.pointerId)) element.releasePointerCapture(event.pointerId);
          drag = undefined;
          element.style.cursor = 'crosshair';
        };

        const onWheel = (event: WheelEvent) => {
          event.preventDefault();
          const now = performance.now();
          if (now - lastWheelAt < 70 || disposed) return;
          lastWheelAt = now;
          viewport.scroll(event.deltaY > 0 ? 1 : -1);
        };

        const onContextMenu = (event: MouseEvent) => event.preventDefault();
        const onDoubleClick = () => {
          viewport.resetCamera();
          viewport.resetProperties?.();
          engine.render();
          setZoom(viewport.getZoom());
        };

        element.addEventListener('pointerdown', onPointerDown);
        element.addEventListener('pointermove', onPointerMove);
        element.addEventListener('pointerup', endDrag);
        element.addEventListener('pointercancel', endDrag);
        element.addEventListener('wheel', onWheel, { passive: false });
        element.addEventListener('contextmenu', onContextMenu);
        element.addEventListener('dblclick', onDoubleClick);
        element.style.cursor = 'crosshair';

        cleanupInteractions = () => {
          element.removeEventListener(core.EVENTS.STACK_NEW_IMAGE, syncSlice);
          element.removeEventListener(core.EVENTS.IMAGE_RENDERED, syncSlice);
          element.removeEventListener('pointerdown', onPointerDown);
          element.removeEventListener('pointermove', onPointerMove);
          element.removeEventListener('pointerup', endDrag);
          element.removeEventListener('pointercancel', endDrag);
          element.removeEventListener('wheel', onWheel);
          element.removeEventListener('contextmenu', onContextMenu);
          element.removeEventListener('dblclick', onDoubleClick);
          element.style.cursor = '';
        };

        setLoading(false);
      } catch (err) {
        if (decodeTimer) clearTimeout(decodeTimer);
        if (!disposed) {
          try { engineRef.current?.destroy(); } catch { /* 初始化未完成 */ }
          engineRef.current = undefined;
          viewportRef.current = undefined;
          setError(err instanceof Error ? err.message : 'DICOM 影像解码失败');
          setLoading(false);
        }
      }
    };

    void build();
    const resizeObserver = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(() => {
      try { engineRef.current?.resize(true, false); } catch { /* 弹窗尺寸变化中 */ }
    }) : undefined;
    resizeObserver?.observe(element);

    return () => {
      disposed = true;
      if (decodeTimer) clearTimeout(decodeTimer);
      cleanupInteractions?.();
      resizeObserver?.disconnect();
      try { engineRef.current?.destroy(); } catch { /* 已销毁 */ }
      engineRef.current = undefined;
      viewportRef.current = undefined;
      for (const url of objectUrlsRef.current) URL.revokeObjectURL(url);
      objectUrlsRef.current = [];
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
    setZoom(viewport.getZoom());
  };

  const currentSeries = seriesList.find((item) => item.uid === seriesUid);

  return <div className="dicom-viewer">
    <div className="scan-viewer-toolbar">
      <div className="scan-series-select">
        <label>序列</label>
        <select
          className="select"
          value={seriesUid}
          onChange={(event) => { setLoading(true); setSeriesUid(event.target.value); }}
          disabled={!seriesList.length}
        >
          {seriesList.map((series) => (
            <option key={series.uid} value={series.uid}>
              {series.description}（{series.frameCount} 帧）
            </option>
          ))}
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
    <div className="dicom-viewport-wrap">
      <div className="dicom-viewport" ref={hostRef} />
      {loading && <div className="scan-viewer-loading"><LoaderCircle size={26} className="spin" /><span>{loadMessage}</span></div>}
      {error && <div className="scan-viewer-error"><strong>DICOM 无法直接显示</strong><span>{error}</span><small>原始文件不会被修改，请下载后使用设备厂商或专业 DICOM 软件打开。</small></div>}
      {!loading && !error && <div className="dicom-viewer-overlay top-left">
        <strong>{currentSeries?.modality || 'DICOM'}</strong>
        <span>{currentSlice?.patientName || asset.title}</span>
        {currentSlice?.rows && currentSlice?.columns && <span>{currentSlice.columns} × {currentSlice.rows}</span>}
      </div>}
      {!loading && !error && <div className="dicom-viewer-overlay bottom-right">滚轮切层 · 左键调节窗宽窗位 · 右键平移 · 双击复位</div>}
    </div>
    <input
      className="dicom-layer-range"
      type="range"
      min={1}
      max={Math.max(1, sliceCount)}
      value={Math.min(sliceIndex + 1, Math.max(1, sliceCount))}
      onChange={(event) => goTo(Number(event.target.value) - 1)}
      disabled={!sliceCount}
      aria-label="DICOM 切片位置"
    />
  </div>;
}
