# 口腔临床工作台（Clinic Workstation）

面向口腔门诊的临床协作工作台：患者、预约、就诊、病历与牙周、影像资料、收费结算、会员、技加工、库房与运营分析一体化，**本地优先（Local-First）存储**，可脱离服务器在单机 / 局域网直接使用，也可用 Electron 打包为 Windows 桌面安装版。
现在属于初步开发，功能多有不对后续上传会有完善，可后年后再次使用

- 前端：React 18 + TypeScript + Vite 6
- 数据：Dexie（IndexedDB）本地数据库，DICOM / 三维影像基于 cornerstone、three.js
- 文档识别：PDF.js 提取文字层，tesseract.js 本地 OCR（扫描件 / 票据 / 价目表，离线运行）
- 桌面端：Electron 33 + electron-builder（NSIS 安装包）
- 测试：Vitest（78 个测试文件 / 589 项用例）

## 功能模块

| 模块 | 说明 |
| --- | --- |
| 今日工作台 | 当日预约、就诊、病历、回访、收费六项统计与列表，卡片可带筛选条件直达对应页面 |
| 排班与预约看板 | 医生排班、椅位看板、预约登记 / 改约 / 取消、状态流转 |
| 患者与就诊 | 患者档案与标签、就诊记录、欠费视图，患者 → 就诊 → 应收单 → 财务流水全链路关联 |
| 病历与检查 | 按就诊类型配置字段规则、模板与常用语、口腔检查、牙周检查（牙位图表与历史对比） |
| 影像与报告 | 影像 / 三维模型管理（DICOM 系列与 MPR、口扫 STL 多视角预览）、报告版本、口腔检查、案例展示 |
| 知情同意书 | 同意书模板库与导入、按患者 / 术式生成文档、PDF 文字提取与扫描件 OCR 建档 |
| 收费与结算 | 划价收费弹窗、2026 版官方价目与计价选项（加收 / 减收 / 扩展）、组合支付、部分收款与欠费、退费冲正、优惠券、收费项目管理 |
| 随访 | 随访计划、随访类型与规则配置、随访执行记录、逾期提醒，工作台今日随访联动 |
| 会员 | 会员卡、储值、积分、等级权益与适用范围、充值与余额 / 积分组合支付，逐笔流水留痕；家庭关系与家庭共享 |
| 技加工 | 加工厂档案与价目表（支持 OCR 识别报价单）、加工项目管理、加工单流转、任务统计、成本分析、加工对账 |
| 库房 | 材料基础数据库、库存台账、批次效期、出入库流水、扫码出入库、库存识别导入 |
| 消毒管理 | 消毒器械与设备台账、清洗 / 灭菌 / 放行记录、包装与批次追溯、质量检查与附件留存 |
| 运营分析 | 运营概览与可拖拽排版、年度经营、常规运营、线上渠道（高德 / 抖音 / 美团）、绩效、财务与税务分析、运营支出、指标口径，图表全部基于本地真实数据 |
| AI 辅助 | 本地优先的 AI 助手与偏好设置：病历辅助书写、智能建议与学习记录、界面主题生成，模型配置仅保存在本地 |
| 设置 | 诊所信息、人事与员工权限、收费项目、病历 / 知情同意模板、标签、模块与集成数据源、数据备份与迁移、安全审计 |

## 快速开始

环境要求：Node.js ≥ 20（推荐 22 / 24）、npm ≥ 10。

```bash
npm install       # 安装依赖
npm run dev       # 启动开发服务器 http://localhost:5180
npm test          # 运行单元测试
npm run build     # TypeScript 类型检查 + 生产构建（输出 dist/）
npm run preview   # 预览生产构建
```

桌面端：

```bash
npm run desktop   # 以 Electron 载入界面（开发调试）
npm run dist:win  # 构建 Windows 安装包（输出 release/ClinicWorkstation-Setup-*.exe）
```

## 目录结构

```
src/
  components/   通用组件（布局、弹窗、牙位图、图表、收费 / 划价等）
  pages/        各业务页面（今日工作台、预约、患者、病历、库房、运营、设置…）
  services/     业务服务层：增删改查、事务、审计、统计口径、导入导出
  domain/       领域模型与规则（类型定义、牙位与牙周计算、收费项目、标签…）
  data/         Dexie 数据库定义、版本迁移、种子数据
  styles/       全局样式与页面样式
public/ocr/     本地 OCR 运行时（tesseract worker / wasm / 简体中文模型），离线可用
electron/       桌面端主进程与预加载脚本
build/          打包资源（图标）
```

## 数据与备份

