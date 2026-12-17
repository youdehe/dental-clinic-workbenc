// 统一业务枚举：界面只保存稳定编码，中文文案集中在 labels.ts。
export type ID = string;
export type ISODate = string;
export type AuditAction =
  | 'CREATE'
  | 'UPDATE'
  | 'VIEW'
  | 'CONFIRM'
  | 'REVISE'
  | 'VOID'
  | 'SUBMIT'
  | 'SIGN'
  | 'PUBLISH'
  | 'REVOKE'
  | 'DELETE'
  | 'EXPORT'
  | 'IMPORT'
  | 'RESTORE'
  | 'LOGIN';

export interface BaseEntity {
  id: ID;
  tenantId: ID;
  clinicId: ID;
  createdAt: string;
  updatedAt: string;
  deletedAt?: string | null;
  syncVersion: number;
  /** 外部历史系统的业务唯一键与原始行哈希，用于幂等导入和快照更新。 */
  sourceKey?: string;
  sourceHash?: string;
  /** 合并到就诊记录中的旧系统病历原始键与指纹。 */
  medicalSourceKey?: string;
  medicalSourceHash?: string;
}

export type UserRole = 'ADMIN' | 'DENTIST' | 'ASSISTANT' | 'RECEPTION' | 'QUALITY';

export interface UserPermissionOverrides {
  [permissionKey: string]: boolean | undefined;
}

export interface User extends BaseEntity {
  name: string;
  role: UserRole;
  title: string;
  active: boolean;
  initials: string;
  color: string;
  /** 仅保存与角色默认值不同的员工级授权；未设置时完全沿用角色权限。 */
  permissionOverrides?: UserPermissionOverrides;
}

export interface Clinic extends BaseEntity {
  name: string;
  code: string;
  address?: string;
  phone?: string;
  shortName?: string;
  /** 诊所标识（Logo），保存为压缩后的 data URL，可直接用于 <img>。 */
  logoDataUrl?: string;
  businessHours?: string;
  chairCount?: number;
  region?: string;
  recordFieldSettings?: RecordFieldSettings;
  periodontalThresholds: PeriodontalThresholds;
}

export type RecordTextField =
  | 'chiefComplaint' | 'presentIllness' | 'pastHistory' | 'allergies'
  | 'oralExam' | 'auxiliaryExam' | 'diagnosis'
  | 'treatmentPlan' | 'treatment' | 'orders' | 'notes';

export interface RecordFieldRule {
  visible: boolean;
  requiredOnComplete: boolean;
}

export interface RecordFieldSettings {
  /** 兼容旧数据的通用规则；实际按 `byVisitType` 读取，缺失的就诊类型回落到这里。 */
  fields: Record<RecordTextField, RecordFieldRule>;
  /** 按就诊类型（初诊、复诊等）分别维护的字段显示与必选规则。 */
  byVisitType?: Partial<Record<VisitType, Record<RecordTextField, RecordFieldRule>>>;
}

/** 模板类型名称；可在「病历设置 → 病历模板」左侧维护，不再限定固定枚举。 */
export type RecordTemplateCategory = string;

/** 病历模板类型（如口腔修复科、牙周病学），划价弹窗式的左侧分类树由设置页维护。 */
export interface RecordTemplateType extends BaseEntity {
  name: string;
  sortOrder: number;
}

/** 可套用的病历文本；支持 {{患者姓名}}、{{日期}}、{{医生}} 三个内部占位符。 */
export interface RecordTemplate extends BaseEntity {
  name: string;
  category: RecordTemplateCategory;
  chiefComplaint?: string;
  presentIllness?: string;
  pastHistory?: string;
  allergies?: string;
  oralExam?: string;
  auxiliaryExam?: string;
  diagnosis?: string;
  treatmentPlan?: string;
  treatment?: string;
  orders?: string;
  notes?: string;
  active: boolean;
  sortOrder: number;
}

export type RecordPhraseField = RecordTextField | 'all';

export interface RecordPhrase extends BaseEntity {
  field: RecordPhraseField;
  category: string;
  content: string;
  active: boolean;
  sortOrder: number;
}

/** 词条目录：按适用字段分组存放目录，词条的 `category` 对应目录名称。 */
export interface RecordPhraseDirectory extends BaseEntity {
  field: RecordPhraseField;
  name: string;
  sortOrder: number;
}

export type ConsentCategory =
  | '治疗通用' | '拔牙' | '根管' | '种植' | '正畸' | '牙周' | '修复'
  | '儿童治疗' | '美白' | '麻醉' | '口腔手术' | '其他';

export type ConsentReviewStatus = 'DRAFT' | 'REVIEWED';
export type ConsentRecognitionMethod = 'MANUAL' | 'TEXT' | 'OCR' | 'MIXED' | 'SEED';

/** 知情同意书文本模板，不代表患者已阅读、签署或医疗机构已审核。 */
export interface ConsentTemplate extends BaseEntity {
  name: string;
  category: ConsentCategory;
  version: string;
  content: string;
  active: boolean;
  /** 来源 PDF 的页码，便于对照原件复核；手工模板为空。 */
  sourcePages?: number[];
  sourceFileName?: string;
  recognitionMethod?: ConsentRecognitionMethod;
  /** OCR / 外部导入草稿需人工逐条核对；REVIEWED 仅表示门诊内部复核，不代表法律审核。 */
  reviewStatus?: ConsentReviewStatus;
  /** 已移除原机构 Logo、页眉及中英文名，预览改用系统标识与诊所名称。 */
  brandCleaned?: boolean;
  /** 系统内置的项目默认草稿标识；用户删除后不重复补建。 */
  defaultKey?: string;
  /** 同一分类下新建同意书时优先引用的默认文本。 */
  categoryDefault?: boolean;
}

/** 本次病历打印/归档的知情同意书；仅记录打印与签署照片关联，不等同电子签名或时间戳存证。 */
export interface EncounterConsent extends BaseEntity {
  patientId: string;
  encounterId: string;
  templateId: string;
  templateName: string;
  category: ConsentCategory;
  templateVersion: string;
  /** 打印时的模板正文快照，后续模板修改不影响本次病历中的文书。 */
  contentSnapshot: string;
  printedAt: string;
  printedBy: string;
  /** 签署后的纸质同意书照片；可上传多张。 */
  assetIds: string[];
}

export interface PeriodontalThresholds {
  attentionPpd: number;
  deepPpd: number;
  stableChangeMm: number;
}

/** 牙体检查所见；状态只记录医生主动选择的项目，未选择不代表正常。 */
export type OralFindingKind =
  | 'CARIES' | 'DEFECT' | 'MISSING' | 'IMPLANT' | 'CROWN'
  | 'ROOT_CANAL' | 'WISDOM' | 'OTHER';

export interface OralToothFinding {
  kind: OralFindingKind;
  /** 如咬合面、近中邻面；可留空。 */
  surface?: string;
  /** 如深龋评估、近中缺损；仅作为检查备注，不自动生成诊断。 */
  note?: string;
}

/** 按就诊保存的一次口腔检查，可与该次电子病历关联。 */
export interface OralExam extends BaseEntity {
  patientId: ID;
  encounterId?: ID;
  examinedAt: string;
  examinerId: ID;
  findings: Record<string, OralToothFinding[]>;
  /** 仅在医生明确确认本次牙体未见异常时为 true；无标记且未勾选表示未完成检查。 */
  allNormal?: boolean;
  note?: string;
}

