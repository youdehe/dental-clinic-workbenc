import React, { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { STLLoader } from 'three/examples/jsm/loaders/STLLoader.js';
import { PLYLoader } from 'three/examples/jsm/loaders/PLYLoader.js';
import { OBJLoader } from 'three/examples/jsm/loaders/OBJLoader.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { Box, Grid3X3, LoaderCircle, Pause, Play, RotateCcw } from 'lucide-react';
import type { ClinicalAsset } from '@/domain/types';
import {
  getModelFormat, readAssetArchiveEntries, type ArchiveEntry, type ModelFile,
} from '@/services/scanArchiveService';

interface ModelStats { meshes: number; vertices: number; size: string }

export function ScanModelViewer({ asset }: { asset: ClinicalAsset }) {
  const hostRef = useRef<HTMLDivElement>(null);
  const controlsRef = useRef<OrbitControls>();
  const cameraRef = useRef<THREE.PerspectiveCamera>();
  const objectRef = useRef<THREE.Object3D>();
  const gridRef = useRef<THREE.GridHelper>();
  const [entries, setEntries] = useState<ArchiveEntry[]>([]);
  const [models, setModels] = useState<ModelFile[]>([]);
  const [selectedPath, setSelectedPath] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [autoRotate, setAutoRotate] = useState(false);
  const [wireframe, setWireframe] = useState(false);
  const [showGrid, setShowGrid] = useState(true);
  const showGridRef = useRef(showGrid);
  const [stats, setStats] = useState<ModelStats>();

  useEffect(() => {
    let alive = true;
    setLoading(true); setError(''); setEntries([]); setModels([]); setSelectedPath('');
    readAssetArchiveEntries(asset).then((files) => {
      if (!alive) return;
      const meshFiles = files.flatMap((entry) => {
        const format = getModelFormat(entry.name);
        return format ? [{ ...entry, format }] : [];
      }).sort((a, b) => a.path.localeCompare(b.path, 'zh-CN', { numeric: true }));
      if (!meshFiles.length) throw new Error('未找到 STL / PLY / OBJ / GLB / glTF 模型。原厂口扫工程、DCM 或加密数据请先导出为通用网格格式。');
      setEntries(files);
      setModels(meshFiles);
      setSelectedPath(meshFiles[0].path);
    }).catch((err: unknown) => {
      if (alive) { setError(err instanceof Error ? err.message : '口扫数据读取失败'); setLoading(false); }
    });
    return () => { alive = false; };
  }, [asset]);

  useEffect(() => {
    if (!selectedPath || !hostRef.current) return;
    const model = models.find((item) => item.path === selectedPath);
    if (!model) return;
    const host = hostRef.current;
    let disposed = false;
    let frame = 0;
    let renderer: THREE.WebGLRenderer | undefined;
    let controls: OrbitControls | undefined;
    let scene: THREE.Scene | undefined;
    let camera: THREE.PerspectiveCamera | undefined;
    let grid: THREE.GridHelper | undefined;
    let resizeObserver: ResizeObserver | undefined;
    const resourceUrls = new Map<string, string>();

    const disposeObject = (root: THREE.Object3D) => {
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
    };

    const init = async () => {
      try {
        setLoading(true); setError('');
        const manager = new THREE.LoadingManager();
        for (const entry of entries) {
          if (entry.path === model.path) continue;
          const url = URL.createObjectURL(new Blob([entry.bytes.slice().buffer as ArrayBuffer]));
          resourceUrls.set(entry.path, url);
          resourceUrls.set(entry.name, url);
        }
        manager.setURLModifier((url) => {
          const clean = decodeURIComponent(url.replace(/^blob:[^]*?\//, ''));
          const normalized = clean.replace(/\\/g, '/').replace(/^.*?\/([^/]+)$/, '$1');
          return resourceUrls.get(clean) ?? resourceUrls.get(normalized) ?? url;
        });

        let object: THREE.Object3D;
        if (model.format === 'stl') {
          const geometry = new STLLoader().parse(model.bytes.slice().buffer as ArrayBuffer);
          geometry.computeVertexNormals();
          object = new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({ color: '#cbd6dd', roughness: .52, metalness: .08 }));
        } else if (model.format === 'ply') {
          const geometry = new PLYLoader().parse(model.bytes.slice().buffer as ArrayBuffer);
          geometry.computeVertexNormals();
          object = new THREE.Mesh(geometry, geometry.getAttribute('color')
            ? new THREE.MeshStandardMaterial({ vertexColors: true, roughness: .62 })
            : new THREE.MeshStandardMaterial({ color: '#cbd6dd', roughness: .55 }));
        } else if (model.format === 'obj') {
          object = new OBJLoader(manager).parse(new TextDecoder().decode(model.bytes));
          object.traverse((child) => {
            if (child instanceof THREE.Mesh) {
              child.material = new THREE.MeshStandardMaterial({ color: '#cbd6dd', roughness: .58 });
            }
          });
        } else {
          const buffer = model.bytes.slice().buffer as ArrayBuffer;
          object = await new Promise<THREE.Object3D>((resolve, reject) => {
            new GLTFLoader(manager).parse(buffer, '', (gltf) => resolve(gltf.scene), reject);
          });
        }
        if (disposed) { disposeObject(object); return; }

        scene = new THREE.Scene();
        scene.background = new THREE.Color('#18252d');
        const box = new THREE.Box3().setFromObject(object);
        const center = box.getCenter(new THREE.Vector3());
        const size = box.getSize(new THREE.Vector3());
        const maxDimension = Math.max(size.x, size.y, size.z) || 1;
        object.position.sub(center);
        scene.add(object);
        objectRef.current = object;

        camera = new THREE.PerspectiveCamera(38, host.clientWidth / Math.max(host.clientHeight, 1), maxDimension / 1000, maxDimension * 100);
        camera.position.set(maxDimension * .75, maxDimension * .55, maxDimension * 1.15);
        camera.lookAt(0, 0, 0);
        cameraRef.current = camera;
        scene.add(new THREE.HemisphereLight('#ffffff', '#61717c', 2.5));
        const key = new THREE.DirectionalLight('#ffffff', 2.8);
        key.position.set(1, 2, 2);
        scene.add(key);
        const fill = new THREE.DirectionalLight('#b9e4df', 1.1);
        fill.position.set(-2, .5, -1);
        scene.add(fill);

        grid = new THREE.GridHelper(maxDimension * 2.4, 24, '#48616b', '#314650');
        grid.position.y = -size.y / 2 - maxDimension * .025;
        grid.material.transparent = true;
        (grid.material as THREE.Material).opacity = .42;
        grid.visible = showGridRef.current;
        scene.add(grid);
        gridRef.current = grid;

        renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false });
        renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
        renderer.setSize(host.clientWidth, host.clientHeight);
        renderer.outputColorSpace = THREE.SRGBColorSpace;
        host.appendChild(renderer.domElement);
        controls = new OrbitControls(camera, renderer.domElement);
        controls.enableDamping = true;
        controls.dampingFactor = .075;
        controls.autoRotateSpeed = 1.35;
        controlsRef.current = controls;

        let meshes = 0;
        let vertices = 0;
        object.traverse((child) => {
          if (child instanceof THREE.Mesh) {
            meshes += 1;
            vertices += child.geometry.getAttribute('position')?.count ?? 0;
          }
        });
        setStats({ meshes, vertices, size: `${size.x.toFixed(1)} × ${size.y.toFixed(1)} × ${size.z.toFixed(1)}` });
        setLoading(false);

        const animate = () => {
          frame = requestAnimationFrame(animate);
          controls?.update();
          if (renderer && scene && camera) renderer.render(scene, camera);
        };
        animate();
        resizeObserver = new ResizeObserver(() => {
          if (!renderer || !camera || !host.clientWidth || !host.clientHeight) return;
          camera.aspect = host.clientWidth / host.clientHeight;
          camera.updateProjectionMatrix();
          renderer.setSize(host.clientWidth, host.clientHeight);
        });
        resizeObserver.observe(host);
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
      if (objectRef.current) { disposeObject(objectRef.current); objectRef.current = undefined; }
      renderer?.dispose();
      renderer?.forceContextLoss();
      if (renderer?.domElement.parentElement === host) host.removeChild(renderer.domElement);
      for (const url of resourceUrls.values()) URL.revokeObjectURL(url);
      cameraRef.current = undefined;
      gridRef.current = undefined;
    };
  }, [selectedPath, models, entries]);

  useEffect(() => {
    if (controlsRef.current) controlsRef.current.autoRotate = autoRotate;
  }, [autoRotate]);

  useEffect(() => {
    objectRef.current?.traverse((child) => {
      if (!(child instanceof THREE.Mesh)) return;
      const materials = Array.isArray(child.material) ? child.material : [child.material];
      for (const material of materials) {
        if ('wireframe' in material) {
          (material as THREE.MeshStandardMaterial).wireframe = wireframe;
          material.needsUpdate = true;
        }
      }
    });
  }, [wireframe, selectedPath]);

  useEffect(() => {
    showGridRef.current = showGrid;
    if (gridRef.current) gridRef.current.visible = showGrid;
  }, [showGrid, selectedPath]);

  const resetView = () => {
    const camera = cameraRef.current;
    const controls = controlsRef.current;
    const object = objectRef.current;
    if (!camera || !controls || !object) return;
    const box = new THREE.Box3().setFromObject(object);
    const size = box.getSize(new THREE.Vector3());
    const maxDimension = Math.max(size.x, size.y, size.z) || 1;
    camera.position.set(maxDimension * .75, maxDimension * .55, maxDimension * 1.15);
    camera.lookAt(0, 0, 0);
    controls.target.set(0, 0, 0);
    controls.update();
  };

  return <div className="scan-model-viewer">
    <div className="scan-viewer-toolbar">
      <div className="scan-series-select">
        <label>模型</label>
        <select className="select" value={selectedPath} onChange={(event) => setSelectedPath(event.target.value)} disabled={!models.length}>
          {models.map((model) => <option key={model.path} value={model.path}>{model.path}</option>)}
        </select>
      </div>
      <span className="scan-viewer-spacer" />
      <div className="scan-model-tools">
        <button type="button" className={autoRotate ? 'active' : ''} onClick={() => setAutoRotate((value) => !value)} title="自动旋转">
          {autoRotate ? <Pause size={14} /> : <Play size={14} />}<span>{autoRotate ? '暂停旋转' : '自动旋转'}</span>
        </button>
        <button type="button" className={wireframe ? 'active' : ''} onClick={() => setWireframe((value) => !value)} title="线框模式"><Box size={14} /><span>线框</span></button>
        <button type="button" className={showGrid ? 'active' : ''} onClick={() => setShowGrid((value) => !value)} title="显示/隐藏地面网格"><Grid3X3 size={14} /><span>网格</span></button>
        <button type="button" onClick={resetView} title="复位视角"><RotateCcw size={14} /><span>复位</span></button>
      </div>
    </div>
    <div className="model-viewport-wrap">
      <div className="scan-model-canvas" ref={hostRef} />
      {loading && <div className="scan-viewer-loading"><LoaderCircle size={26} className="spin" /><span>正在解析三维模型与材质…</span></div>}
      {error && <div className="scan-viewer-error"><strong>三维模型无法直接显示</strong><span>{error}</span><small>原始文件仍完整保留，可下载后用原厂口扫软件或专业三维软件打开。</small></div>}
      {!loading && !error && <div className="dicom-viewer-overlay top-left">
        <strong>3D MODEL</strong>
        <span>{models.find((item) => item.path === selectedPath)?.name}</span>
        {stats && <span>{stats.meshes} 个网格 · {stats.vertices.toLocaleString('zh-CN')} 个顶点</span>}
      </div>}
      {!loading && !error && <div className="dicom-viewer-overlay bottom-right">左键旋转 · 滚轮缩放 · 右键平移</div>}
    </div>
    <div className="scan-model-status">
      <span>仅用于已归档模型的视觉查看，不提供测量、咬合分析或诊断结论。</span>
      {stats && <span>包围盒（原始单位）：{stats.size}</span>}
    </div>
  </div>;
}
