import Dexie, { type EntityTable } from 'dexie';
import type {
  AppMeta,
  AuditEvent,
  ClinicalAsset,
  Encounter,
  EncounterConsent,
  ExamVersion,
  FinanceTransaction,
  FollowUp,
  InventoryItem,
  InventoryBatch,
  InventoryMovement,
  InventoryRecognitionRule,
  MaterialCatalogItem,
  LabOrder,
  LabProgressEvent,
  LabFactory,
  LabFactoryPrice,
  LabReconciliation,
  LabProject,
  Patient,
  PatientTag,
  FamilyRelationType,
  PatientFamilyRelation,
  PeriodontalExam,
  Report,
  ReportVersion,
  SiteRecord,
  SyncOutboxItem,
  ToothRecord,
  User,
  Clinic,
  RecordTemplate,
  RecordPhrase,
  RecordPhraseDirectory,
  ConsentTemplate,
  TreatmentItem,
  TechnicalRegionalPrice,
  TechnicalPriceBatch,
  OfficialPriceNotice,
  TechnicalPriceSyncState,
  RecordTemplateType,
  Consultation,
  ChargeCategory,
  ChargePackage,
  ChargeMethod,
  DoctorSchedule,
  Receivable,
  ReceivableSubmission,
  Membership,
  MemberAccount,
  MemberLedgerEntry,
  MemberSettlement,
  MemberSettings,
  MemberPlan,
  CouponTemplate,
  CouponInstance,
  CouponGrantRule,
  CouponGrantRun,
  OralExam,
  OnlinePlatformProfile,
  OnlineWorkItem,
} from '@/domain/types';
import type {
  DisinfectionCycle, DisinfectionDevice, DisinfectionImport, DisinfectionMonitoring,
  DisinfectionPack, DisinfectionReport, DisinfectionUsage,
} from '@/domain/disinfection';
import type { RoutineTask, RoutineTaskTemplate, RoutineTraining } from '@/domain/routine';
import type { TaxPeriodInput, TaxPolicy, TaxProfile } from '@/domain/taxAnalysis';
import type { FunctionalModule, IntegrationDataSource, IntegrationIngestRun } from '@/domain/integration';

export interface FileBlob {
  id: string;
  blob: Blob;
  fileName: string;
  sha256: string;
  createdAt: string;
}

