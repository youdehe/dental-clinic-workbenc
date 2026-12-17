import React, { useEffect, useMemo, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  AlertTriangle, CalendarCheck2, CheckCircle2, Download, FileText,
  GraduationCap, Paperclip, Plus, RotateCcw, Settings2, ShieldCheck, TimerReset,
} from 'lucide-react';
import { db } from '@/data/db';
import { useSession } from '@/services/session';
import { Badge, Button, Card, EmptyState, Field, Modal, Notice, PageHeader, TableEmpty, useToast } from '@/components/ui';
import { WechatPickButton } from '@/components/WechatPickButton';
import {
  ROUTINE_CATEGORY_LABELS, ROUTINE_FREQUENCY_LABELS,
  type RoutineCategory, type RoutineFrequency, type RoutineTask, type RoutineTaskTemplate, type RoutineTraining,
} from '@/domain/routine';
import {
  completeRoutineTask, completeRoutineTraining, daysBetween,
  downloadRoutineAttachment, ensureRoutineTaskInstances, ensureRoutineTemplates,
  reopenRoutineTask, routineTaskState, saveRoutineTemplate, saveRoutineTraining, skipRoutineTask,
} from '@/services/routineService';
import { todayLocal } from '@/services/id';

type Tab = 'workbench' | 'training' | 'reports' | 'templates';
type StatusFilter = 'ACTION' | 'OVERDUE' | 'DUE_SOON' | 'DONE' | 'ALL';

const CATEGORY_TONE: Record<RoutineCategory, 'green' | 'blue' | 'orange' | 'purple' | 'red' | 'gray'> = {
  INFECTION: 'green', WASTE_WATER: 'blue', EQUIPMENT: 'purple', TRAINING: 'orange',
  REPORT: 'blue', SAFETY: 'red', OTHER: 'gray',
};

