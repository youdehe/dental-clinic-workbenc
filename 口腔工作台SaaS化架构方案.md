# 口腔工作台 SaaS 化总体架构与实施方案

| 项目 | 内容 |
| --- | --- |
| 文档版本 | v1.0（待评审） |
| 日期 | 2026-12-14 |
| 代码基线 | `main` @ `8d18edd`（2026-12-14） |
| 文档性质 | 架构与技术方案；**本阶段不修改仓库代码** |
| 目标 | 在复用现有页面与业务逻辑的前提下，演进为多租户、有账号权限、云端数据、可上线的口腔门诊 SaaS |

---

## 0. 结论摘要

### 0.1 推荐路线

| 决策项 | 结论 | 一句话理由 |
| --- | --- | --- |
| 是否重写前端 | **不重写** | 31 个业务页面、约 1.5 万行页面代码、148 个测试用例是最大资产；重写会把风险集中在最不该冒险的临床交互上 |
| 前端数据模式 | 保留 Dexie，但降级为**本地读镜像 + 离线队列** | 页面依赖 `useLiveQuery` 的响应式查询，保留 Dexie 可不改页面；写操作改为服务端命令 |
| 后端技术 | **NestJS 11 + Fastify 5 + Prisma 6 + PostgreSQL 16** | 与前端同为 TypeScript，可共享领域类型；Nest 的模块边界适合按业务域拆分；PostgreSQL 适合强关系、资金台账与报表 SQL |
| 多租户模型 | **共享库共享 schema + `tenant_id` + PostgreSQL RLS** | 单店/中小连锁成本最低；RLS 作为第二道隔离，避免应用层漏写 `where` 即越权；大客户可单独实例 |
| 认证 | 自建 OIDC 风格认证：Argon2id + 短时 JWT + 轮换 Refresh + TOTP MFA | 不引入 Keycloak 的运维成本，但保留 OIDC 接口，后续可平滑替换为 IDaaS/Keycloak |
| 权限 | **权限码 + 数据范围（本人/门店/租户）**，服务端强制 | 现有 5 个角色是"岗位"，不是权限；SaaS 必须能自定义角色并按门店授权 |
| 审计 | 追加写 + 每租户哈希链 + 每日锚定对象存储 | 现有审计与业务同库可被同机用户修改，不满足医疗审计要求 |
| 同步 | **在线优先**；资金、库存、签署类操作禁止离线 | 离线收款会产生重复扣款/超收；离线库存会产生超卖；这两类必须服务端事务 |
| 迁移 | 复用现有加密备份格式升级为 **迁移包 v2**，staging 导入 + 全量对账 + 灰度切换 | 现有 `createBackup` 已包含 47 张表、Blob、SHA-256 与 AES-GCM，改造成本最低 |
| 首批上线 | 平台地基、患者、排班预约、就诊病历、收费应收、今日工作台/基础报表、迁移与备份 | 覆盖"建档→预约→接诊→病历→收费"主链路，能独立营业 |

### 0.2 关键数字

- 现有：**47 张 Dexie 表**、schema 到 **v20**、**31 个页面文件 / 15,394 行**、**24 个测试文件 / 148 个用例**、**60+ 个 service 文件**。
- 网络现状：`src` 内 **0 处** `fetch` / `axios` / `WebSocket`，确认当前完全无服务端。
- 复用预期：页面与交互约 **70%** 可保留，纯领域计算约 **90%** 可平移，数据访问与身份相关约 **30%** 需改造。
- 实施：**7 个里程碑（M0–M6），约 60–74 人周**（不含等保测评、法务与硬件采购）。

---

## 1. 现状评估

### 1.1 技术栈与运行基线（以仓库实测为准）

