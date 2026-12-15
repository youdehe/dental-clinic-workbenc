import type { Encounter, Patient, Receivable } from '@/domain/types';
import { formatMoneyFen } from './financeService';

export type DiagnosticTone = 'good' | 'watch' | 'risk' | 'neutral';
export type DiagnosticSeverity = 'info' | 'attention' | 'priority';

export interface DiagnosticMetric {
  key: string;
  label: string;
  value: number | null;
  /** 指标展示单位；金额使用分，由界面格式化。 */
  unit: 'percent' | 'count' | 'fen' | 'minutes';
  numerator?: number;
  denominator?: number;
  previousValue?: number | null;
  /** 与上一周期的绝对差：百分比为百分点，其余为原单位。 */
  delta?: number | null;
  sampleSize?: number;
}

export interface ManagementDiagnostic {
  id: string;
  title: string;
  tone: DiagnosticTone;
  severity: DiagnosticSeverity;
  evidence: string;
  action: string;
  metricKey?: string;
}

export interface VisitStructure {
  total: number;
  newCount: number;
  followUpCount: number;
  emergencyCount: number;
  hygieneCount: number;
  followUpShare: number | null;
  newShare: number | null;
}

export interface ManagementDiagnosticsInput {
  from: string;
  to: string;
  previousFrom: string;
  previousTo: string;
  /** 当前时刻 ISO；用于只把已到预计结束时间的预约纳入完成/到院率。 */
  asOfIso: string;
  today: string;
  encounters: Encounter[];
  patients: Patient[];
  treatmentIncomeFen: number;
  previousTreatmentIncomeFen: number;
  chairRate: number | null;
  previousChairRate: number | null;
  chairOpenMinutes: number;
  previousChairOpenMinutes: number;
  rangeBills: Receivable[];
}

export interface ManagementDiagnosticsResult {
  metrics: {
    completionRate: DiagnosticMetric;
    arrivalRate: DiagnosticMetric;
    cancellationRate: DiagnosticMetric;
    followUpShare: DiagnosticMetric;
    chairRate: DiagnosticMetric;
    incomeFen: DiagnosticMetric;
    newPatients: DiagnosticMetric;
    collectionRate: DiagnosticMetric;
    overdueOutstandingFen: DiagnosticMetric;
  };
  visitStructure: VisitStructure;
  findings: ManagementDiagnostic[];
  unavailable: string[];
}

const DEFAULT_DURATION_MINUTES = 30;

function pct(part: number, total: number): number | null {
  if (total <= 0) return null;
  return Math.round(part / total * 1000) / 10;
}

function delta(current: number | null, previous: number | null): number | null {
  return current !== null && previous !== null ? Math.round((current - previous) * 10) / 10 : null;
}

function activeInRange(value: string | undefined, from: string, to: string): boolean {
  return !!value && value.slice(0, 10) >= from && value.slice(0, 10) <= to;
}

function isActive(record: { deletedAt?: string | null }): boolean {
  return !record.deletedAt;
}

interface AppointmentStats {
  total: number;
  cancelled: number;
  valid: number;
  due: number;
  completed: number;
  arrived: number;
  unfinishedPast: number;
}

function appointmentStats(encounters: Encounter[], from: string, to: string, asOfIso: string): AppointmentStats {
  const asOf = Date.parse(asOfIso);
  const result: AppointmentStats = {
    total: 0, cancelled: 0, valid: 0, due: 0, completed: 0, arrived: 0, unfinishedPast: 0,
  };
  for (const encounter of encounters) {
    if (!isActive(encounter) || !activeInRange(encounter.scheduledAt, from, to)) continue;
    result.total += 1;
    if (encounter.status === 'CANCELLED') {
      result.cancelled += 1;
      continue;
    }
    result.valid += 1;
    const start = Date.parse(encounter.scheduledAt);
    if (!Number.isFinite(start)) continue;
    const duration = encounter.durationMinutes && encounter.durationMinutes > 0
      ? encounter.durationMinutes
      : DEFAULT_DURATION_MINUTES;
    if (start + duration * 60_000 > asOf) continue;
    result.due += 1;
    if (encounter.status === 'COMPLETED') result.completed += 1;
    if (['ARRIVED', 'IN_PROGRESS', 'COMPLETED'].includes(encounter.status)) result.arrived += 1;
  }
  result.unfinishedPast = Math.max(0, result.due - result.completed);
  return result;
}

