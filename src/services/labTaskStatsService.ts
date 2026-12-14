import type { LabOrder, LabProgressEvent } from '@/domain/types';
import { labOrderQuantity } from '@/domain/labOrder';

export type LabTaskPeriod = 'month' | 'year';
export type LabTaskFactoryFilter = 'ALL' | string;

export interface LabTaskLine {
  order: LabOrder;
  /** 首次有效厂签留痕时间；没有记录时为空，不能据此推断实际未签收。 */
  factorySignedAt?: string;
  reworkCount: number;
  lastReworkNote?: string;
}

export interface LabTaskFactorySummary {
  factoryName: string;
  orderCount: number;
  quantity: number;
  signedCount: number;
  receivedCount: number;
  completedCount: number;
  reworkOrderCount: number;
  reworkCount: number;
}

export interface LabTaskTotals extends LabTaskFactorySummary {
  /** 没有厂签 / 收回日期的任务；可能是未办理，也可能是历史数据未补录。 */
  missingSignCount: number;
  missingReceiveCount: number;
  pendingCompleteCount: number;
}

export interface LabTaskReport {
  period: LabTaskPeriod;
  periodKey: string;
  lines: LabTaskLine[];
  factorySummaries: LabTaskFactorySummary[];
  totals: LabTaskTotals;
}

/** 按本机日历取日期，避免 UTC 切片在月初、年末发生归属偏移。 */
export function localDateKey(value?: string): string | undefined {
  if (!value) return undefined;
  const date = new Date(value.length === 10 ? `${value}T00:00:00` : value);
  if (Number.isNaN(date.getTime())) return undefined;
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function currentMonthKey(now = new Date()): string {
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
}

export function currentYearKey(now = new Date()): string {
  return String(now.getFullYear());
}

export function taskPeriodKey(value: string | undefined, period: LabTaskPeriod): string | undefined {
  const date = localDateKey(value);
  if (!date) return undefined;
  return period === 'month' ? date.slice(0, 7) : date.slice(0, 4);
}

function emptyFactorySummary(factoryName: string): LabTaskFactorySummary {
  return {
    factoryName,
    orderCount: 0,
    quantity: 0,
    signedCount: 0,
    receivedCount: 0,
    completedCount: 0,
    reworkOrderCount: 0,
    reworkCount: 0,
  };
}

function summarize(factoryName: string, lines: LabTaskLine[]): LabTaskFactorySummary {
  const summary = emptyFactorySummary(factoryName);
  for (const line of lines) {
    summary.orderCount += 1;
    summary.quantity += labOrderQuantity(line.order);
    if (line.factorySignedAt) summary.signedCount += 1;
    if (line.order.receivedAt) summary.receivedCount += 1;
    if (line.order.completedAt || line.order.status === 'COMPLETED') summary.completedCount += 1;
    if (line.reworkCount > 0) summary.reworkOrderCount += 1;
    summary.reworkCount += line.reworkCount;
  }
  return summary;
}

function withPending(summary: LabTaskFactorySummary): LabTaskTotals {
  return {
    ...summary,
    missingSignCount: summary.orderCount - summary.signedCount,
    missingReceiveCount: summary.orderCount - summary.receivedCount,
    pendingCompleteCount: summary.orderCount - summary.completedCount,
  };
}

/**
 * 加工任务统计：只统计已发出且未取消的加工单，按实际发出日期归月/年。
 * 厂签、返工分别读取 FACTORY_SIGNED / REWORK 事件；普通备注中的“返工”不计入。
 */
export function buildLabTaskReport(
  orders: LabOrder[],
  events: LabProgressEvent[],
  period: LabTaskPeriod,
  periodKey: string,
  factoryFilter: LabTaskFactoryFilter = 'ALL',
): LabTaskReport {
  const signedByOrder = new Map<string, string>();
  const reworkByOrder = new Map<string, LabProgressEvent[]>();

  for (const event of events) {
    if (event.action === 'FACTORY_SIGNED') {
      const previous = signedByOrder.get(event.orderId);
      if (!previous || event.occurredAt < previous) signedByOrder.set(event.orderId, event.occurredAt);
    }
    if (event.action === 'REWORK') {
      const list = reworkByOrder.get(event.orderId) ?? [];
      list.push(event);
      reworkByOrder.set(event.orderId, list);
    }
  }

  const periodLines: LabTaskLine[] = [];
  for (const order of orders) {
    if (order.status === 'CANCELLED' || !order.sentAt) continue;
    if (taskPeriodKey(order.sentAt, period) !== periodKey) continue;
    const reworkEvents = (reworkByOrder.get(order.id) ?? []).slice().sort((a, b) => b.occurredAt.localeCompare(a.occurredAt));
    // 旧备份可能只有返工标记、没有事件；仅在没有事件时按一次历史返工兜底，避免重复计数。
    const reworkCount = Math.max(reworkEvents.length, order.rework ? 1 : 0);
    periodLines.push({
      order,
      factorySignedAt: signedByOrder.get(order.id),
      reworkCount,
      lastReworkNote: reworkEvents[0]?.note ?? order.reworkReason,
    });
  }

  const byFactory = new Map<string, LabTaskLine[]>();
  for (const line of periodLines) {
    const name = line.order.labName.trim() || '未填写加工厂';
    const list = byFactory.get(name) ?? [];
    list.push(line);
    byFactory.set(name, list);
  }

  const factorySummaries = [...byFactory.entries()]
    .map(([name, lines]) => summarize(name, lines))
    .sort((a, b) => b.orderCount - a.orderCount || a.factoryName.localeCompare(b.factoryName, 'zh-CN'));

  const lines = factoryFilter === 'ALL'
    ? periodLines
    : periodLines.filter((line) => (line.order.labName.trim() || '未填写加工厂') === factoryFilter);
  lines.sort((a, b) => (b.order.sentAt ?? '').localeCompare(a.order.sentAt ?? ''));

  return {
    period,
    periodKey,
    lines,
    factorySummaries,
    totals: withPending(summarize('全部加工厂', lines)),
  };
}

/** 从实际发出日期生成可选项，同时保留当前月/年，避免新账户没有选项。 */
export function availableTaskPeriods(orders: LabOrder[], now = new Date()): { months: string[]; years: string[] } {
  const months = new Set<string>([currentMonthKey(now)]);
  const years = new Set<string>([currentYearKey(now)]);
  for (const order of orders) {
    if (!order.sentAt) continue;
    const month = taskPeriodKey(order.sentAt, 'month');
    const year = taskPeriodKey(order.sentAt, 'year');
    if (month) months.add(month);
    if (year) years.add(year);
  }
  return {
    months: [...months].sort((a, b) => b.localeCompare(a)),
    years: [...years].sort((a, b) => b.localeCompare(a)),
  };
}