export type PatientStatus = 'ACTIVE' | 'MERGED' | 'ARCHIVED';
export type Gender = 'MALE' | 'FEMALE' | 'UNKNOWN';

export interface Patient extends BaseEntity {
  chartNo: string;
  name: string;
  gender: Gender;
  birthDate?: string;
  /** 未填写出生日期时，允许记录建档时的年龄；列表优先按出生日期计算。 */
  age?: number;
  idNumber?: string;
  phone?: string;
  phoneRelation?: string;
  secondaryPhone?: string;
  secondaryPhoneRelation?: string;
  avatar?: string;
  /** 患者来源渠道；source 保留为旧系统/导入来源标识。 */
  sourceChannel?: string;
  source?: string;
  sourcePatientId?: string;
  occupation?: string;
  groupName?: string;
  address?: string;
  primaryDentistId?: ID;
  allergies?: string;
  medicalHistory?: string;
  notes?: string;
  tags: string[];
  status: PatientStatus;
  mergedIntoId?: ID;
  lastVisitAt?: string;
  /** 创建该档案的员工；旧数据可能缺失。 */
  createdBy?: ID;
}

/** 患者标签字典；标签以名称写入 `Patient.tags`，改名时同步更新患者档案。 */
export interface PatientTag extends BaseEntity {
  name: string;
  color: string;
  note?: string;
  active: boolean;
  sortOrder: number;
}

/** 亲友关系称谓；`name` 与 `reverseName` 分别表示“对方是我的谁”和“我是对方的谁”。 */
export interface FamilyRelationType extends BaseEntity {
  name: string;
  reverseName: string;
  active: boolean;
  sortOrder: number;
  /** 系统首次提供的称谓仅用于初始化；门诊仍可改名、停用或删除未使用项。 */
  isPreset?: boolean;
}

/**
 * 两位患者之间的一条亲友绑定，只保存一个方向的原始记录。
 * `relationName`：relativePatientId 是 patientId 的谁；`reverseRelationName` 为反向称谓。
 */
export interface PatientFamilyRelation extends BaseEntity {
  patientId: ID;
  relativePatientId: ID;
  relationTypeId: ID;
  relationName: string;
  reverseRelationName: string;
  note?: string;
}

export type EncounterStatus = 'BOOKED' | 'ARRIVED' | 'IN_PROGRESS' | 'COMPLETED' | 'CANCELLED';
export type VisitType = 'NEW' | 'FOLLOW_UP' | 'EMERGENCY' | 'HYGIENE';

/** 医生某日排班；REST 表示明确休息，WORK 可包含上午、下午等多个连续时段。 */
export interface DoctorSchedule extends BaseEntity {
  dentistId: ID;
  /** 本地日期 YYYY-MM-DD。 */
  workDate: string;
  status: 'WORK' | 'REST';
  /** HH:mm，按时间先后排列；REST 可为空。 */
  periods: Array<{ start: string; end: string }>;
  note?: string;
}

/** 处置保存（暂不收费）时的划价行快照，供后续收费直接回填。 */
export interface TreatmentDraftItem {
  catalogItemId?: ID;
  code: string;
  name: string;
  unit: string;
  tooth: string;
  region: string;
  quantity: number;
  discount: number;
  nurseId: string;
  dentistId: string;
  optionIds: string[];
  unitPriceFen: number;
  resolvedName?: string;
  resolvedCode?: string;
  pricingRole?: TreatmentItem['pricingRole'];
  optionSourceRows?: number[];
  optionName?: string;
}

export interface TreatmentDraft {
  items: TreatmentDraftItem[];
  wholeDiscount?: number;
  note?: string;
  savedAt: string;
}

export interface Encounter extends BaseEntity {
  patientId: ID;
  dentistId: ID;
  scheduledAt: string;
  durationMinutes?: number;
  arrivedAt?: string;
  /** 预约确认时间；未确认的预约仍为 BOOKED。 */
  confirmedAt?: string;
  /** 前台挂号时间；与预约到院、医生开始接诊分别记录。 */
  registeredAt?: string;
  firstConsultAt?: string;
  completedAt?: string;
  /** 患者完成诊疗后离店的时间，不等于就诊完成状态。 */
  leftAt?: string;
  status: EncounterStatus;
  visitType: VisitType;
  /** 用户通过病历入口实际保存病历的时间；处置项目、预约备注和状态操作不会写入。 */
  recordWrittenAt?: string;
  /** 最近一次病历表单保存时是否存在病历文本；false 可避免清空后被后续处置摘要重新误判。 */
  recordHasContent?: boolean;
  /** 病历通过规范检查并由医生确认的时间；不等同于就诊完成时间。 */
  recordReviewedAt?: string;
  /** 病历审核人。 */
  recordReviewedBy?: string;
  /** 审核时的正文指纹；之后再编辑可据此提示重新审核。 */
  recordReviewSignature?: string;
  chiefComplaint?: string;
  /** 现病史：起病时间、症状特点与诊疗经过。 */
  presentIllness?: string;
  /** 既往史：系统疾病与用药史。 */
  pastHistory?: string;
  /** 过敏史：药物、材料等过敏情况。 */
  allergies?: string;
  /** 口腔检查，可带牙位前缀（如「16、17：龋坏」）。 */
  oralExam?: string;
  auxiliaryExam?: string;
  diagnosis?: string;
  treatmentPlan?: string;
  treatment?: string;
  /** 已保存但尚未生成应收单的处置划价草稿；收费成功后清空。 */
  treatmentDraft?: TreatmentDraft;
  /** 医嘱，随本次病历保存。 */
  orders?: string;
  notes?: string;
  chair?: string;
  /** 本次病历的配合护士。 */
  nurseId?: ID;
  /** 预约/就诊关联的诊疗项目标签（多选），来源于项目目录。 */
  treatmentTags?: string[];
  /** 由加工单发起的试戴预约；普通预约为空。 */
  labOrderId?: ID;
  /** 是否请求向患者发送预约短信（短信网关未接入时仅记录意图）。 */
  smsRequested?: boolean;
}

export type ToothObjectType = 'NATURAL' | 'IMPLANT' | 'MISSING';
export type Mobility = 'NONE' | 'I' | 'II' | 'III';
export type Furcation = 'NONE' | 'I' | 'II' | 'III';
export type SiteCode = 'MB' | 'B' | 'DB' | 'ML' | 'L' | 'DL';
export type TriState = 'YES' | 'NO' | 'NOT_ASSESSED';
export type SiteStatus = 'NOT_EXAMINED' | 'EXAMINED' | 'UNABLE';
export type ExamType = 'FULL' | 'PARTIAL' | 'RECALL';
export type ExamStatus = 'DRAFT' | 'PENDING_CONFIRM' | 'CONFIRMED' | 'VOID';

