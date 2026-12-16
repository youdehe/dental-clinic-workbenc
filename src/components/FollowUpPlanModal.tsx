import { useEffect, useMemo, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { Settings2 } from 'lucide-react';
import { db } from '@/data/db';
import type { FollowUp, Patient } from '@/domain/types';
import { useSession } from '@/services/session';
import { ageFromBirthDate } from '@/services/id';
import { saveFollowUp } from '@/services/followUpService';
import {
  FOLLOW_UP_NOTE_MAX_LENGTH, getFollowUpTypeSettings,
} from '@/services/followUpTypeService';
import { Button, Field, Modal, useToast } from '@/components/ui';
import { DateTimePicker } from '@/components/DateTimePicker';
import { PatientSelect } from '@/components/PatientSelect';
import { FollowUpTypeSettingsModal } from './FollowUpTypeSettingsModal';

export function FollowUpPlanModal({
  open, target, patient: patientProp, initialPatientId, onClose, onSaved,
}: {
  open: boolean;
  target?: FollowUp | null;
  patient?: Patient;
  initialPatientId?: string;
  onClose: () => void;
  onSaved?: () => void;
}) {
  const { currentUser, users } = useSession();
  const { toast } = useToast();
  const [patientId, setPatientId] = useState(initialPatientId ?? patientProp?.id ?? '');
  const [encounterId, setEncounterId] = useState('');
  const [encounterTouched, setEncounterTouched] = useState(false);
  const [assigneeId, setAssigneeId] = useState('');
  const [dueAt, setDueAt] = useState('');
  const [typeId, setTypeId] = useState('');
  const [projectId, setProjectId] = useState('');
  const [contentId, setContentId] = useState('');
  const [note, setNote] = useState('');
  const [saving, setSaving] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);

  const settings = useLiveQuery(() => getFollowUpTypeSettings(), [], {
    version: 1, types: [], projects: [], contents: [],
  }) ?? { version: 1 as const, types: [], projects: [], contents: [] };
  const loadedPatient = useLiveQuery(() => patientId ? db.patients.get(patientId) : undefined, [patientId]);
  const patient = loadedPatient ?? (patientProp?.id === patientId ? patientProp : undefined);
  const encounters = useLiveQuery(
    () => patientId ? db.encounters.where('patientId').equals(patientId).toArray() : [],
    [patientId], [],
  ) ?? [];
  const visibleEncounters = useMemo(() => encounters
    .filter((item) => !item.deletedAt && item.status !== 'CANCELLED')
    .sort((a, b) => b.scheduledAt.localeCompare(a.scheduledAt)), [encounters]);
  const types = useMemo(() => [...settings.types].sort((a, b) => a.sortOrder - b.sortOrder), [settings.types]);
  const activeTypeId = types.some((item) => item.id === typeId)
    ? typeId
    : types.find((item) => item.legacyCode === typeId)?.id ?? typeId;
  const selectedType = types.find((item) => item.id === activeTypeId);
  const projects = useMemo(() => [...settings.projects]
    .filter((item) => item.typeId === activeTypeId)
    .sort((a, b) => a.sortOrder - b.sortOrder), [settings.projects, activeTypeId]);
  const selectedProject = projects.find((item) => item.id === projectId);
  const contents = useMemo(() => [...settings.contents]
    .filter((item) => item.projectId === projectId)
    .sort((a, b) => a.sortOrder - b.sortOrder), [settings.contents, projectId]);
  const selectedContent = contents.find((item) => item.id === contentId);
  const missingType = target && activeTypeId && !selectedType
    ? { id: activeTypeId, name: target.typeName || '原回访类型（已删除）' }
    : null;
  const missingProject = target && projectId && !selectedProject
    ? { id: projectId, name: target.projectName || '原回访项目（已删除）' }
    : null;

  useEffect(() => {
    if (!open) return;
    const nextPatientId = target?.patientId ?? initialPatientId ?? patientProp?.id ?? '';
    setPatientId(nextPatientId);
    setEncounterId(target?.encounterId ?? '');
    setEncounterTouched(!!target?.encounterId);
    setAssigneeId(target?.assigneeId ?? currentUser?.id ?? '');
    setDueAt(target?.dueDate ? target.dueDate.slice(0, 16) : '');
    setTypeId(target?.typeId ?? target?.type ?? '');
    setProjectId(target?.projectId ?? '');
    setContentId(target?.contentId ?? '');
    setNote(target?.note ?? '');
    setSettingsOpen(false);
  }, [open, target?.id, currentUser?.id]);

  useEffect(() => {
    if (!open || target || encounterTouched || !visibleEncounters.length) return;
    setEncounterId(visibleEncounters[0].id);
  }, [open, target, encounterTouched, visibleEncounters]);

  if (!open) return null;
  const age = patient ? ageFromBirthDate(patient.birthDate, patient.age) : null;

  const changePatient = (nextId: string | undefined) => {
    setPatientId(nextId ?? '');
    setEncounterId('');
    setEncounterTouched(false);
  };

  const changeType = (nextTypeId: string) => {
    setTypeId(nextTypeId);
    setProjectId('');
    setContentId('');
  };

  const changeProject = (nextProjectId: string) => {
    setProjectId(nextProjectId);
    setContentId('');
  };

  const changeContent = (nextContentId: string) => {
    const previousName = selectedContent?.name;
    const next = contents.find((item) => item.id === nextContentId);
    setContentId(nextContentId);
    if (next && (!note.trim() || note === previousName)) setNote(next.name);
  };

  const submit = async () => {
    if (!currentUser?.id) { toast('请先选择当前员工账号。', 'error'); return; }
    if (!patientId) { toast('请选择患者。', 'error'); return; }
    if (!assigneeId) { toast('请选择计划回访人。', 'error'); return; }
    if (!dueAt) { toast('请选择计划回访时间。', 'error'); return; }
    if (!activeTypeId) { toast('请选择回访类型。', 'error'); return; }
    if (note.trim().length > FOLLOW_UP_NOTE_MAX_LENGTH) {
      toast(`回访内容不能超过 ${FOLLOW_UP_NOTE_MAX_LENGTH} 字。`, 'error');
      return;
    }
    const typeExists = !!selectedType;
    const projectExists = !projectId || !!selectedProject;
    const payload = {
      id: target?.id,
      patientId,
      encounterId: encounterId || undefined,
      examId: target?.examId,
      type: selectedType?.legacyCode ?? selectedType?.id ?? target?.type ?? '',
      ...(typeExists ? { typeId: selectedType!.id } : {}),
      ...(projectExists ? { projectId: projectId || '' } : {}),
      ...(projectExists && contents.some((item) => item.id === contentId) ? { contentId } : {}),
      dueDate: dueAt,
      assigneeId: assigneeId || undefined,
      note: note.trim(),
    };
    setSaving(true);
    try {
      await saveFollowUp(payload, currentUser.id);
      toast(target ? '回访计划已更新。' : '回访计划已创建。', 'success');
      onSaved?.();
      onClose();
    } catch (error) {
      toast(error instanceof Error ? error.message : '保存失败。', 'error');
    } finally { setSaving(false); }
  };

  return <>
    <Modal open onClose={() => !saving && onClose()} title={target ? '编辑回访计划' : '新增回访计划'} width={1080}
      className="followup-plan-modal" headerClassName="followup-execution-header"
      bodyClassName="followup-plan-body"
      footer={<div className="followup-execution-footer">
        <span className="followup-plan-footer-hint">回访任务仅保存在本机，不会自动向患者发送消息。</span>
        <span className="followup-footer-spacer" />
        <Button onClick={onClose} disabled={saving}>取消</Button>
        <Button variant="primary" loading={saving} onClick={() => void submit()}>保存</Button>
      </div>}>
      {patient ? <div className="followup-patient-strip followup-plan-patient-strip">
        <strong>{patient.name}</strong>
        <span className={patient.gender === 'MALE' ? 'male' : 'female'}>{patient.gender === 'MALE' ? '男' : patient.gender === 'FEMALE' ? '女' : '—'}</span>
        <span>病历号：<b>{patient.chartNo}</b></span>
        <span>手机号：<b>{patient.phone || '未记录'}</b></span>
        <span>年龄：<b>{age ?? '—'}</b></span>
        <label className="followup-encounter-select">
          <span>就诊日期：</span>
          <select value={encounterId} onChange={(event) => { setEncounterId(event.target.value); setEncounterTouched(true); }}>
            <option value="">不关联就诊</option>
            {visibleEncounters.map((item) => <option key={item.id} value={item.id}>{item.scheduledAt.slice(0, 16).replace('T', ' ')}</option>)}
          </select>
        </label>
      </div> : <div className="followup-plan-patient-search">
        <Field label="选择患者" required><PatientSelect value={patientId || undefined} onChange={changePatient} /></Field>
      </div>}

      <div className="followup-plan-form-pane">
        <section className="followup-plan-section">
          <h3>回访计划</h3>
          <div className="followup-plan-form-grid">
            <Field label="计划回访人" required>
              <select className="select" value={assigneeId} onChange={(event) => setAssigneeId(event.target.value)}>
                <option value="">请选择</option>
                {users.filter((user) => user.active).map((user) => <option key={user.id} value={user.id}>{user.name}</option>)}
              </select>
            </Field>
            <Field label="计划回访时间" required>
              <DateTimePicker trigger="input" showTime value={dueAt} onChange={setDueAt} />
            </Field>
            <Field label="回访类型" required>
              <div className="followup-type-input-group">
                <select className="select" value={activeTypeId} onChange={(event) => changeType(event.target.value)}>
                  <option value="">请选择</option>
                  {types.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
                  {missingType && <option value={missingType.id}>{missingType.name}</option>}
                </select>
                <button type="button" className="followup-type-settings-button" title="设置回访类型、项目和内容" aria-label="设置回访类型" onClick={() => setSettingsOpen(true)}><Settings2 size={16} /></button>
              </div>
            </Field>
            <Field label="回访项目">
              <select className="select" value={projectId} disabled={!activeTypeId} onChange={(event) => changeProject(event.target.value)}>
                <option value="">不指定项目</option>
                {projects.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
                {missingProject && <option value={missingProject.id}>{missingProject.name}</option>}
              </select>
            </Field>
            <Field label="回访内容模板" hint={selectedContent ? '选择其他模板不会覆盖已修改的文字。' : '可选择模板快速填入下方回访内容。'}>
              <select className="select" value={contentId} disabled={!projectId} onChange={(event) => changeContent(event.target.value)}>
                <option value="">不使用模板</option>
                {contents.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
                {target?.contentId && !selectedContent && <option value={target.contentId}>{target.contentName || '原回访内容（已删除）'}</option>}
              </select>
            </Field>
            <Field label="回访内容" className="followup-plan-note-field">
              <textarea
                className="textarea followup-plan-note"
                rows={6}
                maxLength={FOLLOW_UP_NOTE_MAX_LENGTH}
                value={note}
                onChange={(event) => setNote(event.target.value)}
                placeholder={`不超过 ${FOLLOW_UP_NOTE_MAX_LENGTH} 字`}
              />
              <span className="followup-result-count">{note.length}/{FOLLOW_UP_NOTE_MAX_LENGTH}</span>
            </Field>
          </div>
        </section>
      </div>
    </Modal>
    {settingsOpen && <FollowUpTypeSettingsModal
      initialTypeId={selectedType?.id}
      initialProjectId={selectedProject?.id}
      onClose={() => setSettingsOpen(false)}
    />}
  </>;
}
