import { describe, expect, it } from 'vitest';
import type { LabOrder, LabProgressEvent } from '@/domain/types';
import { buildLabTaskReport, availableTaskPeriods } from './labTaskStatsService';

function makeOrder(id: string, patch: Partial<LabOrder> = {}): LabOrder {
  return {
    id, tenantId: 't', clinicId: 'c', createdAt: '2026-12-01T09:00:00', updatedAt: '2026-12-01T09:00:00', syncVersion: 1,
    orderNo: id, labName: '甲加工厂', category: '固定修复', itemName: '氧化锆全冠', quantity: 1,
    status: 'SENT', sentAt: '2026-12-03T12:00:00', ...patch,
  };
}

function makeEvent(id: string, orderId: string, action: LabProgressEvent['action'], occurredAt: string, note?: string): LabProgressEvent {
  return {
    id, tenantId: 't', clinicId: 'c', createdAt: occurredAt, updatedAt: occurredAt, syncVersion: 1,
    orderId, action, fromStatus: 'SENT', toStatus: 'SENT', occurredAt, operatorId: 'u', note,
  };
}

describe('加工任务统计', () => {
  const orders = [
    makeOrder('A-1', {
      quantity: 2, status: 'COMPLETED', receivedAt: '2026-12-08T15:00:00', completedAt: '2026-12-10T10:00:00',
    }),
    makeOrder('A-2', { labName: ' 甲加工厂 ', sentAt: '2026-12-15T12:00:00' }),
    makeOrder('B-1', { labName: '乙加工厂', sentAt: '2026-12-20T12:00:00', status: 'READY_FOR_TRY_IN', receivedAt: '2026-12-25T12:00:00' }),
    makeOrder('DRAFT', { status: 'DRAFT', sentAt: undefined }),
    makeOrder('MISSING-SENT-DATE', { status: 'SENT', sentAt: undefined }),
    makeOrder('CANCELLED', { status: 'CANCELLED', cancelledAt: '2026-12-12T12:00:00' }),
    makeOrder('NEXT-MONTH', { sentAt: '2027-01-02T12:00:00' }),
    makeOrder('LAST-YEAR', { sentAt: '2025-12-30T12:00:00' }),
  ];
  const events = [
    makeEvent('sign-1', 'A-1', 'FACTORY_SIGNED', '2026-12-05T10:00:00'),
    makeEvent('rework-1', 'A-1', 'REWORK', '2026-12-06T10:00:00', '边缘不密合，退回返工'),
    makeEvent('rework-2', 'A-1', 'REWORK', '2026-12-09T10:00:00', '重新制作后再次返工'),
    makeEvent('ordinary-note', 'A-2', 'NOTE', '2026-12-16T10:00:00', '电话沟通返工可能性，但未实际登记返工'),
  ];

  it('按发出月份汇总加工厂、日期节点和返工，不混入草稿或取消单', () => {
    const report = buildLabTaskReport(orders, events, 'month', '2026-12');

    expect(report.lines.map((line) => line.order.id)).toEqual(['B-1', 'A-2', 'A-1']);
    expect(report.totals).toMatchObject({
      orderCount: 3,
      quantity: 4,
      signedCount: 1,
      missingSignCount: 2,
      receivedCount: 2,
      missingReceiveCount: 1,
      completedCount: 1,
      pendingCompleteCount: 2,
      reworkOrderCount: 1,
      reworkCount: 2,
    });
    expect(report.factorySummaries).toHaveLength(2);
    expect(report.factorySummaries[0]).toMatchObject({ factoryName: '甲加工厂', orderCount: 2, quantity: 3, reworkCount: 2 });
    expect(report.lines.find((line) => line.order.id === 'A-1')).toMatchObject({
      factorySignedAt: '2026-12-05T10:00:00', reworkCount: 2, lastReworkNote: '重新制作后再次返工',
    });
    expect(report.lines.find((line) => line.order.id === 'A-2')?.reworkCount).toBe(0);
  });

  it('点击加工厂后只统计该厂，且汇总与明细使用同一筛选范围', () => {
    const report = buildLabTaskReport(orders, events, 'month', '2026-12', '甲加工厂');

    expect(report.lines).toHaveLength(2);
    expect(report.totals.orderCount).toBe(2);
    expect(report.totals.reworkCount).toBe(2);
    expect(report.factorySummaries).toHaveLength(2);
  });

  it('按年统计全年发出任务，并排除其他年份', () => {
    const report = buildLabTaskReport(orders, events, 'year', '2026');

    expect(report.totals.orderCount).toBe(3);
    expect(report.lines.some((line) => line.order.id === 'LAST-YEAR')).toBe(false);
    expect(buildLabTaskReport(orders, events, 'month', '2027-01').totals.orderCount).toBe(1);
    expect(buildLabTaskReport(orders, events, 'month', '2026-11').totals.orderCount).toBe(0);
  });

  it('旧数据只有返工标记而没有事件时按一次历史返工统计，不与事件重复叠加', () => {
    const flagged = makeOrder('FLAGGED', { rework: true, reworkReason: '旧备份中的返工说明' });
    const withoutEvents = buildLabTaskReport([flagged], [], 'month', '2026-12');
    expect(withoutEvents.lines[0]).toMatchObject({ reworkCount: 1, lastReworkNote: '旧备份中的返工说明' });

    const withEvent = buildLabTaskReport([flagged], [
      makeEvent('flagged-rework', 'FLAGGED', 'REWORK', '2026-12-04T10:00:00', '实际返工事件'),
    ], 'month', '2026-12');
    expect(withEvent.lines[0]).toMatchObject({ reworkCount: 1, lastReworkNote: '实际返工事件' });
  });

  it('提供当前周期和历史发出日期选项，空数据也保留当前月/年', () => {
    const empty = availableTaskPeriods([], new Date(2026, 11, 13));
    expect(empty).toEqual({ months: ['2026-12'], years: ['2026'] });

    const periods = availableTaskPeriods(orders, new Date(2026, 11, 13));
    expect(periods.months).toEqual(['2027-01', '2026-12', '2025-12']);
    expect(periods.years).toEqual(['2027', '2026', '2025']);
  });
});
