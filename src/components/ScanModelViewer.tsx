import React, { useEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { STLLoader } from 'three/examples/jsm/loaders/STLLoader.js';
import { PLYLoader } from 'three/examples/jsm/loaders/PLYLoader.js';
import { OBJLoader } from 'three/examples/jsm/loaders/OBJLoader.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import {
  Box, ChevronLeft, ChevronRight, Eye, EyeOff, Grid3X3, Info, LoaderCircle,
  Maximize2, Minimize2, Pause, Play, RotateCcw, ZoomIn, ZoomOut,
} from 'lucide-react';
import type { ClinicalAsset } from '@/domain/types';
import {
  getModelFormat, readAssetArchiveEntries,
  type ArchiveEntry, type ModelFile,
} from '@/services/scanArchiveService';

import {
  createDefaultHidden, hiddenForView, scanLayerInfo, type ScanJaw,
} from '@/services/scanModelLayout';

type JawKind = ScanJaw;
type CameraPreset = 'free' | 'front' | 'top' | 'bottom' | 'left' | 'right';
type ViewKey = 'overview' | 'upper' | 'lower' | 'front' | 'left' | 'right';

const CAMERA_DIRECTIONS: Record<CameraPreset, [number, number, number]> = {
  free: [0.8, 0.6, 0.9],
  front: [0, 0, 1],
  top: [0, 1, 0],
  bottom: [0, -1, 0],
  left: [-1, 0, 0],
  right: [1, 0, 0],
};

interface LoadedModel {
  path: string;
  name: string;
  jaw: JawKind;
  object: THREE.Object3D;
  basePosition: THREE.Vector3;
  baseBox: THREE.Box3;
}

interface ModelStats { meshes: number; vertices: number }

interface ViewCard { key: ViewKey; label: string; camera: CameraPreset }

const VIEW_CARDS: ViewCard[] = [
  { key: 'overview', label: '总览', camera: 'free' },
  { key: 'upper', label: '上颌', camera: 'bottom' },
  { key: 'lower', label: '下颌', camera: 'top' },
  { key: 'front', label: '正面咬合', camera: 'front' },
  { key: 'left', label: '左侧咬合', camera: 'left' },
  { key: 'right', label: '右侧咬合', camera: 'right' },
];

function placeCameraForPreset(
  camera: THREE.PerspectiveCamera,
  controls: OrbitControls,
  preset: CameraPreset,
  radius: number,
  jawAxisValue: THREE.Vector3,
  frontAxisValue: THREE.Vector3,
  openSpread = 0,
) {
  const fitRadius = radius + openSpread;
  const distance = (fitRadius / Math.sin((camera.fov * Math.PI) / 360)) * 1.08;
  const jawAxis = jawAxisValue.clone().normalize();
  const front = frontAxisValue.clone().normalize();
  const right = new THREE.Vector3().crossVectors(front, jawAxis).normalize();
  const direction = new THREE.Vector3();
  const up = jawAxis.clone();
  if (preset === 'top') direction.copy(jawAxis);
  else if (preset === 'bottom') direction.copy(jawAxis).negate();
  else if (preset === 'front') direction.copy(front);
  else if (preset === 'left') direction.copy(right).negate();
  else if (preset === 'right') direction.copy(right);
  else direction.copy(front).addScaledVector(jawAxis, .3).addScaledVector(right, .38).normalize();
  if (preset === 'top' || preset === 'bottom') up.copy(front);
  camera.up.copy(up);
  camera.position.copy(direction.multiplyScalar(distance));
  camera.near = Math.max(radius / 1000, 1e-5);
  camera.far = radius * 100 + distance * 4;
  camera.updateProjectionMatrix();
  camera.lookAt(0, 0, 0);
  controls.target.set(0, 0, 0);
  controls.update();
}

function jawOf(name: string): JawKind {
  return scanLayerInfo(name).jaw;
}

