import React, { useEffect, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db } from '@/data/db';
import type { Encounter, RecordTextField } from '@/domain/types';
import { ENCOUNTER_STATUS } from '@/domain/labels';
import { nextEncounterStatuses, saveEncounter } from '@/services/patientService';
import {
  RECORD_FIELD_KEYS, RECORD_FIELD_LABELS, RECORD_FIELD_PLACEHOLDERS, applyTemplateText, getRecordFieldSettings,
} from '@/services/recordSettingsService';
import { buildSuggestionIndex, detectSpecialties } from '@/services/clinicalSuggestionService';
import { appendRecordSuggestion, recordContentSignature } from '@/services/recordQualityService';
import { SuggestingTextarea } from './SuggestingTextarea';
import { RecordQualityModal } from './RecordQualityModal';
import { nowIso, todayLocal } from '@/services/id';
import { useSession } from '@/services/session';
import { PatientSelect } from './PatientSelect';
import { Button, Field, Modal, Notice, useToast } from './ui';
import { DateTimePicker } from '@/components/DateTimePicker';

function defaultDateTime() {
  const date = new Date();
  date.setMinutes(Math.ceil(date.getMinutes() / 30) * 30, 0, 0);
  const offset = date.getTimezoneOffset() * 60000;
  return new Date(date.getTime() - offset).toISOString().slice(0, 16);
}

function emptyRecordValues(): Record<RecordTextField, string> {
  return {
    chiefComplaint: '', presentIllness: '', pastHistory: '', allergies: '',
    oralExam: '', auxiliaryExam: '', diagnosis: '',
    treatmentPlan: '', treatment: '', orders: '', notes: '',
  };
}

