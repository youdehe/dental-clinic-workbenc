import Dexie, { type EntityTable } from 'dexie';
import type {
  AppMeta,
  AuditEvent,
  ClinicalAsset,
  Encounter,
  ExamVersion,
  FinanceTransaction,
  FollowUp,
  InventoryItem,
  InventoryBatch,
  InventoryMovement,
  MaterialCatalogItem,
  LabOrder,
  LabProgressEvent,
  LabFactory,
  LabFactoryPrice,
  Patient,
  PatientTag,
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
  RecordTemplateType,
  Consultation,
  ChargeCategory,
  ChargePackage,
  ChargeMethod,
  DoctorSchedule,
  Receivable,
  Membership,
  MemberAccount,
  MemberLedgerEntry,
  MemberSettlement,
  MemberSettings,
  MemberPlan,
  OralExam,
  OnlinePlatformProfile,
  OnlineWorkItem,
} from '@/domain/types';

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
  receivables!: EntityTable<Receivable, 'id'>;
  memberships!: EntityTable<Membership, 'id'>;
  memberAccounts!: EntityTable<MemberAccount, 'id'>;
  memberLedger!: EntityTable<MemberLedgerEntry, 'id'>;
  memberSettlements!: EntityTable<MemberSettlement, 'id'>;
  memberSettings!: EntityTable<MemberSettings, 'id'>;
  memberPlans!: EntityTable<MemberPlan, 'id'>;
  onlinePlatformProfiles!: EntityTable<OnlinePlatformProfile, 'id'>;
  onlineWorkItems!: EntityTable<OnlineWorkItem, 'id'>;
  labOrders!: EntityTable<LabOrder, 'id'>;
  labFactoryPrices!: EntityTable<LabFactoryPrice, 'id'>;
  labProgressEvents!: EntityTable<LabProgressEvent, 'id'>;
  labFactories!: EntityTable<LabFactory, 'id'>;
  treatmentItems!: EntityTable<TreatmentItem, 'id'>;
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
  }
}

export const db = new ClinicDatabase();

export const TENANT_ID = 'local-tenant';
export const CLINIC_ID = 'local-clinic';
export const LOCAL_ACTOR_KEY = 'local.currentUserId';
export const DATA_FORMAT_VERSION = 1;