export class ClinicDatabase extends Dexie {
  clinics!: EntityTable<Clinic, 'id'>;
  users!: EntityTable<User, 'id'>;
  patients!: EntityTable<Patient, 'id'>;
  patientTags!: EntityTable<PatientTag, 'id'>;
  familyRelationTypes!: EntityTable<FamilyRelationType, 'id'>;
  familyRelations!: EntityTable<PatientFamilyRelation, 'id'>;
  encounters!: EntityTable<Encounter, 'id'>;
  oralExams!: EntityTable<OralExam, 'id'>;
  exams!: EntityTable<PeriodontalExam, 'id'>;
  examVersions!: EntityTable<ExamVersion, 'id'>;
  teeth!: EntityTable<ToothRecord, 'id'>;
  sites!: EntityTable<SiteRecord, 'id'>;
  assets!: EntityTable<ClinicalAsset, 'id'>;
  reports!: EntityTable<Report, 'id'>;
  reportVersions!: EntityTable<ReportVersion, 'id'>;
  followUps!: EntityTable<FollowUp, 'id'>;
  inventoryItems!: EntityTable<InventoryItem, 'id'>;
  materialCatalog!: EntityTable<MaterialCatalogItem, 'id'>;
  inventoryMovements!: EntityTable<InventoryMovement, 'id'>;
  inventoryBatches!: EntityTable<InventoryBatch, 'id'>;
  inventoryRecognitionRules!: EntityTable<InventoryRecognitionRule, 'id'>;
  receivables!: EntityTable<Receivable, 'id'>;
  receivableSubmissions!: EntityTable<ReceivableSubmission, 'id'>;
  memberships!: EntityTable<Membership, 'id'>;
  memberAccounts!: EntityTable<MemberAccount, 'id'>;
  memberLedger!: EntityTable<MemberLedgerEntry, 'id'>;
  memberSettlements!: EntityTable<MemberSettlement, 'id'>;
  memberSettings!: EntityTable<MemberSettings, 'id'>;
  memberPlans!: EntityTable<MemberPlan, 'id'>;
  couponTemplates!: EntityTable<CouponTemplate, 'id'>;
  couponInstances!: EntityTable<CouponInstance, 'id'>;
  couponGrantRules!: EntityTable<CouponGrantRule, 'id'>;
  couponGrantRuns!: EntityTable<CouponGrantRun, 'id'>;
  onlinePlatformProfiles!: EntityTable<OnlinePlatformProfile, 'id'>;
  onlineWorkItems!: EntityTable<OnlineWorkItem, 'id'>;
  taxProfiles!: EntityTable<TaxProfile, 'id'>;
  taxPeriodInputs!: EntityTable<TaxPeriodInput, 'id'>;
  taxPolicies!: EntityTable<TaxPolicy, 'id'>;
  routineTaskTemplates!: EntityTable<RoutineTaskTemplate, 'id'>;
  routineTasks!: EntityTable<RoutineTask, 'id'>;
  routineTrainings!: EntityTable<RoutineTraining, 'id'>;
  disinfectionDevices!: EntityTable<DisinfectionDevice, 'id'>;
  disinfectionCycles!: EntityTable<DisinfectionCycle, 'id'>;
  disinfectionMonitoring!: EntityTable<DisinfectionMonitoring, 'id'>;
  disinfectionReports!: EntityTable<DisinfectionReport, 'id'>;
  disinfectionPacks!: EntityTable<DisinfectionPack, 'id'>;
  disinfectionUsages!: EntityTable<DisinfectionUsage, 'id'>;
  disinfectionImports!: EntityTable<DisinfectionImport, 'id'>;
  integrationDataSources!: EntityTable<IntegrationDataSource, 'id'>;
  integrationIngestRuns!: EntityTable<IntegrationIngestRun, 'id'>;
  functionalModules!: EntityTable<FunctionalModule, 'id'>;
  labOrders!: EntityTable<LabOrder, 'id'>;
  labProjects!: EntityTable<LabProject, 'id'>;
  labFactoryPrices!: EntityTable<LabFactoryPrice, 'id'>;
  labReconciliations!: EntityTable<LabReconciliation, 'id'>;
  labProgressEvents!: EntityTable<LabProgressEvent, 'id'>;
  labFactories!: EntityTable<LabFactory, 'id'>;
  treatmentItems!: EntityTable<TreatmentItem, 'id'>;
  technicalRegionalPrices!: EntityTable<TechnicalRegionalPrice, 'id'>;
  technicalPriceBatches!: EntityTable<TechnicalPriceBatch, 'id'>;
  officialPriceNotices!: EntityTable<OfficialPriceNotice, 'id'>;
  technicalPriceSyncStates!: EntityTable<TechnicalPriceSyncState, 'id'>;
  chargeCategories!: EntityTable<ChargeCategory, 'id'>;
  chargePackages!: EntityTable<ChargePackage, 'id'>;
  chargeMethods!: EntityTable<ChargeMethod, 'id'>;
  doctorSchedules!: EntityTable<DoctorSchedule, 'id'>;
  financeTransactions!: EntityTable<FinanceTransaction, 'id'>;
  recordTemplates!: EntityTable<RecordTemplate, 'id'>;
  recordTemplateTypes!: EntityTable<RecordTemplateType, 'id'>;
  recordPhrases!: EntityTable<RecordPhrase, 'id'>;
  recordPhraseDirectories!: EntityTable<RecordPhraseDirectory, 'id'>;
  consentTemplates!: EntityTable<ConsentTemplate, 'id'>;
  encounterConsents!: EntityTable<EncounterConsent, 'id'>;
  auditEvents!: EntityTable<AuditEvent, 'id'>;
  consultations!: EntityTable<Consultation, 'id'>;
  outbox!: EntityTable<SyncOutboxItem, 'id'>;
  fileBlobs!: EntityTable<FileBlob, 'id'>;
  meta!: EntityTable<AppMeta, 'key'>;

