import type { BaseEntity, ID } from '@/domain/types';

export type DisinfectionDeviceType = 'AUTOCLAVE' | 'ULTRASONIC' | 'WASHER' | 'UV_CABINET' | 'OTHER';
export type DisinfectionKind = 'STERILIZATION' | 'DISINFECTION';
export type DisinfectionMethod = 'STEAM' | 'FLASH_STEAM' | 'CHEMICAL' | 'ULTRASONIC' | 'UV' | 'OTHER';
export type CycleResult = 'PENDING' | 'PASS' | 'FAIL';
export type ReleaseStatus = 'PENDING' | 'RELEASED' | 'QUARANTINED';
export type IndicatorResult = 'PASS' | 'FAIL';
export type MonitoringType = 'BIOLOGICAL' | 'CHEMICAL' | 'BOWIE_DICK' | 'PROCESS';
export type MonitoringResult = 'PENDING' | 'PASS' | 'FAIL';

export type DisinfectionConnectionMode = 'MANUAL' | 'FILE_IMPORT' | 'API';
export type DisinfectionAttachmentKind =
  | 'CYCLE_PRINTOUT' | 'PHYSICAL_CHEMICAL' | 'EXCEPTION_SCENE' | 'EXCEPTION_REVIEW'
  | 'RELEASE_EVIDENCE' | 'MONITORING_RESULT' | 'PACKAGING' | 'PACK_LABEL' | 'USAGE_EVIDENCE' | 'OTHER';

export interface DisinfectionAttachment {
  id: ID;
  blobId: ID;
  fileName: string;
  mimeType: string;
  size: number;
  sha256: string;
  kind: DisinfectionAttachmentKind;
  /** 操作员针对本张照片/凭证填写的说明，如锅次、试纸位置、异常现象。 */
  caption?: string;
  /** 拍摄或凭证记录时间；未填写时仅展示上传时间，不自动推断为业务发生时间。 */
  capturedAt?: string;
  editedById?: ID;
  editedAt?: string;
  uploadedById: ID;
  uploadedAt: string;
}

export interface DisinfectionExternalRef {
  /** 厂商或标准适配器标识；不是连接成功状态。 */
  provider?: string;
  /** 厂商记录号；与设备共同用于幂等。 */
  recordId?: string;
  importId?: ID;
  externalUpdatedAt?: string;
  rawPayload?: string;
}

export interface DisinfectionDevice extends BaseEntity {
  name: string;
  code: string;
  type: DisinfectionDeviceType;
  model?: string;
  location?: string;
  manufacturer?: string;
  commissionDate?: string;
  /** 由门诊按自身监测制度填写；为空表示未设置到期提醒，不代表无需监测。 */
  nextMonitoringAt?: string;
  note?: string;
  active: boolean;
  connectionMode?: DisinfectionConnectionMode;
  externalDeviceId?: string;
  adapterId?: string;
  lastImportAt?: string;
  lastImportStatus?: 'SUCCESS' | 'PARTIAL' | 'FAILED';
  lastImportMessage?: string;
}

export interface DisinfectionCycle extends BaseEntity {
  cycleNo: string;
  deviceId: string;
  kind: DisinfectionKind;
  method: DisinfectionMethod;
  startedAt: string;
  completedAt?: string;
  operatorId: string;
  loadDescription?: string;
  instrumentCount?: number;
  temperatureC?: number;
  durationMinutes?: number;
  physicalResult?: IndicatorResult;
  chemicalResult?: IndicatorResult;
  result: CycleResult;
  releaseStatus: ReleaseStatus;
  exceptionNote?: string;
  actionNote?: string;
  /** 是否仍有异常、召回或隔离事项未完成处理；旧记录缺失时按处理时间兼容判断。 */
  exceptionOpen?: boolean;
  quarantineReason?: string;
  handledById?: string;
  handledAt?: string;
  releasedById?: string;
  releasedAt?: string;
  releaseNote?: string;
  note?: string;
  attachments?: DisinfectionAttachment[];
  external?: DisinfectionExternalRef;
  /** 外部导入值仅保留原始证据；人工核对前不自动放行。 */
  importedNeedsReview?: boolean;
}

export interface DisinfectionMonitoring extends BaseEntity {
  monitoringNo: string;
  type: MonitoringType;
  deviceId: string;
  cycleId?: string;
  sampledAt: string;
  result: MonitoringResult;
  completedAt?: string;
  operatorId: string;
  lotNo?: string;
  note?: string;
  completedById?: ID;
  attachments?: DisinfectionAttachment[];
  external?: DisinfectionExternalRef;
  importedNeedsReview?: boolean;
}

export type DisinfectionPackStatus = 'PACKED' | 'AVAILABLE' | 'USED' | 'RECALLED' | 'SCRAPPED';
export type DisinfectionUsageStatus = 'ACTIVE' | 'VOIDED';

export interface DisinfectionPack extends BaseEntity {
  packNo: string;
  name: string;
  cycleId: ID;
  deviceId: ID;
  packedById: ID;
  packedAt: string;
  /** 由操作员按包装、设备及门诊制度填写；空值表示未登记失效日期。 */
  expiresAt?: string;
  status: DisinfectionPackStatus;
  note?: string;
  attachments?: DisinfectionAttachment[];
  recalledAt?: string;
  recallReason?: string;
  scrappedAt?: string;
  scrapReason?: string;
}

