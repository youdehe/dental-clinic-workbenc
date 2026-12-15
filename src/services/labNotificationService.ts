import type { LabFactory, LabOrder } from '@/domain/types';
import { labOrderDisplayName, labOrderQuantity } from '@/domain/labOrder';
import { dateKeyLocal, todayLocal } from './id';

export type LabNoticeKind = 'OVERDUE' | 'DUE_SOON' | 'TRY_IN';

export interface LabProgressNotice {
  id: string;
  orderId: string;
  kind: LabNoticeKind;
  title: string;
  detail: string;
  dueLabel?: string;
  factoryName: string;
  factoryPhone?: string;
  patientName?: string;
  orderNo: string;
  itemName: string;
  quantity: number;
  severity: 'red' | 'orange' | 'purple';
}

const ACTIVE_STATUSES = ['DRAFT', 'SENT', 'IN_PRODUCTION'] as const;

function daysBetween(date: string, today: string): number {
  return Math.round((new Date(`${date}T12:00:00`).getTime() - new Date(`${today}T12:00:00`).getTime()) / 86_400_000);
}

/** 总览“通知关注”筛选与铃铛共用同一口径，避免两边数量和单据不一致。 */
export function labProgressNoticeKind(order: LabOrder, today = todayLocal()): LabNoticeKind | undefined {
  if (order.status === 'CANCELLED' || order.status === 'COMPLETED') return undefined;
  if (order.status === 'READY_FOR_TRY_IN' || order.receivedAt) return 'TRY_IN';
  if (!ACTIVE_STATUSES.includes(order.status as typeof ACTIVE_STATUSES[number]) || !order.expectedAt) return undefined;
  const days = daysBetween(dateKeyLocal(order.expectedAt), today);
  if (days > 3) return undefined;
  return days < 0 ? 'OVERDUE' : 'DUE_SOON';
}

/**
 * 实时生成催办提醒，不复制订单数据。
 * 已逾期 / 未来 3 天到期且尚未收到修复体：优先电话询问工厂进展。
 * 已收到、待试戴：提醒诊所安排患者，而不是继续催工厂。
 */
export function buildLabProgressNotices(
  orders: LabOrder[],
  factories: LabFactory[],
  patients: Array<{ id: string; name: string }>,
  today = todayLocal(),
): LabProgressNotice[] {
  const factoryByName = new Map(factories.map((factory) => [factory.name.trim(), factory]));
  const patientById = new Map(patients.map((patient) => [patient.id, patient]));
  const notices: LabProgressNotice[] = [];

  for (const order of orders) {
    const kind = labProgressNoticeKind(order, today);
    if (!kind) continue;
    const factory = factoryByName.get(order.labName.trim());
    const patientName = order.patientId ? patientById.get(order.patientId)?.name : undefined;
    const base = {
      orderId: order.id,
      orderNo: order.orderNo,
      factoryName: order.labName,
      factoryPhone: formatFactoryPhone(order.labContact) || formatFactoryPhone(factory?.phone),
      patientName,
      itemName: labOrderDisplayName(order),
      quantity: labOrderQuantity(order),
    };

    if (kind === 'TRY_IN') {
      notices.push({
        ...base,
        id: `${order.id}|TRY_IN`,
        kind,
        title: '修复体已到，待安排试戴',
        detail: `${patientName || '未关联患者'} · ${labOrderDisplayName(order)}，请尽快联系患者预约试戴`,
        severity: 'purple',
      });
      continue;
    }

    const expected = dateKeyLocal(order.expectedAt!);
    const days = daysBetween(expected, today);
    const overdue = kind === 'OVERDUE';
    notices.push({
      ...base,
      id: `${order.id}|${kind}`,
      kind,
      title: overdue ? `加工已逾期 ${Math.max(1, -days)} 天` : days === 0 ? '加工今天到期，尚未收到' : `加工还有 ${days} 天到期`,
      detail: `${order.labName} · ${labOrderDisplayName(order)}${patientName ? ` · ${patientName}` : ''}，建议电话确认制作/寄送进展`,
      dueLabel: expected,
      severity: overdue ? 'red' : 'orange',
    });
  }

  return notices.sort((a, b) => {
    const rank = { OVERDUE: 0, DUE_SOON: 1, TRY_IN: 2 };
    return rank[a.kind] - rank[b.kind] || (a.dueLabel ?? '9999').localeCompare(b.dueLabel ?? '9999');
  });
}

export interface LabNoticeReadState {
  /** key 为通知 id，value 为最后已读日期；跨天后自动再次提醒。 */
  [noticeId: string]: string;
}

export function filterUnreadLabNotices(notices: LabProgressNotice[], readState: LabNoticeReadState, today = todayLocal()): LabProgressNotice[] {
  return notices.filter((notice) => readState[notice.id] !== today);
}

export function nextReadStateAfterOpening(notices: LabProgressNotice[], current: LabNoticeReadState, today = todayLocal()): LabNoticeReadState {
  const next = { ...current };
  const validIds = new Set(notices.map((notice) => notice.id));
  for (const key of Object.keys(next)) {
    // 清理 30 天前的已读标记；当前通知的状态变化会通过新 id 重新提醒。
    if (!validIds.has(key) && next[key] < dateKeyLocal(new Date(new Date(`${today}T12:00:00`).getTime() - 30 * 86_400_000).toISOString())) delete next[key];
  }
  for (const notice of notices) next[notice.id] = today;
  return next;
}

export function labOrderTargetPath(orderId: string): string {
  return `/lab?orderId=${encodeURIComponent(orderId)}`;
}

export function formatFactoryPhone(phone?: string): string | undefined {
  const value = phone?.trim();
  // 加工单联系方式也可能是微信或联系人；没有可用号码时回退到加工厂档案电话。
  if (!value || value.replace(/\D/g, '').length < 7) return undefined;
  return value;
}
