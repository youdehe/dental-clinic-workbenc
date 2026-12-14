import React, { useMemo, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { useNavigate } from 'react-router-dom';
import dayjs from 'dayjs';
import {
  BarChart3, ChevronDown, ChevronUp, Download, Info, Search, X,
} from 'lucide-react';
import { db } from '@/data/db';
import { ROLE_LABELS } from '@/domain/labels';
import { useSession } from '@/services/session';
import { formatMoneyFen } from '@/services/financeService';
import { buildPerformance, periodRange, type PerfPeriod } from '@/services/performanceService';
import {
  buildFinancePerformance, filterPerformanceDetails, sumPerformanceRows,
  type FinancePerformanceRow, type PerformanceBasis, type PerformanceTeam,
} from '@/services/financePerformanceService';
import { downloadBlob, todayLocal } from '@/services/id';
import { recordAudit } from '@/services/audit';
import { Badge, Button, Card, EmptyState, Notice, useToast } from '@/components/ui';
import { DateTimePicker } from '@/components/DateTimePicker';

const TEAMS: Array<{ id: PerformanceTeam; label: string }> = [
  { id: 'doctors', label: '全部医生绩效' },
  { id: 'consultants', label: '全部咨询师绩效' },
  { id: 'assistants', label: '全部助理绩效' },
  { id: 'nurses', label: '全部护士绩效' },
  { id: 'personal', label: '员工个人绩效' },
];

const PERIODS: Array<{ id: PerfPeriod; label: string }> = [
  { id: 'week', label: '本周' },
  { id: 'month', label: '本月' },
  { id: 'year', label: '今年' },
];

const PAGE_LIMIT = 100;

function validDateRange(from: string, to: string) {
  return /^\d{4}-\d{2}-\d{2}$/.test(from) && /^\d{4}-\d{2}-\d{2}$/.test(to)
    && dayjs(from).isValid() && dayjs(to).isValid() && from <= to;
}

export function PerformancePage() {
  const navigate = useNavigate();
  const { currentUser } = useSession();
  const { toast } = useToast();
  const [team, setTeam] = useState<PerformanceTeam>('doctors');
  const [basis, setBasis] = useState<PerformanceBasis>('bills');
  const [from, setFrom] = useState(() => periodRange('month').from);
  const [to, setTo] = useState(todayLocal());
  const [period, setPeriod] = useState<PerfPeriod>('month');
  const [employeeId, setEmployeeId] = useState(currentUser?.id ?? '');
  const [selectedRow, setSelectedRow] = useState<FinancePerformanceRow | null>(null);
  const detailCardRef = React.useRef<HTMLDivElement>(null);
  const [showChart, setShowChart] = useState(false);
  const [showWorkload, setShowWorkload] = useState(false);
  const [patientKeyword, setPatientKeyword] = useState('');
  const [projectKeyword, setProjectKeyword] = useState('');
  const [chargeType, setChargeType] = useState('ALL');
  const [transactionNo, setTransactionNo] = useState('');
  const [doctorFilter, setDoctorFilter] = useState('');
  const [showAllDetails, setShowAllDetails] = useState(false);

  const users = useLiveQuery(() => db.users.toArray(), [], []) ?? [];
  const patients = useLiveQuery(() => db.patients.toArray(), [], []) ?? [];
  const receivables = useLiveQuery(() => db.receivables.toArray(), [], []) ?? [];
  const transactions = useLiveQuery(() => db.financeTransactions.toArray(), [], []) ?? [];
  const consultations = useLiveQuery(() => db.consultations.toArray(), [], []) ?? [];
  const encounters = useLiveQuery(() => db.encounters.toArray(), [], []) ?? [];
  const exams = useLiveQuery(() => db.exams.toArray(), [], []) ?? [];
  const reports = useLiveQuery(() => db.reports.toArray(), [], []) ?? [];
  const followUps = useLiveQuery(() => db.followUps.toArray(), [], []) ?? [];
  const assets = useLiveQuery(() => db.assets.toArray(), [], []) ?? [];
  const labEvents = useLiveQuery(() => db.labProgressEvents.toArray(), [], []) ?? [];
  const audits = useLiveQuery(() => db.auditEvents.toArray(), [], []) ?? [];

  const rangeValid = validDateRange(from, to);
  const finance = useMemo(() => buildFinancePerformance(
    { users, patients, receivables, transactions, consultations },
    rangeValid ? from : '0000-01-01',
    rangeValid ? to : '9999-12-31',
    basis,
  ), [users, patients, receivables, transactions, consultations, from, to, basis, rangeValid]);

  const workloadPeriod = period;
  const workload = useMemo(() => buildPerformance(
    { users, encounters, patients, exams, reports, followUps, assets, labEvents, finance: transactions, audits },
    workloadPeriod,
  ), [users, encounters, patients, exams, reports, followUps, assets, labEvents, transactions, audits, workloadPeriod]);

  const currentEmployeeId = team === 'personal' ? employeeId : '';
  const summaryRows = basis === 'categories'
    ? finance.categories.filter((row) => row.receivableFen !== 0 || row.receivedFen !== 0 || row.outstandingFen !== 0 || row.discountFen !== 0)
    : team === 'personal'
      ? finance.employees.filter((row) => row.userId === currentEmployeeId)
      : finance.rows[team];
  const total = sumPerformanceRows(summaryRows);
  const showUnassigned = basis === 'bills' && team === 'doctors' && finance.unassigned.receivedFen !== 0;
  if (showUnassigned) total.receivedFen += finance.unassigned.receivedFen;
  const chargeTypes = [...new Set(finance.details.map((row) => row.chargeType))];

  const filteredDetails = useMemo(() => filterPerformanceDetails(finance.details, {
    team: basis === 'categories' ? undefined : team,
    userId: basis === 'categories' ? undefined : selectedRow && basis === 'bills' && selectedRow.role !== 'CATEGORY' && selectedRow.userId !== UNASSIGNED
      ? selectedRow.userId
      : currentEmployeeId || undefined,
    patientKeyword,
    projectKeyword,
    chargeType,
    transactionNo,
    doctorId: doctorFilter || undefined,
  }), [finance.details, basis, team, selectedRow, currentEmployeeId, patientKeyword, projectKeyword, chargeType, transactionNo, doctorFilter]);

  const visibleDetails = showAllDetails ? filteredDetails : filteredDetails.slice(0, PAGE_LIMIT);
  const detailTotal = sumPerformanceRows(filteredDetails.map((row) => ({
    ...emptyTotalRow,
    receivedFen: row.amountFen,
    detailCount: 1,
  })));
  const chartRows = [...summaryRows].sort((a, b) => b.receivedFen - a.receivedFen).slice(0, 10);
  const maxReceived = Math.max(1, ...chartRows.map((row) => Math.abs(row.receivedFen)));

  const changePeriod = (next: PerfPeriod) => {
    const range = periodRange(next);
    setPeriod(next);
    setFrom(range.from);
    setTo(todayLocal());
  };

  const resetFilters = () => {
    setPatientKeyword(''); setProjectKeyword(''); setChargeType('ALL');
    setTransactionNo(''); setDoctorFilter(''); setSelectedRow(null); setShowAllDetails(false);
  };

  const selectTeam = (next: PerformanceTeam) => {
    setTeam(next);
    setSelectedRow(null);
    if (next === 'personal' && !employeeId) setEmployeeId(currentUser?.id ?? users.find((user) => user.active)?.id ?? '');
  };

  const exportCsv = async () => {
    if (!currentUser || !rangeValid || !filteredDetails.length) return;
    const headers = ['患者姓名', '病历号', '手机号', '收费类型', '收费单号', '收费日期', '医生', '项目名称', '项目分类', '已收/已退净额（元）'];
    const rows = filteredDetails.map((row) => [
      row.patientName, row.chartNo, row.patientPhone, row.chargeType, row.transactionNo,
      row.occurredAt, row.doctorName, row.itemName, row.category, (row.amountFen / 100).toFixed(2),
    ]);
    const csv = `\uFEFF${[headers, ...rows].map((row) => row.map(csvCell).join(',')).join('\r\n')}`;
    downloadBlob(new Blob([csv], { type: 'text/csv;charset=utf-8' }), `绩效实收明细_${from}_${to}.csv`);
    await recordAudit({
      actorId: currentUser.id, action: 'EXPORT', entityType: 'FinanceTransaction', entityId: `${from}/${to}`,
      summary: `导岀绩效实收明细：${filteredDetails.length} 条项目明细，区间 ${from} 至 ${to}`,
      after: { count: filteredDetails.length, team, basis, from, to },
    });
    toast(`已导出 ${filteredDetails.length} 条实收项目明细`);
  };

  return <div className="performance-page finance-performance-page">
    <div className="perf-team-tabs" role="tablist" aria-label="绩效角色">
      {TEAMS.map((item) => <button
        key={item.id} type="button" role="tab" aria-selected={team === item.id}
        className={team === item.id ? 'active' : ''} onClick={() => selectTeam(item.id)}
      >{item.label}</button>)}
    </div>

    <Card className="perf-summary-card">
      <div className="perf-toolbar">
        <div className="perf-basis-switch">
          <button type="button" className={basis === 'bills' ? 'active' : ''} onClick={() => { setBasis('bills'); setSelectedRow(null); }}>按处置账单统计</button>
          <button type="button" className={basis === 'categories' ? 'active' : ''} onClick={() => { setBasis('categories'); setSelectedRow(null); }}>按收费大类统计</button>
        </div>
        <div className="perf-date-tools">
          {team === 'personal' && <select className="select perf-employee-select" aria-label="选择员工" value={employeeId} onChange={(event) => { setEmployeeId(event.target.value); setSelectedRow(null); }}>
            <option value="">请选择员工</option>
            {finance.employees.map((row) => <option key={row.userId} value={row.userId}>{row.userName}</option>)}
          </select>}
          <div className="perf-period">{PERIODS.map((item) => <button key={item.id} type="button" className={period === item.id ? 'active' : ''} onClick={() => changePeriod(item.id)}>{item.label}</button>)}</div>
          <label>收费日期区间：</label>
          <DateTimePicker className="input perf-date-input" trigger="input" aria-label="收费开始日期" value={from} max={to || undefined} onChange={(next) => { setFrom(next); setPeriod('month'); }} />
          <span className="perf-date-arrow">→</span>
          <DateTimePicker className="input perf-date-input" trigger="input" aria-label="收费结束日期" value={to} min={from || undefined} onChange={(next) => { setTo(next); setPeriod('month'); }} />
          <Button variant="link" size="sm" icon={<BarChart3 size={14} />} onClick={() => setShowChart((value) => !value)}>
            {showChart ? '收起图表' : '展开图表'}{showChart ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
          </Button>
        </div>
      </div>

      {!rangeValid && <Notice tone="orange">请检查日期区间：开始日期不能晚于结束日期。</Notice>}
      <div className="perf-scope-note">
        <Info size={13} />
        <span>应收、减免、欠费按开单日期；实收按实际收款日期，退款以负数计入。护士按项目护士、咨询按收款前最近咨询记录参考归属；各角色金额是不同绩效口径，不能跨角色相加。</span>
      </div>

      {showChart && <div className="perf-chart-panel">
        <div className="perf-chart-title">{basis === 'categories' ? '收费大类' : team === 'personal' ? '员工实收' : '员工实收对比'} <span>单位：元</span></div>
        {chartRows.length ? chartRows.map((row) => <div className="perf-chart-row" key={row.userId}>
          <span title={row.userName}>{row.userName}</span>
          <div><i style={{ width: `${Math.max(1, Math.abs(row.receivedFen) / maxReceived * 100)}%` }} /></div>
          <strong>{formatMoneyFen(row.receivedFen, true)}</strong>
        </div>) : <EmptyState compact title="当前区间暂无可展示数据" />}
      </div>}

      <div className="table-wrap perf-summary-wrap">
        <table className="data-table perf-summary-table">
          <thead><tr>
            <th>序号</th><th>{basis === 'categories' ? '收费大类' : team === 'personal' ? '员工' : '医生'}</th>
            <th className="numeric">应收金额</th><th className="numeric">减免金额</th><th className="numeric">实收金额</th><th className="numeric">欠费金额</th><th>操作</th>
          </tr></thead>
          <tbody>
            {summaryRows.map((row, index) => <tr key={row.userId} className={selectedRow?.userId === row.userId ? 'is-selected' : ''}>
              <td className="perf-index">{index + 1}</td>
              <td><strong>{row.userName}</strong>{basis === 'bills' && <div className="cell-secondary">{row.title || ROLE_LABELS[row.role as keyof typeof ROLE_LABELS] || '员工'}</div>}</td>
              <td className="numeric">{formatMoneyFen(row.receivableFen, true)}</td>
              <td className="numeric">{formatMoneyFen(row.discountFen, true)}</td>
              <td className={`numeric perf-received${row.receivedFen < 0 ? ' is-negative' : ''}`}>{row.receivedFen > 0 ? '+' : ''}{formatMoneyFen(row.receivedFen, true)}</td>
              <td className={`numeric${row.outstandingFen > 0 ? ' text-orange' : ''}`}>{formatMoneyFen(row.outstandingFen, true)}</td>
              <td>{basis === 'bills' && row.userId !== UNASSIGNED && <Button size="sm" variant={selectedRow?.userId === row.userId ? 'primary' : 'secondary'} onClick={() => {
                setSelectedRow((current) => current?.userId === row.userId ? null : row);
                setShowAllDetails(false);
                requestAnimationFrame(() => detailCardRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
              }}>{selectedRow?.userId === row.userId ? '查看全部' : '详情'}</Button>}</td>
            </tr>)}
            {showUnassigned && <tr className="perf-unassigned-row">
              <td>—</td><td><strong>未归属医生</strong><div className="cell-secondary">旧流水缺少有效收费单或医生信息</div></td>
              <td className="numeric">—</td><td className="numeric">—</td><td className="numeric">{formatMoneyFen(finance.unassigned.receivedFen, true)}</td><td className="numeric">—</td><td />
            </tr>}
            {!summaryRows.length && <tr><td colSpan={7}><EmptyState compact icon={<BarChart3 size={25} />} title={team === 'personal' ? '请选择员工' : '当前角色暂无可统计员工'} description="可在“设置 → 人事管理”维护员工角色与职称；咨询师、护士按职称识别。" /></td></tr>}
          </tbody>
          {!!summaryRows.length && <tfoot><tr>
            <td colSpan={2}>合计</td>
            <td className="numeric">{formatMoneyFen(total.receivableFen, true)}</td>
            <td className="numeric">{formatMoneyFen(total.discountFen, true)}</td>
            <td className="numeric">{formatMoneyFen(total.receivedFen, true)}</td>
            <td className="numeric">{formatMoneyFen(total.outstandingFen, true)}</td><td />
          </tr></tfoot>}
        </table>
      </div>
    </Card>

    <div ref={detailCardRef} className="perf-detail-anchor">
    <Card className="perf-detail-card">
      <div className="perf-detail-heading">
        <div><h2>实收明细</h2><span>{selectedRow ? `当前查看：${selectedRow.userName}` : '按实际收付款日期与当前筛选条件统计'}</span></div>
        <Button icon={<Download size={14} />} size="sm" onClick={() => void exportCsv()} disabled={!filteredDetails.length || !rangeValid}>导出</Button>
      </div>
      <div className="perf-filters">
        <label>患者姓名：<input className="input" value={patientKeyword} onChange={(event) => setPatientKeyword(event.target.value)} placeholder="姓名/病历号/手机号" /></label>
        <label>项目名称：<input className="input" list="perf-project-options" value={projectKeyword} onChange={(event) => setProjectKeyword(event.target.value)} placeholder="请输入项目名称或分类" /></label>
        <datalist id="perf-project-options">{[...new Set(finance.details.map((row) => row.itemName))].slice(0, 100).map((name) => <option key={name} value={name} />)}</datalist>
        <label>收费类型：<select className="select" value={chargeType} onChange={(event) => setChargeType(event.target.value)}><option value="ALL">全部类型</option>{chargeTypes.map((item) => <option key={item} value={item}>{item}</option>)}</select></label>
        <label>收费单号：<input className="input" value={transactionNo} onChange={(event) => setTransactionNo(event.target.value)} placeholder="请输入单号" /></label>
        <label>医生：<select className="select" value={doctorFilter} onChange={(event) => setDoctorFilter(event.target.value)}><option value="">全部医生</option>{finance.rows.doctors.map((row) => <option key={row.userId} value={row.userId}>{row.userName}</option>)}</select></label>
        <Button variant="primary" icon={<Search size={14} />} onClick={() => setShowAllDetails(true)}>查询</Button>
        <Button variant="secondary" icon={<X size={14} />} onClick={resetFilters}>重置</Button>
      </div>

      <div className="table-wrap perf-detail-wrap">
        <table className="data-table perf-detail-table">
          <thead><tr>
            <th>患者姓名</th><th>病历号</th><th>收费类型</th><th>收费单号</th><th>收费日期</th><th>医生</th><th>项目名称</th><th className="numeric">已收/已退金额</th>
          </tr></thead>
          <tbody>
            {visibleDetails.map((row) => <tr key={row.id}>
              <td><strong>{row.patientName}</strong>{row.patientPhone && <div className="cell-secondary">{row.patientPhone}</div>}</td>
              <td className="perf-chart-no">{row.chartNo || '—'}</td>
              <td><Badge tone={row.amountFen < 0 ? 'red' : row.chargeType === '收欠费' ? 'blue' : 'gray'}>{row.chargeType}</Badge></td>
              <td className="perf-bill-no">{row.transactionNo}</td>
              <td className="perf-date-cell">{row.occurredAt}</td>
              <td>{row.doctorName}</td>
              <td>{row.itemName}<div className="cell-secondary">{row.category}</div></td>
              <td className={`numeric${row.amountFen < 0 ? ' text-red' : ' perf-received'}`}>{row.amountFen > 0 ? '+' : ''}{formatMoneyFen(row.amountFen, true)}</td>
            </tr>)}
            {!visibleDetails.length && <tr><td colSpan={8}><EmptyState compact title="没有符合条件的实收明细" description="可调整患者、项目、收费类型、单号或医生筛选。" /></td></tr>}
          </tbody>
          {!!filteredDetails.length && <tfoot><tr><td colSpan={7}>当前筛选净额合计（{filteredDetails.length} 条项目明细）</td><td className="numeric">{formatMoneyFen(detailTotal.receivedFen, true)}</td></tr></tfoot>}
        </table>
      </div>
      <div className="perf-detail-footer">
        <span>显示 {visibleDetails.length} / {filteredDetails.length} 条；一笔收款按项目拆分，导出包含全部筛选结果。</span>
        {filteredDetails.length > PAGE_LIMIT && <Button variant="link" size="sm" onClick={() => setShowAllDetails((value) => !value)}>{showAllDetails ? '收起明细' : `查看全部 ${filteredDetails.length} 条`}</Button>}
      </div>
    </Card>
    </div>

    <Card className="perf-workload-card">
      <button type="button" className="perf-workload-toggle" onClick={() => setShowWorkload((value) => !value)}>
        <span><strong>工作量记录</strong><small>接诊、检查、报告等非金额绩效；保留原统计口径</small></span>
        {showWorkload ? <ChevronUp size={17} /> : <ChevronDown size={17} />}
      </button>
      {showWorkload && <div className="perf-workload-content">
        <Notice tone="gray">就诊按预约日期且不含取消；检查按检查日期；报告按发布时间。此处不计算提成与奖金。</Notice>
        <div className="perf-workload-grid">
          <WorkloadTable title="医生工作量" rows={workload.doctors} columns={[
            ['接诊', (row) => row.encounters], ['完成', (row) => row.completed], ['初诊', (row) => row.newVisits], ['牙周检查', (row) => row.exams], ['报告', (row) => row.reports],
          ]} onOpenMetrics={() => navigate('/metrics')} />
          <WorkloadTable title="护士 / 助理工作量" rows={workload.nurses} columns={[
            ['检查录入', (row) => row.exams], ['随访完成', (row) => row.followUpsDone], ['影像上传', (row) => row.assets], ['技加工推进', (row) => row.labEvents],
          ]} />
          <WorkloadTable title="运营工作量" rows={workload.operators} columns={[
            ['收款笔数', (row) => row.financeCount], ['新建档案', (row) => row.patientsCreated], ['操作留痕', (row) => row.auditCount],
          ]} />
        </div>
      </div>}
    </Card>

  </div>;
}

const UNASSIGNED = '__unassigned__';
const emptyTotalRow = {
  receivableFen: 0, discountFen: 0, receivedFen: 0, outstandingFen: 0,
};

function csvCell(value: unknown) {
  let text = value == null ? '' : String(value);
  if (/^[=+\-@]/.test(text)) text = `'${text}`;
  return `"${text.replaceAll('"', '""')}"`;
}

function WorkloadTable({ title, rows, columns, onOpenMetrics }: {
  title: string;
  rows: ReturnType<typeof buildPerformance>['doctors'];
  columns: Array<[string, (row: ReturnType<typeof buildPerformance>['doctors'][number]) => number]>;
  onOpenMetrics?: () => void;
}) {
  return <div className="perf-workload-table">
    <div className="card-header"><div className="card-title">{title}</div>{onOpenMetrics && <Button variant="link" size="sm" onClick={onOpenMetrics}>完整口径</Button>}</div>
    {rows.length ? <div className="table-wrap"><table className="data-table">
      <thead><tr><th>员工</th>{columns.map(([label]) => <th key={label} className="numeric">{label}</th>)}</tr></thead>
      <tbody>{rows.map((row) => <tr key={row.user.id}><td>{row.user.name}<div className="cell-secondary">{ROLE_LABELS[row.user.role]}</div></td>{columns.map(([label, value]) => <td key={label} className="numeric">{value(row)}</td>)}</tr>)}</tbody>
    </table></div> : <EmptyState compact title="暂无工作量记录" />}
  </div>;
}