export interface PeriodontalExam extends BaseEntity {
  patientId: ID;
  encounterId?: ID;
  examNo: string;
  type: ExamType;
  examinedAt: string;
  examinerId: ID;
  confirmerId?: ID;
  confirmedAt?: string;
  status: ExamStatus;
  currentVersionId: ID;
  // 已确认版本与工作草稿分开，未确认修订不会混入正式统计。
  confirmedVersionId?: ID;
  baselineExamId?: ID;
  baselineReason?: string;
  probeType?: string;
  reference?: 'CEJ' | 'FIXED' | 'UNKNOWN';
  referenceNote?: string;
  note?: string;
  revisionReason?: string;
  voidReason?: string;
  followUpDate?: string;
  advice?: string;
}

export interface ExamVersion extends BaseEntity {
  examId: ID;
  version: number;
  reason?: string;
  createdBy: ID;
  submittedAt?: string;
  confirmedAt?: string;
  supersededAt?: string;
  snapshotHash: string;
}

export interface ToothRecord {
  id: ID;
  examVersionId: ID;
  toothCode: string;
  objectType: ToothObjectType;
  // 局部/复查可只纳入指定牙位；全口默认纳入全部现存牙。
  included: boolean;
  mobility?: Mobility;
  furcation?: Furcation;
  note?: string;
  createdAt: string;
  updatedAt: string;
  syncVersion: number;
}

export interface SiteRecord {
  id: ID;
  toothId: ID;
  examVersionId: ID;
  siteCode: SiteCode;
  status: SiteStatus;
  ppd?: number;
  bop: TriState;
  suppuration: TriState;
  plaque: TriState;
  // 龈缘相对 CEJ：退缩（根向）为正，增生（冠向）为负。
  gingivalMargin?: number;
  cal?: number;
  calSource?: 'CALCULATED' | 'DIRECT' | 'UNAVAILABLE';
  directCal?: number;
  unableReason?: string;
  note?: string;
  createdAt: string;
  updatedAt: string;
  syncVersion: number;
}

export interface PeriodontalSnapshot {
  exam: PeriodontalExam;
  version: ExamVersion;
  teeth: ToothRecord[];
  sites: SiteRecord[];
}

export type AssetCategory =
  | 'CBCT'
  | 'PANORAMIC'
  | 'CEPHALOGRAM'
  | 'PERIAPICAL'
  | 'INTRAORAL_CAMERA'
  | 'SCAN'
  | 'WHITENING'
  | 'ORTHODONTIC'
  | 'LAB_WORK'
  | 'OTHER'
  // 旧分类键保留兼容历史数据，新数据请使用上方正式分类。
  | 'INTRAORAL_PHOTO'
  | 'CONSENT_SIGNED'
  | 'EXTRAORAL_PHOTO'
  | 'REPORT_ATTACHMENT';
export type AssetStatus = 'UPLOADING' | 'PROCESSING' | 'READY' | 'NEEDS_MATCH' | 'ERROR';

export interface ClinicalAsset extends BaseEntity {
  patientId?: ID;
  encounterId?: ID;
  category: AssetCategory;
  title: string;
  examinedAt: string;
  source?: string;
  operatorId?: ID;
  status: AssetStatus;
  fileName: string;
  mimeType: string;
  size: number;
  sha256: string;
  blobId?: ID;
  previewBlobId?: ID;
  objectName?: 'UPPER' | 'LOWER' | 'BITE' | 'OTHER';
  toothCodes?: string[];
  /** 关联的病历字段（如辅助检查），用于在病历中直接查看对应影像。 */
  recordField?: string;
  note?: string;
  errorMessage?: string;
  // 仅保存浏览器可解析图片/模型的本地对象 URL 所需关联，不把 URL 持久化。
  width?: number;
  height?: number;
}

export type ReportStatus = 'DRAFT' | 'IN_REVIEW' | 'SIGNED' | 'PUBLISHED' | 'REVOKED' | 'VOID';

export interface Report extends BaseEntity {
  patientId: ID;
  encounterId?: ID;
  reportNo: string;
  title: string;
  status: ReportStatus;
  currentVersionId?: ID;
  publishedVersionId?: ID;
  authorId: ID;
  signedById?: ID;
  publishedAt?: string;
  followUpDate?: string;
}

export interface ReportVersion extends BaseEntity {
  reportId: ID;
  version: number;
  reason?: string;
  examVersionIds: ID[];
  assetIds: ID[];
  findings: string;
  diagnosis: string;
  advice: string;
  patientSummary: string;
  createdBy: ID;
  submittedAt?: string;
  signedAt?: string;
  publishedAt?: string;
  revokedAt?: string;
  rejectionReason?: string;
  // 与 reason 保持同义，便于报告版本界面统一展示修订原因。
  revisionReason?: string;
}

export type FollowUpStatus = 'PENDING' | 'DONE' | 'CANCELLED' | 'OVERDUE';
export type LegacyFollowUpType = 'PERIODONTAL' | 'VISIT' | 'MATERIAL' | 'REPORT' | 'POST_OP';
/** 新版支持门诊自定义类型；旧编码继续兼容历史随访和 AI 动作。 */
export type FollowUpType = LegacyFollowUpType | (string & {});
export type FollowUpContactMethod = 'PHONE' | 'WECHAT' | 'SMS' | 'IN_PERSON' | 'OTHER';
export type FollowUpOutcome = 'CONNECTED' | 'NO_ANSWER' | 'REJECTED' | 'APPOINTED' | 'NEEDS_FOLLOW_UP' | 'OTHER';

export interface FollowUpConfigNode {
  id: ID;
  name: string;
  sortOrder: number;
  /** 内置类型对应旧五种编码，自定义类型为空。 */
  legacyCode?: LegacyFollowUpType;
  typeId?: ID;
  projectId?: ID;
}

export interface FollowUpTypeSettings {
  version: 1;
  types: FollowUpConfigNode[];
  projects: FollowUpConfigNode[];
  contents: FollowUpConfigNode[];
}

export interface FollowUp extends BaseEntity {
  patientId: ID;
  encounterId?: ID;
  examId?: ID;
  type: FollowUpType;
  /** 自定义配置 ID 与保存时的名称快照，历史记录不随后续字典改名。 */
  typeId?: ID;
  typeName?: string;
  projectId?: ID;
  projectName?: string;
  contentId?: ID;
  contentName?: string;
  dueDate: string;
  status: FollowUpStatus;
  assigneeId?: ID;
  note?: string;
  completedAt?: string;
  result?: string;
  cancelReason?: string;
  /** 实际回访人（执行回访的员工），未执行时为空。 */
  completedById?: ID;
  contactMethod?: FollowUpContactMethod;
  outcome?: FollowUpOutcome;
  /** 改期仅修改计划时间，不代表已执行回访；保留最近一次改期原因和原时间。 */
  rescheduledFrom?: string;
  rescheduleReason?: string;
  rescheduledAt?: string;
  rescheduledById?: ID;
}

export type InventoryCategory =
  | 'CONSUMABLE'
  | 'INSTRUMENT'
  | 'MEDICINE'
  | 'MATERIAL'
  | 'OFFICE'
  | 'OTHER';

