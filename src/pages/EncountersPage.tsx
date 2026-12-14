import React, { useEffect, useMemo, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useLiveQuery } from 'dexie-react-hooks';
import { CalendarRange, Plus, Search } from 'lucide-react';
import { db } from '@/data/db';
import { ENCOUNTER_STATUS } from '@/domain/labels';
import { dateKeyLocal, formatDate, todayLocal } from '@/services/id';
import { Button, Card, PageHeader, TableEmpty } from '@/components/ui';
import { EncounterFormModal } from '@/components/EncounterFormModal';
import { DateTimePicker } from '@/components/DateTimePicker';

export function EncountersPage() {
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const [formOpen, setFormOpen] = useState(false);
  const [newPatientId, setNewPatientId] = useState<string | undefined>();
  const [keyword, setKeyword] = useState('');
  const [status, setStatus] = useState('ALL');
  const requestedDate = params.get('date');
  const [date, setDate] = useState(requestedDate === 'today' ? todayLocal() : /^\d{4}-\d{2}-\d{2}$/.test(requestedDate ?? '') ? requestedDate! : todayLocal());
  const encounters = useLiveQuery(() => db.encounters.reverse().sortBy('scheduledAt'), [], []) ?? [];
  const patients = useLiveQuery(() => db.patients.toArray(), [], []) ?? [];
  const patientMap = new Map(patients.map((p) => [p.id, p]));

  useEffect(() => {
    if (params.get('new') === '1') {
      setNewPatientId(params.get('patientId') || undefined);
      setFormOpen(true);
      params.delete('new');
      params.delete('patientId');
      setParams(params, { replace: true });
    }
  }, [params, setParams]);

  const filtered = useMemo(() => encounters.filter((encounter) => {
    // 已取消的就诊默认不展示，仅在选择「已取消」状态时才列出
    if (encounter.status === 'CANCELLED' && status !== 'CANCELLED') return false;
    if (date && dateKeyLocal(encounter.scheduledAt) !== date) return false;
    if (status !== 'ALL' && encounter.status !== status) return false;
    if (keyword) {
      const patient = patientMap.get(encounter.patientId);
      const query = keyword.toLowerCase();
      if (!patient || ![patient.name, patient.chartNo, encounter.chiefComplaint].some((v) => v?.toLowerCase().includes(query))) return false;
    }
    return true;
  }), [encounters, patients, date, status, keyword]);


  return (
    <>
      <PageHeader title="就诊记录" description="预约、到院、接诊、完成与取消状态独立记录；就诊完成不等于病历或报告已完成。"
        actions={<><Button icon={<CalendarRange size={15} />} onClick={() => navigate('/appointments')}>预约看板</Button><Button variant="primary" icon={<Plus size={15} />} onClick={() => { setNewPatientId(undefined); setFormOpen(true); }}>新建就诊</Button></>} />
      <Card>
        <div className="card-body" style={{ paddingBottom: 13 }}>
          <div className="toolbar">
            <div className="search-box" style={{ width: 280 }}><Search size={15} /><input className="input" value={keyword} onChange={(e) => setKeyword(e.target.value)} placeholder="患者 / 门诊号 / 主诉" /></div>
            <DateTimePicker trigger="input" className="input date-input" value={date} onChange={(next) => setDate(next)} />
            <select className="select filter-select" value={status} onChange={(e) => setStatus(e.target.value)}>
              <option value="ALL">全部状态</option>
              {Object.entries(ENCOUNTER_STATUS).map(([value, item]) => <option key={value} value={value}>{item.label}</option>)}
            </select>
            <Button onClick={() => { setDate(''); setStatus('ALL'); setKeyword(''); }}>查看全部日期</Button>
          </div>
        </div>
        <table className="data-table">
          <thead><tr><th>就诊时间</th><th>是否到院</th><th>是否完成</th></tr></thead>
          <tbody>
            {filtered.map((encounter) => (
              <tr key={encounter.id}>
                <td>{formatDate(encounter.scheduledAt, true)}</td>
                <td>{encounter.arrivedAt || ['ARRIVED', 'IN_PROGRESS', 'COMPLETED'].includes(encounter.status) ? '已到院' : '未到院'}</td>
                <td>{encounter.status === 'COMPLETED' ? '已完成' : '未完成'}</td>
              </tr>
            ))}
            {!filtered.length && <TableEmpty colSpan={3} text={encounters.length ? '当前筛选条件下没有就诊记录' : '暂无就诊记录'} />}
          </tbody>
        </table>
      </Card>
      <EncounterFormModal open={formOpen} initialPatientId={newPatientId} onClose={() => setFormOpen(false)} onSaved={() => setFormOpen(false)} />
    </>
  );
}


