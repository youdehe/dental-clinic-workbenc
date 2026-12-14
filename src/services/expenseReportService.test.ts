import { describe, expect, it } from 'vitest';
import type { FinanceTransaction } from '@/domain/types';
import { buildExpenseMonthlyTrend, summarizeExpenses } from './expenseReportService';

function record(id: string, patch: Partial<FinanceTransaction> = {}): FinanceTransaction {
  return {
    id, type: 'EXPENSE', category: 'LAB', amountFen: 10_000,
    occurredAt: '2026-12-01', paymentMethod: 'WECHAT', status: 'ACTIVE',
    summary: id, transactionNo: id, createdAt: '2026-12-01', updatedAt: '2026-12-01',
    createdBy: 'u1', syncVersion: 1, ...patch,
  } as FinanceTransaction;
}

describe('支出页聚合', () => {
  it('只统计区间内有效支出，排除收入、作废和区间外记录', () => {
    const summary = summarizeExpenses([
      record('lab', { amountFen: 10_000, category: 'LAB' }),
      record('salary', { amountFen: 20_000, category: 'SALARY', paymentMethod: 'BANK_TRANSFER' }),
      record('void', { amountFen: 99_000, status: 'VOID' }),
      record('income', { type: 'INCOME', category: 'TREATMENT', amountFen: 88_000 }),
      record('refund', { category: 'REFUND', amountFen: 40_000, patientId: 'p1' }),
      record('outside', { occurredAt: '2026-11-30', amountFen: 77_000 }),
    ], '2026-12-01', '2026-12-13');

    expect(summary.totalFen).toBe(30_000);
    expect(summary.count).toBe(2);
    expect(summary.averageFen).toBe(15_000);
    expect(summary.categories.map((item) => [item.category, item.amountFen])).toEqual([
      ['SALARY', 20_000],
      ['LAB', 10_000],
    ]);
    expect(summary.categories[0].share).toBeCloseTo(200 / 3, 8);
    expect(summary.categories[1].share).toBeCloseTo(100 / 3, 8);
    expect(summary.payments.find((item) => item.method === 'BANK_TRANSFER')?.amountFen).toBe(20_000);
  });

  it('历史运营成本即使带患者关联也保留，但患者退款不进入趋势和分类', () => {
    const rows = [
      record('lab-with-patient', { category: 'LAB', patientId: 'p1', amountFen: 12_000 }),
      record('refund', { category: 'REFUND', patientId: 'p1', amountFen: 30_000 }),
    ];
    const summary = summarizeExpenses(rows, '2026-12-01', '2026-12-13');
    const trend = buildExpenseMonthlyTrend(rows, '2026-12-13', 1);

    expect(summary.totalFen).toBe(12_000);
    expect(summary.count).toBe(1);
    expect(summary.categories.map((item) => item.category)).toEqual(['LAB']);
    expect(trend[0].amountFen).toBe(12_000);
  });

  it('无有效支出时笔均为 0，分类和支付方式为空', () => {
    const summary = summarizeExpenses([record('void', { status: 'VOID' })], '2026-12-01', '2026-12-13');
    expect(summary).toMatchObject({ totalFen: 0, count: 0, averageFen: 0 });
    expect(summary.categories).toEqual([]);
    expect(summary.payments).toEqual([]);
  });

  it('月度趋势包含设备/维修，并排除未来日期和作废记录', () => {
    const months = buildExpenseMonthlyTrend([
      record('july', { occurredAt: '2026-07-02', amountFen: 1_000 }),
      record('dec-equipment', { occurredAt: '2026-12-03', category: 'EQUIPMENT', amountFen: 5_000 }),
      record('future', { occurredAt: '2026-12-14', amountFen: 9_000 }),
      record('void', { occurredAt: '2026-11-03', status: 'VOID', amountFen: 8_000 }),
    ], '2026-12-13', 6);

    expect(months.map((item) => item.key)).toEqual(['2026-07', '2026-08', '2026-09', '2026-10', '2026-11', '2026-12']);
    expect(months[0].amountFen).toBe(1_000);
    expect(months[5].amountFen).toBe(5_000);
    expect(months[5].count).toBe(1);
    expect(months.reduce((sum, item) => sum + item.amountFen, 0)).toBe(6_000);
  });
});