  constructor() {
    super('clinic-workstation-local');
    this.version(1).stores({
      clinics: 'id, code',
      users: 'id, active, role',
      patients: 'id, chartNo, name, phone, status, updatedAt, lastVisitAt, [tenantId+clinicId]',
      encounters: 'id, patientId, dentistId, status, scheduledAt, [patientId+scheduledAt]',
      exams: 'id, patientId, encounterId, status, examinedAt, currentVersionId, baselineExamId',
      examVersions: 'id, examId, version, [examId+version]',
      teeth: 'id, examVersionId, toothCode, [examVersionId+toothCode]',
      sites: 'id, toothId, examVersionId, siteCode, [toothId+siteCode]',
      assets: 'id, patientId, encounterId, category, status, examinedAt, sha256',
      reports: 'id, patientId, encounterId, status, currentVersionId',
      reportVersions: 'id, reportId, version, [reportId+version]',
      followUps: 'id, patientId, dueDate, status, type, assigneeId',
      auditEvents: 'id, actorId, action, entityType, entityId, createdAt, result',
      outbox: 'id, entityType, entityId, status, createdAt',
      fileBlobs: 'id, sha256, createdAt',
      meta: 'key',
    });
    // v2：牙周详情按 examId 查询随访；旧本机库通过升级补建索引，不清空数据。
    this.version(2).stores({
      followUps: 'id, patientId, examId, reportId, dueDate, status, type, assigneeId',
    });
    // v3：本地库房库存台账与不可覆盖的出入库流水。
    this.version(3).stores({
      inventoryItems: 'id, sku, name, category, active, updatedAt, [tenantId+clinicId]',
      inventoryMovements: 'id, itemId, type, operatorId, occurredAt, createdAt',
    });
    // v4：技工加工单与不可覆盖的进度事件。
    this.version(4).stores({
      labOrders: 'id, orderNo, patientId, encounterId, dentistId, labName, status, expectedAt, updatedAt, [tenantId+clinicId]',
      labProgressEvents: 'id, orderId, action, operatorId, occurredAt, [orderId+occurredAt]',
    });
    // v5：按实际收付款日期登记的财务流水；作废保留原记录与审计。
    this.version(5).stores({
      financeTransactions: 'id, transactionNo, type, category, occurredAt, paymentMethod, patientId, status, recordedBy, [type+occurredAt], [tenantId+clinicId]',
    });
    // v6：门诊病历模板、常用词条和知情同意书文本；不修改既有病历内容。
    this.version(6).stores({
      recordTemplates: 'id, name, category, active, sortOrder, updatedAt, [tenantId+clinicId]',
      recordPhrases: 'id, field, category, active, sortOrder, [field+active]',
      consentTemplates: 'id, name, category, version, active, updatedAt, [tenantId+clinicId]',
    });
    // v7：合作加工厂档案，供技加工单选择加工所；旧库升级只补建表，不改动既有加工单。
    this.version(7).stores({
      labFactories: 'id, name, active, updatedAt, [tenantId+clinicId]',
    });
    // v8：库房批次与效期管理；旧数据不补造批次，未登记批次的物资继续按总量管理。
    this.version(8).stores({
      inventoryBatches: 'id, itemId, status, expiryDate, receivedAt, [itemId+expiryDate]',
    });
    // v9：收费 / 处置项目目录，由设置页维护，划价弹窗读取；旧库升级只补建表。
    this.version(9).stores({
      treatmentItems: 'id, category, code, active, sortOrder, [tenantId+clinicId]',
    });
    // v10：病历模板类型，由「病历设置 → 病历模板」左侧维护；旧库升级只补建表。
    this.version(10).stores({
      recordTemplateTypes: 'id, name, sortOrder, [tenantId+clinicId]',
    });
    // v11：独立咨询记录（前台咨询单）；旧库升级只补建表，不改动既有数据。
    this.version(11).stores({
      consultations: 'id, patientId, visitedAt, consultantId, [patientId+visitedAt], [tenantId+clinicId]',
    });
    // v12：词条目录（按适用字段分组的二级目录）；旧库升级只补建表，词条数据不变。
    this.version(12).stores({
      recordPhraseDirectories: 'id, field, name, sortOrder, [field+name], [tenantId+clinicId]',
    });
    // v13：患者标签字典，由「设置 → 标签管理」维护；旧库升级只补建表，患者标签不变。
    this.version(13).stores({
      patientTags: 'id, name, active, sortOrder, [tenantId+clinicId]',
    });
    // v14：加工厂价目（按加工厂 + 产品维护单价），用于技加工月度成本估算。
    this.version(14).stores({
      labFactoryPrices: 'id, factoryId, itemName, active, [factoryId+itemName]',
    });
    // v15：库房材料 / 器材基础数据库，供物资建档时引用并同步为库存物资。
    this.version(15).stores({
      materialCatalog: 'id, category, name, active, [tenantId+clinicId]',
    });
    // v13：收费分类、组合收费与收费方式字典；由「设置 → 收费项目」维护，旧库升级只补建表。
    this.version(13).stores({
      chargeCategories: 'id, name, sortOrder, [tenantId+clinicId]',
      chargePackages: 'id, name, sortOrder, [tenantId+clinicId]',
      chargeMethods: 'id, name, sortOrder, [tenantId+clinicId]',
    });
    // v14：医生按日出诊 / 休息排班，供预约时提示；不强制阻断加号、急诊或休息日预约。
    this.version(14).stores({
      doctorSchedules: 'id, dentistId, workDate, status, [dentistId+workDate], [tenantId+clinicId]',
    });
    // v15：应收单与会员卡，用于运营中的应收/实收对比、欠费、项目与会员构成；旧库升级只补建表。
    this.version(15).stores({
      receivables: 'id, billNo, patientId, encounterId, dentistId, issuedAt, dueDate, status, [tenantId+clinicId]',
      memberships: 'id, patientId, status, startDate, endDate, isRenewal, [tenantId+clinicId]',
    });
    // v16：患者级口腔检查（牙体情况按 FDI 牙位保存）；牙周六位点仍使用既有 exams/teeth/sites。
    this.version(16).stores({
      oralExams: 'id, patientId, encounterId, examinedAt, examinerId, [patientId+examinedAt], [tenantId+clinicId]',
    });
    // v17：商品条码 / UDI-DI，用于扫码入库同时匹配库存物资与库房材料目录。
    this.version(17).stores({
      inventoryItems: 'id, sku, barcode, name, category, active, updatedAt, [tenantId+clinicId]',
      materialCatalog: 'id, category, name, barcode, active, [tenantId+clinicId]',
    });
    // v18：会员储值账户、不可变资金/积分台账、结算批次与等级权益；不回填历史余额或积分。
    this.version(18).stores({
      memberAccounts: 'id, patientId, updatedAt, [tenantId+clinicId]',
      memberLedger: 'id, accountId, patientId, kind, occurredAt, settlementId, [patientId+occurredAt], [tenantId+clinicId]',
      memberSettlements: 'id, settlementNo, billId, patientId, status, occurredAt, idempotencyKey, [patientId+occurredAt], [tenantId+clinicId]',
      memberSettings: 'id, updatedAt, [tenantId+clinicId]',
    });
    // v19：指定开卡 / 续费套餐，维护卡费、期限和是否有优惠折扣；不预置虚构套餐。
    this.version(19).stores({
      memberPlans: 'id, name, level, active, sortOrder, [tenantId+clinicId]',
    });
    // v20：线上门店链接与运营跟进；不保存平台曝光、评分等未授权指标。
    this.version(20).stores({
      onlinePlatformProfiles: 'id, platform, updatedAt, [platform+updatedAt], [tenantId+clinicId]',
      onlineWorkItems: 'id, platform, kind, status, dueDate, createdAt, [platform+status], [tenantId+clinicId]',
    });
    // v21：技耗分离的来源行、费用性质和收费出库追溯；不回填历史应收明细。
    this.version(21).stores({
      treatmentItems: 'id, code, name, category, active, updatedAt, priceBookVersion, sourceRow, kind, reviewStatus, [tenantId+clinicId]',
      inventoryMovements: 'id, itemId, type, operatorId, occurredAt, createdAt, receivableId, receivableItemId, [itemId+occurredAt]',
      receivables: 'id, billNo, patientId, encounterId, dentistId, issuedAt, dueDate, status, [tenantId+clinicId]',
    });
    // v22：优惠券模板、患者券包、自动发放规则及幂等执行记录；不预置或补发历史券。
    this.version(22).stores({
      couponTemplates: 'id, name, kind, active, updatedAt, [tenantId+clinicId]',
      couponInstances: 'id, templateId, patientId, status, validUntil, sourceType, membershipId, idempotencyKey, [patientId+status], [sourceRuleId+patientId], [tenantId+clinicId]',
      couponGrantRules: 'id, name, trigger, enabled, templateId, updatedAt, [tenantId+clinicId]',
      couponGrantRuns: 'id, ruleId, patientId, periodKey, status, idempotencyKey, evaluatedAt, [ruleId+patientId+periodKey], [tenantId+clinicId]',
      memberships: 'id, patientId, status, startDate, endDate, isRenewal, requestKey, [tenantId+clinicId]',
    });
    // v23：收费提交幂等记录；只新增表，不修改历史应收或库存流水。
    this.version(23).stores({
      receivableSubmissions: 'id, patientId, encounterId, receivableId, createdAt, [tenantId+clinicId]',
    });
    // v24：加工项目主数据；只新增表，价目和加工单的 projectId 为可选字段，不回填、不改写历史单据。
    this.version(24).stores({
      labProjects: 'id, name, category, active, sortOrder, reviewStatus, [tenantId+clinicId]',
      labFactoryPrices: 'id, factoryId, projectId, itemName, active, [factoryId+itemName]',
    });
    // v25：独立财税档案、所属期申报口径输入与可追溯政策库；不改动既有收退款和应收数据。
    this.version(25).stores({
      taxProfiles: 'id, updatedAt, [tenantId+clinicId]',
      taxPeriodInputs: 'id, year, periodType, periodKey, updatedAt, [year+periodType], [tenantId+clinicId]',
      taxPolicies: 'id, category, documentNo, status, updatedAt, [tenantId+clinicId]',
    });
    // v26：门诊例行工作、周期执行记录与员工培训档案；只新增表，不改动既有业务数据。
    this.version(26).stores({
      routineTaskTemplates: 'id, category, frequency, active, [tenantId+clinicId]',
      routineTasks: 'id, templateId, dedupeKey, status, dueDate, periodKey, assigneeId, category, [status+dueDate], [tenantId+clinicId]',
      routineTrainings: 'id, employeeId, status, plannedDate, completedDate, nextDueDate, [employeeId+status], [tenantId+clinicId]',
    });
    // v27：消毒设备、批次、监测结果与定期报告；只新增表，不预置或回填业务记录。
    this.version(27).stores({
      disinfectionDevices: 'id, code, name, type, active, nextMonitoringAt, [tenantId+clinicId]',
      disinfectionCycles: 'id, cycleNo, deviceId, startedAt, result, releaseStatus, operatorId, [deviceId+startedAt], [tenantId+clinicId]',
      disinfectionMonitoring: 'id, monitoringNo, deviceId, cycleId, sampledAt, type, result, [deviceId+sampledAt], [tenantId+clinicId]',
      disinfectionReports: 'id, reportNo, periodFrom, periodTo, generatedBy, createdAt, [periodFrom+periodTo], [tenantId+clinicId]',
    });
    // v28：消毒凭证、外部设备导入、器械包及患者使用追溯；旧记录的可选字段保持兼容。
    this.version(28).stores({
      disinfectionPacks: 'id, packNo, cycleId, deviceId, status, packedAt, expiresAt, [cycleId+status], [tenantId+clinicId]',
      disinfectionUsages: 'id, packId, cycleId, deviceId, patientId, encounterId, usedAt, status, [patientId+usedAt], [encounterId+usedAt], [packId+status], [tenantId+clinicId]',
      disinfectionImports: 'id, fileName, sha256, adapterId, deviceId, status, importedById, createdAt, [adapterId+createdAt], [tenantId+clinicId]',
    });
    // v29：按月、按加工厂保存账单核对行与差异处理；不回写加工单状态或财务流水。
    this.version(29).stores({
      labReconciliations: 'id, period, factoryName, status, confirmedAt, [period+factoryName], [tenantId+clinicId]',
    });
    // v30：可维护的功能入口、本地/网络数据源及离店自动读取记录；不预置空壳模块或虚假连接状态。
    this.version(30).stores({
      integrationDataSources: 'id, provider, kind, enabled, autoReadOnLeave, updatedAt, [tenantId+clinicId]',
      integrationIngestRuns: 'id, sourceId, encounterId, patientId, status, trigger, startedAt, &[sourceId+idempotencyKey], [encounterId+sourceId], [tenantId+clinicId]',
      functionalModules: 'id, enabled, sortOrder, updatedAt, [tenantId+clinicId]',
    });
    // v31：照片识别的材料别名与字段修正记忆；只保存文本与档案引用，不保存照片。
    this.version(31).stores({
      inventoryRecognitionRules: 'id, sourceKey, kind, itemId, materialId, lastMatchedAt, [tenantId+clinicId]',
    });
    // v32：地区技术参考价、导入批次、官方通知与同步状态；与门诊当前售价及历史账单分离。
    this.version(32).stores({
      technicalRegionalPrices: 'id, regionId, treatmentItemId, referencePriceVersion, [regionId+treatmentItemId], [tenantId+clinicId]',
      technicalPriceBatches: 'id, regionId, version, importedAt, [regionId+version], [tenantId+clinicId]',
      officialPriceNotices: 'id, regionId, sourceKey, publishedAt, readAt, [regionId+sourceKey], [tenantId+clinicId]',
      technicalPriceSyncStates: 'id, regionId, [regionId+updatedAt], [tenantId+clinicId]',
    });
    // v33：地区参考价、通知来源键及同步状态增加数据库唯一约束，防止并发重复写入。
    this.version(33).stores({
      technicalRegionalPrices: 'id, regionId, treatmentItemId, referencePriceVersion, &[regionId+treatmentItemId], [tenantId+clinicId]',
      technicalPriceBatches: 'id, regionId, version, importedAt, &[regionId+version], [tenantId+clinicId]',
      officialPriceNotices: 'id, regionId, sourceKey, publishedAt, readAt, &[regionId+sourceKey], [tenantId+clinicId]',
      technicalPriceSyncStates: 'id, &regionId, [regionId+updatedAt], [tenantId+clinicId]',
    });
    // v34：患者亲友绑定与可维护的双向称谓；只新增表，不改动患者档案及病历数据。
    this.version(34).stores({
      familyRelationTypes: 'id, name, active, sortOrder, [tenantId+clinicId]',
      familyRelations: 'id, patientId, relativePatientId, relationTypeId, updatedAt, [patientId+relativePatientId], [tenantId+clinicId]',
    });
    // v35：本次病历打印的知情同意书及签署照片关联；不改变模板库和患者主档案。
    this.version(35).stores({
      encounterConsents: 'id, patientId, encounterId, templateId, printedAt, [encounterId+printedAt], [tenantId+clinicId]',
    });
  }
}

export const db = new ClinicDatabase();

export const TENANT_ID = 'local-tenant';
export const CLINIC_ID = 'local-clinic';
export const LOCAL_ACTOR_KEY = 'local.currentUserId';
export const DATA_FORMAT_VERSION = 1;
