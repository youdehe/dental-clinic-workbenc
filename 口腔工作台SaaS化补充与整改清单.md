# 口腔工作台 SaaS 化补充与整改清单

| 项目 | 内容 |
| --- | --- |
| 文档版本 | v1.0 |
| 日期 | 2026-12-15 |
| 代码基线 | `main` @ `8d18edd` |
| 关联文档 | [口腔工作台SaaS化架构方案.md](口腔工作台SaaS化架构方案.md) |
| 文档性质 | 清单与方案；**不修改仓库代码** |
| 用途 | 把总体方案拆成可勾选的新增能力、需改正问题和可执行待办 |

---

## 0. 摘要

### 0.1 三类内容的数量

| 类别 | 数量 | 说明 |
| --- | --- | --- |
| 新增能力 | 29 项 | P0 12 项、P1 10 项、P2 7 项 |
| 需改正问题 | 25 项 | P0 14 项、P1 10 项、P2 1 项；其中 11 项为本次复核补充或细化 |
| 可执行待办 | 24 项 | 按 5 个波次排列，含依赖与验收标准 |

### 0.2 三条结论

1. **先止血，再上云**：在服务端和认证上线前，当前应用必须限制为受控终端、禁止暴露到公网、坚持加密备份；否则任何架构方案都失去意义。
2. **先修数据正确性，再修体验**：`chartNo` 唯一性、收款幂等、`outbox` 消费、审计不可篡改、备份可恢复，这五类问题会直接造成重复患者、重复收款、数据丢失或举证失败，优先于页面性能和代码风格。
3. **租户字段必须一次做对**：`teeth`/`sites` 缺租户、`TENANT_ID`/`CLINIC_ID` 写死、`localStorage` 偏好未按租户隔离，这三件事必须在任何真实数据进入云端前完成，否则后期需要二次迁移。

### 0.3 第一条可以立即启动的待办

**T-01：统一开发服务器事实来源（README / package.json / vite.config.ts）**。

理由：零代码风险、零依赖；它是环境说明、安全边界、CI 与后续所有联调的前提。当前 README 写 `127.0.0.1`，实际却监听 `0.0.0.0`，且文档中的 `dev:lan` 脚本并不存在（详见 B-01）。

---

## 1. 新增能力清单

### 1.1 优先级定义

| 优先级 | 定义 | 处理原则 |
| --- | --- | --- |
| P0 | 上线阻塞、数据安全、资金正确性、跨租户隔离 | 未完成不得导入真实数据、不得对外营业 |
| P1 | 首批上线后 1–2 个迭代内必须补齐，或影响核心体验 | 可与 P0 并行设计，但依赖 P0 地基 |
| P2 | 增值能力、规模化能力、生态对接 | 不阻塞首批上线 |

### 1.2 P0 新增能力

| ID | 能力 | 为什么需要 | 落点（新增/改造） | 验收标准 |
| --- | --- | --- | --- | --- |
| N-P0-01 | 后端服务骨架与 API 契约 | 当前仓库没有任何服务端；多端、集中备份、审计都无从谈起 | 新增 `server/`（NestJS 11 + Fastify 5 + Prisma 6）；`packages/contracts` 生成 OpenAPI 3.1；`/healthz`、`/readyz`、`/metrics` | 服务可启动；OpenAPI 可生成；CI 构建通过 |
| N-P0-02 | 认证与会话 | 现在任何人打开即拥有全部数据，且可任意切换种子员工 | `server/src/modules/auth`；Web 新增 `src/auth/`、`LoginPage`、`RequireAuth`；Argon2id + 短时 JWT + 轮换 Refresh + TOTP | 登录/刷新/登出/锁定/MFA 通过；无本地身份回退 |
| N-P0-03 | RBAC 与数据范围 | 现有只有 5 个角色字符串，无法自定义、无法按门店授权 | `server/src/common/rbac`；`src/auth/permissions.ts`；权限码约 60 个；范围 `SELF/CLINIC/TENANT` | 权限矩阵测试通过；越权返回 403；跨租户返回 404 |
| N-P0-04 | 多租户、门店与 RLS | `tenantId`/`clinicId` 是常量；`teeth`/`sites` 还没有租户字段 | `server/prisma` 增加 `tenant`、`clinic`、`user_clinic_role`；所有租户表加 RLS；前端新增 `src/data/scope.ts` | 每个租户表都有 RLS；直接无 `tenant_id` 查询只返回当前租户 |
| N-P0-05 | 云端数据模型与迁移框架 | 47 张表需要映射到 PostgreSQL，且要可回滚 | `server/prisma/schema.prisma`、`server/prisma/migrations`；`scripts/migrate` | `prisma migrate deploy` 可在空库和存量库执行；expand/contract 通过 |
| N-P0-06 | 主链路 API | 患者、预约、就诊、病历、收费是营业闭环，必须先上 | `server/src/modules/patient`、`scheduling`、`encounter`、`billing`；`src/services/transport.ts` | 建档→预约→接诊→病历→划价→收款 E2E 通过 |
| N-P0-07 | 不可篡改审计 | 现有审计与业务同库，本机可改，不能用于纠纷举证 | `server/src/common/audit`；`audit_event` 分区表；每租户哈希链；每日 OSS 锚定 | 审计只追加；篡改可检测；数据库角色无 UPDATE/DELETE |
| N-P0-08 | 对象存储与影像上传 | 影像存 IndexedDB，清缓存即丢；2 GB 单文件无法可靠备份 | `server/src/modules/asset`；S3/OSS 预签名、分片、SHA-256、缩略图；`src/services/assetService.ts` 改造 | 大文件断点续传；同患者 SHA-256 去重；私有桶签名 URL |
| N-P0-09 | 迁移包 v2、导入 CLI、对账 | 现有备份适合整机恢复，不适合分租户、可分片、可重入的云端迁移 | `src/services/backupService.ts` 升级；`scripts/migrate`；`server/src/modules/admin/import` | 1 万患者/20 万就诊对账 100%；可重复导入；差异清单可查 |
| N-P0-10 | 同步引擎 | `outbox` 只写不消费；多终端会互相覆盖 | `src/data/sync/`（push/pull/bootstrap/conflict）；`server/src/modules/sync`；`change_log` | 断网改预约/病历可恢复；资金/库存/签署禁止离线；冲突可见 |
| N-P0-11 | 部署、CI/CD、监控、备份 | 当前只有 Windows 构建；没有环境、监控、服务端备份 | `infra/docker`、`infra/k8s`、`.github/workflows`；RDS/Redis/OSS/KMS；Prometheus/Grafana/Sentry | staging 可部署；告警可用；恢复演练达标 |
| N-P0-12 | 质量体系 | 无 ESLint/Prettier/E2E；重构风险靠手工回归 | 根目录 ESLint 9 + Prettier 3；Playwright；Testcontainers；CI 门禁 | PR 阻断 lint/type/test；E2E 与租户隔离进入 CI |