export interface InventoryItem extends BaseEntity {
  sku: string;
  /** 商品条码 / 医疗器械 UDI-DI；与内部物资编号 SKU 分开保存。 */
  barcode?: string;
  name: string;
  category: InventoryCategory;
  specification?: string;
  brand?: string;
  unit: string;
  stock: number;
  lowStockThreshold: number;
  /** 库存上限；超过时提示积压，0 或未填写表示不限制。 */
  upperStockThreshold?: number;
  /** 有效期预警天数；未填写按 90 天计算。 */
  expiryWarnDays?: number;
  /** 最近一次登记的采购参考价，单位分/最小库存单位；未知时留空，不代表 0 成本。 */
  purchasePriceFen?: number;
  /** 是否按批号 + 有效期管理。开启后入库必须登记批号与有效期。 */
  trackBatch?: boolean;
  /** 生产企业名称，用于进货查验追溯。 */
  manufacturer?: string;
  /** 医疗器械注册证 / 备案凭证编号。 */
  approvalNo?: string;
  location?: string;
  supplier?: string;
  note?: string;
  active: boolean;
}

/** 库房材料 / 器材基础数据库：作为物资建档时的标准目录，可一键同步为库存物资。 */
export interface MaterialCatalogItem extends BaseEntity {
  name: string;
  /** 商品条码 / 医疗器械 UDI-DI，供扫码入库匹配目录。 */
  barcode?: string;
  category: InventoryCategory;
  specification?: string;
  unit: string;
  brand?: string;
  /** 生产企业名称，来自平台公开商品页，用于进货查验追溯。 */
  manufacturer?: string;
  /** 医疗器械注册证 / 备案凭证编号。 */
  approvalNo?: string;
  /** 商品图片地址，可为站内相对路径（如 /materials/xxx.jpg）或外链。 */
  imageUrl?: string;
  /** 数据采集来源平台，如「梅苗苗」「励齿」「e看牙商城」。 */
  sourcePlatform?: string;
  /** 来源商品页地址，便于复核价格与资质。 */
  sourceUrl?: string;
  supplier?: string;
  /** 参考单价（分），仅作建档参考，不参与库存金额计算。 */
  referencePriceFen?: number;
  /** 是否为平台采集的默认目录条目；默认条目同样可编辑、停用或删除。 */
  isDefault?: boolean;
  note?: string;
  active: boolean;
  /** 已同步生成的物资档案 id；为空表示尚未同步到库房。 */
  syncedItemId?: ID;
}

export type InventoryMovementType = 'IN' | 'OUT' | 'ADJUST' | 'SCRAP';

export interface InventoryMovement extends BaseEntity {
  itemId: ID;
  type: InventoryMovementType;
  quantity: number;
  stockBefore: number;
  stockAfter: number;
  reason: string;
  operatorId: ID;
  occurredAt: string;
  note?: string;
  /** 关联批次；出库按近效期先出可能跨批次，此时 batchNo 记录多个批号。 */
  batchId?: ID;
  batchNo?: string;
  expiryDate?: string;
  /** 领用患者，用于临床使用追溯；非患者领用可留空。 */
  patientId?: ID;
  /** 采购单 / 随货同行单 / 领用单等外部单据号。 */
  documentNo?: string;
  /** 本次进货供货者，独立于物资默认供货者，便于按随货单追溯。 */
  supplier?: string;
  /** 本次入库采购单价或出库实际成本，单位分/最小库存单位；未知留空而非 0。 */
  unitCostFen?: number;
  /** 本次移动的成本金额；ADJUST/SCRAP 不虚构成本，未知时留空。 */
  costFen?: number;
  /** 收费出库对应的应收单、明细与收费项目，供患者和账单双向追溯。 */
  receivableId?: ID;
  receivableItemId?: string;
  treatmentItemId?: ID;
}

export type InventoryBatchStatus = 'ACTIVE' | 'EXHAUSTED' | 'SCRAPPED';

/** 批次库存：每个批号独立记录剩余数量与有效期，遵循先进先出、近效期先出。 */
export interface InventoryBatch extends BaseEntity {
  itemId: ID;
  batchNo: string;
  /** 剩余可用数量；报损或出库后递减。 */
  quantity: number;
  /** 入库时数量，用于追溯该批次的原始到货量。 */
  receivedQuantity: number;
  producedAt?: string;
  expiryDate?: string;
  supplier?: string;
  /** 该批次入库时的采购单价，单位分/最小库存单位；旧批次未知。 */
  purchasePriceFen?: number;
  receivedAt: string;
  status: InventoryBatchStatus;
  note?: string;
}

export type InventoryRecognitionRuleKind = 'ITEM_ALIAS' | 'FIELD_CORRECTION';

/** 图片识别后可被用户修正的物资身份字段；数量、批号、效期等随批次变化，不进入学习。 */
export interface InventoryRecognitionFieldCorrections {
  name?: string;
  specification?: string;
  unit?: string;
  brand?: string;
  manufacturer?: string;
  approvalNo?: string;
  barcode?: string;
  category?: InventoryCategory;
}

/**
 * 图片识别的人工修正记忆：把「识别原文 → 用户确认后的材料 / 字段」保存下来，
 * 下次识别到同一材料时自动套用。仅保存文本与档案引用，不保存照片。
 */
export interface InventoryRecognitionRule extends BaseEntity {
  /** 归一化后的识别原文（材料名称），用于下次识别匹配。 */
  sourceKey: string;
  kind: InventoryRecognitionRuleKind;
  /** 未经修正的原始识别文本，便于人工核对学习来源。 */
  rawText: string;
  /** 用户确认入库后对应的库存物资 / 库房材料。 */
  itemId?: ID;
  materialId?: ID;
  corrections?: InventoryRecognitionFieldCorrections;
  hitCount: number;
  lastMatchedAt?: string;
}

export type LabOrderStatus = 'DRAFT' | 'SENT' | 'IN_PRODUCTION' | 'READY_FOR_TRY_IN' | 'COMPLETED' | 'CANCELLED';
export type LabDeliveryType = 'MODEL' | 'INTRAORAL_SCAN' | 'IMPRESSION' | 'PHOTO' | 'OTHER';

/** 加工项目附带的手绘牙位图、模型照片或设计截图；原图 Blob 存于 fileBlobs。 */
export interface LabOrderItemImage {
  id: string;
  blobId: string;
  fileName: string;
  mimeType: string;
  size: number;
  width?: number;
  height?: number;
  createdAt: string;
}

/** 加工项目主数据：统一维护常见修复、活动、种植及正畸项目；工厂报价通过 projectId 对接。 */
export interface LabProject extends BaseEntity {
  name: string;
  /** 对应加工类型：固定修复 / 活动修复 / 种植修复 / 正畸装置 / 其他加工。 */
  category: string;
  /** 报价单中的不同叫法，如“爱尔创”“爱尔创全瓷”。 */
  aliases?: string[];
  defaultUnit: string;
  defaultMaterial?: string;
  description?: string;
  active: boolean;
  sortOrder: number;
  /** 报价导入自动建档、尚未完成分类整理的项目。 */
  reviewStatus?: 'PENDING' | 'CONFIRMED';
  source?: 'SEED' | 'MANUAL' | 'PRICE_IMPORT' | 'ORDER';
}

/** 一张加工单中的单个修复/加工项目；牙位、材料、颜色和备注按项目独立登记。 */
export interface LabOrderItem {
  id: string;
  /** 可选的项目主数据关联；历史单据没有该字段时继续按 itemName 匹配价目。 */
  projectId?: ID;
  category: string;
  itemName: string;
  toothCodes?: string;
  toothRange?: string;
  shade?: string;
  material?: string;
  designRequirement?: string;
  note?: string;
  quantity: number;
  images?: LabOrderItemImage[];
}

