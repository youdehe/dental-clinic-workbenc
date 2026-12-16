import { useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  AlertTriangle, ArrowRight, CalendarCheck, CheckCircle2, ClipboardCheck, Download,
  FilePlus2, FileUp, FlaskConical, Plus, Printer, ShieldCheck, Thermometer,
} from 'lucide-react';
import { db } from '@/data/db';
import {
  CYCLE_RESULT_LABELS,
  DISINFECTION_DEVICE_LABELS,
  DISINFECTION_METHOD_LABELS,
  MONITORING_TYPE_LABELS,
  RELEASE_STATUS_LABELS,
  cycleTone,
  monitoringTone,
  releaseTone,
  type DisinfectionCycle,
  type DisinfectionDevice,
  type DisinfectionMonitoring,
  type DisinfectionReport,
} from '@/domain/disinfection';
import { useSession } from '@/services/session';
import { formatDate, todayLocal } from '@/services/id';
import {
  buildDisinfectionSummary, exportReportAudit, filterCyclesByPeriod, filterMonitoringByPeriod,
  generateReport, isOpenException, reportHtml, validateReportPeriod, type ReportPeriod,
} from '@/services/disinfectionService';
import { Badge, Button, Card, EmptyState, Field, Metric, Modal, Notice, PageHeader, TableEmpty, useToast } from '@/components/ui';
import { DateTimePicker } from '@/components/DateTimePicker';
import {
  CycleDetailModal, CycleFormModal, DeviceFormModal, MonitoringFormModal, monitoringResultBadge,
} from '@/components/DisinfectionForms';
import { PacksView } from '@/components/DisinfectionPackPanels';
import { DeviceImportModal } from '@/components/DisinfectionDeviceImportModal';
import { AppendAttachments, AttachmentIconButton, AttachmentList } from '@/components/DisinfectionAttachments';
import { appendMonitoringAttachments } from '@/services/disinfectionAttachmentService';
import { downloadBlob } from '@/services/id';

type DisinfectionView = 'overview' | 'records' | 'monitoring' | 'packs' | 'reports';
const VIEWS: DisinfectionView[] = ['overview', 'records', 'monitoring', 'packs', 'reports'];

function parseView(value?: string): DisinfectionView {
  return VIEWS.includes(value as DisinfectionView) ? value as DisinfectionView : 'overview';
}

