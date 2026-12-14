import dayjs from 'dayjs';
import type { FinanceCategory, FinanceTransaction, Receivable } from '@/domain/types';

/**
 * 财报式分析的纯数据聚合层。
 * 金额始终使用整数分；这里不推测缺失的现金、存货成本、固定资产、应付或权益余额。
 */

const SALES_INCOME_CATEGORIES: FinanceCategory[] = ['TREATMENT', 'EXAM', 'HYGIENE', 'MEDICINE'];
const REFUND_CATEGORIES: FinanceCategory[] = ['REFUND'];
const PURCHASE_EXPENSE_CATEGORIES: FinanceCategory[] = ['LAB', 'MATERIAL'];
const PAYROLL_CATEGORIES: FinanceCategory[] = ['SALARY'];
const RENT_CATEGORIES: FinanceCategory[] = ['RENT'];
const EQUIPMENT_CATEGORIES: FinanceCategory[] = ['EQUIPMENT'];

export interface CashFlowSummary {
  incomeFen: number;
  expenseFen: number;
  netFen: number;
  operatingIncomeFen: number;
  operatingExpenseFen: number;
  operatingNetFen: number;
  investingIncomeFen: number;
  investingExpenseFen: number;
  investingNetFen: number;
  incomeByCategory: Partial<Record<FinanceCategory, number>>;
  expenseByCategory: Partial<Record<FinanceCategory, number>>;
  incomeCount: number;
  expenseCount: number;
}

function sumCategories(
  byCategory: Partial<Record<FinanceCategory, number>>,
  categories: FinanceCategory[],
): number {
  return categories.reduce((sum, category) => sum + (byCategory[category] ?? 0), 0);
}

/** 仅汇总 ACTIVE 流水；EQUIPMENT 按设备/维修合并科目暂列投资活动，页面需提示维修拆分限制。 */
export function summarizeCashFlow(records: FinanceTransaction[]): CashFlowSummary {
  const incomeByCategory: Partial<Record<FinanceCategory, number>> = {};
  const expenseByCategory: Partial<Record<FinanceCategory, number>> = {};
  let incomeFen = 0;
  let expenseFen = 0;
  let incomeCount = 0;
  let expenseCount = 0;

  records.forEach((record) => {
    if (record.status !== 'ACTIVE' || record.cashEffect === false) return;
    if (record.type === 'INCOME') {
      incomeFen += record.amountFen;
      incomeCount += 1;
      incomeByCategory[record.category] = (incomeByCategory[record.category] ?? 0) + record.amountFen;
    } else {
      expenseFen += record.amountFen;
      expenseCount += 1;
      expenseByCategory[record.category] = (expenseByCategory[record.category] ?? 0) + record.amountFen;
    }
  });

  const investingExpenseFen = sumCategories(expenseByCategory, EQUIPMENT_CATEGORIES);
  const operatingIncomeFen = incomeFen;
  const operatingExpenseFen = expenseFen - investingExpenseFen;

  return {
    incomeFen,
    expenseFen,
    netFen: incomeFen - expenseFen,
    operatingIncomeFen,
    operatingExpenseFen,
    operatingNetFen: operatingIncomeFen - operatingExpenseFen,
    investingIncomeFen: 0,
    investingExpenseFen,
    investingNetFen: -investingExpenseFen,
    incomeByCategory,
    expenseByCategory,
    incomeCount,
    expenseCount,
  };
}

export function salesReceiptsFen(summary: CashFlowSummary): number {
  return sumCategories(summary.incomeByCategory, SALES_INCOME_CATEGORIES);
}

export function otherOperatingReceiptsFen(summary: CashFlowSummary): number {
  return Math.max(0, summary.operatingIncomeFen - salesReceiptsFen(summary));
}

export function refundPaymentsFen(summary: CashFlowSummary): number {
  return sumCategories(summary.expenseByCategory, REFUND_CATEGORIES);
}

export function purchasePaymentsFen(summary: CashFlowSummary): number {
  return sumCategories(summary.expenseByCategory, PURCHASE_EXPENSE_CATEGORIES);
}

export function payrollPaymentsFen(summary: CashFlowSummary): number {
  return sumCategories(summary.expenseByCategory, PAYROLL_CATEGORIES);
}

export function rentPaymentsFen(summary: CashFlowSummary): number {
  return sumCategories(summary.expenseByCategory, RENT_CATEGORIES);
}

export function otherOperatingPaymentsFen(summary: CashFlowSummary): number {
  const classified = refundPaymentsFen(summary)
    + purchasePaymentsFen(summary)
    + payrollPaymentsFen(summary)
    + rentPaymentsFen(summary);
  return Math.max(0, summary.operatingExpenseFen - classified);
}

export interface MonthlyCashFlowPoint {
  key: string;
  label: string;
  operatingIncomeFen: number;
  operatingExpenseFen: number;
  operatingNetFen: number;
}