export interface LabOrder extends BaseEntity {
  orderNo: string;
  patientId?: ID;
  encounterId?: ID;
  /** 最近一次试戴预约；原 encounterId 保留为建单时的就诊关联。 */
  tryInEncounterId?: ID;
  dentistId?: ID;
  labName: string;
  labContact?: string;
  /** 多项目明细；旧单没有该字段时，由下方单项目兼容字段组成一项。 */
  items?: LabOrderItem[];
  /** 以下单项目字段保留为第一项的兼容镜像，供旧页面、财务和备份读取。 */
  projectId?: ID;
  category: string;
  itemName: string;
  toothCodes?: string;
  /** 无法逐项点选的范围或说明，如 34–46、全口；与 toothCodes 分开保存。 */
  toothRange?: string;
  shade?: string;
  /** shade 为颜色 / 色号；material 为独立材料字段。旧数据的 shade 可能同时包含两者。 */
  material?: string;
  /** 随单发送给加工厂的资料/实物形式，可多选。 */
  deliveryTypes?: LabDeliveryType[];
  designRequirement?: string;
  /** 建单时标记为返工/重做单；送出后的返工次数以 REWORK 进度事件为准。 */
  rework?: boolean;
  reworkReason?: string;
  quantity: number;
  status: LabOrderStatus;
  expectedAt?: string;
  sentAt?: string;
  receivedAt?: string;
  tryInAt?: string;
  completedAt?: string;
  cancelledAt?: string;
  note?: string;
  cancelReason?: string;
}

export type LabProgressAction =
  | 'CREATED'
  | 'SENT'
  | 'PRODUCTION_STARTED'
  | 'FACTORY_SIGNED'
  | 'READY_FOR_TRY_IN'
  | 'COMPLETED'
  | 'REWORK'
  | 'CANCELLED'
  | 'NOTE';

export interface LabProgressEvent extends BaseEntity {
  orderId: ID;
  action: LabProgressAction;
  fromStatus?: LabOrderStatus;
  toStatus?: LabOrderStatus;
  note?: string;
  operatorId: ID;
  occurredAt: string;
}

/** 合作加工厂档案：只登记本店维护的对外信息，不连接技工所系统。 */
export interface LabFactory extends BaseEntity {
  name: string;
  contactName?: string;
  phone?: string;
  address?: string;
  defaultLeadDays?: number;
  note?: string;
  active: boolean;
}

/** 加工厂价目：按产品（如“烤瓷牙”）维护单颗/单件价格，用于按月估算加工成本。 */
export interface LabFactoryPrice extends BaseEntity {
  factoryId: ID;
  /** 关联统一加工项目；同一工厂同一项目仅保留一条有效报价，历史名称仍保留。 */
  projectId?: ID;
  itemName: string;
  unitPriceFen: number;
  unit: string;
  note?: string;
  active: boolean;
}

/** 月度加工厂对账：行记录只保存核对信息，不改写加工单状态或成本报价。 */
export type LabReconciliationResult = 'UNCHECKED' | 'MATCHED' | 'DIFFERENCE' | 'FOLLOW_UP';

export interface LabReconciliationLine {
  /** 本店加工单 id；工厂账单额外项使用 external- 前缀的独立行 id。 */
  id: string;
  orderId?: ID;
  orderNo: string;
  patientName?: string;
  itemName: string;
  sentAt?: string;
  localQuantity: number;
  localEstimatedFen?: number;
  /** 同一张加工单中尚未匹配报价的项目数，避免把部分估价当成完整成本。 */
  localUnpricedItemCount?: number;
  factoryOrderNo?: string;
  factoryQuantity?: number;
  /** 未填写表示尚未取得工厂金额，不能按 0 元处理。 */
  factoryAmountFen?: number;
  result: LabReconciliationResult;
  differenceReason?: string;
  resolutionNote?: string;
}

export interface LabReconciliation extends BaseEntity {
  /** YYYY-MM，按加工单实际发出月份归集。 */
  period: string;
  factoryName: string;
  factoryId?: ID;
  status: 'DRAFT' | 'CONFIRMED';
  lines: LabReconciliationLine[];
  factoryStatementNo?: string;
  factoryStatementTotalFen?: number;
  differenceNote?: string;
  confirmedAt?: string;
  confirmedBy?: ID;
}

export type ChargeItemKind = 'SERVICE' | 'CONSUMABLE' | 'PRODUCT' | 'MEMBERSHIP' | 'OTHER' | 'UNCONFIRMED';
export type ChargeReviewStatus = 'OFFICIAL' | 'CLINIC_CUSTOM' | 'NEEDS_REVIEW' | 'PRICE_PENDING';
export type ChargePricingRole = 'BASE' | 'SURCHARGE' | 'REDUCTION' | 'EXTENSION';
export type ConsumablePricingMode = 'PURCHASE_COST' | 'MANUAL';

/** 处置 / 收费项目目录；价格单位为元，划价弹窗与设置页共用。 */
export interface TreatmentItem extends BaseEntity {
  /** 所属收费分类 id，对应 ChargeCategory。 */
  category: string;
  code: string;
  name: string;
  price: number;
  unit: string;
  active: boolean;
  sortOrder: number;
  /** 允许单项折扣：划价时该项目可单独打折。 */
  allowItemDiscount?: boolean;
  /** 允许整单折扣：该项目参与整单折扣计算。 */
  allowOrderDiscount?: boolean;
  /** 会员折扣是否作用于本项目；旧数据缺省按允许兼容。 */
  allowMembershipDiscount?: boolean;
  kind?: ChargeItemKind;
  reviewStatus?: ChargeReviewStatus;
  /** 门诊最近一次人工维护时间；防止后续官方目录导入覆盖旧项目的人工归类。 */
  catalogReviewedAt?: string;
  /** 费用性质的确认方式与审计线索；系统建议不等同于医保合规认定。 */
  kindConfirmedBy?: 'SYSTEM_RULE' | 'CLINIC_MANUAL';
  kindConfirmedAt?: string;
  kindConfirmedByUserId?: ID;
  kindRuleVersion?: string;
  kindRuleReason?: string;
  /** 官方价目来源；sourceRow 是同编码重复时的稳定身份。 */
  priceBookVersion?: string;
  /** 原始价目文件哈希；用于跨解析器版本按来源行升级匹配。 */
  sourceFileHash?: string;
  sourceRow?: number;
  continuedRows?: number[];
  sourceSection?: string;
  sourceRawName?: string;
  /** 价目表原始编码；当前 code 可能是门诊自定义编码，不被自动覆盖。 */
  officialCode?: string;
  sourcePriceText?: string;
  level1PriceFen?: number;
  level2PriceFen?: number;
  level3PriceFen?: number;
  /** 最近一次上传参考价的版本；与首次内置价目版本分开追溯。 */
  referencePriceVersion?: string;
  referencePriceUpdatedAt?: string;
  /** 当前售价最近一次采用的机构级别；手工改价后清空。 */
  clinicPriceLevel?: 1 | 2 | 3;
  priceAdoptedAt?: string;
  serviceOutput?: string;
  priceComposition?: string;
  addonText?: string;
  extensionText?: string;
  pricingNote?: string;
  exclusions?: string;
  pricingRole?: ChargePricingRole;
  parentSourceRow?: number;
  /** 可另收耗材的库存和定价方式；不代表所有耗材均可另行收费。 */
  inventoryItemId?: ID;
  consumablePricingMode?: ConsumablePricingMode;
  manualPriceReason?: string;
  defaultQuantity?: number;
}