function periodFor(days: number): ReportPeriod {
  const end = new Date();
  const start = new Date();
  start.setDate(start.getDate() - days + 1);
  const key = (date: Date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
  return { from: key(start), to: key(end) };
}

function monthPeriod(): ReportPeriod {
  const now = new Date();
  return { from: `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-01`, to: todayLocal() };
}

function useDisinfectionData() {
  const devices = useLiveQuery(() => db.disinfectionDevices.toArray(), [], []) ?? [];
  const cycles = useLiveQuery(() => db.disinfectionCycles.reverse().sortBy('startedAt'), [], []) ?? [];
  const monitoring = useLiveQuery(() => db.disinfectionMonitoring.reverse().sortBy('sampledAt'), [], []) ?? [];
  const reports = useLiveQuery(() => db.disinfectionReports.reverse().sortBy('createdAt'), [], []) ?? [];
  const users = useLiveQuery(() => db.users.toArray(), [], []) ?? [];
  return { devices, cycles, monitoring, reports, users };
}

export function DisinfectionPage() {
  const { view } = useParams();
  const activeView = parseView(view);
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const focusCycleId = searchParams.get('cycleId') ?? undefined;
  const focusMonitoringId = searchParams.get('monitoringId') ?? undefined;
  const [period, setPeriod] = useState<ReportPeriod>(() => periodFor(30));
  const [periodDraft, setPeriodDraft] = useState<ReportPeriod>(period);
  const [cycleFormOpen, setCycleFormOpen] = useState(false);
  const [monitoringFormOpen, setMonitoringFormOpen] = useState(false);
  const [deviceFormOpen, setDeviceFormOpen] = useState(false);
  const [deviceImportOpen, setDeviceImportOpen] = useState(false);
  const [editingDevice, setEditingDevice] = useState<DisinfectionDevice>();
  const [editingMonitoring, setEditingMonitoring] = useState<DisinfectionMonitoring>();
  const [detailCycle, setDetailCycle] = useState<DisinfectionCycle>();
  const [editingCycle, setEditingCycle] = useState<DisinfectionCycle>();
  const [reportTarget, setReportTarget] = useState<DisinfectionReport>();
  const { devices, cycles, monitoring, reports, users } = useDisinfectionData();

  const navigateView = (next: DisinfectionView) => navigate(next === 'overview' ? '/disinfection' : `/disinfection/${next}`);
  const refresh = () => undefined;
  const openNewCycle = () => { setEditingCycle(undefined); setCycleFormOpen(true); };
  const openNewMonitoring = () => { setEditingMonitoring(undefined); setMonitoringFormOpen(true); };
  const openNewDevice = () => { setEditingDevice(undefined); setDeviceFormOpen(true); };
  useEffect(() => {
    if (!focusCycleId || !cycles.length) return;
    const target = cycles.find((cycle) => cycle.id === focusCycleId);
    if (target) setDetailCycle(target);
  }, [focusCycleId, cycles]);

  return <div className="management-page disinfection-page">
    <PageHeader
      title="消毒供应与院感追溯"
      description="登记清洗、消毒、灭菌批次及监测结果，跟踪异常隔离、处理和放行。所有统计来自本机真实记录。"
      actions={<div className="page-header-actions">
        <Button icon={<FileUp size={15} />} onClick={() => setDeviceImportOpen(true)}>导入设备记录</Button>
        <Button icon={<FlaskConical size={15} />} onClick={openNewMonitoring}>登记监测</Button>
        <Button icon={<Plus size={15} />} onClick={openNewCycle}>登记批次</Button>
        <Button variant="primary" icon={<FilePlus2 size={15} />} onClick={() => navigateView('reports')}>定期报告</Button>
      </div>}
    />
    <Notice tone="blue">本模块用于门诊内部追溯，不替代设备原厂操作规程、纸质打印记录和当地院感要求。待结果、未登记或未核对的项目不会被视为合格；异常处置后仍需单独复查放行。</Notice>

    {activeView === 'overview' && <OverviewView
      period={period} periodDraft={periodDraft} setPeriodDraft={setPeriodDraft}
      applyPeriod={() => setPeriod(periodDraft)} devices={devices} cycles={cycles} monitoring={monitoring} users={users}
      onNavigate={navigateView} onOpenCycle={setDetailCycle} onNewCycle={openNewCycle} onNewDevice={openNewDevice} onNewMonitoring={openNewMonitoring}
    />}
    {activeView === 'records' && <RecordsView
      cycles={cycles} devices={devices} users={users} onOpen={setDetailCycle} onEdit={(cycle) => { setEditingCycle(cycle); setCycleFormOpen(true); }} onNew={openNewCycle}
    />}
    {activeView === 'monitoring' && <MonitoringDevicesView
      devices={devices} monitoring={monitoring} cycles={cycles} users={users}
      onNewDevice={openNewDevice} onEditDevice={(device) => { setEditingDevice(device); setDeviceFormOpen(true); }}
      onNewMonitoring={openNewMonitoring} onEditMonitoring={(item) => { setEditingMonitoring(item); setMonitoringFormOpen(true); }}
      onOpenCycle={setDetailCycle} onImport={() => setDeviceImportOpen(true)} initialMonitoringId={focusMonitoringId}
    />}
    {activeView === 'packs' && <PacksView cycles={cycles} devices={devices} users={users} initialCycleId={focusCycleId} onOpenCycle={setDetailCycle} />}
    {activeView === 'reports' && <ReportsView reports={reports} users={users} onView={setReportTarget} />}

    <CycleFormModal open={cycleFormOpen} devices={devices} cycle={editingCycle} onClose={() => setCycleFormOpen(false)} onSaved={refresh} />
    <MonitoringFormModal open={monitoringFormOpen} devices={devices} cycles={cycles} monitoring={editingMonitoring} onClose={() => setMonitoringFormOpen(false)} onSaved={refresh} />
    <DeviceFormModal open={deviceFormOpen} device={editingDevice} onClose={() => setDeviceFormOpen(false)} onSaved={refresh} />
    <CycleDetailModal cycle={detailCycle ? cycles.find((item) => item.id === detailCycle.id) ?? detailCycle : detailCycle} devices={devices} users={users} onClose={() => setDetailCycle(undefined)} onChanged={refresh} onGoPacks={() => navigateView('packs')} />
    <DeviceImportModal open={deviceImportOpen} devices={devices} onClose={() => setDeviceImportOpen(false)} />
    {reportTarget && <ReportPreview report={reportTarget} users={users} onClose={() => setReportTarget(undefined)} />}
  </div>;
}

function PeriodBar({ draft, setDraft, onApply }: { draft: ReportPeriod; setDraft: (period: ReportPeriod) => void; onApply: () => void }) {
  const invalid = !draft.from || !draft.to || draft.from > draft.to;
  return <div className="disinfection-period-bar">
    <div className="disinfection-period-presets">
      <Button size="sm" variant="secondary" onClick={() => { const next = periodFor(7); setDraft(next); }}>近 7 天</Button>
      <Button size="sm" variant="secondary" onClick={() => { const next = periodFor(30); setDraft(next); }}>近 30 天</Button>
      <Button size="sm" variant="secondary" onClick={() => { const next = monthPeriod(); setDraft(next); }}>本月</Button>
    </div>
    <div className="disinfection-date-range">
      <DateTimePicker trigger="input" aria-label="统计开始日期" value={draft.from} max={draft.to || undefined} onChange={(from) => setDraft({ ...draft, from })} />
      <span>至</span>
      <DateTimePicker trigger="input" aria-label="统计结束日期" value={draft.to} min={draft.from || undefined} onChange={(to) => setDraft({ ...draft, to })} />
      <Button size="sm" variant="primary" disabled={invalid} onClick={onApply}>统计</Button>
    </div>
  </div>;
}

function OverviewView({ period, periodDraft, setPeriodDraft, applyPeriod, devices, cycles, monitoring, users, onNavigate, onOpenCycle, onNewCycle, onNewDevice, onNewMonitoring }: {
  period: ReportPeriod; periodDraft: ReportPeriod; setPeriodDraft: (period: ReportPeriod) => void; applyPeriod: () => void;
  devices: DisinfectionDevice[]; cycles: DisinfectionCycle[]; monitoring: DisinfectionMonitoring[]; users: Array<{ id: string; name: string }>;
  onNavigate: (view: DisinfectionView) => void; onOpenCycle: (cycle: DisinfectionCycle) => void; onNewCycle: () => void; onNewDevice: () => void; onNewMonitoring: () => void;
}) {
  const navigate = useNavigate();
  const scopedCycles = useMemo(() => filterCyclesByPeriod(cycles, period), [cycles, period]);
  const scopedMonitoring = useMemo(() => filterMonitoringByPeriod(monitoring, period), [monitoring, period]);
  const summary = useMemo(() => buildDisinfectionSummary(scopedCycles, scopedMonitoring, devices), [scopedCycles, scopedMonitoring, devices]);
  const openExceptions = cycles.filter((item) => !item.deletedAt && isOpenException(item));
  const pendingRelease = cycles.filter((item) => !item.deletedAt && item.releaseStatus === 'PENDING' && item.result === 'PASS');
  const today = todayLocal();
  const dueDevices = devices.filter((item) => item.active && item.nextMonitoringAt && item.nextMonitoringAt <= today);
  const infectionTasks = useLiveQuery(() => db.routineTasks.where('category').equals('INFECTION').toArray(), [], []) ?? [];
  const routineOpen = infectionTasks.filter((task) => task.status === 'PENDING' && task.dueDate <= today);
  const recent = [...cycles].filter((item) => !item.deletedAt).slice(0, 6);
  const deviceMap = new Map(devices.map((item) => [item.id, item]));
  const operatorMap = new Map(users.map((item) => [item.id, item.name]));
  const passRate = summary.pass + summary.fail ? `${(summary.pass / (summary.pass + summary.fail) * 100).toFixed(1)}%` : '—';

  return <>
    <PeriodBar draft={periodDraft} setDraft={setPeriodDraft} onApply={applyPeriod} />
    <div className="metric-grid four disinfection-metrics">
      <Metric label="期间批次" value={summary.total} unit="批" hint={`灭菌 ${summary.sterilization} · 消毒 ${summary.disinfection}`} />
      <Metric label="批次合格率" value={passRate} hint={`合格 ${summary.pass} · 异常 ${summary.fail} · 待确认 ${summary.pending}`} tone={summary.fail ? 'red' : 'green'} />
      <Metric label="已放行 / 隔离" value={`${summary.released} / ${summary.quarantined}`} hint={`${pendingRelease.length} 批合格待放行（全部历史）`} />
      <Metric label="异常待闭环" value={summary.openExceptions} unit="项" hint={`${summary.handledExceptions} 项已登记处理，仍需复查闭环`} tone={summary.openExceptions ? 'red' : 'green'} />
    </div>

    <div className="disinfection-alert-grid">
      <Card>
        <div className="card-header"><div className="card-title"><AlertTriangle size={16} />异常与待办</div><Button variant="link" size="sm" onClick={() => onNavigate('records')}>全部批次<ArrowRight size={13} /></Button></div>
        <div className="card-body disinfection-todo-list">
          {openExceptions.slice(0, 4).map((cycle) => <button type="button" key={cycle.id} onClick={() => onOpenCycle(cycle)}><span className="todo-icon danger"><AlertTriangle size={16} /></span><span><strong>{cycle.cycleNo} · 异常尚未闭环</strong><small>{deviceMap.get(cycle.deviceId)?.name ?? '未知设备'} · {formatDate(cycle.startedAt, true)}</small></span><Badge tone="red">去处理</Badge></button>)}
          {!openExceptions.length && <div className="disinfection-clean-state"><CheckCircle2 size={20} /><span>当前没有未登记处理措施的异常批次</span></div>}
          {pendingRelease.slice(0, 3).map((cycle) => <button type="button" key={cycle.id} onClick={() => onOpenCycle(cycle)}><span className="todo-icon warning"><ShieldCheck size={16} /></span><span><strong>{cycle.cycleNo} · 合格待放行</strong><small>{deviceMap.get(cycle.deviceId)?.name ?? '未知设备'} · {formatDate(cycle.startedAt, true)}</small></span><Badge tone="orange">去核对</Badge></button>)}
          {dueDevices.slice(0, 3).map((device) => <button type="button" key={device.id} onClick={() => onNavigate('monitoring')}><span className="todo-icon danger"><CalendarCheck size={16} /></span><span><strong>{device.name} · 监测日期待核对</strong><small>计划日期 {device.nextMonitoringAt}；请按门诊制度确认实际监测安排</small></span><Badge tone={device.nextMonitoringAt! < today ? 'red' : 'orange'}>{device.nextMonitoringAt! < today ? '已到期' : '今日'}</Badge></button>)}
          {routineOpen.slice(0, 3).map((task) => <button type="button" key={task.id} onClick={() => navigate(`/routine?taskId=${encodeURIComponent(task.id)}`)}><span className="todo-icon warning"><ClipboardCheck size={16} /></span><span><strong>{task.title}</strong><small>截止 {task.dueDate} · 例行院感事项；可关联具体批次或监测</small></span><Badge tone={task.dueDate < today ? 'red' : 'orange'}>{task.dueDate < today ? '已逾期' : '今日到期'}</Badge></button>)}
          {!openExceptions.length && !pendingRelease.length && !dueDevices.length && !routineOpen.length && <div className="disinfection-clean-state"><CheckCircle2 size={20} /><span>暂无待处理异常、待放行批次和到期监测提醒</span></div>}
        </div>
      </Card>

      <Card>
        <div className="card-header"><div className="card-title"><Thermometer size={16} />期间设备执行</div><Button variant="link" size="sm" onClick={() => onNavigate('monitoring')}>设备与监测<ArrowRight size={13} /></Button></div>
        <div className="card-body">
          {summary.devices.length ? <div className="disinfection-device-ranking">
            {summary.devices.map((item) => <div key={item.deviceId}><span><strong>{item.deviceName}</strong><small>{item.total} 批 · {item.instrumentCount} 件</small></span><div className="disinfection-rate-track"><i style={{ width: `${item.pass + item.fail ? item.pass / (item.pass + item.fail) * 100 : 0 }}%` }} /></div><em>{item.fail ? `${item.fail} 异常` : `${item.pass} 合格`}</em></div>)}
          </div> : <EmptyState compact icon={<Thermometer size={26} />} title="期间暂无批次" description="登记第一批消毒或灭菌记录后，这里会按设备汇总。" action={<Button size="sm" variant="primary" onClick={onNewCycle}>登记批次</Button>} />}
        </div>
      </Card>
    </div>

    <div className="disinfection-alert-grid">
      <Card>
        <div className="card-header"><div className="card-title"><ClipboardCheck size={16} />最近批次</div><Button variant="link" size="sm" onClick={() => onNavigate('records')}>查看全部<ArrowRight size={13} /></Button></div>
        <div className="table-wrap"><table className="data-table">
          <thead><tr><th>批次号 / 时间</th><th>设备</th><th>结果</th><th>放行</th><th>登记人</th></tr></thead>
          <tbody>{recent.map((cycle) => <tr key={cycle.id} className="clickable" onClick={() => onOpenCycle(cycle)}>
            <td><strong>{cycle.cycleNo}</strong><div className="cell-secondary">{formatDate(cycle.startedAt, true)}</div></td>
            <td>{deviceMap.get(cycle.deviceId)?.name ?? '未知设备'}</td>
            <td><Badge tone={cycleTone(cycle.result)}>{CYCLE_RESULT_LABELS[cycle.result]}</Badge></td>
            <td><Badge tone={releaseTone(cycle.releaseStatus)}>{RELEASE_STATUS_LABELS[cycle.releaseStatus]}</Badge></td>
            <td>{operatorMap.get(cycle.operatorId) ?? '—'}</td>
          </tr>)}{!recent.length && <TableEmpty colSpan={5} text="暂无消毒批次记录" />}</tbody>
        </table></div>
      </Card>
      <Card>
        <div className="card-header"><div className="card-title"><FlaskConical size={16} />期间监测</div><Button variant="link" size="sm" onClick={() => onNavigate('monitoring')}>监测明细<ArrowRight size={13} /></Button></div>
        <div className="card-body disinfection-monitor-summary">
          <div><strong>{summary.monitoringTotal}</strong><span>监测项目</span></div>
          <div className="green"><strong>{summary.monitoringPass}</strong><span>合格</span></div>
          <div className="red"><strong>{summary.monitoringFail}</strong><span>异常</span></div>
          <div className="orange"><strong>{summary.monitoringPending}</strong><span>待结果</span></div>
          <p>监测类型：生物、化学、B-D 测试及过程监测。异常结果关联批次后会自动隔离。</p>
          <div className="disinfection-quick-actions"><Button size="sm" onClick={onNewMonitoring}>登记监测</Button><Button size="sm" variant="secondary" onClick={onNewDevice}>新增设备</Button></div>
        </div>
      </Card>
    </div>
  </>;
}

function RecordsView({ cycles, devices, users, onOpen, onEdit, onNew }: {
  cycles: DisinfectionCycle[]; devices: DisinfectionDevice[]; users: Array<{ id: string; name: string }>;
  onOpen: (cycle: DisinfectionCycle) => void; onEdit: (cycle: DisinfectionCycle) => void; onNew: () => void;
}) {
  const [searchParams] = useSearchParams();
  const [keyword, setKeyword] = useState('');
  const [deviceId, setDeviceId] = useState('ALL');
  const [result, setResult] = useState('ALL');
  const [exceptionOnly, setExceptionOnly] = useState(() => searchParams.get('exception') === 'OPEN');
  const [release, setRelease] = useState(() => searchParams.get('release') ?? 'ALL');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const deviceMap = new Map(devices.map((item) => [item.id, item]));
  const userMap = new Map(users.map((item) => [item.id, item.name]));
  const filtered = cycles.filter((cycle) => {
    if (cycle.deletedAt) return false;
    const device = deviceMap.get(cycle.deviceId);
    const haystack = `${cycle.cycleNo} ${device?.name ?? ''} ${device?.code ?? ''} ${cycle.loadDescription ?? ''} ${cycle.exceptionNote ?? ''}`.toLowerCase();
    const day = cycle.startedAt.slice(0, 10);
    return (!keyword.trim() || haystack.includes(keyword.trim().toLowerCase()))
      && (deviceId === 'ALL' || cycle.deviceId === deviceId)
      && (result === 'ALL' || cycle.result === result)
      && (!exceptionOnly || isOpenException(cycle))
      && (release === 'ALL' || cycle.releaseStatus === release)
      && (!from || day >= from) && (!to || day <= to);
  });
  const reset = () => { setKeyword(''); setDeviceId('ALL'); setResult('ALL'); setExceptionOnly(false); setRelease('ALL'); setFrom(''); setTo(''); };

  return <Card>
    <div className="card-body disinfection-filter-card">
      <div className="disinfection-filter-row">
        <input className="input" value={keyword} onChange={(e) => setKeyword(e.target.value)} placeholder="批次号、设备、装载内容或异常说明" aria-label="搜索消毒批次" />
        <select className="select" value={deviceId} onChange={(e) => setDeviceId(e.target.value)} aria-label="设备筛选"><option value="ALL">全部设备</option>{devices.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select>
        <select className="select" value={result} onChange={(e) => setResult(e.target.value)} aria-label="批次结果筛选"><option value="ALL">全部结果</option><option value="PASS">合格</option><option value="FAIL">异常</option><option value="PENDING">待确认</option></select>
        <select className="select" value={release} onChange={(e) => setRelease(e.target.value)} aria-label="放行状态筛选"><option value="ALL">全部状态</option><option value="PENDING">待放行</option><option value="RELEASED">已放行</option><option value="QUARANTINED">隔离 / 停用</option></select>
        <label className="disinfection-exception-check"><input type="checkbox" checked={exceptionOnly} onChange={(event) => setExceptionOnly(event.target.checked)} />仅看异常待闭环</label>
      </div>
      <div className="disinfection-filter-row">
        <DateTimePicker trigger="input" aria-label="批次开始日期" value={from} max={to || undefined} onChange={setFrom} />
        <span>至</span>
        <DateTimePicker trigger="input" aria-label="批次结束日期" value={to} min={from || undefined} onChange={setTo} />
        <Button size="sm" variant="ghost" onClick={reset}>清除筛选</Button>
        <span className="disinfection-result-count">共 {filtered.length} 批</span>
        <Button size="sm" variant="primary" icon={<Plus size={14} />} onClick={onNew}>登记批次</Button>
      </div>
    </div>
    <div className="table-wrap"><table className="data-table disinfection-record-table">
      <thead><tr><th>批次号</th><th>开始 / 完成时间</th><th>设备与方式</th><th>装载 / 数量</th><th>物理 / 化学</th><th>结果</th><th>放行状态</th><th>登记人</th><th>操作</th></tr></thead>
      <tbody>{filtered.map((cycle) => <tr key={cycle.id}>
        <td><button type="button" className="patient-link" onClick={() => onOpen(cycle)}>{cycle.cycleNo}</button>{isOpenException(cycle) && <div className="cell-secondary text-red">异常待处理</div>}</td>
        <td><strong>{formatDate(cycle.startedAt, true)}</strong><div className="cell-secondary">{formatDate(cycle.completedAt, true)}</div></td>
        <td>{deviceMap.get(cycle.deviceId)?.name ?? '未知设备'}<div className="cell-secondary">{DISINFECTION_METHOD_LABELS[cycle.method]}</div></td>
        <td>{cycle.loadDescription || '—'}<div className="cell-secondary">{cycle.instrumentCount !== undefined ? `${cycle.instrumentCount} 件 / 包` : '数量未登记'}</div></td>
        <td><AttachmentIconButton count={cycle.attachments?.length ?? 0} onClick={() => onOpen(cycle)} /><span className={cycle.physicalResult === 'FAIL' ? 'text-red' : ''}>{cycle.physicalResult === 'PASS' ? '物理合格' : cycle.physicalResult === 'FAIL' ? '物理异常' : '物理未登记'}</span><div className={cycle.chemicalResult === 'FAIL' ? 'text-red' : 'cell-secondary'}>{cycle.chemicalResult === 'PASS' ? '化学合格' : cycle.chemicalResult === 'FAIL' ? '化学异常' : '化学未登记'}</div></td>
        <td><Badge tone={cycleTone(cycle.result)}>{CYCLE_RESULT_LABELS[cycle.result]}</Badge></td>
        <td><Badge tone={releaseTone(cycle.releaseStatus)}>{RELEASE_STATUS_LABELS[cycle.releaseStatus]}</Badge></td>
        <td>{userMap.get(cycle.operatorId) ?? '—'}</td>
        <td className="cell-actions"><Button variant="link" size="sm" onClick={() => onOpen(cycle)}>详情 / 处理</Button><Button variant="link" size="sm" onClick={() => onEdit(cycle)}>更正</Button></td>
      </tr>)}{!filtered.length && <TableEmpty colSpan={9} text={cycles.length ? '没有符合筛选条件的批次' : '暂无消毒批次，请先登记'} />}</tbody>
    </table></div>
  </Card>;
}

function MonitoringDevicesView({ devices, monitoring, cycles, users, onNewDevice, onEditDevice, onNewMonitoring, onEditMonitoring, onOpenCycle, onImport, initialMonitoringId }: {
  devices: DisinfectionDevice[]; monitoring: DisinfectionMonitoring[]; cycles: DisinfectionCycle[]; users: Array<{ id: string; name: string }>;
  onNewDevice: () => void; onEditDevice: (device: DisinfectionDevice) => void; onNewMonitoring: () => void;
  onEditMonitoring: (item: DisinfectionMonitoring) => void; onOpenCycle: (cycle: DisinfectionCycle) => void; onImport: () => void; initialMonitoringId?: string;
}) {
  const { can, currentUser } = useSession();
  const isAdmin = can('action.disinfectionDeviceManage');
  const { toast } = useToast();
  const [detailMonitoring, setDetailMonitoring] = useState<DisinfectionMonitoring>();
  const [tab, setTab] = useState<'monitoring' | 'devices'>('monitoring');
  useEffect(() => {
    if (!initialMonitoringId) return;
    const target = monitoring.find((item) => item.id === initialMonitoringId);
    if (target) { setTab('monitoring'); setDetailMonitoring(target); }
  }, [initialMonitoringId, monitoring]);
  const deviceMap = new Map(devices.map((item) => [item.id, item]));
  const cycleMap = new Map(cycles.map((item) => [item.id, item]));
  const userMap = new Map(users.map((item) => [item.id, item.name]));
  return <>
    <div className="disinfection-sub-tabs">
      <button type="button" className={tab === 'monitoring' ? 'active' : ''} onClick={() => setTab('monitoring')}>监测记录 <span>{monitoring.length}</span></button>
      <button type="button" className={tab === 'devices' ? 'active' : ''} onClick={() => setTab('devices')}>设备档案 <span>{devices.length}</span></button>
      <div className="disinfection-sub-tab-actions"><Button size="sm" icon={<FileUp size={14} />} onClick={onImport}>导入</Button><Button size="sm" variant="primary" icon={<Plus size={14} />} onClick={tab === 'monitoring' ? onNewMonitoring : onNewDevice}>{tab === 'monitoring' ? '登记监测' : '新增设备'}</Button></div>
    </div>
    {tab === 'monitoring' ? <Card>
      <div className="table-wrap"><table className="data-table">
        <thead><tr><th>监测编号</th><th>类型</th><th>设备 / 关联批次</th><th>采样时间</th><th>结果 / 完成时间</th><th>批号</th><th>登记人</th><th>凭证 / 备注</th><th>操作</th></tr></thead>
        <tbody>{monitoring.filter((item) => !item.deletedAt).map((item) => <tr key={item.id}>
          <td><strong>{item.monitoringNo}</strong></td><td>{MONITORING_TYPE_LABELS[item.type]}</td>
          <td>{deviceMap.get(item.deviceId)?.name ?? '未知设备'}{item.cycleId && <div className="cell-secondary"><button type="button" className="patient-link" onClick={() => { const cycle = cycleMap.get(item.cycleId!); if (cycle) onOpenCycle(cycle); }}>{cycleMap.get(item.cycleId)?.cycleNo ?? '关联批次'}</button></div>}</td>
          <td>{formatDate(item.sampledAt, true)}</td><td>{monitoringResultBadge(item.result)}<div className="cell-secondary">{item.completedAt ? formatDate(item.completedAt, true) : '结果尚未回填'}</div></td>
          <td>{item.lotNo || '—'}</td><td>{userMap.get(item.operatorId) ?? '—'}</td><td className="disinfection-note-cell" title={item.note}><AttachmentIconButton count={item.attachments?.length ?? 0} onClick={() => setDetailMonitoring(item)} /><div>{item.note || '—'}</div></td>
          <td className="cell-actions"><Button variant="link" size="sm" onClick={() => setDetailMonitoring(item)}>凭证</Button><Button variant="link" size="sm" onClick={() => onEditMonitoring(item)}>{item.result === 'PENDING' ? '录入结果' : '更正'}</Button></td>
        </tr>)}{!monitoring.length && <TableEmpty colSpan={9} text="暂无监测记录；可先登记待结果的生物监测" />}</tbody>
      </table></div>
    </Card> : <Card>
      {!isAdmin && <Notice tone="blue">仅管理员可新增、编辑或停用设备；其他角色可查看设备并登记批次、监测。</Notice>}
      <div className="table-wrap"><table className="data-table">
        <thead><tr><th>设备编号</th><th>名称 / 型号</th><th>类型 / 接入</th><th>位置</th><th>启用日期</th><th>下次监测日期</th><th>状态</th><th>最近导入 / 备注</th><th>操作</th></tr></thead>
        <tbody>{devices.map((item) => <tr key={item.id}>
          <td><strong>{item.code}</strong></td><td>{item.name}<div className="cell-secondary">{item.model || item.manufacturer || '型号未登记'}</div></td>
          <td>{DISINFECTION_DEVICE_LABELS[item.type]}<div className="cell-secondary">{item.externalDeviceId ? `${item.externalDeviceId} · ` : ''}{item.connectionMode === 'API' ? '接口待联调' : item.connectionMode === 'FILE_IMPORT' ? '文件导入' : '人工登记'}</div></td><td>{item.location || '—'}</td><td>{item.commissionDate || '—'}</td>
          <td className={item.nextMonitoringAt && item.nextMonitoringAt <= todayLocal() ? 'text-red' : ''}>{item.nextMonitoringAt || '未设置'}</td>
          <td><Badge tone={item.active ? 'green' : 'gray'}>{item.active ? '使用中' : '已停用'}</Badge></td><td className="disinfection-note-cell" title={item.lastImportMessage ?? item.note}>{item.lastImportAt ? `${formatDate(item.lastImportAt, true)} · ${item.lastImportMessage ?? '已导入'}` : item.note || '—'}</td>
          <td><Button variant="link" size="sm" disabled={!isAdmin} onClick={() => onEditDevice(item)}>编辑</Button></td>
        </tr>)}{!devices.length && <TableEmpty colSpan={9} text="尚未建立消毒设备档案" />}</tbody>
      </table></div>
    </Card>}
    {detailMonitoring && <Modal open onClose={() => setDetailMonitoring(undefined)} title={`监测凭证 · ${detailMonitoring.monitoringNo}`} width={720} footer={<Button onClick={() => setDetailMonitoring(undefined)}>关闭</Button>}>
      {detailMonitoring.importedNeedsReview && <Notice tone="orange">外部导入记录，尚待人工核对；请对照原始设备报告后通过“更正”完善结果和关联批次。</Notice>}
      <dl className="disinfection-detail-grid"><div><dt>类型 / 结果</dt><dd>{MONITORING_TYPE_LABELS[detailMonitoring.type]} · {detailMonitoring.result}</dd></div><div><dt>采样时间</dt><dd>{formatDate(detailMonitoring.sampledAt, true)}</dd></div><div className="span-2"><dt>备注</dt><dd>{detailMonitoring.note || '—'}</dd></div></dl>
      <section className="disinfection-flow-section"><div className="disinfection-section-title"><h3>结果照片与原始凭证</h3>{currentUser && <AppendAttachments kinds={['MONITORING_RESULT', 'PHYSICAL_CHEMICAL', 'EXCEPTION_REVIEW', 'OTHER']} onAppend={async (files) => { await appendMonitoringAttachments(detailMonitoring.id, files, currentUser.id); setDetailMonitoring(await db.disinfectionMonitoring.get(detailMonitoring.id)); }} />}</div><AttachmentList attachments={detailMonitoring.attachments} users={users} owner={{ type: 'MONITORING', id: detailMonitoring.id }} kinds={['MONITORING_RESULT', 'PHYSICAL_CHEMICAL', 'EXCEPTION_REVIEW', 'OTHER']} onMetadataSaved={(updated) => setDetailMonitoring((current) => current ? { ...current, attachments: current.attachments?.map((item) => item.id === updated.id ? updated : item) } : current)} /></section>
    </Modal>}
  </>;
}

function ReportsView({ reports, users, onView }: { reports: DisinfectionReport[]; users: Array<{ id: string; name: string }>; onView: (report: DisinfectionReport) => void }) {
  const { currentUser } = useSession();
  const { toast } = useToast();
  const [period, setPeriod] = useState<ReportPeriod>(() => monthPeriod());
  const [note, setNote] = useState('');
  const [generating, setGenerating] = useState(false);
  const valid = period.from && period.to && period.from <= period.to;
  const create = async () => {
    if (!currentUser || !valid) return;
    setGenerating(true);
    try {
      const report = await generateReport(period, note, currentUser.id);
      toast(`报告 ${report.reportNo} 已生成，保留当时统计快照`);
      setNote('');
      onView(report);
    } catch (error) { toast(error instanceof Error ? error.message : '生成报告失败', 'error'); }
    finally { setGenerating(false); }
  };
  return <div className="disinfection-report-layout">
    <Card className="disinfection-report-generator">
      <div className="card-header"><div className="card-title"><FilePlus2 size={16} />生成定期报告</div></div>
      <div className="card-body">
        <Notice tone="gray">按批次开始日期、监测采样日期归属期间。报告保存生成时的汇总快照，之后补录或更正历史记录不会改写已生成报告。</Notice>
        <div className="form-grid">
          <Field label="统计开始日期" required><DateTimePicker trigger="input" value={period.from} max={period.to || undefined} onChange={(from) => setPeriod({ ...period, from })} /></Field>
          <Field label="统计结束日期" required><DateTimePicker trigger="input" value={period.to} min={period.from || undefined} onChange={(to) => setPeriod({ ...period, to })} /></Field>
          <Field label="期间说明" hint="可填写抽查、设备维护、异常整改或需复核事项；没有可留空"><textarea className="textarea" rows={5} value={note} onChange={(e) => setNote(e.target.value)} placeholder="本期院感自查、异常召回、设备维修与复查情况" /></Field>
        </div>
        <Button variant="primary" icon={<FilePlus2 size={15} />} loading={generating} disabled={!valid} onClick={() => void create()}>生成并预览报告</Button>
      </div>
    </Card>
    <Card>
      <div className="card-header"><div className="card-title"><Download size={16} />历史报告</div><span className="card-extra">共 {reports.filter((item) => !item.deletedAt).length} 份</span></div>
      <div className="table-wrap"><table className="data-table">
        <thead><tr><th>报告编号</th><th>统计期间</th><th>批次 / 异常</th><th>监测</th><th>生成人 / 时间</th><th>操作</th></tr></thead>
        <tbody>{reports.filter((item) => !item.deletedAt).map((report) => <tr key={report.id}>
          <td><strong>{report.reportNo}</strong><div className="cell-secondary">{report.title}</div></td><td>{report.periodFrom} 至 {report.periodTo}</td>
          <td>{report.summary.total} 批 / <span className={report.summary.fail ? 'text-red' : ''}>{report.summary.fail} 异常</span><div className="cell-secondary">待处理 {report.summary.openExceptions}</div></td>
          <td>{report.summary.monitoringTotal} 项<div className="cell-secondary">异常 {report.summary.monitoringFail} · 待结果 {report.summary.monitoringPending}</div></td>
          <td>{users.find((item) => item.id === report.generatedBy)?.name ?? '—'}<div className="cell-secondary">{formatDate(report.createdAt, true)}</div></td>
          <td><Button variant="link" size="sm" onClick={() => onView(report)}>查看 / 导出</Button></td>
        </tr>)}{!reports.length && <TableEmpty colSpan={6} text="尚未生成定期报告" />}</tbody>
      </table></div>
    </Card>
  </div>;
}

function ReportPreview({ report, users, onClose }: { report: DisinfectionReport; users: Array<{ id: string; name: string }>; onClose: () => void }) {
  const { currentUser } = useSession();
  const { toast } = useToast();
  const operatorName = users.find((item) => item.id === report.generatedBy)?.name ?? '—';
  const audit = () => { if (currentUser) void exportReportAudit(report, currentUser.id).catch(() => undefined); };
  const print = () => { audit(); window.print(); };
  const exportHtml = () => {
    audit();
    downloadBlob(new Blob([reportHtml(report, operatorName)], { type: 'text/html;charset=utf-8' }), `${report.reportNo}_${report.periodFrom}_${report.periodTo}.html`);
    toast('报告 HTML 已导出，可在浏览器中打开并打印为 PDF');
  };
  const summary = report.summary;
  return <Modal open onClose={onClose} title={`定期报告 · ${report.reportNo}`} width={900}
    footer={<><Button icon={<Printer size={14} />} onClick={print}>打印</Button><Button variant="primary" icon={<Download size={14} />} onClick={exportHtml}>导出 HTML</Button></>}>
    <div className="disinfection-report-print" id="disinfection-report-print">
      <div className="disinfection-report-title"><h2>消毒灭菌定期报告</h2><p>{report.reportNo} · {report.periodFrom} 至 {report.periodTo}</p></div>
      <Notice tone="gray">报告为生成时快照。未登记的批次、数量或监测项目不计入；不替代原始监测单、设备打印记录和院感专业结论。</Notice>
      <div className="metric-grid four">
        <Metric label="批次总数" value={summary.total} unit="批" />
        <Metric label="合格 / 异常 / 待确认" value={`${summary.pass} / ${summary.fail} / ${summary.pending}`} />
        <Metric label="已放行 / 隔离" value={`${summary.released} / ${summary.quarantined}`} />
        <Metric label="异常待闭环" value={summary.openExceptions} tone={summary.openExceptions ? 'red' : 'green'} />
      </div>
      <h3>设备执行汇总</h3>
      <table className="data-table"><thead><tr><th>设备</th><th>批次</th><th>合格</th><th>异常</th><th>待确认</th><th>器械数</th></tr></thead><tbody>
        {summary.devices.map((item) => <tr key={item.deviceId}><td>{item.deviceName}</td><td>{item.total}</td><td>{item.pass}</td><td>{item.fail}</td><td>{item.pending}</td><td>{item.instrumentCount}</td></tr>)}
        {!summary.devices.length && <TableEmpty colSpan={6} text="本期暂无批次" />}
      </tbody></table>
      <h3>监测与异常</h3>
      <p>监测共 {summary.monitoringTotal} 项：合格 {summary.monitoringPass}，异常 {summary.monitoringFail}，待结果 {summary.monitoringPending}。异常批次 {summary.fail} 项，其中 {summary.handledExceptions} 项已登记处理措施，{summary.openExceptions} 项待处理；已登记器械 {summary.instruments} 件 / 包。</p>
      <h3>期间说明</h3><p className="pre-wrap">{report.note || '无补充说明。'}</p>
      <div className="disinfection-report-sign"><span>生成人：{operatorName}</span><span>复核人签字：____________</span><span>日期：____________</span></div>
    </div>
  </Modal>;
}