function modelLabels(models: ModelFile[]): string[] {
  const counts = new Map<string, number>();
  const base = models.map((model) => {
    const jaw = jawOf(model.name);
    if (jaw === 'upper') return /situ|原位/i.test(model.name) ? '上颌（原位）' : '上颌';
    if (jaw === 'lower') return '下颌';
    return model.name.replace(/\.[^.]+$/, '');
  });
  return base.map((label) => {
    const next = (counts.get(label) ?? 0) + 1;
    counts.set(label, next);
    return next > 1 ? `${label} ${next}` : label;
  });
}

function disposeObject(root: THREE.Object3D) {
  root.traverse((child) => {
    if (!(child instanceof THREE.Mesh)) return;
    child.geometry?.dispose();
    const materials = Array.isArray(child.material) ? child.material : [child.material];
    for (const material of materials) {
      for (const value of Object.values(material)) {
        if (value instanceof THREE.Texture) value.dispose();
      }
      material.dispose();
    }
  });
}

async function buildModelObject(model: ModelFile, manager: THREE.LoadingManager): Promise<THREE.Object3D> {
  if (model.format === 'stl') {
    const geometry = new STLLoader().parse(model.bytes.slice().buffer as ArrayBuffer);
    if (!geometry.getAttribute('position')?.count) throw new Error(`${model.name} 中没有有效的三角网格`);
    geometry.computeVertexNormals();
    return new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({ color: '#d6dfe2', roughness: .52, metalness: .03 }));
  }
  if (model.format === 'ply') {
    const geometry = new PLYLoader().parse(model.bytes.slice().buffer as ArrayBuffer);
    if (!geometry.getAttribute('position')?.count) throw new Error(`${model.name} 中没有有效的顶点数据`);
    geometry.computeVertexNormals();
    return new THREE.Mesh(geometry, geometry.getAttribute('color')
      ? new THREE.MeshStandardMaterial({ vertexColors: true, roughness: .58 })
      : new THREE.MeshStandardMaterial({ color: '#d6dfe2', roughness: .52 }));
  }
  if (model.format === 'obj') {
    const object = new OBJLoader(manager).parse(new TextDecoder().decode(model.bytes));
    object.traverse((child) => {
      if (child instanceof THREE.Mesh) child.material = new THREE.MeshStandardMaterial({ color: '#d6dfe2', roughness: .56 });
    });
    return object;
  }
  const buffer = model.bytes.slice().buffer as ArrayBuffer;
  const gltf = await new Promise<{ scene: THREE.Group }>((resolve, reject) => {
    new GLTFLoader(manager).parse(buffer, '', resolve, reject);
  });
  return gltf.scene;
}

/**
 * 通用口扫模型阅读器：不区分设备品牌，只读取压缩包内的 STL/PLY/OBJ/GLB/glTF。
 * 旋转、缩放、平移、显隐、透明度与视角卡片均在本地完成，不上传患者模型。
 */
