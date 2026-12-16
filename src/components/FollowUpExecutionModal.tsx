import { useEffect, useMemo, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { CalendarClock, ChevronDown } from 'lucide-react';
import { db } from '@/data/db';
import type {
  FollowUp, FollowUpContactMethod, FollowUpOutcome, Patient,
} from '@/domain/types';
import { followUpTypeLabel } from '@/domain/labels';
import { useSession } from '@/services/session';
import { ageFromBirthDate, formatDate } from '@/services/id';
import {
  completeFollowUp, formatFollowUpTime, normalizeLocalDateTime, rescheduleFollowUp,
} from '@/services/followUpService';
import { Badge, Button, Field, Modal, Notice, useToast } from '@/components/ui';
import { DateTimePicker } from '@/components/DateTimePicker';

const CONTACT_LABELS: Record<FollowUpContactMethod, string> = {
  PHONE: '电话', WECHAT: '微信', SMS: '短信', IN_PERSON: '到院 / 当面', OTHER: '其他方式',
};
const OUTCOME_LABELS: Record<FollowUpOutcome, string> = {
  CONNECTED: '已接通 / 已沟通',
  NO_ANSWER: '电话未接 / 未联系上',
  REJECTED: '拒绝回访 / 暂不沟通',
  APPOINTED: '已预约到院',
  NEEDS_FOLLOW_UP: '需继续跟进',
  OTHER: '其他结果',
};
const STATUS_LABELS = { PENDING: '未回访', DONE: '已回访', CANCELLED: '已取消' } as const;

function nowLocalInput(): string {
  const date = new Date();
  date.setSeconds(0, 0);
  const offset = date.getTimezoneOffset() * 60_000;
  return new Date(date.getTime() - offset).toISOString().slice(0, 16);
}

function addDaysLocal(days: number): string {
  const date = new Date();
  date.setDate(date.getDate() + days);
  date.setHours(9, 0, 0, 0);
  const offset = date.getTimezoneOffset() * 60_000;
  return new Date(date.getTime() - offset).toISOString().slice(0, 16);
}

function statusOf(item: FollowUp): keyof typeof STATUS_LABELS {
  if (item.status === 'DONE') return 'DONE';
  if (item.status === 'CANCELLED') return 'CANCELLED';
  return 'PENDING';
}

export function FollowUpExecutionModal({ target, patient: patientProp, onClose, onSaved }: {
  target?: FollowUp | null;
  patient?: Patient;
  onClose: () => void;
  onSaved?: () => void;
}) {
  const { currentUser, users } = useSession();
  const { toast } = useToast();
  const [selectedId, setSelectedId] = useState(target?.id ?? '');
  const [historyFilter, setHistoryFilter] = useState<'ALL' | keyof typeof STATUS_LABELS>('ALL');
  const [collapsedHistoryIds, setCollapsedHistoryIds] = useState<Set<string>>(() => new Set());
  const [actualById, setActualById] = useState('');
  const [actualAt, setActualAt] = useState(nowLocalInput());
  const [contactMethod, setContactMethod] = useState<FollowUpContactMethod | ''>('');
  const [outcome, setOutcome] = useState<FollowUpOutcome | ''>('');
  const [result, setResult] = useState('');
  const [nextDueDate, setNextDueDate] = useState('');
  const [showReschedule, setShowReschedule] = useState(false);
  const [rescheduleAt, setRescheduleAt] = useState('');
  const [rescheduleReason, setRescheduleReason] = useState('');
  const [saving, setSaving] = useState(false);

  const patientId = target?.patientId;
  const loadedPatient = useLiveQuery(() => patientId ? db.patients.get(patientId) : undefined, [patientId]);
  const patient = patientProp ?? loadedPatient;
  const history = useLiveQuery(
    () => patientId ? db.followUps.where('patientId').equals(patientId).and((item) => !item.deletedAt).toArray() : [],
    [patientId], [] as FollowUp[],
  ) ?? [];
  const encounters = useLiveQuery(
    () => patientId ? db.encounters.where('patientId').equals(patientId).toArray() : [],
    [patientId], [],
  ) ?? [];
  const current = history.find((item) => item.id === selectedId) ?? target ?? null;

  useEffect(() => {
    if (!target) return;
    setSelectedId(target.id);
    setActualById(currentUser?.id ?? target.completedById ?? target.assigneeId ?? '');
    setActualAt(nowLocalInput());
    setContactMethod(target.contactMethod ?? '');
    setOutcome(target.outcome ?? '');
    setResult(target.result ?? '');
    setNextDueDate('');
    setShowReschedule(false);
    setRescheduleAt(normalizeLocalDateTime(target.dueDate));
    setRescheduleReason('');
    setCollapsedHistoryIds(new Set());
  }, [target?.id, currentUser?.id]);

  const filteredHistory = useMemo(() => history
    .filter((item) => historyFilter === 'ALL' || statusOf(item) === historyFilter)
    .sort((a, b) => b.dueDate.localeCompare(a.dueDate)), [history, historyFilter]);

  if (!target || !current) return null;
  const readOnly = statusOf(current) !== 'PENDING';
  const plannedBy = users.find((user) => user.id === current.assigneeId)?.name ?? '未分配';
  const visibleEncounters = encounters.filter((encounter) => !encounter.deletedAt && encounter.status !== 'CANCELLED');
  const encounterFor = (item: FollowUp) => visibleEncounters.find((encounter) => encounter.id === item.encounterId)
    ?? visibleEncounters.filter((encounter) => encounter.scheduledAt <= item.dueDate)
      .sort((a, b) => b.scheduledAt.localeCompare(a.scheduledAt))[0];
  const encounter = encounterFor(current);
  const dentistName = users.find((user) => user.id === encounter?.dentistId)?.name ?? '—';
  const currentActualBy = users.find((user) => user.id === current.completedById)?.name;
  const age = patient ? ageFromBirthDate(patient.birthDate, patient.age) : null;

  const selectHistory = (item: FollowUp) => {
    setSelectedId(item.id);
    setActualById(currentUser?.id ?? item.completedById ?? item.assigneeId ?? '');
    setActualAt(item.completedAt ? normalizeLocalDateTime(item.completedAt) : nowLocalInput());
    setContactMethod(item.contactMethod ?? '');
    setOutcome(item.outcome ?? '');
    setResult(item.result ?? '');
    setNextDueDate('');
    setShowReschedule(false);
    setRescheduleAt(normalizeLocalDateTime(item.dueDate));
    setRescheduleReason('');
  };

  const applyPhrase = (phrase: string, nextOutcome: FollowUpOutcome, followUpDays?: number) => {
    setOutcome(nextOutcome);
    setResult((before) => {
      const trimmed = before.trim();
      if (trimmed.includes(phrase)) return before;
      return trimmed ? `${trimmed}\n${phrase}` : phrase;
    });
    if (followUpDays) setNextDueDate(addDaysLocal(followUpDays));
  };

  const submit = async () => {
    if (!currentUser) return;
    if (!actualById) { toast('请选择实际回访人。', 'error'); return; }
    if (!actualAt) { toast('请选择实际回访时间。', 'error'); return; }
    if (!outcome) { toast('请选择回访状态。', 'error'); return; }
    if (!contactMethod) { toast('请选择沟通方式。', 'error'); return; }
    if (!result.trim()) { toast('请填写回访结果；未联系上也请如实记录。', 'error'); return; }
    setSaving(true);
    try {
      await completeFollowUp(current.id, result, currentUser.id, {
        completedAt: actualAt,
        completedById: actualById,
        contactMethod: contactMethod || undefined,
        outcome: outcome || undefined,
        nextDueDate: nextDueDate || undefined,
      });
      toast(nextDueDate ? '回访结果已保存，并生成下一次随访计划。' : '回访结果已保存。');
      onSaved?.();
      onClose();
    } catch (error) {
      toast(error instanceof Error ? error.message : '保存回访结果失败', 'error');
    } finally { setSaving(false); }
  };

  const submitReschedule = async () => {
    if (!currentUser) return;
    setSaving(true);
    try {
      await rescheduleFollowUp(current.id, rescheduleAt, rescheduleReason, currentUser.id);
      toast('回访计划已改期，原时间和原因已留痕。');
      onSaved?.();
      setShowReschedule(false);
      onClose();
    } catch (error) {
      toast(error instanceof Error ? error.message : '改期失败', 'error');
    } finally { setSaving(false); }
  };

  return <Modal open onClose={() => !saving && onClose()} title="执行回访计划" width={1180}
    className="followup-execution-modal" headerClassName="followup-execution-header"
    bodyClassName="followup-execution-body"
    footer={<div className="followup-execution-footer">
      {!readOnly && <Button variant="ghost" icon={<CalendarClock size={14} />} onClick={() => setShowReschedule((value) => !value)}>改期回访</Button>}
      <span className="followup-footer-spacer" />
      <Button onClick={onClose} disabled={saving}>取消</Button>
      {!readOnly && <Button variant="primary" loading={saving} onClick={() => void submit()}>保存</Button>}
    </div>}>
    {patient && <div className="followup-patient-strip">
      <strong>{patient.name}</strong><span className={patient.gender === 'MALE' ? 'male' : 'female'}>{patient.gender === 'MALE' ? '男' : patient.gender === 'FEMALE' ? '女' : '—'}</span>
      <span>病历号：<b>{patient.chartNo}</b></span>
      <span>手机号：<b>{patient.phone || '未记录'}</b></span>
      <span>年龄：<b>{age ?? '—'}</b></span>
      {patient.allergies && <em>过敏史：{patient.allergies}</em>}
    </div>}

    <div className="followup-execution-grid">
      <aside className="followup-history-pane">
        <div className="followup-history-toolbar">
          <h3>回访记录</h3>
          <label><input
            type="checkbox"
            checked={filteredHistory.length > 0 && filteredHistory.every((item) => !collapsedHistoryIds.has(item.id))}
            onChange={(e) => setCollapsedHistoryIds(e.target.checked ? new Set() : new Set(filteredHistory.map((item) => item.id)))}
          />全部展开</label>
          <span className="followup-history-filter">
            <select value={historyFilter} onChange={(e) => setHistoryFilter(e.target.value as typeof historyFilter)} aria-label="回访记录状态筛选">
              <option value="ALL">全部</option><option value="PENDING">未回访</option><option value="DONE">已回访</option><option value="CANCELLED">已取消</option>
            </select><ChevronDown size={12} />
          </span>
        </div>
        <div className="followup-history-list">
          {filteredHistory.map((item) => {
            const status = statusOf(item);
            const expanded = !collapsedHistoryIds.has(item.id);
            const historyEncounter = encounterFor(item);
            const historyDentist = users.find((user) => user.id === historyEncounter?.dentistId)?.name;
            const historyActualBy = users.find((user) => user.id === item.completedById)?.name;
            return <article key={item.id} className={`followup-history-card ${item.id === current.id ? 'selected' : ''}`}>
              <button type="button" className="followup-history-card-head" onClick={() => selectHistory(item)} aria-expanded={expanded}>
                <span>计划回访时间：{formatFollowUpTime(item.dueDate)}</span>
                <Badge tone={status === 'DONE' ? 'green' : status === 'CANCELLED' ? 'gray' : 'orange'}>{STATUS_LABELS[status]}</Badge>
                <ChevronDown size={13} className={expanded ? '' : 'collapsed'} />
              </button>
              {expanded && <div className="followup-history-card-body">
                <dl>
                  <div><dt>就诊时间：</dt><dd>{historyEncounter ? formatDate(historyEncounter.scheduledAt, true) : '未关联就诊'}</dd></div>
                  <div><dt>医生：</dt><dd>{historyEncounter ? historyDentist || '—' : '—'}</dd></div>
                  <div><dt>回访类型：</dt><dd>{followUpTypeLabel(item)}</dd></div>
                  {item.projectName && <div><dt>回访项目：</dt><dd>{item.projectName}</dd></div>}
                  {item.contentName && <div className="wide"><dt>内容模板：</dt><dd>{item.contentName}</dd></div>}
                  <div className="wide"><dt>回访内容：</dt><dd>{item.note || item.contentName || '—'}</dd></div>
                  <div><dt>实际回访时间：</dt><dd>{item.completedAt ? formatFollowUpTime(item.completedAt) : '—'}</dd></div>
                  <div><dt>实际回访人：</dt><dd>{historyActualBy || '—'}</dd></div>
                  <div><dt>沟通方式：</dt><dd>{item.contactMethod ? CONTACT_LABELS[item.contactMethod] : '—'}</dd></div>
                  {item.outcome && <div><dt>回访状态：</dt><dd>{OUTCOME_LABELS[item.outcome]}</dd></div>}
                  <div className="wide"><dt>回访结果：</dt><dd className="pre-wrap">{item.result || item.cancelReason || '—'}</dd></div>
                  {item.rescheduleReason && <div className="wide"><dt>最近改期：</dt><dd>{formatFollowUpTime(item.rescheduledFrom)} → {formatFollowUpTime(item.dueDate)}；{item.rescheduleReason}</dd></div>}
                </dl>
              </div>}
            </article>;
          })}
          {!filteredHistory.length && <div className="followup-history-empty">当前筛选下暂无回访记录</div>}
        </div>
      </aside>

      <main className="followup-form-pane">
        <section className="followup-plan-section">
          <h3>回访计划</h3>
          <dl className="followup-plan-grid">
            <div><dt>回访类型：</dt><dd>{followUpTypeLabel(current)}</dd></div>
            <div><dt>就诊时间：</dt><dd>{encounter ? formatDate(encounter.scheduledAt, true) : '未关联'}</dd></div>
            {current.projectName && <div><dt>回访项目：</dt><dd>{current.projectName}</dd></div>}
            {current.contentName && <div><dt>内容模板：</dt><dd>{current.contentName}</dd></div>}
            <div><dt>计划回访人：</dt><dd>{plannedBy}</dd></div>
            <div><dt>计划回访时间：</dt><dd>{formatFollowUpTime(current.dueDate)}{!readOnly && <button type="button" className="followup-text-link" onClick={() => setShowReschedule((value) => !value)}>改期回访</button>}</dd></div>
            <div className="wide"><dt>回访内容：</dt><dd className="pre-wrap">{current.note || '—'}</dd></div>
            {current.rescheduleReason && <div className="wide"><dt>改期记录：</dt><dd>{current.rescheduleReason}（{current.rescheduledAt ? formatFollowUpTime(current.rescheduledAt) : '时间未记录'}）</dd></div>}
          </dl>
        </section>

        <section className="followup-execute-section">
          <h3>{readOnly ? '执行记录' : '执行计划'}</h3>
          {readOnly ? <div className="followup-readonly-result">
            <Notice tone={current.status === 'DONE' ? 'green' : 'gray'}>该计划{current.status === 'DONE' ? '已完成回访' : '已取消'}，历史结果不可在执行弹窗中覆盖。</Notice>
            <dl className="followup-plan-grid">
              <div><dt>实际回访人：</dt><dd>{currentActualBy || '—'}</dd></div>
              <div><dt>实际回访时间：</dt><dd>{current.completedAt ? formatFollowUpTime(current.completedAt) : '—'}</dd></div>
              <div><dt>回访状态：</dt><dd>{current.outcome ? OUTCOME_LABELS[current.outcome] : '未分类'}</dd></div>
              <div><dt>沟通方式：</dt><dd>{current.contactMethod ? CONTACT_LABELS[current.contactMethod] : '未记录'}</dd></div>
              <div className="wide"><dt>回访结果：</dt><dd className="pre-wrap">{current.result || current.cancelReason || '—'}</dd></div>
            </dl>
          </div> : <>
            <div className="followup-form-grid">
              <Field label="实际回访人" required>
                <select className="select" value={actualById} onChange={(e) => setActualById(e.target.value)}>
                  <option value="">请选择</option>{users.map((user) => <option key={user.id} value={user.id}>{user.name}</option>)}
                </select>
              </Field>
              <Field label="实际回访时间" required><DateTimePicker trigger="input" showTime value={actualAt} onChange={setActualAt} /></Field>
              <Field label="回访状态" required>
                <select className="select" value={outcome} onChange={(e) => setOutcome(e.target.value as FollowUpOutcome)}>
                  <option value="">请选择</option>{Object.entries(OUTCOME_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                </select>
              </Field>
              <Field label="沟通方式" required>
                <select className="select" value={contactMethod} onChange={(e) => setContactMethod(e.target.value as FollowUpContactMethod)}>
                  <option value="">请选择</option>{Object.entries(CONTACT_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                </select>
              </Field>
              <Field label="回访结果" required className="span-2">
                <textarea className="textarea followup-result-input" rows={4} maxLength={500} value={result} onChange={(e) => setResult(e.target.value)} placeholder="不超过500字；记录患者反馈、是否预约、未接通或拒访等客观结果" />
                <span className="followup-result-count">{result.length}/500</span>
              </Field>
            </div>
            <div className="followup-quick-phrases" aria-label="回访结果快捷话术">
              <button type="button" onClick={() => applyPhrase('已进行基础治疗后注意事项告知，并询问患者感受。', 'CONNECTED')}>基础治疗</button>
              <button type="button" onClick={() => applyPhrase('电话被拒，尊重患者意愿，暂不继续拨打。', 'REJECTED')}>电话被拒</button>
              <button type="button" onClick={() => applyPhrase('电话未接，稍后按门诊安排继续联系。', 'NO_ANSWER')}>电话未接</button>
              <button type="button" onClick={() => applyPhrase('多次回访无果，待核实联系方式后再跟进。', 'NO_ANSWER')}>多次回访无果</button>
              <button type="button" onClick={() => applyPhrase('已提醒患者按医嘱定期复查。', 'NEEDS_FOLLOW_UP')}>定期复查</button>
              <button type="button" onClick={() => applyPhrase('患者要求通过短信接收提醒，未在电话中确认到院。', 'OTHER')}>对方设置短信提醒</button>
              <button type="button" onClick={() => applyPhrase('本次电话未接，安排一周后继续回访。', 'NO_ANSWER', 7)}>一周后继续回访未接</button>
              <button type="button" onClick={() => applyPhrase('本次电话被拒，安排一周后再按患者意愿回访。', 'REJECTED', 7)}>一周后继续回访被拒</button>
            </div>
            <div className="followup-next-plan">
              <Field label="生成下一次随访（可选）" hint="填写后新建待随访任务，原任务保留本次执行结果"><DateTimePicker trigger="input" showTime value={nextDueDate} onChange={setNextDueDate} /></Field>
            </div>
          </>}
        </section>

        {showReschedule && !readOnly && <section className="followup-reschedule-panel">
          <h3>计划改期</h3>
          <Notice tone="orange">改期不会标记为已回访，也不会生成回访结果；原计划时间和原因会保留审计。</Notice>
          <div className="followup-form-grid">
            <Field label="新的计划回访时间" required><DateTimePicker trigger="input" showTime value={rescheduleAt} onChange={setRescheduleAt} /></Field>
            <Field label="改期原因" required><input className="input" value={rescheduleReason} onChange={(e) => setRescheduleReason(e.target.value)} placeholder="如：患者出差，要求下周再联系" /></Field>
          </div>
          <div className="followup-reschedule-actions"><Button size="sm" onClick={() => setShowReschedule(false)}>返回</Button><Button size="sm" variant="primary" loading={saving} disabled={!rescheduleReason.trim()} onClick={() => void submitReschedule()}>确认改期</Button></div>
        </section>}
      </main>
    </div>
  </Modal>;
}
