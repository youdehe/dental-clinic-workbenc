import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Box, ChevronLeft, ChevronRight, CircleDot, Box as Cube, Crosshair, Layers3, LayoutGrid, LoaderCircle,
  Maximize2, Minimize2, RotateCcw, Scissors, SlidersHorizontal, Square, ZoomIn, ZoomOut,
} from 'lucide-react';
import vtkPlane from '@kitware/vtk.js/Common/DataModel/Plane.js';
import type { ClinicalAsset } from '@/domain/types';
import type { DicomSeries, DicomSeriesArchive } from '@/services/scanArchiveService';
import { buildDicomVolumeGeometry, getPatientDirectionLabel, type DicomVolumeGeometry } from '@/services/dicomVolumeGeometry';
import {
  createZipRequestPrefix, initCornerstone, registerDicomSliceMetadata,
  releaseDicomSliceMetadata, releaseZipImageDataSets, zipRequests,
} from './dicomCornerstoneRuntime';

type PlaneId = 'axial' | 'coronal' | 'sagittal';
type ViewId = PlaneId | 'volume3d';
type ClipAxis = 'x' | 'y' | 'z';

interface ViewportRuntime {
  id: ViewId;
  element: HTMLDivElement;
  viewport: any;
  kind: PlaneId | '3d';
}

interface Props {
  asset: ClinicalAsset;
  series: DicomSeries;
  archive: DicomSeriesArchive;
  onFallback: (reason: string) => void;
}

interface CrosshairLine {
  target: PlaneId;
  axis: 'X' | 'Y' | 'Z';
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  handleX: number;
  handleY: number;
}

interface CrosshairState {
  x: number;
  y: number;
  visible: boolean;
  lines: CrosshairLine[];
}

interface StandardCameraVectors {
  normal: [number, number, number];
  up: [number, number, number];
}

const PLANE_IDS: PlaneId[] = ['axial', 'coronal', 'sagittal'];

const PLANE_LABELS: Record<PlaneId, string> = {
  axial: '横断面 · AXIAL',
  coronal: '冠状面 · CORONAL',
  sagittal: '矢状面 · SAGITTAL',
};

const BONE_WINDOW = { lower: -400, upper: 1600 };
const SOFT_WINDOW = { lower: -160, upper: 240 };
const EMPTY_PROGRESS = { loaded: 0, total: 0 };

function clamp(value: number, min: number, max: number) {
  return Math.max(min, Math.min(max, value));
}

const PLANE_AXIS: Record<PlaneId, 0 | 1 | 2> = { axial: 2, coronal: 1, sagittal: 0 };

function planeAxisVector(geometry: DicomVolumeGeometry, id: PlaneId): [number, number, number] {
  const axis = PLANE_AXIS[id];
  return [
    geometry.direction[axis * 3],
    geometry.direction[axis * 3 + 1],
    geometry.direction[axis * 3 + 2],
  ];
}

/** 层号统一使用 DICOM 空间顺序，避免 volume.imageIds 降序排列导致镜像层号。 */
function geometryPlaneIndex(viewport: any, geometry: DicomVolumeGeometry, id: PlaneId, planeNormal?: number[]): number {
  const axis = PLANE_AXIS[id];
  const normal = planeNormal ?? planeAxisVector(geometry, id);
  const focal = viewport.getCamera().focalPoint as number[];
  const distance = (focal[0] - geometry.origin[0]) * normal[0]
    + (focal[1] - geometry.origin[1]) * normal[1]
    + (focal[2] - geometry.origin[2]) * normal[2];
  return clamp(Math.round(distance / geometry.spacing[axis]), 0, geometry.dimensions[axis] - 1);
}

function moveGeometryPlaneToIndex(viewport: any, geometry: DicomVolumeGeometry, id: PlaneId, index: number, planeNormal?: number[]): number {
  const axis = PLANE_AXIS[id];
  const normal = planeNormal ?? planeAxisVector(geometry, id);
  const focal = viewport.getCamera().focalPoint as number[];
  const position = viewport.getCamera().position as number[];
  const current = (focal[0] - geometry.origin[0]) * normal[0]
    + (focal[1] - geometry.origin[1]) * normal[1]
    + (focal[2] - geometry.origin[2]) * normal[2];
  const target = clamp(index, 0, geometry.dimensions[axis] - 1) * geometry.spacing[axis];
  const delta = target - current;
  if (Math.abs(delta) > 0.0001) {
    const shift = normal.map((value) => value * delta);
    viewport.setCamera({
      focalPoint: focal.map((value, axisIndex) => value + shift[axisIndex]),
      position: position.map((value, axisIndex) => value + shift[axisIndex]),
    });
  }
  return clamp(index, 0, geometry.dimensions[axis] - 1);
}

function normalizeVector(vector: number[]): [number, number, number] {
  const length = Math.hypot(...vector) || 1;
  return [vector[0] / length, vector[1] / length, vector[2] / length];
}

function crossVectors(a: number[], b: number[]): [number, number, number] {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}

/** 罗德里格斯旋转：绕过交点的任意世界轴旋转平面法向/上方向。 */
function rotateVectorAroundAxis(vector: number[], axis: number[], radians: number): [number, number, number] {
  const unit = normalizeVector(axis);
  const cos = Math.cos(radians);
  const sin = Math.sin(radians);
  const dot = unit[0] * vector[0] + unit[1] * vector[1] + unit[2] * vector[2];
  const cross = crossVectors(unit, vector);
  return vector.map((value, index) => (
    value * cos + cross[index] * sin + unit[index] * dot * (1 - cos)
  )) as [number, number, number];
}

function install3DInteractions(element: HTMLDivElement, viewport: any) {
  let drag: { x: number; y: number; button: number; camera: any; pointerId: number } | undefined;
  const down = (event: PointerEvent) => {
    if (event.button !== 0 && event.button !== 2) return;
    drag = { x: event.clientX, y: event.clientY, button: event.button, camera: viewport.getCamera(), pointerId: event.pointerId };
    element.setPointerCapture(event.pointerId);
    event.preventDefault();
  };
  const move = (event: PointerEvent) => {
    if (!drag || drag.pointerId !== event.pointerId) return;
    const dx = event.clientX - drag.x;
    const dy = event.clientY - drag.y;
    const camera = drag.camera;
    const focal = camera.focalPoint as number[];
    const position = camera.position as number[];
    if (drag.button === 2 || event.altKey) {
      const viewUp = normalizeVector(camera.viewUp ?? [0, 0, 1]);
      const normal = normalizeVector(position.map((value, index) => value - focal[index]));
      const right = normalizeVector([
        viewUp[1] * normal[2] - viewUp[2] * normal[1],
        viewUp[2] * normal[0] - viewUp[0] * normal[2],
        viewUp[0] * normal[1] - viewUp[1] * normal[0],
      ]);
      const scale = Math.max(0.05, Math.hypot(...position.map((value, index) => value - focal[index])) / 650);
      const shift = right.map((value, index) => -dx * scale * value + dy * scale * viewUp[index]);
      viewport.setCamera({
        focalPoint: focal.map((value, index) => value + shift[index]),
        position: position.map((value, index) => value + shift[index]),
      });
    } else {
      const distance = Math.hypot(...position.map((value, index) => value - focal[index]));
      const spherical = (vector: number[]) => {
        const direction = normalizeVector(vector.map((value, index) => value - focal[index]));
        return { theta: Math.atan2(direction[1], direction[0]), phi: Math.acos(clamp(direction[2], -1, 1)) };
      };
      const { theta, phi } = spherical(position);
      const nextTheta = theta - dx * 0.008;
      const nextPhi = clamp(phi - dy * 0.008, 0.06, Math.PI - 0.06);
      const direction = [
        Math.sin(nextPhi) * Math.cos(nextTheta),
        Math.sin(nextPhi) * Math.sin(nextTheta),
        Math.cos(nextPhi),
      ];
      viewport.setCamera({
        position: focal.map((value, index) => value + direction[index] * distance),
        focalPoint: focal,
        viewUp: [0, 0, 1],
      });
    }
    viewport.render();
    event.preventDefault();
  };
  const up = (event: PointerEvent) => {
    if (drag?.pointerId === event.pointerId && element.hasPointerCapture(event.pointerId)) element.releasePointerCapture(event.pointerId);
    drag = undefined;
  };
  const wheel = (event: WheelEvent) => {
    event.preventDefault();
    const camera = viewport.getCamera();
    const focal = camera.focalPoint;
    const factor = event.deltaY > 0 ? 1.12 : 1 / 1.12;
    viewport.setCamera({
      position: camera.position.map((value: number, index: number) => focal[index] + (value - focal[index]) * factor),
    });
    viewport.render();
  };
  const context = (event: MouseEvent) => event.preventDefault();
  element.addEventListener('pointerdown', down);
  element.addEventListener('pointermove', move);
  element.addEventListener('pointerup', up);
  element.addEventListener('pointercancel', up);
  element.addEventListener('wheel', wheel, { passive: false });
  element.addEventListener('contextmenu', context);
  (element as any).__clinicCleanup3D = () => {
    element.removeEventListener('pointerdown', down);
    element.removeEventListener('pointermove', move);
    element.removeEventListener('pointerup', up);
    element.removeEventListener('pointercancel', up);
    element.removeEventListener('wheel', wheel);
    element.removeEventListener('contextmenu', context);
  };
}