| 类别 | 现状 | 证据 |
| --- | --- | --- |
| 前端框架 | React 18.3.1 + React DOM 18.3.1 | [package.json](package.json) |
| 语言/构建 | TypeScript 5.7.2、Vite 6.0.5、`tsc -b --force && vite build` | `package.json`、[vite.config.ts](vite.config.ts) |
| 路由 | react-router-dom 6.28.1，`BrowserRouter`，全部路由集中在 `App.tsx` | [App.tsx](src/App.tsx#L65-L126) |
| 本地数据库 | Dexie 4.0.11 + dexie-react-hooks 1.1.7，库名 `clinic-workstation-local`，schema v1–v20 | [db.ts](src/data/db.ts#L108-L229) |
| 影像/三维 | @cornerstonejs/core 5.29.5、dicom-image-loader 5.29.5、three 0.171.0 | `package.json` |
| 文件/表格 | fflate 0.8.2（ZIP）、xlsx 0.18.5（SheetJS CE） | `package.json` |
| 桌面端 | Electron 33.4.11 + electron-builder 25.1.8，NSIS x64，`clinic://local` 自定义协议 | [main.cjs](electron/main.cjs) |
| 测试 | Vitest 2.1.8 + fake-indexeddb 6.2.9；实测 **24 个测试文件、148 个用例**（README 写 23/145，已过期） | `src/**/*.test.ts` |
| CI | GitHub Actions，`windows-latest`；因仓库为 **SHA-256 对象格式**，需手动 `git init --object-format=sha256` 检出 | [.github/workflows/ci.yml](.github/workflows/ci.yml) |
| 代码质量工具 | **无 ESLint、无 Prettier、无 E2E**；TypeScript `strict: true` | `tsconfig.json`、`package.json` |
| 服务端 | **不存在**；无 API、无数据库服务、无对象存储、无消息队列 | 全仓库检索 `fetch/axios/WebSocket` 为 0 |

### 1.2 模块清单与复用判断

| 业务域 | 主要页面/组件 | 主要 service | 关键表 | 复用判断 |
| --- | --- | --- | --- | --- |
| 今日工作台 | `TodayPage` | 多服务聚合 | 多表只读 | 页面可直接保留，查询改服务端聚合接口 |
| 排班 | `SchedulePage` | `scheduleService` | `doctorSchedules` | 逻辑简单，补权限与并发即可 |
| 预约看板 | `AppointmentsPage`、`AppointmentDrawer` | `appointmentBoardService`、`appointmentStatusService` | `encounters` | 页面保留；`encounters` 现在同时承载预约与就诊，SaaS 需明确资源边界 |
| 患者 | `PatientsPage`、`PatientDetailPage`、`PatientFormModal` | `patientService`、`patientTagService` | `patients`、`patientTags` | 页面保留；查重、合并、PII 加密需服务端实现 |
| 就诊与病历 | `EncountersPage`、`EncounterFormModal`、`ConsultationPanel` | `consultationService`、`recordSettingsService` | `encounters`、`consultations` | 页面保留；病历修订历史与签署需新增 |
| 口腔检查 | `OralExamPanel`、`OralToothChart` | `oralExamService` | `oralExams` | 纯前端交互强，可原样保留 |
| 牙周 | `PerioPage`、`PerioChart`、`PerioProbeEntry` | `perioService`、`domain/perio.ts` | `exams`、`examVersions`、`teeth`、`sites` | **复用价值最高**：版本化与 CAL 计算已成熟，只需补租户字段与权限 |
| 影像 | `AssetsPage`、`DicomSeriesViewer`、`ScanModelViewer` | `assetService`、`imagingGalleryService`、`scanArchiveService` | `assets`、`fileBlobs` | 页面保留；Blob 换对象存储，上传改预签名分片 |
| 报告 | `ReportsPage`、`ReportDetailPage` | `reportService` | `reports`、`reportVersions` | 状态机可保留；补 PDF、电子签名、患者端访问令牌 |
| 随访 | `FollowUpsPage`、`FollowUpPanel` | `followUpService` | `followUps` | 逻辑简单，可直接平移 |
| 收费结算 | `CheckoutPage`、`ChargeManagementPanel`、`TreatmentPricingModal` | `checkoutService`、`financeService`、`chargeCatalogService` | `receivables`、`financeTransactions`、`charge*` | 金额分摊算法可复用；**价格与总额必须服务端重算** |
| 会员 | `MembersPage`、`MemberOperations` | `membershipService`、`memberWalletService` | `memberships`、`memberAccounts`、`memberLedger`、`memberSettlements` | 台账设计良好；需补支付合规、并发与对账 |
| 技加工 | `LabOrdersPage`、`LabFactoriesPage`、`LabAnalyticsPages` | `labService`、`labCostService`、`labTaskStatsService` | `labOrders`、`labProgressEvents`、`labFactories` | 状态机可平移；明细 JSON 建议规范化 |
| 库房 | `InventoryPage`、`MaterialCatalogPage` | `inventoryService`、`inventoryScanService`、`materialCatalogService` | `inventoryItems`、`inventoryBatches`、`inventoryMovements`、`materialCatalog` | 页面保留；库存扣减必须服务端行锁 |
| 运营分析 | `AnalyticsPage`、`FinancePage`、`ExpensesPage`、`PerformancePage`、`OnlineOperationsPage` | `financeReportService`、`operationsInsightService`、`annualOperationsService`、`performanceService` | 多表聚合 | 口径函数可复用；SaaS 应改为服务端聚合 + 结果缓存 |
| 设置 | `ManagementPages`、`RecordSettingsPage`、`ChargeItemsPage`、`IntegrationsPage` | `clinicService`、`recordSettingsService`、`backupService` | `clinics`、`users`、字典表 | 页面保留；新增租户/门店/角色/审计/订阅管理 |
| 数据管理 | `DataPage` | `backupService`、`importService`、`legacyClinicImportService` | 全部 | 备份恢复逻辑可复用为迁移工具内核 |

### 1.3 数据模型要点

**统一基类**（[types.ts](src/domain/types.ts#L21-L35)）：

```ts
interface BaseEntity {
  id: string;
  tenantId: string;
  clinicId: string;
  createdAt: string;
  updatedAt: string;
  deletedAt?: string | null;
  syncVersion: number;
  sourceKey?: string;   // 旧系统幂等键
  sourceHash?: string;  // 旧系统行指纹
}
```

**47 张表按性质分组**：

| 分组 | 表 | 设计要点 |
| --- | --- | --- |
| 主数据 | `clinics`、`users`、`patients`、`patientTags` | `chartNo` 未建唯一索引，仅在 service 层查重；用户无密码字段 |
| 就诊与临床 | `encounters`、`consultations`、`oralExams`、`exams`、`examVersions`、`teeth`、`sites` | 牙周采用"检查→版本→牙位→位点"四层；确认后修订生成新版本 |
| 资料与报告 | `assets`、`fileBlobs`、`reports`、`reportVersions` | 文件元数据与 Blob 分离，SHA-256 去重；报告版本引用检查版本 |
| 资金 | `receivables`、`financeTransactions`、`memberAccounts`、`memberLedger`、`memberSettlements`、`memberships` | 金额统一整数分；会员台账不可覆盖；结算批次有 `idempotencyKey` |
| 物资与技加工 | `inventoryItems`、`inventoryBatches`、`inventoryMovements`、`materialCatalog`、`labOrders`、`labProgressEvents`、`labFactories`、`labFactoryPrices` | 库存流水与加工进度事件均为追加写；批次支持效期 |
| 字典与内容 | `treatmentItems`、`chargeCategories`、`chargePackages`、`chargeMethods`、`doctorSchedules`、`recordTemplates`、`recordTemplateTypes`、`recordPhrases`、`recordPhraseDirectories`、`consentTemplates` | 门诊级配置，随租户隔离 |
| 系统 | `auditEvents`、`outbox`、`meta` 以及 `onlinePlatformProfiles`、`onlineWorkItems` | `outbox` 只写不消费；`auditEvents` 与业务同库可改 |

**已具备的 SaaS 友好设计**：

1. 绝大多数表已有 `tenantId` / `clinicId`，概念模型正确，只缺服务端隔离。
2. 牙周与报告天然版本化，适合"追加版本、不合并"的同步策略。
3. 会员台账、库存流水、加工进度事件、财务流水均为追加写或作废保留，符合审计要求。
4. 金额全部用整数分（`amountFen`、`unitPriceFen`），避免浮点误差。
5. 已预留 `sourceKey` / `sourceHash`，旧系统导入幂等思路可直接复用到云端迁移。
6. 备份已实现 SHA-256 校验 + AES-GCM 加密 + 47 表清单，是迁移包的现成基础。

**关键缺口**：

- `ToothRecord`、`SiteRecord` **没有** `tenantId` / `clinicId`（见 [types.ts](src/domain/types.ts#L315-L350)），无法直接做行级隔离。
- `FileBlob` 只有 `id/blob/fileName/sha256/createdAt`，无租户、无对象键、无加密标识。
- `AppMeta` 以 `key` 为主键，多租户共库会冲突。
- `auditEvents`、`outbox` 与业务同库，任何本机用户可改；审计不满足不可篡改。
- `outbox` 由 `queueUpsert` 写入（[repository.ts](src/services/repository.ts#L52-L69)），但**没有任何消费者**，没有推送、重试、死信。
- `TENANT_ID = 'local-tenant'`、`CLINIC_ID = 'local-clinic'` 是编译期常量（[db.ts](src/data/db.ts#L231-L235)），所有 `baseFields()` 都写死。

### 1.4 可复用 / 需改造 / 需重写

| 层级 | 结论 | 说明 |
| --- | --- | --- |
| 页面与组件 | **复用（约 70%）** | 31 个页面保留；`PerioChart`、`OralToothChart`、`DicomSeriesViewer`、`charts.tsx` 等交互组件基本不动 |
| 领域纯函数 | **复用（约 90%）** | `domain/perio.ts`、`toothHistory.ts`、`treatmentCatalog.ts`、`checkoutService` 的金额分摊、`financeReportService` 的口径计算可抽到共享包 |
| 业务 service | **改造（约 60% 保留）** | 校验规则保留；数据访问从 Dexie 事务改为服务端命令；权限从 `user.role` 改为权限码 |
| 数据访问 | **重写** | `db.transaction(...)` 全部要换成 HTTP 命令 + 本地镜像写入；`outbox` 需要真正实现 |
| 身份与会话 | **重写** | `localStorage` 切换用户 → 登录、Token、门店选择、权限集 |
| 文件存储 | **改造** | `fileBlobs` → 对象存储预签名上传；本地仅缓存缩略图 |
| 审计 | **改造** | 保留 `recordAudit` 调用点，实现改为服务端追加写 + 哈希链 |
| 桌面壳 | **改造** | 当前 `clinic://local` 加载本地 `dist`，改为加载云端 HTTPS + 本地缓存；CSP 需放行 API 域 |
| 测试 | **复用 + 扩充** | 148 个单测保留；新增 API 集成测试、租户隔离测试、E2E |

### 1.5 上线阻塞缺口（按优先级）

| 编号 | 缺口 | 影响 | 优先级 |
| --- | --- | --- | --- |
| G01 | 无登录、无密码、无会话 | 任何人打开即拥有全部数据；医疗数据不可上线 | P0 |
| G02 | 无服务端 API 与数据库 | 无法多端、无法集中备份、无法审计 | P0 |
| G03 | `tenantId`/`clinicId` 写死 | 无法多租户、无法多门店 | P0 |
| G04 | 影像存 IndexedDB | 浏览器清缓存即丢失；2 GB 单文件无法可靠备份 | P0 |
| G05 | 无服务端备份/恢复 | 单机磁盘损坏即全部丢失 | P0 |
| G06 | 审计可被本机修改 | 不满足医疗审计与纠纷举证 | P0 |
| G07 | 无权限中间件 | 列表/详情/导出接口无统一鉴权 | P0 |
| G08 | 无同步/冲突处理 | 多终端会互相覆盖 | P1 |
| G09 | 无打印/PDF | 病历、报告、知情同意书无法正式交付 | P1 |
| G10 | 无监控/告警/日志 | 线上故障不可发现 | P1 |
| G11 | 无 E2E、无 ESLint | 回归靠手工，重构风险高 | P1 |
| G12 | Electron 33 / Node 20 已过维护期 | 安全补丁缺失 | P1 |

### 1.6 迁移前必须清理的硬编码与技术债

| 位置 | 问题 | 处理建议 |
| --- | --- | --- |
| [db.ts L231-L235](src/data/db.ts#L231-L235) | `TENANT_ID` / `CLINIC_ID` 常量 | 改为运行时 `scope`（登录后由会话设置），服务端以 Token 为准，前端仅为展示 |
| [repository.ts L22-L32](src/services/repository.ts#L22-L32) | `baseFields()` 写死租户/门店 | 从 `currentScope` 读取；服务端忽略客户端传入的 `tenantId` |
| [session.tsx L19](src/services/session.tsx#L19) | `local.currentUserId` + 无密码切换 | 改为 `/auth/login` + `/me`；本地只缓存只读用户资料 |
| [audit.ts L37](src/services/audit.ts#L37) | 审计直接 `db.auditEvents.add` | 改为调用服务端 `POST /audit-events` 或随业务命令由服务端写入 |
| [db.ts L177/L189、L181/L195、L185/L199](src/data/db.ts#L177-L199) | v13、v14、v15 各声明两次 | Dexie 会合并同版本号 schema，但注释与语义已错位；整理为唯一版本号并补真实升级测试 |
| [backupService.ts L134](src/services/backupService.ts#L134) | `appVersion: '0.1.0'` 写死，`package.json` 为 0.1.1 | 迁移包改用构建时注入的版本号 |
| [main.cjs L610-L623](electron/main.cjs#L610-L623) | CSP `connect-src 'self' clinic: data: blob:` | 上云后必须加入 API 域与对象存储域，否则桌面端请求被拦截 |
| [main.cjs L17](electron/main.cjs#L17) | `DEFAULT_SOURCE_DIR = 'H:\\口腔门诊小程序\\诊所工作台'` | SaaS 版删除"本机构建"逻辑，改用 electron-updater |
| [App.tsx L6-L35](src/App.tsx#L6-L35) | 所有页面静态导入 | 按模块 `React.lazy` + Suspense，降低首屏体积 |
| [README.md L33/L103](README.md#L33-L103) | 文档写 127.0.0.1 与 `dev:lan`，实际 `--host 0.0.0.0` 且无 `dev:lan` | 统一为 `0.0.0.0:5180` 并补充安全说明 |
| [main.tsx L12](src/main.tsx#L12) | 首次启动写入 4 个种子员工 | 上云前清空；迁移时映射为真实账号，不迁移演示员工 |
| [repository.ts L52-L69](src/services/repository.ts#L52-L69) | `outbox` 只写不消费 | 实现同步引擎或删除；SaaS 版必须实现重试、死信、可见状态 |
| `package.json` | `xlsx@0.18.5`（npm 上已停更，存在历史安全公告） | 改用 `exceljs@4.4.x`，或从 SheetJS 官方源锁定 ≥0.20.x |
| `package.json` | Electron 33 / Node 20 已过维护期 | 基线升级到 Node 22/24 LTS + 当前受支持 Electron 大版本 |

---

## 2. 目标架构

### 2.1 架构原则

1. **契约优先**：先定 OpenAPI 与共享领域类型，再写前后端；禁止页面直接拼 SQL/URL。
2. **服务端权威**：租户、门店、价格、库存、余额、权限、时间戳一律服务端计算或校验，客户端值只作为输入。
3. **默认拒绝**：没有显式权限码与数据范围，一律 403；跨租户统一返回 404，避免枚举。
4. **最小权限 + 字段级脱敏**：手机号、证件号、欠费、绩效按权限返回或掩码。
5. **渐进式离线**：只有"可冲突、可人工核对"的数据允许离线；资金与库存不离线。
6. **可回滚**：每次结构变更采用 expand/contract；迁移期间本地库只读保留。
7. **不引入不必要的分布式复杂度**：首批为模块化单体，不做微服务；按域拆模块，后续按压力拆分。

### 2.2 总体拓扑

```text
┌────────────────────────────────────────────────────────────────────┐
│ 客户端                                                             │
│  Web (React 18 + Vite 6 + Dexie 读镜像)                            │
│  Desktop (Electron 壳，加载云端 HTTPS + 本地缓存/离线队列)          │
│  患者端小程序（二期，仅报告/随访，不直接访问数据库）                 │
└───────────────┬────────────────────────────────────────────────────┘
                │ HTTPS / TLS1.2+（JSON + 预签名直传）
        ┌───────▼────────┐
        │ WAF / CDN / LB │  限流、Bot 防护、静态资源
        └───────┬────────┘
        ┌───────▼─────────────────────────────────────────┐
        │ API（NestJS 11 + Fastify 5，模块化单体）          │
        │ 认证 → 租户上下文 → 权限守卫 → 幂等 → 业务服务    │
        │ 读写 PostgreSQL；发布 BullMQ 异步任务             │
        └───┬───────────────┬───────────────┬─────────────┘
            │               │               │
   ┌────────▼──────┐ ┌──────▼──────┐ ┌──────▼──────────────┐
   │ PostgreSQL 16 │ │ Redis 7     │ │ 对象存储 S3/OSS      │
   │ 业务 + RLS    │ │ 会话/限流/  │ │ 影像/模型/PDF/备份   │
   │ 审计分区      │ │ BullMQ 队列 │ │ SSE-KMS + 版本控制   │
   └────────┬──────┘ └──────┬──────┘ └──────────┬──────────┘
            │               │                   │
   ┌────────▼───────────────▼───────────────────▼──────────┐
   │ 异步 Worker：缩略图、DICOM 元数据、PDF、导入、导出、   │
   │ 备份、短信/通知、审计锚定、对账                       │
   └───────────────────────────────────────────────────────┘
            │
   ┌────────▼──────────────────────────────────────────────┐
   │ 可观测性：OpenTelemetry + Prometheus + 日志 + Sentry   │
   │ 运维：K8s（ACK/TKE）或 Docker Compose（单店私有化）     │
   └───────────────────────────────────────────────────────┘
```

### 2.3 技术选型与理由

> 版本为 2026-12 基线建议；落地时以官方兼容矩阵为准，并用 lockfile 锁定补丁版本。

| 层 | 建议选型 | 版本基线 | 理由 | 备选与取舍 |
| --- | --- | --- | --- | --- |
| Web 框架 | React | 18.3.1（保留） | 页面与生态已稳定，升级 React 19 收益低、风险高 | React 19 可在 M6 后单独评估 |
| 构建 | Vite | 6.0.5（保留，必要时升 7） | 现有配置可跑；升级需验证 cornerstone worker 与插件 | 不引入 Next.js：本项目是重交互工作台，不需要 SSR |
| 路由 | react-router-dom | 6.28.1（保留） | 现有路由集中，改造成本低 | 不迁移 TanStack Router |
| 服务端状态 | @tanstack/react-query | 5.x | 管理登录、权限、字典、审计、分析等非镜像数据；缓存/重试/失效清晰 | 临床读模型仍用 Dexie + `useLiveQuery` |
| 本地库 | Dexie | 4.0.11（保留） | 页面依赖 `useLiveQuery`；离线队列可复用 | 不换 SQLite/WASM，避免大改 |
| 校验 | zod + nestjs-zod | 3.24.x / 4.x | 前后端共享 schema，减少字段漂移 | 不用 class-validator 重复定义 |
| 后端框架 | NestJS + Fastify | 11.x / 5.x | TypeScript 同栈、模块边界清晰、Guards/Interceptors 适合租户与权限 | Java/Go 性能更好但团队与类型共享成本高；首批无必要 |
| ORM | Prisma | 6.x | 迁移、类型生成、事务体验好；RLS 用原生 SQL 补足 | Drizzle 更贴近 SQL，但迁移与生态弱于 Prisma |
| 数据库 | PostgreSQL | 16.x | 强关系、事务、JSONB、RLS、分区、窗口函数、`pg_trgm` | MySQL 8 缺 RLS；MongoDB 不适合资金台账 |
| 缓存/队列 | Redis + BullMQ | 7.2+ / 5.x | 会话、限流、验证码、异步任务一站式 | 不引入 Kafka：首批吞吐不需要 |
| 对象存储 | S3 兼容（阿里云 OSS / 腾讯云 COS / MinIO） | 当前 GA | 预签名直传、分片、生命周期、版本控制、WORM | 不把 Blob 存 PostgreSQL：备份与内存成本高 |
| 认证 | 自建（Argon2id + JWT + Refresh 轮换 + TOTP） | argon2 0.41.x、@nestjs/jwt 11 | 需求明确、无 SSO 刚需；保留 OIDC 接口 | Keycloak 运维重；IDaaS 可按客户要求接入 |
| 授权 | 权限码 + 数据范围，Nest Guard 强制 | 自研轻量 | 比 CASL 更直观；权限矩阵可测试 | CASL 6 适合复杂 ABAC，可后续引入 |
| 审计 | PostgreSQL 分区 + 每租户哈希链 + OSS 对象锁 | 自研 | 满足追加写、可验证、可长期留存 | 不引入区块链：成本与收益不匹配 |
| PDF | 服务端 Chromium（Playwright）渲染 HTML 模板 | Playwright 1.4x | 与前端打印样式一致；可分页、加水印、签名 | wkhtmltopdf 已过时 |
| 影像 | 继续用 cornerstone 前端解码 | 5.29.5 | 现有组件可复用；DICOM 在线协议二期再做 | 不首批接 DICOMweb/PACS |
| 表格 | exceljs 替换 xlsx | 4.4.x | 规避停更依赖的安全风险 | 保留 CSV 自研解析 |
| 监控 | OpenTelemetry + Prometheus + Grafana + pino | 1.x / 9.x | 标准协议，前后端链路可追踪 | Sentry 可自建或用国内 APM |
| 部署 | Docker + K8s（ACK/TKE）；单店可 Compose | Docker 27 / K8s 1.30+ | 多租户弹性与灰度；单店低成本 | 不首批上 Service Mesh |
| CI/CD | GitHub Actions + Trivy + Prisma Migrate | 现有基线 | 已有 CI，可扩展；注意 SHA-256 仓库需手动检出 | 可迁 GitLab CI，但需重做检出逻辑 |

### 2.4 前端架构与改造

#### 2.4.1 核心策略：读本地、写服务端

页面不改查询方式，继续通过 Dexie 的 `useLiveQuery` 渲染；service 的写操作改为调用服务端命令，成功后把服务端返回的实体写回 Dexie。

```text
页面/组件
   │ useLiveQuery（不变）
   ▼
Dexie 本地镜像  ◀── sync pull（增量变更）
   ▲
   │ 写成功后回写
业务 service（保留校验与领域规则）
   │ command / query
   ▼
HTTP API（服务端权威）
```

好处：

- 31 个页面与 `dexie-react-hooks` 不用改；
- 服务端仍是唯一权威，解决多端覆盖；
- 离线场景只需实现 `outbox` 推送，不需要重写页面。

#### 2.4.2 新增前端模块

```text
src/
  auth/
    AuthProvider.tsx        # 登录态、刷新、登出
    permissions.ts          # 权限码常量与判断
    RequireAuth.tsx         # 路由守卫
    LoginPage.tsx
  data/
    scope.ts                # 当前 tenant/clinic/actor，替代常量
    mirror.ts               # 服务端实体写入 Dexie 的统一入口
    sync/
      syncEngine.ts         # push/pull、退避、死信
      outbox.ts             # 复用现有 outbox 表，补 clientMutationId/baseVersion
      conflict.ts           # 按实体处理冲突
  services/
    transport.ts            # fetch 封装：Token、错误码、幂等键、超时
    api/
      patientApi.ts         # 可选：按域拆分
  pages/
    LoginPage.tsx
    ClinicSelectPage.tsx
```

#### 2.4.3 运行时范围（替代常量）

```ts
// src/data/scope.ts
export interface RuntimeScope {
  tenantId: string;
  clinicId: string;
  userId: string;
  permissions: ReadonlySet<string>;
}

let scope: RuntimeScope | null = null;

export function setRuntimeScope(next: RuntimeScope | null) {
  scope = next;
}

export function requireScope(): RuntimeScope {
  if (!scope) throw new Error('SESSION_REQUIRED');
  return scope;
}
```

`baseFields()` 改为从 `requireScope()` 取 `tenantId` / `clinicId`；服务端对客户端传入值一律覆盖。

#### 2.4.4 会话改造

- `SessionProvider` 从 `/api/v1/me` 获取 `user`、`permissions`、`clinics`、`currentClinicId`。
- 保留 `canConfirmPerio`、`canSignReport`、`isAdmin` 三个布尔值，但改为由权限码派生，避免页面大改。
- 删除 `local.currentUserId` 作为身份依据；只在本地缓存只读展示信息。
- 新增 `/login`、`/select-clinic` 路由；未登录访问任何业务路由跳转登录。

#### 2.4.5 上传改造

`assetService.importClinicalAsset` 改为三步：

1. `POST /assets/presign` 获取 `assetId` 与预签名 URL；
2. 浏览器/Electron 直传对象存储（>100 MB 用分片，支持断点）；
3. `POST /assets/{id}/complete` 提交 ETag 与 SHA-256，服务端校验后置为 `READY`。

本地只保留缩略图与最近查看缓存；原图通过短时签名 URL 读取，cornerstone 解码逻辑不变。

#### 2.4.6 路由与性能

- 按业务域 `React.lazy` 拆包：`patients`、`billing`、`perio`、`imaging`、`analytics`、`management`。
- 影像与三维库（cornerstone/three）只在影像路由加载，避免主包过大。
- 增加全局请求超时、离线提示、同步状态条（复用现有顶栏"更新"位置，改为"同步状态"）。

### 2.5 后端架构

#### 2.5.1 模块划分

```text
server/src/
  main.ts
  app.module.ts
  common/
    auth/            # JWT Guard、CurrentUser
    tenant/          # AsyncLocalStorage 租户上下文、Prisma 事务包装
    rbac/            # @RequirePermission、数据范围
    idempotency/     # Idempotency-Key 拦截器
    errors/          # 统一错误码与过滤器
    audit/           # 审计写入与哈希链
    pagination/
  modules/
    auth/            # 登录、刷新、登出、MFA、密码
    tenant/          # 租户、门店、订阅
    user/            # 员工、角色、授权
    patient/
    scheduling/      # 排班、预约
    encounter/       # 就诊、病历、口腔检查
    perio/           # 牙周检查与版本
    asset/           # 预签名、完成、下载、缩略图
    report/          # 报告、签署、PDF、患者端令牌
    followup/
    billing/         # 划价、应收、收款、退费、日结
    member/          # 会员卡、储值、积分、结算
    inventory/
    lab/
    analytics/
    audit/
    sync/
    admin/           # 备份、导出、导入、运维
  jobs/              # BullMQ processors
  prisma/
    schema.prisma
    migrations/
```

#### 2.5.2 请求流水线

```text
TLS → WAF → Ingress → 限流 → JWT 校验 → 租户上下文
   → 权限守卫（权限码 + 数据范围）→ 幂等拦截器
   → Controller（DTO 校验）→ Service（业务规则 + 事务）
   → Prisma（SET LOCAL app.tenant_id + RLS）→ 审计（同事务追加）
   → 响应（requestId）
```

要点：

- **租户上下文**用 `AsyncLocalStorage`，禁止在 Service 里从 body 读 `tenantId`。
- **幂等**：所有 `POST` 支付、结算、充值、库存出库、报告签署必须带 `Idempotency-Key`；同键不同请求体返回 409。
- **审计同事务**：业务写成功但审计失败时整体回滚，避免"改了没留痕"。
- **错误统一**：复用现有 `BusinessError.code`，映射 HTTP 状态；跨租户返回 404。

#### 2.5.3 异步任务

| 任务 | 触发 | 说明 |
| --- | --- | --- |
| 图片缩略图 | 资源 `complete` 后 | 生成 256/1024 两档，原图不动 |
| DICOM 元数据 | 资源 `complete` 后 | 解析患者名、检查号、序列，仅用于检索，不作为诊断 |
| 报告 PDF | 签署/发布后 | Playwright 渲染，写入对象存储并记录 SHA-256 |
| 迁移导入 | 管理端 | 分片、可中断、进度可查 |
| 租户导出 | 管理端 | 生成加密 ZIP，24 小时后失效 |
| 备份 | 定时 | 逻辑备份 + 对象存储清单 |
| 审计锚定 | 每日 | 计算当日链尾哈希，写入 OSS 对象锁 |
| 通知 | 事件 | 短信/企业微信，二期 |

#### 2.5.4 新增依赖清单

```jsonc
// server/package.json（节选）
{
  "dependencies": {
    "@nestjs/common": "^11",
    "@nestjs/core": "^11",
    "@nestjs/platform-fastify": "^11",
    "@nestjs/jwt": "^11",
    "@nestjs/throttler": "^6",
    "@prisma/client": "^6",
    "argon2": "^0.41",
    "bullmq": "^5",
    "ioredis": "^5",
    "nestjs-zod": "^4",
    "zod": "^3.24",
    "pino": "^9",
    "pino-http": "^10",
    "@aws-sdk/client-s3": "^3",
    "@aws-sdk/s3-request-presigner": "^3",
    "dayjs": "^1.11"
  },
  "devDependencies": {
    "prisma": "^6",
    "@nestjs/testing": "^11",
    "supertest": "^7",
    "testcontainers": "^10",
    "typescript": "^5.7"
  }
}
```

前端新增：

```jsonc
{
  "@tanstack/react-query": "^5",
  "zod": "^3.24",
  "exceljs": "^4.4"
}
```

### 2.6 多租户与数据隔离

#### 2.6.1 模型层级

```text
Tenant（诊所集团/独立诊所）
  ├── Clinic（门店，1..n）
  │     ├── UserClinicRole（员工在某门店的角色与数据范围）
  │     ├── Patient（患者，归属门店）
  │     └── 业务数据（预约、病历、收费、库存…）
  ├── Role（租户自定义角色）
  └── Subscription（套餐、配额、到期）
```

- **租户**：计费、数据归属、合规边界。单店客户也可建一个租户。
- **门店**：数据范围与排班/椅位/库存的边界；患者默认归属建档门店，可授权跨店查看。
- **用户**：一个账号可属于多个门店，角色按门店授予；集团管理员拥有 `TENANT` 范围。

#### 2.6.2 隔离方案对比

| 方案 | 成本 | 隔离强度 | 迁移/运维 | 结论 |
| --- | --- | --- | --- | --- |
| 共享库共享 schema + `tenant_id` | 最低 | 中（依赖 RLS + 应用校验） | 最简单 | **首选** |
| 共享库 schema-per-tenant | 中 | 较高 | 迁移需遍历 schema，连接池复杂 | 大客户可选 |
| 每租户独立数据库/实例 | 高 | 最高 | 运维与升级成本高 | 仅对合规要求极高的客户 |

#### 2.6.3 ER 图（核心）

```mermaid
erDiagram
  TENANT ||--o{ CLINIC : owns
  TENANT ||--o{ APP_USER : employs
  TENANT ||--o{ ROLE : defines
  ROLE ||--o{ ROLE_PERMISSION : grants
  PERMISSION ||--o{ ROLE_PERMISSION : in
  APP_USER ||--o{ USER_CLINIC_ROLE : assigned
  CLINIC ||--o{ USER_CLINIC_ROLE : scoped
  CLINIC ||--o{ PATIENT : serves
  PATIENT ||--o{ ENCOUNTER : visits
  ENCOUNTER ||--o{ PERIO_EXAM : has
  PERIO_EXAM ||--o{ EXAM_VERSION : versions
  EXAM_VERSION ||--o{ TOOTH_RECORD : contains
  TOOTH_RECORD ||--o{ SITE_RECORD : sites
  PATIENT ||--o{ CLINICAL_ASSET : owns
  PATIENT ||--o{ RECEIVABLE : billed
  RECEIVABLE ||--o{ PAYMENT : paid_by
  PATIENT ||--o{ MEMBER_ACCOUNT : holds
  MEMBER_ACCOUNT ||--o{ MEMBER_LEDGER : entries
  CLINIC ||--o{ INVENTORY_ITEM : stocks
  INVENTORY_ITEM ||--o{ INVENTORY_MOVEMENT : moves
  CLINIC ||--o{ LAB_ORDER : orders
  TENANT ||--o{ AUDIT_EVENT : logs
  TENANT ||--o{ CHANGE_LOG : changes
```

#### 2.6.4 核心表定义（PostgreSQL 16）

```sql
-- 租户与门店
CREATE TABLE tenant (
  id            uuid PRIMARY KEY,
  code          text NOT NULL UNIQUE,
  name          text NOT NULL,
  status        text NOT NULL DEFAULT 'ACTIVE',
  plan          text NOT NULL DEFAULT 'STANDARD',
  data_region   text NOT NULL DEFAULT 'cn-shanghai',
  created_at    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE clinic (
  id            uuid PRIMARY KEY,
  tenant_id     uuid NOT NULL REFERENCES tenant(id),
  code          text NOT NULL,
  name          text NOT NULL,
  timezone      text NOT NULL DEFAULT 'Asia/Shanghai',
  chair_count   int,
  settings      jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, code)
);

-- 账号（手机号/证件号加密 + 盲索引）
CREATE TABLE app_user (
  id                 uuid PRIMARY KEY,
  tenant_id          uuid NOT NULL REFERENCES tenant(id),
  phone_enc          bytea,
  phone_hash         bytea,
  email              text,
  password_hash      text NOT NULL,          -- Argon2id
  display_name       text NOT NULL,
  status             text NOT NULL DEFAULT 'ACTIVE',
  mfa_secret_enc     bytea,
  failed_login_count int NOT NULL DEFAULT 0,
  locked_until       timestamptz,
  last_login_at      timestamptz,
  created_at         timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, phone_hash),
  UNIQUE (tenant_id, email)
);

-- 权限
CREATE TABLE permission (
  code    text PRIMARY KEY,                  -- e.g. perio:confirm
  module  text NOT NULL,
  action  text NOT NULL,
  label   text NOT NULL
);

CREATE TABLE role (
  id         uuid PRIMARY KEY,
  tenant_id  uuid,                           -- NULL = 系统预置角色
  code       text NOT NULL,
  name       text NOT NULL,
  is_system  boolean NOT NULL DEFAULT false
);
CREATE UNIQUE INDEX ux_role_system_code ON role (code) WHERE tenant_id IS NULL;
CREATE UNIQUE INDEX ux_role_tenant_code ON role (tenant_id, code) WHERE tenant_id IS NOT NULL;

CREATE TABLE role_permission (
  role_id         uuid NOT NULL REFERENCES role(id) ON DELETE CASCADE,
  permission_code text NOT NULL REFERENCES permission(code),
  PRIMARY KEY (role_id, permission_code)
);

CREATE TABLE user_clinic_role (
  user_id     uuid NOT NULL REFERENCES app_user(id) ON DELETE CASCADE,
  clinic_id   uuid NOT NULL REFERENCES clinic(id),
  role_id     uuid NOT NULL REFERENCES role(id),
  data_scope  text NOT NULL DEFAULT 'CLINIC', -- SELF | CLINIC | TENANT
  PRIMARY KEY (user_id, clinic_id, role_id)
);

-- 患者
CREATE EXTENSION IF NOT EXISTS pg_trgm;
CREATE TABLE patient (
  id                uuid PRIMARY KEY,
  tenant_id         uuid NOT NULL,
  clinic_id         uuid NOT NULL REFERENCES clinic(id),
  chart_no          text NOT NULL,
  name              text NOT NULL,
  name_pinyin       text,
  gender            text NOT NULL,
  birth_date        date,
  phone_enc         bytea,
  phone_hash        bytea,
  id_number_enc     bytea,
  id_number_hash    bytea,
  primary_dentist_id uuid,
  tags              text[] NOT NULL DEFAULT '{}',
  status            text NOT NULL DEFAULT 'ACTIVE',
  merged_into_id    uuid,
  last_visit_at     timestamptz,
  version           int NOT NULL DEFAULT 1,
  created_by        uuid,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  deleted_at        timestamptz
);
CREATE UNIQUE INDEX ux_patient_chart_no
  ON patient (tenant_id, clinic_id, chart_no) WHERE deleted_at IS NULL;
CREATE INDEX ix_patient_phone ON patient (tenant_id, clinic_id, phone_hash);
CREATE INDEX ix_patient_updated ON patient (tenant_id, clinic_id, updated_at, id);
CREATE INDEX ix_patient_name_trgm ON patient USING gin (name gin_trgm_ops);
```

> 其余业务表统一增加 `tenant_id`、`clinic_id`、`version`、`deleted_at`，并按 `(tenant_id, clinic_id, updated_at, id)` 建增量索引。

**应收与收款**（关键：金额与核销由服务端计算）：

```sql
CREATE TABLE receivable (
  id            uuid PRIMARY KEY,
  tenant_id     uuid NOT NULL,
  clinic_id     uuid NOT NULL,
  bill_no       text NOT NULL,
  patient_id    uuid NOT NULL REFERENCES patient(id),
  encounter_id  uuid,
  dentist_id    uuid NOT NULL,
  issued_at     date NOT NULL,
  items         jsonb NOT NULL,              -- 开单时快照，含项目编码/单价/折扣/分摊
  total_fen     bigint NOT NULL CHECK (total_fen >= 0),
  received_fen  bigint NOT NULL DEFAULT 0 CHECK (received_fen >= 0),
  status        text NOT NULL,
  version       int NOT NULL DEFAULT 1,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CHECK (received_fen <= total_fen)
);
CREATE UNIQUE INDEX ux_receivable_bill_no
  ON receivable (tenant_id, clinic_id, bill_no);

CREATE TABLE payment (
  id               uuid PRIMARY KEY,
  tenant_id        uuid NOT NULL,
  clinic_id        uuid NOT NULL,
  receivable_id    uuid NOT NULL REFERENCES receivable(id),
  amount_fen       bigint NOT NULL CHECK (amount_fen > 0),
  allocations      jsonb NOT NULL DEFAULT '[]'::jsonb, -- 按应收明细核销
  method           text NOT NULL,
  method_label     text,
  occurred_at      timestamptz NOT NULL,
  status           text NOT NULL DEFAULT 'ACTIVE', -- ACTIVE | VOID
  idempotency_key  text NOT NULL,
  operator_id      uuid NOT NULL,
  voided_at        timestamptz,
  void_reason      text,
  created_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, idempotency_key)
);
```

**会员台账**（只追加、余额由台账推导）：

```sql
CREATE TABLE member_ledger (
  id                 uuid PRIMARY KEY,
  tenant_id          uuid NOT NULL,
  account_id         uuid NOT NULL,
  kind               text NOT NULL,
  balance_change_fen bigint NOT NULL,
  points_change      int NOT NULL,
  balance_after_fen  bigint NOT NULL CHECK (balance_after_fen >= 0),
  points_after       int NOT NULL CHECK (points_after >= 0),
  settlement_id      uuid,
  occurred_at        timestamptz NOT NULL,
  operator_id        uuid NOT NULL,
  created_at         timestamptz NOT NULL DEFAULT now(),
  UNIQUE (account_id, settlement_id, kind)
);
```

**库存**（服务端行锁扣减）：

```sql
CREATE TABLE inventory_item (
  id                 uuid PRIMARY KEY,
  tenant_id          uuid NOT NULL,
  clinic_id          uuid NOT NULL,
  sku                text NOT NULL,
  barcode            text,
  name               text NOT NULL,
  category           text NOT NULL,
  unit               text NOT NULL,
  stock              numeric(14,3) NOT NULL DEFAULT 0 CHECK (stock >= 0),
  low_stock_threshold numeric(14,3) NOT NULL DEFAULT 0,
  track_batch        boolean NOT NULL DEFAULT false,
  version            int NOT NULL DEFAULT 1,
  deleted_at         timestamptz,
  UNIQUE (tenant_id, clinic_id, sku)
);

CREATE TABLE inventory_movement (
  id               uuid PRIMARY KEY,
  tenant_id        uuid NOT NULL,
  clinic_id        uuid NOT NULL,
  item_id          uuid NOT NULL REFERENCES inventory_item(id),
  type             text NOT NULL,            -- IN | OUT | ADJUST | SCRAP
  quantity         numeric(14,3) NOT NULL,
  stock_before     numeric(14,3) NOT NULL,
  stock_after      numeric(14,3) NOT NULL,
  batch_id         uuid,
  occurred_at      timestamptz NOT NULL,
  operator_id      uuid NOT NULL,
  idempotency_key  text NOT NULL,
  UNIQUE (tenant_id, idempotency_key)
);
```

**变更日志与幂等**：

```sql
CREATE TABLE change_log (
  seq         bigserial PRIMARY KEY,
  tenant_id   uuid NOT NULL,
  clinic_id   uuid,
  entity_type text NOT NULL,
  entity_id   uuid NOT NULL,
  version     int NOT NULL,
  operation   text NOT NULL,                 -- UPSERT | DELETE
  changed_at  timestamptz NOT NULL DEFAULT now(),
  actor_id    uuid
);
CREATE INDEX ix_change_log_tenant_seq ON change_log (tenant_id, seq);

CREATE TABLE idempotency_key (
  tenant_id    uuid NOT NULL,
  key          text NOT NULL,
  user_id      uuid NOT NULL,
  endpoint     text NOT NULL,
  request_hash char(64) NOT NULL,
  status_code  int,
  response     jsonb,
  created_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, key)
);
```

#### 2.6.5 RLS 策略

```sql
ALTER TABLE patient ENABLE ROW LEVEL SECURITY;
ALTER TABLE patient FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation ON patient
  USING (tenant_id = current_setting('app.tenant_id', true)::uuid)
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true)::uuid);
```

- 应用连接使用**非表 owner、无 BYPASSRLS** 的角色；迁移使用 owner 角色。
- 每个请求在事务内执行：

```ts
await tx.$executeRaw`SELECT set_config('app.tenant_id', ${tenantId}, true)`;
```

- Prisma 连接池下必须使用**事务级** `SET LOCAL`/`set_config(..., true)`，否则会污染其他请求。
- 每个租户表都要有 RLS；CI 增加"缺 RLS 表"检查（查询 `pg_tables` 与 `pg_policies` 对比）。

#### 2.6.6 跨租户防护测试

- 自动化用例：租户 A 的 Token 访问租户 B 的每个资源 ID，必须返回 404。
- 数据库层测试：直接以应用角色执行无 `tenant_id` 条件的查询，必须只返回当前租户行。
- 文件层测试：租户 A 的签名 URL 不能访问租户 B 的对象键。

### 2.7 认证、RBAC 与审计

#### 2.7.1 认证流程

```text
POST /auth/login { account, password, deviceId }
  → 校验 Argon2id
  → 失败计数/锁定（5 次 / 15 分钟）
  → 需要 MFA 时返回 mfaTicket
POST /auth/mfa/verify { mfaTicket, totp }
  → 返回 accessToken（15 分钟）+ 设置 refresh Cookie（30 天，轮换）
GET  /me
  → 用户、门店列表、权限集、权限版本
POST /auth/refresh
  → 旋转 refresh，检测重放（旧 token 再次使用则全量吊销）
POST /auth/logout
  → 吊销当前会话
```

- Web：access token 只放内存；refresh 放 `HttpOnly; Secure; SameSite=Lax` Cookie；状态变更请求校验 `Origin`，必要时双提交 CSRF。
- Desktop：加载云端 HTTPS 页面，复用 Cookie；不再用 `clinic://local` 承载登录。
- 密码：Argon2id（内存 19 MiB、迭代 2、并行 1，按 OWASP 基线），禁止明文/可逆存储。
- 会话：临床端空闲 30 分钟、绝对 12 小时；管理员 8 小时；支持"吊销该用户全部会话"。
- 登录审计：成功/失败、IP、UA、设备、失败原因；连续失败告警。

#### 2.7.2 权限码

命名：`模块:动作`，共约 60 个：

| 模块 | 权限码 |
| --- | --- |
| 患者 | `patient:read`、`patient:write`、`patient:merge`、`patient:pii:read`、`patient:export` |
| 排班预约 | `schedule:read`、`schedule:write`、`appointment:read`、`appointment:write`、`appointment:status` |
| 就诊病历 | `encounter:read`、`encounter:write`、`encounter:complete`、`record:read`、`record:write`、`record:revise` |
| 口腔/牙周 | `oral-exam:write`、`perio:read`、`perio:write`、`perio:confirm` |
| 影像 | `asset:read`、`asset:upload`、`asset:delete`、`asset:export` |
| 报告 | `report:read`、`report:write`、`report:sign`、`report:publish`、`report:revoke` |
| 随访 | `followup:read`、`followup:write` |
| 收费 | `billing:read`、`billing:write`、`billing:discount`、`billing:void` |
| 收款 | `payment:read`、`payment:write`、`payment:void`、`cashier:close` |
| 会员 | `member:read`、`member:write`、`member:recharge`、`member:adjust` |
| 库房 | `inventory:read`、`inventory:write`、`inventory:adjust`、`inventory:scrap` |
| 技加工 | `lab:read`、`lab:write` |
| 分析 | `analytics:read`、`analytics:finance`、`analytics:performance` |
| 设置 | `settings:read`、`settings:write`、`user:read`、`user:write`、`role:write`、`tenant:manage`、`clinic:manage` |
| 审计/备份 | `audit:read`、`audit:export`、`backup:create`、`backup:restore` |

#### 2.7.3 角色矩阵（系统预置）

| 权限域 | 集团管理员 | 门店管理员 | 医生 | 护士/助手 | 前台/咨询 | 财务 | 库管 | 质控 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 患者读写 | ● | ● | ● | ● | ● | ○ | ○ | ○ |
| PII 明文 | ● | ● | ○ | ○ | ○ | ○ | — | ○ |
| 预约/排班 | ● | ● | ● | ○ | ● | — | — | — |
| 病历书写 | ● | ● | ● | ○ | — | — | — | — |
| 牙周确认 | ● | ● | ● | — | — | — | — | ● |
| 报告签署 | ● | ● | ● | — | — | — | — | — |
| 收费/折扣 | ● | ● | ○ | — | ● | ● | — | — |
| 收款/退费 | ● | ● | — | — | ● | ● | — | — |
| 会员充值/调整 | ● | ● | — | — | ● | ● | — | — |
| 库房出入库 | ● | ● | — | ○ | — | — | ● | — |
| 技加工 | ● | ● | ● | ○ | ○ | — | — | — |
| 报表/财务分析 | ● | ● | ○ | — | ○ | ● | — | ○ |
| 用户与角色 | ● | ● | — | — | — | — | — | — |
| 审计查看 | ● | ● | — | — | — | ○ | — | ● |
| 备份/恢复 | ● | ○ | — | — | — | — | — | — |

图例：● 允许；○ 可选/按门店配置；— 默认不允许。

**数据范围**：

- `SELF`：只看本人接诊/本人业绩。
- `CLINIC`：本门店全部数据（默认）。
- `TENANT`：集团全部门店（集团管理员、财务总监）。

**字段级脱敏**：

- `patient:pii:read` 缺失时，手机号返回 `138****0000`，证件号只返回后四位。
- 财务与绩效字段需要 `analytics:finance` / `analytics:performance`，否则列表不返回该列。

#### 2.7.4 审计设计

审计事件保留现有字段，新增 `ip`、`user_agent`、`prev_hash`、`hash`、`seq`：

```sql
CREATE TABLE audit_event (
  id          uuid NOT NULL,
  tenant_id   uuid NOT NULL,
  seq         bigint GENERATED ALWAYS AS IDENTITY,
  actor_id    uuid,
  actor_name  text NOT NULL,
  action      text NOT NULL,
  entity_type text NOT NULL,
  entity_id   text NOT NULL,
  summary     text NOT NULL,
  before      jsonb,
  after       jsonb,
  result      text NOT NULL,
  request_id  text NOT NULL,
  ip          inet,
  user_agent  text,
  source      text NOT NULL,
  occurred_at timestamptz NOT NULL,
  prev_hash   char(64),
  hash        char(64) NOT NULL,
  PRIMARY KEY (id, occurred_at)          -- 分区表主键必须包含分区键
) PARTITION BY RANGE (occurred_at);
-- 按月创建分区，例如 audit_event_2026_12；由迁移脚本预建未来 12 个月。
```

**哈希链**：

```text
hash = SHA-256( prev_hash || canonical_json(tenant_id, seq, actor, action,
                  entity_type, entity_id, before, after, result, occurred_at) )
```

- 每租户一条链，链头存 `audit_chain_head(tenant_id, last_seq, last_hash)`，写入时 `SELECT ... FOR UPDATE` 串行化。
- 每日 00:10 将当日链尾哈希写入对象存储的**对象锁（WORM）**桶，作为外部锚点。
- 数据库角色只授予 `INSERT`，不授予 `UPDATE/DELETE`；运维也不能改。
- 审计保留：热库 12 个月，冷归档 5 年（按病历留存要求可延长）。
- 必审事件：登录/失败、患者查看与导出、病历修改与修订、牙周确认、报告签署/发布/撤回、收费/退款/作废、会员充值/调整、库存调整/报损、权限变更、备份/恢复、迁移。

### 2.8 文件与影像存储

| 项 | 方案 |
| --- | --- |
| 桶 | 每环境一个私有桶；生产开启版本控制与服务端加密（SSE-KMS） |
| 对象键 | `t/{tenantId}/c/{clinicId}/{category}/{yyyy}/{mm}/{assetId}/{sha256前2位}/{fileName}` |
| 上传 | 预签名 PUT 15 分钟有效；>100 MB 用分片；要求 `Content-MD5`/checksum |
| 下载 | 预签名 GET 5 分钟；`Content-Disposition` 按用途 inline/attachment |
| 去重 | 同租户同患者同 `sha256` 唯一；跨患者不自动复用，避免权限绕过 |
| 缩略图 | Worker 生成，存 `preview/` 前缀；前端列表只取缩略图 |
| DICOM | 首期仅归档 + 前端解码；不宣称在线阅片；二期评估 DICOMweb |
| 病毒扫描 | 上传完成后异步 ClamAV；未通过置 `ERROR` 并隔离 |
| 生命周期 | 临时上传 7 天清理；原件按病历留存；签名 PDF 开启对象锁 |
| 配额 | 按租户套餐限制总量与单文件；超限拒绝并提示 |

### 2.9 API 契约与边界

#### 2.9.1 约定

- 基础路径 `/api/v1`；资源名用复数；动作用子资源或 `:action`。
- 认证：`Authorization: Bearer <accessToken>`（Web 也可用 Cookie）。
- 幂等：`Idempotency-Key`，必填于支付、退款、充值、结算、库存出库、签署。
- 并发：`If-Match: "<version>"`；冲突返回 `409 VERSION_CONFLICT` 并携带当前版本。
- 分页：`cursor`（base64 的 `updated_at|id`）+ `limit`（默认 50，最大 200）；返回 `nextCursor`。
- 时间：请求/响应统一 ISO 8601 带时区；业务日期用 `YYYY-MM-DD`；服务端存 `timestamptz`。
- 金额：整数分，字段名以 `Fen` 结尾。
- 错误：

```json
{
  "code": "VERSION_CONFLICT",
  "message": "记录已被其他人修改，请刷新后核对当前值。",
  "requestId": "req_01J...",
  "details": { "currentVersion": 13 }
}
```

- OpenAPI 3.1 由 Nest 生成；前端用 `openapi-typescript` 生成类型，CI 做契约 diff。

#### 2.9.2 端点清单（首批）

| 域 | 方法与路径 | 权限 | 说明 |
| --- | --- | --- | --- |
| 认证 | `POST /auth/login` | 公开 | 账号密码登录 |
| | `POST /auth/mfa/verify` | 公开 | TOTP 二次验证 |
| | `POST /auth/refresh` | 公开 | 轮换 Refresh |
| | `POST /auth/logout` | 登录 | 吊销会话 |
| | `GET /me` | 登录 | 用户、门店、权限集 |
| 租户 | `GET /clinics` | 登录 | 可访问门店 |
| 患者 | `GET /patients?query=&status=&cursor=` | `patient:read` | 姓名/编号/手机号检索 |
| | `POST /patients` | `patient:write` | 建档，支持 `Idempotency-Key` |
| | `GET /patients/{id}` | `patient:read` | 详情（按权限脱敏） |
| | `PATCH /patients/{id}` | `patient:write` | 乐观锁 |
| | `POST /patients/{id}/merge` | `patient:merge` | 合并重复档案 |
| | `GET /patients/duplicates` | `patient:read` | 查重 |
| 排班 | `GET /schedules?clinicId=&from=&to=` | `schedule:read` | 医生排班 |
| | `PUT /schedules/{dentistId}/{date}` | `schedule:write` | 覆盖某日排班 |
| 预约 | `GET /appointments?date=&dentistId=&status=` | `appointment:read` | 看板 |
| | `POST /appointments` | `appointment:write` | 建预约 |
| | `PATCH /appointments/{id}` | `appointment:write` | 改约 |
| | `POST /appointments/{id}/status` | `appointment:status` | 到院/接诊/完成/取消/离店 |
| 就诊 | `GET /encounters/{id}` | `encounter:read` | 就诊详情 |
| | `PATCH /encounters/{id}` | `encounter:write` | 病历字段 |
| | `POST /encounters/{id}/revisions` | `record:revise` | 完成后修订（带原因） |
| 口腔/牙周 | `POST /oral-exams` | `oral-exam:write` | 口腔检查 |
| | `POST /perio-exams` | `perio:write` | 新建牙周检查 |
| | `POST /perio-exams/{id}/versions` | `perio:write` | 提交新版本 |
| | `POST /perio-exams/{id}/confirm` | `perio:confirm` | 确认版本 |
| 影像 | `POST /assets/presign` | `asset:upload` | 预签名上传 |
| | `POST /assets/{id}/complete` | `asset:upload` | 提交校验值 |
| | `GET /assets/{id}/download-url` | `asset:read` | 短时下载 |
| | `DELETE /assets/{id}` | `asset:delete` | 软删除 + 原因 |
| 报告 | `POST /reports` | `report:write` | 建报告 |
| | `POST /reports/{id}/versions` | `report:write` | 提交版本 |
| | `POST /reports/{id}/sign` | `report:sign` | 签署（在线） |
| | `POST /reports/{id}/publish` | `report:publish` | 发布 |
| | `GET /reports/{id}/pdf` | `report:read` | 异步生成/下载 |
| 收费 | `POST /receivables` | `billing:write` | 划价（服务端重算） |
| | `GET /receivables?patientId=&status=` | `billing:read` | 应收列表 |
| | `POST /receivables/{id}/payments` | `payment:write` | 收款（幂等必填） |
| | `POST /payments/{id}/void` | `payment:void` | 退费/作废（原因） |
| | `POST /cashier/closings` | `cashier:close` | 日结 |
| 会员 | `GET /patients/{patientId}/member-account` | `member:read` | 余额/积分 |
| | `POST /members/{memberId}/recharges` | `member:recharge` | 充值（幂等） |
| | `POST /members/{memberId}/adjustments` | `member:adjust` | 人工调整（双人复核） |
| 库房 | `GET /inventory/items?query=` | `inventory:read` | 库存 |
| | `POST /inventory/movements` | `inventory:write` | 出入库（幂等） |
| | `POST /inventory/stocktakes` | `inventory:adjust` | 盘点 |
| 技加工 | `POST /lab-orders` | `lab:write` | 建单 |
| | `POST /lab-orders/{id}/progress` | `lab:write` | 进度事件 |
| 随访 | `POST /follow-ups` | `followup:write` | 建随访 |
| | `POST /follow-ups/{id}/complete` | `followup:write` | 完成 |
| 分析 | `GET /analytics/overview?from=&to=` | `analytics:read` | 今日/区间指标 |
| | `GET /analytics/finance?from=&to=` | `analytics:finance` | 现金流/应收 |
| 审计 | `GET /audit-events?actor=&entity=&from=` | `audit:read` | 审计查询 |
| | `GET /audit-events/verify?from=&to=` | `audit:read` | 哈希链校验 |
| 同步 | `GET /sync/bootstrap?since=` | 登录 | 全量/增量引导 |
| | `POST /sync/push` | 登录 | 推送本地变更 |
| | `GET /sync/pull?cursor=` | 登录 | 拉取变更 |
| 管理 | `POST /backups` | `backup:create` | 租户备份 |
| | `POST /restores` | `backup:restore` | 恢复（双人复核） |
| | `GET /healthz` `GET /readyz` `GET /metrics` | 内网 | 探针与指标 |

> 路由注册顺序：`/patients/duplicates`、`/audit-events/verify` 等静态段必须排在 `/{id}` 之前；OpenAPI 中同样标注，避免生成客户端时被 `{id}` 吞掉。

#### 2.9.3 关键请求示例

**收款（幂等 + 乐观锁）**：

```http
POST /api/v1/receivables/6f1c.../payments
Authorization: Bearer <token>
Idempotency-Key: 01J9Z6K3V8R2T0M4X1C7Q5N9B3
If-Match: "12"
Content-Type: application/json

{
  "amountFen": 120000,
  "method": "WECHAT",
  "occurredAt": "2026-12-14T10:20:00+08:00",
  "allocations": [
    { "itemKey": "line-1", "amountFen": 80000 },
    { "itemKey": "line-2", "amountFen": 40000 }
  ]
}
```

服务端校验：项目合计 = 应收、未收余额 ≥ 本次金额、幂等键未使用、版本匹配；在同一事务内更新 `receivable.received_fen`、写 `payment`、写 `finance_transaction`、写 `audit_event`、写 `change_log`。

**同步推送**：

```json
{
  "deviceId": "desktop-7f2a",
  "mutations": [
    {
      "clientMutationId": "m-001",
      "entityType": "Encounter",
      "entityId": "8b1e...",
      "operation": "UPSERT",
      "baseVersion": 5,
      "payload": { "chiefComplaint": "…", "updatedAt": "2026-12-14T09:00:00Z" }
    }
  ]
}
```

响应逐条返回 `APPLIED` / `CONFLICT` / `REJECTED`，冲突携带服务端当前实体。

### 2.10 部署与运维

| 项 | 方案 |
| --- | --- |
| 环境 | `dev`（Docker Compose）、`staging`（半量）、`prod`（多可用区）；独立数据库/桶/KMS |
| 区域 | 中国大陆（如 `cn-shanghai`）；默认不跨境 |
| 运行 | K8s：API 2–10 副本 HPA；Worker 1–4；Redis/RDS 托管 |
| 单店私有化 | 提供 Docker Compose 包（API + PG + Redis + MinIO），不含多租户计费 |
| 网络 | 仅 443 暴露；API/DB 在私网；DB 无公网；堡垒机/会话审计 |
| 密钥 | KMS/Secrets Manager 注入；禁止 `.env` 明文进镜像 |
| CI | GitHub Actions：lint → typecheck → unit → build → 镜像扫描 → 迁移 dry-run → 部署 |
| 发布 | staging 全量回归 → prod 金丝雀（按租户 5% → 25% → 100%）→ 观察错误率/延迟 |
| 回滚 | 镜像回滚 + 迁移 expand/contract（先兼容旧列，再删） |
| 监控 | OTel Trace、pino JSON 日志、Prometheus 指标、Sentry 前端 |
| 告警 | 5xx > 1%、P95 > 800ms、DB 连接 > 80%、队列积压 > 1000、上传失败率 > 2% |
| 备份 | RDS 自动备份（PITR 7 天）+ 每日逻辑备份到 OSS；自建 PG 用 pgBackRest，跨区复制 |
| 演练 | 每季度恢复演练；每月故障演练（API 不可用、Redis 丢失、桶不可写） |
| RPO/RTO | RPO ≤ 15 分钟；RTO ≤ 4 小时（核心业务） |

**安全加固**：

- TLS 1.2+、HSTS、CSP（含 API 域）、CORS 白名单、CSRF 防护。
- 登录/短信/上传接口限流；WAF 规则；Bot 防护。
- 依赖扫描（`npm audit`/OSV/Trivy）、SAST（CodeQL）、密钥扫描。
- 容器非 root、只读根文件系统、最小镜像。
- 数据库审计日志、慢查询、连接池上限。

### 2.11 目录结构与编码规范

#### 2.11.1 演进路径（两阶段，降低一次性搬迁风险）

**阶段 A（推荐先做，最小侵入）**：

```text
dental-clinic-workbenc/
  src/                     # 现有前端保持不动
  electron/                # 现有桌面壳
  server/                  # 新增 NestJS
  packages/
    domain/                # 从 src/domain 抽出的类型与纯规则
    contracts/             # OpenAPI + zod schema
    api-client/            # 生成的前端客户端
  scripts/
    migrate/               # 迁移导入 CLI
  infra/
    docker/
    k8s/
  package.json             # 增加 workspaces
```

**阶段 B（稳定后）**：

```text
apps/
  web/         # 原 src/
  api/         # 原 server/
  desktop/     # 原 electron/
packages/
  domain/ contracts/ api-client/ config/
```

说明：Electron 打包配置目前只收 `dist/`、`electron/`、`package.json`；迁到 workspaces 后需要同步调整 `files` 与构建产物路径，建议阶段 B 再做。

#### 2.11.2 统一规范

| 项 | 规范 |
| --- | --- |
| 语言 | TypeScript `strict`；后端开启 `noUncheckedIndexedAccess`、`exactOptionalPropertyTypes`（渐进） |
| 代码风格 | 新增 ESLint 9 + `typescript-eslint` + Prettier 3；CI 阻断 |
| 命名 | 数据库 `snake_case`；API JSON `camelCase`；权限码 `module:action` |
| ID | UUIDv7（时间有序），客户端可生成，服务端校验唯一；旧数据保留原 ID |
| 金额 | 整数分；禁止浮点；数据库 `bigint` |
| 时间 | 服务端 `timestamptz`；业务日期 `date`；诊所时区存 `clinic.timezone` |
| 错误 | 复用 `BusinessError.code`；新增错误码集中在 `packages/contracts/errors.ts` |
| 业务逻辑 | 页面只做展示与交互；校验与计算在 service/domain；禁止页面直接拼 SQL/URL |
| 测试 | 纯函数单测；API 集成测试（Testcontainers PG16）；关键链路 E2E（Playwright） |
| 日志 | 结构化 JSON；禁止记录密码、Token、完整病历、完整手机号 |
| 注释 | 只解释"为什么"，不复述代码 |

---

## 3. 数据迁移方案

### 3.1 迁移范围与数据画像

| 类别 | 内容 | 迁移策略 |
| --- | --- | --- |
| 主数据 | 患者、标签、员工、诊所 | 全量；员工映射为账号并强制改密 |
| 临床 | 就诊、口腔检查、牙周（检查/版本/牙位/位点）、咨询 | 全量；保留版本与确认状态 |
| 资料 | `assets` 元数据 + `fileBlobs` | 元数据入 PG，Blob 入对象存储；SHA-256 校验 |
| 报告 | 报告与版本 | 全量；已签署报告生成 PDF 并加签 |
| 资金 | 应收、财务流水、会员卡/账户/台账/结算 | 全量；余额与台账对账 |
| 物资 | 库存物资、批次、流水、材料目录 | 全量；库存以流水与批次重算校验 |
| 技加工 | 加工单、进度事件、加工厂、价目 | 全量；单项目字段兼容为明细第一项 |
| 字典 | 收费项目/分类/套餐/方式、模板、词条、同意书、标签 | 全量 |
| 系统 | 审计、outbox、meta | 审计保留但开启新链；outbox 不迁移；meta 只迁必要键 |
| 演示数据 | `DEMO-*` 患者、种子员工 | **不迁移**；上线前清理 |

### 3.2 表映射与转换规则

| 现有表 | 云端表 | 转换规则 |
| --- | --- | --- |
| `clinics` | `clinic` | 1 条本地诊所 → 1 个租户 + 1 个门店；`code` 保留 |
| `users` | `app_user` + `user_clinic_role` | 按姓名/角色映射；管理员 → 门店管理员；生成随机密码并强制首登修改 |
| `patients` | `patient` | `chartNo` 保留；`phone`/`idNumber` 加密 + 盲索引；`tags` → `text[]` |
| `encounters` | `encounter`（首期保留预约/就诊合一） | 状态枚举不变；新增 `version`；`chair` → `chair_id` 可空 |
| `exams`/`examVersions`/`teeth`/`sites` | 同名 | 为 `teeth`/`sites` 补 `tenant_id`/`clinic_id`；`snapshotHash` 重算校验 |
| `assets` | `clinical_asset` | `blobId` → `object_key`；`sha256` 保留；去重规则按患者 |
| `fileBlobs` | 对象存储 | 按 `sha256` 校验；对象键按租户/门店/年月 |
| `reports`/`reportVersions` | 同名 | 保留状态；`SIGNED/PUBLISHED` 记录原签署人与时间；新 PDF 另存 |
| `receivables` | `receivable` | `items` JSONB 保留；`totalFen`/`receivedFen` 重新校验 |
| `financeTransactions` | `finance_transaction` | 保留 `status=VOID` 与作废原因；补齐 `cashEffect` |
| `memberAccounts`/`memberLedger`/`memberSettlements` | 同名 | 余额 = 台账求和；不一致则阻断并出差异报告 |
| `inventoryItems`/`Batches`/`Movements` | 同名 | 库存 = 批次求和 = 流水末值；不一致阻断 |
| `labOrders` | `lab_order` + `lab_order_item` | `items` 规范化；单项目字段保留为兼容列或迁移后删除 |
| `auditEvents` | `audit_event` | 保留原记录，标记 `source=IMPORT`；从导入时刻起建新哈希链 |
| `outbox` | 不迁移 | 本地未推送变更应先清空或人工确认 |
| `meta` | `tenant_setting` / `clinic.settings` | 只迁业务必要键；`initialized` 等丢弃 |

### 3.3 分阶段迁移路径

```text
P0 冻结与盘点
  ├─ 代码打 tag，冻结 schema 变更
  ├─ 统计每表行数、金额合计、文件数量与总大小
  ├─ 数据质量报告（重复 chartNo、孤儿外键、金额不平、库存不平）
  └─ 产出《迁移基线报告》

P1 导出
  ├─ 复用 backupService，升级为迁移包 v2（含 manifest、NDJSON、blobs、checksum）
  ├─ 清理演示数据与种子员工
  └─ 本地保留原始备份至少 90 天

P2 映射与试导入
  ├─ staging 环境导入
  ├─ ID/租户/门店/用户映射
  ├─ 全量对账（行数、金额、余额、库存、牙周位点数）
  └─ 生成差异清单，逐条修复

P3 双跑
  ├─ 生产租户只读开放，前端读云端、写仍回本地
  ├─ 每日增量导出 + 导入，验证差量
  └─ 业务人员核对关键患者与账单

P4 切换
  ├─ 选择停诊窗口（建议非营业时间）
  ├─ 最后一次增量导入 + 对账
  ├─ 切换 DNS/功能开关，前端写走云端
  └─ 本地库只读保留 30 天

P5 退出
  ├─ 确认无回退需求后归档本地库
  ├─ 旧桌面端下架或改为只读
  └─ 迁移报告与审计归档
```

### 3.4 迁移包 v2 格式

在现有 `.clinicbak` 基础上升级：

```text
manifest.json
  {
    "kind": "clinic-workstation-migration",
    "formatVersion": 2,
    "appVersion": "<构建注入>",
    "exportedAt": "...",
    "source": { "tenantId": "local-tenant", "clinicId": "local-clinic" },
    "target": { "tenantCode": "xxx", "clinicCode": "xxx" },
    "counts": { "patients": 1234, ... },
    "sums": { "receivableTotalFen": 0, "memberBalanceFen": 0, "inventoryStock": 0 },
    "files": [{ "id", "path", "sha256", "size" }],
    "dataSha256": "..."
  }
tables/patients.ndjson
tables/encounters.ndjson
...
files/<sha256>/<fileName>
```

要求：

- **NDJSON 流式读写**，避免 2 GB 文件一次性进内存。
- 每个表带 `rowCount` 与 `sha256`；导入逐表校验。
- 文件按 `sha256` 校验；对象存储上传后再校验 ETag/checksum。
- 迁移包整体 AES-GCM 加密；导入时先解密到受控临时目录，再流式解析 NDJSON（单条 GCM 密文不支持边解密边随机读），临时目录用后即删。

### 3.5 对账规则（必须全部通过）

```sql
-- 1. 患者与就诊
SELECT count(*) FROM patient WHERE tenant_id = :t;
SELECT count(*) FROM encounter WHERE tenant_id = :t;

-- 2. 应收合计与明细合计
SELECT sum(total_fen), sum(received_fen) FROM receivable WHERE tenant_id = :t;
SELECT sum((item->>'amountFen')::bigint)
FROM receivable, jsonb_array_elements(items) item
WHERE tenant_id = :t;

-- 3. 收款流水合计 = 应收已收
SELECT sum(amount_fen) FROM payment
WHERE tenant_id = :t AND status = 'ACTIVE';

-- 4. 会员余额 = 台账末值
SELECT account_id, balance_after_fen
FROM member_ledger l
WHERE tenant_id = :t
  AND occurred_at = (SELECT max(occurred_at) FROM member_ledger x
                     WHERE x.account_id = l.account_id);

-- 5. 库存 = 批次合计
SELECT i.id, i.stock, coalesce(sum(b.quantity), 0)
FROM inventory_item i
LEFT JOIN inventory_batch b ON b.item_id = i.id AND b.status = 'ACTIVE'
WHERE i.tenant_id = :t
GROUP BY i.id, i.stock
HAVING i.stock <> coalesce(sum(b.quantity), 0);

-- 6. 牙周位点数（32 牙 = 192，28 牙 = 168）
SELECT exam_version_id, count(*)
FROM site_record
WHERE tenant_id = :t
GROUP BY exam_version_id;

-- 7. 孤儿检查
SELECT count(*) FROM encounter e
LEFT JOIN patient p ON p.id = e.patient_id
WHERE p.id IS NULL;
```

差异处理原则：

- **阻断级**：患者重复、金额不平、余额不平、库存不平、外键孤儿 → 修复后重导。
- **警告级**：缺失出生日期、手机号格式异常、报告无版本 → 生成清单，业务确认。
- **可忽略**：`meta`、`outbox`、演示数据。

### 3.6 版本升级策略

| 层 | 策略 |
| --- | --- |
| 数据库 | Prisma Migrate；expand/contract：先加列/双写 → 回填 → 切读 → 删旧列；禁止破坏性变更同版本上线 |
| API | `/api/v1` 至少兼容 12 个月；弃用用 `Deprecation`/`Sunset` 头；破坏性变更升 `/v2` |
| 前端 | 构建注入 `APP_VERSION`；启动检查 `/meta/min-client-version`，过低提示强制刷新 |
| Dexie | 新增 v21 只做本地镜像结构；真实升级测试覆盖 v20→v21；不再重复声明版本号 |
| 迁移包 | `formatVersion` 只增不减；服务端导入器支持 v1/v2 |
| 桌面端 | electron-updater 签名更新；最低版本由服务端下发 |

### 3.7 备份与恢复

| 层 | 方案 | 频率 | 保留 |
| --- | --- | --- | --- |
| 数据库 | RDS 自动备份（PITR）；自建 PG 用 pgBackRest WAL 归档 | 连续 | 7 天 PITR |
| 数据库 | 每日逻辑备份（pg_dump/逻辑导出）到 OSS，跨区复制 | 每日 | 35 天 |
| 对象存储 | 版本控制 + 跨区复制 | 实时 | 90 天 |
| 租户级 | 管理端导出加密 ZIP | 按需 | 7 天临时 |
| 本地 | 保留现有 `.clinicbak` 加密备份 | 每日/每周 | 90 天 |

恢复演练验收：

- 任选一天，恢复到新实例，业务表行数与金额与当日备份一致。
- 单租户恢复不影响其他租户。
- 恢复后审计链可验证，且新增一条 `RESTORE` 审计。

### 3.8 离线/在线同步策略

#### 3.8.1 模式划分

| 模块 | 在线要求 | 离线能力 | 理由 |
| --- | --- | --- | --- |
| 登录/权限 | 必须在线 | 无 | 权限变更需即时生效 |
| 患者查询 | 可离线读缓存 | 读 | 候诊时网络抖动不影响查看 |
| 建档/编辑 | 必须在线（或离线草稿） | 草稿 | 查重与编号需服务端分配 |
| 预约/改约 | 可短时离线 | 写队列 | 冲突可提示，不影响资金 |
| 病历文本 | 可离线 | 写队列 + 版本 | 医生书写不能因断网丢失 |
| 牙周 | 可离线草稿 | 写队列 | 提交确认需在线 |
| 影像上传 | 可离线排队 | 队列 | 大文件断点续传 |
| 收费/收款 | **必须在线** | 无 | 防重复扣款、防超收 |
| 会员余额/积分 | **必须在线** | 无 | 防双花 |
| 库存出库 | **必须在线** | 无 | 防超卖 |
| 报告签署/发布 | **必须在线** | 无 | 需可信时间与签名 |
| 随访 | 可离线 | 写队列 | 低风险 |

#### 3.8.2 冲突处理矩阵

| 实体 | 冲突键 | 策略 |
| --- | --- | --- |
| `Patient` | `version` | 关键身份字段（姓名、性别、出生日期、手机号）冲突 → 拒绝并提示人工核对；其余字段 LWW |
| `Encounter` | `version` | 状态机 CAS；状态回退需 `encounter:write` 并留痕 |
| 病历文本 | 段落级 `updatedAt` | 段落级 LWW；冲突段落保留双方快照供选择 |
| `PerioExam` | `examVersion` | 不合并；提交即生成新版本，旧版本不可变 |
| `Report` | `version` + 状态 | 不合并；签署/发布在线，重复提交幂等 |
| `Receivable` | `version` | 在线命令；服务端重算 |
| `Payment` | `idempotencyKey` | 同键幂等；金额/项目不同则 409 |
| `MemberLedger` | `settlementId` | 追加；结算批次唯一 |
| `InventoryMovement` | `idempotencyKey` | 追加；行锁扣减，禁止负库存 |
| `LabOrder` | `version` | 状态 CAS；进度事件追加 |

#### 3.8.3 同步协议

```text
客户端启动
  ├─ GET /sync/bootstrap?since=<lastCursor>
  │     → 若增量过大或本地库为空，返回快照 URL
  ├─ 应用变更到 Dexie（单事务）
  └─ 循环：
       POST /sync/push { mutations }
       GET  /sync/pull?cursor=<lastSeq>
       更新 lastCursor

离线写
  ├─ 写 Dexie + outbox（clientMutationId, baseVersion, payload）
  ├─ 网络恢复后按 FIFO 推送
  ├─ 指数退避（1s/2s/4s…最大 5min），超过 10 次进死信
  └─ 顶栏显示"待同步 N 条 / 冲突 1 条"
```

要点：

- **服务端时间**为准；客户端时间仅作 `clientRecordedAt`，偏差 > 5 分钟拒收。
- **变更日志**保留 90 天；超过则强制快照。
- **删除**用 tombstone（`deleted_at` + `change_log`），不物理删除。
- **附件**单独队列：先传对象存储，再提交元数据；失败可续传。
- **安全**：push 的 `tenantId`/`clinicId` 由 Token 覆盖；实体级权限逐条校验。

### 3.9 迁移风险控制

| 控制 | 做法 |
| --- | --- |
| 不破坏源数据 | 迁移全程本地库只读；先备份再导出 |
| 可重入 | 导入使用 `sourceKey`/原 ID 幂等，可重复执行 |
| 可回滚 | 切换后本地库保留 30 天；服务端租户可禁用 |
| 可核对 | 每表行数/金额/余额/库存/位点数对账 |
| 可观测 | 导入进度、失败行、差异清单可查 |
| 双人复核 | 迁移执行与对账确认由两人签字 |
| 演练 | staging 至少完整演练 2 次，含一次故障注入 |

---

## 4. 产品模块与优先级

### 4.1 优先级原则

1. **能独立营业**：建档 → 预约 → 接诊 → 病历 → 收费闭环。
2. **风险优先**：资金、权限、审计先于分析与体验优化。
3. **复用优先**：牙周、收费分摊、报表口径等成熟逻辑优先接入。
4. **不承诺未实现能力**：DICOM 在线阅片、医保、AI 诊断不列入首批。

### 4.2 首批上线（P0）

| 顺序 | 模块 | 范围 | 关键改造点 | 验收标准 |
| --- | --- | --- | --- | --- |
| 1 | 平台地基 | 租户、门店、账号、角色、权限、审计、订阅占位 | 新表与 RLS；登录/MFA；权限守卫；审计哈希链 | 跨租户 404；权限矩阵测试通过；审计可验链 |
| 2 | 患者 | 建档、查重、合并、标签、检索、导出 | PII 加密 + 盲索引；`chartNo` 租户内唯一；合并服务端事务 | 1 万患者检索 P95 < 300ms；重复档案可合并且关系不丢 |
| 3 | 排班与预约 | 医生排班、椅位、预约/改约/取消、状态流转 | 预约冲突检测；状态 CAS；门店时区 | 并发改约不双占；冲突提示准确 |
| 4 | 就诊与病历 | 到院/接诊/完成/离店、病历字段、口腔检查 | 病历修订历史；完成后修改留痕；模板/词条租户隔离 | 主链路 E2E 通过；修订可追溯 |
| 5 | 收费应收 | 划价、折扣、应收、部分收款、退费、欠费 | 服务端重算价格与总额；幂等；作废留痕；日结 | 并发收款不超收；重复请求只记一笔；金额对账 0 差异 |
| 6 | 今日工作台 + 基础报表 | 今日六项指标、欠费、收入、医生工作量 | 服务端聚合；缓存；权限过滤 | 指标与手工核对一致；无权限字段不返回 |
| 7 | 迁移与备份 | 迁移包 v2、导入 CLI、对账、租户备份/恢复 | 复用备份格式；NDJSON；对账 SQL | 完整演练通过；RPO/RTO 达标 |

### 4.3 后续迭代（P1/P2）

| 阶段 | 模块 | 关键改造点 |
| --- | --- | --- |
| P1（首批后紧随） | 牙周 | `teeth`/`sites` 补租户；确认权限；版本不可变；对比口径服务端复算 |
| P1 | 影像 | 对象存储预签名/分片；缩略图；DICOM 元数据；配额与生命周期 |
| P1 | 报告 | 版本状态机；PDF 模板；签署哈希与时间戳；患者端一次性访问令牌 |
| P1 | 随访 | 队列与提醒；短信/企业微信（可选） |
| P1 | 会员 | 储值/积分台账；充值支付；退款冲正；余额对账；预付卡合规确认 |
| P1 | 库房 | 服务端库存权威；批次 FEFO；盘点；扫码；并发扣减 |
| P1 | 技加工 | 状态 CAS；明细规范化；成本统计；试戴预约联动 |
| P2 | 多门店管理台 | 集团视图、跨店授权、门店对比、统一字典 |
| P2 | 运营分析/绩效 | 服务端聚合；指标口径版本化；结果快照与导出 |
| P2 | 线上运营 | 平台链接与跟进事项；不抓取未授权指标 |
| P2 | 患者端小程序 | 报告查看、随访确认、预约申请；独立鉴权与最小数据 |
| P2 | 支付/短信/发票 | 微信/支付宝/银联；对账；电子发票 |
| P2 | DICOM 在线 | DICOMweb/PACS 评估；专业组件验证；不宣称诊断 |
| P2 | 医保 | 资质、接口、结算对账（独立项目） |

### 4.4 各模块关键改造点（细化）

#### 患者
- 手机号/证件号：应用层 AES-256-GCM + KMS 信封加密；盲索引 `HMAC-SHA256` 支持精确检索。
- 查重：`chartNo` 唯一索引 + 手机号盲索引 + 姓名/生日组合；合并必须保留来源映射与审计。
- 导出：CSV/Excel 走异步任务，带水印与操作审计；按权限脱敏。

#### 预约与就诊
- 首期继续用 `encounter` 承载预约与就诊，API 暴露为 `/appointments` 与 `/encounters` 两个资源；数据库增加部分唯一索引防双占：

```sql
CREATE UNIQUE INDEX ux_encounter_slot
  ON encounter (tenant_id, clinic_id, dentist_id, scheduled_at)
  WHERE status NOT IN ('CANCELLED');
```

- 二期如需候诊队列、在线预约、复发预约，再拆 `appointment` 表。
- 状态机服务端化：`BOOKED → ARRIVED → IN_PROGRESS → COMPLETED`，`CANCELLED` 任意前置；每次变更写审计与 `change_log`。

#### 病历
- 完成后修改必须走 `POST /encounters/{id}/revisions`，记录原因、修改人、前后差异；`encounter_revision` 追加写。
- 病历字段规则（按就诊类型）存 `clinic.settings.recordFields`，服务端在提交时校验必填。
- 打印/PDF：服务端模板渲染，页眉含诊所、患者、就诊号、打印时间与操作人。

#### 牙周
- 现有 `perioService` 的版本、确认、对比逻辑可平移；`snapshotHash` 服务端重算。
- `teeth`/`sites` 增加 `tenant_id`、`clinic_id`；确认后禁止更新，只能新增版本。
- 位点数校验：32 牙 192 位点、28 牙 168 位点；缺失牙不入分母。
- 权限：录草稿 `perio:write`，确认 `perio:confirm`；确认人不能与录入人相同（可按门诊配置）。

#### 影像
- 上传：预签名直传 + 分片 + 断点；完成后服务端校验 SHA-256 与大小。
- 去重：同患者同 SHA-256 拒绝重复归档。
- 查看：短时签名 URL；DICOM 仍由 cornerstone 前端解码；不对外宣称在线阅片。
- 删除：软删除 + 原因 + 审计；原件按留存策略保留。

#### 报告
- `DRAFT → IN_REVIEW → SIGNED → PUBLISHED`，`REVOKED/VOID` 留痕。
- 签署：记录签署人、时间、IP、报告内容哈希；建议接入可信时间戳/CA（待确认）。
- PDF：服务端生成，对象存储开启对象锁；患者端用一次性令牌访问，过期失效。
- 引用未确认牙周检查时拒绝提交（沿用现有规则）。

#### 收费
- 价格以服务端 `treatment_item` 为准；客户端传项目 ID/数量/折扣，服务端重算单价、折扣、整单分摊。
- 金额分摊沿用 `allocateIntegerAmounts` 的最大余数法，保证分项之和 = 总额。
- 收款：`payment.allocations` 记录逐项核销，幂等键唯一；并发用 `SELECT ... FOR UPDATE` 锁应收单。
- 退费：不删除原收款，新增反向 `payment`（`status=VOID` 或负向记录），保留原因。
- 日结：按门店/收银员/支付方式汇总，生成 `cashier_closing`，锁定当日不可再改。

#### 会员
- 余额只由 `member_ledger` 推导；`member_account.balance_fen` 是缓存，需定期对账。
- 充值必须关联真实收款方式；赠送金额单独记 `kind=BONUS`，退款按比例。
- 积分发放/抵扣/退回/作废全部追加流水；结算批次唯一键防重复。
- 预付卡合规（备案、资金存管、有效期）需法务确认后再上线对外售卡。

#### 库房
- 服务端为库存唯一权威；出库 `SELECT ... FOR UPDATE` 锁物资，校验批次效期与数量。
- 批次 FEFO：优先近效期；跨批次出库记录多个批号。
- 盘点：生成调整流水，不直接改 `stock`。
- 扫码：条码/UDI-DI 匹配物资与材料目录；重复条码需人工确认。

#### 技加工
- 状态机服务端化；进度事件追加写；返工单独事件。
- `lab_order.items` 规范化为 `lab_order_item`，保留原 JSON 快照用于追溯。
- 成本：按加工厂价目 × 数量估算，标注"估算，不作结算依据"。

#### 运营分析
- 服务端 SQL 聚合，按门店/日期/医生/项目分组；结果缓存 5–15 分钟。
- 指标口径版本化：`metric_definition(code, version, formula, effective_from)`；历史报表记录口径版本。
- 导出异步生成，带筛选条件与口径说明。

### 4.5 明确不建议首批做

- 推倒重写前端或替换 React/Vite/Dexie。
- 微服务、Service Mesh、事件溯源全家桶。
- 每租户独立数据库（除非客户付费且合规要求）。
- 离线收款/离线扣库存。
- DICOM 在线阅片、AI 辅助诊断、医保结算。
- 患者端在线支付与营销裂变。
- 自研支付通道或资金池。

---

## 5. 分期实施计划

### 5.1 角色分工

| 角色 | 人数建议 | 职责 |
| --- | --- | --- |
| 架构师 | 1 | 契约、数据模型、租户/权限/审计方案、代码评审、迁移方案 |
| 后端工程师 | 2 | NestJS 模块、Prisma、RLS、队列、集成测试 |
| 前端工程师 | 2 | 登录/权限接入、transport、同步引擎、页面改造、上传 |
| 测试工程师 | 1 | 测试计划、API/租户隔离/E2E、迁移对账、回归 |
| 运维/DevOps | 0.5 | 环境、CI/CD、监控、备份、安全加固 |
| 产品/项目 | 0.5 | 需求确认、验收、迁移窗口协调、合规材料 |
| 临床顾问 | 0.2 | 牙周/病历口径、报告模板、验收签字 |

### 5.2 里程碑与验收

> 工作量为**粗略人周**，含开发、自测、联调与文档；不含等保测评、法务、采购与等待时间。

| 里程碑 | 阶段目标 | 主要交付 | 验收标准 | 主责 | 人周 |
| --- | --- | --- | --- | --- | --- |
| M0 架构与地基 | 能跑通"登录→一个受保护接口→审计" | 仓库 workspaces、`server/` 骨架、Prisma schema v1、RLS、OpenAPI、CI、staging、ESLint/Prettier | `npm run build/test` 双端通过；`/healthz` 可用；跨租户测试通过；OpenAPI 无 breaking diff | 架构/后端/运维 | 4–6 |
| M1 身份与权限 | 真实账号、门店、角色、审计可用 | 登录/MFA/刷新/登出、`/me`、角色与权限管理、审计哈希链、管理页面 | 5 类预置角色矩阵测试通过；会话过期/吊销正确；审计可验链 | 后端/前端/测试 | 8–10 |
| M2 患者与主链路 | 建档→预约→接诊→病历闭环 | 患者、排班、预约、就诊、病历、口腔检查 API 与页面接入；本地镜像；迁移 CLI v1 | 1 万患者/20 万就诊迁移对账 100%；E2E 主链路通过；并发改约不双占 | 后端/前端/测试 | 12–14 |
| M3 收费与资金 | 划价→收款→欠费→退费→日结 | 收费项目、应收、收款、退款、日结、财务流水、对账报表 | 并发收款不超收；重复请求只记一笔；金额与手工核对 0 差异；日结锁定 | 后端/前端/测试 | 10–12 |
| M4 牙周/影像/报告/随访 | 临床资料云端化 | 牙周版本、对象存储、缩略图、报告 PDF/签署、随访 | 192/168 位点正确；确认后不可改只能新版本；报告 PDF 哈希可验；大文件断点续传 | 后端/前端/测试 | 10–12 |
| M5 会员/库房/技加工 | 资金与物资台账上线 | 会员充值/台账、批次/效期/盘点、加工单与成本 | 余额=台账求和；库存不为负；FEFO 正确；冲正可追溯 | 后端/前端/测试 | 10–12 |
| M6 灰度与上线 | 可运营、可回滚、可审计 | 迁移演练、压测、渗透测试、监控告警、备份恢复演练、运行手册、试点门店 | 试点 2 周无 P0；RPO/RTO 演练达标；回滚演练成功；安全扫描无高危 | 全员 | 6–8 |
| **合计** | | | | | **60–74** |

### 5.3 质量门禁

| 阶段 | 门禁 |
| --- | --- |
| PR | ESLint/Prettier、TypeScript 双端 typecheck、单测、OpenAPI diff、迁移 dry-run |
| 合并到 main | 构建镜像、Trivy 扫描、单元 + 集成测试（Testcontainers PG16） |
| staging | Playwright E2E、租户隔离矩阵、权限矩阵、性能冒烟（P95 < 800ms） |
| 预发布 | 数据迁移演练、备份恢复演练、回滚演练 |
| 生产 | 金丝雀 5%→25%→100%；错误率与延迟观察 30 分钟；异常自动回滚 |

### 5.4 上线路径

1. **试点门店**：1 家、10–20 名员工、真实但可控的数据量；保留旧系统只读。
2. **灰度租户**：按租户白名单开启；监控 5xx、同步失败、收款差异。
3. **全量**：完成迁移对账与培训后开放；旧桌面端下架或只读。
4. **回滚**：功能开关关闭 → 前端切回本地模式 → 服务端租户禁用；本地库保留 30 天。

---

## 6. 风险与待确认事项

### 6.1 技术风险

| 编号 | 风险 | 影响 | 可能性 | 应对 |
| --- | --- | --- | --- | --- |
| R01 | 迁移丢数据/关系断裂 | 高 | 中 | 迁移包校验、NDJSON 流式、全量对账、双跑、回滚预案 |
| R02 | RLS 漏配或应用绕过导致跨租户 | 极高 | 中 | 强制 RLS、应用角色无 BYPASSRLS、CI 检查缺 RLS 表、跨租户自动化测试、渗透测试 |
| R03 | 收款/会员余额并发错误 | 高 | 中 | 在线命令、幂等键、行锁、日结、余额对账 |
| R04 | 离线同步冲突导致覆盖 | 中高 | 中高 | 冲突矩阵、关键字段拒绝 LWW、人工合并入口、变更日志 |
| R05 | 大文件上传失败/存储成本失控 | 中 | 高 | 分片断点、SHA-256 去重、配额、生命周期、冷归档 |
| R06 | Dexie v13–v15 重复版本号 | 中 | 中 | 迁移前整理版本、补真实升级测试（非仅 fake-indexeddb） |
| R07 | 审计哈希链成为写入瓶颈 | 中 | 中 | 按租户/按日链、批量写入、异步锚定、分区 |
| R08 | Electron 33 过维护期 + CSP 阻断 API | 中 | 高 | 升级受支持版本；CSP 增加 API/OSS 域；改用 electron-updater |
| R09 | `xlsx@0.18.5` 停更与安全公告 | 中 | 中 | 替换 `exceljs` 或锁定官方新版；导入文件大小/行列限制 |
| R10 | SHA-256 Git 仓库与容器化 CI 兼容 | 中 | 高 | 复用现有手动 checkout；CI 作业单独验证；避免依赖 checkout action |
| R11 | 牙周/病历口径与临床不一致 | 高 | 中 | 临床顾问签字确认；口径版本化；上线前专项验收 |
| R12 | 金额/时区/本地日期混用 | 中 | 中 | 整数分；服务端 `timestamptz`；业务日期显式 `date`；测试覆盖跨时区 |
| R13 | 旧数据重复患者/重复收费 | 中 | 高 | 迁移前数据质量报告；合并工具；差异清单业务确认 |
| R14 | 性能不达标（大租户/影像） | 中 | 中 | 真实样本压测；分页/索引/分区；影像走对象存储与 CDN |
| R15 | 依赖升级连锁反应 | 中 | 中 | 分批升级；lockfile；回归测试；不一次性跳大版本 |

### 6.2 合规与数据安全

> 以下为工程控制建议，不构成法律意见；上线前需法务与合规顾问确认。

| 要求 | 工程控制 |
| --- | --- |
| 身份鉴别（等保） | 唯一账号、强密码、MFA（管理员必选）、登录失败锁定、会话超时 |
| 访问控制 | RBAC + 数据范围 + 字段脱敏；默认拒绝；跨租户 404 |
| 安全审计 | 追加写、哈希链、每日锚定、保留 ≥ 6 个月（建议 5 年）、不可篡改 |
| 数据保密性 | TLS 1.2+、KMS 信封加密、手机号/证件号字段加密、备份加密 |
| 数据完整性 | 版本号、SHA-256、审计链、对象锁 |
| 个人信息保护 | 告知同意、敏感信息单独同意、最小必要、查阅/更正/删除渠道 |
| 病历留存 | 门诊病历自患者最后一次就诊起不少于 15 年（按现行规定与地方要求确认） |
| 电子签名 | 可靠电子签名需身份、意愿、签名与内容绑定；建议接 CA/可信时间戳 |
| 数据出境 | 默认境内存储；如涉及境外访问/备份，单独评估 |
| 等保测评 | 医疗 SaaS 通常二级起步，涉及大量敏感数据建议按三级设计 |
| 泄露通知 | 建立应急响应、影响评估、通知与留痕流程 |
| 日志留存 | 网络日志不少于 6 个月；审计日志独立留存 |
| 医疗宣传 | 不宣称诊断能力；影像/牙周仅供归档与沟通参考 |

### 6.3 待确认事项（需用户拍板）

| 编号 | 问题 | 影响 | 推荐默认 |
| --- | --- | --- | --- |
| Q01 | 租户粒度是"单店"还是"集团-门店"？ | 数据模型、计费、权限 | 租户=集团/独立诊所，门店=诊所；单店也建一个租户 |
| Q02 | 首批上线多少家门店、多少患者、多少影像 GB？ | 迁移窗口、存储与压测 | 先 1 家试点，按 1 万患者/500 GB 影像设计 |
| Q03 | 是否保留桌面端与局域网离线？ | 桌面壳、同步、CSP | 保留桌面端作为云端壳 + 本地缓存；不再支持完全离线营业 |
| Q04 | 是否存在旧系统历史数据与最低留存年限？ | 迁移范围、病历留存 | 迁移近 3 年活跃数据；历史归档只读 |
| Q05 | 会员储值是否对外售卡？是否涉及预付卡备案/存管？ | 会员模块能否上线 | 首批只做"老客户余额记录"，不对外售卡；法务确认后再开放 |
| Q06 | 是否接微信/支付宝/银联？是否需要自动对账？ | 收费模块复杂度 | 首批只记录手工收款方式，不接支付网关 |
| Q07 | 电子签名是否要求 CA 证书/可信时间戳？ | 报告签署法律效力 | 首批"账号+密码+审计+内容哈希"；二期接 CA/时间戳 |
| Q08 | 患者端小程序范围？ | 二期优先级 | 只做报告查看、随访确认、预约申请；不做在线支付 |
| Q09 | 是否要求公有云多租户共享库？还是大客户独立实例？ | 部署与成本 | 默认共享库 + RLS；对合规要求高的客户提供独立实例报价 |
| Q10 | 是否要求等保三级/备案/渗透测试？ | 时间与成本 | 按三级设计，二级起步；上线前完成渗透测试 |
| Q11 | 是否需要多语言/多时区/港澳台或海外？ | 数据模型与部署 | 首批仅简体中文 + Asia/Shanghai |
| Q12 | 数据删除与销户后保留期限？ | 合规与存储 | 销户后业务数据保留 15 年（病历），非病历数据 90 天后删除 |
| Q13 | 是否允许使用境外 SaaS（Sentry/邮件/短信）？ | 数据出境 | 默认使用境内服务或自建 |
| Q14 | 牙周阈值、CAL 规则是否沿用当前默认？ | 临床验收 | 沿用 `attentionPpd=4`、`deepPpd=6`、`stableChangeMm=1`，由临床签字 |
| Q15 | 旧桌面端"界面更新"按钮是否保留？ | 运维与安全 | 移除本机构建逻辑，改为标准自动更新 |

### 6.4 建议的架构决策记录（ADR）

| ADR | 决策 | 状态 |
| --- | --- | --- |
| ADR-001 | 共享库共享 schema + `tenant_id` + RLS | 提议 |
| ADR-002 | 保留 Dexie 作为本地读镜像，不重写页面 | 提议 |
| ADR-003 | 在线优先；资金/库存/签署禁止离线 | 提议 |
| ADR-004 | REST + OpenAPI 3.1，不使用 GraphQL/tRPC | 提议 |
| ADR-005 | NestJS 模块化单体，不拆微服务 | 提议 |
| ADR-006 | 自建认证，保留 OIDC 兼容接口 | 提议 |
| ADR-007 | 对象存储预签名直传，Blob 不入库 | 提议 |
| ADR-008 | 审计哈希链 + 每日 OSS 锚定 | 提议 |

---

## 附录 A：现有代码改造清单（按文件）

| 文件 | 改造内容 | 阶段 |
| --- | --- | --- |
| `src/data/db.ts` | 保留本地镜像表；新增镜像元数据（`lastSyncCursor`、`scope`）；整理 v13–v15 | M0 |
| `src/data/scope.ts`（新增） | 运行时租户/门店/用户/权限 | M0 |
| `src/services/repository.ts` | `baseFields` 读 scope；`outbox` 增加 `clientMutationId`/`baseVersion`；实现推送 | M0–M1 |
| `src/services/session.tsx` | 改为 `/me` + 权限集；保留布尔派生 | M1 |
| `src/services/audit.ts` | 改为服务端写入或随命令提交 | M1 |
| `src/App.tsx` | 登录/门店选择路由；懒加载；权限路由守卫 | M1 |
| `src/services/patientService.ts` | 查重/合并/加密字段走 API；保留校验 | M2 |
| `src/services/checkoutService.ts` | 金额算法保留；创建/收款/退费走 API；幂等键 | M3 |
| `src/services/perioService.ts` | 版本/确认走 API；`teeth`/`sites` 补租户 | M4 |
| `src/services/assetService.ts` | 预签名上传/完成/下载；本地缓存缩略图 | M4 |
| `src/services/reportService.ts` | 签署/发布/PDF 走 API | M4 |
| `src/services/memberWalletService.ts` | 台账/结算走 API；余额对账 | M5 |
| `src/services/inventoryService.ts` | 出库/盘点走 API；行锁与幂等 | M5 |
| `src/services/labService.ts` | 状态/进度走 API；明细规范化 | M5 |
| `src/services/backupService.ts` | 迁移包 v2；版本号注入；NDJSON | M2 |
| `electron/main.cjs` | 加载云端 URL；CSP；自动更新；移除本机构建 | M6 |
| `src/pages/ManagementPages.tsx` | 新增租户/门店/角色/订阅/审计页 | M1–M6 |

## 附录 B：上线检查清单

**功能**

- [ ] 建档 → 预约 → 到院 → 接诊 → 病历 → 划价 → 收款 → 欠费 全链路通过
- [ ] 牙周 32/28 牙位点数正确，确认后不可改，只能新版本
- [ ] 影像上传/断点/下载/删除/去重正确
- [ ] 报告签署/发布/撤回/PDF 正确
- [ ] 会员余额 = 台账求和；充值/退款/积分可追溯
- [ ] 库存不为负；批次效期/FEFO 正确；盘点可追溯
- [ ] 日结金额与收款流水一致

**安全**

- [ ] 跨租户访问全部 404
- [ ] 权限矩阵全量测试通过
- [ ] 手机号/证件号脱敏生效
- [ ] 审计哈希链可验证；数据库角色无 UPDATE/DELETE
- [ ] 登录限流/锁定/MFA 生效
- [ ] 对象存储私有；签名 URL 短时有效
- [ ] 依赖扫描无高危；镜像无 root

**运维**

- [ ] 监控/告警接入；错误率与延迟看板可用
- [ ] 备份任务成功；恢复演练通过
- [ ] 回滚演练通过；功能开关可用
- [ ] 迁移对账报告签字
- [ ] 运行手册/应急联系人与升级路径就绪

---

## 附录 C：与现有 PRD 的差异说明

现有 [口腔SaaS工作台产品需求文档.md](口腔SaaS工作台产品需求文档.md) 已给出"待补齐能力与建议分期"，本方案与其方向一致，差异如下：

1. **优先级调整**：PRD 将"多门店与多租户"放在三期；本方案认为租户字段与 RLS 必须在 M0/M1 一次性做对，否则后期改造成本更高；但"多门店管理台/计费"仍放在 P2。
2. **同步策略明确化**：PRD 提"服务端数据同步与多终端"；本方案明确"在线优先 + 资金/库存/签署不离线"。
3. **认证方案落地**：PRD 提"登录与身份"；本方案给出 Argon2id + JWT + Refresh + MFA + 权限码的具体实现。
4. **迁移路径落地**：复用现有加密备份升级为迁移包 v2，并给出对账 SQL 与切换步骤。
5. **风险补充**：新增 RLS 漏配、SHA-256 CI、Electron CSP、xlsx 停更、Dexie 重复版本号等工程风险。
