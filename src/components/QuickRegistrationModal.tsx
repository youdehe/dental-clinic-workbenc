import React, { useEffect, useMemo, useState } from 'react';
import type { Encounter, Patient } from '@/domain/types';
import { saveEncounter } from '@/services/patientService';
import { nowIso, todayLocal } from '@/services/id';
import { useSession } from '@/services/session';
import { Button, Modal, Notice, useToast } from './ui';

/** 挂号只需选择接诊医生：时间取下一位整点、状态直接为已到院。 */
function nextSlotIso() {
  const date = new Date();
  date.setMinutes(Math.ceil(date.getMinutes() / 30) * 30, 0, 0);
  return date.toISOString();
}

export function QuickRegistrationModal({
  open, patient, onClose, onDone,
}: {
  open: boolean;
  patient: Patient | null;
  onClose: () => void;
  onDone?: (encounter: Encounter) => void;
}) {
  const { currentUser, users } = useSession();
  const { toast } = useToast();
  const dentists = useMemo(
    () => users.filter((user) => ['DENTIST', 'ADMIN'].includes(user.role) && user.active !== false),
    [users],
  );
  const preferred = dentists.some((item) => item.id === currentUser?.id) ? currentUser!.id : dentists[0]?.id ?? '';
  const [dentistId, setDentistId] = useState(preferred);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    setDentistId(preferred);
    setError('');
    setSaving(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, patient?.id]);

  const submit = async () => {
    if (!patient || !currentUser) return;
    if (!dentistId) { setError('请选择接诊医生。'); return; }
    setSaving(true);
    setError('');
    try {
      const saved = await saveEncounter({
        patientId: patient.id,
        dentistId,
        scheduledAt: nextSlotIso(),
        durationMinutes: 30,
        visitType: 'NEW',
        status: 'ARRIVED',
        registeredAt: nowIso(),
      }, currentUser.id);
      toast(`${patient.name} 已挂号，进入今日接诊队列`);
      onDone?.(saved);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : '挂号失败');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="挂号"
      description={`${todayLocal()} · 选择接诊医生后即刻进入今日接诊队列`}
      width={520}
      footer={<><Button onClick={onClose} disabled={saving}>取消</Button><Button variant="primary" loading={saving} onClick={submit}>确认挂号</Button></>}
    >
      {error && <Notice tone="red">{error}</Notice>}
      {patient && (
        <div className="quick-reg-patient">
          <span className="avatar">{patient.name.slice(-1)}</span>
          <div>
            <strong>{patient.name}</strong>
            <div className="cell-secondary">{patient.chartNo}{patient.phone ? ` · ${patient.phone}` : ''}</div>
          </div>
        </div>
      )}
      <div className="quick-reg-doctors" role="radiogroup" aria-label="接诊医生">
        {dentists.map((doctor) => (
          <button
            key={doctor.id}
            type="button"
            role="radio"
            aria-checked={dentistId === doctor.id}
            className={`quick-reg-doctor ${dentistId === doctor.id ? 'active' : ''}`}
            onClick={() => setDentistId(doctor.id)}
          >
            <strong>{doctor.name}</strong>
            <span>{doctor.title}</span>
          </button>
        ))}
        {!dentists.length && <div className="cell-secondary">暂无可接诊医生，请先在人事管理中维护。</div>}
      </div>
    </Modal>
  );
}