### 1.3 P1 新增能力

| ID | 能力 | 为什么需要 | 落点 | 验收标准 |
| --- | --- | --- | --- | --- |
| N-P1-01 | 牙周云端化 | 现有牙周版本化逻辑成熟，是差异化能力；但缺租户字段与确认权限 | `server/src/modules/perio`；`src/services/perioService.ts`；`teeth`/`sites` 补租户 | 192/168 位点正确；确认后不可改，只能新版本 |
| N-P1-02 | 报告 PDF 与签署 | 报告需要正式交付、签署、撤回与留存 | `server/src/modules/report`；Playwright PDF；对象锁；患者端一次性令牌 | PDF 哈希可验；签署人/时间/IP 留痕 |
| N-P1-03 | 随访 | 现有页面可复用，但缺提醒与跨终端状态 | `server/src/modules/followup`；`src/services/followUpService.ts` | 随访计划/完成/逾期正确；权限隔离 |
| N-P1-04 | 会员台账与充值 | 余额是资金，必须服务端台账、幂等、对账 | `server/src/modules/member`；`member_ledger` 追加写；充值与退款 | 余额=台账求和；重复请求只记一笔；冲正可追溯 |
| N-P1-05 | 库房批次与盘点 | 出库、效期、盘点需要服务端锁与批次追踪 | `server/src/modules/inventory`；`inventory_movement` + 行锁；FEFO | 库存不为负；批次效期正确；盘点可追溯 |
| N-P1-06 | 技加工 | 状态机与进度事件需要多端一致 | `server/src/modules/lab`；`lab_order_item` 规范化 | 状态 CAS；进度可追溯；成本口径明确 |
| N-P1-07 | 多门店管理台 | 集团客户需要跨店授权、对比、统一字典 | `server/src/modules/tenant`；前端管理页 | 集团管理员可跨店；门店管理员不能越店 |
| N-P1-08 | PII 加密与字段级脱敏 | 手机号、证件号属敏感个人信息；当前明文存 IndexedDB | 应用层 AES-256-GCM + KMS；盲索引；`patient:pii:read` | 无权限只返回掩码；按手机号精确检索仍可用 |
| N-P1-09 | 打印与模板 | 病历、报告、知情同意书需要正式打印/PDF | 服务端 HTML 模板 + Playwright；`recordTemplates`/`consentTemplates` 云端化 | 分页、页眉页脚、水印、操作人正确 |
| N-P1-10 | 可观测性完善 | 需要定位线上问题、容量与慢查询 | OTel Trace、pino 日志、Prometheus、Sentry、SLS/Loki | 请求可追踪；错误率/延迟/队列积压可告警 |

### 1.4 P2 新增能力

| ID | 能力 | 为什么需要 | 落点 | 验收标准 |
| --- | --- | --- | --- | --- |
| N-P2-01 | 运营分析与绩效 | 现有口径函数可复用，但多端汇总需服务端聚合 | `server/src/modules/analytics`；指标口径版本化；结果缓存 | 指标与手工核对一致；口径版本可追溯 |
| N-P2-02 | 患者端小程序 | 报告查看、随访确认、预约申请是增值入口 | 独立小程序 + 最小权限 API + 一次性令牌 | 只能看本人数据；令牌过期失效 |
| N-P2-03 | 支付/短信/发票 | 减少手工收款与对账成本 | 支付网关、回调幂等、对账任务、短信/发票服务 | 支付回调只入账一次；对账差异可查 |
| N-P2-04 | DICOM 在线 | 目前只归档与本地解码，在线阅片需专业组件与网络方案 | DICOMweb/PACS 评估；不宣称诊断 | 专业验收；不影响首期归档 |
| N-P2-05 | 医保 | 资质、接口、结算规则独立且复杂 | 独立项目与合规评估 | 以医保验收为准 |
| N-P2-06 | 订阅计费 | 多租户商业化需要套餐、配额、到期 | `tenant` 订阅表；配额校验；账单 | 超限拒绝；到期提醒；账单可查 |
| N-P2-07 | 私有化与多区域 | 大客户或合规要求独立部署 | Docker Compose/K8s 交付包；数据驻留配置 | 独立实例可升级、可备份、可审计 |