export function EncounterFormModal({
  open, onClose, patientId: fixedPatientId, initialPatientId, encounter, onSaved,
  initialScheduledAt, initialDentistId, initialStatus, initialRegistered = false,
}: {
  open: boolean;
  onClose: () => void;
  patientId?: string;
  /** 新建时预选患者，仍允许更换；patientId 则用于锁定患者的固定场景。 */
  initialPatientId?: string;
  encounter?: Encounter | null;
  onSaved?: (encounter: Encounter) => void;
  /** datetime-local 格式，用于从预约看板的某个时间格发起新建。 */
  initialScheduledAt?: string;
  initialDentistId?: string;
  initialStatus?: Encounter['status'];
  /** 从“保存并挂号”进入时，同时记录前台挂号时间。 */
  initialRegistered?: boolean;
}) {
  const { currentUser, users } = useSession();
  const { toast } = useToast();
  const dentists = users.filter((u) => ['DENTIST', 'ADMIN'].includes(u.role));
  const dentistOptionsKey = dentists.map((dentist) => dentist.id).join('|');
  const preferredDentistId = dentists.some((dentist) => dentist.id === currentUser?.id)
    ? currentUser!.id
    : dentists[0]?.id ?? '';
  const [patientId, setPatientId] = useState<string | undefined>(fixedPatientId);
  const [dentistId, setDentistId] = useState('');
  const [scheduledAt, setScheduledAt] = useState(defaultDateTime());
  const [durationMinutes, setDurationMinutes] = useState(30);
  const [visitType, setVisitType] = useState<Encounter['visitType']>('NEW');
  const [status, setStatus] = useState<Encounter['status']>('BOOKED');
  const [chair, setChair] = useState('');
  const [recordValues, setRecordValues] = useState<Record<RecordTextField, string>>(emptyRecordValues);
  /** 打开表单时的病历快照，用于区分“仅保存就诊状态”和“实际提交病历内容”。 */
  const initialRecordValues = React.useRef<Record<RecordTextField, string>>(emptyRecordValues());
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [qualityOpen, setQualityOpen] = useState(false);
  const [qualitySession, setQualitySession] = useState(0);
  const [reviewedSignature, setReviewedSignature] = useState('');
  const patient = useLiveQuery(() => patientId ? db.patients.get(patientId) : undefined, [patientId]);
  const clinic = useLiveQuery(() => db.clinics.get('local-clinic'), []);
  const templates = useLiveQuery(() => db.recordTemplates.filter((item) => item.active).toArray(), [], []) ?? [];
  const phrases = useLiveQuery(() => db.recordPhrases.filter((item) => item.active).toArray(), [], []) ?? [];
  const [selectedTemplateId, setSelectedTemplateId] = useState('');
  const [phraseField, setPhraseField] = useState<RecordTextField>('chiefComplaint');
  const fieldSettings = getRecordFieldSettings(clinic, visitType);
  const fieldValues = recordValues;
  const setFieldValue = (key: RecordTextField, value: string) => {
    setRecordValues((before) => ({ ...before, [key]: value }));
  };
  const applyTemplate = (templateId: string) => {
    setSelectedTemplateId(templateId);
    const template = templates.find((item) => item.id === templateId);
    if (!template) return;
    const variables = { patientName: patient?.name, date: todayLocal(), dentistName: dentists.find((user) => user.id === dentistId)?.name };
    RECORD_FIELD_KEYS.forEach((key) => {
      const content = template[key];
      if (!content) return;
      const applied = applyTemplateText(content, variables);
      setFieldValue(key, fieldValues[key].trim() ? `${fieldValues[key].trimEnd()}\n${applied}` : applied);
    });
    toast(`已套用「${template.name}」，追加到对应字段`);
    setSelectedTemplateId('');
  };
  const insertPhrase = (content: string) => {
    setFieldValue(phraseField, fieldValues[phraseField].trim() ? `${fieldValues[phraseField].trimEnd()}\n${content}` : content);
  };
  const visiblePhrases = phrases.filter((item) => item.field === phraseField || item.field === 'all');
  const suggestionIndex = React.useMemo(() => buildSuggestionIndex({ templates, phrases }), [templates, phrases]);
  const recordText = RECORD_FIELD_KEYS.map((key) => recordValues[key]).join('\n');
  const detectedSpecialties = React.useMemo(() => detectSpecialties(recordText), [recordText]);
  const specialtyKeys = React.useMemo(() => detectedSpecialties.map((item) => item.key), [detectedSpecialties]);
  const statusOptions = encounter
    ? [encounter.status, ...nextEncounterStatuses(encounter.status)]
    : (['BOOKED', 'ARRIVED', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED'] as const);

  useEffect(() => {
    if (!open) return;
    setPatientId(fixedPatientId ?? encounter?.patientId ?? initialPatientId);
    setDentistId(encounter?.dentistId ?? initialDentistId ?? preferredDentistId);
    setScheduledAt(encounter ? toInputDateTime(encounter.scheduledAt) : initialScheduledAt ?? defaultDateTime());
    setDurationMinutes(encounter?.durationMinutes ?? 30);
    setVisitType(encounter?.visitType ?? 'NEW');
    setStatus(encounter?.status ?? initialStatus ?? 'BOOKED');
    setChair(encounter?.chair ?? '');
    const snapshot: Record<RecordTextField, string> = {
      chiefComplaint: encounter?.chiefComplaint ?? '',
      presentIllness: encounter?.presentIllness ?? '',
      pastHistory: encounter?.pastHistory ?? '',
      allergies: encounter?.allergies ?? '',
      oralExam: encounter?.oralExam ?? '',
      auxiliaryExam: encounter?.auxiliaryExam ?? '',
      diagnosis: encounter?.diagnosis ?? '',
      treatmentPlan: encounter?.treatmentPlan ?? '',
      treatment: encounter?.treatment ?? '',
      orders: encounter?.orders ?? '',
      notes: encounter?.notes ?? '',
    };
    setRecordValues(snapshot);
    initialRecordValues.current = { ...snapshot };
    setSelectedTemplateId('');
    setPhraseField('chiefComplaint');
    setError('');
    setQualityOpen(false);
    setQualitySession((before) => before + 1);
    setReviewedSignature(encounter?.recordReviewSignature ?? '');
    // preferredDentistId 由当前员工和可接诊医生决定；仅在医生列表变化时重置默认值。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, fixedPatientId, initialPatientId, encounter, currentUser?.id, dentistOptionsKey, initialScheduledAt, initialDentistId, initialStatus]);

  const visibleFieldKeys = RECORD_FIELD_KEYS.filter((key) => fieldSettings.fields[key].visible);
  useEffect(() => {
    if (!visibleFieldKeys.includes(phraseField) && visibleFieldKeys[0]) setPhraseField(visibleFieldKeys[0]);
  }, [clinic, phraseField]); // eslint-disable-line react-hooks/exhaustive-deps

  const submit = async (review = false) => {
    if (!patientId) { setQualityOpen(false); setError('请先选择患者，再建立就诊。'); return; }
    if (!scheduledAt || Number.isNaN(new Date(scheduledAt).getTime())) { setQualityOpen(false); setError('请选择有效的预约时间。'); return; }
    if (status === 'COMPLETED' && encounter?.status !== 'COMPLETED') {
      const missing = visibleFieldKeys.filter((key) => fieldSettings.fields[key].requiredOnComplete && !fieldValues[key].trim());
      if (missing.length) { setQualityOpen(false); setError(`完成就诊前请填写：${missing.map((key) => RECORD_FIELD_LABELS[key]).join('、')}。`); return; }
    }
    const recordChanged = RECORD_FIELD_KEYS.some((key) => recordValues[key] !== initialRecordValues.current[key]);
    const recordHasContent = RECORD_FIELD_KEYS.some((key) => recordValues[key].trim());
    const signature = recordContentSignature(recordValues);
    const preserveReview = !review && !recordChanged && !!reviewedSignature && reviewedSignature === signature;
    setSaving(true);
    setError('');
    try {
      const saved = await saveEncounter({
        id: encounter?.id, patientId, dentistId: dentistId || currentUser!.id,
        scheduledAt: new Date(scheduledAt).toISOString(), durationMinutes, visitType, status, chair,
        registeredAt: !encounter && initialRegistered ? nowIso() : undefined,
        ...recordValues,
        // 仅修改就诊状态 / 排期时不写病历标记；实际编辑病历字段后才记录保存时间。
        recordWrittenAt: recordChanged ? nowIso() : undefined,
        recordHasContent: recordChanged ? recordHasContent : undefined,
        recordReviewedAt: review ? nowIso() : preserveReview ? undefined : '',
        recordReviewedBy: review ? currentUser!.id : preserveReview ? undefined : '',
        recordReviewSignature: review ? signature : preserveReview ? undefined : '',
      }, currentUser!.id);
      if (review) setReviewedSignature(signature);
      else if (!preserveReview) setReviewedSignature('');
      toast(review ? '病历已完成规范核对并保存' : '就诊记录已保存');
      onSaved?.(saved);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : '保存失败');
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
    <Modal open={open} onClose={onClose} title={encounter ? '编辑就诊记录' : initialRegistered ? '挂号' : '新建就诊'} width={720}
      description="就诊状态变化会记录到患者时间轴；已完成就诊的历史状态不可直接逆转。"
      footer={<><Button onClick={onClose}>取消</Button><Button variant="secondary" loading={saving} onClick={() => void submit()}>保存</Button><Button variant="primary" disabled={!RECORD_FIELD_KEYS.some((key) => recordValues[key].trim()) || saving} onClick={() => setQualityOpen(true)}>规范检查并完成病历</Button></>}>
      {error && <Notice tone="red">{error}</Notice>}
      {detectedSpecialties.length > 0 && <div className="record-specialty-bar encounter-specialty-bar">
        <span className="record-specialty-label">已识别专科</span>
        <span className="record-specialty-tags">{detectedSpecialties.slice(0, 5).map((item) => <em key={item.key}>{item.label}</em>)}</span>
        <span className="record-specialty-tip">输入病历时可选择联想短语</span>
      </div>}
      <div className="form-grid" style={{ marginTop: error ? 12 : 0 }}>
        <Field label="患者" required className="span-2">
          {fixedPatientId || encounter ? <div className="fixed-patient-line">{patient?.name} · {patient?.chartNo}</div> : <PatientSelect value={patientId} onChange={setPatientId} />}
        </Field>
        <Field label="接诊医生"><select className="select" value={dentistId} onChange={(e) => setDentistId(e.target.value)}>{dentists.map((u) => <option key={u.id} value={u.id}>{u.name} · {u.title}</option>)}</select></Field>
        <Field label="预约时间" required><DateTimePicker trigger="input" className="input" value={scheduledAt} showTime onChange={(next) => setScheduledAt(next)} /></Field>
        <Field label="预约时长"><select className="select" value={durationMinutes} onChange={(e) => setDurationMinutes(Number(e.target.value))}>{[15, 30, 45, 60, 90, 120].map((minutes) => <option key={minutes} value={minutes}>{minutes} 分钟</option>)}</select></Field>
        <Field label="就诊类型"><select className="select" value={visitType} onChange={(e) => setVisitType(e.target.value as Encounter['visitType'])}><option value="NEW">初诊</option><option value="FOLLOW_UP">复诊</option><option value="EMERGENCY">急诊</option><option value="HYGIENE">牙周复查</option></select></Field>
        <Field label="状态"><select className="select" value={status} disabled={!!encounter && nextEncounterStatuses(encounter.status).length === 0} onChange={(e) => setStatus(e.target.value as Encounter['status'])}>{statusOptions.map((value) => <option key={value} value={value}>{ENCOUNTER_STATUS[value].label}</option>)}</select></Field>
        <Field label="椅位"><input className="input" value={chair} onChange={(e) => setChair(e.target.value)} placeholder="如 椅位 1" /></Field>
        <Field label="套用病历模板" className="span-2"><select className="select" value={selectedTemplateId} onChange={(event) => applyTemplate(event.target.value)} disabled={!templates.length}><option value="">{templates.length ? '选择启用的模板，内容追加到对应字段…' : '暂无启用模板，可在设置 → 病历设置中维护'}</option>{templates.map((item) => <option key={item.id} value={item.id}>{item.category} · {item.name}</option>)}</select></Field>
        <div className="record-phrase-toolbar span-2">
          <span>常用词条</span>
          <select className="select" value={phraseField} onChange={(event) => setPhraseField(event.target.value as RecordTextField)} aria-label="词条插入目标字段">{visibleFieldKeys.map((key) => <option key={key} value={key}>{RECORD_FIELD_LABELS[key]}</option>)}</select>
          <div className="record-phrase-chips">{visiblePhrases.length ? visiblePhrases.slice(0, 8).map((item) => <button type="button" key={item.id} onClick={() => insertPhrase(item.content)} title={item.content}>+ {item.content}</button>) : <small>该字段暂无启用词条</small>}</div>
        </div>
        {visibleFieldKeys.map((key) => (
          <Field key={key} label={`${RECORD_FIELD_LABELS[key]}${fieldSettings.fields[key].requiredOnComplete ? '（完成就诊必填）' : ''}`} className="span-2">
            <SuggestingTextarea
              field={key}
              className="textarea"
              rows={key === 'notes' ? 2 : 3}
              value={fieldValues[key]}
              onChange={(next) => setFieldValue(key, next)}
              index={suggestionIndex}
              specialties={specialtyKeys}
              placeholder={RECORD_FIELD_PLACEHOLDERS[key]}
            />
          </Field>
        ))}
      </div>
    </Modal>
    <RecordQualityModal
      open={qualityOpen}
      values={recordValues}
      visitType={visitType}
      visibleFields={visibleFieldKeys}
      requiredFields={visibleFieldKeys.filter((key) => fieldSettings.fields[key].requiredOnComplete)}
      specialties={specialtyKeys}
      reviewKey={`${encounter?.id ?? 'new'}:${qualitySession}`}
      saving={saving}
      onClose={() => setQualityOpen(false)}
      onApply={(field, suggestion) => setRecordValues((before) => ({ ...before, [field]: appendRecordSuggestion(before[field], suggestion) }))}
      onLocate={(field) => {
        setQualityOpen(false);
        requestAnimationFrame(() => {
          const node = document.querySelector<HTMLTextAreaElement>(`[data-record-field="${field}"]`);
          node?.scrollIntoView({ behavior: 'smooth', block: 'center' });
          node?.focus();
        });
      }}
      onConfirm={() => void submit(true)}
    />
    </>
  );
}

function toInputDateTime(iso: string) {
  const date = new Date(iso);
  const offset = date.getTimezoneOffset() * 60000;
  return new Date(date.getTime() - offset).toISOString().slice(0, 16);
}
