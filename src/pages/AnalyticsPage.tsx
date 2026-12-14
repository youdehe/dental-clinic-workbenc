import React, { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useLiveQuery } from 'dexie-react-hooks';
import { BarChart3, Database, Info, TrendingUp } from 'lucide-react';
import { CLINIC_ID, db } from '@/data/db';
import { ROLE_LABELS } from '@/domain/labels';
import { summarizePeriodontal } from '@/domain/perio';
import { dateKeyLocal, formatDate, todayLocal } from '@/services/id';
import { FINANCE_CATEGORIES, FINANCE_PAYMENT_LABELS, formatMoneyFen } from '@/services/financeService';
import { BarList, DonutChart, TrendChart } from '@/components/charts';
import { Badge, Button, Card, EmptyState, Notice, PageHeader, useToast } from '@/components/ui';
import { AnnualOperationsOverview } from '@/components/AnnualOperationsOverview';
import { buildAnnualOperations, collectOperationYears } from '@/services/annualOperationsService';
import { buildChairUtilization } from '@/services/chairUtilizationService';
import { buildOperationsInsights } from '@/services/operationsInsightService';
import { useSession } from '@/services/session';
import { AnalyticsGridCanvas } from '@/components/AnalyticsGridCanvas';
import {
  createDefaultResponsiveLayouts, readLayoutPreferences, writeLayoutPreferences,
  type AnalyticsLayoutView, type AnalyticsResponsiveLayouts,
} from '@/services/analyticsLayoutService';

const CHART_COLORS = ['#12b3b3', '#3f8cff', '#f0a020', '#e5484d', '#8b5cf6', '#5bbf6a', '#7a8b99', '#d96a9a'];
const ENCOUNTER_STATUS_LABELS: Record<string, string> = {
  BOOKED: '已预约', ARRIVED: '已到诊', IN_PROGRESS: '进行中', COMPLETED: '已完成', CANCELLED: '已取消',
};

