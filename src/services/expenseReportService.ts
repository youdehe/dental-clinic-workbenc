import dayjs from 'dayjs';
import type { FinancePaymentMethod, FinanceTransaction } from '@/domain/types';
import { FINANCE_CATEGORIES, FINANCE_PAYMENT_LABELS } from './financeService';

export interface ExpenseCategorySum {
  category: string;
  label: string;
  amountFen: number;
  count: number;
  share: number;
}

export interface ExpensePaymentSum {
  method: FinancePaymentMethod;
  label: string;
  amountFen: number;
  count: number;
  share: number;
}

export interface ExpenseSummary {
  totalFen: number;
  count: number;
  averageFen: number;
  categories: ExpenseCategorySum[];
  payments: ExpensePaymentSum[];
}

/** 诊所自身运营开支；患者退款属于患者往来，单独留在财务分析，不计入运营费用。 */
export function isOperatingExpense(record: FinanceTransaction): boolean {
  return record.type === 'EXPENSE' && record.category !== 'REFUND';
}

/** 只统计日期区间内、ACTIVE 的运营支出；作废及患者退款不进入汇总。 */
export function summarizeExpenses(
  records: FinanceTransaction[],
  from: string,
  to: string,
): ExpenseSummary {
  const rows = records.filter((record) => (
    record.status === 'ACTIVE'
    && isOperatingExpense(record)
    && record.occurredAt.slice(0, 10) >= from
    && record.occurredAt.slice(0, 10) <= to
  ));
  const totalFen = rows.reduce((sum, item) => sum + item.amountFen, 0);
  const categoryMap = new Map<string, { amountFen: number; count: number }>();
  const paymentMap = new Map<FinancePaymentMethod, { amountFen: number; count: number }>();

  rows.forEach((record) => {
    const category = categoryMap.get(record.category) ?? { amountFen: 0, count: 0 };
    category.amountFen += record.amountFen;
    category.count += 1;
    categoryMap.set(record.category, category);

    const payment = paymentMap.get(record.paymentMethod) ?? { amountFen: 0, count: 0 };
    payment.amountFen += record.amountFen;
    payment.count += 1;
    paymentMap.set(record.paymentMethod, payment);
  });

  const categories = FINANCE_CATEGORIES.EXPENSE.filter((item) => item.value !== 'REFUND')
    .map((item) => {
      const value = categoryMap.get(item.value);
      return {
        category: item.value,
        label: item.label,
        amountFen: value?.amountFen ?? 0,
        count: value?.count ?? 0,
        share: totalFen > 0 ? (value?.amountFen ?? 0) / totalFen * 100 : 0,
      };
    })
    .filter((item) => item.amountFen > 0)
    .sort((a, b) => b.amountFen - a.amountFen);

  const payments = (Object.entries(FINANCE_PAYMENT_LABELS) as Array<[FinancePaymentMethod, string]>)
    .map(([method, label]) => {
      const value = paymentMap.get(method);
      return {
        method,
        label,
        amountFen: value?.amountFen ?? 0,
        count: value?.count ?? 0,
        share: totalFen > 0 ? (value?.amountFen ?? 0) / totalFen * 100 : 0,
      };
    })
    .filter((item) => item.amountFen > 0)
    .sort((a, b) => b.amountFen - a.amountFen);

  return {
    totalFen,
    count: rows.length,
    averageFen: rows.length > 0 ? Math.round(totalFen / rows.length) : 0,
    categories,
    payments,
  };
}

export interface ExpenseMonthPoint {
  key: string;
  label: string;
  amountFen: number;
  count: number;
}

/** 截至 endDate 所在月份的最近 N 个自然月，包含设备/维修等运营支出，不含患者退款。 */
export function buildExpenseMonthlyTrend(
  records: FinanceTransaction[],
  endDate: string,
  monthCount = 6,
): ExpenseMonthPoint[] {
  const end = dayjs(endDate);
  const safeCount = Math.max(1, Math.min(24, Math.round(monthCount)));
  const months = Array.from({ length: safeCount }, (_, index) => {
    const date = end.startOf('month').subtract(safeCount - index - 1, 'month');
    return { key: date.format('YYYY-MM'), label: `${date.month() + 1}月`, amountFen: 0, count: 0 };
  });
  const startKey = months[0].key;
  const endKey = end.format('YYYY-MM-DD');

  records.forEach((record) => {
    if (record.status !== 'ACTIVE' || !isOperatingExpense(record)) return;
    const occurredOn = record.occurredAt.slice(0, 10);
    if (occurredOn < `${startKey}-01` || occurredOn > endKey) return;
    const bucket = months.find((item) => item.key === occurredOn.slice(0, 7));
    if (!bucket) return;
    bucket.amountFen += record.amountFen;
    bucket.count += 1;
  });
  return months;
}