export function ScanModelViewer({ asset, infoOpen, onToggleInfo }: { asset: ClinicalAsset; infoOpen?: boolean; onToggleInfo?: () => void }) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const hostRef = useRef<HTMLDivElement>(null);
  const cameraRef = useRef<THREE.PerspectiveCamera>();
  const controlsRef = useRef<OrbitControls>();
  const gridRef = useRef<THREE.GridHelper>();
  const loadedRef = useRef<LoadedModel[]>([]);
  const radiusRef = useRef(1);
  const biteAxisRef = useRef(new THREE.Vector3(0, 1, 0));
  const frontAxisRef = useRef(new THREE.Vector3(0, 0, 1));
  const biteGapRef = useRef(1);
  const openBiteRef = useRef(false);
  const needsRenderRef = useRef(true);
  const hiddenRef = useRef<Record<string, boolean>>({});
  const defaultHiddenRef = useRef<Record<string, boolean>>({});

  const [entries, setEntries] = useState<ArchiveEntry[]>([]);
  const [models, setModels] = useState<ModelFile[]>([]);
  const [unsupported, setUnsupported] = useState(false);
  const [hidden, setHidden] = useState<Record<string, boolean>>({});
  const [opacity, setOpacity] = useState<Record<string, number>>({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [stats, setStats] = useState<ModelStats>();
  const [sceneVersion, setSceneVersion] = useState(0);
  const [wireframe, setWireframe] = useState(false);
  const [showGrid, setShowGrid] = useState(false);
  const [autoRotate, setAutoRotate] = useState(false);
  const [openBite, setOpenBite] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  const [panelCollapsed, setPanelCollapsed] = useState(false);
  const [activeView, setActiveView] = useState<ViewKey>('overview');
  const [thumbnails, setThumbnails] = useState<Partial<Record<ViewKey, string>>>({});

  const labels = useMemo(() => modelLabels(models), [models]);
  const hasUpper = models.some((model) => jawOf(model.name) === 'upper');
  const hasLower = models.some((model) => jawOf(model.name) === 'lower');

  useEffect(() => {
    let alive = true;
    setLoading(true); setError(''); setEntries([]); setModels([]); setUnsupported(false);
    setHidden({}); hiddenRef.current = {}; setOpacity({}); setStats(undefined); setSceneVersion(0); setThumbnails({});
    readAssetArchiveEntries(asset).then((files) => {
      if (!alive) return;
      const meshFiles = files.flatMap((entry) => {
        const format = getModelFormat(entry.name);
        return format ? [{ ...entry, format }] : [];
      }).sort((a, b) => a.path.localeCompare(b.path, 'zh-CN', { numeric: true }));
      setEntries(files);
      if (!meshFiles.length) {
        setUnsupported(true);
        setLoading(false);
        return;
      }
      setModels(meshFiles);
      const defaults = createDefaultHidden(meshFiles);
      setHidden(defaults);
      hiddenRef.current = defaults;
      defaultHiddenRef.current = defaults;
    }).catch((err: unknown) => {
      if (alive) { setError(err instanceof Error ? err.message : '口扫数据读取失败'); setLoading(false); }
    });
    return () => { alive = false; };
  }, [asset]);

  useEffect(() => {
    const host = hostRef.current;
    if (!models.length || !host) return;
    let disposed = false;
    let frame = 0;
    let renderer: THREE.WebGLRenderer | undefined;
    let controls: OrbitControls | undefined;
    let scene: THREE.Scene | undefined;
    let camera: THREE.PerspectiveCamera | undefined;
    let grid: THREE.GridHelper | undefined;
    let resizeObserver: ResizeObserver | undefined;
    const resourceUrls = new Map<string, string>();
    const loaded: LoadedModel[] = [];

    const applyCamera = (preset: CameraPreset) => {
      if (!camera || !controls) return;
      placeCameraForPreset(
        camera, controls, preset, radiusRef.current || 1,
        biteAxisRef.current, frontAxisRef.current,
        openBiteRef.current ? biteGapRef.current * .5 : 0,
      );
      controls.update();
    };

    const setDirectVisibility = (key: ViewKey) => {
      for (const item of loaded) {
        if (key === 'upper') item.object.visible = item.jaw === 'upper';
        else if (key === 'lower') item.object.visible = item.jaw === 'lower';
        else if (key === 'front' || key === 'left' || key === 'right') item.object.visible = item.jaw !== 'other';
        else item.object.visible = !defaultHiddenRef.current[item.path];
      }
    };

    const captureThumbnails = () => {
      if (!renderer || !scene || !camera) return;
      const previousSize = renderer.getSize(new THREE.Vector2());
      const previousRatio = renderer.getPixelRatio();
      renderer.setPixelRatio(1);
      renderer.setSize(320, 210, false);
      camera.aspect = 320 / 210;
      camera.updateProjectionMatrix();
      const shots: Array<[ViewKey, CameraPreset]> = [
        ['overview', 'free'], ['upper', 'bottom'], ['lower', 'top'],
        ['front', 'front'], ['left', 'left'], ['right', 'right'],
      ];
      const next: Partial<Record<ViewKey, string>> = {};
      for (const [key, preset] of shots) {
        setDirectVisibility(key);
        applyCamera(preset);
        renderer.render(scene, camera);
        next[key] = renderer.domElement.toDataURL('image/jpeg', .72);
      }
      setDirectVisibility('overview');
      renderer.setPixelRatio(previousRatio);
      renderer.setSize(previousSize.x, previousSize.y, false);
      camera.aspect = previousSize.x / Math.max(previousSize.y, 1);
      camera.updateProjectionMatrix();
      applyCamera('free');
      setThumbnails(next);
    };

    const init = async () => {
      try {
        setLoading(true); setError('');
        const manager = new THREE.LoadingManager();
        for (const entry of entries) {
          if (models.some((model) => model.path === entry.path)) continue;
          const url = URL.createObjectURL(new Blob([entry.bytes.slice().buffer as ArrayBuffer]));
          resourceUrls.set(entry.path, url);
          resourceUrls.set(entry.name, url);
        }
        manager.setURLModifier((url) => {
          if (/^(https?:)?\/\//i.test(url)) return 'about:blank#remote-model-resource-blocked';
          const clean = decodeURIComponent(url.replace(/^blob:[^]*?\//, ''));
          const normalized = clean.replace(/\\/g, '/').replace(/^.*?\/([^/]+)$/, '$1');
          return resourceUrls.get(clean) ?? resourceUrls.get(normalized) ?? 'about:blank#missing-local-model-resource';
        });

        scene = new THREE.Scene();
        scene.background = new THREE.Color('#f7f9fb');
        const root = new THREE.Group();
        scene.add(root);

        for (const model of models) {
          const object = await buildModelObject(model, manager);
          if (disposed) { disposeObject(object); return; }
          root.add(object);
          loaded.push({ path: model.path, name: model.name, jaw: jawOf(model.name), object, basePosition: object.position.clone(), baseBox: new THREE.Box3().setFromObject(object) });
        }

        const combined = new THREE.Box3();
        const upperBox = new THREE.Box3();
        const lowerBox = new THREE.Box3();
        for (const item of loaded) {
          const box = new THREE.Box3().setFromObject(item.object);
          combined.union(box);
          if (item.jaw === 'upper') upperBox.union(box);
          if (item.jaw === 'lower') lowerBox.union(box);
        }
        const center = combined.getCenter(new THREE.Vector3());
        const size = combined.getSize(new THREE.Vector3());
        const radius = Math.max(size.length() / 2, 1e-3);
        root.position.sub(center);
        radiusRef.current = radius;
        if (!upperBox.isEmpty() && !lowerBox.isEmpty()) {
          const upperCenter = upperBox.getCenter(new THREE.Vector3());
          const lowerCenter = lowerBox.getCenter(new THREE.Vector3());
          const axis = upperCenter.clone().sub(lowerCenter);
          const centerDistance = axis.length();
          if (centerDistance > radius * .08) biteAxisRef.current = axis.normalize();
          const jawAxis = biteAxisRef.current;
          // 前向必须与颌位轴垂直；Z 轴朝上的模型不能直接沿用 Y 轴假设。
          const fallbackFront = Math.abs(jawAxis.z) > .85 ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(0, 0, 1);
          frontAxisRef.current = fallbackFront.addScaledVector(jawAxis, -fallbackFront.dot(jawAxis)).normalize();
          // 上下颌沿颌位轴的半厚度之和 + 实际重叠量，确保开颌后不再互相穿插。
          const upperHalf = Math.abs(upperBox.getSize(new THREE.Vector3()).dot(jawAxis)) / 2;
          const lowerHalf = Math.abs(lowerBox.getSize(new THREE.Vector3()).dot(jawAxis)) / 2;
          const requiredCenterDistance = upperHalf + lowerHalf + radius * .16;
          biteGapRef.current = Math.max(radius * .16, requiredCenterDistance - centerDistance);
        } else {
          biteGapRef.current = radius * .55;
        }

        scene.add(new THREE.HemisphereLight('#ffffff', '#b7c5cb', 1.65));
        const keyLight = new THREE.DirectionalLight('#ffffff', 1.85);
        keyLight.position.set(1, 2, 2);
        scene.add(keyLight);
        const fill = new THREE.DirectionalLight('#e3f3f1', .7);
        fill.position.set(-2, .6, -1);
        scene.add(fill);
        const rim = new THREE.DirectionalLight('#ffffff', .45);
        rim.position.set(0, -1.5, -1.5);
        scene.add(rim);

        grid = new THREE.GridHelper(radius * 4.2, 28, '#d4dfe4', '#e5edf0');
        grid.position.y = -size.y / 2 - radius * .03;
        grid.visible = showGrid;
        scene.add(grid);

        camera = new THREE.PerspectiveCamera(38, host.clientWidth / Math.max(host.clientHeight, 1), radius / 1000, radius * 80);
        renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
        renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
        renderer.setSize(host.clientWidth, host.clientHeight);
        renderer.outputColorSpace = THREE.SRGBColorSpace;
        renderer.toneMapping = THREE.ACESFilmicToneMapping;
        renderer.toneMappingExposure = 1.05;
        host.appendChild(renderer.domElement);
        controls = new OrbitControls(camera, renderer.domElement);
        // 关闭惯性阻尼，拖动量直接映射到相机旋转，避免“拖着慢半拍”。
        controls.enableDamping = false;
        controls.rotateSpeed = 1;
        controls.zoomSpeed = 1.05;
        controls.panSpeed = .9;
        controls.autoRotateSpeed = 1.25;
        controls.minDistance = radius * .28;
        controls.maxDistance = radius * 12;
        controls.mouseButtons = { LEFT: THREE.MOUSE.ROTATE, MIDDLE: THREE.MOUSE.DOLLY, RIGHT: THREE.MOUSE.PAN };
        controls.touches = { ONE: THREE.TOUCH.ROTATE, TWO: THREE.TOUCH.DOLLY_PAN };
        controls.addEventListener('change', () => { needsRenderRef.current = true; });
        controls.addEventListener('start', () => { setActiveView('overview'); needsRenderRef.current = true; });
        applyCamera('free');

        let meshes = 0;
        let vertices = 0;
        for (const item of loaded) {
          item.object.traverse((child) => {
            if (child instanceof THREE.Mesh) {
              meshes += 1;
              vertices += child.geometry.getAttribute('position')?.count ?? 0;
            }
          });
        }

        loadedRef.current = loaded;
        controlsRef.current = controls;
        cameraRef.current = camera;
        gridRef.current = grid;
        setStats({ meshes, vertices });
        setLoading(false);
        setSceneVersion((value) => value + 1);

        const animate = () => {
          frame = requestAnimationFrame(animate);
          const rotating = controls?.autoRotate;
          if (rotating) controls?.update();
          if ((rotating || needsRenderRef.current) && renderer && scene && camera) {
            renderer.render(scene, camera);
            needsRenderRef.current = false;
          }
        };
        animate();
        resizeObserver = new ResizeObserver(() => {
          if (!renderer || !camera || !host.clientWidth || !host.clientHeight) return;
          camera.aspect = host.clientWidth / host.clientHeight;
          camera.updateProjectionMatrix();
          renderer.setSize(host.clientWidth, host.clientHeight);
        });
        resizeObserver.observe(host);
        // 等首帧和布局稳定后生成真实模型视角缩略图。
        requestAnimationFrame(() => { if (!disposed) captureThumbnails(); });
      } catch (err) {
        if (!disposed) {
          const message = err instanceof Error ? err.message : '模型解析失败';
          setError(/Failed to fetch|fetch|buffer|资源/i.test(message)
            ? 'glTF 的外部纹理或关联资源不完整。请上传自包含 GLB，或将模型与 .bin / 贴图一起放入同一个 ZIP。'
            : message);
          setLoading(false);
        }
      }
    };

    void init();
    return () => {
      disposed = true;
      cancelAnimationFrame(frame);
      resizeObserver?.disconnect();
      controls?.dispose();
      controlsRef.current = undefined;
      for (const item of loaded) disposeObject(item.object);
      loadedRef.current = [];
      renderer?.dispose();
      renderer?.forceContextLoss();
      if (renderer?.domElement.parentElement === host) host.removeChild(renderer.domElement);
      for (const url of resourceUrls.values()) URL.revokeObjectURL(url);
      cameraRef.current = undefined;
      gridRef.current = undefined;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [models, entries]);

  useEffect(() => {
    hiddenRef.current = hidden;
    needsRenderRef.current = true;
    for (const item of loadedRef.current) {
      item.object.visible = !hidden[item.path];
      const value = opacity[item.path] ?? 1;
      item.object.traverse((child) => {
        if (!(child instanceof THREE.Mesh)) return;
        const materials = Array.isArray(child.material) ? child.material : [child.material];
        for (const material of materials) {
          if ('wireframe' in material) (material as THREE.MeshStandardMaterial).wireframe = wireframe;
          material.transparent = value < 1;
          material.opacity = value;
          material.depthWrite = value >= 1;
          material.needsUpdate = true;
        }
      });
    }
  }, [hidden, opacity, wireframe, sceneVersion]);

  useEffect(() => {
    const axis = biteAxisRef.current;
    const gap = biteGapRef.current;
    for (const item of loadedRef.current) {
      const sign = openBite && item.jaw === 'upper' ? 1 : openBite && item.jaw === 'lower' ? -1 : 0;
      item.object.position.copy(item.basePosition).addScaledVector(axis, sign * gap / 2);
    }
    openBiteRef.current = openBite;
    needsRenderRef.current = true;
  }, [openBite, sceneVersion]);

  useEffect(() => {
    if (gridRef.current) gridRef.current.visible = showGrid;
    needsRenderRef.current = true;
  }, [showGrid, sceneVersion]);

  useEffect(() => {
    if (controlsRef.current) controlsRef.current.autoRotate = autoRotate;
    needsRenderRef.current = true;
  }, [autoRotate]);

  useEffect(() => {
    const onFullscreenChange = () => setFullscreen(document.fullscreenElement === wrapRef.current);
    document.addEventListener('fullscreenchange', onFullscreenChange);
    return () => document.removeEventListener('fullscreenchange', onFullscreenChange);
  }, []);

  const applyCamera = (preset: CameraPreset) => {
    const camera = cameraRef.current;
    const controls = controlsRef.current;
    if (!camera || !controls) return;
    placeCameraForPreset(
      camera, controls, preset, radiusRef.current || 1,
      biteAxisRef.current, frontAxisRef.current,
      openBiteRef.current ? biteGapRef.current * .5 : 0,
    );
    controls.update();
    needsRenderRef.current = true;
  };

  const selectView = (card: ViewCard) => {
    if (card.key === 'upper' || card.key === 'lower') {
      setHidden(hiddenForView(models, defaultHiddenRef.current, card.key));
    } else if (card.key === 'front' || card.key === 'left' || card.key === 'right') {
      setHidden(hiddenForView(models, defaultHiddenRef.current, 'bite'));
    } else {
      setHidden({ ...defaultHiddenRef.current });
    }
    setOpenBite(false);
    openBiteRef.current = false;
    setActiveView(card.key);
    applyCamera(card.camera);
  };

  const toggleOpenBite = () => {
    const next = !openBite;
    setOpenBite(next);
    openBiteRef.current = next;
    // 开颌后使用正面略俯视，完整展示上下颌之间的空间；再次点击恢复咬合。
    setActiveView('overview');
    requestAnimationFrame(() => applyCamera(next ? 'free' : 'front'));
  };

  const dolly = (factor: number) => {
    const camera = cameraRef.current;
    const controls = controlsRef.current;
    if (!camera || !controls) return;
    const distance = camera.position.distanceTo(controls.target);
    const next = THREE.MathUtils.clamp(distance * factor, radiusRef.current * .28, radiusRef.current * 10);
    const direction = camera.position.clone().sub(controls.target).normalize();
    camera.position.copy(controls.target.clone().add(direction.multiplyScalar(next)));
    controls.update();
  };

  const toggleFullscreen = async () => {
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else await wrapRef.current?.requestFullscreen();
    } catch { /* 浏览器拒绝全屏时保持当前视图 */ }
  };

  if (unsupported) return <div className="scan-model-viewer scan-model-unsupported" ref={wrapRef}>
    <div className="scan-generic-empty">
      <span className="scan-generic-empty-icon"><Box size={30} /></span>
      <strong>压缩包已读取，未发现可显示的三维模型</strong>
      <p>通用阅读器支持 STL、PLY、OBJ、GLB、glTF。请在口扫软件导出时选择这些格式，并将模型或包含模型的 ZIP 重新上传。</p>
      <div className="scan-generic-filelist">
        {entries.slice(0, 8).map((entry) => <span key={entry.path} title={entry.path}>{entry.name}</span>)}
        {entries.length > 8 && <span>另有 {entries.length - 8} 个文件…</span>}
      </div>
      <small>原始压缩包已完整保留，可点击“下载原件”用设备原厂软件打开。</small>
    </div>
  </div>;

  return <div className={`scan-model-viewer${fullscreen ? ' is-fullscreen' : ''}`} ref={wrapRef}>
    <div className="scan-model-viewport" ref={hostRef} onDoubleClick={() => applyCamera('free')}>
      {loading && !error && <div className="scan-viewer-loading"><LoaderCircle size={26} className="spin" /><span>正在读取口扫模型…</span></div>}
      {error && <div className="scan-viewer-error">
        <strong>三维模型无法直接显示</strong><span>{error}</span>
        <small>原始文件仍完整保留，可下载后用专业三维软件检查。</small>
      </div>}

      {!loading && !error && <>
        <aside className={`scan-model-panel${panelCollapsed ? ' is-collapsed' : ''}`} aria-label="模型列表">
          {!panelCollapsed && <>
            <h3>模型列表</h3>
            <div className="scan-model-rows">
              {models.map((model, index) => {
                const isHidden = !!hidden[model.path];
                const value = opacity[model.path] ?? 1;
                return <div key={model.path} className={`scan-model-row${isHidden ? ' is-hidden' : ''}`}>
                  <button type="button" onClick={() => setHidden((previous) => ({ ...previous, [model.path]: !previous[model.path] }))} title={isHidden ? '显示模型' : '隐藏模型'} aria-label={isHidden ? `显示 ${labels[index]}` : `隐藏 ${labels[index]}`}>
                    {isHidden ? <EyeOff size={14} /> : <Eye size={14} />}
                  </button>
                  <span className="scan-model-row-name" title={model.path}>{labels[index]}</span>
                  <input
                    type="range" min={0} max={100} step={5} value={Math.round(value * 100)}
                    onChange={(event) => setOpacity((previous) => ({ ...previous, [model.path]: Number(event.target.value) / 100 }))}
                    aria-label={`${labels[index]} 透明度`} title="调整透明度"
                  />
                </div>;
              })}
            </div>
            <div className="scan-model-row-tools">
              <button type="button" className={wireframe ? 'active' : ''} onClick={() => setWireframe((value) => !value)} title="线框模式"><Box size={14} /></button>
              <button type="button" className={showGrid ? 'active' : ''} onClick={() => setShowGrid((value) => !value)} title="显示/隐藏网格地面"><Grid3X3 size={14} /></button>
              <button type="button" className={autoRotate ? 'active' : ''} onClick={() => setAutoRotate((value) => !value)} title={autoRotate ? '停止自动旋转' : '自动旋转'}>
                {autoRotate ? <Pause size={14} /> : <Play size={14} />}
              </button>
            </div>
          </>}
          <button type="button" className="scan-model-collapse" onClick={() => setPanelCollapsed((value) => !value)} title={panelCollapsed ? '展开模型列表' : '收起模型列表'} aria-label={panelCollapsed ? '展开模型列表' : '收起模型列表'}>
            {panelCollapsed ? <ChevronRight size={14} /> : <ChevronLeft size={14} />}
          </button>
        </aside>

        <div className="scan-model-toolbar" role="group" aria-label="三维视图工具">
          <button type="button" onClick={() => dolly(1 / 1.22)} title="放大" aria-label="放大"><ZoomIn size={17} /></button>
          <button type="button" onClick={() => dolly(1.22)} title="缩小" aria-label="缩小"><ZoomOut size={17} /></button>
          <i />
          <button type="button" className={wireframe ? 'active' : ''} onClick={() => setWireframe((value) => !value)} title="线框模式" aria-label="线框模式"><Box size={17} /></button>
          <button type="button" className={showGrid ? 'active' : ''} onClick={() => setShowGrid((value) => !value)} title="网格地面" aria-label="网格地面"><Grid3X3 size={17} /></button>
          <button type="button" className={autoRotate ? 'active' : ''} onClick={() => setAutoRotate((value) => !value)} title={autoRotate ? '停止旋转' : '自动旋转'} aria-label="自动旋转">
            {autoRotate ? <Pause size={17} /> : <Play size={17} />}
          </button>
          <i />
          {onToggleInfo && <button type="button" className={infoOpen ? 'active' : ''} onClick={onToggleInfo} title="患者与文件信息" aria-label="患者与文件信息"><Info size={17} /></button>}
          <button type="button" onClick={() => selectView(VIEW_CARDS[0])} title="复位视角" aria-label="复位视角"><RotateCcw size={17} /></button>
          <button type="button" onClick={() => void toggleFullscreen()} title={fullscreen ? '退出全屏' : '全屏查看'} aria-label={fullscreen ? '退出全屏' : '全屏查看'}>
            {fullscreen ? <Minimize2 size={17} /> : <Maximize2 size={17} />}
          </button>
        </div>

        {hasUpper && hasLower && <button type="button" role="switch" aria-checked={openBite} className={`scan-model-openbite${openBite ? ' is-on' : ''}`} onClick={toggleOpenBite}>
          <span />开颌
        </button>}

        <span className="scan-model-hint">左键旋转 · 滚轮缩放 · 右键平移</span>
      </>}
    </div>

    {!loading && !error && !unsupported && <div className="scan-view-dock" role="group" aria-label="模型视角">
      {VIEW_CARDS.map((card) => <button
        key={card.key} type="button"
        className={`scan-view-card${activeView === card.key ? ' active' : ''}`}
        onClick={() => selectView(card)}
      >
        <span className="scan-view-thumb">
          {thumbnails[card.key] ? <img src={thumbnails[card.key]} alt="" /> : <Box size={20} />}
          <em>{card.label}</em>
        </span>
      </button>)}
    </div>}

    <div className="scan-model-status">
      <span>左键拖动旋转 · 滚轮缩放 · 右键平移{stats ? ` · ${stats.vertices.toLocaleString('zh-CN')} 个顶点` : ''}</span>
      <span>本地解析，不上传模型</span>
    </div>
  </div>;
}
