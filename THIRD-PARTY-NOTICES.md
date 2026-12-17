# 第三方开源组件声明（Third-Party Notices）

本文件列出「口腔临床工作台」（Clinic Workstation）使用的第三方开源组件及其许可证。

说明：

1. 本项目业务代码为原创，**未复制、未改造其它开源项目的源码**，仅以依赖方式引用下列组件。
2. 全部直接依赖均为宽松许可证（MIT / ISC / Apache-2.0 / BSD），**不含 GPL、AGPL、LGPL 等强传染性许可**。
3. 依赖的间接依赖（transitive dependencies）各自遵循其自身许可证，许可证全文位于 `node_modules/<包名>/LICENSE`；如需完整机器可读清单，可执行 `npx license-checker --summary`。
4. 分发二进制安装包时，请保留本文件以及各依赖的版权与许可声明。

## 一、运行时依赖（随应用打包分发）

| 组件 | 版本 | 许可证 | 版权 / 项目 | 用途 |
| --- | --- | --- | --- | --- |
| react | 18.3.1 | MIT | Meta Platforms, Inc. | 界面框架 |
| react-dom | 18.3.1 | MIT | Meta Platforms, Inc. | DOM 渲染 |
| react-router-dom | 6.30.6 | MIT | Remix Software Inc. | 路由 |
| react-grid-layout | 1.5.2 | MIT | Samuel Reed 等 | 运营面板画布排版 |
| dexie | 4.4.7 | Apache-2.0 | David Fahlander | IndexedDB 封装（见下方 NOTICE） |
| dexie-react-hooks | 1.1.7 | Apache-2.0 | David Fahlander | Dexie 的 React Hooks |
| @cornerstonejs/core | 5.29.5 | MIT | Open Health Imaging Foundation (OHIF) | 医学影像渲染内核 |
| @cornerstonejs/dicom-image-loader | 5.29.5 | MIT | OHIF | DICOM 解码与加载 |
| @cornerstonejs/metadata | 5.29.5 | MIT | OHIF | DICOM 元数据 |
| three | 0.171.0 | MIT | three.js authors（mrdoob 及贡献者） | 三维网格渲染 |
| xlsx（SheetJS Community Edition） | 0.18.5 | Apache-2.0 | SheetJS LLC | Excel 读写、旧系统数据导入 |
| pdfjs-dist（PDF.js） | 4.10.38 | Apache-2.0 | Mozilla 及 PDF.js 贡献者 | 可复制文字 PDF 的本地正文提取与页面渲染 |
| tesseract.js | 6.0.1 | Apache-2.0 | Tesseract.js 贡献者 | 扫描版同意书的本地 OCR |
| @tesseract.js-data/chi_sim | 1.0.0（模型 4.0.0） | Apache-2.0 | Tesseract OCR 项目及语言数据贡献者 | 简体中文识别模型 |
| dayjs | 1.11.23 | MIT | iamkun | 日期时间处理 |
| fflate | 0.8.4 | MIT | Arjun Barrett | ZIP / 压缩流处理 |
| lucide-react | 0.468.0 | ISC | Lucide Contributors | 图标库 |
| pptxgenjs | 4.0.1 | MIT | Brent Ely 及贡献者 | 本地生成病例演讲 PPTX 文件 |

## 二、构建与开发依赖（不进入运行时代码）

| 组件 | 版本 | 许可证 |
| --- | --- | --- |
| vite | 6.4.6 | MIT |
| @vitejs/plugin-react | 4.7.0 | MIT |
| typescript | 5.9.3 | Apache-2.0 |
| vitest | 2.1.9 | MIT |
| fake-indexeddb | 6.2.9 | Apache-2.0 |
| electron | 33.4.11 | MIT |
| electron-builder | 25.1.8 | MIT |
| @types/node · @types/react · @types/react-dom · @types/react-grid-layout · @types/three | 与依赖同版本 | MIT |

## 三、桌面端运行时的第三方组件

Windows 安装包由 Electron 打包，安装包内自带：

- Chromium（BSD 3-Clause 及若干附加许可证）
- Node.js（MIT 及若干附加许可证）
- 其它随 Electron 分发的第三方库

其许可证文件随包位于 Electron 资源目录（`LICENSE`、`LICENSES.chromium.html`），分发时请勿删除或修改。

## 四、Apache-2.0 组件 NOTICE 声明

### Dexie.js

```
Dexie.js

Copyright (c) 2014-2017 David Fahlander

Licensed under the Apache License, Version 2.0 (the "License");
you may not use this file except in compliance with the License.
You may obtain a copy of the License at

    http://www.apache.org/licenses/LICENSE-2.0

Unless required by applicable law or agreed to in writing, software
distributed under the License is distributed on an "AS IS" BASIS,
WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
See the License for the specific language governing permissions and
limitations under the License.
```

### SheetJS (xlsx)

```
Copyright (C) 2012-present SheetJS LLC

Licensed under the Apache License, Version 2.0 (the "License");
you may not use this file except in compliance with the License.
You may obtain a copy of the License at

    http://www.apache.org/licenses/LICENSE-2.0
```

### PDF.js

PDF.js 由 Mozilla 及贡献者以 Apache License 2.0 发布，版权与完整许可声明见 `node_modules/pdfjs-dist/LICENSE`。

### Tesseract.js / 中文语言数据

Tesseract.js、tesseract.js-core 与简体中文 traineddata 按 Apache License 2.0 分发；完整版权和许可见各依赖 `LICENSE` 文件，OCR Worker、WASM 与语言模型同时随 `public/ocr` 本地资源保留。

### TypeScript / fake-indexeddb

分别由 Microsoft Corporation 与 Jeremy Stucki 以 Apache-2.0 发布，许可证全文见各自 `LICENSE` 文件。

## 五、合规提示

- 开源许可证不等于医疗器械注册或诊断适用性；影像阅片、牙周图表等功能如需用于临床诊断，应另行完成适用性验证与合规评估。
- 本项目自身以 [MIT](LICENSE) 许可发布，可自由使用、修改与再分发，但需保留版权与许可声明。
