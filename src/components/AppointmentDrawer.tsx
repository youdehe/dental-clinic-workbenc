import React, { useEffect, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { CalendarClock, ChevronDown, ChevronUp, Info, Plus, X } from 'lucide-react';
import { db } from '@/data/db';
import type { Encounter } from '@/domain/types';
import { ENCOUNTER_STATUS, VISIT_TYPE_LABELS } from '@/domain/labels';
import { nextEncounterStatuses, saveEncounter } from '@/services/patientService';
import { getScheduleHint } from '@/services/scheduleService';
import { useSession } from '@/services/session';
import { PatientSelect } from './PatientSelect';
import { PatientFormModal } from './PatientFormModal';
import { DateTimePicker } from './DateTimePicker';
import { DurationSelect } from './DurationSelect';
import { Button, useToast } from './ui';

/** 内置诊疗项目目录；无独立数据源时使用，后续可迁移至设置维护。 */
const PROJECT_GROUPS: { name: string; items: string[] }[] = [
  { name: '口腔检查', items: ['拍片', '口腔检查', '初诊', '拔牙后修复', '预约拔牙', '预约镶牙'] },
  { name: '定期复诊', items: ['常规检查', '窝沟封闭', '儿童涂氟', '隐形矫正', '牙齿种植'] },
  { name: '牙周', items: ['龈下洁治', '牙周上药', '牙周刮治', '龈上洁治', '冲洗'] },
  { name: '牙体', items: ['补牙', '根管治疗', '嵌体', '全冠', '贴面'] },
  { name: '修复复诊', items: ['试戴', '戴牙', '义齿调改', '修复后复查'] },
];
function defaultDateTime() {
  const date = new Date();
  date.setMinutes(Math.ceil(date.getMinutes() / 30) * 30, 0, 0);
  const offset = date.getTimezoneOffset() * 60000;
  return new Date(date.getTime() - offset).toISOString().slice(0, 16);
}
function toInputDateTime(iso: string) {
  const date = new Date(iso);
  const offset = date.getTimezoneOffset() * 60000;
  return new Date(date.getTime() - offset).toISOString().slice(0, 16);
}
function nowLocal() {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function AppointmentDrawer({
  open, onClose, patientId: fixedPatientId, initialPatientId, encounter, onSaved,
  initialScheduledAt, initialDentistId, initialStatus, initialVisitType,
  initialDurationMinutes, initialTreatmentTags, labOrderId, labOrderNo, initialNotes,
}: {
  open: boolean;
  onClose: () => void;
  patientId?: string;
  initialPatientId?: string;
  encounter?: Encounter | null;
  onSaved?: (encounter: Encounter) => void;
  initialScheduledAt?: string;
  initialDentistId?: string;
  initialStatus?: Encounter['status'];
  /** “预约下次”默认复诊；普通新建仍默认初诊。 */
  initialVisitType?: Encounter['visitType'];
  initialDurationMinutes?: number;
  initialTreatmentTags?: string[];
  /** 从加工单发起时，将预约与加工单双向关联。 */
  labOrderId?: string;
  labOrderNo?: string;
  initialNotes?: string;
}) {
  const { currentUser, users } = useSession();
  const { toast } = useToast();
  const dentists = users.filter((u) => ['DENTIST', 'ADMIN'].includes(u.role));

  const [tab, setTab] = useState<'create' | 'history'>('create');
  const [patientId, setPatientId] = useState<string | undefined>(fixedPatientId);
  const [dentistId, setDentistId] = useState('');
  const [scheduledAt, setScheduledAt] = useState(defaultDateTime());
  const [durationMinutes, setDurationMinutes] = useState(30);
  const [chair, setChair] = useState('');
  const [visitType, setVisitType] = useState<Encounter['visitType']>('NEW');
  const [status, setStatus] = useState<Encounter['status']>('BOOKED');
  const [notes, setNotes] = useState('');
  const [tags, setTags] = useState<string[]>([]);
  const [sms, setSms] = useState(false);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const [patientFormOpen, setPatientFormOpen] = useState(false);

  const patient = useLiveQuery(() => patientId ? db.patients.get(patientId) : undefined, [patientId]);
  const history = useLiveQuery(
    () => patientId ? db.encounters.where('patientId').equals(patientId).reverse().sortBy('scheduledAt') : Promise.resolve([] as Encounter[]),
    [patientId],
    [] as Encounter[],
  );
  const scheduleDate = scheduledAt.slice(0, 10);
  const schedule = useLiveQuery(
    async () => {
      if (!dentistId || !/^\d{4}-\d{2}-\d{2}$/.test(scheduleDate)) return undefined;
      return db.doctorSchedules.where('[dentistId+workDate]').equals([dentistId, scheduleDate])
        .and((row) => !row.deletedAt).first();
    },
    [dentistId, scheduleDate],
    null,
  );
  const scheduleHint = dentistId && schedule !== null
    ? getScheduleHint(schedule ?? undefined, scheduledAt, durationMinutes)
    : null;

  useEffect(() => {
    if (!open) return;
    setTab('create');
    setPatientId(fixedPatientId ?? encounter?.patientId ?? initialPatientId);
    setDentistId(encounter?.dentistId ?? initialDentistId ?? (currentUser && ['DENTIST', 'ADMIN'].includes(currentUser.role) ? currentUser.id : ''));
    setScheduledAt(encounter ? toInputDateTime(encounter.scheduledAt) : initialScheduledAt ?? defaultDateTime());
    setDurationMinutes(encounter?.durationMinutes ?? initialDurationMinutes ?? 30);
    setChair(encounter?.chair ?? '');
    setVisitType(encounter?.visitType ?? initialVisitType ?? 'NEW');
    setStatus(encounter?.status ?? initialStatus ?? 'BOOKED');
    setNotes(encounter?.notes ?? initialNotes ?? '');
    setTags(encounter?.treatmentTags ?? initialTreatmentTags ?? []);
    setSms(encounter?.smsRequested ?? false);
    setError('');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, fixedPatientId, initialPatientId, encounter, currentUser?.id, initialScheduledAt, initialDentistId, initialStatus, initialVisitType, initialDurationMinutes, initialTreatmentTags, initialNotes]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  const statusOptions = encounter
    ? [encounter.status, ...nextEncounterStatuses(encounter.status)]
    : (['BOOKED', 'ARRIVED', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED'] as const);

  const toggleTag = (name: string) => {
    setTags((prev) => prev.includes(name) ? prev.filter((t) => t !== name) : [...prev, name]);
  };

  const submit = async () => {
    if (!patientId) { setError('请先选择患者，再建立预约。'); return; }
    if (!scheduledAt || Number.isNaN(new Date(scheduledAt).getTime())) { setError('请选择有效的预约时间。'); return; }
    setSaving(true);
    setError('');
    try {
      const saved = await saveEncounter({
        id: encounter?.id, patientId, dentistId: dentistId || currentUser!.id,
        scheduledAt: new Date(scheduledAt).toISOString(), durationMinutes, visitType, status, chair,
        notes, treatmentTags: tags, smsRequested: sms,
        labOrderId: encounter?.labOrderId ?? labOrderId,
      }, currentUser!.id);
      toast(encounter ? '预约已保存' : '预约已建立');
      onSaved?.(saved);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : '保存失败');
    } finally {
      setSaving(false);
    }
  };

  if (!open) return null;

  return (
    <div className="appt-drawer-root" role="dialog" aria-modal="true" aria-label={encounter ? '编辑预约' : '新建预约'}>
      <div className="appt-drawer-backdrop" onClick={onClose} />
      <div className="appt-drawer-panel">
        <header className="appt-drawer-header">
          <div className="appt-drawer-title">
            {encounter ? '编辑预约' : labOrderId ? '预约修复体试戴' : '新建预约'}
            {(labOrderNo || encounter?.labOrderId) && <span className="appt-drawer-source">{labOrderNo ? `加工单 ${labOrderNo}` : '技加工试戴预约'}</span>}
          </div>
          <button type="button" className="appt-drawer-close" aria-label="关闭" onClick={onClose}><X size={18} /></button>
        </header>

        {tab === 'create' ? (
          <>
            <div className="appt-drawer-body">
              {error && <div className="appt-drawer-error">{error}</div>}
              <div className="appt-drawer-col">
                <section className="appt-drawer-section">
                  <h4>患者信息<span>（搜索历史患者或创建新档案）</span></h4>
                  {patient ? (
                    <div className="appt-patient-card">
                      <div className="appt-patient-avatar">{patient.name?.[0] ?? '?'}</div>
                      <div className="appt-patient-meta">
                        <div className="appt-patient-name">{patient.name}{patient.gender ? <span className="appt-patient-sub"> · {patient.gender} · {patient.phone}</span> : null}</div>
                        <div className="appt-patient-sub">{patient.chartNo}</div>
                      </div>
                      {!fixedPatientId && !encounter && <button type="button" className="appt-link" onClick={() => setPatientId(undefined)}>更换</button>}
                    </div>
                  ) : (
                    <PatientSelect
                      value={patientId}
                      onChange={setPatientId}
                      placeholder="姓名/手机号/病历号"
                      listOnEmpty={false}
                      emptyHint="没有匹配患者，请更换关键词或新建患者档案。"
                      rightSlot={
                        <button type="button" className="appt-new-patient-btn" onClick={() => setPatientFormOpen(true)}>
                          <Plus size={14} /> 新建患者
                        </button>
                      }
                    />
                  )}
                </section>

                <section className="appt-drawer-section">
                  <h4>预约信息<span>（关键字段为必填）</span></h4>
                  <div className="appt-field">
                    <label>就诊类型</label>
                    <div className="appt-segment">
                      {(['NEW', 'EMERGENCY', 'FOLLOW_UP'] as const).map((v) => (
                        <button type="button" key={v} className={visitType === v ? 'active' : ''} onClick={() => setVisitType(v)}>{VISIT_TYPE_LABELS[v]}</button>
                      ))}
                    </div>
                  </div>
                  <div className="appt-field">
                    <label>预约医生 <span className="req">必填</span></label>
                    <select className="input" value={dentistId} onChange={(e) => setDentistId(e.target.value)}>
                      <option value="">请选择医生</option>
                      {dentists.map((u) => <option key={u.id} value={u.id}>{u.name} · {u.title}</option>)}
                    </select>
                  </div>
                  <div className="appt-field">
                    <label>预约时间 <span className="req">必填</span></label>
                    <DateTimePicker value={scheduledAt} onChange={setScheduledAt} />
                  </div>
                  <div className="appt-field">
                    <label>持续时长 <span className="req">必填</span></label>
                    <DurationSelect value={durationMinutes} onChange={setDurationMinutes} />
                  </div>
                  <div className="appt-field">
                    <label>椅位 <span>（可选）</span></label>
                    <input className="input" value={chair} onChange={(event) => setChair(event.target.value)} placeholder="如：椅位 1" maxLength={30} />
                  </div>
                  {scheduleHint && (
                    <div className={`appt-schedule-hint is-${scheduleHint.code.toLowerCase()}`} role="status">
                      <CalendarClock size={15} />
                      <div>
                        <strong>{scheduleHint.title}</strong>
                        <span>{scheduleHint.detail}</span>
                      </div>
                    </div>
                  )}
                  <div className="appt-field">
                    <label>创建时间</label>
                    <input className="input" value={nowLocal()} readOnly />
                  </div>
                  <div className="appt-field">
                    <label>预约备注</label>
                    <textarea className="textarea" value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="写给前台/护士的补充说明…" />
                  </div>
                  {encounter && (
                    <div className="appt-field">
                      <label>状态</label>
                      <select className="input" value={status} disabled={!!encounter && nextEncounterStatuses(encounter.status).length === 0} onChange={(e) => setStatus(e.target.value as Encounter['status'])}>
                        {statusOptions.map((v) => <option key={v} value={v}>{ENCOUNTER_STATUS[v].label}</option>)}
                      </select>
                    </div>
                  )}
                </section>
              </div>

              <div className="appt-drawer-col">
                <section className="appt-drawer-section">
                  <h4>预约项目<span>（项目为多选）</span><Info size={14} className="appt-section-info" /></h4>
                  <div className="appt-project-search">
                    <input className="input" placeholder="补牙/种植/正畸…" onChange={() => { /* 过滤可后续接入 */ }} />
                  </div>
                  {PROJECT_GROUPS.map((group) => {
                    const isCollapsed = collapsed[group.name];
                    return (
                      <div className="appt-project-group" key={group.name}>
                        <button type="button" className="appt-project-group-head" onClick={() => setCollapsed((s) => ({ ...s, [group.name]: !s[group.name] }))}>
                          {group.name}
                          <span className="appt-project-group-toggle">{isCollapsed ? '展开' : '收起'}{isCollapsed ? <ChevronDown size={14} /> : <ChevronUp size={14} />}</span>
                        </button>
                        {!isCollapsed && (
                          <div className="appt-project-chips">
                            {group.items.map((item) => (
                              <button type="button" key={item} className={tags.includes(item) ? 'selected' : ''} onClick={() => toggleTag(item)}>{item}</button>
                            ))}
                          </div>
                        )}
                      </div>
                    );
                  })}
                  {tags.length > 0 && <div className="appt-project-selected">已选 {tags.length} 项：{tags.join('、')}</div>}
                </section>
              </div>
            </div>

            <footer className="appt-drawer-footer">
              <label className="appt-sms"><input type="checkbox" checked={sms} onChange={(e) => setSms(e.target.checked)} /> 发送预约短信给患者 <Info size={13} /></label>
              <div className="appt-drawer-actions">
                <Button onClick={onClose}>取消</Button>
                <Button variant="primary" loading={saving} onClick={submit}>保存</Button>
              </div>
            </footer>
          </>
        ) : (
          <div className="appt-drawer-body">
            <section className="appt-drawer-section">
              <h4>预约历史</h4>
              {!patientId ? <div className="appt-empty">请先选择患者</div> : history.length === 0 ? <div className="appt-empty">该患者暂无预约历史</div> : (
                <ul className="appt-history">
                  {history.map((item) => (
                    <li key={item.id}>
                      <div className="appt-history-main">{ENCOUNTER_STATUS[item.status]?.label ?? String(item.status ?? '未知')} · {VISIT_TYPE_LABELS[item.visitType] ?? item.visitType}{item.treatmentTags?.length ? ` · ${item.treatmentTags.join('、')}` : ''}</div>
                      <div className="appt-history-sub">{new Date(item.scheduledAt).toLocaleString('zh-CN')}</div>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </div>
        )}
      </div>
      <PatientFormModal
        open={patientFormOpen}
        onClose={() => setPatientFormOpen(false)}
        onSaved={(patient) => { setPatientId(patient.id); setPatientFormOpen(false); }}
        onContinue={(patient) => { setPatientId(patient.id); setPatientFormOpen(false); }}
      />
    </div>
  );
}
