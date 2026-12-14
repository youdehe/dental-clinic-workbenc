import { describe, expect, it } from 'vitest';
import type { FinanceTransaction, Receivable } from '@/domain/types';
import {
  buildMonthlyCashFlow, buildReceivableReport, outstandingOfBill,
  summarizeBillsForPeriod, summarizeCashFlow,
} from './financeReportService';

function tx(id: string, patch: Partial<FinanceTransaction>): FinanceTransaction {
  return {
    id, type: 'INCOME', category: 'TREATMENT', amountFen: 10_000,
    occurredAt: '2026-12-01', paymentMethod: 'WECHAT', summary: id,
    status: 'ACTIVE',
    ...patch,
  } as FinanceTransaction;
}

function bill(id: string, patch: Partial<Receivable>): Receivable {
  return {
    id, billNo: id, issuedAt: '2026-12-01', totalFen: 10_000, receivedFen: 0,
    status: 'OPEN', items: [],
    ...patch,
  } as Receivable;
}

describe('现金流量表聚合', () => {
  it('排除作废流水，并将设备/维修暂列投资活动', () => {
    const summary = summarizeCashFlow([
      tx('income', { amountFen: 12_000 }),
      tx('refund', { type: 'EXPENSE', category: 'REFUND', amountFen: 2_000 }),
      tx('rent', { type: 'EXPENSE', category: 'RENT', amountFen: 3_000 }),
      tx('equipment', { type: 'EXPENSE', category: 'EQUIPMENT', amountFen: 5_000 }),
      tx('void', { amountFen: 99_000, status: 'VOID' }),
    ]);

    expect(summary.incomeFen).toBe(12_000);
    expect(summary.expenseFen).toBe(10_000);
    expect(summary.netFen).toBe(2_000);
    expect(summary.operatingExpenseFen).toBe(5_000);
    expect(summary.operatingNetFen).toBe(7_000);
    expect(summary.investingExpenseFen).toBe(5_000);
    expect(summary.investingNetFen).toBe(-5_000);
  });

  it('按月汇总近六个月，不纳入结束日期之后的流水', () => {
    const months = buildMonthlyCashFlow([
      tx('july', { occurredAt: '2026-07-15', amountFen: 100 }),
      tx('dec', { occurredAt: '2026-12-13', amountFen: 300 }),
      tx('future', { occurredAt: '2026-12-14', amountFen: 999 }),
      tx('void', { occurredAt: '2026-11-01', status: 'VOID' }),
    ], '2026-12-13', 6);

    expect(months.map((item) => item.key)).toEqual(['2026-07', '2026-08', '2026-09', '2026-10', '2026-11', '2026-12']);
    expect(months[0].operatingIncomeFen).toBe(100);
    expect(months[5].operatingIncomeFen).toBe(300);
    expect(months.reduce((sum, item) => sum + item.operatingIncomeFen, 0)).toBe(400);
  });
});

describe('应收账龄与资产负债可核实科目', () => {
  it('按未收余额计算账龄、逾期及最长逾期天数', () => {
    const first = bill('bill-1', {
      issuedAt: '2026-11-23', dueDate: '2026-12-01', totalFen: 10_000, receivedFen: 4_000, status: 'PARTIAL',
    });
    const second = bill('bill-2', { issuedAt: '2026-06-01', totalFen: 5_000 });
    const report = buildReceivableReport([first, second], '2026-12-13');

    expect(outstandingOfBill(first)).toBe(6_000);
    expect(report.available).toBe(true);
    expect(report.outstandingFen).toBe(11_000);
    expect(report.billCount).toBe(2);
    expect(report.overdueFen).toBe(6_000);
    expect(report.overdueBillCount).toBe(1);
    expect(report.maxOverdueDays).toBe(12);
    expect(report.overdueRate).toBeCloseTo(54.545, 2);
    expect(report.aging.find((item) => item.key === '0-30')?.amountFen).toBe(6_000);
    expect(report.aging.find((item) => item.key === '181+')?.amountFen).toBe(5_000);
  });

  it('已结清和作废单据不产生应收；完全无有效单据时标记数据不可用', () => {
    const paid = bill('paid', { totalFen: 10_000, receivedFen: 10_000, status: 'PAID' });
    expect(buildReceivableReport([paid], '2026-12-13').outstandingFen).toBe(0);
    expect(buildReceivableReport([], '2026-12-13').available).toBe(false);
    expect(buildReceivableReport([bill('void', { status: 'VOID' })], '2026-12-13').available).toBe(false);
  });

  it('区间开单汇总保留当前已收快照，作废单不进入', () => {
    const summary = summarizeBillsForPeriod([
      bill('in-range', { issuedAt: '2026-12-02', totalFen: 10_000, receivedFen: 2_500, status: 'PARTIAL' }),
      bill('out-range', { issuedAt: '2026-11-30' }),
      bill('void', { issuedAt: '2026-12-03', status: 'VOID' }),
    ], '2026-12-01', '2026-12-13');

    expect(summary.billCount).toBe(1);
    expect(summary.billedFen).toBe(10_000);
    expect(summary.receivedFen).toBe(2_500);
    expect(summary.outstandingFen).toBe(7_500);
    expect(summary.collectionRate).toBe(25);
  });
});
