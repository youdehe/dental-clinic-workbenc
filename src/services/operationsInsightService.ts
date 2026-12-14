import type {
  Encounter,
  InventoryBatch,
  InventoryItem,
  InventoryMovement,
  LabOrder,
  LabProgressEvent,
} from '@/domain/types';
import { dateKeyLocal } from './id';

const DAY_MS = 86_400_000;
const MAX_DETAIL_ROWS = 6;
const ACTIVE_LAB_STATUSES: ReadonlySet<LabOrder['status']> = new Set([
  'DRAFT', 'SENT', 'IN_PRODUCTION', 'READY_FOR_TRY_IN',
]);

export interface OperationsInsightsParams {
  /** 统计区间，日期均按本机日历解释，首尾包含。 */
  from: string;
  to: string;
  /** 今天（YYYY-MM-DD），用于加工逾期和库存效期。 */
  today: string;
  /** 当前时刻 ISO；仅用于判断预约是否已到应诊时间。 */
  asOfIso: string;
  encounters: Encounter[];
  labOrders: LabOrder[];
  labEvents: LabProgressEvent[];
  inventoryMovements: InventoryMovement[];
  inventoryBatches: InventoryBatch[];
  inventoryItems: InventoryItem[];
}

export interface AppointmentInsight {
  total: number;
  valid: number;
  due: number;
  completed: number;
  arrived: number;
  cancelled: number;
  unfinishedPast: number;
  completionRate: number | null;
  arrivalRate: number | null;
}

export interface LabOverdueRow {
  id: string;
  orderNo: string;
  labName: string;
  itemName: string;
  expectedAt: string;
  status: LabOrder['status'];
}

export interface LabInsight {
  rangeCreated: number;
  completedInRange: number;
  onTimeEligible: number;
  onTime: number;
  onTimeRate: number | null;
  active: number;
  overdue: number;
  reworkEvents: number;
  reworkOrders: number;
  overdueRows: LabOverdueRow[];
}

export interface InventoryQuantityRow {
  itemId: string;
  name: string;
  unit: string;
  quantity: number;
}

export interface InventoryExpiryRow {
  id: string;
  itemName: string;
  batchNo: string;
  expiryDate: string;
  quantity: number;
  unit: string;
  daysToExpiry: number;
  expired: boolean;
}

export interface InventoryInsight {
  /** 区间内有效 OUT / SCRAP 流水笔数。 */
  outCount: number;
  scrapCount: number;
  outRows: InventoryQuantityRow[];
  scrapQuantityByItem: InventoryQuantityRow[];
  /** 以下两个数字均为批次数量，不是批次内物资数量之和。 */
  expiredCount: number;
  expiringCount: number;
  /** 已过期及预警期内、按效期升序排列的前 6 个批次。 */
  expiryRows: InventoryExpiryRow[];
}

export interface OperationsInsights {
  appointment: AppointmentInsight;
  lab: LabInsight;
  inventory: InventoryInsight;
}

function deleted(record: { deletedAt?: string | null }): boolean {
  return Boolean(record.deletedAt);
}

function inDateRange(value: string | undefined, from: string, to: string): boolean {
  if (!value) return false;
  const key = dateKeyLocal(value);
  return key >= from && key <= to;
}

/** 百分比保留 1 位小数；使用整数四舍五入，分母为 0 时返回 null。 */
function rate(part: number, total: number): number | null {
  if (total <= 0) return null;
  const tenths = Math.floor((part * 2000 + total) / (total * 2));
  return tenths / 10;
}

/** 将 YYYY-MM-DD 转为 UTC 日历日序号，避免时区与夏令时影响日期差。 */
function calendarDayNumber(value: string): number | undefined {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateKeyLocal(value));
  if (!match) return undefined;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const time = Date.UTC(year, month - 1, day);
  const date = new Date(time);
  if (
    !Number.isFinite(time)
    || date.getUTCFullYear() !== year
    || date.getUTCMonth() !== month - 1
    || date.getUTCDate() !== day
  ) return undefined;
  return time / DAY_MS;
}

