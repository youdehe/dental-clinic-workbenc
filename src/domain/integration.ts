import type { BaseEntity, ID } from './types';

/** MANUAL 为现有厂商文件导入；LOCAL_PATH 可读取本机/UNC 共享目录；NETWORK_URL 读取 HTTP(S) JSON 清单及文件。 */
export type IntegrationDataSourceKind = 'LOCAL_PATH' | 'NETWORK_URL';

export interface IntegrationDataSource extends BaseEntity {
  name: string;
  /** 对应既有厂商配置；通用数据源为 GENERIC。 */
  provider: string;
  kind: IntegrationDataSourceKind;
  /** 本地绝对目录、UNC 共享路径，或网络清单 URL；支持患者/就诊占位符。 */
  location: string;
  /** 网络清单或文件下载时使用的 Bearer Token；留空编辑表示保留原值。 */
  credential?: string;
  enabled: boolean;
  autoReadOnLeave: boolean;
  recursive: boolean;
  /** 最近一次读取的摘要，仅用于列表展示；权威明细在 IntegrationIngestRun。 */
  lastRunAt?: string;
  lastRunStatus?: IntegrationRunStatus;
}

export type IntegrationRunTrigger = 'LEAVE' | 'MANUAL';
export type IntegrationRunStatus = 'QUEUED' | 'RUNNING' | 'SUCCESS' | 'PARTIAL' | 'FAILED' | 'NO_DATA';

export interface IntegrationIngestRun extends BaseEntity {
  sourceId: ID;
  sourceName: string;
  encounterId: ID;
  patientId: ID;
  trigger: IntegrationRunTrigger;
  /** 离店触发按 encounter + source + leftAt 幂等；手动补读使用独立键。 */
  idempotencyKey: string;
  status: IntegrationRunStatus;
  startedAt?: string;
  finishedAt?: string;
  discovered: number;
  imported: number;
  skipped: number;
  unmatched: number;
  failed: number;
  message?: string;
  errors?: string[];
}

/** 管理员登记的可信外部功能入口；当前不加载任意远程脚本。 */
export interface FunctionalModule extends BaseEntity {
  name: string;
  description?: string;
  entryUrl: string;
  enabled: boolean;
  sortOrder: number;
}