export type TechnicalPriceRegionId = 'TIANJIN' | 'LEGACY_IMPORT';

/** 某收费项目在某一地区的当前参考价；与门诊当前售价分离。 */
export interface TechnicalRegionalPrice extends BaseEntity {
  regionId: TechnicalPriceRegionId;
  treatmentItemId: ID;
  level1PriceFen?: number;
  level2PriceFen?: number;
  level3PriceFen?: number;
  sourceRow?: number;
  sourceFileHash?: string;
  referencePriceVersion?: string;
  referencePriceUpdatedAt?: string;
  pricingNote?: string;
  exclusions?: string;
  noticeId?: string;
}

export interface TechnicalPriceBatch extends BaseEntity {
  regionId: TechnicalPriceRegionId;
  version: string;
  fileName: string;
  fileHash: string;
  actorId?: ID;
  updated: number;
  created: number;
  skipped: number;
  importedAt: string;
  noticeId?: string;
}

export interface OfficialPriceAttachment {
  name: string;
  url: string;
  fileType?: 'PDF' | 'XLSX' | 'XLS' | 'CSV' | 'OTHER';
}

export interface OfficialPriceNotice extends BaseEntity {
  regionId: Extract<TechnicalPriceRegionId, 'TIANJIN'>;
  sourceKey: string;
  title: string;
  publishedAt?: string;
  executionDate?: string;
  url: string;
  attachments: OfficialPriceAttachment[];
  firstSeenAt: string;
  lastSeenAt: string;
  readAt?: string;
  importedBatchId?: ID;
}

export interface TechnicalPriceSyncState extends BaseEntity {
  regionId: TechnicalPriceRegionId;
  autoCheckEnabled: boolean;
  intervalHours: number;
  lastAttemptAt?: string;
  lastSuccessAt?: string;
  lastFailureAt?: string;
  lastError?: string;
  lastNewCount?: number;
  lastCheckedUrl?: string;
}

/** 收费项目分类，可在「设置 → 收费项目 → 收费项目设置」左侧维护。 */
export interface ChargeCategory extends BaseEntity {
  name: string;
  sortOrder: number;
}

/** 组合收费中的一行：引用收费项目并按数量打包。 */
export interface ChargePackageLine {
  itemId: ID;
  quantity: number;
}

/** 组合收费（打包价目录），由若干收费项目按数量组成。 */
export interface ChargePackage extends BaseEntity {
  name: string;
  lines: ChargePackageLine[];
  sortOrder: number;
}

/** 收费方式字典，顺序即收费页展示顺序。 */
export interface ChargeMethod extends BaseEntity {
  name: string;
  sortOrder: number;
}

export type ConsultationDealIntent = 'HIGH' | 'MEDIUM' | 'LOW' | 'NONE';

/** 独立于就诊记录的咨询 / 沟通记录，字段与前台咨询单一致。 */
export interface Consultation extends BaseEntity {
  patientId: ID;
  /** 就诊日期，格式 YYYY-MM-DDTHH:mm。 */
  visitedAt: string;
  project?: string;
  chiefComplaint?: string;
  consultantId?: ID;
  intraoral?: string;
  suggestion?: string;
  feePlan?: string;
  pendingPlan?: string;
  communication?: string;
  lostReason?: string;
  dealIntent?: ConsultationDealIntent;
  intentNote?: string;
  note?: string;
}

export type FinanceTransactionType = 'INCOME' | 'EXPENSE';
export type FinanceTransactionStatus = 'ACTIVE' | 'VOID';
export type FinancePaymentMethod = 'CASH' | 'WECHAT' | 'ALIPAY' | 'BANK_CARD' | 'BANK_TRANSFER' | 'OTHER';
export type FinanceCategory =
  | 'TREATMENT' | 'EXAM' | 'HYGIENE' | 'MEDICINE' | 'OTHER_INCOME'
  | 'MEMBERSHIP_FEE' | 'MEMBERSHIP_RECHARGE'
  | 'REFUND' | 'LAB' | 'MATERIAL' | 'SALARY' | 'RENT' | 'UTILITIES' | 'MARKETING' | 'EQUIPMENT' | 'OTHER_EXPENSE';

/** 每笔记录代表一笔实际收款或付款；金额使用整数分，occurredAt 保存本地业务日期 YYYY-MM-DD。 */
export interface FinanceTransaction extends BaseEntity {
  transactionNo: string;
  type: FinanceTransactionType;
  category: FinanceCategory;
  amountFen: number;
  occurredAt: string;
  paymentMethod: FinancePaymentMethod;
  summary: string;
  counterparty?: string;
  patientId?: ID;
  referenceNo?: string;
  note?: string;
  status: FinanceTransactionStatus;
  recordedBy: ID;
  voidedAt?: string;
  voidedBy?: ID;
  voidReason?: string;
  /** 关联的应收单；收款流水通过它归属到医生与项目。旧数据可缺失。 */
  receivableId?: ID;
  /** 自定义收费方式的当时名称；内置方式仍以 paymentMethod 为准。 */
  paymentMethodLabel?: string;
  /**
   * 是否实际引起现金/银行账户收支。旧记录缺失按 true 兼容；
   * 余额、积分等非现金结算为 false，不进入现金流量表。
   */
  cashEffect?: boolean;
  /** 对应会员结算批次，便于从费用记录追溯余额、积分及冲正。 */
  settlementId?: ID;
  membershipId?: ID;
  /** 支出票据、发票、付款截图等原始凭证元数据；文件实体存于 fileBlobs。 */
  receipts?: FinanceReceiptAttachment[];
}

export interface FinanceReceiptAttachment {
  id: ID;
  blobId: ID;
  fileName: string;
  mimeType: string;
  size: number;
  sha256?: string;
  uploadedById?: ID;
  uploadedAt: string;
  /** 识别引擎仅用于追溯；不代表字段已经核验。 */
  recognizedBy?: 'VISION' | 'OCR';
  ocrText?: string;
}

export type ReceivableStatus = 'OPEN' | 'PARTIAL' | 'PAID' | 'VOID';