export function DicomMprViewer({ asset, series, archive, onFallback }: Props) {
  const hosts = useRef<Record<ViewId, HTMLDivElement | null>>({ axial: null, coronal: null, sagittal: null, volume3d: null });
  const engineRef = useRef<any>(null);
  const viewportsRef = useRef<Partial<Record<ViewId, ViewportRuntime>>>({});
  const geometryRef = useRef<DicomVolumeGeometry>();
  const standardVectorsRef = useRef<Partial<Record<PlaneId, StandardCameraVectors>>>({});
  const obliqueNormalsRef = useRef<Partial<Record<PlaneId, [number, number, number]>>>({});
  const obliqueAnglesRef = useRef<Record<PlaneId, number>>({ axial: 0, coronal: 0, sagittal: 0 });
  const [obliqueAngles, setObliqueAngles] = useState<Record<PlaneId, number>>({ axial: 0, coronal: 0, sagittal: 0 });
  const [rotatingLine, setRotatingLine] = useState<{ source: PlaneId; target: PlaneId }>();
  const rotationStarterRef = useRef<(source: PlaneId, target: PlaneId, event: React.PointerEvent) => void>();
  const resetOrientationRef = useRef<(target: PlaneId) => void>();
  const updateCrosshairsRef = useRef<(world: [number, number, number]) => void>();
  const rotationCleanupRef = useRef<() => void>();
  const imageIdsRef = useRef<string[]>([]);
  const geometryToVolumeFrameRef = useRef<number[]>([]);
  const volumeIdRef = useRef('');
  const syncingWorldRef = useRef(false);
  const activeWorldRef = useRef<[number, number, number]>();
  const [ready, setReady] = useState(false);
  const [error, setError] = useState('');
  const [progress, setProgress] = useState(EMPTY_PROGRESS);
  const [positions, setPositions] = useState<Record<PlaneId, number>>({ axial: 0, coronal: 0, sagittal: 0 });
  const [counts, setCounts] = useState<Record<PlaneId, number>>({ axial: 0, coronal: 0, sagittal: 0 });
  const [activePlane, setActivePlane] = useState<ViewId>('axial');
  const [layoutMode, setLayoutMode] = useState<'focus' | 'grid'>('focus');
  const [expanded, setExpanded] = useState(false);
  const [interactionMode, setInteractionMode] = useState<'locate' | 'window'>('locate');
  const interactionModeRef = useRef(interactionMode);
  interactionModeRef.current = interactionMode;
  const [windowMode, setWindowMode] = useState<'bone' | 'soft'>('bone');
  const [zoom, setZoom] = useState(1);
  const [clipEnabled, setClipEnabled] = useState(false);
  const [clipAxis, setClipAxis] = useState<ClipAxis>('z');
  const [clipPosition, setClipPosition] = useState(50);
  const [thumbnails, setThumbnails] = useState<Record<number, string>>({});
  const [crosshairs, setCrosshairs] = useState<Record<PlaneId, CrosshairState>>({
    axial: { x: 0, y: 0, visible: false, lines: [] },
    coronal: { x: 0, y: 0, visible: false, lines: [] },
    sagittal: { x: 0, y: 0, visible: false, lines: [] },
  });
  const [orientationLabels, setOrientationLabels] = useState<Record<PlaneId, { top: string; right: string }>>({
    axial: { top: 'A', right: 'L' }, coronal: { top: 'S', right: 'L' }, sagittal: { top: 'S', right: 'P' },
  });
  const clipRef = useRef({ enabled: false, axis: 'z' as ClipAxis, position: 50 });
  const representativeIndexes = useMemo(() => {
    const count = Math.min(12, series.slices.length);
    if (!count) return [];
    // 索引是 buildDicomVolumeGeometry 按空间位置排序后的序号，不是归档实例序号。
    return Array.from({ length: count }, (_, index) => Math.round(index * (series.slices.length - 1) / Math.max(1, count - 1)));
  }, [series.slices.length]);

  useEffect(() => {
    clipRef.current = { enabled: clipEnabled, axis: clipAxis, position: clipPosition };
    applyClip();
  }, [clipEnabled, clipAxis, clipPosition, ready]);

  useEffect(() => {
    let disposed = false;
    let engine: any;
    let core: typeof import('@cornerstonejs/core') | undefined;
    let cancelVolume: (() => void) | undefined;
    const requestPrefix = createZipRequestPrefix();
    const requestIds = new Set<string>();
    const volumeId = `clinic-mpr-${asset.id}-${series.uid}-${Date.now()}`.replace(/[^a-zA-Z0-9_-]/g, '');
    volumeIdRef.current = volumeId;
    setReady(false);
    setError('');
    setProgress({ loaded: 0, total: series.slices.length });
    setThumbnails({});

    const build = async () => {
      try {
        const geometry = buildDicomVolumeGeometry(series.slices);
        geometryRef.current = geometry;
        core = await initCornerstone();
        if (disposed) return;

        const imageIds: string[] = [];
        for (let index = 0; index < geometry.slices.length; index += 1) {
          const slice = geometry.slices[index];
          const requestId = `${requestPrefix}${index}`;
          requestIds.add(requestId);
          const imageId = `cliniczip:${requestId}`;
          imageIds.push(imageId);
          registerDicomSliceMetadata(imageId, slice);
          zipRequests.set(requestId, async () => {
            const bytes = await archive.readSlice(slice);
            return bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength
              ? bytes.buffer as ArrayBuffer
              : bytes.slice().buffer as ArrayBuffer;
          });
        }
        imageIdsRef.current = imageIds;

        engine = new core.RenderingEngine(volumeId);
        engineRef.current = engine;
        const definitions: Array<{ id: ViewId; type: any; orientation?: any }> = [
          { id: 'axial', type: core.Enums.ViewportType.ORTHOGRAPHIC, orientation: core.Enums.OrientationAxis.AXIAL },
          { id: 'coronal', type: core.Enums.ViewportType.ORTHOGRAPHIC, orientation: core.Enums.OrientationAxis.CORONAL },
          { id: 'sagittal', type: core.Enums.ViewportType.ORTHOGRAPHIC, orientation: core.Enums.OrientationAxis.SAGITTAL },
          { id: 'volume3d', type: core.Enums.ViewportType.VOLUME_3D },
        ];
        for (const definition of definitions) {
          const element = hosts.current[definition.id];
          if (!element) throw new Error('视口尚未准备完成，请重新打开阅片器');
          engine.enableElement({
            viewportId: `${volumeId}-${definition.id}`,
            element,
            type: definition.type,
            defaultOptions: {
              background: [0.018, 0.027, 0.033],
              orientation: definition.orientation,
            },
          });
          const viewport = engine.getViewport(`${volumeId}-${definition.id}`);
          viewportsRef.current[definition.id] = {
            id: definition.id,
            element,
            viewport,
            kind: definition.id === 'volume3d' ? '3d' : definition.id,
          };
        }

        setProgress({ loaded: 0, total: imageIds.length });
        const volume = await core.volumeLoader.createAndCacheVolume(volumeId, { imageIds });
        if (disposed) {
          // 清理可能发生在异步 create 完成之前；此处补删迟到的 volume，避免快速切序列泄漏。
          try { core.cache.removeVolumeLoadObject(volumeId); } catch { /* 已由卸载流程释放 */ }
          return;
        }
        await new Promise<void>((resolve, reject) => {
          let settled = false;
          const fail = (error: unknown) => {
            if (settled) return;
            settled = true;
            reject(error instanceof Error ? error : new Error('DICOM 体积加载失败'));
          };
          cancelVolume = () => {
            try { volume.cancelLoading?.(); } catch { /* 已结束 */ }
            fail(new Error('序列加载已取消'));
          };
          volume.load((event: any) => {
            if (disposed) return;
            const processed = event.framesProcessed ?? event.framesLoaded ?? 0;
            setProgress({ loaded: processed, total: event.totalNumFrames ?? imageIds.length });
            if (event.success === false) {
              fail(event.error ?? new Error('部分 DICOM 切片解码失败'));
              return;
            }
            if (processed >= imageIds.length) {
              settled = true;
              resolve();
            }
          });
        });
        if (disposed) return;
        // Cornerstone 对非 wadouri imageIds 按沿法向距离降序排序；体素 k 索引必须以
        // volume.imageIds 为准，不能使用归档中的文件顺序。
        geometryToVolumeFrameRef.current = imageIds.map((imageId) => volume.imageIds.indexOf(imageId));

        await Promise.all((['axial', 'coronal', 'sagittal'] as PlaneId[]).map(async (id) => {
          const runtime = viewportsRef.current[id]!;
          await runtime.viewport.setVolumes([{ volumeId }], true, true);
          if (disposed) return;
          const orientationAxis = {
            axial: core!.Enums.OrientationAxis.AXIAL,
            coronal: core!.Enums.OrientationAxis.CORONAL,
            sagittal: core!.Enums.OrientationAxis.SAGITTAL,
          }[id];
          runtime.viewport.setOrientation(orientationAxis, false, true);
          runtime.viewport.setProperties({ voiRange: BONE_WINDOW }, volumeId, true);
          runtime.viewport.resetCamera({ suppressEvents: true });
          const camera = runtime.viewport.getCamera();
          standardVectorsRef.current[id] = {
            normal: [...camera.viewPlaneNormal] as [number, number, number],
            up: [...camera.viewUp] as [number, number, number],
          };
          if (camera.viewUp) {
            const normal = camera.viewPlaneNormal ?? camera.direction;
            const right = normal
              ? [
                  normal[1] * camera.viewUp[2] - normal[2] * camera.viewUp[1],
                  normal[2] * camera.viewUp[0] - normal[0] * camera.viewUp[2],
                  normal[0] * camera.viewUp[1] - normal[1] * camera.viewUp[0],
                ]
              : camera.viewRight;
            setOrientationLabels((previous) => ({
              ...previous,
              [id]: { top: getPatientDirectionLabel(camera.viewUp), right: right ? getPatientDirectionLabel(right) : previous[id].right },
            }));
          }
        }));
        if (disposed) return;
        const three = viewportsRef.current.volume3d!;
        await three.viewport.setVolumes([{ volumeId }], true, true);
        if (disposed) return;
        try { three.viewport.setProperties({ preset: 'CT-Bone' }, volumeId, true); } catch { /* 使用默认软组织传递函数，仍可操作 */ }
        three.viewport.resetCamera();
        install3DInteractions(three.element, three.viewport);
        engine.resize(true);
        engine.render();

        for (const id of ['axial', 'coronal', 'sagittal'] as PlaneId[]) {
          const viewport = viewportsRef.current[id]!.viewport;
          const total = geometry.dimensions[PLANE_AXIS[id]];
          setCounts((previous) => ({ ...previous, [id]: total }));
          const index = Math.floor(total / 2);
          try { moveGeometryPlaneToIndex(viewport, geometry, id, index); } catch { /* 中心层失败不阻断其他视图 */ }
          setPositions((previous) => ({ ...previous, [id]: geometryPlaneIndex(viewport, geometry, id) }));
          installPlaneInteractions(id);
        }
        const focal = viewportsRef.current.axial?.viewport.getCamera().focalPoint;
        if (focal) {
          activeWorldRef.current = [focal[0], focal[1], focal[2]];
          updateCrosshairs([focal[0], focal[1], focal[2]]);
        }
        setReady(true);
        setProgress({ loaded: imageIds.length, total: imageIds.length });
        engine.render();

        // 此版本 Cornerstone 的 volume voxelManager 直接读取单层 image.voxelManager，
        // 并非持有独立体素数组。渲染期间不能 removeImageLoadObject，否则所有切面会变空；
        // 这些图像与 volume 共享像素内存，在 effect 清理时于 volume 之后统一释放。

        // 导航图是渐进增强：某些分块缓存模式不暴露连续数组，失败不能影响主阅片。
        try {
        const voxelManager = volume.voxelManager;
        const width = geometry.dimensions[0];
        const height = geometry.dimensions[1];
        if (voxelManager && width && height) {
          const readVoxel = (x: number, y: number, z: number): number => {
            if (typeof voxelManager.getAtIJK === 'function') return Number(voxelManager.getAtIJK(x, y, z) ?? 0);
            const scalar = voxelManager.getScalarData?.();
            return scalar?.[z * width * height + y * width + x] ?? 0;
          };
          const canvas = document.createElement('canvas');
          canvas.width = 72;
          canvas.height = Math.max(1, Math.round(72 * height / width));
          const context = canvas.getContext('2d');
          const imageData = context?.createImageData(canvas.width, canvas.height);
          for (const index of representativeIndexes) {
            if (disposed || !context || !imageData) return;
            const volumeIndex = geometryToVolumeFrameRef.current[index];
            if (volumeIndex === undefined) continue;
            for (let y = 0; y < canvas.height; y += 1) {
              const sourceY = Math.min(height - 1, Math.floor(y * height / canvas.height));
              for (let x = 0; x < canvas.width; x += 1) {
                const sourceX = Math.min(width - 1, Math.floor(x * width / canvas.width));
                const value = readVoxel(sourceX, sourceY, volumeIndex);
                const normalized = clamp((value - BONE_WINDOW.lower) / (BONE_WINDOW.upper - BONE_WINDOW.lower), 0, 1);
                const gray = Math.round(normalized * 255);
                const output = (y * canvas.width + x) * 4;
                imageData.data[output] = gray;
                imageData.data[output + 1] = gray;
                imageData.data[output + 2] = gray;
                imageData.data[output + 3] = 255;
              }
            }
            context.putImageData(imageData, 0, 0);
            const url = canvas.toDataURL('image/jpeg', 0.72);
            if (!disposed) setThumbnails((previous) => ({ ...previous, [index]: url }));
          }
        }
        } catch { /* 导航图不可用时保留层号按钮 */ }
      } catch (err) {
        if (!disposed) {
          const reason = err instanceof Error ? err.message : '多平面体积加载失败';
          setError(reason);
        }
      }
    };

    const centerCameraOnWorld = (id: PlaneId, world: [number, number, number]) => {
      const viewport = viewportsRef.current[id]?.viewport;
      if (!viewport) return;
      const camera = viewport.getCamera();
      const focal = camera.focalPoint;
      const nextFocal = [world[0], world[1], world[2]];
      const nextPosition = camera.position.map((value: number, index: number) => value + world[index] - focal[index]);
      viewport.setCamera({ focalPoint: nextFocal, position: nextPosition });
      viewport.render();
    };
    const updateCrosshairs = (world: [number, number, number]) => {
      setCrosshairs((previous) => {
        const next = { ...previous };
        for (const id of PLANE_IDS) {
          try {
            const viewport = viewportsRef.current[id]?.viewport;
            const canvas = viewport?.worldToCanvas(world) as [number, number] | undefined;
            const element = hosts.current[id];
            if (!canvas || !element || !viewport) continue;
            const rect = element.getBoundingClientRect();
            const x = Math.round(canvas[0] * 10) / 10;
            const y = Math.round(canvas[1] * 10) / 10;
            const visible = x > -30 && y > -30 && x < rect.width + 30 && y < rect.height + 30;
            const camera = viewport.getCamera();
            const viewUp = normalizeVector(camera.viewUp);
            const normal = normalizeVector(camera.viewPlaneNormal);
            const right = normalizeVector(crossVectors(normal, viewUp));
            const lines = PLANE_IDS.filter((target) => target !== id).map((target) => {
              const targetNormal = obliqueNormalsRef.current[target]
                ?? standardVectorsRef.current[target]?.normal
                ?? [0, 0, 1] as [number, number, number];
              const direction = normalizeVector(crossVectors(normal, targetNormal));
              const screenX = direction[0] * right[0] + direction[1] * right[1] + direction[2] * right[2];
              const screenY = -(direction[0] * viewUp[0] + direction[1] * viewUp[1] + direction[2] * viewUp[2]);
              const length = Math.max(rect.width, rect.height) * 0.7;
              const maxHandleDistance = Math.max(28, Math.min(x - 24, rect.width - x - 24, y - 30, rect.height - y - 34));
              const handleDistance = Math.min(
                Math.max(42, rect.width * 0.24),
                maxHandleDistance,
              );
              const handleX = clamp(x + screenX * handleDistance, 22, rect.width - 22);
              const handleY = clamp(y + screenY * handleDistance, 30, rect.height - 34);
              // 轴标显示世界解剖方向；同一目标平面在不同断面中的 X/Y 称呼不同。
              const worldAxis = target === 'sagittal' ? 0 : target === 'coronal' ? 1 : 2;
              const axis: CrosshairLine['axis'] = worldAxis === 0 ? 'X' : worldAxis === 1 ? 'Y' : 'Z';
              return {
                target, axis,
                x1: x - screenX * length, y1: y - screenY * length,
                x2: x + screenX * length, y2: y + screenY * length,
                handleX, handleY,
              };
            });
            const signature = JSON.stringify(lines);
            if (previous[id].x === x && previous[id].y === y && previous[id].visible === visible
              && JSON.stringify(previous[id].lines) === signature) continue;
            next[id] = { x, y, visible, lines };
          } catch { /* 世界点不在当前平面附近时隐藏 */ }
        }
        return next;
      });
    };
    const rotateTargetPlane = (sourceId: PlaneId, targetId: PlaneId, baseAngle: number, deltaAngle: number, world: [number, number, number]) => {
      const target = viewportsRef.current[targetId]?.viewport;
      if (!target) return;
      const sourceCamera = viewportsRef.current[sourceId]?.viewport.getCamera();
      const axis = sourceCamera?.viewPlaneNormal ?? standardVectorsRef.current[sourceId]?.normal;
      if (!axis) return;
      const standard = standardVectorsRef.current[targetId];
      if (!standard) return;
      const angle = clamp(baseAngle + deltaAngle, -85, 85);
      const radians = angle * Math.PI / 180;
      const normal = rotateVectorAroundAxis(standard.normal, axis, radians);
      const up = rotateVectorAroundAxis(standard.up, axis, radians);
      obliqueNormalsRef.current[targetId] = normal;
      obliqueAnglesRef.current[targetId] = angle;
      const camera = target.getCamera();
      const position = camera.position as number[];
      const distance = Math.hypot(...position.map((value, index) => value - camera.focalPoint[index]));
      target.setCamera({
        focalPoint: world,
        position: world.map((value, index) => value + normal[index] * distance),
        viewPlaneNormal: normal,
        viewUp: up,
      });
      target.render();
      setObliqueAngles((previous) => ({ ...previous, [targetId]: Math.round(angle) }));
      syncPlanes(sourceId, world, false);
    };

    const resetPlaneOrientation = (targetId: PlaneId) => {
      const standard = standardVectorsRef.current[targetId];
      const target = viewportsRef.current[targetId]?.viewport;
      const world = activeWorldRef.current;
      if (!standard || !target || !world) return;
      const camera = target.getCamera();
      const distance = Math.hypot(...(camera.position as number[]).map((value, index) => value - camera.focalPoint[index]));
      target.setCamera({
        focalPoint: world,
        position: world.map((value, index) => value + standard.normal[index] * distance),
        viewPlaneNormal: standard.normal,
        viewUp: standard.up,
      });
      obliqueNormalsRef.current[targetId] = undefined;
      obliqueAnglesRef.current[targetId] = 0;
      setObliqueAngles((previous) => ({ ...previous, [targetId]: 0 }));
      target.render();
      syncPlanes(targetId, world, false);
    };

    resetOrientationRef.current = resetPlaneOrientation;

    rotationStarterRef.current = (sourceId, targetId, event) => {
      event.preventDefault();
      event.stopPropagation();
      setActivePlane(sourceId);
      setRotatingLine({ source: sourceId, target: targetId });
      const sourceElement = hosts.current[sourceId];
      const sourceViewport = viewportsRef.current[sourceId]?.viewport;
      const world = activeWorldRef.current ?? sourceViewport?.getCamera().focalPoint;
      if (!sourceElement || !sourceViewport || !world) return;
      const rect = sourceElement.getBoundingClientRect();
      const center = sourceViewport.worldToCanvas(world) as [number, number];
      const startAngle = Math.atan2(event.clientY - rect.top - center[1], event.clientX - rect.left - center[0]);
      const baseAngle = obliqueAnglesRef.current[targetId];
      const pointerId = event.pointerId;
      const move = (pointerEvent: PointerEvent) => {
        if (pointerEvent.pointerId !== pointerId) return;
        const angle = Math.atan2(pointerEvent.clientY - rect.top - center[1], pointerEvent.clientX - rect.left - center[0]);
        let delta = (angle - startAngle) * 180 / Math.PI;
        if (delta > 180) delta -= 360;
        if (delta < -180) delta += 360;
        rotateTargetPlane(sourceId, targetId, baseAngle, delta, world as [number, number, number]);
      };
      const up = () => {
        window.removeEventListener('pointermove', move);
        window.removeEventListener('pointerup', up);
        window.removeEventListener('pointercancel', up);
        rotationCleanupRef.current = undefined;
        setRotatingLine(undefined);
      };
      rotationCleanupRef.current = up;
      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', up);
      window.addEventListener('pointercancel', up);
    };

    updateCrosshairsRef.current = updateCrosshairs;

    const syncPlanes = (sourceId: PlaneId, world: [number, number, number], repositionSource = false) => {
      if (disposed) return;
      syncingWorldRef.current = true;
      activeWorldRef.current = world;
      for (const id of ['axial', 'coronal', 'sagittal'] as PlaneId[]) {
        if (id === sourceId && !repositionSource) continue;
        centerCameraOnWorld(id, world);
      }
      const geometry = geometryRef.current;
      if (geometry) {
        for (const id of ['axial', 'coronal', 'sagittal'] as PlaneId[]) {
          const viewport = viewportsRef.current[id]?.viewport;
          if (viewport && !obliqueNormalsRef.current[id]) {
            const index = geometryPlaneIndex(viewport, geometry, id);
            setPositions((previous) => previous[id] === index ? previous : { ...previous, [id]: index });
          }
        }
      }
      updateCrosshairs(world);
      engine?.render();
      syncingWorldRef.current = false;
    };

    const installPlaneInteractions = (id: PlaneId) => {
      const runtime = viewportsRef.current[id];
      if (!runtime || !core) return;
      const { element, viewport } = runtime;
      let drag: { x: number; y: number; lower: number; upper: number; action: 'locate' | 'window' | 'pan'; camera: any; world: [number, number, number]; pointerId: number } | undefined;
      let wheelAccumulator = 0;
      let lastWheelAt = 0;
      let lastWheelStepAt = 0;
      const sync = () => {
        if (disposed || syncingWorldRef.current) return;
        try {
          const focal = viewport.getCamera().focalPoint as [number, number, number];
          const previous = activeWorldRef.current;
          // 标准轴位切层只替换法向坐标；斜位/平移直接使用新的相机焦点。
          const world = previous && drag?.action !== 'pan' && !obliqueNormalsRef.current[id]
            ? previous.map((value, axis) => axis === PLANE_AXIS[id] ? focal[axis] : value) as [number, number, number]
            : [...focal] as [number, number, number];
          setZoom(viewport.getZoom?.() ?? 1);
          syncPlanes(id, world);
        } catch { /* 渲染销毁过程中的事件可忽略 */ }
      };
      element.addEventListener(core.EVENTS.CAMERA_MODIFIED, sync);
      element.addEventListener(core.EVENTS.VOLUME_NEW_IMAGE, sync);
      (element as any).__clinicCleanupMpr = () => {
        element.removeEventListener(core!.EVENTS.CAMERA_MODIFIED, sync);
        element.removeEventListener(core!.EVENTS.VOLUME_NEW_IMAGE, sync);
      };

      const point = (event: PointerEvent | WheelEvent): [number, number] => {
        const rect = element.getBoundingClientRect();
        return [event.clientX - rect.left, event.clientY - rect.top];
      };
      const down = (event: PointerEvent) => {
        if (event.button !== 0 && event.button !== 2) return;
        // 焦点布局中，小视图第一次点击只负责放大；避免放大导致 pointerup 落点改变而误定位。
        if (element.closest('.mpr-grid.focus-layout') && !element.closest('.mpr-panel')?.classList.contains('mpr-main-panel')) {
          setActivePlane(id);
          return;
        }
        setActivePlane(id);
        const [x, y] = point(event);
        const range = viewport.getProperties()?.voiRange ?? BONE_WINDOW;
        drag = {
          x, y, lower: range.lower, upper: range.upper,
          action: event.button === 2 || event.altKey ? 'pan' : event.shiftKey || interactionModeRef.current === 'window' ? 'window' : 'locate',
          camera: { ...viewport.getCamera() }, world: viewport.canvasToWorld([x, y]), pointerId: event.pointerId,
        };
        element.setPointerCapture(event.pointerId);
        event.preventDefault();
      };
      const move = (event: PointerEvent) => {
        if (!drag || drag.pointerId !== event.pointerId) return;
        const [x, y] = point(event);
        const dx = x - drag.x;
        const dy = y - drag.y;
        if (drag.action === 'locate') {
          const clicked = viewport.canvasToWorld([x, y]);
          const focal = viewport.getCamera().focalPoint;
          const normal = viewport.getCamera().viewPlaneNormal;
          const offset = (focal[0] - clicked[0]) * normal[0] + (focal[1] - clicked[1]) * normal[1] + (focal[2] - clicked[2]) * normal[2];
          const world: [number, number, number] = [clicked[0], clicked[1], clicked[2]];
          for (let axis = 0; axis < 3; axis += 1) world[axis] += normal[axis] * offset;
          syncPlanes(id, world, false);
        } else if (drag.action === 'pan') {
          const world = viewport.canvasToWorld([x, y]);
          const shift = drag.world.map((value, index) => value - world[index]);
          const camera = { ...drag.camera };
          camera.position = drag.camera.position.map((value: number, index: number) => value + shift[index]);
          camera.focalPoint = drag.camera.focalPoint.map((value: number, index: number) => value + shift[index]);
          viewport.setCamera(camera);
        } else if (Math.abs(dx) + Math.abs(dy) > 1) {
          const width = Math.max(1, drag.upper - drag.lower);
          const center = (drag.lower + drag.upper) / 2;
          const nextWidth = clamp(width * Math.exp(dx / 240), 40, 12000);
          const nextCenter = center - dy * width / 500;
          viewport.setProperties({ voiRange: { lower: nextCenter - nextWidth / 2, upper: nextCenter + nextWidth / 2 } }, volumeId);
        }
        viewport.render();
        event.preventDefault();
      };
      const up = (event: PointerEvent) => {
        if (!drag || event.pointerId !== drag.pointerId) return;
        const [x, y] = point(event);
        if (drag.action === 'locate') {
          const clicked = viewport.canvasToWorld([x, y]);
          const focal = viewport.getCamera().focalPoint;
          // 保留当前平面的法向坐标，避免点击点的浮点误差造成自我跳层。
          const world: [number, number, number] = [clicked[0], clicked[1], clicked[2]];
          const normal = viewport.getCamera().viewPlaneNormal;
          const offset = (focal[0] - world[0]) * normal[0] + (focal[1] - world[1]) * normal[1] + (focal[2] - world[2]) * normal[2];
          for (let axis = 0; axis < 3; axis += 1) world[axis] += normal[axis] * offset;
          syncPlanes(id, world, false);
        }
        if (element.hasPointerCapture(event.pointerId)) element.releasePointerCapture(event.pointerId);
        drag = undefined;
      };
      const wheel = (event: WheelEvent) => {
        event.preventDefault();
        setActivePlane(id);
        const now = performance.now();
        const delta = event.deltaMode === 1
          ? event.deltaY * 16
          : event.deltaMode === 2 ? event.deltaY * Math.max(element.clientHeight, 1) : event.deltaY;
        // 停顿后重新累计，避免上次剩余的小幅位移导致下一次滚动误跳。
        if (now - lastWheelAt > 180) wheelAccumulator = 0;
        lastWheelAt = now;
        // 一次滚轮刻度可能拆成多个高频事件；锁定期内的惯性余量直接丢弃，不排队补层。
        if (now - lastWheelStepAt < 80) {
          wheelAccumulator = 0;
          return;
        }
        wheelAccumulator += delta;
        // 普通鼠标一格通常为 120px；达到阈值后每次只走一层，绝不按位移一次跨多层。
        if (Math.abs(wheelAccumulator) < 100) return;
        const direction = wheelAccumulator > 0 ? 1 : -1;
        wheelAccumulator = 0;
        lastWheelStepAt = now;
        if (geometryRef.current) scrollPlane(id, direction);
        sync();
      };
      const context = (event: MouseEvent) => event.preventDefault();
      element.addEventListener('pointerdown', down);
      element.addEventListener('pointermove', move);
      element.addEventListener('pointerup', up);
      element.addEventListener('pointercancel', up);
      element.addEventListener('wheel', wheel, { passive: false });
      element.addEventListener('contextmenu', context);
      const previousCleanup = (element as any).__clinicCleanupPointer;
      previousCleanup?.();
      (element as any).__clinicCleanupPointer = () => {
        element.removeEventListener('pointerdown', down);
        element.removeEventListener('pointermove', move);
        element.removeEventListener('pointerup', up);
        element.removeEventListener('pointercancel', up);
        element.removeEventListener('wheel', wheel);
        element.removeEventListener('contextmenu', context);
      };
    };

    void build();
    const resizeObserver = new ResizeObserver(() => {
      try { engineRef.current?.resize(true); } catch { /* 销毁过程中尺寸回调可忽略 */ }
    });
    for (const host of Object.values(hosts.current)) if (host) resizeObserver.observe(host);
    return () => {
      disposed = true;
      resizeObserver.disconnect();
      rotationCleanupRef.current?.();
      rotationStarterRef.current = undefined;
      resetOrientationRef.current = undefined;
      updateCrosshairsRef.current = undefined;
      cancelVolume?.();
      for (const runtime of Object.values(viewportsRef.current)) {
        const element = runtime?.element as any;
        element?.__clinicCleanupMpr?.();
        element?.__clinicCleanupPointer?.();
        element?.__clinicCleanup3D?.();
      }
      try { engine?.destroy(); } catch { /* 已销毁 */ }
      engineRef.current = undefined;
      viewportsRef.current = {};
      if (core) {
        try { core.cache.removeVolumeLoadObject(volumeId); } catch { /* 未建立 */ }
        for (const imageId of imageIdsRef.current) {
          try { core.cache.removeImageLoadObject(imageId, { force: true }); } catch { /* 加载中 */ }
        }
      }
      releaseZipImageDataSets(core, imageIdsRef.current);
      releaseDicomSliceMetadata(imageIdsRef.current);
      for (const requestId of requestIds) zipRequests.delete(requestId);
      requestIds.clear();
      imageIdsRef.current = [];
      geometryToVolumeFrameRef.current = [];
      geometryRef.current = undefined;
      standardVectorsRef.current = {};
      obliqueNormalsRef.current = {};
      obliqueAnglesRef.current = { axial: 0, coronal: 0, sagittal: 0 };
      setObliqueAngles({ axial: 0, coronal: 0, sagittal: 0 });
      setReady(false);
    };
  }, [asset.id, series.uid, archive]);

  const applyClip = () => {
    const runtime = viewportsRef.current.volume3d;
    const geometry = geometryRef.current;
    if (!runtime || !geometry || !ready) return;
    try {
      const actors = runtime.viewport.getActors?.() ?? [];
      for (const entry of actors) {
        const mapper = entry.actor?.getMapper?.();
        if (!mapper?.removeAllClippingPlanes || !mapper?.addClippingPlane) continue;
        mapper.removeAllClippingPlanes();
        const state = clipRef.current;
        if (state.enabled) {
          const index = { x: 0, y: 1, z: 2 }[state.axis];
          const normal = geometry.direction.slice(index * 3, index * 3 + 3);
          const origin = [...geometry.origin] as [number, number, number];
          const extent = (geometry.dimensions[index] - 1) * geometry.spacing[index];
          const distance = -geometry.spacing[index] * 2 + (extent + geometry.spacing[index] * 4) * state.position / 100;
          for (let axis = 0; axis < 3; axis += 1) origin[axis] += normal[axis] * distance;
          const clippingPlane = vtkPlane.newInstance();
          clippingPlane.setNormal(normal[0], normal[1], normal[2]);
          clippingPlane.setOrigin(origin[0], origin[1], origin[2]);
          mapper.addClippingPlane(clippingPlane);
        }
      }
      runtime.viewport.render();
      engineRef.current?.render();
    } catch { /* 某些渲染路径延迟就绪，下一次状态变化会重试 */ }
  };

  const getPlane = (id: ViewId) => viewportsRef.current[id]?.viewport;
  const syncFromToolbar = (id: PlaneId) => {
    const viewport = getPlane(id);
    const focal = viewport?.getCamera().focalPoint;
    if (viewport && focal) {
      const previous = activeWorldRef.current;
      const world: [number, number, number] = previous && !obliqueNormalsRef.current[id]
        ? previous.map((value, axis) => axis === PLANE_AXIS[id] ? focal[axis] : value) as [number, number, number]
        : [focal[0], focal[1], focal[2]];
      for (const otherId of ['axial', 'coronal', 'sagittal'] as PlaneId[]) {
        if (otherId === id) continue;
        const other = getPlane(otherId);
        if (!other) continue;
        const camera = other.getCamera();
        const current = camera.focalPoint;
        const position = camera.position.map((value: number, axis: number) => value + world[axis] - current[axis]);
        other.setCamera({ focalPoint: world, position });
        other.render();
      }
      updateCrosshairsRef.current?.(world);
    }
    const geometry = geometryRef.current;
    if (geometry) {
      setPositions((previous) => {
        const next = { ...previous };
        for (const planeId of PLANE_IDS) {
          const plane = getPlane(planeId);
          if (plane && !obliqueNormalsRef.current[planeId]) next[planeId] = geometryPlaneIndex(plane, geometry, planeId);
        }
        return next;
      });
    }
    engineRef.current?.render();
  };
  const scrollPlane = (id: PlaneId, delta: number) => {
    const viewport = getPlane(id);
    const geometry = geometryRef.current;
    if (!viewport || !geometry) return;
    if (obliqueNormalsRef.current[id]) {
      const camera = viewport.getCamera();
      const normal = camera.viewPlaneNormal as number[];
      const step = geometry.spacing[PLANE_AXIS[id]] * delta;
      const shift = normal.map((value) => value * step);
      viewport.setCamera({
        focalPoint: camera.focalPoint.map((value: number, axis: number) => value + shift[axis]),
        position: camera.position.map((value: number, axis: number) => value + shift[axis]),
      });
    } else {
      const current = geometryPlaneIndex(viewport, geometry, id);
      moveGeometryPlaneToIndex(viewport, geometry, id, current + delta);
    }
    viewport.render();
    syncFromToolbar(id);
  };
  const goToPlane = (id: PlaneId, index: number) => {
    const viewport = getPlane(id);
    const geometry = geometryRef.current;
    if (!viewport || !geometry) return;
    if (obliqueNormalsRef.current[id]) resetOrientationRef.current?.(id);
    moveGeometryPlaneToIndex(viewport, geometry, id, index);
    viewport.render();
    syncFromToolbar(id);
  };
  const applyWindow = (mode: 'bone' | 'soft') => {
    setWindowMode(mode);
    for (const id of ['axial', 'coronal', 'sagittal'] as PlaneId[]) {
      getPlane(id)?.setProperties({ voiRange: mode === 'bone' ? BONE_WINDOW : SOFT_WINDOW }, volumeIdRef.current);
      getPlane(id)?.render();
    }
    engineRef.current?.render();
  };
  const changeZoom = (factor: number) => {
    const viewport = getPlane(activePlane);
    if (!viewport || activePlane === 'volume3d') return;
    viewport.setZoom(clamp((viewport.getZoom?.() || 1) * factor, 0.2, 8));
    viewport.render();
    setZoom(viewport.getZoom());
    engineRef.current?.render();
  };
  const resetActive = () => {
    const viewport = getPlane(activePlane);
    if (!viewport) return;
    viewport.resetCamera();
    if (activePlane !== 'volume3d' && obliqueNormalsRef.current[activePlane]) resetOrientationRef.current?.(activePlane);
    if (activePlane !== 'volume3d') {
      viewport.setProperties({ voiRange: windowMode === 'bone' ? BONE_WINDOW : SOFT_WINDOW }, volumeIdRef.current);
      syncFromToolbar(activePlane);
    }
    viewport.render();
    engineRef.current?.render();
  };
  const setThreeOrientation = (orientation: 'anterior' | 'lateral' | 'top') => {
    const viewport = getPlane('volume3d');
    if (!viewport) return;
    const focal = viewport.getCamera().focalPoint;
    const distance = 600;
    const positions = {
      anterior: [focal[0], focal[1] - distance, focal[2]],
      lateral: [focal[0] + distance, focal[1], focal[2]],
      top: [focal[0], focal[1], focal[2] + distance],
    };
    const ups = { anterior: [0, 0, 1], lateral: [0, 0, 1], top: [0, 1, 0] };
    viewport.setCamera({ position: positions[orientation], focalPoint: focal, viewUp: ups[orientation] });
    viewport.resetCamera();
    viewport.render();
    engineRef.current?.render();
  };

  useEffect(() => {
    if (!ready) return;
    const frame = requestAnimationFrame(() => {
      try { engineRef.current?.resize(true); engineRef.current?.render(); } catch { /* 视图切换中的瞬时尺寸可忽略 */ }
    });
    return () => cancelAnimationFrame(frame);
  }, [layoutMode, expanded, activePlane, ready]);

  useEffect(() => {
    if (!ready) return;
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (target && (['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName) || target.isContentEditable)) return;
      const planeId = activePlane === 'volume3d' ? 'axial' : activePlane;
      if (obliqueNormalsRef.current[planeId]) {
        if (event.key === 'ArrowUp' || event.key === 'PageUp') { event.preventDefault(); scrollPlane(planeId, -1); }
        else if (event.key === 'ArrowDown' || event.key === 'PageDown') { event.preventDefault(); scrollPlane(planeId, 1); }
        else if (event.key === 'Home' || event.key === 'End') { event.preventDefault(); resetOrientationRef.current?.(planeId); }
        return;
      }
      const total = counts[planeId];
      if (!total) return;
      let next: number | undefined;
      if (event.key === 'ArrowUp' || event.key === 'PageUp') next = positions[planeId] - 1;
      else if (event.key === 'ArrowDown' || event.key === 'PageDown') next = positions[planeId] + 1;
      else if (event.key === 'Home') next = 0;
      else if (event.key === 'End') next = total - 1;
      if (next === undefined) return;
      event.preventDefault();
      goToPlane(planeId, next);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [ready, activePlane, counts, positions]);

  const progressPercent = progress.total ? Math.min(100, Math.round(progress.loaded / progress.total * 100)) : 0;
  const orderedViews: ViewId[] = [activePlane, ...(['axial', 'coronal', 'sagittal', 'volume3d'] as ViewId[]).filter((id) => id !== activePlane)];
  const slotByView = new Map<ViewId, number>(orderedViews.map((id, index) => [id, index]));
  return <div className={`mpr-viewer ${expanded ? 'is-expanded' : ''} mode-${interactionMode}`}>
    <div className="mpr-toolbar">
      <div className="mpr-mode-title"><Layers3 size={15} /><strong>多平面与三维</strong><span>{series.slices.length} 层</span></div>
      <div className="mpr-window-presets">
        <button className={windowMode === 'bone' ? 'active' : ''} onClick={() => applyWindow('bone')}>骨窗</button>
        <button className={windowMode === 'soft' ? 'active' : ''} onClick={() => applyWindow('soft')}>软组织</button>
      </div>
      <div className="mpr-window-presets mpr-interaction-switch" role="group" aria-label="鼠标左键功能">
        <button className={interactionMode === 'locate' ? 'active' : ''} onClick={() => setInteractionMode('locate')} title="左键点击或拖动十字定位"><Crosshair size={13} />定位</button>
        <button className={interactionMode === 'window' ? 'active' : ''} onClick={() => setInteractionMode('window')} title="左键拖动调窗；定位仍可按住 Shift + 左键"><SlidersHorizontal size={13} />调窗</button>
      </div>
      <span className="mpr-toolbar-separator" />
      <div className="mpr-view-tools">
        <button onClick={() => changeZoom(1 / 1.2)} disabled={activePlane === 'volume3d'} title="缩小当前平面"><ZoomOut size={14} /></button>
        <span>{activePlane === 'volume3d' ? '3D' : `${Math.round(zoom * 100)}%`}</span>
        <button onClick={() => changeZoom(1.2)} disabled={activePlane === 'volume3d'} title="放大当前平面"><ZoomIn size={14} /></button>
        <button onClick={resetActive} title="重置当前视图"><RotateCcw size={14} /></button>
        <span className="mpr-toolbar-separator" />
        <button className={layoutMode === 'focus' ? 'is-selected' : ''} onClick={() => setLayoutMode('focus')} title="一大三小：当前视图放大"><Maximize2 size={14} /></button>
        <button className={layoutMode === 'grid' ? 'is-selected' : ''} onClick={() => setLayoutMode('grid')} title="四宫格"><LayoutGrid size={14} /></button>
        <button onClick={() => setExpanded((value) => !value)} title={expanded ? '退出影像放大' : '影像铺满窗口'}>{expanded ? <Minimize2 size={14} /> : <Maximize2 size={14} />}</button>
      </div>
      <span className="mpr-toolbar-spacer" />
      <div className="mpr-clip-tools">
        <button className={clipEnabled ? 'active' : ''} onClick={() => setClipEnabled((value) => !value)} title="开关三维裁切"><Scissors size={14} /><span>内部裁切</span></button>
        <select value={clipAxis} onChange={(event) => setClipAxis(event.target.value as ClipAxis)} disabled={!clipEnabled} aria-label="裁切方向">
          <option value="z">轴位裁切</option><option value="y">冠状裁切</option><option value="x">矢状裁切</option>
        </select>
        <input type="range" min={0} max={100} value={clipPosition} onChange={(event) => setClipPosition(Number(event.target.value))} disabled={!clipEnabled} aria-label="裁切位置" />
        <button onClick={() => { setClipPosition(50); setClipEnabled(false); }} title="重置裁切"><Square size={13} /></button>
      </div>
    </div>

    <div className={`mpr-grid ${layoutMode === 'focus' ? 'focus-layout' : 'grid-layout'}`}>
      {(['axial', 'coronal', 'sagittal', 'volume3d'] as ViewId[]).map((id) => {
        const is3d = id === 'volume3d';
        const planeId = id as PlaneId;
        return <section
          key={id}
          className={`mpr-panel ${is3d ? 'mpr-3d-panel' : ''} ${activePlane === id ? 'active' : ''} ${layoutMode === 'focus' && slotByView.get(id) === 0 ? 'mpr-main-panel' : 'mpr-mini-panel'}`}
          style={{ order: slotByView.get(id) }}
          onPointerDown={(event) => {
            if ((event.target as HTMLElement).closest('button,input,select,svg')) return;
            setActivePlane(id);
          }}
          onClickCapture={() => setActivePlane(id)}
          onDoubleClick={(event) => {
            if ((event.target as HTMLElement).closest('button,input')) return;
            setActivePlane(id);
            setLayoutMode((value) => value === 'focus' ? 'grid' : 'focus');
          }}
        >
          <div className="mpr-panel-head">
            <span>{is3d ? '三维容积 · BONE' : PLANE_LABELS[planeId]}</span>
            <small>{is3d ? (activePlane === id ? '左键旋转 · 右键平移' : '点击放大') : obliqueAngles[planeId] ? `斜位 ${obliqueAngles[planeId] > 0 ? '+' : ''}${obliqueAngles[planeId]}°` : `${positions[planeId] + 1} / ${counts[planeId] || '—'}`}</small>
          </div>
          <div className="mpr-host" ref={(node) => { hosts.current[id] = node; }} />
          {!is3d && <>
            <div className="mpr-corner-mark top-left">{orientationLabels[planeId].top}</div>
            <div className="mpr-corner-mark top-right">{orientationLabels[planeId].right}</div>
            {crosshairs[planeId].visible && <div className={`mpr-crosshairs ${rotatingLine?.source === planeId ? 'is-rotating' : ''}`} style={{ left: crosshairs[planeId].x, top: crosshairs[planeId].y }}>
              <b />
            </div>}
            {crosshairs[planeId].visible && <svg className="mpr-rotation-layer" aria-label={`${PLANE_LABELS[planeId]}角度控制线`}>
              {crosshairs[planeId].lines.map((line) => <g key={line.target} className={`mpr-axis-line mpr-axis-${line.axis.toLowerCase()}`}>
                <line className="mpr-rotation-line" x1={line.x1} y1={line.y1} x2={line.x2} y2={line.y2} />
                <line
                  className="mpr-line-hit" x1={line.x1} y1={line.y1} x2={line.x2} y2={line.y2}
                >
                  <title>{`${line.axis} 轴：仅拖动末端圆点旋转${PLANE_LABELS[line.target].split(' · ')[0]}`}</title>
                </line>
                <text className="mpr-axis-label" x={line.handleX + 12} y={line.handleY - 10}>{line.axis}</text>
                <circle
                  className="mpr-rotation-hit" cx={line.handleX} cy={line.handleY} r="17"
                  onPointerDown={(event) => rotationStarterRef.current?.(planeId, line.target, event)}
                  onDoubleClick={(event) => { event.stopPropagation(); resetOrientationRef.current?.(line.target); }}
                />
                <g
                  className="mpr-rotation-handle"
                  transform={`translate(${line.handleX}, ${line.handleY})`}
                  onPointerDown={(event) => rotationStarterRef.current?.(planeId, line.target, event)}
                  onDoubleClick={(event) => { event.stopPropagation(); resetOrientationRef.current?.(line.target); }}
                >
                  <circle r="7" />
                  <path d="M-3.5 0a3.5 3.5 0 1 0 1.2-2.6M-3.5-4v4h4" />
                  <title>{`拖动旋转${PLANE_LABELS[line.target].split(' · ')[0]}；双击恢复标准方向`}</title>
                </g>
              </g>)}
            </svg>}
            {!!obliqueAngles[planeId] && <button className="mpr-reset-angle" onClick={(event) => { event.stopPropagation(); resetOrientationRef.current?.(planeId); }} title="恢复标准平面方向">
              斜位 {obliqueAngles[planeId]}° · 回正
            </button>}
            <div className="mpr-slice-control">
              <button onClick={(event) => { event.stopPropagation(); scrollPlane(planeId, -1); }} aria-label={`${PLANE_LABELS[planeId]}上一层`}><ChevronLeft size={14} /></button>
              <input type="range" min={0} max={Math.max(0, counts[planeId] - 1)} value={Math.min(positions[planeId], Math.max(0, counts[planeId] - 1))} onChange={(event) => goToPlane(planeId, Number(event.target.value))} onPointerDown={(event) => event.stopPropagation()} disabled={!!obliqueAngles[planeId]} title={obliqueAngles[planeId] ? '斜位请用滚轮浏览；点“回正”恢复层滑杆' : '拖动切层'} aria-label={`${PLANE_LABELS[planeId]}层位置`} />
              <button onClick={(event) => { event.stopPropagation(); scrollPlane(planeId, 1); }} aria-label={`${PLANE_LABELS[planeId]}下一层`}><ChevronRight size={14} /></button>
            </div>
          </>}
          {is3d && <>
            <div className="mpr-3d-orientations">
              <button onClick={() => { setActivePlane(id); setThreeOrientation('anterior'); }} title="正面"><CircleDot size={13} />前</button>
              <button onClick={() => { setActivePlane(id); setThreeOrientation('lateral'); }} title="侧面"><Box size={13} />侧</button>
              <button onClick={() => { setActivePlane(id); setThreeOrientation('top'); }} title="顶面"><Cube size={13} />顶</button>
            </div>
            {clipEnabled && <div className="mpr-clip-badge"><Scissors size={12} />裁切 {Math.round(clipPosition)}%</div>}
          </>}
          {layoutMode === 'focus' && <button className="mpr-panel-expand" title={activePlane === id ? '切换四宫格' : '放大此视图'} onClick={(event) => {
            event.stopPropagation();
            setActivePlane(id);
            if (activePlane === id) setLayoutMode((value) => value === 'focus' ? 'grid' : 'focus');
          }}><Maximize2 size={12} /></button>}
        </section>;
      })}
      {!ready && !error && <div className="mpr-loading">
        <LoaderCircle size={28} className="spin" />
        <strong>{progress.loaded ? `正在建立体积与多平面：${progress.loaded} / ${progress.total}` : '正在读取当前序列的空间信息…'}</strong>
        <div className="mpr-progress"><i style={{ width: `${progressPercent}%` }} /></div>
        <span>大序列按需解码，首次打开需要一些时间；请勿重复切换序列。</span>
      </div>}
      {error && <div className="mpr-loading error"><strong>无法建立多平面视图</strong><span>{error}</span><button onClick={() => onFallback(error)}>返回逐层浏览</button></div>}
    </div>

    <div className="mpr-series-strip">
      <div className="mpr-strip-label"><Layers3 size={14} /><span>切片导航</span><small>横断面</small></div>
      <div className="mpr-thumbnails">
        {representativeIndexes.map((sliceIndex) => <button key={sliceIndex} className={positions.axial === sliceIndex ? 'active' : ''} onClick={() => {
          goToPlane('axial', sliceIndex);
        }} title={`跳到第 ${sliceIndex + 1} 层`}>
          {thumbnails[sliceIndex] ? <img src={thumbnails[sliceIndex]} alt={`第 ${sliceIndex + 1} 层`} /> : <span className="mpr-thumbnail-placeholder">{sliceIndex + 1}</span>}
          <small>{sliceIndex + 1}</small>
        </button>)}
      </div>
      <div className="mpr-current-slice"><strong>{positions.axial + 1}</strong><span>/ {counts.axial || series.slices.length} 层</span></div>
    </div>
    <div className="mpr-statusbar"><span>左键移动交点 · 拖 X/Y 十字线或末端圆点调角度 · 双击线条回正 · 滚轮切层 · Shift＋左键调窗 · 右键平移</span><span>MPR 与三维仅用于浏览，不替代原厂诊断与测量</span></div>
  </div>;
}