function appointmentInsight(params: OperationsInsightsParams): AppointmentInsight {
  const result: AppointmentInsight = {
    total: 0, valid: 0, due: 0, completed: 0, arrived: 0, cancelled: 0,
    unfinishedPast: 0, completionRate: null, arrivalRate: null,
  };
  const asOfTime = Date.parse(params.asOfIso);

  for (const encounter of params.encounters) {
    if (deleted(encounter) || !inDateRange(encounter.scheduledAt, params.from, params.to)) continue;
    result.total += 1;
    if (encounter.status === 'CANCELLED') {
      result.cancelled += 1;
      continue;
    }
    result.valid += 1;
    const scheduledTime = Date.parse(encounter.scheduledAt);
    const durationMinutes = encounter.durationMinutes && encounter.durationMinutes > 0
      ? encounter.durationMinutes
      : 30;
    const expectedEndTime = scheduledTime + durationMinutes * 60_000;
    // 未到预计结束时间的预约（包括正在接诊）不进入历史未完成分母。
    if (!(expectedEndTime <= asOfTime)) continue;
    result.due += 1;
    if (encounter.status === 'COMPLETED') result.completed += 1;
    if (encounter.status === 'ARRIVED' || encounter.status === 'IN_PROGRESS' || encounter.status === 'COMPLETED') {
      result.arrived += 1;
    }
  }

  result.unfinishedPast = result.due - result.completed;
  result.completionRate = rate(result.completed, result.due);
  result.arrivalRate = rate(result.arrived, result.due);
  return result;
}

function labInsight(params: OperationsInsightsParams): LabInsight {
  const orders = params.labOrders.filter((order) => !deleted(order) && order.status !== 'CANCELLED');
  let rangeCreated = 0;
  let completedInRange = 0;
  let onTimeEligible = 0;
  let onTime = 0;

  for (const order of orders) {
    if (inDateRange(order.createdAt, params.from, params.to)) rangeCreated += 1;
    if (!order.completedAt || !inDateRange(order.completedAt, params.from, params.to)) continue;
    completedInRange += 1;
    if (!order.expectedAt) continue;
    onTimeEligible += 1;
    if (dateKeyLocal(order.completedAt) <= dateKeyLocal(order.expectedAt)) onTime += 1;
  }

  const activeOrders = orders.filter((order) => ACTIVE_LAB_STATUSES.has(order.status));
  const overdueOrders = activeOrders
    .filter((order) => order.expectedAt && dateKeyLocal(order.expectedAt) < params.today)
    .sort((a, b) => {
      const left = dateKeyLocal(a.expectedAt!);
      const right = dateKeyLocal(b.expectedAt!);
      return left.localeCompare(right) || a.expectedAt!.localeCompare(b.expectedAt!) || a.id.localeCompare(b.id);
    });

  const reworkOrders = new Set<string>();
  let reworkEvents = 0;
  for (const event of params.labEvents) {
    if (event.action !== 'REWORK' || deleted(event)) continue;
    if (!inDateRange(event.occurredAt, params.from, params.to)) continue;
    reworkEvents += 1;
    reworkOrders.add(event.orderId);
  }

  return {
    rangeCreated,
    completedInRange,
    onTimeEligible,
    onTime,
    onTimeRate: rate(onTime, onTimeEligible),
    active: activeOrders.length,
    overdue: overdueOrders.length,
    reworkEvents,
    reworkOrders: reworkOrders.size,
    overdueRows: overdueOrders.slice(0, MAX_DETAIL_ROWS).map((order) => ({
      id: order.id,
      orderNo: order.orderNo,
      labName: order.labName,
      itemName: order.itemName,
      expectedAt: order.expectedAt!,
      status: order.status,
    })),
  };
}

