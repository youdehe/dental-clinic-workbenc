import type { BaseEntity, ID } from './types';

export type RoutineFrequency = 'DAILY' | 'WEEKLY' | 'MONTHLY' | 'QUARTERLY' | 'YEARLY' | 'ONCE';
export type RoutineCategory = 'INFECTION' | 'WASTE_WATER' | 'EQUIPMENT' | 'TRAINING' | 'REPORT' | 'SAFETY' | 'OTHER';
export type RoutineTaskStatus = 'PENDING' | 'DONE' | 'SKIPPED';
export type RoutineTrainingStatus = 'PLANNED' | 'COMPLETED';

export interface RoutineAttachment {
  id: ID;
  blobId: ID;
  fileName: string;
  mimeType: string;
  size: number;
  uploadedAt: string;
}

/** 可编辑的周期工作模板；内置模板只提供建议，不代表当地法定频次。 */
export interface RoutineTaskTemplate extends BaseEntity {
  name: string;
  category: RoutineCategory;
  frequency: Exclude<RoutineFrequency, 'ONCE'>;
  /** 相对本周期最后一天的截止偏移；月报可设为次月 5 日（offset=5）。 */
  dueOffsetDays: number;
  /** 提前多少天进入“即将到期”提醒。 */
  leadDays: number;
  assigneeId?: ID;
  instructions?: string;
  requiredEvidence: boolean;
  active: boolean;
  builtin?: boolean;
  createdBy?: ID;
  updatedBy?: ID;
}

/** 每个模板每个周期只生成一条；完成后保留快照，不被后续模板修改覆盖。 */
export interface RoutineTask extends BaseEntity {
  templateId?: ID;
  dedupeKey: string;
  title: string;
  category: RoutineCategory;
  frequency: RoutineFrequency;
  periodKey: string;
  periodStart: string;
  periodEnd: string;
  dueDate: string;
  leadDays?: number;
  assigneeId?: ID;
  instructions?: string;
  requiredEvidence: boolean;
  status: RoutineTaskStatus;
  result?: string;
  exceptionReason?: string;
  completedBy?: ID;
  /** 实际办理日期，允许补录；completedAt 是系统写入时间。 */
  completedDate?: string;
  completedAt?: string;
  closedAt?: string;
  attachments: RoutineAttachment[];
  /** 可选关联，仅用于从例行事项打开真实消毒记录；不会自动改变批次或监测结论。 */
  disinfectionLink?: {
    entityType: 'CYCLE' | 'MONITORING';
    entityId: ID;
    label: string;
  };
}

export interface RoutineTraining extends BaseEntity {
  employeeId: ID;
  title: string;
  category: RoutineCategory;
  plannedDate: string;
  completedDate?: string;
  status: RoutineTrainingStatus;
  trainer?: string;
  hours?: number;
  content?: string;
  result?: string;
  certificateNo?: string;
  nextDueDate?: string;
  attachments: RoutineAttachment[];
}

export const ROUTINE_FREQUENCY_LABELS: Record<RoutineFrequency, string> = {
  DAILY: '每日', WEEKLY: '每周', MONTHLY: '每月', QUARTERLY: '每季度', YEARLY: '每年', ONCE: '单次',
};

export const ROUTINE_CATEGORY_LABELS: Record<RoutineCategory, string> = {
  INFECTION: '消毒与院感',
  WASTE_WATER: '医疗废物与废水',
  EQUIPMENT: '设备与设施',
  TRAINING: '员工培训',
  REPORT: '报表填报',
  SAFETY: '安全与合规',
  OTHER: '其他例行工作',
};
