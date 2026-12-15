import React, { useEffect, useRef, useState } from 'react';
import {
  ChevronLeft, ChevronRight, Info, LoaderCircle, RotateCcw, SkipBack, SkipForward,
} from 'lucide-react';
import type { ClinicalAsset } from '@/domain/types';
import { readDicomSeries, type DicomSeries, type DicomSlice } from '@/services/scanArchiveService';
import { DicomMprViewer } from './DicomMprViewer';
import {
  createZipRequestPrefix, initCornerstone, registerDicomSliceMetadata,
  releaseDicomSliceMetadata, releaseZipImageDataSets, zipRequests,
} from './dicomCornerstoneRuntime';
import { buildDicomVolumeGeometry } from '@/services/dicomVolumeGeometry';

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

interface DicomSeriesViewerProps {
  asset: ClinicalAsset;
  infoOpen?: boolean;
  onToggleInfo?: () => void;
}

export function DicomSeriesViewer({ asset, infoOpen = false, onToggleInfo }: DicomSeriesViewerProps) {
  const hostRef = useRef<HTMLDivElement>(null);
  const viewportRef = useRef<any>(null);
  const engineRef = useRef<any>(null);
  const [seriesList, setSeriesList] = useState<DicomSeries[]>([]);
  const [seriesUid, setSeriesUid] = useState('');
  const [loading, setLoading] = useState(true);
  const [loadMessage, setLoadMessage] = useState('正在读取 DICOM 序列…');
  const [error, setError] = useState('');
  const [sliceIndex, setSliceIndex] = useState(0);
  const [sliceCount, setSliceCount] = useState(0);
  const [currentSlice, setCurrentSlice] = useState<DicomSlice>();
  const [zoom, setZoom] = useState(1);
  const [scanProgress, setScanProgress] = useState({ scanned: 0, total: 0 });
  const [viewMode, setViewMode] = useState<'mpr' | 'stack'>('mpr');
  const [mprFallback, setMprFallback] = useState('');
  const archiveRef = useRef<Awaited<ReturnType<typeof readDicomSeries>>>();

  useEffect(() => {
    let alive = true;
    setLoading(true);
    setError('');
    setSeriesList([]);
    setSeriesUid('');
    setScanProgress({ scanned: 0, total: 0 });
    archiveRef.current?.close().catch(() => undefined);
    archiveRef.current = undefined;
    readDicomSeries(asset, (scanned, total) => {
      if (alive) setScanProgress({ scanned, total });
    }).then((archive) => {
      if (!alive) return archive.close();
      archiveRef.current = archive;
      const series = [...archive.series].sort((a, b) => {
        const dateA = a.slices[0]?.studyDate ?? '';
        const dateB = b.slices[0]?.studyDate ?? '';
        const pathA = a.slices[0]?.path ?? '';
        const pathB = b.slices[0]?.path ?? '';
        return pathB.localeCompare(pathA, 'zh-CN', { numeric: true }) || dateB.localeCompare(dateA);
      });
      setSeriesList(series);
      const firstSeries = series[0];
      if (firstSeries) {
        try {
          if (firstSeries.slices.length < 2) throw new Error('序列层数不足');
          buildDicomVolumeGeometry(firstSeries.slices);
        } catch (geometryError) {
          setMprFallback(geometryError instanceof Error ? geometryError.message : '当前序列不支持多平面重建');
          setViewMode('stack');
        }
      }
      setSeriesUid(firstSeries?.uid ?? '');
      if (archive.ignored > 0) {
        setLoadMessage(`已识别 ${series.length} 个检查序列，跳过 ${archive.ignored} 个非影像文件`);
      }
    }).catch((err: unknown) => {
      if (alive) setError(err instanceof Error ? err.message : 'DICOM 序列读取失败');
    }).finally(() => {
      if (alive) setLoading(false);
    });
    return () => {
      alive = false;
      archiveRef.current?.close().catch(() => undefined);
      archiveRef.current = undefined;
    };
  }, [asset]);

  useEffect(() => {
    if (!seriesUid || !hostRef.current || viewMode !== 'stack') return;
    const series = seriesList.find((item) => item.uid === seriesUid);
    if (!series) return;

    let disposed = false;
    let cleanupInteractions: (() => void) | undefined;
    let decodeTimer: ReturnType<typeof setTimeout> | undefined;
    let coreModule: typeof import('@cornerstonejs/core') | undefined;
    let imageIds: string[] = [];
    const requestPrefix = createZipRequestPrefix();
    const requestIds = new Set<string>();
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
        coreModule = core;
        if (disposed) return;

        const archive = archiveRef.current;
        if (!archive) throw new Error('影像归档句柄已释放，请重新打开');
        const imageSliceMap = new Map<string, DicomSlice>();
        for (let sliceIndex = 0; sliceIndex < series.slices.length; sliceIndex += 1) {
          const slice = series.slices[sliceIndex];
          const requestId = `${requestPrefix}${sliceIndex}`;
          requestIds.add(requestId);
          zipRequests.set(requestId, async () => {
            const bytes = await archive.readSlice(slice);
            // 复制为独立 ArrayBuffer，避免视图偏移和 Worker transfer 影响缓存。
            return bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength
              ? bytes.buffer as ArrayBuffer
              : bytes.slice().buffer as ArrayBuffer;
          });
          const frames = Math.max(1, slice.frameCount);
          for (let frame = 1; frame <= frames; frame += 1) {
            const imageId = `cliniczip:${requestId}${frames > 1 ? `?frame=${frame}` : ''}`;
            imageIds.push(imageId);
            registerDicomSliceMetadata(imageId, slice);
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

        let lastCleanupIndex = -1;
        const syncSlice = () => {
          if (disposed) return;
          const index = viewport.getCurrentImageIdIndex();
          setSliceIndex(index);
          setCurrentSlice(imageSliceMap.get(viewport.getCurrentImageId()) ?? series.slices[0]);
          try { setZoom(viewport.getZoom()); } catch { /* 相机尚未就绪 */ }
          if (index === lastCleanupIndex) return;
          lastCleanupIndex = index;
          // 大序列只保留当前层前后各 8 层。移除图像时 loader 的 decache 会同步释放 DataSet。
          for (let cachedIndex = 0; cachedIndex < imageIds.length; cachedIndex += 1) {
            if (Math.abs(cachedIndex - index) <= 8) continue;
            try { core.cache.removeImageLoadObject(imageIds[cachedIndex], { force: true }); } catch { /* 正在加载 */ }
          }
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
      if (coreModule) {
        for (const imageId of imageIds) {
          try { coreModule.cache.removeImageLoadObject(imageId, { force: true }); } catch { /* 未缓存或已淘汰 */ }
        }
      }
      releaseZipImageDataSets(coreModule, imageIds);
      releaseDicomSliceMetadata(imageIds);
      for (const requestId of requestIds) zipRequests.delete(requestId);
      requestIds.clear();
      imageIds = [];
    };
  }, [asset.id, seriesUid, seriesList, viewMode]);

  const goTo = (index: number) => {
    const viewport = viewportRef.current;
    if (!viewport || !sliceCount) return;
    const next = Math.max(0, Math.min(sliceCount - 1, index));
    void viewport.setImageIdIndex(next).then(() => {
      if (viewportRef.current !== viewport) return;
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
  const archive = archiveRef.current;
  const showMpr = viewMode === 'mpr' && currentSeries && archive && !mprFallback;

  const seriesSelector = <div className="scan-series-select">
    <label>序列</label>
    <select
      className="select"
      value={seriesUid}
      onChange={(event) => {
        const next = seriesList.find((item) => item.uid === event.target.value);
        setLoading(true);
        setMprFallback('');
        if (next && viewMode === 'mpr') {
          try {
            if (next.slices.length < 2) throw new Error('序列层数不足');
            buildDicomVolumeGeometry(next.slices);
          } catch (geometryError) {
            setMprFallback(geometryError instanceof Error ? geometryError.message : '当前序列不支持多平面重建');
            setViewMode('stack');
          }
        }
        setSeriesUid(event.target.value);
      }}
      disabled={!seriesList.length}
    >
      {seriesList.map((series) => (
        <option key={series.uid} value={series.uid}>
          {series.description}（{series.frameCount} 帧）
        </option>
      ))}
    </select>
  </div>;

  if (showMpr) {
    return <div className="dicom-viewer mpr-mode">
      <div className="scan-viewer-toolbar mpr-series-toolbar">
        {seriesSelector}
        <span className="scan-viewer-spacer" />
        <div className="scan-view-mode-switch" role="group" aria-label="阅片模式">
          <button className="active" onClick={() => setViewMode('mpr')}>多平面 / 3D</button>
          <button onClick={() => { setMprFallback(''); setViewMode('stack'); }}>单层浏览</button>
        </div>
        {onToggleInfo && <button className={`scan-info-toggle ${infoOpen ? 'active' : ''}`} onClick={onToggleInfo} title="显示或隐藏患者与文件信息"><Info size={14} /><span>资料</span></button>}
      </div>
      <DicomMprViewer
        asset={asset}
        series={currentSeries}
        archive={archive}
        onFallback={(reason) => { setMprFallback(reason); setViewMode('stack'); }}
      />
    </div>;
  }

  return <div className="dicom-viewer">
    <div className="scan-viewer-toolbar">
      {seriesSelector}
      <span className="scan-viewer-spacer" />
      <div className="scan-view-mode-switch" role="group" aria-label="阅片模式">
        <button onClick={() => { setMprFallback(''); setViewMode('mpr'); }}>多平面 / 3D</button>
        <button className="active" onClick={() => setViewMode('stack')}>单层浏览</button>
      </div>
      {onToggleInfo && <button className={`scan-info-toggle ${infoOpen ? 'active' : ''}`} onClick={onToggleInfo} title="显示或隐藏患者与文件信息"><Info size={14} /><span>资料</span></button>}
      {mprFallback && <span className="scan-mpr-fallback" title={mprFallback}>当前序列使用逐层模式</span>}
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
      {loading && <div className="scan-viewer-loading">
        <LoaderCircle size={26} className="spin" />
        <span>{scanProgress.total > 0 && !seriesUid ? `正在建立 DICOM 序列索引：${scanProgress.scanned} / ${scanProgress.total} 个文件` : loadMessage}</span>
        {scanProgress.total > 0 && !seriesUid && <small>大压缩包按需读取，不会把全部影像同时载入内存</small>}
      </div>}
      {error && <div className="scan-viewer-error"><strong>DICOM 无法直接显示</strong><span>{error}</span><small>原始文件不会被修改，请下载后使用设备厂商或专业 DICOM 软件打开。</small></div>}
      {!loading && !error && <div className="dicom-viewer-overlay top-left">
        <strong>{currentSeries?.modality || 'DICOM'}</strong>
        <span>{asset.title}</span>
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