export interface DisinfectionUsage extends BaseEntity {
  packId: ID;
  cycleId: ID;
  deviceId: ID;
  patientId: ID;
  encounterId: ID;
  usedAt: string;
  usedById: ID;
  note?: string;
  status: DisinfectionUsageStatus;
  attachments?: DisinfectionAttachment[];
  voidedAt?: string;
  voidedById?: ID;
  voidReason?: string;
}

export type DisinfectionImportEntity = 'CYCLE' | 'MONITORING';
export type DisinfectionImportStatus = 'PREVIEWED' | 'COMMITTED' | 'FAILED';

export interface DisinfectionImportError {
  row: number;
  externalRecordId?: string;
  message: string;
}

export interface DisinfectionImport extends BaseEntity {
  fileName: string;
  mimeType?: string;
  size: number;
  sha256: string;
  format: 'CSV_V1' | 'JSON_V1';
  adapterId: string;
  deviceId?: ID;
  status: DisinfectionImportStatus;
  totalRows: number;
  createdCount: number;
  skippedCount: number;
  conflictCount: number;
  errorCount: number;
  errors: DisinfectionImportError[];
  importedById: ID;
  committedAt?: string;
  note?: string;
}

export interface DisinfectionDeviceSummary {
  deviceId: string;
  deviceName: string;
  total: number;
  pass: number;
  fail: number;
  pending: number;
  instrumentCount: number;
}

export interface DisinfectionReportSummary {
  total: number;
  sterilization: number;
  disinfection: number;
  pass: number;
  fail: number;
  pending: number;
  released: number;
  quarantined: number;
  openExceptions: number;
  handledExceptions: number;
  instruments: number;
  monitoringTotal: number;
  monitoringPass: number;
  monitoringFail: number;
  monitoringPending: number;
  devices: DisinfectionDeviceSummary[];
}

export interface DisinfectionReport extends BaseEntity {
  reportNo: string;
  title: string;
  periodFrom: string;
  periodTo: string;
  generatedBy: string;
  summary: DisinfectionReportSummary;
  note?: string;
}

export const DISINFECTION_DEVICE_LABELS: Record<DisinfectionDeviceType, string> = {
  AUTOCLAVE: '压力蒸汽灭菌器',
  ULTRASONIC: '超声清洗机',
  WASHER: '清洗消毒机',
  UV_CABINET: '紫外线消毒柜',
  OTHER: '其他设备',
};

export const DISINFECTION_METHOD_LABELS: Record<DisinfectionMethod, string> = {
  STEAM: '压力蒸汽灭菌',
  FLASH_STEAM: '快速压力蒸汽灭菌',
  CHEMICAL: '化学消毒 / 灭菌',
  ULTRASONIC: '超声清洗',
  UV: '紫外线消毒',
  OTHER: '其他方式',
};

export const CYCLE_RESULT_LABELS: Record<CycleResult, string> = {
  PENDING: '待确认',
  PASS: '合格',
  FAIL: '异常',
};

export const RELEASE_STATUS_LABELS: Record<ReleaseStatus, string> = {
  PENDING: '待放行',
  RELEASED: '已放行',
  QUARANTINED: '隔离 / 停用',
};

export const MONITORING_TYPE_LABELS: Record<MonitoringType, string> = {
  BIOLOGICAL: '生物监测',
  CHEMICAL: '化学监测',
  BOWIE_DICK: 'B-D 测试',
  PROCESS: '过程 / 物理监测',
};

export const MONITORING_RESULT_LABELS: Record<MonitoringResult, string> = {
  PENDING: '待结果',
  PASS: '合格',
  FAIL: '异常',
};

export const DISINFECTION_CONNECTION_LABELS: Record<DisinfectionConnectionMode, string> = {
  MANUAL: '人工登记',
  FILE_IMPORT: '文件导入',
  API: '接口绑定（待联调）',
};

export const DISINFECTION_ATTACHMENT_LABELS: Record<DisinfectionAttachmentKind, string> = {
  CYCLE_PRINTOUT: '设备打印单 / 运行曲线',
  PHYSICAL_CHEMICAL: '物理 / 化学监测凭证',
  EXCEPTION_SCENE: '异常现场',
  EXCEPTION_REVIEW: '处理与复查凭证',
  RELEASE_EVIDENCE: '放行核对依据',
  MONITORING_RESULT: '监测结果 / 培养凭证',
  PACKAGING: '包装与指示卡',
  PACK_LABEL: '器械包标识 / 条码',
  USAGE_EVIDENCE: '使用登记凭证',
  OTHER: '其他凭证',
};

export const DISINFECTION_PACK_STATUS_LABELS: Record<DisinfectionPackStatus, string> = {
  PACKED: '已打包待放行',
  AVAILABLE: '可用',
  USED: '已使用',
  RECALLED: '已召回 / 停用',
  SCRAPPED: '已报废',
};

export function cycleTone(result: CycleResult): 'green' | 'red' | 'orange' {
  return result === 'PASS' ? 'green' : result === 'FAIL' ? 'red' : 'orange';
}

export function releaseTone(status: ReleaseStatus): 'green' | 'red' | 'orange' {
  return status === 'RELEASED' ? 'green' : status === 'QUARANTINED' ? 'red' : 'orange';
}

export function monitoringTone(result: MonitoringResult): 'green' | 'red' | 'orange' {
  return result === 'PASS' ? 'green' : result === 'FAIL' ? 'red' : 'orange';
}

export function localDateTimeInput(value = new Date()): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  const pad = (input: number) => String(input).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function defaultMonitoringDue(): string {
  const date = new Date();
  date.setDate(date.getDate() + 7);
  return localDateTimeInput(date).slice(0, 10);
}