function visitStructure(encounters: Encounter[], from: string, to: string): VisitStructure {
  const scoped = encounters.filter((item) => (
    isActive(item) && item.status !== 'CANCELLED' && activeInRange(item.scheduledAt, from, to)
  ));
  const count = (type: Encounter['visitType']) => scoped.filter((item) => item.visitType === type).length;
  const newCount = count('NEW');
  const followUpCount = count('FOLLOW_UP');
  return {
    total: scoped.length,
    newCount,
    followUpCount,
    emergencyCount: count('EMERGENCY'),
    hygieneCount: count('HYGIENE'),
    followUpShare: pct(followUpCount, scoped.length),
    newShare: pct(newCount, scoped.length),
  };
}

function newPatientCount(patients: Patient[], from: string, to: string): number {
  return patients.filter((patient) => (
    isActive(patient) && patient.status !== 'MERGED' && activeInRange(patient.createdAt, from, to)
  )).length;
}

function metric(
  key: string,
  label: string,
  value: number | null,
  unit: DiagnosticMetric['unit'],
  extra: Partial<DiagnosticMetric> = {},
): DiagnosticMetric {
  return { key, label, value, unit, ...extra };
}

/**
 * 经营诊断只使用可追溯的本店数据和相邻等长周期对比。
 * 不设置“行业统一合格线”；提示阈值用于发现本店突变，不构成绩效考核结论。
 */
