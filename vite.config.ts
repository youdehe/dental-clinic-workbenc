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
  worker: {
    format: 'es',
  },
  build: {
    target: 'es2022',
    sourcemap: false,
  },
});