### 1.5 能力与问题的对应关系

| 新增能力 | 直接解决的问题 |
| --- | --- |
| N-P0-02 | B-12 无认证、B-20 种子员工 |
| N-P0-03 | B-13 硬编码角色 |
| N-P0-04 | B-03 缺租户字段、B-06 租户常量、B-07 病历号并发、B-14 本地偏好 |
| N-P0-06 | B-07 病历号、B-08 收款幂等、B-21 预约并发 |
| N-P0-07 | B-05 审计可改 |
| N-P0-08 | B-24 大文件/Blob 本地存储 |
| N-P0-09 | B-09 备份元数据写死、B-10 备份内存、B-22 合并恢复静默跳过 |
| N-P0-10 | B-02 outbox 不消费 |
| N-P0-11 | B-01 端口文档、B-11 CSP、B-18 桌面更新、B-19 运行时 EOL |
| N-P0-12 | B-16 静态导入、B-17 无 lint/E2E；B-15 xlsx 替换纳入依赖治理 |

---

## 2. 需要改正的问题

> 行号以当前基线为准。本次复核补充或细化的问题汇总见 2.4。

### 2.1 P0：上线阻塞、安全或数据正确性

| ID | 问题 | 文件位置 | 影响 | 修正建议 |
| --- | --- | --- | --- | --- |
| B-01 | README 的监听地址与实际不一致，且引用了不存在的 `dev:lan` | [README.md L33](README.md#L33)、[README.md L103](README.md#L103)、[package.json L9-L11](package.json#L9-L11)、[vite.config.ts L12-L15](vite.config.ts#L12-L15) | 实际监听 `0.0.0.0:5180`，文档却写 `127.0.0.1`；用户可能把无认证系统暴露到局域网；新人按文档执行会失败 | 默认改为 `127.0.0.1`；确需局域网时提供显式 `dev:lan`（`0.0.0.0`）并在 README 给出警告；`package.json`、`vite.config.ts`、README 三处保持一致 |
| B-02 | `outbox` 只写不消费，没有重试、死信、可见状态 | [repository.ts L52-L69](src/services/repository.ts#L52-L69)、[db.ts L104](src/data/db.ts#L104)、[db.ts L124](src/data/db.ts#L124) | 变更被标记为待同步却永远不发送；未来接入同步时会丢数据；重复 `UPSERT` 只合并 `PENDING`，状态变化后会产生重复项 | 实现 `src/data/sync/` 消费者；补 `clientMutationId`、`baseVersion`、`lastError`、`nextRetryAt`、`DEAD`；指数退避 + 死信 + 顶栏状态；在同步未上线前用特性开关关闭写入 |
| B-03 | `ToothRecord`、`SiteRecord` 没有 `tenantId` / `clinicId` | [types.ts L315-L350](src/domain/types.ts#L315-L350)、[db.ts L117-L118](src/data/db.ts#L117-L118) | 无法做行级隔离；跨租户查询只能靠 join 间接过滤；迁移时归属不明确 | Dexie v21 与 PostgreSQL 同步增加字段；由 `examVersionId` 回填；建 `(tenant_id, clinic_id, exam_version_id)` 索引；纳入 RLS |
| B-04 | Dexie `v13`、`v14`、`v15` 各声明两次 | [db.ts L177-L199](src/data/db.ts#L177-L199) | Dexie 会合并同版本号 schema，但注释与实际结构错位；`fake-indexeddb` 测试可能掩盖真实浏览器升级问题 | 每个版本号只保留一处；补真实 Chromium 升级测试（v20 固定数据 → 新版本）；测试断言表、索引、行数不变 |
| B-05 | 审计与业务同库，本机可修改 | [audit.ts L37](src/services/audit.ts#L37)、[db.ts L123](src/data/db.ts#L123) | 任何能打开 DevTools 或复制数据库的人都能改审计；无法用于医疗纠纷举证；不满足等保"安全审计" | 审计改为服务端追加写；`audit_event` 分区 + 每租户哈希链 + 每日 OSS 对象锁锚定；数据库角色只授予 INSERT；本地只保留待上传缓冲 |
| B-06 | 租户/门店是编译期常量 | [db.ts L231-L235](src/data/db.ts#L231-L235)、[repository.ts L22-L32](src/services/repository.ts#L22-L32) | 所有数据都写死为 `local-tenant` / `local-clinic`；SaaS 无法多租户；多门店无法区分 | 新增 `src/data/scope.ts`；登录后设置运行时范围；服务端以 Token 覆盖客户端传值；迁移时做租户/门店映射 |
| B-07 | 病历号唯一性检查在事务外，且区分大小写；前端用 localStorage 生成序号 | [patientService.ts L100-L101](src/services/patientService.ts#L100-L101)、[patientService.ts L120](src/services/patientService.ts#L120)、[PatientFormModal.tsx L26-L44](src/components/PatientFormModal.tsx#L26-L44)、[db.ts L113](src/data/db.ts#L113) | 两个标签页/两台设备可同时创建相同病历号；`A001` 与 `a001` 可并存；清缓存后序号重置；患者、病历、账单可能挂错档案 | 数据库唯一索引 `(tenant_id, clinic_id, chart_no)`；服务端事务内校验并统一大小写；病历号由服务端序列或租户配置生成；前端序号只作提示 |
| B-08 | 普通应收收款没有支付级幂等键，只有会员结算有 | [checkoutService.ts L330-L372](src/services/checkoutService.ts#L330-L372)、[checkoutService.ts L369-L371](src/services/checkoutService.ts#L369-L371) | 双击、超时重试、网络重发可重复记收款/财务流水；现金/银行卡支付尤其危险 | 收款接口强制 `Idempotency-Key`；`payment(tenant_id, idempotency_key)` 唯一；同键同请求返回原结果，同键不同金额返回 409；前端按钮防抖只作辅助 |
| B-09 | 备份/迁移元数据写死：`appVersion: '0.1.0'`、`clinicName: '本门诊'`、`tenantId: 'local-tenant'` | [backupService.ts L133-L135](src/services/backupService.ts#L133-L135)、[backupService.ts L263-L267](src/services/backupService.ts#L263-L267) | 迁移包无法判断真实版本与租户；恢复/导入报告诊所名错误；版本兼容检查失真 | 构建时注入 `APP_VERSION`；从运行时 scope 读取租户/门店/诊所名；迁移包 manifest 增加 `sourceSystem`、`sourceVersion`、`target` |
| B-10 | 备份/恢复全量读入内存，且使用同步 ZIP | [backupService.ts L111-L143](src/services/backupService.ts#L111-L143)、[backupService.ts L170-L175](src/services/backupService.ts#L170-L175) | 47 张表 + 影像全部进内存；`zipSync`/`unzipSync` 阻塞主线程；真实门诊数据量下会卡死或 OOM；2 GB 单文件风险更高 | 改为 NDJSON 流式导出 + 流式 ZIP + Worker；导入分片、可中断； interim 对超过阈值（如 500 MB）的备份给出警告并禁止在高峰执行；最终由服务端备份承接 |
| B-11 | Electron CSP 只允许 `connect-src 'self' clinic: data: blob:` | [main.cjs L610-L623](electron/main.cjs#L610-L623) | SaaS 版桌面端无法请求 HTTPS API、对象存储、短信/支付回跳；表现为"网页正常、桌面端全部请求失败" | 按环境注入 API 域、OSS 域；保留 `clinic:` 仅用于本地资源；打包后做一次真实登录/上传/下载验证；不要把 `https:` 全放开 |
| B-12 | 会话身份来自 localStorage，可任意切换种子员工，无密码/过期/吊销 | [session.tsx L19](src/services/session.tsx#L19)、[session.tsx L33](src/services/session.tsx#L33)、[seed.ts L14-L18](src/data/seed.ts#L14-L18) | 终端前任何人可切换为管理员；无登录审计；离职员工无法吊销；不满足最小权限 | 接入 N-P0-02；删除 `local.currentUserId` 身份用途；本地只缓存只读资料；会话空闲/绝对超时；支持吊销全部会话 |
| B-13 | 权限判断硬编码角色字符串，且只在前端/服务层零散判断 | [repository.ts L38-L50](src/services/repository.ts#L38-L50) | 无法自定义角色；无法按门店授权；前后端规则易漂移；新增岗位要改代码 | 改为权限码 + 数据范围；服务端 Guard 强制；前端只做展示；把 `assertCanConfirm`/`assertCanSign` 替换为 `@RequirePermission('perio:confirm')` 等 |
| B-14 | 用户/租户偏好散落在 localStorage，未按租户/用户隔离，也未进备份 | [patientService.ts L14-L29](src/services/patientService.ts#L14-L29)、[PatientsPage.tsx L38](src/pages/PatientsPage.tsx#L38)、[PatientFormModal.tsx L30-L40](src/components/PatientFormModal.tsx#L30-L40)、[PatientFormModal.tsx L509-L515](src/components/PatientFormModal.tsx#L509-L515)、[analyticsLayoutService.ts L278-L281](src/services/analyticsLayoutService.ts#L278-L281)、[AppShell.tsx L184](src/components/AppShell.tsx#L184) | 换设备丢自定义分组/最近患者/分析布局；共用终端会串租户偏好；病历号序列随缓存重置 | 偏好键加 `tenantId/userId` 前缀；重要偏好（分组、序号规则）上服务端；登出清理；纳入备份/迁移清单 |

### 2.2 P1：重要但非立即阻塞

| ID | 问题 | 文件位置 | 影响 | 修正建议 |
| --- | --- | --- | --- | --- |
| B-15 | `xlsx@0.18.5` 已停更，存在历史安全公告 | [package.json L67](package.json#L67)、[legacyClinicImportService.ts L1](src/services/legacyClinicImportService.ts#L1) | 导入不可信 Excel 时有解析漏洞风险；npm 版本不再修复 | 改用 `exceljs@4.4.x`，或从 SheetJS 官方源锁定 ≥0.20.x；限制文件大小/行列数；放 Worker 解析 |
| B-16 | `App.tsx` 静态导入全部页面，影像/三维/分析进入主包 | [App.tsx L6-L35](src/App.tsx#L6-L35) | 首屏体积大；弱网/低配诊所电脑启动慢；影像库拖累非影像用户 | 按路由 `React.lazy` + Suspense；`manualChunks` 拆 cornerstone/three/analytics；用构建分析验证 |
| B-17 | 无 ESLint、无 Prettier、无 E2E | `package.json` scripts、仓库根目录 | 风格与类型问题靠人工；重构无回归网；SaaS 改造期风险放大 | ESLint 9 + typescript-eslint + Prettier 3；Playwright；CI 阻断；先只对新增/改动文件强制，逐步全量 |
| B-18 | 桌面端保留"从源码重建"通道，且默认源码目录写死 | [main.cjs L17](electron/main.cjs#L17)、[main.cjs L233-L355](electron/main.cjs#L233-L355)、[AppShell.tsx L27](src/components/AppShell.tsx#L27) | 客户端可触发本机 `tsc/vite` 构建；结果不可复现；SaaS 环境无源码会报错；存在供应链与提权风险 | SaaS 版移除 `desktop:sync`；改用签名 `electron-updater`；源码构建只保留在开发模式；删除硬编码 `H:\...` 路径 |
| B-19 | 运行基线仍允许 Node 20，Electron 33 已过维护期 | [package.json L76](package.json#L76)、[README.md L31](README.md#L31) | Node 20 已 EOL；Electron 33 缺少安全补丁；新依赖可能不兼容；打包工具链老化 | 基线改为 Node 22/24 LTS + 当前受支持 Electron + 对应 electron-builder；先做原生依赖与打印兼容测试 |
| B-20 | 首次启动写入 4 个种子员工，作为真实账号使用 | [seed.ts L14-L18](src/data/seed.ts#L14-L18)、[main.tsx L12](src/main.tsx#L12) | 演示账号可能成为线上账号；无法审计真实操作人；密码为空 | 云端不 seed 员工；迁移时映射为真实账号并强制改密；首启改为"创建管理员"引导 |
| B-21 | 预约冲突只在 service 层做内存检查，数据库无唯一约束；未考虑椅位资源 | [appointmentBoardService.ts L84-L96](src/services/appointmentBoardService.ts#L84-L96)、[db.ts L114](src/data/db.ts#L114) | 多标签/多设备可同时预约同一医生同一时段；椅位冲突无法发现 | 服务端事务 + 部分唯一索引 `(tenant_id, clinic_id, dentist_id, scheduled_at) WHERE status <> 'CANCELLED'`；增加 `chair_id` 与椅位冲突检查 |
| B-22 | 备份"合并恢复"静默跳过已存在记录，不报告差异 | [backupService.ts L232-L247](src/services/backupService.ts#L232-L247) | 用户以为已恢复，实际保留旧记录；无法判断哪些未恢复 | 返回 `restored/skipped/conflicted` 计数；UI 明确提示；提供"替换恢复"选项；写审计 |
| B-23 | `patientTags` 没有唯一约束 | [db.ts L178](src/data/db.ts#L178) | 同名标签可重复；筛选/统计口径不一致 | 本地与云端都加 `(tenant_id, clinic_id, name)` 唯一；合并重复标签 |
| B-24 | 单文件上限 2 GB，Blob 存 IndexedDB，上传/备份无分片 | [assetService.ts L7](src/services/assetService.ts#L7)、[assetService.ts L70-L71](src/services/assetService.ts#L70-L71)、[db.ts L125](src/data/db.ts#L125) | 大影像/模型上传占内存；浏览器配额不足导致失败；备份体积不可控 | 走对象存储分片/断点；本地只缓存缩略图；上传前检查配额；服务端做生命周期与配额 |

### 2.3 P2：低风险但应记录

| ID | 问题 | 文件位置 | 影响 | 修正建议 |
| --- | --- | --- | --- | --- |
| B-25 | `AppMeta` 以 `key` 为主键，缺少租户维度 | [db.ts L126](src/data/db.ts#L126) | 多租户共库时全局键冲突；备份恢复可能覆盖其他租户设置 | 云端改为 `tenant_setting(tenant_id, key)`；本地 meta 只存设备级状态 |

### 2.4 本次复核补充或细化的问题（汇总）

以下条目在上一版方案中未单列或证据不足，本次补充文件/行号与判断：

1. **B-08 收款幂等缺口**：`receiveReceivablePaymentWithSettlement` 只对 `memberPayment.idempotencyKey` 查重；纯现金/银行卡收款没有幂等键，重复提交会重复入账。
2. **B-09 备份元数据写死**：`appVersion`、`clinicName`、`tenantId` 三处硬编码，迁移包与恢复报告不可信。
3. **B-10 备份内存与同步 ZIP**：全表 + 全 Blob 进内存，`zipSync/unzipSync` 阻塞主线程，真实数据量下不可用。
4. **B-07 病历号并发与大小写**：查重在事务外、区分大小写、前端 localStorage 序号，三个问题叠加可产生重复病历号。
5. **B-14 本地偏好未隔离**：自定义分组、最近患者、分析布局、病历号序列都在 localStorage，换设备丢失且可能串租户。
6. **B-22 合并恢复静默跳过**：恢复结果没有差异报告，用户无法判断数据是否真的恢复。
7. **B-24 2 GB 单文件 + Blob 本地存储**：上传、备份、恢复都在内存中处理，缺少分片与配额。
8. **B-18 桌面端源码重建通道**：`desktop:sync` 可在客户端触发本机构建，SaaS 化后应移除。
9. **B-20 种子员工**：演示账号没有密码，却可作为真实操作人。
10. **B-23 标签无唯一约束**：同名标签可重复，影响筛选与统计。
11. **B-25 `AppMeta` 无租户维度**：多租户共库时会冲突。

### 2.5 过渡期安全措施（服务端与认证上线前）

这些不是最终方案，而是在 N-P0-02 完成前必须执行的止血措施：

| 措施 | 执行方式 | 验收 |
| --- | --- | --- |
| 禁止公网暴露 | `npm run dev` 改为仅 `127.0.0.1`，或在防火墙阻断 5180；需要局域网时使用白名单 | 外网扫描 5180 不可达 |
| 终端受控 | 专用电脑 + 操作系统账号 + 屏幕锁 + 磁盘加密（BitLocker/FileVault） | 丢失设备无法直接读取 IndexedDB |
| 每日加密备份 | 使用现有 `.clinicbak` + 强口令，异机/离线保存 | 每周至少一次恢复演练 |
| 物理与账号管理 | 禁止共用系统账号；离职即更换系统账号并转移数据 | 有账号清单与交接记录 |
| 操作留痕 | 现有审计只能作为参考，关键收款/退款保留纸质或截图 | 财务可复核 |

---

## 3. 可直接执行的待办清单

### 3.1 执行波次

| 波次 | 目标 | 包含待办 | 前置条件 |
| --- | --- | --- | --- |
| W0 止血与基线 | 文档一致、可回滚、可验证 | T-01、T-02 | 无 |
| W1 本地正确性 | 不改服务端也能修的数据正确性问题 | T-03～T-10 | W0 完成 |
| W2 平台地基 | 服务端、认证、权限、租户、审计 | T-11～T-18 | W0 完成；T-03/T-09 完成 |
| W3 迁移与同步 | 把真实数据安全搬上云 | T-19～T-21 | W2 完成 |
| W4 模块与上线 | 临床/资金模块、部署、灰度 | T-22～T-24 | W3 完成 |

> T-11（CSP/Electron）与 T-12（xlsx）可与 W1 并行，不依赖服务端。

### 3.2 待办表

| ID | 待办 | 优先级 | 依赖 | 验收标准 |
| --- | --- | --- | --- | --- |
| T-01 | 统一开发服务器事实来源：README、`package.json`、`vite.config.ts` | P0 | 无 | `npm run dev`/`preview` 默认 `127.0.0.1:5180`；`npm run dev:lan` 显式 `0.0.0.0:5180`；README 与脚本一致并有"无认证、勿公网"警告；只改文档/脚本 |
| T-02 | 建立整改基线：打 tag、导出完整加密备份、记录依赖与表清单 | P0 | 无 | tag 可检出；备份可 `inspectBackup` 通过；表清单 47 张与行数留档 |
| T-03 | 整理 Dexie v13–v15 重复声明，补真实浏览器升级测试 | P0 | T-02 | 每个版本号唯一；v20→v21 升级后表/索引/行数一致；Chromium 测试通过 |
| T-04 | 引入 ESLint 9 + Prettier 3，先对改动文件强制 | P0 | T-02 | `npm run lint` 通过；CI 阻断新增问题；不产生大规模格式化 diff |
| T-05 | 修复病历号唯一性：事务内校验、大小写归一、唯一索引 | P0 | T-03 | 并发创建同号只成功一个；`A001`/`a001` 视为同号；清 localStorage 不影响生成 |
| T-06 | 为普通收款增加支付级幂等键与唯一约束 | P0 | T-03 | 同键重试只记一笔；同键不同金额 409；收款/流水/审计各一条 |
| T-07 | 备份元数据去硬编码：版本、诊所名、租户/门店 | P0 | T-02 | manifest 与迁移 JSON 字段来自运行时；版本与 `package.json` 一致 |
| T-08 | 备份/恢复流式化方案落地：NDJSON + 流式 ZIP + Worker | P0 | T-02、T-07 | 500 MB 样本不 OOM、不冻结 UI；中断可续；哈希校验通过 |
| T-09 | 为 `teeth`/`sites` 补租户字段并引入运行时 scope | P0 | T-03 | 每行都有 tenant/clinic；旧数据回填 100%；`baseFields` 不再引用常量 |
| T-10 | 设计并实现 `outbox` 消费者最小闭环（或明确关闭） | P0 | T-03、T-09 | PENDING→PUSHED；失败退避；死信可见；重复提交不产生重复实体 |
| T-11 | 修正 Electron CSP，移除源码重建通道，规划签名更新 | P1 | T-02 | 打包端可登录/上传/下载；`desktop:sync` 仅开发模式；更新包签名验证 |
| T-12 | 替换 `xlsx` 为 `exceljs` 或官方新版，补导入限制 | P1 | T-02 | 旧 Excel 导入回归通过；10 MB/5 万行限制生效；依赖扫描无高危 |
| T-13 | 后端骨架：NestJS + Fastify + Prisma + OpenAPI + health | P0 | T-04 | `server` 可构建/启动；OpenAPI 生成；空库迁移成功 |
| T-14 | 认证与会话：登录、刷新轮换、登出、锁定、MFA | P0 | T-13 | 登录/刷新/吊销测试通过；无 localStorage 身份回退 |
| T-15 | RBAC：权限码、角色、数据范围、服务端 Guard | P0 | T-14 | 权限矩阵测试通过；前端隐藏与服务端 403 一致 |
| T-16 | 多租户与 RLS：tenant/clinic/user_clinic_role + 全表策略 | P0 | T-13、T-09 | 跨租户 404；应用角色无 BYPASSRLS；缺 RLS 表 CI 告警 |
| T-17 | 主链路 API：患者、排班预约、就诊病历、划价收款 | P0 | T-14、T-15、T-16 | E2E 全链路通过；金额服务端重算；并发收款不超收 |
| T-18 | 不可篡改审计：追加表、哈希链、每日锚定、查询页 | P0 | T-16 | 篡改可检测；数据库角色无 UPDATE/DELETE；审计查询按权限 |
| T-19 | 迁移包 v2 + 导入 CLI + 全量对账 + 回滚演练 | P0 | T-17 | 1 万患者/20 万就诊对账 100%；可重复导入；回滚成功 |
| T-20 | 同步引擎：bootstrap/push/pull/冲突矩阵/状态 UI | P1 | T-10、T-17 | 断网改预约/病历可恢复；资金/库存/签署强制在线 |
| T-21 | 对象存储：预签名、分片、SHA-256、缩略图、生命周期 | P1 | T-13、T-08 | 大文件断点续传；去重；私有桶；配额生效 |
| T-22 | 部署与运维：staging、CI/CD、监控、告警、备份恢复 | P1 | T-13 | staging 可部署；RPO 15 分钟/RTO 4 小时演练达标 |
| T-23 | 测试体系：API 集成、租户隔离、权限矩阵、Playwright E2E | P0 | T-13 | CI 全绿；跨租户/越权用例常态化 |
| T-24 | 模块补齐：牙周、报告、随访、会员、库房、技加工 | P1/P2 | T-17、T-21 | 各模块验收标准见架构方案 4.2/4.3 |

### 3.3 第一条立即启动的待办：T-01

**目标**：让"开发服务器监听哪里"只有一个事实来源，消除文档与实际行为不一致。

**范围**：

- `README.md`：明确 `dev` 默认 `127.0.0.1`、`dev:lan` 为 `0.0.0.0`，并与脚本一致；增加安全警告。
- `package.json`：确认 `dev`/`preview` 的 host/port；若保留局域网访问，补 `dev:lan` 脚本或明确删除文档引用。
- `vite.config.ts`：与脚本保持一致；避免三处各写一套。
- 不改业务代码、不改数据库、不改 UI。

**执行步骤**：

1. 运行 `npm run dev`，用 `ss -lntp | grep 5180` 确认实际监听地址。
2. 对照 README 第 33、103 行，列出不一致点。
3. 决定产品策略：建议默认仅本机；确需局域网时使用显式 `dev:lan`。
4. 更新文档与脚本；在 README 增加"当前无认证，禁止公网暴露"的显著警告。
5. 提交一个只含文档/脚本的 PR，附 `ss` 输出作为证据。

**验收标准**：

- [ ] `npm run dev` 与 README 描述完全一致。
- [ ] 仓库中不再出现 `dev:lan` 的无效引用，或该脚本真实存在。
- [ ] README 有明确的安全边界说明。
- [ ] PR 不包含 `src/` 业务代码变更。

**风险**：极低。唯一需要注意的是不要把"默认局域网"当成安全方案；无认证状态下应默认本机。

### 3.4 完成定义（DoD）

每个整改项完成需同时满足：

1. **可复现**：修复前有失败用例/截图/命令输出。
2. **有测试**：单测或集成测试覆盖；数据类问题有对账。
3. **不回归**：`npm test`、`npm run build` 通过；涉及服务端的跑集成测试。
4. **有记录**：更新相关文档/变更说明；数据变更需备份与回滚步骤。
5. **有审计**：涉及资金、权限、病历、恢复的操作必须留痕。

---

## 4. 验收与回归矩阵

| 问题 | 测试/验收方式 | 环境 |
| --- | --- | --- |
| B-01 端口文档 | `ss -lntp` + README 对照 | 本地 |
| B-02 outbox | 断网创建预约 → 恢复网络 → 只同步一次 | 本地 + staging |
| B-03 租户字段 | SQL 检查空值；RLS 跨租户查询 | PostgreSQL |
| B-04 Dexie 版本 | v20 固定数据升级到 v21，表/索引/行数断言 | Chromium + fake-indexeddb |
| B-05 审计 | 尝试 UPDATE/DELETE 失败；篡改一行后验链失败 | PostgreSQL |
| B-06 租户常量 | 两个租户登录，数据互不可见 | staging |
| B-07 病历号 | 两标签并发创建同号；大小写变体 | 本地 + staging |
| B-08 收款幂等 | 同键重试 10 次，只产生 1 笔 payment | staging |
| B-09 备份元数据 | manifest 版本/诊所/租户与运行时一致 | 本地 |
| B-10 备份内存 | 500 MB 样本导出/恢复，内存峰值与 UI 响应 | 本地 |
| B-11 CSP | 打包端登录、上传、下载、刷新 | Windows 安装包 |
| B-12 会话 | 未登录访问业务路由被拦截；登出后 Token 失效 | staging |
| B-13 权限 | 权限矩阵全量用例；前端隐藏与服务端一致 | staging |
| B-14 本地偏好 | 切换租户/用户后偏好不串；换设备可恢复重要偏好 | 本地 + staging |
| B-15 xlsx | 旧 Excel 导入回归 + 恶意大文件限制 | 本地 |
| B-16 包体 | 构建分析：影像/三维不在主 chunk | 本地 |
| B-17 lint/E2E | CI 阻断 + Playwright 主链路 | CI |
| B-18 桌面更新 | 安装包自动更新；源码通道不可用 | Windows |
| B-19 运行时 | Node/Electron 升级后构建、打印、扫码回归 | Windows |
| B-20 种子员工 | 云端首启无演示账号；迁移账号需改密 | staging |
| B-21 预约并发 | 两终端同时预约同一医生同一时段，只成功一个 | staging |
| B-22 合并恢复 | 恢复报告含 restored/skipped/conflicted | 本地 |
| B-23 标签唯一 | 重复标签创建被拒绝或合并 | 本地 + staging |
| B-24 大文件 | 2 GB 文件断点续传、配额拒绝、缩略图 | staging |

---

## 5. 不建议现在做的事

1. **不要在没有备份和 tag 的情况下改 Dexie schema**。B-03/B-04 都涉及本地库升级，必须先有可回滚快照。
2. **不要先做页面美化或大规模组件重构**。当前风险在数据正确性与安全，不在视觉。
3. **不要为了"快"而把租户字段做成可选**。一旦允许空租户数据进入云端，后续无法可靠回填。
4. **不要先接支付网关**。收款幂等、日结、对账没做好之前，接支付只会放大资金风险。
5. **不要保留桌面端源码重建通道**。SaaS 客户端不应具备本机构建能力。
6. **不要用 `0.0.0.0` + 无认证作为"临时上线"方案**。这是当前最大的暴露面。

---

## 6. 风险与假设

| 项 | 说明 |
| --- | --- |
| 假设：现有数据量 | 以 1 万患者、20 万就诊、500 GB 影像作为首轮设计与演练基线；实际以迁移前盘点为准 |
| 假设：租户粒度 | 租户=集团/独立诊所，门店=诊所；单店客户也建一个租户 |
| 假设：桌面端 | 保留 Electron 作为云端壳 + 本地缓存，不再支持完全离线营业 |
| 风险：整改与业务并行 | 建议冻结 schema 变更窗口；所有修正在分支进行，按波次合并 |
| 风险：修复引入新问题 | B-07/B-08/B-21 涉及业务语义，必须带回归用例与对账 |
| 风险：备份流式化工作量大 | 可先做"阈值保护 + 服务端备份"，再做完整流式导出 |
| 风险：等保/合规 | 本清单是工程控制，不替代法务、等保测评与电子签名合规评估 |

---

## 附录 A：复核命令

```bash
# 确认监听地址
npm run dev
ss -lntp | grep 5180

# 确认测试与构建基线
npm test
npm run build

# 检索硬编码租户/门店
grep -rn "local-tenant\|local-clinic\|TENANT_ID\|CLINIC_ID" src electron

# 检索本地存储键
grep -rn "localStorage" src --include=*.ts --include=*.tsx | grep -v test

# 检索 outbox 使用点
grep -rn "outbox\|queueUpsert" src --include=*.ts --include=*.tsx | grep -v test

# 检索角色硬编码
grep -rn "DENTIST\|ADMIN\|QUALITY\|RECEPTION\|ASSISTANT" src/services src/components --include=*.ts --include=*.tsx | head -50

# 确认依赖版本
npm ls xlsx electron vite react dexie --depth=0
```

## 附录 B：与总体方案的关系

- 本清单是 [口腔工作台SaaS化架构方案.md](口腔工作台SaaS化架构方案.md) 的执行版：总体方案回答"目标是什么、为什么"，本清单回答"先做什么、改哪里、怎么验收"。
- 新增能力编号 N-P0/N-P1/N-P2 对应总体方案第 2、4 章；问题编号 B-xx 对应第 1.6 节并做了补充；待办编号 T-xx 对应第 5 章里程碑。
- 若两者冲突，以本清单的**问题位置与验收标准**为准；架构取舍仍以总体方案为准。