/** 应收单中的收费项目，用于项目构成统计。 */
export interface ReceivableItem {
  /** 明细稳定标识；新划价账单用于逐项收款，旧账单可能缺失。 */
  id?: string;
  name: string;
  /** 项目分类名称，如「种植」「修复」「牙周」；对应收费项目分类。 */
  category: string;
  /** 收费分类稳定ID，供会员范围匹配及后续分类更名后追溯。 */
  categoryId?: ID;
  /** 收费项目编码与临床信息快照，停用目录项目后仍保留。 */
  code?: string;
  tooth?: string;
  region?: string;
  dentistId?: ID;
  nurseId?: ID;
  unit?: string;
  quantity: number;
  unitPriceFen: number;
  /** 单项折扣百分比，100 表示不打折。 */
  discountPercent?: number;
  /** 本项目实际采用的会员权益；同一账单追加不同等级时按项目保留。 */
  membershipLevel?: MembershipLevel;
  membershipDiscountPercent?: number;
  /** 套餐按项目折扣的开单快照；与统一等级折扣分开保存。 */
  packageDiscountPercent?: number;
  packageScope?: MemberDiscountScope;
  packageThresholdFen?: number;
  /** 收款时优惠券分摊到本项目的减免；receivedFen 含该核销额。 */
  couponDiscountFen?: number;
  /** 整单折扣分摊后的应收金额，单位分。 */
  amountFen: number;
  /** 本项目累计核销（含券减免）；旧数据缺失时由账单级 receivedFen 兼容。 */
  receivedFen?: number;
  /** 开单时的目录项目与费用性质快照；旧明细缺失时统计为历史/其他。 */
  treatmentItemId?: ID;
  kind?: ChargeItemKind;
  pricingRole?: ChargePricingRole;
  pricingOptionSourceRow?: number;
  pricingOptionSourceRows?: number[];
  pricingOptionName?: string;
  /** 本明细实际采用的折扣授权，供账单审计，不读取目录当前值重算历史。 */
  itemDiscountAllowed?: boolean;
  orderDiscountAllowed?: boolean;
  membershipDiscountAllowed?: boolean;
  inventoryItemId?: ID;
  inventoryDeducted?: boolean;
  /** 开单时采用的耗材定价方式；历史明细可能缺失。 */
  consumablePricingMode?: ConsumablePricingMode;
  manualPriceReason?: string;
}

/**
 * 应收单：记录应开单金额与实际收回金额。
 * 应收按 issuedAt（开单日期）统计，实收以财务收款流水为准；
 * 差额即欠费，作废单不进入统计。
 */
export interface Receivable extends BaseEntity {
  billNo: string;
  patientId: ID;
  encounterId?: ID;
  dentistId: ID;
  issuedAt: string;
  dueDate?: string;
  items: ReceivableItem[];
  totalFen: number;
  /** 累计核销，含现金、余额、积分和收款券减免；财务实收需扣除 couponDiscountFen。 */
  receivedFen: number;
  /** 历次收款累计核销的优惠券减免，不生成财务收入流水。 */
  couponDiscountFen?: number;
  /** 合计原价与整单折扣；totalFen 为折后应收。 */
  originalFen?: number;
  discountFen?: number;
  wholeDiscountPercent?: number;
  status: ReceivableStatus;
  note?: string;
  /** 开单/划价时间与实际最近收款时间，区别于就诊时间。 */
  openedAt?: string;
  paidAt?: string;
  /** 本次开单采用的会员等级与折扣快照；未使用会员权益时不保存。 */
  membershipLevel?: MembershipLevel;
  membershipDiscountPercent?: number;
}

export type MembershipLevel = 'BASIC' | 'VIP' | 'FAMILY';
export type MembershipStatus = 'ACTIVE' | 'EXPIRED' | 'CANCELLED';

export type MemberScopeMode = 'ALL' | 'ITEMS' | 'CATEGORIES';

/** 套餐折扣和优惠券共用的项目范围；快照中的 ID 是首选匹配依据。 */
export interface MemberDiscountScope {
  mode: MemberScopeMode;
  treatmentItemIds?: ID[];
  categories?: string[];
  items?: Array<{ treatmentItemId: ID; name: string; code?: string; category?: string }>;
}

export interface MemberPlanCouponGrant {
  templateId: ID;
  quantity: number;
  /** 开卡时的券名称快照，模板停用后仍可辨认赠券约定。 */
  name?: string;
}

export type CouponKind = 'CASH' | 'PERCENT';
export type CouponValidityType = 'FIXED' | 'RELATIVE';

/** 发行时复制到患者券实例的不可变规则。 */
export interface CouponRuleSnapshot {
  kind: CouponKind;
  amountFen?: number;
  discountPercent?: number;
  maxDiscountFen?: number;
  /** 0 表示无门槛；否则按本次适用项目的未收核销基数判断。 */
  minSpendFen: number;
  scope: MemberDiscountScope;
  validityType: CouponValidityType;
  startDate?: string;
  endDate?: string;
  validDays?: number;
  allowMembershipStack: boolean;
}

export interface CouponTemplate extends BaseEntity, CouponRuleSnapshot {
  name: string;
  /** 发行总量；空值表示不限量。 */
  totalQuantity?: number;
  perPatientLimit: number;
  active: boolean;
  note?: string;
}

export type CouponInstanceStatus = 'ISSUED' | 'USED' | 'VOID';
export type CouponGrantSource = 'MANUAL' | 'PLAN' | 'BIRTHDAY' | 'CUMULATIVE' | 'SYSTEM';

export interface CouponInstance extends BaseEntity {
  templateId: ID;
  patientId: ID;
  templateName: string;
  /** 完整发行快照，不随后续模板编辑变化。 */
  rule: CouponRuleSnapshot;
  status: CouponInstanceStatus;
  validFrom: string;
  validUntil: string;
  issuedAt: string;
  sourceType: CouponGrantSource;
  sourceRuleId?: ID;
  membershipId?: ID;
  /** 手动发放批次、会员卡、生日年度或累计规则周期的唯一来源键。 */
  idempotencyKey: string;
  issuanceReason?: string;
  issuedBy?: ID;
  usedAt?: string;
  usedSettlementId?: ID;
  usedBillId?: ID;
  voidedAt?: string;
  voidReason?: string;
}

export type CouponAutoTrigger = 'BIRTHDAY' | 'CUMULATIVE';
export type CouponCumulativeMetric = 'TREATMENT_RECEIVED' | 'RECHARGE_RECEIVED';
export type CouponRepeatFrequency = 'ONCE' | 'MONTHLY';

export interface CouponGrantRule extends BaseEntity {
  name: string;
  enabled: boolean;
  templateId: ID;
  trigger: CouponAutoTrigger;
  /** 生日前多少天开始发放，0 表示仅生日当天。 */
  leadDays?: number;
  metric?: CouponCumulativeMetric;
  thresholdFen?: number;
  /** 累计统计起点，不追溯起点前流水。 */
  startDate?: string;
  frequency?: CouponRepeatFrequency;
  /** 空数组表示不限会员等级。 */
  membershipLevels?: MembershipLevel[];
  /** 空数组表示不限患者标签。 */
  patientTags?: string[];
}

export type CouponGrantRunStatus = 'SUCCESS' | 'SKIPPED' | 'FAILED';

export interface CouponGrantRun extends BaseEntity {
  ruleId: ID;
  patientId: ID;
  /** 生日年度、自然月或一次性规则的周期键。 */
  periodKey: string;
  idempotencyKey: string;
  status: CouponGrantRunStatus;
  source: 'STARTUP' | 'PAGE' | 'MANUAL';
  couponInstanceId?: ID;
  reason?: string;
  lastError?: string;
  evaluatedAt: string;
}

