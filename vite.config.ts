import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath, URL } from 'node:url';

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
  server: {
    host: '0.0.0.0',
    port: 5180,
  },
  // cornerstone 的 DICOM 解码器以 Worker 形式引入，代码分割场景下必须使用 ES 格式，
  // 否则构建会报 "UMD and IIFE output formats are not supported for code-splitting builds"。
  optimizeDeps: {
    // 预构建会把 DICOM 解码 Worker 的相对 URL 改到 .vite/deps，导致开发环境 404。
    // 排除该加载器，让 Vite 按包内实际路径处理 decodeImageFrameWorker.js。
    exclude: [
      '@cornerstonejs/core',
      '@cornerstonejs/dicom-image-loader',
    ],
    include: [
      'loglevel',
      'pako',
      'dicom-parser',
      'uuid',
      'comlink',
      'fast-deep-equal',
      'seedrandom',
      'spark-md5',
      'utif',
      'xmlbuilder2',
      'gl-matrix',
      '@cornerstonejs/codec-libjpeg-turbo-8bit/decodewasmjs',
      '@cornerstonejs/codec-openjpeg/decodewasmjs',
      '@cornerstonejs/codec-charls/decodewasmjs',
      '@cornerstonejs/codec-openjph/wasmjs',
      '@cornerstonejs/codec-libjxl/decodewasmjs',
    ],
  },
  worker: {
    format: 'es',
  },
  build: {
    target: 'es2022',
    sourcemap: false,
  },
});
