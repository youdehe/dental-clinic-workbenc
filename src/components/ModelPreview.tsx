import React, { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { STLLoader } from 'three/examples/jsm/loaders/STLLoader.js';
import { PLYLoader } from 'three/examples/jsm/loaders/PLYLoader.js';
import { OBJLoader } from 'three/examples/jsm/loaders/OBJLoader.js';
import { getAssetBlob } from '@/services/assetService';
import type { ClinicalAsset } from '@/domain/types';

export function ModelPreview({ asset }: { asset: ClinicalAsset }) {
  const hostRef = useRef<HTMLDivElement>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let disposed = false;
    let renderer: THREE.WebGLRenderer | undefined;
    let frame = 0;
    let controls: OrbitControls | undefined;
    const host = hostRef.current;
    if (!host) return;

    const init = async () => {
      try {
        const blob = await getAssetBlob(asset);
        if (!blob || disposed) throw new Error('原始文件不存在');
        const buffer = await blob.arrayBuffer();
        const lower = asset.fileName.toLowerCase();
        let object: THREE.Object3D;
        if (lower.endsWith('.stl')) {
          const geometry = new STLLoader().parse(buffer);
          geometry.computeVertexNormals();
          object = new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({ color: '#d6dde5', roughness: .55, metalness: .05 }));
        } else if (lower.endsWith('.ply')) {
          const geometry = new PLYLoader().parse(buffer);
          geometry.computeVertexNormals();
          const material = geometry.getAttribute('color')
            ? new THREE.MeshStandardMaterial({ vertexColors: true, roughness: .65 })
            : new THREE.MeshStandardMaterial({ color: '#d6dde5', roughness: .55 });
          object = new THREE.Mesh(geometry, material);
        } else if (lower.endsWith('.obj')) {
          const text = new TextDecoder().decode(buffer);
          object = new OBJLoader().parse(text);
          object.traverse((child) => {
            if (child instanceof THREE.Mesh) {
              child.material = new THREE.MeshStandardMaterial({ color: '#d6dde5', roughness: .6 });
            }
          });
        } else throw new Error('不支持的模型格式');

        const box = new THREE.Box3().setFromObject(object);
        const center = box.getCenter(new THREE.Vector3());
        const size = box.getSize(new THREE.Vector3());
        const maxDimension = Math.max(size.x, size.y, size.z) || 1;
        object.position.sub(center);

        const scene = new THREE.Scene();
        scene.background = new THREE.Color('#eef2f6');
        const camera = new THREE.PerspectiveCamera(38, host.clientWidth / Math.max(host.clientHeight, 1), .01, maxDimension * 100);
        camera.position.set(maxDimension * .8, maxDimension * .65, maxDimension * 1.1);
        camera.lookAt(0, 0, 0);
        const ambient = new THREE.HemisphereLight('#ffffff', '#7f8c99', 2.3);
        scene.add(ambient);
        const light = new THREE.DirectionalLight('#ffffff', 2.6);
        light.position.set(1, 2, 2);
        scene.add(light);
        const grid = new THREE.GridHelper(maxDimension * 2, 20, '#c6d0da', '#dde4eb');
        grid.position.y = -maxDimension * .55;
        scene.add(grid);
        scene.add(object);

        renderer = new THREE.WebGLRenderer({ antialias: true });
        renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
        renderer.setSize(host.clientWidth, host.clientHeight);
        renderer.outputColorSpace = THREE.SRGBColorSpace;
        host.appendChild(renderer.domElement);
        controls = new OrbitControls(camera, renderer.domElement);
        controls.enableDamping = true;
        controls.dampingFactor = .08;

        const animate = () => {
          frame = requestAnimationFrame(animate);
          controls?.update();
          renderer?.render(scene, camera);
        };
        animate();
        setLoading(false);

        const resize = () => {
          if (!renderer || !host.clientWidth) return;
          camera.aspect = host.clientWidth / Math.max(host.clientHeight, 1);
          camera.updateProjectionMatrix();
          renderer.setSize(host.clientWidth, host.clientHeight);
        };
        window.addEventListener('resize', resize);
        return () => window.removeEventListener('resize', resize);
      } catch (err) {
        if (!disposed) { setError(err instanceof Error ? err.message : '模型解析失败'); setLoading(false); }
      }
    };
    let cleanupResize: (() => void) | undefined;
    void init().then((cleanup) => { cleanupResize = cleanup; });

    return () => {
      disposed = true;
      cancelAnimationFrame(frame);
      cleanupResize?.();
      controls?.dispose();
      renderer?.dispose();
      if (renderer?.domElement.parentElement === host) host.removeChild(renderer.domElement);
    };
  }, [asset]);

  return <div className="model-preview" ref={hostRef}>
    {loading && <div className="model-preview-message">正在解析三维模型…</div>}
    {error && <div className="model-preview-message error">{error}<br />原始文件仍完整保存在本地，可下载后用专业软件打开。</div>}
    <div className="model-preview-hint">左键旋转 · 滚轮缩放 · 右键平移（仅用于资料查看，不做测量诊断）</div>
  </div>;
}