/** 会员卡：用于会员构成、新开与续费统计，不代表储值余额。 */
export interface Membership extends BaseEntity {
  patientId: ID;
  planName: string;
  level: MembershipLevel;
  startDate: string;
  endDate: string;
  feeFen: number;
  status: MembershipStatus;
  isRenewal: boolean;
  previousId?: ID;
  /** 开卡时选择的指定套餐；未指定时沿用会员等级默认权益。 */
  packageId?: ID;
  /** 开卡时的套餐折扣快照；100 表示套餐明确无优惠，优先于等级默认折扣。 */
  packageDiscountPercent?: number;
  /** 套餐项目范围、门槛与赠券快照，后续编辑套餐不改写旧卡。 */
  packageScope?: MemberDiscountScope;
  packageThresholdFen?: number;
  packageCouponGrants?: MemberPlanCouponGrant[];
  /** 开卡提交幂等键，防止重试重复建卡、登记卡费和赠券。 */
  requestKey?: string;
  note?: string;
  cancelledAt?: string;
  cancelReason?: string;
}

/** 会员等级权益；默认全部不打折、不开启积分，避免升级后改变既有收费。 */
export interface MemberLevelRule {
  discountPercent: number;
  pointsMultiplier: number;
}

/** 门诊指定的开卡 / 续费套餐；与收费项目的组合收费套餐相互独立。 */
export interface MemberPlan extends BaseEntity {
  name: string;
  level: MembershipLevel;
  durationMonths: number;
  feeFen: number;
  /** 是否提供治疗项目优惠；false 时仍可单独配置卡费，不参与划价折扣。 */
  discountEnabled: boolean;
  /** 折扣百分比，discountEnabled 为 false 时固定为 100。 */
  discountPercent: number;
  /** 优惠适用项目；缺省为全部，兼容旧套餐。 */
  discountScope?: MemberDiscountScope;
  /** 0 表示无门槛；否则本次适用项目折后金额需达到该值。 */
  discountThresholdFen?: number;
  /** 开卡和续费赠送的券及数量。 */
  couponGrants?: MemberPlanCouponGrant[];
  active: boolean;
  sortOrder: number;
  note?: string;
}

export type OnlinePlatform = 'DOUYIN' | 'MEITUAN' | 'AMAP';
export type OnlineWorkStatus = 'OPEN' | 'DONE';
export type OnlineWorkKind = 'REVIEW' | 'TODO';

/** 线上门店链接与跟进配置；平台曝光、评分等官方数据需另行授权接入。 */
export interface OnlinePlatformProfile extends BaseEntity {
  platform: OnlinePlatform;
  storeUrl?: string;
  merchantUrl?: string;
  accountName?: string;
  note?: string;
}

/** 运营人员手工登记的评价回复、资料完善、团购维护等跟进事项，不冒充平台评价原文。 */
export interface OnlineWorkItem extends BaseEntity {
  platform: OnlinePlatform;
  kind: OnlineWorkKind;
  title: string;
  detail?: string;
  dueDate?: string;
  status: OnlineWorkStatus;
  completedAt?: string;
  completedById?: ID;
}

export interface MemberSettings extends BaseEntity {
  levels: Record<MembershipLevel, MemberLevelRule>;
  earnEnabled: boolean;
  /** 每实际结算 1 元（现金 + 储值余额）获得的基础积分，支持一位小数。 */
  pointsPerYuan: number;
  redeemEnabled: boolean;
  /** 每抵扣 1 元所需积分，例如 100 表示 100 积分抵 1 元。 */
  pointsPerYuanForRedemption: number;
  /** 单笔收款最多可抵扣所选未收金额的百分比，0–100。 */
  maxRedeemPercent: number;
}

/** 患者会员资金与积分账户；余额只允许通过业务单据和台账变动。 */
export interface MemberAccount extends BaseEntity {
  patientId: ID;
  balanceFen: number;
  points: number;
  totalRechargeFen: number;
  totalConsumeFen: number;
  totalRefundFen: number;
  totalPointsEarned: number;
  totalPointsRedeemed: number;
}

export type MemberLedgerKind =
  | 'RECHARGE'
  | 'BALANCE_PAYMENT'
  | 'BALANCE_REFUND'
  | 'POINTS_EARN'
  | 'POINTS_REDEEM'
  | 'POINTS_RETURN'
  | 'POINTS_REVOKE'
  | 'POINTS_ADJUST';

/** 不可物理覆盖的会员资金/积分流水；每行只记录一种业务变动。 */
export interface MemberLedgerEntry extends BaseEntity {
  accountId: ID;
  patientId: ID;
  kind: MemberLedgerKind;
  occurredAt: string;
  balanceChangeFen: number;
  pointsChange: number;
  balanceAfterFen: number;
  pointsAfter: number;
  operatorId: ID;
  note?: string;
  settlementId?: ID;
  membershipId?: ID;
  financeTransactionId?: ID;
}

export interface MemberSettlementAllocation {
  itemKey: string;
  amountFen: number;
}

/** 一次收款的会员结算批次；冲正以整批为单位，不删除原收款记录。 */
export interface MemberSettlement extends BaseEntity {
  settlementNo: string;
  billId: ID;
  patientId: ID;
  encounterId?: ID;
  membershipId?: ID;
  allocations: MemberSettlementAllocation[];
  cashPayments: Array<{
    paymentMethod: FinancePaymentMethod;
    paymentMethodLabel?: string;
    amountFen: number;
    financeTransactionId?: ID;
  }>;
  cashFen: number;
  balanceFen: number;
  pointsUsed: number;
  pointsDiscountFen: number;
  pointsEarned: number;
  /** 本批次使用的优惠券及减免；不生成财务收入流水。 */
  couponInstanceId?: ID;
  couponTemplateName?: string;
  couponDiscountFen?: number;
  couponAllocations?: MemberSettlementAllocation[];
  /** 含现金、余额、积分和券减免的所选项目核销总额。 */
  totalFen: number;
  status: 'ACTIVE' | 'REVERSED';
  occurredAt: string;
  operatorId: ID;
  idempotencyKey?: string;
  reversedAt?: string;
  reversedBy?: ID;
  reversalReason?: string;
}

/** 收费提交意图：同一幂等键只允许生成/追加一次应收与库存出库。 */
export interface ReceivableSubmission extends BaseEntity {
  id: ID;
  patientId: ID;
  encounterId?: ID;
  requestHash: string;
  receivableId: ID;
  appended: boolean;
}

export interface AuditEvent extends BaseEntity {
  actorId: ID;
  action: AuditAction;
  entityType: string;
  entityId: ID;
  summary: string;
  before?: unknown;
  after?: unknown;
  result: 'SUCCESS' | 'DENIED' | 'FAILED';
  requestId: string;
  source: 'LOCAL_WEB' | 'SYSTEM' | 'IMPORT' | 'RESTORE';
  metadata?: Record<string, string | number | boolean | undefined>;
}

export interface SyncOutboxItem extends BaseEntity {
  entityType: string;
  entityId: ID;
  operation: 'UPSERT' | 'DELETE';
  payload: unknown;
  attemptCount: number;
  lastError?: string;
  status: 'PENDING' | 'SYNCED' | 'FAILED';
}

export interface AppMeta {
  key: string;
  value: string;
}

export interface DashboardTask {
  id: string;
  kind: 'REPORT' | 'PERIO' | 'ASSET' | 'FOLLOW_UP' | 'APPOINTMENT';
  title: string;
  patientId?: ID;
  patientName?: string;
  dueText: string;
  status: string;
  route: string;
}
