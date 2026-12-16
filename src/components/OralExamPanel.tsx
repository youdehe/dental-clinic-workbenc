import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  CalendarDays, Check, ChevronRight, ClipboardCheck, FileText, History, Plus, RotateCcw,
  Save, Stethoscope, Trash2, UserRound,
} from 'lucide-react';
import { db } from '@/data/db';
import type {
  Encounter, OralExam, OralFindingKind, OralToothFinding, Patient,
} from '@/domain/types';
import {
  ORAL_FINDING_COLORS, ORAL_FINDING_LABELS, ORAL_SURFACE_OPTIONS, TOOTH_NAMES, VISIT_TYPE_LABELS,
} from '@/domain/labels';
import { dateKeyLocal, formatDate, nowIso, todayLocal } from '@/services/id';
import { saveOralExam } from '@/services/oralExamService';
import {
  buildToothHistory, primaryObservedFinding, TOOTH_TREATMENT_META,
  type ToothHistoryEvent, type ToothTreatmentKind,
} from '@/domain/toothHistory';
import { useSession } from '@/services/session';
import { Badge, Button, Field, Notice, useToast } from '@/components/ui';
import { DateTimePicker } from '@/components/DateTimePicker';
import { OralToothChart } from './OralToothChart';
import { OralReportModal } from './OralReportModal';
import { PerioQuickPanel } from './PerioQuickPanel';

const FINDING_KINDS = Object.keys(ORAL_FINDING_LABELS) as OralFindingKind[];

interface Draft {
  id?: string;
  expectedUpdatedAt?: string;
  examinedAt: string;
  examinerId: string;
  encounterId: string;
  findings: Record<string, OralToothFinding[]>;
  allNormal: boolean;
  note: string;
}

interface Props {
  patient: Patient;
  encounters: Encounter[];
  exams: Parameters<typeof PerioQuickPanel>[0]['exams'];
  receivables?: Parameters<typeof buildToothHistory>[0]['receivables'];
  onOpenEncounter?: (encounter: Encounter) => void;
}

function newDraft(examinerId = '', encounterId = ''): Draft {
  return {
    examinedAt: nowIso(), examinerId, encounterId, findings: {}, allNormal: false, note: '',
  };
}

function fromExam(exam: OralExam): Draft {
  return {
    id: exam.id,
    expectedUpdatedAt: exam.updatedAt,
    examinedAt: exam.examinedAt,
    examinerId: exam.examinerId,
    encounterId: exam.encounterId ?? '',
    findings: exam.findings ?? {},
    allNormal: !!exam.allNormal,
    note: exam.note ?? '',
  };
}

function cleanFindings(findings: Record<string, OralToothFinding[]>): Record<string, OralToothFinding[]> {
  return Object.fromEntries(Object.entries(findings).filter(([, items]) => items.length));
}

