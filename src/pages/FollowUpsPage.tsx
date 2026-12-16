import React, { useEffect, useMemo, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useLiveQuery } from 'dexie-react-hooks';
import { CalendarCheck, Check, Plus, XCircle } from 'lucide-react';
import { db } from '@/data/db';
import { followUpTypeLabel, FOLLOW_UP_STATUS } from '@/domain/labels';
import type { FollowUp } from '@/domain/types';
import { cancelFollowUp, formatFollowUpTime } from '@/services/followUpService';
import { FollowUpExecutionModal } from '@/components/FollowUpExecutionModal';
import { FollowUpPlanModal } from '@/components/FollowUpPlanModal';
import { todayLocal } from '@/services/id';
import { useSession } from '@/services/session';
import { Badge, Button, Field, Modal, PageHeader, TableEmpty, useToast, Card } from '@/components/ui';

export function FollowUpsPage() {
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const dueScope = params.get('due') === 'today' ? 'today' : 'all';
  const requestedFrom = params.get('from');
  const requestedTo = params.get('to');
  const { currentUser, users } = useSession();
  const { toast } = useToast();
  const [filter, setFilter] = useState(() => {
    const requested = params.get('status');
    return requested && ['ALL', 'PENDING', 'DONE', 'CANCELLED'].includes(requested) ? requested : 'PENDING';
  });
  const [createOpen, setCreateOpen] = useState(false);
  const [completing, setCompleting] = useState<FollowUp>();

  useEffect(() => {
    if (params.get('new') !== '1') return;
    setCreateOpen(true);
    const next = new URLSearchParams(params);
    next.delete('new');
    setParams(next, { replace: true });
  }, [params, setParams]);
  const [cancelling, setCancelling] = useState<FollowUp>();
  const [cancelReason, setCancelReason] = useState('');
  const followUps = useLiveQuery(() => db.followUps.reverse().sortBy('dueDate'), [], []) ?? [];
  const patients = useLiveQuery(() => db.patients.toArray(), [], []) ?? [];
  const patientMap = new Map(patients.map((p) => [p.id, p]));
  const today = todayLocal();

  const display = useMemo(() => followUps.map((follow) => ({
    ...follow,
    displayStatus: follow.status === 'PENDING' && follow.dueDate.slice(0, 10) < today ? 'OVERDUE' as const : follow.status,
  })).filter((follow) => filter === 'ALL' || (filter === 'PENDING' ? ['PENDING', 'OVERDUE'].includes(follow.displayStatus) : follow.displayStatus === filter))
    .filter((follow) => dueScope !== 'today' || follow.dueDate.slice(0, 10) === today)
    .filter((follow) => !requestedFrom || follow.dueDate.slice(0, 10) >= requestedFrom)
    .filter((follow) => !requestedTo || follow.dueDate.slice(0, 10) <= requestedTo), [followUps, filter, today, dueScope, requestedFrom, requestedTo]);

  const cancel = async () => {
    if (!cancelling) return;
    try {
      await cancelFollowUp(cancelling.id, cancelReason, currentUser!.id);
      toast('随访已取消并记录原因'); setCancelling(undefined); setCancelReason('');
    } catch (error) { toast(error instanceof Error ? error.message : '取消失败', 'error'); }
  };

  return <>
    <PageHeader title="随访与提醒" description="到期未完成仅在界面标记“已逾期”，不自动修改原始状态；完成随访必须记录结果。"
      actions={<Button variant="primary" icon={<Plus size={15} />} onClick={() => setCreateOpen(true)}>新建随访</Button>} />
    <div className="metric-grid four" style={{ marginBottom: 14 }}>
      <Stat label="待随访（含逾期）" value={followUps.filter((f) => f.status === 'PENDING').length} />
      <Stat label="已逾期" value={followUps.filter((f) => f.status === 'PENDING' && f.dueDate.slice(0, 10) < today).length} danger />
      <Stat label="本周到期" value={followUps.filter((f) => f.status === 'PENDING' && f.dueDate.slice(0, 10) >= today && f.dueDate.slice(0, 10) <= addDays(today, 7)).length} />
      <Stat label="已完成" value={followUps.filter((f) => f.status === 'DONE').length} success />
    </div>
    <Card>
      <div className="card-body" style={{ paddingBottom: 13 }}>
        <div className="toolbar">{[
          ['PENDING', '待处理'], ['OVERDUE', '已逾期'], ['DONE', '已完成'], ['CANCELLED', '已取消'], ['ALL', '全部'],
        ].map(([value, label]) => <Button key={value} size="sm" variant={filter === value ? 'primary' : 'secondary'} onClick={() => setFilter(value)}>{label}</Button>)}
          <div className="toolbar-spacer" />
          <Button size="sm" variant={dueScope === 'today' ? 'primary' : 'secondary'} onClick={() => { const next = new URLSearchParams(params); if (dueScope === 'today') next.delete('due'); else next.set('due', 'today'); setParams(next, { replace: true }); }}>今日到期</Button>
          <span className="cell-secondary">随访不会自动向患者发送消息</span>
        </div>
      </div>
      <table className="data-table">
        <thead><tr><th>计划日期</th><th>患者</th><th>类型</th><th>事项</th><th>负责人</th><th>状态</th><th>完成结果</th><th>操作</th></tr></thead>
        <tbody>{display.map((follow) => {
          const patient = patientMap.get(follow.patientId);
          const status = follow.displayStatus;
          return <tr key={follow.id}>
            <td><strong className={status === 'OVERDUE' ? 'text-red' : ''}>{formatFollowUpTime(follow.dueDate)}</strong>{status === 'OVERDUE' && <div className="cell-secondary">逾期 {daysOverdue(follow.dueDate, today)} 天</div>}</td>
            <td><button className="patient-link" onClick={() => navigate(`/patients/${follow.patientId}`)}>{patient?.name ?? '未知'}</button><div className="cell-secondary">{patient?.chartNo}</div></td>
            <td>{followUpTypeLabel(follow)}</td><td style={{ maxWidth: 300 }}>{follow.note || follow.contentName || follow.projectName || '—'}</td><td>{users.find((u) => u.id === follow.assigneeId)?.name ?? '未分配'}</td>
            <td><Badge tone={FOLLOW_UP_STATUS[status].tone as never}>{FOLLOW_UP_STATUS[status].label}</Badge></td>
            <td style={{ maxWidth: 250 }}>{follow.result || follow.cancelReason || '—'}</td>
            <td className="cell-actions">{follow.status === 'PENDING' && <><Button size="sm" variant="primary" icon={<Check size={13} />} onClick={() => setCompleting(follow)}>记录结果</Button><Button variant="link" size="sm" onClick={() => setCancelling(follow)}>取消</Button></>}{follow.status !== 'PENDING' && <Button variant="link" size="sm" onClick={() => setCompleting(follow)}>查看</Button>}<Button variant="link" size="sm" onClick={() => navigate(`/patients/${follow.patientId}`)}>患者</Button></td>
          </tr>;
        })}{!display.length && <TableEmpty colSpan={8} text="当前没有需要处理的随访任务" />}</tbody>
      </table>
    </Card>

    <FollowUpPlanModal open={createOpen} onClose={() => setCreateOpen(false)} />

    <FollowUpExecutionModal target={completing} patient={completing ? patientMap.get(completing.patientId) : undefined} onClose={() => setCompleting(undefined)} />

    <Modal open={!!cancelling} onClose={() => setCancelling(undefined)} title="取消随访" width={480}
      footer={<><Button onClick={() => setCancelling(undefined)}>返回</Button><Button variant="danger" onClick={cancel}>确认取消</Button></>}>
      <Field label="取消原因" required><textarea className="textarea" value={cancelReason} onChange={(e) => setCancelReason(e.target.value)} placeholder="取消不会删除任务，原因保留可追溯" /></Field>
    </Modal>
  </>;
}

function Stat({ label, value, danger, success }: { label: string; value: number; danger?: boolean; success?: boolean }) {
  return <div className="metric" style={{ padding: '11px 14px' }}><div className="metric-label">{label}</div><div className={`metric-value ${danger && value ? 'text-red' : success ? 'text-green' : ''}`} style={{ fontSize: 21 }}>{value}<small>项</small></div></div>;
}
function addDays(date: string, days: number) { const d = new Date(`${date.slice(0, 10)}T00:00:00`); d.setDate(d.getDate() + days); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; }
function daysOverdue(due: string, today: string) { return Math.max(0, Math.round((new Date(`${today}T00:00:00`).getTime() - new Date(`${due.slice(0, 10)}T00:00:00`).getTime()) / 86400000)); }
export function FollowUpIcon() { return <CalendarCheck size={16} />; }
export function FollowUpCheck() { return <Check size={14} />; }
export function FollowUpCancel() { return <XCircle size={14} />; }