/** 本地日期键（避免 toISOString 的时区偏移）。 */
const localKey = (date: Date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
const fenToYuan = (fen: number) => Math.round(fen / 100);
const formatChairHours = (minutes: number) => `${(minutes / 60).toFixed(1)} 小时`;
const ANALYTIC_VIEWS = [
  { id: 'overview', label: '经营概览' },
  { id: 'finance', label: '收支项目' },
  { id: 'patients', label: '就诊资源' },
  { id: 'quality', label: '质量绩效' },
] as const;
type AnalyticView = typeof ANALYTIC_VIEWS[number]['id'] | 'annual';

export function AnalyticsPage() {
  const navigate = useNavigate();
  const { currentUser } = useSession();
  const { toast } = useToast();
  const [layoutOwner, setLayoutOwner] = useState(currentUser?.id);
  const [storedLayoutPreferences, setStoredLayoutPreferences] = useState(() => readLayoutPreferences(currentUser?.id));
  const layoutPreferences = layoutOwner === currentUser?.id
    ? storedLayoutPreferences
    : readLayoutPreferences(currentUser?.id);
  const [range, setRange] = useState('90');
  const [view, setView] = useState<AnalyticView>('overview');
  const [year, setYear] = useState(() => String(new Date().getFullYear()));
  useEffect(() => {
    setLayoutOwner(currentUser?.id);
    setStoredLayoutPreferences(readLayoutPreferences(currentUser?.id));
  }, [currentUser?.id]);
  const today = todayLocal();
  const patients = useLiveQuery(() => db.patients.toArray(), [], []) ?? [];
  const encounters = useLiveQuery(() => db.encounters.toArray(), [], []) ?? [];
  const exams = useLiveQuery(() => db.exams.toArray(), [], []) ?? [];
  const versions = useLiveQuery(() => db.examVersions.toArray(), [], []) ?? [];
  const teeth = useLiveQuery(() => db.teeth.toArray(), [], []) ?? [];
  const sites = useLiveQuery(() => db.sites.toArray(), [], []) ?? [];
  const reports = useLiveQuery(() => db.reports.toArray(), [], []) ?? [];
  const followUps = useLiveQuery(() => db.followUps.toArray(), [], []) ?? [];
  const finance = useLiveQuery(() => db.financeTransactions.toArray(), [], []) ?? [];
  const inventory = useLiveQuery(() => db.inventoryItems.toArray(), [], []) ?? [];
  const labOrders = useLiveQuery(() => db.labOrders.toArray(), [], []) ?? [];
  const receivables = useLiveQuery(() => db.receivables.toArray(), [], []) ?? [];
  const memberships = useLiveQuery(() => db.memberships.toArray(), [], []) ?? [];
  const users = useLiveQuery(() => db.users.toArray(), [], []) ?? [];
  const schedules = useLiveQuery(() => db.doctorSchedules.toArray(), [], []) ?? [];
  const clinic = useLiveQuery(() => db.clinics.get(CLINIC_ID), []);
  const labEvents = useLiveQuery(() => db.labProgressEvents.toArray(), [], []) ?? [];
  const inventoryMovements = useLiveQuery(() => db.inventoryMovements.toArray(), [], []) ?? [];
  const inventoryBatches = useLiveQuery(() => db.inventoryBatches.toArray(), [], []) ?? [];

  const yearOptions = useMemo(() => collectOperationYears([
    ...finance.map((item) => item.occurredAt),
    ...receivables.map((item) => item.issuedAt),
    ...encounters.map((item) => item.scheduledAt),
    ...memberships.map((item) => item.startDate),
  ], String(new Date().getFullYear())), [finance, receivables, encounters, memberships]);
  const annual = useMemo(() => buildAnnualOperations({
    year, asOf: today, finance, receivables, encounters, memberships,
  }), [year, today, finance, receivables, encounters, memberships]);

  const [dateFrom, dateTo] = useMemo(() => {
    const to = new Date();
    const from = new Date();
    from.setDate(from.getDate() - Number(range) + 1);
    return [localKey(from), localKey(to)];
  }, [range]);

  const chairUtilization = useMemo(() => buildChairUtilization({
    from: dateFrom,
    to: dateTo,
    chairCount: clinic?.chairCount,
    encounters,
    schedules,
  }), [dateFrom, dateTo, clinic?.chairCount, encounters, schedules]);

  const asOfIso = useMemo(() => new Date().toISOString(), [dateFrom, dateTo]);
  const operationsInsights = useMemo(() => buildOperationsInsights({
    from: dateFrom, to: dateTo, today, asOfIso,
    encounters, labOrders, labEvents, inventoryMovements, inventoryBatches, inventoryItems: inventory,
  }), [dateFrom, dateTo, today, asOfIso, encounters, labOrders, labEvents, inventoryMovements, inventoryBatches, inventory]);

  const layoutView = view as AnalyticsLayoutView;
  const saveLayout = (next: AnalyticsResponsiveLayouts) => {
    const nextPreferences = { ...layoutPreferences, [layoutView]: next };
    if (!writeLayoutPreferences(currentUser?.id, nextPreferences)) {
      toast('浏览器未允许保存本地排版，请检查存储权限或可用空间。', 'error');
      return false;
    }
    setStoredLayoutPreferences(nextPreferences);
    return true;
  };
  const resetLayout = () => {
    const nextPreferences = { ...layoutPreferences, [layoutView]: createDefaultResponsiveLayouts(layoutView) };
    if (!writeLayoutPreferences(currentUser?.id, nextPreferences)) {
      toast('恢复默认排版失败，浏览器本地存储当前不可写。', 'error');
      return false;
    }
    setStoredLayoutPreferences(nextPreferences);
    toast('当前主题已恢复默认排版。');
    return true;
  };
  const moduleLayoutProps = (id: string, owner: AnalyticsLayoutView, className = '') => ({
    'data-analytics-module': id,
    className: `analytics-grid-module ${className}`.trim(),
    hidden: view !== owner,
  });

  const inRange = (date?: string) => {
    if (!date) return false;
    const key = /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : dateKeyLocal(date);
    return key >= dateFrom && key <= dateTo;
  };
  const periodEncounters = encounters.filter((item) => !item.deletedAt && inRange(item.scheduledAt));
  const rangeEncounters = periodEncounters.filter((item) => item.status !== 'CANCELLED');
  const completed = rangeEncounters.filter((item) => item.status === 'COMPLETED');
  const activePatients = patients.filter((item) => !item.deletedAt && item.status !== 'MERGED');
  const newPatients = activePatients.filter((item) => inRange(item.createdAt));
  const rangeExams = exams.filter((item) => !item.deletedAt && inRange(item.examinedAt) && item.status !== 'VOID');
  const confirmedExams = rangeExams.filter((item) => !!item.confirmedVersionId);
  const publishedReports = reports.filter((item) => item.status === 'PUBLISHED' && inRange(item.publishedAt));
  const dueFollowUps = followUps.filter((item) => !item.deletedAt && inRange(item.dueDate) && item.status !== 'CANCELLED');
  const doneFollowUps = dueFollowUps.filter((item) => item.status === 'DONE');
  const overdueFollowUps = dueFollowUps.filter((item) => item.status === 'PENDING' && item.dueDate < today).length;

  // 财务仅统计区间内仍有效（ACTIVE）的实际收付款流水。
  const periodFinance = finance.filter((item) => item.status === 'ACTIVE' && !item.deletedAt && inRange(item.occurredAt));
  const incomeFen = periodFinance.filter((item) => item.type === 'INCOME').reduce((sum, item) => sum + item.amountFen, 0);
  const expenseFen = periodFinance.filter((item) => item.type === 'EXPENSE').reduce((sum, item) => sum + item.amountFen, 0);
  const netFen = incomeFen - expenseFen;

  // 应收/欠费与会员统计：应收按开单日期，实收按实际收款流水，差额为欠费。
  const monthKey = today.slice(0, 7);
  const yearKey = today.slice(0, 4);
  const activeBills = receivables.filter((bill) => !bill.deletedAt && bill.status !== 'VOID');
  const rangeBills = activeBills.filter((bill) => inRange(bill.issuedAt));
  const rangeDueFen = rangeBills.reduce((sum, bill) => sum + bill.totalFen, 0);
  const rangeReceivedFen = rangeBills.reduce((sum, bill) => sum + bill.receivedFen, 0);
  const rangeOutstandingFen = Math.max(0, rangeDueFen - rangeReceivedFen);
  const collectionRate = rangeDueFen > 0 ? Math.round(rangeReceivedFen / rangeDueFen * 1000) / 10 : null;

  const monthBills = activeBills.filter((bill) => bill.issuedAt.slice(0, 7) === monthKey);
  const monthDueFen = monthBills.reduce((sum, bill) => sum + bill.totalFen, 0);
  const monthBillReceivedFen = monthBills.reduce((sum, bill) => sum + bill.receivedFen, 0);
  const monthOutstandingFen = Math.max(0, monthDueFen - monthBillReceivedFen);

  const yearBills = activeBills.filter((bill) => bill.issuedAt.slice(0, 4) === yearKey);
  const yearDueFen = yearBills.reduce((sum, bill) => sum + bill.totalFen, 0);
  const yearBillReceivedFen = yearBills.reduce((sum, bill) => sum + bill.receivedFen, 0);
  const yearOutstandingFen = Math.max(0, yearDueFen - yearBillReceivedFen);
  const previousYearKey = String(Number(yearKey) - 1);
  const previousYearBills = activeBills.filter((bill) => bill.issuedAt.slice(0, 4) === previousYearKey);
  const previousYearDueFen = previousYearBills.reduce((sum, bill) => sum + bill.totalFen, 0);
  const previousYearReceivedFen = previousYearBills.reduce((sum, bill) => sum + bill.receivedFen, 0);

  const monthlyCompare = useMemo(() => {
    const rows: Array<{ key: string; label: string; due: number; received: number }> = [];
    for (let offset = 5; offset >= 0; offset -= 1) {
      const date = new Date();
      date.setDate(1);
      date.setMonth(date.getMonth() - offset);
      const key = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;
      const scoped = activeBills.filter((bill) => bill.issuedAt.slice(0, 7) === key);
      rows.push({
        key,
        label: `${date.getMonth() + 1} 月`,
        due: scoped.reduce((sum, bill) => sum + bill.totalFen, 0),
        received: scoped.reduce((sum, bill) => sum + bill.receivedFen, 0),
      });
    }
    return rows;
  }, [activeBills]);

  // 项目构成：按应收单中的收费项目分类与名称汇总。
  const projectCategoryMap = new Map<string, number>();
  const projectItemMap = new Map<string, number>();
  rangeBills.forEach((bill) => {
    bill.items.forEach((item) => {
      projectCategoryMap.set(item.category, (projectCategoryMap.get(item.category) ?? 0) + item.amountFen);
      projectItemMap.set(item.name, (projectItemMap.get(item.name) ?? 0) + item.amountFen);
    });
  });
  const projectCategories = [...projectCategoryMap.entries()]
    .sort((left, right) => right[1] - left[1])
    .map(([label, value], index) => ({ label, value, color: CHART_COLORS[index % CHART_COLORS.length] }));
  const topProjects = [...projectItemMap.entries()]
    .sort((left, right) => right[1] - left[1])
    .slice(0, 7)
    .map(([label, value], index) => ({ label, value, color: CHART_COLORS[(index + 1) % CHART_COLORS.length] }));

  // 会员构成：当前有效/过期状态，以及所选区间内新开和续费。
  const validMemberships = memberships.filter((item) => item.status !== 'CANCELLED' && !item.deletedAt);
  const activeMembership = validMemberships.filter((item) => item.status === 'ACTIVE' && item.endDate >= today);
  const memberPatientIds = new Set(activeMembership.map((item) => item.patientId));
  const expiredMembership = validMemberships.filter((item) => item.status === 'EXPIRED' || item.endDate < today);
  const expiredPatientIds = new Set(expiredMembership.map((item) => item.patientId).filter((id) => !memberPatientIds.has(id)));
  const memberCount = memberPatientIds.size;
  const expiredMemberCount = expiredPatientIds.size;
  const nonMemberCount = Math.max(0, activePatients.length - memberCount - expiredMemberCount);
  const rangeMemberships = validMemberships.filter((item) => inRange(item.startDate));
  const newMemberships = rangeMemberships.filter((item) => !item.isRenewal);
  const renewalMemberships = rangeMemberships.filter((item) => item.isRenewal);
  const membershipFeeFen = rangeMemberships.reduce((sum, item) => sum + item.feeFen, 0);
  const membershipDistribution = [
    { label: '有效会员', value: memberCount, color: '#12b3b3' },
    { label: '曾开卡已过期', value: expiredMemberCount, color: '#f0a020' },
    { label: '未开会员', value: nonMemberCount, color: '#c3ccd3' },
  ].filter((item) => item.value > 0);

  // 本月绩效：按医生归集接诊量与应收/实收/欠费，不做提成计算。
  const monthEncounters = encounters.filter((item) => !item.deletedAt && dateKeyLocal(item.scheduledAt).slice(0, 7) === monthKey && item.status !== 'CANCELLED');
  const monthExams = exams.filter((item) => !item.deletedAt && dateKeyLocal(item.examinedAt).slice(0, 7) === monthKey && item.status !== 'VOID');

  const performanceRows = users
    .filter((user) => user.active)
    .map((user) => {
      const visits = monthEncounters.filter((item) => item.dentistId === user.id).length;
      const completedVisits = monthEncounters.filter((item) => item.dentistId === user.id && item.status === 'COMPLETED').length;
      const examCount = monthExams.filter((item) => item.examinerId === user.id).length;
      const scopedBills = monthBills.filter((bill) => bill.dentistId === user.id);
      const due = scopedBills.reduce((sum, bill) => sum + bill.totalFen, 0);
      const received = scopedBills.reduce((sum, bill) => sum + bill.receivedFen, 0);
      const receivedCount = scopedBills.filter((bill) => bill.receivedFen > 0).length;
      return {
        user, visits, completedVisits, examCount, due, received,
        outstanding: Math.max(0, due - received),
        rate: due > 0 ? Math.round(received / due * 1000) / 10 : null,
        receivedCount,
      };
    })
    .sort((left, right) => (right.due + right.visits) - (left.due + left.visits));

  const lowStockItems = inventory
    .filter((item) => item.active && !item.deletedAt && item.stock <= item.lowStockThreshold)
    .sort((a, b) => a.stock - b.stock);

  // 趋势数据：逐日聚合，图表内再按点数抽稀横轴标签。
  const dayKeys = useMemo(() => {
    const keys: string[] = [];
    for (let index = Number(range) - 1; index >= 0; index -= 1) {
      const day = new Date();
      day.setDate(day.getDate() - index);
      keys.push(localKey(day));
    }
    return keys;
  }, [range]);

  const incomeByDay = new Map<string, number>();
  const expenseByDay = new Map<string, number>();
  for (const item of periodFinance) {
    const key = dateKeyLocal(item.occurredAt);
    const target = item.type === 'INCOME' ? incomeByDay : expenseByDay;
    target.set(key, (target.get(key) ?? 0) + item.amountFen);
  }
  const visitByDay = new Map<string, number>();
  for (const item of rangeEncounters) {
    const key = dateKeyLocal(item.scheduledAt);
    visitByDay.set(key, (visitByDay.get(key) ?? 0) + 1);
  }
  const patientByDay = new Map<string, number>();
  for (const item of newPatients) {
    const key = dateKeyLocal(item.createdAt);
    patientByDay.set(key, (patientByDay.get(key) ?? 0) + 1);
  }
  const dayLabels = dayKeys.map((key) => key.slice(5));

  // 分类构成：收入 / 支出 / 支付方式 / 就诊状态 / 患者标签。
  const incomeCategories = FINANCE_CATEGORIES.INCOME
    .map((item, index) => ({
      label: item.label,
      value: periodFinance.filter((tx) => tx.type === 'INCOME' && tx.category === item.value).reduce((sum, tx) => sum + tx.amountFen, 0),
      color: CHART_COLORS[index % CHART_COLORS.length],
    }))
    .filter((item) => item.value > 0);
  const paymentMethods = (Object.entries(FINANCE_PAYMENT_LABELS) as Array<[string, string]>)
    .map(([value, label], index) => ({
      label,
      value: periodFinance.filter((tx) => tx.type === 'INCOME' && tx.paymentMethod === value).reduce((sum, tx) => sum + tx.amountFen, 0),
      color: CHART_COLORS[(index + 2) % CHART_COLORS.length],
    }))
    .filter((item) => item.value > 0);
  const expenseCategories = FINANCE_CATEGORIES.EXPENSE
    .map((item) => ({
      label: item.label,
      value: periodFinance.filter((tx) => tx.type === 'EXPENSE' && tx.category === item.value).reduce((sum, tx) => sum + tx.amountFen, 0),
      color: '#e5484d',
    }))
    .filter((item) => item.value > 0)
    .sort((a, b) => b.value - a.value);
  const statusDistribution = Object.entries(ENCOUNTER_STATUS_LABELS)
    .map(([status, label], index) => ({
      label,
      value: periodEncounters.filter((item) => item.status === status).length,
      color: CHART_COLORS[index % CHART_COLORS.length],
    }))
    .filter((item) => item.value > 0);
  const tagCount = new Map<string, number>();
  for (const patient of activePatients) {
    for (const tag of patient.tags ?? []) tagCount.set(tag, (tagCount.get(tag) ?? 0) + 1);
  }
  const tagDistribution = [...tagCount.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 6)
    .map(([label, value], index) => ({ label, value, color: CHART_COLORS[index % CHART_COLORS.length] }));

  // 仅统计范围内已确认版本；每个检查只读取 confirmedVersionId 对应数据。
  const examStats = confirmedExams.map((exam) => {
    const versionTeeth = teeth.filter((t) => t.examVersionId === exam.confirmedVersionId);
    const versionSites = sites.filter((s) => s.examVersionId === exam.confirmedVersionId);
    return { exam, summary: summarizePeriodontal({ teeth: versionTeeth, sites: versionSites }, { attentionPpd: 4, deepPpd: 6, stableChangeMm: 1 }, exam.reference) };
  });
  const totals = examStats.reduce((acc, item) => ({
    examined: acc.examined + item.summary.examinedSites,
    bopPositive: acc.bopPositive + item.summary.bopPositive,
    bopAssessable: acc.bopAssessable + item.summary.bopAssessable,
    attention: acc.attention + item.summary.attentionSites,
    deep: acc.deep + item.summary.deepSites,
  }), { examined: 0, bopPositive: 0, bopAssessable: 0, attention: 0, deep: 0 });

  return <div className="analytics-workspace">
    <div className="analytics-viewbar">
      <div className="analytics-tabs" aria-label="运营分析主题">
        <button type="button" aria-pressed={view === 'annual'} className={view === 'annual' ? 'active' : ''} onClick={() => setView('annual')}>年度经营</button>
        {ANALYTIC_VIEWS.map((item) => <button key={item.id} type="button" aria-pressed={view === item.id} className={view === item.id ? 'active' : ''} onClick={() => setView(item.id)}>{item.label}</button>)}
      </div>
      <div className="analytics-view-tools">
        {view !== 'annual' && <>
          <span className="analytics-range-dates">{dateFrom} 至 {dateTo}</span>
          <select className="select filter-select" value={range} onChange={(event) => setRange(event.target.value)} aria-label="区间统计范围"><option value="30">近 30 天</option><option value="90">近 90 天</option><option value="365">近一年</option></select>
        </>}
        <Button variant="ghost" size="sm" icon={<Info size={14} />} onClick={() => navigate('/metrics')}>指标口径</Button>
      </div>
    </div>

    {view === 'annual' ? <AnnualOperationsOverview
      year={year}
      yearOptions={yearOptions}
      onYearChange={setYear}
      summary={annual}
      activeMemberCount={memberCount}
      layouts={layoutPreferences.annual}
      onSave={saveLayout}
      onReset={resetLayout}
    /> : <AnalyticsGridCanvas
      key={layoutView}
      view={layoutView}
      layouts={layoutPreferences[layoutView]}
      onSave={saveLayout}
      onReset={resetLayout}
    >
    <>
    <div {...moduleLayoutProps('overview-metrics', 'overview', 'metric-grid six analytics-metric-grid')}>
      <Metric label="区间应收开单" value={formatMoneyFen(rangeDueFen)} unit="元" hint={`${rangeBills.length} 张有效应收单 · 按开单日`} />
      <Metric label="实际收款" value={formatMoneyFen(incomeFen)} unit="元" hint={`${periodFinance.filter((item) => item.type === 'INCOME').length} 笔有效收入流水`} />
      <Metric label="净现金流" value={formatMoneyFen(netFen)} unit="元" hint={`实际支出 ${formatMoneyFen(expenseFen)} 元 · 非会计利润`} />
      <Metric label="预约完成率" value={operationsInsights.appointment.completionRate ?? '—'} unit={operationsInsights.appointment.completionRate === null ? '' : '%'} hint={`${operationsInsights.appointment.completed}/${operationsInsights.appointment.due} 笔已过预计结束时间`} />
      <Metric label="牙椅使用率" value={chairUtilization.rate ?? '—'} unit={chairUtilization.rate === null ? '' : '%'} hint={chairUtilization.openMinutes ? `占用 ${formatChairHours(chairUtilization.occupiedMinutes)} / 开放 ${formatChairHours(chairUtilization.openMinutes)}` : '暂无有效排班，无法计算'} />
      <Metric label="新建档案" value={newPatients.length} unit="人" hint={`在册患者 ${activePatients.length} 人 · 按建档时间`} />
    </div>

    <div {...moduleLayoutProps('finance-metrics', 'finance', 'metric-grid six analytics-metric-grid')}>
      <Metric label="区间应收" value={formatMoneyFen(rangeDueFen)} unit="元" hint={`${rangeBills.length} 张应收单`} />
      <Metric label="应收单已收" value={formatMoneyFen(rangeReceivedFen)} unit="元" hint="这些单据的当前已收快照，非区间收款发生额" />
      <Metric label="区间未收" value={formatMoneyFen(rangeOutstandingFen)} unit="元" hint="仅区间开单，不是全部历史应收余额" />
      <Metric label="区间开单收缴率" value={collectionRate ?? '—'} unit={collectionRate === null ? '' : '%'} hint="单据已收 ÷ 区间应收" />
      <Metric label="实际支出" value={formatMoneyFen(expenseFen)} unit="元" hint={`${periodFinance.filter((item) => item.type === 'EXPENSE').length} 笔有效支出 · 含患者退款`} />
      <Metric label="区间开卡费登记" value={formatMoneyFen(membershipFeeFen)} unit="元" hint={`卡费额，不等于实际收现 · 新开 ${newMemberships.length} · 续费 ${renewalMemberships.length}`} />
    </div>

    <div {...moduleLayoutProps('patient-metrics', 'patients', 'metric-grid six analytics-metric-grid')}>
      <Metric label="有效预约" value={operationsInsights.appointment.valid} unit="人次" hint={`含未来预约 · 取消 ${operationsInsights.appointment.cancelled} 笔`} />
      <Metric label="已完成就诊" value={completed.length} unit="人次" hint="区间内全部已完成状态" />
      <Metric label="新建档案" value={newPatients.length} unit="人" hint="按建档时间统计" />
      <Metric label="牙椅使用率" value={chairUtilization.rate ?? '—'} unit={chairUtilization.rate === null ? '' : '%'} hint="按医生排班工位与预约时长" />
      <Metric label="到期随访完成率" value={doneFollowUps.length && dueFollowUps.length ? Math.round(doneFollowUps.length / dueFollowUps.length * 1000) / 10 : '—'} unit={doneFollowUps.length && dueFollowUps.length ? '%' : ''} hint={`${doneFollowUps.length}/${dueFollowUps.length}（按计划到期日）`} />
      <Metric label="到期未完成随访" value={dueFollowUps.filter((item) => item.status === 'PENDING').length} unit="项" hint={`其中已过计划日 ${overdueFollowUps} 项`} />
    </div>

    <div {...moduleLayoutProps('quality-metrics', 'quality', 'metric-grid six analytics-metric-grid')}>
      <Metric label="牙周检查" value={rangeExams.length} unit="份" hint={`已确认 ${confirmedExams.length} 份`} />
      <Metric label="已发布报告" value={publishedReports.length} unit="份" hint="按发布时间统计" />
      <Metric label="纳入质量统计" value={examStats.length} unit="份" hint="仅读取已确认版本" />
      <Metric label="BOP 阳性率" value={totals.bopAssessable ? (totals.bopPositive / totals.bopAssessable * 100).toFixed(1) : '—'} unit={totals.bopAssessable ? '%' : ''} hint={`${totals.bopPositive}/${totals.bopAssessable} 个可评估位点`} />
      <Metric label="PPD ≥4 mm" value={totals.attention} unit="位点" hint={`其中 PPD ≥6 mm：${totals.deep} 个`} />
      <Metric label="本月医生绩效" value={performanceRows.reduce((sum, row) => sum + row.visits, 0)} unit="人次" hint={`${monthKey} 接诊量 · 不计算提成`} />
    </div>

    <>
      <Card {...moduleLayoutProps('appointment-insight', 'overview', 'analytics-insight-card')}>
        <div className="card-header"><div><div className="card-title">预约与随访</div><span className="card-extra">仅已过预计结束时间的预约进入完成率分母</span></div><Badge tone={operationsInsights.appointment.unfinishedPast ? 'orange' : 'green'}>{operationsInsights.appointment.completionRate === null ? '暂无应诊' : `${operationsInsights.appointment.completionRate}% 完成`}</Badge></div>
        <div className="card-body">
          <div className="insight-fact-grid four">
            <div><span>应诊已结束</span><strong>{operationsInsights.appointment.due}</strong></div>
            <div><span>已完成</span><strong>{operationsInsights.appointment.completed}</strong></div>
            <div><span>到院（含完成）</span><strong>{operationsInsights.appointment.arrived}</strong></div>
            <div><span>已取消</span><strong>{operationsInsights.appointment.cancelled}</strong></div>
          </div>
          <p className="insight-copy">历史未完成 <b>{operationsInsights.appointment.unfinishedPast}</b> 笔；该状态可能包含待接诊、已到院或未完成，不能直接认定为爽约。到期未完成随访 <b>{dueFollowUps.filter((item) => item.status === 'PENDING').length}</b> 项，其中逾期 {overdueFollowUps} 项。</p>
          <div className="insight-actions"><Button size="sm" variant="ghost" onClick={() => navigate('/appointments')}>查看预约</Button><Button size="sm" variant="ghost" onClick={() => navigate('/follow-ups')}>处理随访</Button></div>
        </div>
      </Card>

      <Card {...moduleLayoutProps('lab-insight', 'overview', 'analytics-insight-card')}>
        <div className="card-header"><div><div className="card-title">技加工交付</div><span className="card-extra">准时率仅含同时有完成时间和约定交期的单据</span></div><Badge tone={operationsInsights.lab.overdue ? 'red' : 'green'}>{operationsInsights.lab.overdue} 单逾期</Badge></div>
        <div className="card-body">
          <div className="insight-fact-grid three">
            <div><span>准时完成率</span><strong>{operationsInsights.lab.onTimeRate ?? '—'}{operationsInsights.lab.onTimeRate === null ? '' : '%'}</strong><em>{operationsInsights.lab.onTime}/{operationsInsights.lab.onTimeEligible} 单</em></div>
            <div><span>当前在制</span><strong>{operationsInsights.lab.active}</strong><em>区间完成 {operationsInsights.lab.completedInRange} 单</em></div>
            <div><span>区间返工</span><strong>{operationsInsights.lab.reworkEvents}</strong><em>{operationsInsights.lab.reworkOrders} 张加工单</em></div>
          </div>
          {operationsInsights.lab.overdueRows.length ? <div className="insight-list">
            {operationsInsights.lab.overdueRows.slice(0, 3).map((order) => <div key={order.id}><strong>{order.orderNo} · {order.itemName}</strong><span>{order.labName} · 应交 {order.expectedAt.slice(0, 10)}</span></div>)}
          </div> : <p className="insight-copy">当前没有已过约定交期且仍在制的加工单。</p>}
          <div className="insight-actions"><Button size="sm" variant="ghost" onClick={() => navigate('/lab')}>进入技加工</Button></div>
        </div>
      </Card>

      <Card {...moduleLayoutProps('inventory-insight', 'overview', 'analytics-insight-card')}>
        <div className="card-header"><div><div className="card-title">库存与效期</div><span className="card-extra">数量按物资与单位分别统计，不折算库存金额</span></div><Badge tone={lowStockItems.length || operationsInsights.inventory.expiredCount ? 'orange' : 'green'}>{lowStockItems.length} 项低库存</Badge></div>
        <div className="card-body">
          <div className="insight-fact-grid three">
            <div><span>出库流水</span><strong>{operationsInsights.inventory.outCount}</strong><em>报损 {operationsInsights.inventory.scrapCount} 笔</em></div>
            <div><span>已过期批次</span><strong className={operationsInsights.inventory.expiredCount ? 'text-red' : ''}>{operationsInsights.inventory.expiredCount}</strong><em>仅统计有余量批次</em></div>
            <div><span>效期预警批次</span><strong>{operationsInsights.inventory.expiringCount}</strong><em>按各物资预警天数</em></div>
          </div>
          {operationsInsights.inventory.expiryRows.length ? <div className="insight-list">
            {operationsInsights.inventory.expiryRows.slice(0, 3).map((batch) => <div key={batch.id}><strong>{batch.itemName} · {batch.batchNo}</strong><span className={batch.expired ? 'text-red' : ''}>{batch.expired ? `已过期 ${-batch.daysToExpiry} 天` : `${batch.daysToExpiry} 天后到期`} · 余量 {batch.quantity} {batch.unit}</span></div>)}
          </div> : <p className="insight-copy">当前没有已过期或进入预警期的有余量批次。</p>}
          <div className="insight-actions"><Button size="sm" variant="ghost" onClick={() => navigate('/inventory/overview')}>进入库房</Button></div>
        </div>
      </Card>
    </>

    <Card {...moduleLayoutProps('chair-utilization', 'patients', 'chair-utilization-card')}>
      <div className="card-header">
        <div>
          <div className="card-title">牙椅使用情况</div>
          <span className="card-extra">排班工位口径：同一医生重叠预约去重，牙椅数为同时开放上限；不是按具体椅位采集的实际接诊时长</span>
        </div>
        <div className="chair-card-actions">
          {chairUtilization.missingChairCount && <Button size="sm" onClick={() => navigate('/management/clinic')}>完善牙椅数</Button>}
          <Button size="sm" onClick={() => navigate('/schedule')}>维护排班</Button>
        </div>
      </div>
      <div className="card-body">
        <div className="chair-utilization-facts">
          <div><span>可开放工位工时</span><strong>{formatChairHours(chairUtilization.openMinutes)}</strong><em>{chairUtilization.scheduledDays} 天有有效排班{chairUtilization.chairCount ? ` · ${chairUtilization.chairCount} 张牙椅` : ' · 牙椅数未维护，暂按医生数'}</em></div>
          <div><span>预约占用工时</span><strong>{formatChairHours(chairUtilization.occupiedMinutes)}</strong><em>{chairUtilization.appointmentCount} 笔有效预约 · 不含取消</em></div>
          <div><span>未计入占用</span><strong>{formatChairHours(chairUtilization.uncountedMinutes)}</strong><em>排班外或超过可用工位上限</em></div>
          <div><span>椅位字段登记</span><strong>{chairUtilization.appointmentCount ? `${Math.round(chairUtilization.chairAssignedCount / chairUtilization.appointmentCount * 100)}%` : '—'}</strong><em>{chairUtilization.chairAssignedCount}/{chairUtilization.appointmentCount} 笔已填椅位；不影响整体排期测算</em></div>
        </div>
        {chairUtilization.openMinutes > 0 ? <>
          <TrendChart
            labels={chairUtilization.daily.map((item) => item.label)}
            height={210}
            yFormatter={(value) => `${Math.round(value / 60)}h`}
            series={[
              { name: '开放工位工时', color: '#9aaab5', values: chairUtilization.daily.map((item) => item.openMinutes) },
              { name: '预约占用工时', color: '#12b3b3', values: chairUtilization.daily.map((item) => item.occupiedMinutes) },
            ]}
          />
          <div className="chair-utilization-note"><Info size={14} /><span>使用率 {chairUtilization.rate === null ? '—' : `${chairUtilization.rate}%`} = 预约占用分钟 ÷ 可开放工位分钟。未设置排班的日期不进入分母；超出当前可开放工位的预约时长（如无排班日出诊、排班外加号或并行超限）只计入“未计入占用”，因此不能据此判断具体哪张牙椅闲置。</span></div>
        </> : <EmptyState
          compact
          title="当前区间还没有可计算的医生排班"
          description="请先在排班页维护出诊时段。营业时间文本和牙椅档案不会被假定为每日开放工时，也不会用固定班次补算。"
          action={<Button size="sm" variant="primary" onClick={() => navigate('/schedule')}>去维护医生排班</Button>}
        />}
      </div>
    </Card>

    <Card {...moduleLayoutProps('finance-compare', 'finance', 'analytics-wide-card')}>
      <div className="card-header">
        <div><div className="card-title">应收与实收对比</div><span className="card-extra">近 6 个月：按应收单开单月份汇总应收与已收</span></div>
        <Badge tone={monthOutstandingFen ? 'orange' : 'green'}>本月欠费 {formatMoneyFen(monthOutstandingFen)} 元</Badge>
      </div>
      <div className="card-body">
        <div className="analytics-summary-grid finance-month-summary">
          <div className="analytics-summary-item">
            <span>本月应收</span>
            <strong>{formatMoneyFen(monthDueFen)}<small>元</small></strong>
            <em>{monthBills.length} 张应收单</em>
          </div>
          <div className="analytics-summary-item">
            <span>本月实收</span>
            <strong>{formatMoneyFen(monthBillReceivedFen)}<small>元</small></strong>
            <em>本月应收单已收回</em>
          </div>
          <div className="analytics-summary-item">
            <span>本月欠费</span>
            <strong className={monthOutstandingFen ? 'is-red' : ''}>{formatMoneyFen(monthOutstandingFen)}<small>元</small></strong>
            <em>应收 − 已收</em>
          </div>
          <div className="analytics-summary-item">
            <span>本年应收 / 实收</span>
            <strong>{formatMoneyFen(yearDueFen)}<small> / {formatMoneyFen(yearBillReceivedFen)} 元</small></strong>
            <em>本年欠费 {formatMoneyFen(yearOutstandingFen)} 元{previousYearDueFen ? ` · 上年 ${formatMoneyFen(previousYearDueFen)} / ${formatMoneyFen(previousYearReceivedFen)} 元` : ''}</em>
          </div>
        </div>
        {monthlyCompare.some((row) => row.due || row.received) ? (
          <div className="finance-dual-trend">
            <div className="finance-dual-trend-head">
              <div><strong>近 6 个月应收 / 已收走势</strong><span>单位：元 · 已收为各月开单的当前累计收款，不是当月收款流水</span></div>
              <div className="month-legend">
                <span><i className="due" />应收开单</span>
                <span><i className="received" />单据已收</span>
              </div>
            </div>
            <TrendChart
              labels={monthlyCompare.map((row) => row.label)}
              height={272}
              yFormatter={(value) => value >= 10000 ? `${(value / 10000).toFixed(value >= 100000 ? 0 : 1)}万` : `${Math.round(value)}`}
              series={[
                { name: '应收开单', color: '#3f8cff', values: monthlyCompare.map((row) => fenToYuan(row.due)) },
                { name: '单据已收', color: '#12b3a3', values: monthlyCompare.map((row) => fenToYuan(row.received)) },
              ]}
            />
            <div className="finance-month-rates" aria-label="月度开单收缴率">
              {monthlyCompare.map((row) => {
                const rate = row.due ? Math.round(row.received / row.due * 1000) / 10 : null;
                return <div key={row.key}>
                  <span>{row.label}收缴率</span>
                  <strong className={rate !== null && rate < 80 ? 'is-low' : ''}>{rate === null ? '—' : `${rate}%`}</strong>
                  <em>{row.due ? `欠费 ${formatMoneyFen(Math.max(0, row.due - row.received))}` : '无应收单'}</em>
                </div>;
              })}
            </div>
          </div>
        ) : <EmptyState compact title="暂无应收与收款记录" description="建立应收单并在财务分析登记收款后，这里会生成月度对比。" action={<Button size="sm" onClick={() => navigate('/finance')}>去财务登记</Button>} />}
      </div>
    </Card>

    <>
      <Card {...moduleLayoutProps(view === 'finance' ? 'finance-trend' : 'overview-finance-trend', view === 'finance' ? 'finance' : 'overview')}>
        <div className="card-header"><div><div className="card-title">收支趋势</div><span className="card-extra">按实际收付款日期逐日汇总（元）</span></div><Badge tone="green">仅有效流水</Badge></div>
        <div className="card-body">
          {periodFinance.length
            ? <TrendChart
              labels={dayLabels}
              yFormatter={(value) => Math.round(value).toLocaleString('zh-CN')}
              series={[
                { name: '实际收入', color: '#12b3b3', values: dayKeys.map((key) => fenToYuan(incomeByDay.get(key) ?? 0)) },
                { name: '实际支出', color: '#e5484d', values: dayKeys.map((key) => fenToYuan(expenseByDay.get(key) ?? 0)) },
              ]}
            />
            : <EmptyState compact title="当前区间暂无财务流水" description="在“财务分析”登记实际收付款后，这里会生成收入与支出曲线。" action={<Button size="sm" onClick={() => navigate('/finance')}>去登记流水</Button>} />}
        </div>
      </Card>
      <Card {...moduleLayoutProps(view === 'patients' ? 'patient-visit-trend' : 'overview-visit-trend', view === 'patients' ? 'patients' : 'overview')}>
        <div className="card-header"><div><div className="card-title">就诊与建档趋势</div><span className="card-extra">就诊按预约日期，不含取消；建档按创建时间</span></div></div>
        <div className="card-body">
          <TrendChart
            labels={dayLabels}
            series={[
              { name: '就诊人次', color: '#3f8cff', values: dayKeys.map((key) => visitByDay.get(key) ?? 0) },
              { name: '新建档案', color: '#f0a020', values: dayKeys.map((key) => patientByDay.get(key) ?? 0) },
            ]}
          />
        </div>
      </Card>
      <Card {...moduleLayoutProps('finance-income-category', 'finance')}>
        <div className="card-header"><div><div className="card-title">收入构成</div><span className="card-extra">按收入分类，单位：元</span></div></div>
        <div className="card-body">
          {incomeFen > 0
            ? <DonutChart data={incomeCategories} centerValue={formatMoneyFen(incomeFen)} centerLabel="区间收入（元）" valueFormatter={(value) => formatMoneyFen(value)} />
            : <EmptyState compact title="暂无收入流水" description="登记收入后可查看分类占比。" />}
        </div>
      </Card>
      <Card {...moduleLayoutProps('finance-project-category', 'finance')}>
        <div className="card-header"><div><div className="card-title">项目构成</div><span className="card-extra">按应收单中的收费项目分类（元）</span></div></div>
        <div className="card-body">
          {projectCategories.length
            ? <DonutChart data={projectCategories} centerValue={formatMoneyFen(projectCategories.reduce((sum, item) => sum + item.value, 0))} centerLabel="区间应收（元）" valueFormatter={(value) => formatMoneyFen(value)} />
            : <EmptyState compact title="暂无应收项目" description="建立应收单后按治疗项目分类展示。" />}
        </div>
      </Card>
      <Card {...moduleLayoutProps('finance-membership', 'finance')}>
        <div className="card-header">
          <div><div className="card-title">会员构成</div><span className="card-extra">按在册患者的会员状态统计</span></div>
          <Badge tone="green">区间新开 {newMemberships.length} · 续费 {renewalMemberships.length}</Badge>
        </div>
        <div className="card-body">
          {membershipDistribution.length
            ? <DonutChart data={membershipDistribution} centerValue={`${memberCount}`} centerLabel="有效会员（人）" valueFormatter={(value) => `${value} 人`} />
            : <EmptyState compact title="暂无会员数据" description="登记会员卡后展示会员与未开卡患者的构成。" />}
        </div>
      </Card>
      <Card {...moduleLayoutProps('finance-top-projects', 'finance')}>
        <div className="card-header"><div><div className="card-title">高应收项目</div><span className="card-extra">按应收金额排序，取前 7 项</span></div></div>
        <div className="card-body">
          <BarList data={topProjects} valueFormatter={(value) => formatMoneyFen(value)} emptyText="暂无应收项目" />
        </div>
      </Card>
      <Card {...moduleLayoutProps('finance-payment-methods', 'finance')}>
        <div className="card-header"><div><div className="card-title">支付方式</div><span className="card-extra">仅统计收入流水</span></div></div>
        <div className="card-body">
          {incomeFen > 0 && paymentMethods.length
            ? <DonutChart data={paymentMethods} centerValue={`${paymentMethods.length} 种`} centerLabel="支付渠道" valueFormatter={(value) => formatMoneyFen(value)} />
            : <EmptyState compact title="暂无支付方式数据" description="收入流水需要填写支付方式。" />}
        </div>
      </Card>
      <Card {...moduleLayoutProps('finance-expense-category', 'finance')}>
        <div className="card-header"><div><div className="card-title">支出构成</div><span className="card-extra">按支出分类从高到低（元）</span></div></div>
        <div className="card-body">
          <BarList data={expenseCategories} valueFormatter={(value) => formatMoneyFen(value)} emptyText="当前区间暂无支出流水" />
        </div>
      </Card>
      <Card {...moduleLayoutProps('patient-status', 'patients')}>
        <div className="card-header"><div><div className="card-title">就诊状态分布</div><span className="card-extra">含取消，按预约日期统计</span></div></div>
        <div className="card-body">
          <BarList data={statusDistribution} valueFormatter={(value) => `${value} 人次`} emptyText="当前区间暂无预约" />
        </div>
      </Card>
      <Card {...moduleLayoutProps('patient-tags', 'patients')}>
        <div className="card-header"><div><div className="card-title">患者标签分布</div><span className="card-extra">按在册患者的标签计数，取前 6 个</span></div></div>
        <div className="card-body">
          {tagDistribution.length
            ? <DonutChart data={tagDistribution} centerValue={`${tagDistribution.reduce((sum, item) => sum + item.value, 0)}`} centerLabel="标签标记次数" valueFormatter={(value) => `${value} 人`} />
            : <EmptyState compact title="患者尚未打标签" description="在患者档案或“设置 → 标签管理”中维护标签后展示分布。" />}
        </div>
      </Card>
      <Card {...moduleLayoutProps('inventory-alerts', 'patients')}>
        <div className="card-header"><div><div className="card-title">库存预警</div><span className="card-extra">库存 ≤ 预警线的启用耗材</span></div></div>
        <div className="card-body">
          <BarList
            data={lowStockItems.slice(0, 7).map((item) => ({ label: item.name, value: item.stock, color: '#e5484d', hint: `预警线 ${item.lowStockThreshold}` }))}
            valueFormatter={(value) => `剩余 ${value}`}
            emptyText="暂无低于预警线的耗材"
          />
        </div>
      </Card>
    </>

    <>
      <Card {...moduleLayoutProps('inventory-outbound', 'patients')}>
        <div className="card-header"><div><div className="card-title">区间耗材出库</div><span className="card-extra">按实际出库数量汇总；不同单位不合并，也不折算金额</span></div><Badge tone="blue">{operationsInsights.inventory.outCount} 笔</Badge></div>
        <div className="table-wrap">
          <table className="data-table compact-table">
            <thead><tr><th>物资</th><th>单位</th><th className="numeric">出库数量</th></tr></thead>
            <tbody>
              {operationsInsights.inventory.outRows.slice(0, 8).map((row) => <tr key={`${row.itemId}-${row.unit}`}><td>{row.name}</td><td>{row.unit || '—'}</td><td className="numeric">{row.quantity}</td></tr>)}
              {!operationsInsights.inventory.outRows.length && <tr><td colSpan={3} className="cell-secondary">当前区间没有出库流水</td></tr>}
            </tbody>
          </table>
        </div>
      </Card>
      <Card {...moduleLayoutProps('inventory-expiry', 'patients')}>
        <div className="card-header"><div><div className="card-title">批次效期风险</div><span className="card-extra">仅列已过期或进入预警期的有余量批次，按到期日升序</span></div><Badge tone={operationsInsights.inventory.expiredCount ? 'red' : 'orange'}>{operationsInsights.inventory.expiredCount} 已过期</Badge></div>
        <div className="table-wrap">
          <table className="data-table compact-table">
            <thead><tr><th>物资 / 批号</th><th>到期情况</th><th className="numeric">批次余量</th></tr></thead>
            <tbody>
              {operationsInsights.inventory.expiryRows.map((row) => <tr key={row.id}><td><strong>{row.itemName}</strong><div className="cell-secondary">{row.batchNo}</div></td><td className={row.expired ? 'text-red' : 'text-orange'}>{row.expired ? `已过期 ${-row.daysToExpiry} 天` : `${row.daysToExpiry} 天后到期`}<div className="cell-secondary">{row.expiryDate}</div></td><td className="numeric">{row.quantity} {row.unit}</td></tr>)}
              {!operationsInsights.inventory.expiryRows.length && <tr><td colSpan={3} className="cell-secondary">暂无过期或临期批次</td></tr>}
            </tbody>
          </table>
        </div>
      </Card>
    </>

    <>
      <Card {...moduleLayoutProps('quality-clinical', 'quality')}>
        <div className="card-header"><div className="card-title">牙周临床质量汇总</div><Badge tone="green">仅已确认版本</Badge></div>
        <div className="card-body">
          <dl className="definition-list">
            <Definition label="纳入统计检查" value={`${examStats.length} 份`} />
            <Definition label="已检查位点" value={`${totals.examined} 个`} />
            <Definition label="BOP 阳性率" value={totals.bopAssessable ? `${(totals.bopPositive / totals.bopAssessable * 100).toFixed(1)}%` : '不适用（无有效分母）'} />
            <Definition label="PPD ≥4 mm" value={`${totals.attention} 位点`} />
            <Definition label="PPD ≥6 mm" value={`${totals.deep} 位点`} />
            <Definition label="报告版本总数" value={`${versions.length} 个检查版本`} />
          </dl>
          <Button size="sm" style={{ marginTop: 12 }} onClick={() => navigate('/metrics')}>查看完整统计口径</Button>
        </div>
      </Card>
      <Card {...moduleLayoutProps('quality-workload', 'quality')}>
        <div className="card-header"><div className="card-title">医生工作量</div><span className="card-extra">按员工维度，不含绩效</span></div>
        <div className="card-body">
          <BarList
            data={[{
              label: '已完成就诊',
              value: completed.length,
              color: '#12b3b3',
            }, {
              label: '牙周检查',
              value: rangeExams.length,
              color: '#3f8cff',
            }, {
              label: '已发布报告',
              value: publishedReports.length,
              color: '#5bbf6a',
            }]}
            valueFormatter={(value) => `${value} 份/人次`}
          />
        </div>
      </Card>
    </>

    <Card {...moduleLayoutProps('quality-performance', 'quality')}>
      <div className="card-header">
        <div><div className="card-title">本月绩效</div><span className="card-extra">自然月 {monthKey}；应收按开单医生归集，欠费 = 应收 − 已收；不计算提成与奖金</span></div>
        <Badge tone="blue">本月应收 {formatMoneyFen(monthDueFen)} 元</Badge>
      </div>
      <div className="table-wrap">
        <table className="data-table">
          <thead>
            <tr>
              <th>员工</th><th>角色</th><th className="numeric">本月接诊</th><th className="numeric">已完成</th>
              <th className="numeric">牙周检查</th><th className="numeric">本月应收（元）</th><th className="numeric">本月实收（元）</th>
              <th className="numeric">欠费（元）</th><th className="numeric">收缴率</th><th className="numeric">收款笔数</th>
            </tr>
          </thead>
          <tbody>
            {performanceRows.map((row) => (
              <tr key={row.user.id}>
                <td><strong>{row.user.name}</strong><div className="cell-secondary">{row.user.title}</div></td>
                <td>{ROLE_LABELS[row.user.role]}</td>
                <td className="numeric">{row.visits}</td>
                <td className="numeric">{row.completedVisits}</td>
                <td className="numeric">{row.examCount}</td>
                <td className="numeric">{formatMoneyFen(row.due)}</td>
                <td className="numeric">{formatMoneyFen(row.received)}</td>
                <td className={`numeric${row.outstanding ? ' text-orange' : ''}`}>{formatMoneyFen(row.outstanding)}</td>
                <td className="numeric">{row.rate === null ? '—' : `${row.rate}%`}</td>
                <td className="numeric">{row.receivedCount}</td>
              </tr>
            ))}
            {!performanceRows.length && <tr><td colSpan={10} className="cell-secondary">暂无员工数据</td></tr>}
          </tbody>
        </table>
      </div>
    </Card>
    </>
    </AnalyticsGridCanvas>}
  </div>;
}

function Metric({ label, value, unit, hint }: { label: string; value: React.ReactNode; unit: string; hint: string }) {
  return <div className="metric"><div className="metric-label">{label}</div><div className="metric-value">{value}<small>{unit}</small></div><div className="metric-hint">{hint}</div></div>;
}
function Definition({ label, value }: { label: string; value: React.ReactNode }) {
  return <div className="definition-row"><dt>{label}</dt><dd>{value}</dd></div>;
}

export function MetricsPage() {
  const navigate = useNavigate();
  const items = [
    ['牙椅使用率', '采用排班工位口径：按预约本地日期和医生出诊时段，逐分钟计算开放工位与有效预约占用。每名医生同一时段最多一个工位，同医生重叠预约合并；牙椅数量是同时开放上限，未维护时暂按出诊医生数并提示。取消、软删除预约不计；未设置排班的日期不进入分母，因此不是全店自然日利用率。超出当前可开放工位的预约时长（如无排班日出诊、排班外加号或并行超限）列入“未计入占用”，不会推高使用率。该指标反映排期饱和度，不等于患者实际接诊时长或具体椅位周转率；椅位文本字段不完整时不做分椅排名。'],
    ['预约完成率与到院率', '按预约 scheduledAt 的本地日期归日，排除软删除；取消不计入有效预约。只有预约开始时间加预计时长不晚于当前时刻的记录才进入“应诊已结束”分母，未来预约和尚未到预计结束时间的接诊不提前算作未完成。完成率=当前状态 COMPLETED÷应诊记录；到院率=当前状态 ARRIVED、IN_PROGRESS 或 COMPLETED÷应诊记录。历史未完成不等于爽约，当前系统没有 NO_SHOW 状态，不能据此生成爽约率。'],
    ['技加工交付与返工', '区间建单/完成分别按 createdAt、completedAt 归日，排除取消和删除单。准时完成率=约定 expectedAt 不早于实际完成日期的已完成单÷同时具备完成时间和约定交期的已完成单；缺交期或完成时间不进入分母。逾期=当前仍在制且 expectedAt 早于今天。返工次数统计区间内未删除的 REWORK 进度事件，返工单数按 orderId 去重；建单时返工标记不会重复计为一次区间事件。'],
    ['库存消耗与效期', '出库/报损按区间内未删除的 OUT/SCRAP 流水笔数统计；物资数量按 itemId 和单位分别汇总，不同单位不相加，也不根据参考价虚构库存成本。效期只统计 ACTIVE、数量大于 0 且登记 expiryDate 的批次：到期日早于今天为已过期；今天至物资预警天数内为临期，未维护预警天数按 90 天。批次数量不是物资总库存，也不代表批次金额。'],
    ['就诊人次', '按就诊 scheduledAt 的本地日期落在统计区间，排除软删除和 CANCELLED；同一患者多次就诊分别计数。预约与完成分开列示，不能当作实际到院人数。'],
    ['新增建档人数', '按患者 createdAt 统计；演示患者、合并档案与软删除数据需在正式运营前清理。'],
    ['牙周检查份数', '按 examinedAt 统计，排除 VOID；草稿、待确认和已确认分别计数。临床质量比率只读取 confirmedVersionId 指向的版本。'],
    ['位点完成率', '已检查位点数 ÷（纳入且非缺失的牙数 × 6）。缺失、未纳入牙位不进入分母；NOT_EXAMINED 与 UNABLE 都不算已检查。'],
    ['BOP 阳性率', 'BOP=YES 的位点数 ÷ BOP 为 YES 或 NO 的已检查位点数。NOT_ASSESSED 不进入分母；不能将未评估默认成 NO。'],
    ['PPD 均值 / 中位数 / P90', '仅对 status=EXAMINED 且存在有效 PPD 的位点计算，单位 mm；种植体是否纳入临床研究口径应由门诊另行规定，当前全部纳入并单独标记。'],
    ['PPD 分布', '1–3、4–5、≥6 mm 三档，分母为有有效 PPD 的位点数，不是全部预计位点。≥4 mm 仅为复查提示，不用于自动诊断牙周炎。'],
    ['CAL', 'CEJ 参照：CAL=PPD+龈缘位置，龈缘退缩为正、增生为负。非 CEJ 或参照不明时不自动计算；直接 CAL 只有明确标记 DIRECT 才使用。'],
    ['复查改善 / 稳定 / 加深', '仅对同一患者、同一 FDI 牙位、同一位点、两侧均 EXAMINED 且有 PPD 的记录计算。|ΔPPD|≤稳定阈值（默认 1 mm）为稳定，负值为改善，正值为加深。牙位对象变化、缺失、未检查均为不可比较。该结果为描述性变化，不代表疗效归因。'],
    ['BOP 转归', '新增=基线 NO、本次 YES；持续=YES/YES；消退=YES/NO；未评估或缺失为不可比较。'],
    ['随访完成率', '统计计划到期日在区间内且未取消的任务；DONE ÷（DONE+PENDING，含到期未完成）。逾期是界面按当前日期生成的派生状态，不覆盖原 PENDING。'],
    ['报告发布数', '按 publishedAt 统计 PUBLISHED 报告；撤回、草稿和已签署未发布不计数。修订版重新发布后按新的发布时间进入统计。'],
    ['财务实际收入 / 支出', '在“财务分析”逐笔登记，按 occurredAt（实际收付款业务日期）落入区间，且仅统计 ACTIVE 流水；已作废记录保留但不计金额。金额以整数分存储，避免浮点累加误差。'],
    ['运营支出与患者退款', '“运营支出”页只统计诊所自身经营开支，即 type=EXPENSE 且 category≠REFUND 的 ACTIVE 流水；不会仅凭 patientId 排除历史加工、采购等成本。患者退款属于患者往来，仍完整保留在财务分析、财务净现金流和收支流水中，不计入运营支出页的汇总、趋势、分类和导出。'],
    ['财务净现金流与分类', '净现金流=有效实际收入−有效实际支出，不等于会计净利润。收入/支出构成、支付方式和环比均基于同一日期区间；上一周期为紧邻当前区间、天数相同的上一段日期。'],
    ['现金流量表映射', '销售医疗服务、检查、洁牙、药品/耗材等收入及其他经营收入计入经营活动；材料、加工、薪酬、房租、退款及其他支出计入经营活动。现有“设备 / 维修”分类无法拆分设备购置与日常维修，暂列投资活动并单独提示。筹资活动、现金及现金等价物净增加额因缺少借款、投资、分红和期初期末账户余额而待核算；本机收支净现金流仅作补充，不等同现金净增加额。'],
    ['应收账龄与逾期', '应收账款余额=截至今天未作废应收单的 totalFen−receivedFen，不扣坏账准备；账龄按开单日至今天数分为 0–30、31–60、61–90、91–180、181 天以上。逾期按 dueDate 早于今天且仍有未收余额判断，无到期日不判逾期；逾期率=逾期余额÷应收余额。无有效应收单与有单但余额为 0 分别展示，前者不直接认定为 0 元。'],
    ['区间开单收缴率', '仅统计开单日落在所选区间的有效应收单；已收金额取这些单据的当前 receivedFen 快照，包含后续日期登记的回款。因此它不是区间内实际收款发生额，也不与现金流量表销售收现相等。'],
    ['资产负债分析边界', '资产负债表仅“应收账款”可由业务单据核实；货币资金、坏账准备、预付、存货成本、固定资产原值与折旧、应付加工费、合同负债、薪酬、税费、借款、实收资本和未分配利润均缺账簿余额。未知科目显示“待核算”，不生成资产总计、负债权益合计或虚假的平衡数。'],
    ['应收与实收', '应收取未作废应收单的应收金额，按 issuedAt 开单日期落入区间；运营概览及区间开单分析中的“已收/实收”取这些应收单的 receivedFen 当前快照，欠费为同一张应收单的应收与已收差额；财务实际收款另按 ACTIVE 流水的 occurredAt 统计。跨月分期与后续回款会使不同口径不一致，属于正常现象。'],
    ['年度营业额与营业趋势', '年度营业额=所选自然年内开具且未作废的应收单 totalFen 合计，按 issuedAt 归月，属于应收开单口径，不是会计营业收入，也不是实际收款。图中“应收未收”为这些年度开单的当前未收快照；“实际收款/支出/净现金流”按 ACTIVE 财务流水的 occurredAt 归月。后续月份回款不回改历史月份的已收快照，因此月度未收不能当作该月月末应收余额。'],
    ['年度就诊与会员', '年度统计仅纳入开单、实际收支、就诊 scheduledAt 或会员 startDate 不晚于今天的记录，并按对应日期归月；排除 CANCELLED/VOID。年度就诊初诊、复诊、急诊、牙周复查分别堆叠，它是截至今天的预约/就诊记录人次，不等于实际到院人数。会员新开、续费及会员费按 startDate 归月并排除已取消卡；当前有效会员另按今天判断。存款余额与净利润缺账簿数据，始终标为待核算。'],
    ['疾病诊断原文统计', '仅统计年度内状态 COMPLETED 的就诊病历，按 diagnosis 原文以换行、中文/英文分号拆分并去除常见序号；同一病历内完全相同的条目只计一次。不同写法、别名和标点未做标准化归一，因此它是“诊断原文条目频次”，不是标准疾病谱、患病人数或诊断正确率；无诊断的已完成就诊不计入条目数。'],
    ['项目构成', '按应收单中的收费项目逐项汇总，分类沿用开单时选择的项目分类；作废应收单与作废流水不进入统计。年度项目表按项目名称+分类合并数量和应收金额，展示前 8 项；占比为该项目应收金额÷年度全部项目应收金额。'],
    ['会员构成与储值积分', '有效会员按当前日期与会员卡起止日期判断，待生效卡单独标识；曾开卡已过期按过期会员卡统计；新开与续费按开始日期所在区间统计。“会员费/开卡费”取会员卡登记的费额，未勾选已收款时不生成现金流水，因此不等同实际收现。储值充值计实际资金流入但不计治疗收入、医生业绩或再消费；余额与积分结算计应收核销但不计现金流量，冲正时整批恢复欠费并退回余额/积分。会员账户余额是患者预收负债，不是诊所银行存款。'],
    ['本月绩效', '按医生归集本月预约（不含取消）与已完成就诊，应收和实收按应收单归属医生统计；仅用于内部回顾，不计算提成、奖金、税费或利润。'],
    ['当前不支持', '完整会计资产负债表、现金及现金等价物净增加额、银行账户实际余额与对账、应付未付、库存耗材成本分摊、固定资产折旧、税费与会计利润。会员储值余额可在会员中心按患者及流水核对，但不等于已完成会计负债确认；缺少可信业务单据或科目余额时不计算，也不以演示值替代。'],
  ];
  return <>
    <PageHeader title="指标与口径" description="统计必须能追溯到原始记录；分母为空时显示“不适用”，而不是 0%。" actions={<Button icon={<Database size={15} />} onClick={() => navigate('/data')}>数据质量与备份</Button>} />
    <div className="metrics-doc">{items.map(([title, description], index) => <Card key={title} className="metric-doc-row"><div className="metric-doc-index">{String(index + 1).padStart(2, '0')}</div><div><h3>{title}</h3><p>{description}</p></div></Card>)}</div>
    <Notice tone="orange"><TrendingUp size={16} />运营指标仅用于门诊内部质量管理，不应直接作为医生诊断质量评价或绩效提成的唯一依据。</Notice>
  </>;
}

export function AnalyticsIcon() { return <BarChart3 size={16} />; }
export function AnalyticsDate() { return formatDate(todayLocal()); }