/** 患者级口腔检查：牙体牙列 + 既有牙周检查，二者独立保存。 */
export function OralExamPanel({ patient, encounters, exams, receivables = [], onOpenEncounter }: Props) {
  const { currentUser } = useSession();
  const { toast } = useToast();
  const records = useLiveQuery(async () => {
    const items = await db.oralExams.where('patientId').equals(patient.id).sortBy('examinedAt');
    return items.reverse();
  }, [patient.id]);
  const users = useLiveQuery(() => db.users.toArray(), [], []) ?? [];
  const [draft, setDraft] = useState<Draft>(() => newDraft(currentUser?.id));
  const initialEmptyDraft = useRef<string>(JSON.stringify(newDraft(currentUser?.id)));
  const [baseline, setBaseline] = useState('');
  const [selectedId, setSelectedId] = useState('');
  const [creating, setCreating] = useState(true);
  const [initialized, setInitialized] = useState(false);
  const [selectedCode, setSelectedCode] = useState('16');
  const [detailKind, setDetailKind] = useState<OralFindingKind>('CARIES');
  const [saving, setSaving] = useState(false);
  const [showAllKinds, setShowAllKinds] = useState(false);
  const [reportOpen, setReportOpen] = useState(false);

  const treatmentHistory = useMemo(
    () => buildToothHistory(
      { encounters, receivables, oralExams: records ?? [] },
      dateKeyLocal(draft.examinedAt),
    ),
    [encounters, receivables, records, draft.examinedAt],
  );
  const selectedFindings = draft.findings[selectedCode] ?? [];
  const selectedHistory = treatmentHistory.get(selectedCode);
  const selectedHistoryEvents = selectedHistory?.events ?? [];
  const draftPrimaryFinding = primaryObservedFinding(selectedFindings);
  const currentStatusKind = draftPrimaryFinding?.kind ?? selectedHistory?.current?.kind;
  const currentStatusLabel = currentStatusKind
    ? TOOTH_TREATMENT_META[currentStatusKind as ToothTreatmentKind]?.label
      ?? ORAL_FINDING_LABELS[currentStatusKind as OralFindingKind]
    : undefined;
  const currentStatusColor = currentStatusKind
    ? TOOTH_TREATMENT_META[currentStatusKind as ToothTreatmentKind]?.color
      ?? ORAL_FINDING_COLORS[currentStatusKind as OralFindingKind]
    : '#83939b';
  const encounterById = useMemo(() => new Map(encounters.map((item) => [item.id, item])), [encounters]);

  const activeEncounters = useMemo(
    () => encounters.filter((item) => item.status !== 'CANCELLED'),
    [encounters],
  );
  const defaultEncounter = activeEncounters.find((item) => item.status !== 'BOOKED') ?? activeEncounters[0];
  const defaultEncounterId = defaultEncounter?.id ?? '';
  const dirty = initialized && JSON.stringify(draft) !== baseline;
  const findingRows = useMemo(() => Object.entries(draft.findings).flatMap(([code, items]) =>
    items.map((finding) => ({ code, finding }))), [draft.findings]);
  const activeFinding = selectedFindings.find((item) => item.kind === detailKind);

  useEffect(() => {
    if (!records || initialized) return;
    // 查询返回前若已开始录入，不使用初始空草稿或历史记录覆盖用户输入。
    if (JSON.stringify(draft) !== initialEmptyDraft.current) {
      setInitialized(true);
      setBaseline('__unsaved_new_draft__');
      setCreating(true);
      return;
    }
    if (records.length) {
      // 最新记录用于查看；医生字段仅在新建草稿时默认当前登录医生，不覆盖历史记录。
      const first = records[0];
      setDraft(fromExam(first));
      setBaseline(JSON.stringify(fromExam(first)));
      setSelectedId(first.id);
      setCreating(false);
      const firstCode = Object.keys(first.findings)[0];
      if (firstCode) {
        setSelectedCode(firstCode);
        setDetailKind(first.findings[firstCode][0]?.kind ?? 'CARIES');
      }
    } else {
      const next = newDraft(currentUser?.id, defaultEncounter?.id);
      setDraft(next);
      setBaseline(JSON.stringify(next));
    }
    setInitialized(true);
    // 初始化只执行一次，实时查询不能覆盖尚未保存的输入。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [records, initialized]);

  useEffect(() => {
    if (!dirty) return;
    const beforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', beforeUnload);
    return () => window.removeEventListener('beforeunload', beforeUnload);
  }, [dirty]);

  const startNew = () => {
    if (dirty && !window.confirm('当前口腔检查尚未保存，确定放弃修改并新建吗？')) return;
    const next = newDraft(currentUser?.id, defaultEncounter?.id);
    setDraft(next);
    setBaseline(JSON.stringify(next));
    setSelectedId('');
    setCreating(true);
    setSelectedCode('16');
    setDetailKind('CARIES');
  };

  const selectRecord = (id: string) => {
    if (!id) { startNew(); return; }
    if (dirty && !window.confirm('当前口腔检查尚未保存，确定放弃修改并切换记录吗？')) return;
    const record = records?.find((item) => item.id === id);
    if (!record) return;
    const next = fromExam(record);
    setDraft(next);
    setBaseline(JSON.stringify(next));
    setSelectedId(id);
    setCreating(false);
    const firstCode = Object.keys(record.findings)[0];
    if (firstCode) {
      setSelectedCode(firstCode);
      setDetailKind(record.findings[firstCode][0]?.kind ?? 'CARIES');
    }
  };

  const selectTooth = (code: string) => {
    setSelectedCode(code);
    const first = draft.findings[code]?.[0]?.kind;
    if (first) setDetailKind(first);
  };

  const toggleKind = (kind: OralFindingKind) => {
    const existing = draft.findings[selectedCode] ?? [];
    setDetailKind(kind);
    if (existing.some((item) => item.kind === kind)) return;
    setDraft((current) => ({
      ...current,
      allNormal: false,
      findings: {
        ...current.findings,
        [selectedCode]: [...(current.findings[selectedCode] ?? []), { kind }],
      },
    }));
  };

  const removeKind = (code: string, kind: OralFindingKind) => {
    setDraft((current) => {
      const next = { ...current.findings };
      const items = (next[code] ?? []).filter((item) => item.kind !== kind);
      if (items.length) next[code] = items;
      else delete next[code];
      return { ...current, findings: next, allNormal: false };
    });
  };

  const updateFinding = (patch: Partial<OralToothFinding>) => {
    setDraft((current) => ({
      ...current,
      findings: {
        ...current.findings,
        [selectedCode]: (current.findings[selectedCode] ?? []).map((item) =>
          item.kind === detailKind ? { ...item, ...patch } : item),
      },
    }));
  };

  const changeDate = (day: string) => {
    if (!day) return;
    const previous = new Date(draft.examinedAt);
    const next = new Date(`${day}T00:00:00`);
    if (!Number.isNaN(previous.getTime())) next.setHours(previous.getHours(), previous.getMinutes());
    else next.setHours(12, 0);
    setDraft((current) => ({ ...current, examinedAt: next.toISOString() }));
  };

  const save = async () => {
    if (!currentUser) { toast('登录状态已失效，请重新登录', 'error'); return; }
    setSaving(true);
    try {
      const saved = await saveOralExam({
        id: draft.id,
        expectedUpdatedAt: draft.expectedUpdatedAt,
        patientId: patient.id,
        encounterId: draft.encounterId || undefined,
        examinedAt: draft.examinedAt,
        examinerId: draft.examinerId,
        findings: cleanFindings(draft.findings),
        allNormal: draft.allNormal,
        note: draft.note,
      }, currentUser.id);
      const next = fromExam(saved);
      setDraft(next);
      setBaseline(JSON.stringify(next));
      setSelectedId(saved.id);
      setCreating(false);
      toast(draft.id ? '口腔检查已更新' : '口腔检查已保存');
    } catch (error) {
      toast(error instanceof Error ? error.message : '口腔检查保存失败', 'error');
    } finally {
      setSaving(false);
    }
  };

  const visibleKinds = showAllKinds
    ? FINDING_KINDS
    : Array.from(new Set<OralFindingKind>([
      ...FINDING_KINDS.slice(0, 3),
      'ROOT_CANAL',
      'CROWN',
      ...selectedFindings.map((item) => item.kind),
    ]));

  return (
    <div className="oral-exam-page">
      <section className="oral-exam-toolbar-card">
        <div className="oral-exam-title">
          <span className="oral-exam-title-icon"><Stethoscope size={19} /></span>
          <div><h2>口腔检查</h2><p>记录牙体、牙列与牙周所见；未标记牙位不默认视为正常。</p></div>
        </div>
        <div className="oral-exam-record-controls">
          {!creating && records && records.length > 0 && <select
            className="select input-sm oral-record-select"
            aria-label="切换历史口腔检查"
            value={selectedId}
            onChange={(event) => selectRecord(event.target.value)}
          >
            {records.map((record) => <option key={record.id} value={record.id}>
              {formatDate(record.examinedAt, true)} · {record.examinerId === currentUser?.id ? '本人' : users.find((user) => user.id === record.examinerId)?.name ?? '医生'}
            </option>)}
          </select>}
          <Button size="sm" icon={<FileText size={13} />} onClick={() => setReportOpen(true)}>口腔报告</Button>
          <Button size="sm" icon={<Plus size={13} />} onClick={startNew}>新建检查</Button>
        </div>
      </section>

      <section className="oral-findings-card">
        <div className="oral-chart-column">
          <div className="oral-chart-topline">
            <div className="oral-legend" aria-label="牙位标记图例">
              {FINDING_KINDS.slice(0, 3).map((kind) => <span key={kind}>
                <i style={{ '--legend-color': ORAL_FINDING_COLORS[kind] } as React.CSSProperties} />
                {ORAL_FINDING_LABELS[kind]}
              </span>)}
            </div>
            <button type="button" className="oral-more-kinds" onClick={() => setShowAllKinds((value) => !value)}>
              {showAllKinds ? '收起标记类型' : '更多标记类型'} <ChevronRight size={12} className={showAllKinds ? 'rotated' : ''} />
            </button>
          </div>
          {showAllKinds && <div className="oral-all-legends">
            {FINDING_KINDS.map((kind) => <span key={kind}><i style={{ background: ORAL_FINDING_COLORS[kind] }} />{ORAL_FINDING_LABELS[kind]}</span>)}
          </div>}
          <OralToothChart findings={draft.findings} selectedCode={selectedCode} onSelect={selectTooth} history={treatmentHistory} />
          <div className="oral-chart-caption">
            <span>牙位采用 FDI 记录；颜色、文字与标记点同时展示。</span>
            <span>当前选择：<strong>{selectedCode}</strong> {TOOTH_NAMES[selectedCode]}</span>
          </div>
        </div>

        <aside className="oral-findings-sidebar">
          <div className="oral-finding-list-head">
            <h3>牙位所见</h3>
            <Badge tone={findingRows.length ? 'blue' : 'gray'}>{findingRows.length} 项</Badge>
          </div>
          <div className="oral-finding-list">
            {findingRows.length ? findingRows.map(({ code, finding }) => (
              <div className={`oral-finding-row ${selectedCode === code && detailKind === finding.kind ? 'active' : ''}`} key={`${code}:${finding.kind}`}>
                <button type="button" className="oral-finding-row-main" onClick={() => { setSelectedCode(code); setDetailKind(finding.kind); }}>
                  <i style={{ background: ORAL_FINDING_COLORS[finding.kind] }} />
                  <span className="oral-finding-code">牙位 <strong>{code}</strong></span>
                  <span className="oral-finding-description">{finding.note || finding.surface || ORAL_FINDING_LABELS[finding.kind]}</span>
                </button>
                <button type="button" className="oral-finding-remove" title={`移除 ${code} 的${ORAL_FINDING_LABELS[finding.kind]}`} aria-label={`移除 ${code} ${ORAL_FINDING_LABELS[finding.kind]}`} onClick={() => removeKind(code, finding.kind)}>
                  <XSmall />
                </button>
              </div>
            )) : <div className="oral-finding-empty">
              <ClipboardCheck size={25} strokeWidth={1.4} />
              <strong>尚未记录异常</strong>
              <span>点击左侧牙位，选择龋损、缺损或其他检查所见。</span>
            </div>}
          </div>

          <div className="oral-tooth-editor">
            <div className="oral-tooth-editor-head">
              <div><strong>{selectedCode}</strong><span>{TOOTH_NAMES[selectedCode]}</span></div>
              {selectedFindings.length > 0 && <button type="button" onClick={() => {
                const kind = detailKind;
                removeKind(selectedCode, kind);
                const remaining = selectedFindings.filter((item) => item.kind !== kind);
                if (remaining[0]) setDetailKind(remaining[0].kind);
              }}><Trash2 size={12} />移除当前项</button>}
            </div>
            <div className="oral-kind-grid" aria-label={`${selectedCode} 检查项目`}>
              {visibleKinds.map((kind) => {
                const active = selectedFindings.some((item) => item.kind === kind);
                return <button
                  type="button"
                  key={kind}
                  className={active ? 'active' : ''}
                  style={{ '--kind-color': ORAL_FINDING_COLORS[kind] } as React.CSSProperties}
                  aria-pressed={active}
                  onClick={() => toggleKind(kind)}
                >
                  {active ? <Check size={11} /> : <i />}
                  {ORAL_FINDING_LABELS[kind]}
                </button>;
              })}
            </div>
            {activeFinding ? <div className="oral-finding-details">
              <Field label={`${ORAL_FINDING_LABELS[detailKind]} · 部位`}>
                <select className="select input-sm" value={activeFinding.surface ?? ''} onChange={(event) => updateFinding({ surface: event.target.value || undefined })}>
                  <option value="">未指定部位</option>
                  {ORAL_SURFACE_OPTIONS.map((surface) => <option key={surface} value={surface}>{surface}</option>)}
                </select>
              </Field>
              <Field label="检查备注">
                <input
                  className="input input-sm"
                  value={activeFinding.note ?? ''}
                  maxLength={300}
                  placeholder="如：深龋评估、近中缺损；不自动生成诊断"
                  onChange={(event) => updateFinding({ note: event.target.value })}
                />
              </Field>
            </div> : <p className="oral-kind-hint">选择一个项目即可添加到当前牙位；同一牙位可记录多项所见。</p>}

            <div className="oral-treatment-history">
              <div className="oral-treatment-history-head">
                <div><History size={12} /><strong>治疗与检查历程</strong></div>
                {currentStatusLabel && <span
                  className="oral-current-treatment"
                  style={{ '--treatment-color': currentStatusColor } as React.CSSProperties}
                >{currentStatusLabel}{dirty && draftPrimaryFinding ? ' · 未保存' : ''}</span>}
              </div>
              {selectedHistoryEvents.length ? <div className="oral-treatment-event-list">
                {[...selectedHistoryEvents].reverse().map((event) => <TreatmentHistoryRow
                  key={event.id}
                  event={event}
                  encounter={event.encounterId ? encounterById.get(event.encounterId) : undefined}
                  onOpenEncounter={onOpenEncounter}
                />)}
              </div> : <p className="oral-treatment-history-empty">截至本次检查日期，暂无明确到 {selectedCode} 牙位的治疗记录。可在病历“处置”或收费项目牙位中记录。</p>}
              <p className="oral-treatment-source-note">仅汇总已完成就诊、关联收费及已保存检查；治疗方案和未实施项目不计入。</p>
            </div>
          </div>
        </aside>
      </section>

      <section className="oral-save-card">
        <div className="oral-save-fields">
          <Field label="检查日期">
            <div className="oral-input-icon"><CalendarDays size={13} /><DateTimePicker trigger="input" className="input input-sm" value={dateKeyLocal(draft.examinedAt || todayLocal())} onChange={(next) => changeDate(next)} /></div>
          </Field>
          <Field label="检查医生" required>
            <div className="oral-input-icon"><UserRound size={13} /><select className="select input-sm" value={draft.examinerId} onChange={(event) => setDraft((current) => ({ ...current, examinerId: event.target.value }))}>
              <option value="">请选择医生</option>
              {users.filter((user) => user.active !== false).map((user) => <option key={user.id} value={user.id}>{user.name} · {user.role === 'DENTIST' ? '医生' : user.role === 'ADMIN' ? '管理员' : user.role}</option>)}
            </select></div>
          </Field>
          <Field label="关联就诊">
            <select className="select input-sm" value={draft.encounterId} onChange={(event) => setDraft((current) => ({ ...current, encounterId: event.target.value }))}>
              <option value="">不关联具体就诊</option>
              {activeEncounters.map((item) => <option key={item.id} value={item.id}>{formatDate(item.scheduledAt, true)} · {VISIT_TYPE_LABELS[item.visitType]}</option>)}
            </select>
          </Field>
          <Field label="整体检查备注" className="oral-note-field">
            <input className="input input-sm" value={draft.note} maxLength={1000} placeholder="如：口腔卫生、黏膜所见或其他补充说明" onChange={(event) => setDraft((current) => ({ ...current, note: event.target.value }))} />
          </Field>
        </div>
        <div className="oral-save-actions">
          <label className={`oral-normal-check ${findingRows.length ? 'disabled' : ''}`} title={findingRows.length ? '已有牙位标记时不能勾选未见异常' : undefined}>
            <input
              type="checkbox"
              checked={draft.allNormal}
              disabled={findingRows.length > 0}
              onChange={(event) => setDraft((current) => ({ ...current, allNormal: event.target.checked }))}
            />
            本次牙体未见异常
          </label>
          {dirty && <span className="oral-dirty">未保存</span>}
          {draft.id && <Button size="sm" icon={<RotateCcw size={13} />} onClick={() => selectRecord(draft.id!)}>还原</Button>}
          <Button size="sm" variant="primary" icon={<Save size={13} />} loading={saving} onClick={() => void save()}>保存检查</Button>
        </div>
        {!findingRows.length && !draft.allNormal && <p className="oral-save-hint">保存时需填写异常所见或备注，或由医生明确勾选“本次牙体未见异常”；空白牙位图不会被解释为正常。</p>}
        {draft.allNormal && <Notice tone="blue">已记录“本次牙体未见异常”。该结论仅对应本次检查，不包含未检查项目，也不替代诊断。</Notice>}
      </section>

      <PerioQuickPanel patient={patient} exams={exams} />

      <OralReportModal
        open={reportOpen}
        onClose={() => setReportOpen(false)}
        patient={patient}
        encounters={encounters}
        receivables={receivables}
        exams={exams}
        oralExams={records ?? []}
        hasUnsavedOralDraft={dirty}
      />
    </div>
  );
}

function TreatmentHistoryRow({ event, encounter, onOpenEncounter }: {
  event: ToothHistoryEvent;
  encounter?: Encounter;
  onOpenEncounter?: (encounter: Encounter) => void;
}) {
  const treatment = TOOTH_TREATMENT_META[event.kind as ToothTreatmentKind];
  const label = treatment?.label ?? ORAL_FINDING_LABELS[event.kind as OralFindingKind] ?? event.label;
  const color = treatment?.color ?? ORAL_FINDING_COLORS[event.kind as OralFindingKind] ?? '#83939b';
  const source = event.source === 'ENCOUNTER' ? '病历处置' : event.source === 'RECEIVABLE' ? '收费项目' : '口腔检查';
  const canOpen = !!encounter && !!onOpenEncounter;
  const content = <>
    <i style={{ background: color }} />
    <span className="oral-treatment-event-main">
      <span className="oral-treatment-event-title"><strong>{label}</strong><time>{formatDate(event.day)}</time></span>
      <small>{source}{event.label && event.label !== label ? ` · ${event.label}` : ''}</small>
      {event.detail && event.detail !== label && <small className="oral-treatment-event-detail" title={event.detail}>{event.detail}</small>}
    </span>
    {canOpen && <FileText className="oral-treatment-event-open" size={12} aria-hidden="true" />}
  </>;
  if (canOpen) {
    return <button type="button" className="oral-treatment-event" onClick={() => onOpenEncounter?.(encounter!)} title={`打开 ${formatDate(event.day)} 的关联病历`}>{content}</button>;
  }
  return <div className="oral-treatment-event">{content}</div>;
}

function XSmall() {
  return <svg width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true"><path d="M2.5 2.5l7 7m0-7l-7 7" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" /></svg>;
}