/** 截至 endDate 所在月份的最近 N 个自然月；endDate 之前的流水才进入趋势。 */
export function buildMonthlyCashFlow(
  records: FinanceTransaction[],
  endDate: string,
  monthCount = 6,
): MonthlyCashFlowPoint[] {
  const end = dayjs(endDate);
  const safeCount = Math.max(1, Math.min(24, Math.round(monthCount)));
  const months = Array.from({ length: safeCount }, (_, index) => {
    const date = end.startOf('month').subtract(safeCount - index - 1, 'month');
    return {
      key: date.format('YYYY-MM'),
      label: safeCount > 8 ? date.format('YY-MM') : `${date.month() + 1}月`,
      operatingIncomeFen: 0,
      operatingExpenseFen: 0,
      operatingNetFen: 0,
    };
  });
  const startKey = months[0].key;
  const endKey = end.format('YYYY-MM-DD');

  records.forEach((record) => {
    if (record.status !== 'ACTIVE' || record.cashEffect === false || record.occurredAt < `${startKey}-01` || record.occurredAt > endKey) return;
    const month = record.occurredAt.slice(0, 7);
    const bucket = months.find((item) => item.key === month);
    if (!bucket) return;
    if (record.type === 'INCOME') bucket.operatingIncomeFen += record.amountFen;
    else if (record.category !== 'EQUIPMENT') bucket.operatingExpenseFen += record.amountFen;
  });
  months.forEach((item) => { item.operatingNetFen = item.operatingIncomeFen - item.operatingExpenseFen; });
  return months;
}

export interface ReceivableAgingBucket {
  key: string;
  label: string;
  amountFen: number;
  billCount: number;
}

export interface ReceivableReport {
  /** 没有任何有效应收单时，不能把“无单据”当成完整的 0 元应收账款。 */
  available: boolean;
  asOf: string;
  outstandingFen: number;
  billCount: number;
  overdueFen: number;
  overdueBillCount: number;
  overdueRate: number | null;
  maxOverdueDays: number;
  aging: ReceivableAgingBucket[];
}

const AGING_DEFINITIONS = [
  { key: '0-30', label: '0–30 天', min: 0, max: 30 },
  { key: '31-60', label: '31–60 天', min: 31, max: 60 },
  { key: '61-90', label: '61–90 天', min: 61, max: 90 },
  { key: '91-180', label: '91–180 天', min: 91, max: 180 },
  { key: '181+', label: '181 天以上', min: 181, max: Number.POSITIVE_INFINITY },
] as const;

export function outstandingOfBill(bill: Receivable): number {
  return Math.max(0, bill.totalFen - bill.receivedFen);
}

/** 应收余额取当前单据快照；账龄按开单日计算，逾期按 dueDate 计算。 */
export function buildReceivableReport(receivables: Receivable[], asOf: string): ReceivableReport {
  const validBills = receivables.filter((bill) => (
    !bill.deletedAt && bill.status !== 'VOID' && bill.issuedAt.slice(0, 10) <= asOf
  ));
  const available = validBills.length > 0;
  const aging = AGING_DEFINITIONS.map((item) => ({ key: item.key, label: item.label, amountFen: 0, billCount: 0 }));
  let outstandingFen = 0;
  let billCount = 0;
  let overdueFen = 0;
  let overdueBillCount = 0;
  let maxOverdueDays = 0;

  validBills.forEach((bill) => {
    const outstanding = outstandingOfBill(bill);
    if (outstanding <= 0) return;
    outstandingFen += outstanding;
    billCount += 1;

    const ageDays = Math.max(0, dayjs(asOf).diff(dayjs(bill.issuedAt.slice(0, 10)), 'day'));
    const bucket = aging.find((item, index) => ageDays >= AGING_DEFINITIONS[index].min && ageDays <= AGING_DEFINITIONS[index].max);
    if (bucket) {
      bucket.amountFen += outstanding;
      bucket.billCount += 1;
    }

    if (bill.dueDate && bill.dueDate < asOf) {
      const overdueDays = dayjs(asOf).diff(dayjs(bill.dueDate), 'day');
      if (overdueDays > 0) {
        overdueFen += outstanding;
        overdueBillCount += 1;
        maxOverdueDays = Math.max(maxOverdueDays, overdueDays);
      }
    }
  });

  return {
    available,
    asOf,
    outstandingFen,
    billCount,
    overdueFen,
    overdueBillCount,
    overdueRate: outstandingFen > 0 ? overdueFen / outstandingFen * 100 : null,
    maxOverdueDays,
    aging,
  };
}

export interface BillPeriodSummary {
  billedFen: number;
  receivedFen: number;
  outstandingFen: number;
  billCount: number;
  collectionRate: number | null;
}

/** 区间开单及其当前已收快照；不能解释为区间内实际收款发生额。 */
export function summarizeBillsForPeriod(receivables: Receivable[], from: string, to: string): BillPeriodSummary {
  const bills = receivables.filter((bill) => (
    !bill.deletedAt && bill.status !== 'VOID'
    && bill.issuedAt.slice(0, 10) >= from
    && bill.issuedAt.slice(0, 10) <= to
  ));
  const billedFen = bills.reduce((sum, bill) => sum + bill.totalFen, 0);
  const receivedFen = bills.reduce((sum, bill) => sum + bill.receivedFen, 0);
  const outstandingFen = bills.reduce((sum, bill) => sum + outstandingOfBill(bill), 0);
  return {
    billedFen,
    receivedFen,
    outstandingFen,
    billCount: bills.length,
    collectionRate: billedFen > 0 ? receivedFen / billedFen * 100 : null,
  };
}

export function comparePercent(current: number, previous: number): string {
  if (previous === 0) return current === 0 ? '—' : '新增';
  if (previous < 0 && current >= 0) return '转正';
  if (previous > 0 && current < 0) return '转负';
  const change = (current - previous) / Math.abs(previous) * 100;
  return `${change >= 0 ? '+' : ''}${change.toFixed(1)}%`;
}