export function RoutineOperationsPage() {
  const { currentUser, users } = useSession();
  const { toast } = useToast();
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const today = todayLocal();
  const initialTab = searchParams.get('tab');
  const initialStatus = searchParams.get('status');
  const [tab, setTab] = useState<Tab>(initialTab === 'training' || initialTab === 'reports' || initialTab === 'templates' ? initialTab : 'workbench');
  const [frequency, setFrequency] = useState<'ALL' | RoutineFrequency>('ALL');
  const [category, setCategory] = useState<'ALL' | RoutineCategory>('ALL');
  const [status, setStatus] = useState<StatusFilter>(initialStatus === 'OVERDUE' || initialStatus === 'DUE_SOON' || initialStatus === 'DONE' || initialStatus === 'ALL' ? initialStatus : 'ACTION');
  const [assignee, setAssignee] = useState('ALL');
  const [selectedTask, setSelectedTask] = useState<RoutineTask>();
  const [autoOpenedTask, setAutoOpenedTask] = useState(false);
  const [skipTask, setSkipTask] = useState<RoutineTask>();
  const [reopenTask, setReopenTask] = useState<RoutineTask>();
  const [editingTemplate, setEditingTemplate] = useState<RoutineTaskTemplate | 'NEW'>();
  const [trainingModal, setTrainingModal] = useState<RoutineTraining | 'NEW'>();
  const [completingTraining, setCompletingTraining] = useState<RoutineTraining>();
  const [initializing, setInitializing] = useState(true);

  const templates = useLiveQuery(() => db.routineTaskTemplates.toArray(), [], []) ?? [];
  const tasks = useLiveQuery(() => db.routineTasks.toArray(), [], []) ?? [];
  const trainings = useLiveQuery(() => db.routineTrainings.toArray(), [], []) ?? [];
  const reportTasks = useLiveQuery(() => db.routineTasks.where('category').equals('REPORT').toArray(), [], []) ?? [];

  useEffect(() => {
    let cancelled = false;
    const initialize = async () => {
      try {
        if (currentUser?.id) await ensureRoutineTemplates(currentUser.id);
        await ensureRoutineTaskInstances(today);
      } catch (error) {
        if (!cancelled) toast(error instanceof Error ? error.message : '例行工作初始化失败', 'error');
      } finally {
        if (!cancelled) setInitializing(false);
      }
    };
    void initialize();
    return () => { cancelled = true; };
  }, [today, currentUser?.id]);

  useEffect(() => {
    const taskId = searchParams.get('taskId');
    if (!taskId || autoOpenedTask || !tasks.length) return;
    const target = tasks.find((task) => task.id === taskId);
    if (target) { setSelectedTask(target); setAutoOpenedTask(true); }
  }, [searchParams, tasks, autoOpenedTask]);

  const userName = (id?: string) => users.find((user) => user.id === id)?.name ?? '未指定';
  const enrichedTasks = useMemo(() => tasks.map((task) => ({ ...task, state: routineTaskState(task, today) })), [tasks, today]);
  const actionable = enrichedTasks.filter((task) => ['OVERDUE', 'DUE_SOON', 'PENDING'].includes(task.state));
  const overdue = actionable.filter((task) => task.state === 'OVERDUE');
  const dueSoon = actionable.filter((task) => task.state === 'DUE_SOON');
  const doneToday = tasks.filter((task) => task.status === 'DONE' && task.completedDate === today).length;
  const rateEligible = tasks.filter((task) => task.status !== 'SKIPPED');
  const completedInRate = rateEligible.filter((task) => task.status === 'DONE').length;
  const completionRate = rateEligible.length ? Math.round(completedInRate / rateEligible.length * 100) : null;

  const filteredTasks = enrichedTasks.filter((task) => {
    if (frequency !== 'ALL' && task.frequency !== frequency) return false;
    if (category !== 'ALL' && task.category !== category) return false;
    if (assignee !== 'ALL' && task.assigneeId !== assignee) return false;
    if (status === 'ACTION') return ['OVERDUE', 'DUE_SOON', 'PENDING'].includes(task.state);
    if (status === 'DONE') return ['DONE', 'SKIPPED'].includes(task.state);
    return task.state === status;
  }).sort((left, right) => {
    const rank = { OVERDUE: 0, DUE_SOON: 1, PENDING: 2, DONE: 3, SKIPPED: 4 } as Record<string, number>;
    return rank[left.state] - rank[right.state] || left.dueDate.localeCompare(right.dueDate) || left.title.localeCompare(right.title, 'zh-CN');
  });

  const openReport = (task: RoutineTask) => {
    setSelectedTask(task);
    setTab('reports');
  };

  return <div className="routine-operations-page">
    <PageHeader
      title="例行工作与提醒"
      description="每日、每周、每月、季度和年度事项统一办理；到期提醒、异常原因、执行人和凭证均保留记录。"
      actions={<Button variant="primary" icon={<Plus size={15} />} onClick={() => setEditingTemplate('NEW')}>新增例行事项</Button>}
    />
    <Notice tone="blue">
      <ShieldCheck size={16} />
      <span>预置内容是可修改的工作清单，不代表当地法定频次或合规结论。消毒、生物监测、污水检测、证照校验和报表期限请按当地主管部门、机构制度及设备说明书确认；完成记录不等于检测合格。</span>
    </Notice>

    <div className="routine-stat-grid">
      <RoutineStat icon={<AlertTriangle size={18} />} tone="red" label="已逾期" value={overdue.length} hint="需优先核查并补录原因/凭证" />
      <RoutineStat icon={<TimerReset size={18} />} tone="orange" label="临期事项" value={dueSoon.length} hint="按各事项设置的提前提醒天数" />
      <RoutineStat icon={<CheckCircle2 size={18} />} tone="green" label="今日完成" value={doneToday} hint="按实际完成日期统计" />
      <RoutineStat icon={<CalendarCheck2 size={18} />} tone="blue" label="已生成事项完成率" value={completionRate} suffix={completionRate === null ? '' : '%'} hint="含保留的历史未完成事项，不含跳过" />
    </div>

    <div className="routine-tabs" role="tablist">
      {[
        ['workbench', '工作清单', actionable.length],
        ['training', '员工培训档案', trainings.filter((item) => item.status === 'PLANNED').length],
        ['reports', '报表填报与归档', reportTasks.filter((item) => item.status === 'PENDING').length],
        ['templates', '周期与责任人', templates.length],
      ].map(([value, label, count]) => <button key={value} type="button" role="tab" aria-selected={tab === value} className={tab === value ? 'active' : ''} onClick={() => setTab(value as Tab)}>
        {label}{Number(count) > 0 && <span>{count}</span>}
      </button>)}
    </div>

    {initializing ? <Card><EmptyState title="正在初始化例行工作" description="首次打开会建立可修改的建议模板，不会生成任何已完成记录。" /></Card> : <>
      {tab === 'workbench' && <Card className="routine-list-card">
        <div className="routine-filters">
          <div className="routine-filter-group">
            {([
              ['ACTION', '待办理'], ['OVERDUE', '已逾期'], ['DUE_SOON', '即将到期'], ['DONE', '已完成/跳过'], ['ALL', '全部'],
            ] as Array<[StatusFilter, string]>).map(([value, label]) => <button key={value} className={status === value ? 'active' : ''} onClick={() => setStatus(value)}>{label}</button>)}
          </div>
          <div className="routine-filter-selects">
            <select className="select" value={frequency} aria-label="按周期筛选" onChange={(event) => setFrequency(event.target.value as typeof frequency)}>
              <option value="ALL">全部周期</option>
              {(['DAILY', 'WEEKLY', 'MONTHLY', 'QUARTERLY', 'YEARLY'] as const).map((item) => <option key={item} value={item}>{ROUTINE_FREQUENCY_LABELS[item]}</option>)}
            </select>
            <select className="select" value={category} aria-label="按类别筛选" onChange={(event) => setCategory(event.target.value as typeof category)}>
              <option value="ALL">全部类别</option>
              {Object.entries(ROUTINE_CATEGORY_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>
            <select className="select" value={assignee} aria-label="按责任人筛选" onChange={(event) => setAssignee(event.target.value)}>
              <option value="ALL">全部责任人</option>
              {users.map((user) => <option key={user.id} value={user.id}>{user.name}</option>)}
            </select>
          </div>
        </div>
        <div className="table-wrap">
          <table className="data-table routine-task-table">
            <thead><tr><th>事项 / 周期</th><th>类别</th><th>责任人</th><th>截止日期</th><th>状态</th><th>执行记录</th><th className="numeric">操作</th></tr></thead>
            <tbody>
              {filteredTasks.map((task) => {
                const state = task.state;
                const overdueDays = state === 'OVERDUE' ? daysBetween(task.dueDate, today) : 0;
                return <tr key={task.id} className={state === 'OVERDUE' ? 'is-overdue' : ''}>
                  <td className="routine-task-title"><strong>{task.title}</strong><div className="cell-secondary">{ROUTINE_FREQUENCY_LABELS[task.frequency]} · {task.periodStart} 至 {task.periodEnd}{task.requiredEvidence ? ' · 需结果/凭证' : ''}</div></td>
                  <td><Badge tone={CATEGORY_TONE[task.category]}>{ROUTINE_CATEGORY_LABELS[task.category]}</Badge></td>
                  <td>{userName(task.assigneeId)}</td>
                  <td className={state === 'OVERDUE' ? 'text-red' : ''}><strong>{task.dueDate}</strong>{overdueDays > 0 && <div className="cell-secondary">逾期 {overdueDays} 天</div>}</td>
                  <td><RoutineStateBadge state={state} /></td>
                  <td className="routine-result-cell">{task.status === 'PENDING' ? '—' : <><span>{task.result || task.exceptionReason || (task.status === 'SKIPPED' ? task.exceptionReason : '已完成')}</span><div className="cell-secondary">{task.completedDate} · {userName(task.completedBy)}</div></>}
                    {task.disinfectionLink && <div className="routine-attachments"><button type="button" onClick={() => navigate(task.disinfectionLink!.entityType === 'CYCLE' ? `/disinfection/records?cycleId=${encodeURIComponent(task.disinfectionLink!.entityId)}` : `/disinfection/monitoring?monitoringId=${encodeURIComponent(task.disinfectionLink!.entityId)}`)}><ShieldCheck size={12} />{task.disinfectionLink.label}</button></div>}
                    {!!task.attachments.length && <div className="routine-attachments">{task.attachments.map((file) => <button key={file.id} type="button" title={`下载 ${file.fileName}`} onClick={() => void downloadRoutineAttachment(file).catch((error) => toast(error.message, 'error'))}><Paperclip size={12} />{file.fileName}</button>)}</div>}
                  </td>
                  <td className="cell-actions routine-row-actions">
                    {task.status === 'PENDING' && <>
                      <Button size="sm" variant="primary" icon={<CheckCircle2 size={13} />} onClick={() => setSelectedTask(task)}>记录办理</Button>
                      <Button size="sm" variant="link" onClick={() => setSkipTask(task)}>不适用</Button>
                    </>}
                    {task.status !== 'PENDING' && <Button size="sm" variant="link" icon={<RotateCcw size={12} />} onClick={() => setReopenTask(task)}>重开</Button>}
                  </td>
                </tr>;
              })}
              {!filteredTasks.length && <TableEmpty colSpan={7} text="当前筛选下没有事项；可切换状态或周期查看历史记录" />}
            </tbody>
          </table>
        </div>
      </Card>}

      {tab === 'training' && <TrainingArchive
        trainings={trainings} users={users} userName={userName} today={today}
        onNew={() => setTrainingModal('NEW')}
        onEdit={(item) => setTrainingModal(item)}
        onComplete={setCompletingTraining}
        onDownload={(file) => void downloadRoutineAttachment(file).catch((error) => toast(error.message, 'error'))}
      />}

      {tab === 'reports' && <ReportArchive tasks={reportTasks} userName={userName} onOpen={openReport} onDownload={(file) => void downloadRoutineAttachment(file).catch((error) => toast(error.message, 'error'))} />}

      {tab === 'templates' && <Card>
        <div className="routine-template-head"><div><strong>周期工作模板</strong><span>修改只影响之后生成的周期；已完成记录保留当时快照。</span></div><Button size="sm" variant="primary" icon={<Plus size={14} />} onClick={() => setEditingTemplate('NEW')}>新增事项</Button></div>
        <div className="table-wrap"><table className="data-table">
          <thead><tr><th>事项</th><th>类别</th><th>周期 / 截止</th><th>提前提醒</th><th>默认责任人</th><th>凭证要求</th><th>状态</th><th>操作</th></tr></thead>
          <tbody>{templates.map((template) => <tr key={template.id}>
            <td><strong>{template.name}</strong><div className="cell-secondary routine-instruction">{template.instructions || '未填写操作说明'}</div></td>
            <td>{ROUTINE_CATEGORY_LABELS[template.category]}</td>
            <td>{ROUTINE_FREQUENCY_LABELS[template.frequency]}<div className="cell-secondary">周期结束{template.dueOffsetDays > 0 ? ` +${template.dueOffsetDays} 天` : template.dueOffsetDays < 0 ? ` ${template.dueOffsetDays} 天` : '当日'}</div></td>
            <td>{template.leadDays} 天</td><td>{userName(template.assigneeId)}</td><td>{template.requiredEvidence ? '结果/附件' : '建议填写'}</td>
            <td><Badge tone={template.active ? 'green' : 'gray'}>{template.active ? '启用' : '停用'}</Badge></td>
            <td><Button size="sm" variant="link" icon={<Settings2 size={13} />} onClick={() => setEditingTemplate(template)}>编辑</Button></td>
          </tr>)}</tbody>
        </table></div>
      </Card>}
    </>}

    <TaskCompletionModal task={selectedTask} users={users} userName={userName} onClose={() => setSelectedTask(undefined)} onSaved={() => setSelectedTask(undefined)} onOpenDisinfection={(link) => navigate(link.entityType === 'CYCLE' ? `/disinfection/records?cycleId=${encodeURIComponent(link.entityId)}` : `/disinfection/monitoring?monitoringId=${encodeURIComponent(link.entityId)}`)} />
    <ReasonModal task={skipTask} mode="skip" onClose={() => setSkipTask(undefined)} onSaved={() => setSkipTask(undefined)} />
    <ReasonModal task={reopenTask} mode="reopen" onClose={() => setReopenTask(undefined)} onSaved={() => setReopenTask(undefined)} />
    <TemplateModal template={editingTemplate} users={users} onClose={() => setEditingTemplate(undefined)} />
    <TrainingModal training={trainingModal} users={users} onClose={() => setTrainingModal(undefined)} />
    <CompleteTrainingModal training={completingTraining} onClose={() => setCompletingTraining(undefined)} onSaved={() => setCompletingTraining(undefined)} />
  </div>;
}

function RoutineStat({ label, value, suffix, hint, tone, icon }: { label: string; value: number | null; suffix?: string; hint: string; tone: string; icon: React.ReactNode }) {
  return <div className={`routine-stat is-${tone}`}><span className="routine-stat-icon">{icon}</span><div><span>{label}</span><strong>{value === null ? '—' : value}<small>{suffix ?? '项'}</small></strong><em>{hint}</em></div></div>;
}

function RoutineStateBadge({ state }: { state: string }) {
  if (state === 'DONE') return <Badge tone="green">已完成</Badge>;
  if (state === 'SKIPPED') return <Badge tone="gray">不适用/跳过</Badge>;
  if (state === 'OVERDUE') return <Badge tone="red">已逾期</Badge>;
  if (state === 'DUE_SOON') return <Badge tone="orange">即将到期</Badge>;
  return <Badge tone="blue">待办理</Badge>;
}

function TaskCompletionModal({ task, users, userName, onClose, onSaved, onOpenDisinfection }: { task?: RoutineTask; users: ReturnType<typeof useSession>['users']; userName: (id?: string) => string; onClose: () => void; onSaved: () => void; onOpenDisinfection: (link: NonNullable<RoutineTask['disinfectionLink']>) => void }) {
  const { currentUser } = useSession();
  const { toast } = useToast();
  const [result, setResult] = useState('');
  const [exception, setException] = useState('');
  const [date, setDate] = useState(todayLocal());
  const [files, setFiles] = useState<File[]>([]);
  const [linkType, setLinkType] = useState<'CYCLE' | 'MONITORING'>('CYCLE');
  const [linkId, setLinkId] = useState('');
  const [saving, setSaving] = useState(false);
  const cycles = useLiveQuery(() => db.disinfectionCycles.toArray(), [], []) ?? [];
  const monitoring = useLiveQuery(() => db.disinfectionMonitoring.toArray(), [], []) ?? [];
  useEffect(() => { setResult(''); setException(''); setDate(todayLocal()); setFiles([]); setLinkType(task?.disinfectionLink?.entityType ?? 'CYCLE'); setLinkId(task?.disinfectionLink?.entityId ?? ''); }, [task?.id]);
  if (!task) return null;
  const linkRows = linkType === 'CYCLE' ? cycles : monitoring;
  const selectedLink = linkRows.find((item) => item.id === linkId);
  const linkLabel = selectedLink && ('cycleNo' in selectedLink ? selectedLink.cycleNo : selectedLink.monitoringNo);
  const disinfectionLink = linkId && linkLabel ? { entityType: linkType, entityId: linkId, label: linkLabel } as RoutineTask['disinfectionLink'] : undefined;
  const submit = async () => {
    setSaving(true);
    try {
      await completeRoutineTask(task.id, { result, exceptionReason: exception, completedDate: date, attachments: files, disinfectionLink }, currentUser!.id);
      toast('执行记录已保存'); onSaved();
    } catch (error) { toast(error instanceof Error ? error.message : '保存失败', 'error'); }
    finally { setSaving(false); }
  };
  return <Modal open onClose={onClose} title="记录例行工作办理" width={600} footer={<><Button onClick={onClose}>取消</Button><Button variant="primary" loading={saving} onClick={() => void submit()}>保存执行记录</Button></>}>
    <Notice tone="blue">{task.title} · 截止 {task.dueDate} · 默认责任人 {userName(task.assigneeId)}</Notice>
    {task.instructions && <p className="routine-modal-instruction">{task.instructions}</p>}
    <div className="form-grid">
      <Field label="实际完成日期" required><input className="input" type="date" max={todayLocal()} value={date} onChange={(event) => setDate(event.target.value)} /></Field>
      <Field label="办理人"><input className="input" value={currentUser?.name ?? ''} disabled /></Field>
      <Field label="执行结果 / 记录" required={task.requiredEvidence} className="span-2"><textarea className="textarea" rows={4} value={result} onChange={(event) => setResult(event.target.value)} placeholder="如：已完成并核对批次；记录设备编号、检测结果、交接单号或异常处置。不要只写“已完成”而遗漏需要追溯的数值。" /></Field>
      <Field label="异常与整改（如有）" className="span-2"><textarea className="textarea" rows={3} value={exception} onChange={(event) => setException(event.target.value)} placeholder="记录异常、隔离/停用、复查、责任人及后续期限；无异常可留空" /></Field>
      {task.category === 'INFECTION' && <Field label="关联消毒记录（可选）" className="span-2" hint="只建立跳转关联，不会自动修改批次结果、监测结论或放行状态。">
        <div className="routine-disinfection-link">
          <select className="select" value={linkType} onChange={(event) => { setLinkType(event.target.value as 'CYCLE' | 'MONITORING'); setLinkId(''); }}><option value="CYCLE">消毒 / 灭菌批次</option><option value="MONITORING">监测记录</option></select>
          <select className="select" value={linkId} onChange={(event) => setLinkId(event.target.value)}><option value="">不关联具体记录</option>{linkRows.filter((item) => !item.deletedAt).slice(0, 200).map((item) => <option key={item.id} value={item.id}>{'cycleNo' in item ? item.cycleNo : item.monitoringNo} · {item.result} · {('startedAt' in item ? item.startedAt : item.sampledAt).slice(0, 16).replace('T', ' ')}</option>)}</select>
          {disinfectionLink && <Button size="sm" icon={<ShieldCheck size={13} />} onClick={() => onOpenDisinfection(disinfectionLink)}>打开核对</Button>}
        </div>
      </Field>}
      {task.disinfectionLink && !disinfectionLink && <Notice tone="gray">上次关联：{task.disinfectionLink.label}。当前记录可能已删除；本次保存可重新选择。</Notice>}
      <Field label="凭证附件" className="span-2" hint="单个文件不超过 20 MB；照片、PDF、表格均可，随本地备份保存。">
        <div className="routine-file-actions">
          <input className="input" type="file" multiple onChange={(event) => setFiles(Array.from(event.target.files ?? []))} />
          <WechatPickButton onPick={(picked) => setFiles((current) => [...current, ...picked])} />
        </div>
      </Field>
    </div>
    {!!files.length && <div className="routine-file-list">{files.map((file) => <span key={`${file.name}-${file.size}`}><Paperclip size={12} />{file.name}</span>)}</div>}
    <div className="cell-secondary routine-modal-foot">当前登录人：{users.find((user) => user.id === currentUser?.id)?.name ?? '—'}。保存后仍可通过“重开”填写更正原因，原审计记录保留。</div>
  </Modal>;
}

function ReasonModal({ task, mode, onClose, onSaved }: { task?: RoutineTask; mode: 'skip' | 'reopen'; onClose: () => void; onSaved: () => void }) {
  const { currentUser } = useSession();
  const { toast } = useToast();
  const [reason, setReason] = useState('');
  const [saving, setSaving] = useState(false);
  useEffect(() => setReason(''), [task?.id]);
  if (!task) return null;
  const submit = async () => {
    if (!reason.trim()) { toast('请填写原因', 'error'); return; }
    setSaving(true);
    try {
      if (mode === 'skip') await skipRoutineTask(task.id, reason, currentUser!.id);
      else await reopenRoutineTask(task.id, reason, currentUser!.id);
      toast(mode === 'skip' ? '已记录不适用原因' : '事项已重新打开'); onSaved();
    } catch (error) { toast(error instanceof Error ? error.message : '保存失败', 'error'); }
    finally { setSaving(false); }
  };
  return <Modal open onClose={onClose} title={mode === 'skip' ? '标记不适用 / 跳过' : '重新打开执行记录'} width={480} footer={<><Button onClick={onClose}>取消</Button><Button variant={mode === 'skip' ? 'danger' : 'primary'} loading={saving} onClick={() => void submit()}>{mode === 'skip' ? '确认跳过' : '确认重开'}</Button></>}>
    <Field label="原因（必填）" required><textarea className="textarea" rows={4} value={reason} onChange={(event) => setReason(event.target.value)} placeholder={mode === 'skip' ? '如：本门诊无该类设施，经负责人确认停用；或该事项由其他机构统一办理，附协议/说明。' : '说明需要更正或重新办理的原因；原记录不会从审计中删除。'} /></Field>
  </Modal>;
}

function TemplateModal({ template, users, onClose }: { template?: RoutineTaskTemplate | 'NEW'; users: ReturnType<typeof useSession>['users']; onClose: () => void }) {
  const { currentUser } = useSession();
  const { toast } = useToast();
  const editing = template && template !== 'NEW' ? template : undefined;
  const [form, setForm] = useState({
    name: editing?.name ?? '', category: editing?.category ?? 'INFECTION' as RoutineCategory,
    frequency: editing?.frequency ?? 'MONTHLY' as Exclude<RoutineFrequency, 'ONCE'>,
    dueOffsetDays: editing?.dueOffsetDays ?? 0, leadDays: editing?.leadDays ?? 7,
    assigneeId: editing?.assigneeId ?? currentUser?.id ?? '', instructions: editing?.instructions ?? '',
    requiredEvidence: editing?.requiredEvidence ?? true, active: editing?.active ?? true,
  });
  const [saving, setSaving] = useState(false);
  if (!template) return null;
  const submit = async () => {
    setSaving(true);
    try {
      await saveRoutineTemplate(form, currentUser!.id, editing?.id);
      toast('周期模板已保存'); onClose();
    } catch (error) { toast(error instanceof Error ? error.message : '保存失败', 'error'); }
    finally { setSaving(false); }
  };
  return <Modal open onClose={onClose} title={editing ? '编辑周期工作' : '新增例行工作'} width={620} footer={<><Button onClick={onClose}>取消</Button><Button variant="primary" loading={saving} onClick={() => void submit()}>保存模板</Button></>}>
    <div className="form-grid">
      <Field label="事项名称" required className="span-2"><input className="input" value={form.name} onChange={(event) => setForm({ ...form, name: event.target.value })} /></Field>
      <Field label="类别"><select className="select" value={form.category} onChange={(event) => setForm({ ...form, category: event.target.value as RoutineCategory })}>{Object.entries(ROUTINE_CATEGORY_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></Field>
      <Field label="重复周期"><select className="select" value={form.frequency} onChange={(event) => setForm({ ...form, frequency: event.target.value as typeof form.frequency })}>{(['DAILY', 'WEEKLY', 'MONTHLY', 'QUARTERLY', 'YEARLY'] as const).map((item) => <option key={item} value={item}>{ROUTINE_FREQUENCY_LABELS[item]}</option>)}</select></Field>
      <Field label="截止日偏移" hint="0=周期最后一天；月报填 5 表示次月 5 日"><input className="input" type="number" min={-31} max={60} value={form.dueOffsetDays} onChange={(event) => setForm({ ...form, dueOffsetDays: Number(event.target.value) })} /></Field>
      <Field label="提前提醒天数"><input className="input" type="number" min={0} max={90} value={form.leadDays} onChange={(event) => setForm({ ...form, leadDays: Number(event.target.value) })} /></Field>
      <Field label="默认责任人"><select className="select" value={form.assigneeId} onChange={(event) => setForm({ ...form, assigneeId: event.target.value })}><option value="">未指定</option>{users.map((user) => <option key={user.id} value={user.id}>{user.name} · {user.title}</option>)}</select></Field>
      <Field label="状态"><select className="select" value={form.active ? 'ACTIVE' : 'INACTIVE'} onChange={(event) => setForm({ ...form, active: event.target.value === 'ACTIVE' })}><option value="ACTIVE">启用</option><option value="INACTIVE">停用（不再生成新周期）</option></select></Field>
      <Field label="操作说明 / 记录要求" className="span-2"><textarea className="textarea" rows={4} value={form.instructions} onChange={(event) => setForm({ ...form, instructions: event.target.value })} placeholder="写清记录字段、设备/区域、异常上报和复核要求；不要填写密码或患者隐私。" /></Field>
      <label className="routine-check-line span-2"><input type="checkbox" checked={form.requiredEvidence} onChange={(event) => setForm({ ...form, requiredEvidence: event.target.checked })} />完成时必须填写结果说明或上传凭证</label>
    </div>
  </Modal>;
}

function TrainingArchive({ trainings, users, userName, today, onNew, onEdit, onComplete, onDownload }: {
  trainings: RoutineTraining[]; users: ReturnType<typeof useSession>['users']; userName: (id?: string) => string; today: string;
  onNew: () => void; onEdit: (item: RoutineTraining) => void; onComplete: (item: RoutineTraining) => void;
  onDownload: (file: RoutineTask['attachments'][number]) => void;
}) {
  const sorted = [...trainings].sort((a, b) => b.plannedDate.localeCompare(a.plannedDate));
  return <Card>
    <div className="routine-template-head"><div><strong><GraduationCap size={16} />员工培训指定与档案</strong><span>按员工保存主题、计划/完成日期、学时、考核、证书和签到/培训附件；复训到期单独提示。</span></div><Button size="sm" variant="primary" icon={<Plus size={14} />} onClick={onNew}>制定培训</Button></div>
    <div className="table-wrap"><table className="data-table">
      <thead><tr><th>员工</th><th>培训主题</th><th>计划日期</th><th>完成 / 学时</th><th>讲师 / 证书</th><th>复训到期</th><th>附件</th><th>操作</th></tr></thead>
      <tbody>{sorted.map((item) => <tr key={item.id}>
        <td><strong>{userName(item.employeeId)}</strong><div className="cell-secondary">{users.find((user) => user.id === item.employeeId)?.title}</div></td>
        <td><strong>{item.title}</strong>{item.content && <div className="cell-secondary routine-instruction">{item.content}</div>}</td>
        <td className={item.status === 'PLANNED' && item.plannedDate < today ? 'text-red' : ''}>{item.plannedDate}{item.status === 'PLANNED' && item.plannedDate < today && <div className="cell-secondary">计划已过期</div>}</td>
        <td>{item.completedDate ?? '—'}<div className="cell-secondary">{item.hours ? `${item.hours} 学时` : item.status === 'PLANNED' ? '待完成' : '未填学时'}</div></td>
        <td>{item.trainer ?? '—'}<div className="cell-secondary">{item.certificateNo || item.result || ''}</div></td>
        <td className={item.nextDueDate && item.nextDueDate < today ? 'text-orange' : ''}>{item.nextDueDate ?? '—'}</td>
        <td><div className="routine-attachments">{item.attachments.map((file) => <button key={file.id} type="button" onClick={() => onDownload(file)}><Download size={12} />{file.fileName}</button>)}</div>{!item.attachments.length && '—'}</td>
        <td className="cell-actions">{item.status === 'PLANNED' && <Button size="sm" variant="primary" onClick={() => onComplete(item)}>完成归档</Button>}<Button size="sm" variant="link" onClick={() => onEdit(item)}>编辑</Button></td>
      </tr>)}{!sorted.length && <TableEmpty colSpan={8} text="还没有培训计划；可先指定员工和主题，完成后上传签到、考核或证书" />}</tbody>
    </table></div>
  </Card>;
}

function TrainingModal({ training, users, onClose }: { training?: RoutineTraining | 'NEW'; users: ReturnType<typeof useSession>['users']; onClose: () => void }) {
  const { currentUser } = useSession();
  const { toast } = useToast();
  const editing = training && training !== 'NEW' ? training : undefined;
  const [form, setForm] = useState({
    employeeId: editing?.employeeId ?? '', title: editing?.title ?? '', plannedDate: editing?.plannedDate ?? todayLocal(),
    trainer: editing?.trainer ?? '', hours: editing?.hours ?? 1, content: editing?.content ?? '', nextDueDate: editing?.nextDueDate ?? '',
  });
  if (!training) return null;
  const submit = async () => {
    try {
      await saveRoutineTraining({ ...form, id: editing?.id }, currentUser!.id);
      toast('培训计划已保存'); onClose();
    } catch (error) { toast(error instanceof Error ? error.message : '保存失败', 'error'); }
  };
  return <Modal open onClose={onClose} title={editing ? '编辑培训计划' : '指定培训计划'} width={580} footer={<><Button onClick={onClose}>取消</Button><Button variant="primary" onClick={() => void submit()}>保存</Button></>}>
    <div className="form-grid">
      <Field label="受训员工" required><select className="select" value={form.employeeId} onChange={(event) => setForm({ ...form, employeeId: event.target.value })}><option value="">请选择员工</option>{users.map((user) => <option key={user.id} value={user.id}>{user.name} · {user.title}</option>)}</select></Field>
      <Field label="培训主题" required><input className="input" value={form.title} onChange={(event) => setForm({ ...form, title: event.target.value })} placeholder="如：灭菌器生物监测异常处置、医疗废物交接" /></Field>
      <Field label="计划日期" required><input className="input" type="date" value={form.plannedDate} onChange={(event) => setForm({ ...form, plannedDate: event.target.value })} /></Field>
      <Field label="讲师 / 培训机构"><input className="input" value={form.trainer} onChange={(event) => setForm({ ...form, trainer: event.target.value })} /></Field>
      <Field label="学时"><input className="input" type="number" min={0} step={0.5} value={form.hours} onChange={(event) => setForm({ ...form, hours: Number(event.target.value) })} /></Field>
      <Field label="下次复训日期"><input className="input" type="date" value={form.nextDueDate} onChange={(event) => setForm({ ...form, nextDueDate: event.target.value })} /></Field>
      <Field label="培训内容 / 考核要求" className="span-2"><textarea className="textarea" rows={4} value={form.content} onChange={(event) => setForm({ ...form, content: event.target.value })} /></Field>
    </div>
  </Modal>;
}

function CompleteTrainingModal({ training, onClose, onSaved }: { training?: RoutineTraining; onClose: () => void; onSaved: () => void }) {
  const { currentUser } = useSession();
  const { toast } = useToast();
  const [date, setDate] = useState(todayLocal());
  const [result, setResult] = useState('');
  const [certificateNo, setCertificateNo] = useState('');
  const [nextDueDate, setNextDueDate] = useState('');
  const [files, setFiles] = useState<File[]>([]);
  useEffect(() => { setDate(todayLocal()); setResult(''); setCertificateNo(''); setNextDueDate(training?.nextDueDate ?? ''); setFiles([]); }, [training?.id]);
  if (!training) return null;
  const submit = async () => {
    try {
      await completeRoutineTraining(training.id, { completedDate: date, result, certificateNo, nextDueDate, files }, currentUser!.id);
      toast('培训档案已完成归档'); onSaved();
    } catch (error) { toast(error instanceof Error ? error.message : '保存失败', 'error'); }
  };
  return <Modal open onClose={onClose} title="完成培训并归档" width={560} footer={<><Button onClick={onClose}>取消</Button><Button variant="primary" onClick={() => void submit()}>保存档案</Button></>}>
    <Notice tone="blue">{training.title} · 计划 {training.plannedDate}</Notice>
    <div className="form-grid" style={{ marginTop: 12 }}>
      <Field label="实际完成日期" required><input className="input" type="date" max={todayLocal()} value={date} onChange={(event) => setDate(event.target.value)} /></Field>
      <Field label="证书编号（如有）"><input className="input" value={certificateNo} onChange={(event) => setCertificateNo(event.target.value)} /></Field>
      <Field label="考核 / 培训结果" className="span-2"><textarea className="textarea" rows={3} value={result} onChange={(event) => setResult(event.target.value)} placeholder="记录签到、考核成绩、是否需补训等" /></Field>
      <Field label="下次复训日期"><input className="input" type="date" value={nextDueDate} onChange={(event) => setNextDueDate(event.target.value)} /></Field>
      <Field label="签到 / 考核 / 证书附件">
        <div className="routine-file-actions">
          <input className="input" type="file" multiple onChange={(event) => setFiles(Array.from(event.target.files ?? []))} />
          <WechatPickButton onPick={(picked) => setFiles((current) => [...current, ...picked])} />
        </div>
      </Field>
    </div>
  </Modal>;
}

function ReportArchive({ tasks, userName, onOpen, onDownload }: { tasks: RoutineTask[]; userName: (id?: string) => string; onOpen: (task: RoutineTask) => void; onDownload: (file: RoutineTask['attachments'][number]) => void }) {
  const reports = [...tasks].sort((a, b) => b.dueDate.localeCompare(a.dueDate));
  return <Card>
    <div className="routine-template-head"><div><strong><FileText size={16} />报表填写与归档</strong><span>这里管理报表填报事项和已归档凭证，不替代法定申报系统。可从运营分析导出真实数据后上传，或填写线下报送编号。</span></div><Button size="sm" variant="primary" onClick={() => onOpen(tasks.find((item) => item.status === 'PENDING') ?? tasks[0])} disabled={!tasks.length}>办理最近报表</Button></div>
    <div className="routine-report-grid">
      {reports.slice(0, 12).map((task) => <article key={task.id} className={`routine-report-card is-${routineTaskState(task, todayLocal())}`}>
        <div><Badge tone={task.status === 'DONE' ? 'green' : task.status === 'SKIPPED' ? 'gray' : task.dueDate < todayLocal() ? 'red' : 'blue'}>{task.status === 'DONE' ? '已填报/归档' : task.status === 'SKIPPED' ? '不适用' : '待填报'}</Badge><span>{ROUTINE_FREQUENCY_LABELS[task.frequency]}</span></div>
        <h3>{task.title}</h3><p>截止 {task.dueDate} · {userName(task.assigneeId)}</p>
        {task.result && <p className="routine-report-result">{task.result}</p>}
        <div className="routine-attachments">{task.attachments.map((file) => <button key={file.id} type="button" onClick={() => onDownload(file)}><Download size={12} />{file.fileName}</button>)}</div>
        <Button size="sm" variant={task.status === 'PENDING' ? 'primary' : 'ghost'} onClick={() => onOpen(task)}>{task.status === 'PENDING' ? '填写/上传' : '查看或补充'}</Button>
      </article>)}
      {!reports.length && <EmptyState compact title="暂无报表事项" description="在“周期与责任人”中启用或新增报表模板后，这里会按周期生成待办。" />}
    </div>
  </Card>;
}