export function buildManagementDiagnostics(input: ManagementDiagnosticsInput): ManagementDiagnosticsResult {
  const currentAppointments = appointmentStats(input.encounters, input.from, input.to, input.asOfIso);
  const previousAppointments = appointmentStats(input.encounters, input.previousFrom, input.previousTo, input.asOfIso);
  const structure = visitStructure(input.encounters, input.from, input.to);
  const previousStructure = visitStructure(input.encounters, input.previousFrom, input.previousTo);
  const currentNewPatients = newPatientCount(input.patients, input.from, input.to);
  const previousNewPatients = newPatientCount(input.patients, input.previousFrom, input.previousTo);

  const completionRate = pct(currentAppointments.completed, currentAppointments.due);
  const previousCompletionRate = pct(previousAppointments.completed, previousAppointments.due);
  const arrivalRate = pct(currentAppointments.arrived, currentAppointments.due);
  const previousArrivalRate = pct(previousAppointments.arrived, previousAppointments.due);
  const cancellationRate = pct(currentAppointments.cancelled, currentAppointments.total);
  const previousCancellationRate = pct(previousAppointments.cancelled, previousAppointments.total);
  const followUpShare = structure.followUpShare;
  const previousFollowUpShare = previousStructure.followUpShare;

  const validBills = input.rangeBills.filter((bill) => isActive(bill) && bill.status !== 'VOID');
  const dueFen = validBills.reduce((sum, bill) => sum + Math.max(0, bill.totalFen), 0);
  // receivedFen 含现金、余额、积分和券核销；这里衡量账单累计核销，而不是现金收现。
  const receivedFen = validBills.reduce((sum, bill) => sum + Math.max(0, bill.receivedFen), 0);
  const couponFen = validBills.reduce((sum, bill) => sum + Math.max(0, bill.couponDiscountFen ?? 0), 0);
  const collectionRate = pct(receivedFen, dueFen);
  const outstandingFen = validBills.reduce((sum, bill) => sum + Math.max(0, bill.totalFen - bill.receivedFen), 0);
  const overdueBills = validBills
    .filter((bill) => bill.dueDate && bill.dueDate < input.today && bill.totalFen > bill.receivedFen);
  const overdueOutstandingFen = overdueBills
    .reduce((sum, bill) => sum + Math.max(0, bill.totalFen - bill.receivedFen), 0);

  const metrics = {
    completionRate: metric('completionRate', '预约完成率', completionRate, 'percent', {
      numerator: currentAppointments.completed, denominator: currentAppointments.due,
      previousValue: previousCompletionRate, delta: delta(completionRate, previousCompletionRate),
      sampleSize: currentAppointments.due,
    }),
    arrivalRate: metric('arrivalRate', '预约到院率', arrivalRate, 'percent', {
      numerator: currentAppointments.arrived, denominator: currentAppointments.due,
      previousValue: previousArrivalRate, delta: delta(arrivalRate, previousArrivalRate),
      sampleSize: currentAppointments.due,
    }),
    cancellationRate: metric('cancellationRate', '预约取消率', cancellationRate, 'percent', {
      numerator: currentAppointments.cancelled, denominator: currentAppointments.total,
      previousValue: previousCancellationRate, delta: delta(cancellationRate, previousCancellationRate),
      sampleSize: currentAppointments.total,
    }),
    followUpShare: metric('followUpShare', '复诊占有效就诊', followUpShare, 'percent', {
      numerator: structure.followUpCount, denominator: structure.total,
      previousValue: previousFollowUpShare, delta: delta(followUpShare, previousFollowUpShare),
      sampleSize: structure.total,
    }),
    chairRate: metric('chairRate', '排班工位利用率', input.chairRate, 'percent', {
      previousValue: input.previousChairRate, delta: delta(input.chairRate, input.previousChairRate),
      denominator: input.chairOpenMinutes,
    }),
    incomeFen: metric('incomeFen', '治疗类净收款', input.treatmentIncomeFen, 'fen', {
      previousValue: input.previousTreatmentIncomeFen,
      delta: input.treatmentIncomeFen - input.previousTreatmentIncomeFen,
    }),
    newPatients: metric('newPatients', '新建档案', currentNewPatients, 'count', {
      previousValue: previousNewPatients,
      delta: previousNewPatients > 0 ? currentNewPatients - previousNewPatients : null,
    }),
    collectionRate: metric('collectionRate', '区间开单核销率（含券）', collectionRate, 'percent', {
      numerator: receivedFen, denominator: dueFen, sampleSize: validBills.length,
    }),
    overdueOutstandingFen: metric('overdueOutstandingFen', '区间开单逾期未收', overdueOutstandingFen, 'fen', {
      sampleSize: overdueBills.length,
    }),
  };

  const findings: ManagementDiagnostic[] = [];
  const add = (finding: ManagementDiagnostic) => findings.push(finding);

  if (currentAppointments.due >= 8 && completionRate !== null && previousCompletionRate !== null
    && completionRate <= previousCompletionRate - 10) {
    add({
      id: 'completion-drop', title: '预约完成率较上期下降', tone: 'risk', severity: 'priority', metricKey: 'completionRate',
      evidence: `${currentAppointments.completed}/${currentAppointments.due} 笔已到预计结束时间，完成率 ${completionRate}%，上期 ${previousCompletionRate}%；另有 ${currentAppointments.unfinishedPast} 笔未完成。`,
      action: '按医生、日期和预约状态核对未完成原因。先区分延迟接诊、已到院未完结、改约和忘记录入，再决定是否调整回访或排班；不要直接认定为爽约。',
    });
  } else if (currentAppointments.unfinishedPast > 0 && currentAppointments.due >= 5) {
    add({
      id: 'unfinished', title: '存在已过预计结束时间但未完成的预约', tone: 'watch', severity: 'attention', metricKey: 'completionRate',
      evidence: `${currentAppointments.unfinishedPast}/${currentAppointments.due} 笔未标记完成，当前完成率 ${completionRate ?? '—'}%。`,
      action: '请前台与医生核对状态和实际去向，及时补录到院、接诊、完成或改约；状态不完整会同时影响到院率和医生工作量。',
    });
  }

  if (currentAppointments.total >= 8 && cancellationRate !== null && previousCancellationRate !== null
    && cancellationRate >= previousCancellationRate + 8 && cancellationRate >= 10) {
    add({
      id: 'cancellation-rise', title: '取消占比较上期明显上升', tone: 'risk', severity: 'priority', metricKey: 'cancellationRate',
      evidence: `${currentAppointments.cancelled}/${currentAppointments.total} 笔预约取消，取消占比 ${cancellationRate}%，上期 ${previousCancellationRate}%。`,
      action: '按取消原因、提前取消时间、医生和时段复盘；对高频空缺时段启用候补/提醒，并检查预约确认流程。当前系统没有爽约状态，不能把取消率称为爽约率。',
    });
  }

  if (input.chairOpenMinutes > 0 && input.chairRate !== null && input.chairRate < 55) {
    add({
      id: 'chair-low', title: '已维护排班的预约占用偏低', tone: 'watch', severity: 'attention', metricKey: 'chairRate',
      evidence: `预约占用 / 可开放工位为 ${input.chairRate}%，样本为 ${Math.round(input.chairOpenMinutes / 60)} 小时开放工位；未排班日期未计入。`,
      action: '先核对排班是否录入完整、预约时长是否准确，再按医生和日期查看空缺。低占用可能来自患者不足，也可能来自排班过长或预约未及时登记，不能直接归咎于医生。',
    });
  } else if (input.chairRate !== null && input.previousChairRate !== null && input.chairOpenMinutes >= 600
    && input.chairRate <= input.previousChairRate - 10) {
    add({
      id: 'chair-drop', title: '排班工位利用率较上期下降', tone: 'watch', severity: 'attention', metricKey: 'chairRate',
      evidence: `本期 ${input.chairRate}%，上期 ${input.previousChairRate}%，下降 ${Math.round((input.previousChairRate - input.chairRate) * 10) / 10} 个百分点。`,
      action: '对比两期排班工时、有效预约和取消记录，确认是供给增加还是预约减少；结合医生完成接诊数判断，而不是只追求把日程排满。',
    });
  }

  if (structure.total >= 10 && followUpShare !== null && previousFollowUpShare !== null
    && followUpShare <= previousFollowUpShare - 10) {
    add({
      id: 'followup-drop', title: '复诊就诊占比较上期下降', tone: 'watch', severity: 'attention', metricKey: 'followUpShare',
      evidence: `复诊 ${structure.followUpCount}/${structure.total} 人次，占 ${followUpShare}%，上期 ${previousFollowUpShare}%；初诊占 ${structure.newShare ?? '—'}%。`,
      action: '结合随访到期、复查预约和未完成治疗计划核查患者流失；初诊增加也可能稀释复诊占比，因此需同时看复诊人次绝对值，不宜只追占比。',
    });
  }

  if (dueFen > 0 && outstandingFen > 0 && validBills.length >= 3) {
    add({
      id: 'collection-low', title: '区间开单仍有未核销余额', tone: 'watch', severity: 'attention', metricKey: 'collectionRate',
      evidence: `累计核销 ${formatMoneyFen(receivedFen)} / 应收 ${formatMoneyFen(dueFen)} 元（其中券减免 ${formatMoneyFen(couponFen)} 元），核销率 ${collectionRate}%；这是截至现在的快照，不是区间实际收款发生额。`,
      action: '优先核对未收尾款、分期计划和优惠券分摊，按患者列出待跟进账单；不要与上期直接比较收缴率，因为早期账单有更长回款时间。',
    });
  }

  if (overdueOutstandingFen > 0) {
    add({
      id: 'overdue', title: '存在已过约定付款日的未收余额', tone: 'risk', severity: 'priority', metricKey: 'overdueOutstandingFen',
      evidence: `区间开单中，${metrics.overdueOutstandingFen.sampleSize ?? 0} 张有到期日的账单仍有未收余额，合计 ${formatMoneyFen(overdueOutstandingFen)} 元。`,
      action: '按到期日和患者核对应收账龄、付款承诺及退款/减免流程；无 dueDate 的账单不会被自动判为逾期。',
    });
  }

  if (input.previousTreatmentIncomeFen > 0 && input.treatmentIncomeFen <= input.previousTreatmentIncomeFen * 0.8
    && input.treatmentIncomeFen < input.previousTreatmentIncomeFen) {
    add({
      id: 'income-drop', title: '实际收入较上一周期下降', tone: 'watch', severity: 'attention', metricKey: 'incomeFen',
      evidence: `本期治疗类净收款 ${formatMoneyFen(input.treatmentIncomeFen)} 元，上期 ${formatMoneyFen(input.previousTreatmentIncomeFen)} 元；已扣患者退款，不含会员卡费和储值充值，两期天数相同。`,
      action: '结合完成就诊、初诊、项目构成和大额回款日期判断波动；收款日期可能晚于治疗日期，不能把收入下降直接解释为治疗需求下降。',
    });
  }

  if (!findings.length) {
    const hasData = currentAppointments.total > 0 || structure.total > 0 || dueFen > 0 || input.chairOpenMinutes > 0;
    add(hasData ? {
      id: 'stable', title: '暂未发现满足提示条件的突变', tone: 'good', severity: 'info',
      evidence: '本卡片只对样本量足够、且较相邻上一周期出现明显变化，或存在明确逾期/未完成记录的情况提示。没有提示不等于医疗质量或经营结果没有风险。',
      action: '继续每周固定口径复查，并结合医生工作量、项目构成、患者反馈和临床质量指标综合判断。',
    } : {
      id: 'no-data', title: '当前区间还缺少可诊断数据', tone: 'neutral', severity: 'info',
      evidence: '预约、收费、排班或建档数据不足；系统不会用演示值或行业平均值代替本店数据。',
      action: '先完成排班、预约状态、收费单和患者年龄等基础资料维护，再查看趋势诊断。',
    });
  }

  const unavailable = [
    '治疗方案接受率：咨询记录有意向强度、未成交和流失原因，但缺少“具体方案已提出 / 已接受”的完整结构化闭环，不能据此计算接受率。',
    '真实爽约率与患者流失率：没有 NO_SHOW 状态，也不能把某期未复诊直接认定为流失。',
    '具体牙位/牙椅周转与等待时长：椅位字段不完整，缺少真实到离店和接诊时间。',
    '会计净利润与医生奖金：当前缺少完整成本分摊、薪酬规则及治疗项目工时，不以现金流或应收代替。',
  ];

  return { metrics, visitStructure: structure, findings, unavailable };
}
