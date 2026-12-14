import React from 'react';
import { useNavigate } from 'react-router-dom';
import { Phone, ShieldAlert } from 'lucide-react';
import type { Patient } from '@/domain/types';
import { ageFromBirthDate, formatDate } from '@/services/id';
import { GENDER_LABELS } from '@/domain/labels';
import { Badge, Button } from './ui';

export function PatientBanner({ patient, actions }: { patient: Patient; actions?: React.ReactNode }) {
  const navigate = useNavigate();
  return (
    <div className="patient-banner">
      <div className="patient-banner-main">
        <span className="avatar lg">{patient.name.slice(-1)}</span>
        <div>
          <div className="patient-banner-name">
            {patient.name}
            {patient.tags.includes('演示数据') && <Badge tone="orange">演示数据</Badge>}
          </div>
          <div className="patient-banner-meta">
            <span>{patient.gender === 'UNKNOWN' ? GENDER_LABELS.UNKNOWN : GENDER_LABELS[patient.gender]}</span>
            <span>{ageFromBirthDate(patient.birthDate, patient.age) !== null ? `${ageFromBirthDate(patient.birthDate, patient.age)} 岁` : '年龄未知'}</span>
            <span>门诊号 {patient.chartNo}</span>
          </div>
        </div>
      </div>
      <div className="patient-banner-facts">
        <div><div className="patient-fact-label">联系电话</div><div className="patient-fact-value">{patient.phone || '未记录'}</div></div>
        <div><div className="patient-fact-label">出生日期</div><div className="patient-fact-value">{patient.birthDate ? formatDate(patient.birthDate) : '未记录'}</div></div>
        <div><div className="patient-fact-label">最近就诊</div><div className="patient-fact-value">{patient.lastVisitAt ? formatDate(patient.lastVisitAt) : '暂无'}</div></div>
        {patient.allergies && (
          <div style={{ maxWidth: 220 }}>
            <div className="patient-fact-label" style={{ color: patient.allergies.includes('未核实') ? undefined : '#c33e3e' }}>
              <ShieldAlert size={11} style={{ verticalAlign: -2, marginRight: 3 }} />过敏 / 健康提示
            </div>
            <div className="patient-fact-value" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={patient.allergies}>{patient.allergies}</div>
          </div>
        )}
      </div>
      <div className="patient-banner-actions">
        <Button size="sm" onClick={() => navigate(`/patients/${patient.id}`)}>患者 360</Button>
        {actions}
      </div>
    </div>
  );
}

export function PhoneLink({ phone }: { phone?: string }) {
  return phone ? <a href={`tel:${phone}`}><Phone size={12} />{phone}</a> : <>未记录</>;
}