function quantityRows(groups: Map<string, InventoryQuantityRow>): InventoryQuantityRow[] {
  return [...groups.values()].sort((a, b) => (
    b.quantity - a.quantity || a.name.localeCompare(b.name, 'zh-CN') || a.unit.localeCompare(b.unit)
  ));
}

function inventoryInsight(params: OperationsInsightsParams): InventoryInsight {
  // 历史流水需要保留停用物资的名称；同一物资若单位发生变化，也不合并数量。
  const itemById = new Map(params.inventoryItems.map((item) => [item.id, item]));
  const outGroups = new Map<string, InventoryQuantityRow>();
  const scrapGroups = new Map<string, InventoryQuantityRow>();
  let outCount = 0;
  let scrapCount = 0;

  for (const movement of params.inventoryMovements) {
    if (deleted(movement) || !inDateRange(movement.occurredAt, params.from, params.to)) continue;
    if (movement.type !== 'OUT' && movement.type !== 'SCRAP') continue;
    if (movement.type === 'OUT') outCount += 1;
    else scrapCount += 1;
    // 库房流水按库存增减记账：OUT/SCRAP 为负数，历史数据也可能存过正数。
    const quantity = Math.abs(movement.quantity);
    if (!(quantity > 0)) continue;

    const item = itemById.get(movement.itemId);
    const unit = item?.unit ?? '';
    const key = JSON.stringify([movement.itemId, unit]);
    const groups = movement.type === 'OUT' ? outGroups : scrapGroups;
    const row = groups.get(key) ?? {
      itemId: movement.itemId,
      name: item?.name || '未知物资',
      unit,
      quantity: 0,
    };
    row.quantity += quantity;
    groups.set(key, row);
  }

  const todayDay = calendarDayNumber(params.today);
  const expiryCandidates: InventoryExpiryRow[] = [];
  let expiredCount = 0;
  let expiringCount = 0;

  if (todayDay !== undefined) {
    for (const batch of params.inventoryBatches) {
      if (deleted(batch) || batch.status !== 'ACTIVE' || !(batch.quantity > 0) || !batch.expiryDate) continue;
      const expiryDate = dateKeyLocal(batch.expiryDate);
      const expiryDay = calendarDayNumber(expiryDate);
      if (expiryDay === undefined) continue;
      const daysToExpiry = expiryDay - todayDay;
      const item = itemById.get(batch.itemId);
      // 效期预警关联启用物资；档案缺失时保留批次事实并采用默认预警期。
      const activeItem = item?.active && !deleted(item) ? item : undefined;
      const warnDays = activeItem?.expiryWarnDays ?? 90;
      const expired = daysToExpiry < 0;
      const expiring = !expired && daysToExpiry <= warnDays;
      if (!expired && !expiring) continue;
      if (expired) expiredCount += 1;
      else expiringCount += 1;
      expiryCandidates.push({
        id: batch.id,
        itemName: activeItem?.name || item?.name || '未知物资',
        batchNo: batch.batchNo,
        expiryDate,
        quantity: batch.quantity,
        unit: activeItem?.unit || item?.unit || '',
        daysToExpiry,
        expired,
      });
    }
  }

  expiryCandidates.sort((a, b) => (
    a.daysToExpiry - b.daysToExpiry || a.expiryDate.localeCompare(b.expiryDate) || a.id.localeCompare(b.id)
  ));

  return {
    outCount,
    scrapCount,
    outRows: quantityRows(outGroups),
    scrapQuantityByItem: quantityRows(scrapGroups),
    expiredCount,
    expiringCount,
    expiryRows: expiryCandidates.slice(0, MAX_DETAIL_ROWS),
  };
}

/** 运营概览的预约、加工与库存区间聚合；不推断爽约，不估算缺失数据。 */
export function buildOperationsInsights(params: OperationsInsightsParams): OperationsInsights {
  return {
    appointment: appointmentInsight(params),
    lab: labInsight(params),
    inventory: inventoryInsight(params),
  };
}
