import type {
  Encounter, FinanceTransaction, Membership, Patient, Receivable, VisitType,
} from '@/domain/types';
import { FINANCE_CATEGORIES } from '@/services/financeService';
import { dateKeyLocal } from '@/services/id';

/**
 * 年度经营驾驶舱聚合。
 * 应收单“已收”是当前 receivedFen 快照，不等于当月实际收款发生额；
 * 实际收款/付款只读取 ACTIVE 财务流水。缺失的存款、利润不在此推算。
 * 再消费：本次收款日前已有有效患者收款，且当月再次收款的去重患者；
 * 同月多笔收款只计 1 人，无 patientId 的手工流水不纳入。
 */

export interface AnnualMonthPoint {
  key: string;
  label: string;
  billedFen: number;
  billReceivedFen: number;
  outstandingFen: number;
  incomeFen: number;
  expenseFen: number;
  netCashFen: number;
  visitTotal: number;
  visits: Record<VisitType, number>;
  /** 当月新建档的有效患者数，按患者创建日期统计。 */
  newPatients: number;
  /** 当月有实际收款、且本次收款日前已有有效患者收款的去重患者数。 */
  repeatPatients: number;
  newMemberships: number;
  renewalMemberships: number;
  membershipFeeFen: number;
}

export interface AnnualProjectRow {
  key: string;
  name: string;
  category: string;
  quantity: number;
  amountFen: number;
}

export interface DiagnosisDatum {
  label: string;
  value: number;
}

export interface AnnualOperationsSummary {
  months: AnnualMonthPoint[];
  totals: {
    billedFen: number;
    billReceivedFen: number;
    outstandingFen: number;
    incomeFen: number;
    expenseFen: number;
    netCashFen: number;
    visitCount: number;
    completedVisitCount: number;
    newPatientCount: number;
    repeatPatientCount: number;
    newMemberships: number;
    renewalMemberships: number;
    membershipFeeFen: number;
  };
  visitsByType: Record<VisitType, number>;
  projects: AnnualProjectRow[];
  projectTotalFen: number;
  expenseByCategory: Array<{ category: string; label: string; value: number }>;
  diagnoses: DiagnosisDatum[];
  diagnosisEncounterCount: number;
  diagnosisEntryCount: number;
  completedWithDiagnosisCount: number;
  completedEncounterCount: number;
}

function createMonth(year: string, monthIndex: number): AnnualMonthPoint {
  const month = String(monthIndex + 1).padStart(2, '0');
  return {
    key: `${year}-${month}`,
    label: `${monthIndex + 1}月`,
    billedFen: 0,
    billReceivedFen: 0,
    outstandingFen: 0,
    incomeFen: 0,
    expenseFen: 0,
    netCashFen: 0,
    visitTotal: 0,
    visits: { NEW: 0, FOLLOW_UP: 0, EMERGENCY: 0, HYGIENE: 0 },
    newPatients: 0,
    repeatPatients: 0,
    newMemberships: 0,
    renewalMemberships: 0,
    membershipFeeFen: 0,
  };
}

function dayOf(date?: string): string | undefined {
  if (!date) return undefined;
  const key = dateKeyLocal(date);
  return /^\d{4}-\d{2}-\d{2}$/.test(key) ? key : undefined;
}

function monthOf(date?: string): string | undefined {
  return dayOf(date)?.slice(0, 7);
}

function extractDiagnosisEntries(value: string): string[] {
  return value
    .replace(/\r/g, '')
    .split(/[\n；;]+/)
    .map((line) => line.trim())
    .map((line) => line.replace(/^(?:[（(]?\d+[）)]?[.、．:：]\s*)/, '').trim())
    .filter((line) => line.length > 0);
}

