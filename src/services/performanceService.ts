import type {
  AuditEvent, ClinicalAsset, Encounter, FinanceTransaction, FollowUp, LabProgressEvent,
  Patient, PeriodontalExam, Report, User, UserRole,
} from '@/domain/types';

export type PerfPeriod = 'week' | 'month' | 'year';

export interface PerformanceInput {
  users: User[];
  encounters: Encounter[];
  patients: Patient[];
  exams: PeriodontalExam[];
  reports: Report[];
  followUps: FollowUp[];
  assets: ClinicalAsset[];
  labEvents: LabProgressEvent[];
  finance: FinanceTransaction[];
  audits: AuditEvent[];
}

export interface PerfRow {
  user: User;
  /** 医生：接诊人次、完成、初诊、牙周检查、报告 */
  encounters: number;
  completed: number;
  newVisits: number;
  exams: number;
  reports: number;
  /** 医生：按接诊患者归属的收入（内部参考，不是结算依据） */
  incomeFen: number;
  incomeOrders: number;
  /** 护士 / 助手 */
  followUpsDone: number;
  assets: number;
  labEvents: number;
  /** 运营 */
  financeCount: number;
  financeIncomeFen: number;
  financeExpenseFen: number;
  patientsCreated: number;
  auditCount: number;
}

export interface PerformanceResult {
  from: string;
  to: string;
  label: string;
  doctors: PerfRow[];
  nurses: PerfRow[];
  operators: PerfRow[];
  unassignedIncomeFen: number;
}

