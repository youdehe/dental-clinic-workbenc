import { useEffect, useMemo, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { useNavigate } from 'react-router-dom';
import { ChevronDown, Settings } from 'lucide-react';
import { db } from '@/data/db';
import type { Consultation, ConsultationDealIntent, Patient } from '@/domain/types';
import { useSession } from '@/services/session';
import { CONSULT_DEAL_INTENT_LABELS, saveConsultation } from '@/services/consultationService';
import { ageFromBirthDate, todayLocal } from '@/services/id';
import { Modal, useToast } from '@/components/ui';
import { DateTimePicker } from '@/components/DateTimePicker';

const PROJECT_OPTIONS = ['正畸', '种植', '修复', '儿牙', '牙周', '美白', '综合治疗'];
const COMPLAINT_OPTIONS = ['牙齿不齐', '牙齿缺失', '牙齿疼痛', '牙齿变色', '牙龈出血', '常规检查'];

const CONTENT_FIELDS = [
  { key: 'intraoral', label: '口内情况：', placeholder: '请填写口内情况' },
  { key: 'suggestion', label: '建议方案：', placeholder: '请填写建议方案' },
  { key: 'feePlan', label: '费用方案：', placeholder: '请填写费用方案' },
  { key: 'pendingPlan', label: '待治疗方案：', placeholder: '请填写待治疗方案' },
  { key: 'communication', label: '沟通细节：', placeholder: '请填写沟通细节' },
  { key: 'lostReason', label: '未成交原因：', placeholder: '请填写未成交原因' },
] as const;

type ContentKey = typeof CONTENT_FIELDS[number]['key'];
type ContentValues = Record<ContentKey, string>;

const EMPTY_CONTENT: ContentValues = {
  intraoral: '', suggestion: '', feePlan: '', pendingPlan: '', communication: '', lostReason: '',
};

function nowLocalInput(): string {
  const date = new Date();
  date.setSeconds(0, 0);
  const offset = date.getTimezoneOffset() * 60000;
  return new Date(date.getTime() - offset).toISOString().slice(0, 16);
}

export function ConsultationFormModal({
  open, patient, consultation, onClose, onSaved,
}: {
  open: boolean;
  patient: Patient;
  consultation?: Consultation | null;
  onClose: () => void;
  onSaved?: (item: Consultation) => void;
}) {
  const navigate = useNavigate();
  const { currentUser } = useSession();
  const { toast } = useToast();
  const users = useLiveQuery(() => db.users.filter((user) => user.active).toArray(), [], []) ?? [];
  const treatmentItems = useLiveQuery(() => db.treatmentItems.filter((item) => item.active).toArray(), [], []) ?? [];

  const [visitedAt, setVisitedAt] = useState(nowLocalInput());
  const [project, setProject] = useState('');
  const [chiefComplaint, setChiefComplaint] = useState('');
  const [consultantId, setConsultantId] = useState('');
  const [content, setContent] = useState<ContentValues>(EMPTY_CONTENT);
  const [dealIntent, setDealIntent] = useState<'' | ConsultationDealIntent>('');
  const [intentNote, setIntentNote] = useState('');
  const [note, setNote] = useState('');
  const [saving, setSaving] = useState(false);

  const projectOptions = useMemo(() => {
    const names = treatmentItems.map((item) => item.name).filter(Boolean);
    return [...new Set([...PROJECT_OPTIONS, ...names])];
  }, [treatmentItems]);

  useEffect(() => {
    if (!open) return;
    setVisitedAt(consultation?.visitedAt ?? nowLocalInput());
    setProject(consultation?.project ?? '');
    setChiefComplaint(consultation?.chiefComplaint ?? '');
    setConsultantId(consultation?.consultantId ?? currentUser?.id ?? '');
    setContent({
      intraoral: consultation?.intraoral ?? '',
      suggestion: consultation?.suggestion ?? '',
      feePlan: consultation?.feePlan ?? '',
      pendingPlan: consultation?.pendingPlan ?? '',
      communication: consultation?.communication ?? '',
      lostReason: consultation?.lostReason ?? '',
    });
    setDealIntent(consultation?.dealIntent ?? '');
    setIntentNote(consultation?.intentNote ?? '');
    setNote(consultation?.note ?? '');
  }, [open, consultation, currentUser?.id]);

  const submit = async () => {
    if (!currentUser?.id) { toast('请先选择当前员工账号。', 'error'); return; }
    if (!visitedAt) { toast('请选择就诊日期。', 'error'); return; }
    if (!project) { toast('请选择咨询项目。', 'error'); return; }
    if (!consultantId) { toast('请选择咨询师。', 'error'); return; }
    setSaving(true);
    try {
      const saved = await saveConsultation({
        patientId: patient.id,
        visitedAt,
        project,
        chiefComplaint,
        consultantId,
        dealIntent: dealIntent || undefined,
        intentNote,
        note,
        ...content,
      }, currentUser.id, consultation?.id);
      toast(consultation ? '咨询记录已更新。' : '咨询记录已保存。', 'success');
      onSaved?.(saved);
      onClose();
    } catch (error) {
      toast(error instanceof Error ? error.message : '保存失败，请稍后重试。', 'error');
    } finally {
      setSaving(false);
    }
  };

  const age = ageFromBirthDate(patient.birthDate, patient.age);
  const genderText = patient.gender === 'MALE' ? '男' : patient.gender === 'FEMALE' ? '女' : '-';
  const primaryDoctor = users.find((user) => user.id === patient.primaryDentistId)?.name;
  const today = todayLocal();

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={consultation ? '编辑咨询' : '记录咨询'}
      width={1000}
      className="consult-modal"
      headerClassName="consult-modal-header"
      bodyClassName="consult-modal-body"
      footerClassName="consult-modal-footer"
      footer={<>
        <button type="button" className="consult-btn" onClick={onClose}>取消</button>
        <button type="button" className="consult-btn consult-btn-primary" onClick={submit} disabled={saving}>{saving ? '保存中…' : '确定'}</button>
      </>}
    >
      <div className="consult-patient-bar">
        <span className="consult-patient-item"><em>患者姓名：</em><b>{patient.name}</b></span>
        <span className="consult-patient-item"><em>性别：</em><b>{genderText}</b></span>
        <span className="consult-patient-item"><em>年龄：</em><b>{age ?? '-'}</b></span>
        <span className="consult-patient-item"><em>手机号：</em><b>{patient.phone || '-'}</b></span>
        <span className="consult-patient-item"><em>患者来源：</em><b>{patient.sourceChannel || '-'}</b></span>
        <span className="consult-patient-item"><em>主治医生：</em><b>{primaryDoctor || '-'}</b></span>
      </div>

      <div className="consult-form">
        <div className="consult-row">
          <label className="consult-label is-required">就诊日期：</label>
          <div className="consult-datetime" style={{ width: 186 }}>
            <DateTimePicker
              trigger="input"
              className="consult-input"
              value={visitedAt}
              showTime
              max={today + 'T23:59'}
              onChange={(next) => setVisitedAt(next)}
            />
            <ChevronDown size={13} className="consult-datetime-icon" />
          </div>
        </div>

        <div className="consult-row">
          <label className="consult-label is-required">咨询项目：</label>
          <select className="consult-input consult-select" style={{ width: 190 }} value={project} onChange={(event) => setProject(event.target.value)}>
            <option value="">请选择</option>
            {projectOptions.map((name) => <option key={name} value={name}>{name}</option>)}
          </select>
          <button type="button" className="consult-gear" title="在设置 → 收费项目中维护咨询项目" aria-label="在收费项目设置中维护咨询项目" onClick={() => { onClose(); navigate('/management/charge-items'); }}><Settings size={15} /></button>

          <label className="consult-label is-inline">就诊主诉：</label>
          <select className="consult-input consult-select" style={{ width: 201 }} value={chiefComplaint} onChange={(event) => setChiefComplaint(event.target.value)}>
            <option value="">请选择</option>
            {COMPLAINT_OPTIONS.map((name) => <option key={name} value={name}>{name}</option>)}
          </select>
          <button type="button" className="consult-gear" title="维护就诊主诉" onClick={() => toast('就诊主诉字典暂未接入，可先选择常用项。', 'info')}><Settings size={15} /></button>

          <label className="consult-label is-inline is-required">咨询师：</label>
          <select className="consult-input consult-select consult-grow" value={consultantId} onChange={(event) => setConsultantId(event.target.value)}>
            <option value="">请选择</option>
            {users.map((user) => <option key={user.id} value={user.id}>{user.name}{user.title ? ` · ${user.title}` : ''}</option>)}
          </select>
        </div>

        <div className="consult-row consult-row-top">
          <label className="consult-label">咨询内容：</label>
          <div className="consult-content-box">
            {CONTENT_FIELDS.map((field) => {
              const value = content[field.key];
              return (
                <div className="consult-content-row" key={field.key}>
                  <label className="consult-content-label">{field.label}</label>
                  <div className="consult-counter-wrap">
                    <input
                      className="consult-input"
                      value={value}
                      maxLength={200}
                      placeholder={field.placeholder}
                      onChange={(event) => setContent((prev) => ({ ...prev, [field.key]: event.target.value }))}
                    />
                    <span className="consult-counter">{value.length} / 200</span>
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        <div className="consult-row">
          <label className="consult-label">成交意愿：</label>
          <select className="consult-input consult-select" style={{ width: 158 }} value={dealIntent} onChange={(event) => setDealIntent(event.target.value as '' | ConsultationDealIntent)}>
            <option value="">请选择</option>
            {(Object.keys(CONSULT_DEAL_INTENT_LABELS) as ConsultationDealIntent[]).map((key) => (
              <option key={key} value={key}>{CONSULT_DEAL_INTENT_LABELS[key]}</option>
            ))}
          </select>
          <label className="consult-label is-inline">意向说明：</label>
          <div className="consult-counter-wrap consult-grow">
            <input className="consult-input" value={intentNote} maxLength={200} placeholder="请填写意向说明" onChange={(event) => setIntentNote(event.target.value)} />
            <span className="consult-counter">{intentNote.length} / 200</span>
          </div>
        </div>

        <div className="consult-row">
          <label className="consult-label">备注：</label>
          <div className="consult-counter-wrap consult-grow">
            <input className="consult-input" value={note} maxLength={500} placeholder="请填写备注" onChange={(event) => setNote(event.target.value)} />
            <span className="consult-counter">{note.length} / 500</span>
          </div>
        </div>
      </div>
    </Modal>
  );
}