export function buildAnnualOperations(params: {
  year: string;
  asOf: string;
  finance: FinanceTransaction[];
  receivables: Receivable[];
  encounters: Encounter[];
  memberships: Membership[];
  patients?: Patient[];
}): AnnualOperationsSummary {
  const { year, asOf, finance, receivables, encounters, memberships, patients = [] } = params;
  const months = Array.from({ length: 12 }, (_, index) => createMonth(year, index));
  const monthMap = new Map(months.map((item) => [item.key, item]));
  const inYear = (date?: string) => {
    const day = dayOf(date);
    return !!day && day.slice(0, 4) === year && day <= asOf;
  };

  const activeFinance = finance.filter((record) => (
    record.status === 'ACTIVE' && !record.deletedAt && dayOf(record.occurredAt)
  ));
  const validEncounters = encounters.filter((encounter) => (
    encounter.status !== 'CANCELLED' && !encounter.deletedAt && dayOf(encounter.scheduledAt)
  ));
  const validBills = receivables.filter((bill) => (
    !bill.deletedAt && bill.status !== 'VOID' && dayOf(bill.issuedAt)
  ));

  activeFinance.forEach((record) => {
    if (!inYear(record.occurredAt)) return;
    const bucket = monthMap.get(monthOf(record.occurredAt) ?? '');
    if (!bucket) return;
    if (record.cashEffect === false) return;
    if (record.type === 'INCOME') bucket.incomeFen += record.amountFen;
    else bucket.expenseFen += record.amountFen;
  });

  const activeBills = validBills.filter((bill) => inYear(bill.issuedAt));

  // 只认此前实际发生的患者收款；首次开单后付款、当天首次就诊付款均不算再消费。
  const firstPaymentDay = new Map<NonNullable<FinanceTransaction['patientId']>, string>();
  activeFinance.forEach((record) => {
    if (record.type !== 'INCOME' || !record.patientId) return;
    if (record.category === 'MEMBERSHIP_RECHARGE' || record.category === 'MEMBERSHIP_FEE') return;
    const day = dayOf(record.occurredAt);
    if (!day) return;
    const previous = firstPaymentDay.get(record.patientId);
    if (!previous || day < previous) firstPaymentDay.set(record.patientId, day);
  });

  const repeatByMonth = new Map<string, Set<NonNullable<FinanceTransaction['patientId']>>>();
  const annualRepeatPatients = new Set<NonNullable<FinanceTransaction['patientId']>>();
  activeFinance.forEach((record) => {
    if (record.type !== 'INCOME' || !record.patientId || !inYear(record.occurredAt)) return;
    if (record.category === 'MEMBERSHIP_RECHARGE' || record.category === 'MEMBERSHIP_FEE') return;
    const day = dayOf(record.occurredAt);
    const month = monthOf(record.occurredAt);
    if (!day || !month || !monthMap.has(month)) return;
    const previousDay = firstPaymentDay.get(record.patientId);
    if (!previousDay || previousDay >= day) return;
    const patients = repeatByMonth.get(month) ?? new Set<NonNullable<FinanceTransaction['patientId']>>();
    patients.add(record.patientId);
    repeatByMonth.set(month, patients);
    annualRepeatPatients.add(record.patientId);
  });
  repeatByMonth.forEach((patients, month) => {
    const bucket = monthMap.get(month);
    if (bucket) bucket.repeatPatients = patients.size;
  });

  activeBills.forEach((bill) => {
    const bucket = monthMap.get(monthOf(bill.issuedAt) ?? '');
    if (!bucket) return;
    const received = Math.min(bill.totalFen, Math.max(0, bill.receivedFen));
    bucket.billedFen += bill.totalFen;
    bucket.billReceivedFen += received;
    bucket.outstandingFen += Math.max(0, bill.totalFen - received);
  });

  patients.forEach((patient) => {
    if (patient.deletedAt || patient.status === 'MERGED' || !inYear(patient.createdAt)) return;
    const bucket = monthMap.get(monthOf(patient.createdAt) ?? '');
    if (bucket) bucket.newPatients += 1;
  });

  const yearEncounters = validEncounters.filter((encounter) => inYear(encounter.scheduledAt));
  yearEncounters.forEach((encounter) => {
    const bucket = monthMap.get(monthOf(encounter.scheduledAt) ?? '');
    if (!bucket) return;
    bucket.visitTotal += 1;
    if (encounter.visitType in bucket.visits) bucket.visits[encounter.visitType] += 1;
  });

  const yearMemberships = memberships.filter((membership) => (
    membership.status !== 'CANCELLED' && !membership.deletedAt && inYear(membership.startDate)
  ));
  yearMemberships.forEach((membership) => {
    const bucket = monthMap.get(monthOf(membership.startDate) ?? '');
    if (!bucket) return;
    if (membership.isRenewal) bucket.renewalMemberships += 1;
    else bucket.newMemberships += 1;
    bucket.membershipFeeFen += membership.feeFen;
  });

  months.forEach((month) => { month.netCashFen = month.incomeFen - month.expenseFen; });

  const projectsMap = new Map<string, AnnualProjectRow>();
  activeBills.forEach((bill) => {
    bill.items.forEach((item) => {
      const key = `${item.name}||${item.category}`;
      const current = projectsMap.get(key) ?? {
        key, name: item.name, category: item.category, quantity: 0, amountFen: 0,
      };
      current.quantity += item.quantity;
      current.amountFen += item.amountFen;
      projectsMap.set(key, current);
    });
  });
  const projects = [...projectsMap.values()].sort((a, b) => b.amountFen - a.amountFen);

  const expenseMap = new Map<string, number>();
  activeFinance.forEach((record) => {
    if (record.type !== 'EXPENSE' || !inYear(record.occurredAt)) return;
    expenseMap.set(record.category, (expenseMap.get(record.category) ?? 0) + record.amountFen);
  });
  const expenseByCategory = FINANCE_CATEGORIES.EXPENSE
    .map((item) => ({ category: item.value, label: item.label, value: expenseMap.get(item.value) ?? 0 }))
    .filter((item) => item.value > 0)
    .sort((a, b) => b.value - a.value);

  const diagnosisMap = new Map<string, number>();
  const completedEncounters = yearEncounters.filter((item) => item.status === 'COMPLETED');
  const completedWithDiagnosis = completedEncounters.filter((item) => !!item.diagnosis?.trim());
  completedWithDiagnosis.forEach((encounter) => {
    // 同一份病历中完全相同的原文条目只计一次，避免重复粘贴放大占比。
    const entries = new Set(extractDiagnosisEntries(encounter.diagnosis ?? ''));
    entries.forEach((diagnosis) => {
      diagnosisMap.set(diagnosis, (diagnosisMap.get(diagnosis) ?? 0) + 1);
    });
  });
  const diagnoses = [...diagnosisMap.entries()]
    .map(([label, value]) => ({ label, value }))
    .sort((a, b) => b.value - a.value || a.label.localeCompare(b.label, 'zh-CN'));

  const totals = months.reduce((sum, month) => ({
    billedFen: sum.billedFen + month.billedFen,
    billReceivedFen: sum.billReceivedFen + month.billReceivedFen,
    outstandingFen: sum.outstandingFen + month.outstandingFen,
    incomeFen: sum.incomeFen + month.incomeFen,
    expenseFen: sum.expenseFen + month.expenseFen,
    netCashFen: sum.netCashFen + month.netCashFen,
    visitCount: sum.visitCount + month.visitTotal,
    completedVisitCount: sum.completedVisitCount,
    newPatientCount: sum.newPatientCount + month.newPatients,
    repeatPatientCount: sum.repeatPatientCount,
    newMemberships: sum.newMemberships + month.newMemberships,
    renewalMemberships: sum.renewalMemberships + month.renewalMemberships,
    membershipFeeFen: sum.membershipFeeFen + month.membershipFeeFen,
  }), {
    billedFen: 0, billReceivedFen: 0, outstandingFen: 0, incomeFen: 0,
    expenseFen: 0, netCashFen: 0, visitCount: 0, completedVisitCount: 0,
    newPatientCount: 0, repeatPatientCount: 0, newMemberships: 0, renewalMemberships: 0, membershipFeeFen: 0,
  });
  totals.completedVisitCount = completedEncounters.length;
  totals.repeatPatientCount = annualRepeatPatients.size;

  const visitsByType = months.reduce((sum, month) => {
    (Object.keys(sum) as VisitType[]).forEach((type) => { sum[type] += month.visits[type]; });
    return sum;
  }, { NEW: 0, FOLLOW_UP: 0, EMERGENCY: 0, HYGIENE: 0 } as Record<VisitType, number>);

  return {
    months,
    totals,
    visitsByType,
    projects,
    projectTotalFen: projects.reduce((sum, item) => sum + item.amountFen, 0),
    expenseByCategory,
    diagnoses,
    diagnosisEncounterCount: completedWithDiagnosis.length,
    diagnosisEntryCount: diagnoses.reduce((sum, item) => sum + item.value, 0),
    completedWithDiagnosisCount: completedWithDiagnosis.length,
    completedEncounterCount: completedEncounters.length,
  };
}

/** 年度选择器同时包含当前年和数据中出现过的年份，避免老年份无法切换。 */
export function collectOperationYears(dates: Array<string | undefined>, currentYear: string): string[] {
  const years = new Set<string>([currentYear]);
  dates.forEach((date) => {
    if (date && /^\d{4}/.test(date)) years.add(date.slice(0, 4));
  });
  return [...years].sort((a, b) => b.localeCompare(a));
}