const localKey = (date: Date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;

/** 自然周期：本周（周一起）、本月、今年。 */
export function periodRange(period: PerfPeriod, now = new Date()) {
  if (period === 'week') {
    const start = new Date(now);
    start.setDate(start.getDate() - ((start.getDay() + 6) % 7));
    return { from: localKey(start), to: localKey(now), label: '本周' };
  }
  if (period === 'month') {
    return { from: `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-01`, to: localKey(now), label: '本月' };
  }
  return { from: `${now.getFullYear()}-01-01`, to: localKey(now), label: '今年' };
}

const inRange = (date: string | undefined, from: string, to: string) => !!date && date.slice(0, 10) >= from && date.slice(0, 10) <= to;

const emptyRow = (user: User): PerfRow => ({
  user,
  encounters: 0, completed: 0, newVisits: 0, exams: 0, reports: 0,
  incomeFen: 0, incomeOrders: 0,
  followUpsDone: 0, assets: 0, labEvents: 0,
  financeCount: 0, financeIncomeFen: 0, financeExpenseFen: 0, patientsCreated: 0, auditCount: 0,
});

const TEAM_OF_ROLE: Record<UserRole, 'doctors' | 'nurses' | 'operators'> = {
  DENTIST: 'doctors',
  ASSISTANT: 'nurses',
  RECEPTION: 'operators',
  ADMIN: 'operators',
  QUALITY: 'operators',
};

/**
 * 绩效汇总：只使用系统内可追溯记录。
 * 医生收入按「该笔收入对应患者在此日期前最近一次接诊医生」归属，仅作内部参考，不作为结算依据。
 */
export function buildPerformance(input: PerformanceInput, period: PerfPeriod, now = new Date()): PerformanceResult {
  const { from, to, label } = periodRange(period, now);
  const rows = new Map<string, PerfRow>();
  for (const user of input.users) rows.set(user.id, emptyRow(user));
  const rowOf = (id?: string) => (id ? rows.get(id) : undefined);

  const periodEncounters = input.encounters.filter((item) => inRange(item.scheduledAt, from, to) && item.status !== 'CANCELLED');
  for (const encounter of periodEncounters) {
    const row = rowOf(encounter.dentistId);
    if (!row) continue;
    row.encounters += 1;
    if (encounter.status === 'COMPLETED') row.completed += 1;
    if (encounter.visitType === 'NEW') row.newVisits += 1;
  }

  for (const exam of input.exams) {
    if (!inRange(exam.examinedAt, from, to) || exam.status === 'VOID') continue;
    const row = rowOf(exam.examinerId);
    if (row) row.exams += 1;
  }

  for (const report of input.reports) {
    if (!inRange(report.publishedAt ?? report.createdAt, from, to)) continue;
    const row = rowOf(report.authorId);
    if (row) row.reports += 1;
  }

  for (const followUp of input.followUps) {
    if (followUp.status !== 'DONE' || !inRange(followUp.dueDate, from, to)) continue;
    const row = rowOf(followUp.assigneeId);
    if (row) row.followUpsDone += 1;
  }

  for (const asset of input.assets) {
    if (!inRange(asset.examinedAt, from, to)) continue;
    const row = rowOf(asset.operatorId);
    if (row) row.assets += 1;
  }

  for (const event of input.labEvents) {
    if (!inRange(event.occurredAt, from, to)) continue;
    const row = rowOf(event.operatorId);
    if (row) row.labEvents += 1;
  }

  for (const patient of input.patients) {
    if (!inRange(patient.createdAt, from, to)) continue;
    const row = rowOf(patient.createdBy);
    if (row) row.patientsCreated += 1;
  }

  for (const audit of input.audits) {
    if (!inRange(audit.createdAt, from, to)) continue;
    const row = rowOf(audit.actorId);
    if (row) row.auditCount += 1;
  }

  // 收入归属：先按患者找出该日期前最近一次未取消的接诊医生。
  const visitsByPatient = new Map<string, Encounter[]>();
  for (const encounter of input.encounters) {
    if (encounter.status === 'CANCELLED') continue;
    const list = visitsByPatient.get(encounter.patientId) ?? [];
    list.push(encounter);
    visitsByPatient.set(encounter.patientId, list);
  }
  let unassignedIncomeFen = 0;
  for (const transaction of input.finance) {
    if (transaction.status !== 'ACTIVE' || !inRange(transaction.occurredAt, from, to)) continue;
    const operator = rowOf(transaction.recordedBy);
    if (operator) {
      operator.financeCount += 1;
      if (transaction.type === 'INCOME') operator.financeIncomeFen += transaction.amountFen;
      else operator.financeExpenseFen += transaction.amountFen;
    }
    if (transaction.type !== 'INCOME') continue;
    // 储值充值与卡费不是治疗业绩；余额/积分支付虽为非现金结算，仍属于已发生的治疗收款。
    if (transaction.category === 'MEMBERSHIP_RECHARGE' || transaction.category === 'MEMBERSHIP_FEE') continue;
    const visits = transaction.patientId ? visitsByPatient.get(transaction.patientId) ?? [] : [];
    const latest = visits
      .filter((visit) => visit.scheduledAt.slice(0, 10) <= transaction.occurredAt.slice(0, 10))
      .sort((a, b) => b.scheduledAt.localeCompare(a.scheduledAt))[0];
    const doctor = rowOf(latest?.dentistId);
    if (!doctor) { unassignedIncomeFen += transaction.amountFen; continue; }
    doctor.incomeFen += transaction.amountFen;
    doctor.incomeOrders += 1;
  }

  const all = [...rows.values()];
  const sortBy = (key: (row: PerfRow) => number) => [...all].sort((a, b) => key(b) - key(a));
  return {
    from, to, label,
    doctors: sortBy((row) => row.incomeFen).filter((row) => TEAM_OF_ROLE[row.user.role] === 'doctors'),
    nurses: sortBy((row) => row.exams + row.followUpsDone + row.assets + row.labEvents).filter((row) => TEAM_OF_ROLE[row.user.role] === 'nurses'),
    operators: sortBy((row) => row.financeIncomeFen + row.patientsCreated + row.auditCount).filter((row) => TEAM_OF_ROLE[row.user.role] === 'operators'),
    unassignedIncomeFen,
  };
}