- 数据默认保存在浏览器 / 桌面端的本地 IndexedDB 中，不依赖远程服务；桌面版的用户数据目录固定为 `%APPDATA%\ClinicWorkstation`，升级或重装不会丢失。
- 设置 → 数据管理提供全量备份（导出为备份文件并下载）、恢复、迁移 JSON 以及旧门诊系统 Excel 数据导入；导入前会先做完整备份，重复数据自动跳过。
- 备份覆盖全部业务表与会员相关新表，统计口径统一排除已删除 / 已取消 / 已作废记录。

## 文档

- [口腔SaaS工作台产品需求文档.md](口腔SaaS工作台产品需求文档.md)
- 内部建设方案与竞品调研文档不随公开仓库发布，仅保留在门诊本地。

## 第三方开源组件

本项目**没有复制或改造任何其它开源项目的源码**，业务代码为原创，仅通过 npm 依赖的方式使用下列开源库；全部依赖均为 MIT / ISC / Apache-2.0 / BSD 等宽松许可证，**不含 GPL / AGPL 等强传染性许可**。

运行时依赖（会随应用一起打包）：

| 组件 | 版本 | 许可证 | 用途 |
| --- | --- | --- | --- |
| react / react-dom | 18.3.1 | MIT | 界面框架 |
| react-router-dom | 6.30.x | MIT | 前端路由 |
| dexie / dexie-react-hooks | 4.4.x / 1.1.7 | Apache-2.0 | 本地 IndexedDB 数据库 |
| @cornerstonejs/core · dicom-image-loader · metadata | 5.29.5 | MIT | DICOM 影像解析与阅片 |
| three | 0.171.0 | MIT | STL / PLY / OBJ / glTF 三维预览 |
| xlsx（SheetJS CE） | 0.18.5 | Apache-2.0 | Excel 导入导出、旧系统数据导入 |
| dayjs | 1.11.x | MIT | 日期处理 |
| fflate | 0.8.x | MIT | ZIP 压缩包解析 |
| lucide-react | 0.468.0 | ISC | 图标 |
| react-grid-layout | 1.5.x | MIT | 运营面板画布排版 |
| pdfjs-dist（PDF.js） | 4.10.38 | Apache-2.0 | PDF 文字层提取与页面渲染 |
| tesseract.js / @tesseract.js-data/chi_sim | 6.0.1 / 1.0.0 | Apache-2.0 | 本地 OCR 与简体中文识别模型 |
| @noble/hashes | 2.0.1 | MIT | 哈希计算（备份校验等） |
| @zip.js/zip.js | 2.27.0 | BSD-3-Clause | 分卷 / 大文件压缩包读写 |
| xmlbuilder2 | 3.1.1 | MIT | XML 导出（电子文书） |

构建与开发依赖（不进入运行时代码）：Vite（MIT）、TypeScript（Apache-2.0）、Vitest（MIT）、Electron 与 electron-builder（MIT）、fake-indexeddb（Apache-2.0）、@vitejs/plugin-react（MIT）及 `@types/*`（MIT）。

- Apache-2.0 组件（Dexie、SheetJS xlsx、PDF.js、tesseract.js 及中文模型、TypeScript、fake-indexeddb）需保留其版权与 NOTICE 声明，完整清单与声明原文见 [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md)。
- 分发 Windows 安装包时，Electron 自带的 Chromium、Node.js 及其第三方许可证文件（`LICENSE`、`LICENSES.chromium.html`）随包内 resources 一并分发，请勿删除。
- 各依赖的许可证全文位于 `node_modules/<包名>/LICENSE`。

## 安全与合规提示

本项目用于门诊内部业务管理，涉及患者个人信息与诊疗记录，请自行落实：

1. 部署环境的数据加密、访问控制与操作审计（系统内置审计日志）；
2. 按当地法规完成患者信息保护、医疗记录留存与备份责任；
3. 对外共享影像 / 报告前，确认已获得患者授权。
4. 系统为本地单机工具，**提供员工角色权限（管理员 / 医生 / 前台等）与操作审计，但不含登录认证与会话管理**，仅应在受控终端上使用；请勿将开发预览端口暴露到公共网络（`npm run dev` 默认只监听 127.0.0.1，需要局域网访问时使用 `npm run dev:lan` 并自行承担风险）。
5. 备份文件包含明文病历与原始影像，导出后请使用加密备份（导出时设置口令）并存放于受控位置；本系统不提供数据加密存储、留存期限与不可篡改审计能力。

## 医疗用途免责声明

本项目是门诊内部管理与资料整理工具，**不是医疗器械**，未经任何药品监督管理部门的注册或备案，不得作为疾病诊断、治疗决策的唯一依据。影像阅片、牙周图表、检验数值等功能仅供资料归档与沟通参考；如需用于临床诊断，应由具备资质的机构与人员按医疗器械相关法规完成验证与合规评估。

## 许可证

[MIT](LICENSE)
