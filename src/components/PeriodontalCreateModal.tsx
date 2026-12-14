import React, { useEffect, useMemo, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db } from '@/data/db';
import { EXAM_TYPE_LABELS, PERMANENT_TEETH } from '@/domain/labels';
import type { Encounter, ExamType, Patient, PeriodontalExam } from '@/domain/types';
import { createPeriodontalExam } from '@/services/perioService';
import { todayLocal } from '@/services/id';
import { useSession } from '@/services/session';
import { ToothQuadrantChart } from './ToothQuadrant';
import { PatientSelect } from './PatientSelect';
import { Button, Field, Modal, Notice, useToast } from './ui';
import { DateTimePicker } from '@/components/DateTimePicker';

export function PeriodontalCreateModal({
  open, onClose, patientId: fixedPatientId, encounterId, onCreated,
}: {
  open: boolean;
  onClose: () => void;
  patientId?: string;
  encounterId?: string;
  onCreated?: (exam: PeriodontalExam) => void;
}) {
  const { currentUser, users } = useSession();
  const { toast } = useToast();
  const [patientId, setPatientId] = useState<string | undefined>(fixedPatientId);
  const [type, setType] = useState<ExamType>('FULL');
  const [examinedAt, setExaminedAt] = useState(todayLocal());
  const [examinerId, setExaminerId] = useState('');
  const [encounterLink, setEncounterLink] = useState(encounterId ?? '');
  const [baselineExamId, setBaselineExamId] = useState('');
  const [baselineReason, setBaselineReason] = useState('');
  const [reference, setReference] = useState<'CEJ' | 'FIXED' | 'UNKNOWN'>('CEJ');
  const [included, setIncluded] = useState<string[]>([]);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  const patient = useLiveQuery(() => patientId ? db.patients.get(patientId) : undefined, [patientId]);
  const encounters = useLiveQuery(() => patientId ? db.encounters.where('patientId').equals(patientId).reverse().sortBy('scheduledAt') : Promise.resolve([] as Encounter[]), [patientId]) ?? [];
  const confirmedExams = useLiveQuery(() => patientId ? db.exams.where('patientId').equals(patientId).and((e) => !!e.confirmedVersionId && e.status !== 'VOID').reverse().sortBy('examinedAt') : Promise.resolve([] as PeriodontalExam[]), [patientId]) ?? [];
  const examiners = users.filter((u) => ['DENTIST', 'ASSISTANT', 'ADMIN'].includes(u.role));

  useEffect(() => {
    if (!open) return;
    setPatientId(fixedPatientId);
    setEncounterLink(encounterId ?? '');
    setType('FULL');
    setExaminedAt(todayLocal());
    setExaminerId(currentUser?.id ?? '');
    setBaselineExamId('');
    setBaselineReason('');
    setReference('CEJ');
    setIncluded([]);
    setError('');
  }, [open, fixedPatientId, encounterId, currentUser?.id]);

  useEffect(() => {
    if (type === 'RECALL' && !baselineExamId && confirmedExams[0]) setBaselineExamId(confirmedExams[0].id);
  }, [type, confirmedExams, baselineExamId]);

  const selectedEncounter = useMemo(() => encounters.find((e) => e.id === encounterLink), [encounters, encounterLink]);

  const toggleTooth = (code: string) => {
    setIncluded((current) => current.includes(code) ? current.filter((item) => item !== code) : [...current, code]);
  };

  const submit = async () => {
    if (!patientId) { setError('请先选择患者。'); return; }
    if (type !== 'FULL' && included.length === 0) { setError('局部或复查检查请至少选择一颗纳入牙位。'); return; }
    setSaving(true);
    setError('');
    try {
      const exam = await createPeriodontalExam({
        patientId,
        encounterId: encounterLink || selectedEncounter?.id,
        type,
        examinedAt,
        examinerId: examinerId || currentUser!.id,
        baselineExamId: baselineExamId || undefined,
        baselineReason: baselineReason || undefined,
        reference,
        includedToothCodes: type === 'FULL' ? undefined : included,
      }, currentUser!.id);
      toast('牙周检查单已建立');
      onCreated?.(exam);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : '创建失败');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="新建牙周检查"
      description="使用 FDI 牙位与六位点结构；缺失牙不生成待录入位点，未评估不会被保存为“否”。"
      width={760}
      footer={<><Button onClick={onClose}>取消</Button><Button variant="primary" loading={saving} onClick={submit}>建立检查并录入</Button></>}
    >
      {error && <Notice tone="red">{error}</Notice>}
      <div className="form-grid" style={{ marginTop: error ? 12 : 0 }}>
        <Field label="患者" required className="span-2">
          {fixedPatientId ? <div className="fixed-patient-line">{patient?.name} · {patient?.chartNo}</div> : <PatientSelect value={patientId} onChange={(id) => { setPatientId(id); setEncounterLink(''); setBaselineExamId(''); }} />}
        </Field>
        <Field label="检查类型" required>
          <select className="select" value={type} onChange={(e) => setType(e.target.value as ExamType)}>
            {(Object.keys(EXAM_TYPE_LABELS) as ExamType[]).map((key) => <option key={key} value={key}>{EXAM_TYPE_LABELS[key]}</option>)}
          </select>
        </Field>
        <Field label="检查日期" required><DateTimePicker trigger="input" className="input" value={examinedAt} max={todayLocal()} onChange={(next) => setExaminedAt(next)} /></Field>
        <Field label="检查者"><select className="select" value={examinerId} onChange={(e) => setExaminerId(e.target.value)}>{examiners.map((user) => <option key={user.id} value={user.id}>{user.name} · {user.title}</option>)}</select></Field>
        <Field label="关联就诊"><select className="select" value={encounterLink} onChange={(e) => setEncounterLink(e.target.value)}><option value="">不关联本次就诊</option>{encounters.map((e) => <option key={e.id} value={e.id}>{e.scheduledAt.slice(0, 10)} · {e.visitType} · {e.status}</option>)}</select></Field>
        <Field label="龈缘/CAL 参照" hint={reference === 'CEJ' ? 'CAL = PPD + 带符号龈缘位置' : '非 CEJ 参照时不自动套公式，可逐点直接录入 CAL'}>
          <select className="select" value={reference} onChange={(e) => setReference(e.target.value as typeof reference)}>
            <option value="CEJ">CEJ 可见，采用龈缘位置计算</option>
            <option value="FIXED">支架/固定参照，直接记录相对 CAL</option>
            <option value="UNKNOWN">参照不明，不计算 CAL</option>
          </select>
        </Field>
        {type === 'RECALL' && (
          <>
            <Field label="复查基线" hint="仅可选择已确认版本；不选时须注明原因">
              <select className="select" value={baselineExamId} onChange={(e) => setBaselineExamId(e.target.value)}>
                <option value="">未选择基线</option>
                {confirmedExams.map((exam) => <option key={exam.id} value={exam.id}>{exam.examNo} · {exam.examinedAt} · v{exam.currentVersionId.slice(-4)}</option>)}
              </select>
            </Field>
            {!baselineExamId && <Field label="未选基线原因" required={!baselineExamId}><input className="input" value={baselineReason} onChange={(e) => setBaselineReason(e.target.value)} placeholder="如：外院检查，无可用原始记录" /></Field>}
          </>
        )}
        {type !== 'FULL' && (
          <div className="span-2">
            <Field label={`纳入牙位（已选 ${included.length} 颗）`} required hint="只生成所选牙位的位点；缺失牙可在建立后标记。">
              <ToothPicker selected={included} onToggle={toggleTooth} />
            </Field>
          </div>
        )}
        {type === 'FULL' && <div className="span-2"><Notice tone="gray">全口检查将为 32 颗默认现存牙各生成 6 个位点（共 192 个）。第三磨牙、缺失牙或种植体可在图表中调整。</Notice></div>}
      </div>
    </Modal>
  );
}

function ToothPicker({ selected, onToggle }: { selected: string[]; onToggle: (code: string) => void }) {
  return (
    <div className="tooth-picker">
      <ToothQuadrantChart value={selected} onToggle={onToggle} />
      <div className="tooth-picker-actions">
        <button type="button" className="btn-link" onClick={() => PERMANENT_TEETH.forEach((code) => { if (!selected.includes(code)) onToggle(code); })}>全选</button>
      </div>
    </div>
  );
}

export function patientDisplayName(patient?: Patient) {
  return patient ? `${patient.name}（${patient.chartNo}）` : '';
}
