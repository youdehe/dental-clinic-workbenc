import { useMemo, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { CalendarDays, ChevronDown, ChevronUp, Plus } from 'lucide-react';
import { db } from '@/data/db';
import type { Consultation, Patient } from '@/domain/types';
import { useSession } from '@/services/session';
import { CONSULT_DEAL_INTENT_LABELS, removeConsultation } from '@/services/consultationService';
import { ConsultationFormModal } from '@/components/ConsultationFormModal';
import { ConfirmDialog, useToast } from '@/components/ui';
import { DateTimePicker } from '@/components/DateTimePicker';
import { formatDate } from '@/services/id';

const DETAIL_FIELDS = [
  { key: 'intraoral', label: '口内情况' },
  { key: 'suggestion', label: '建议方案' },
  { key: 'feePlan', label: '费用方案' },
  { key: 'pendingPlan', label: '待治疗方案' },
  { key: 'communication', label: '沟通细节' },
  { key: 'lostReason', label: '未成交原因' },
] as const;

function EmptyArt() {
  return (
    <svg width="104" height="88" viewBox="0 0 104 88" aria-hidden="true">
      <rect x="26" y="4" width="58" height="60" rx="5" fill="#F1F3F5" />
      <rect x="34" y="14" width="42" height="24" rx="3" fill="#DDE1E6" />
      <rect x="34" y="45" width="42" height="5" rx="2.5" fill="#E3E7EB" />
      <rect x="34" y="55" width="42" height="5" rx="2.5" fill="#E3E7EB" />
      <path d="M12 58h80v13a7 7 0 0 1-7 7H19a7 7 0 0 1-7-7V58z" fill="#EAEDF0" />
      <path d="M12 58h80v6H12z" fill="#E1E5E9" />
      <rect x="66" y="0" width="30" height="20" rx="10" fill="#D8DDE2" />
      <circle cx="76" cy="10" r="1.8" fill="#fff" />
      <circle cx="82" cy="10" r="1.8" fill="#fff" />
      <circle cx="88" cy="10" r="1.8" fill="#fff" />
    </svg>
  );
}

export function ConsultationPanel({ patient }: { patient: Patient }) {
  const { currentUser } = useSession();
  const { toast } = useToast();
  const consultations = useLiveQuery(
    () => db.consultations.where('patientId').equals(patient.id).and((item) => !item.deletedAt).reverse().sortBy('visitedAt'),
    [patient.id],
    [] as Consultation[],
  ) ?? [];
  const users = useLiveQuery(() => db.users.toArray(), [], []) ?? [];

  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<Consultation | null>(null);
  const [expandAll, setExpandAll] = useState(false);
  const [expanded, setExpanded] = useState<string[]>([]);
  const [startDraft, setStartDraft] = useState('');
  const [endDraft, setEndDraft] = useState('');
  const [range, setRange] = useState({ start: '', end: '' });
  const [removeTarget, setRemoveTarget] = useState<Consultation | null>(null);

  const rows = useMemo(() => consultations.filter((item) => {
    const day = item.visitedAt.slice(0, 10);
    if (range.start && day < range.start) return false;
    if (range.end && day > range.end) return false;
    return true;
  }), [consultations, range]);

  const toggle = (id: string) => {
    setExpanded((prev) => prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]);
  };

  const resetFilter = () => {
    setStartDraft('');
    setEndDraft('');
    setRange({ start: '', end: '' });
  };

  return (
    <section className="consult-panel">
      <div className="consult-toolbar">
        <button type="button" className="consult-btn consult-btn-primary" onClick={() => { setEditing(null); setFormOpen(true); }}>
          <Plus size={13} />新建咨询
        </button>
        <label className="consult-check">
          <input type="checkbox" checked={expandAll} onChange={(event) => setExpandAll(event.target.checked)} />全部展开
        </label>

        <div className="consult-toolbar-right">
          <span className="consult-toolbar-label">就诊时间：</span>
          <div className="consult-range">
            <span className="consult-range-field">
              <DateTimePicker trigger="input" className={`consult-range-input ${startDraft ? '' : 'is-empty'}`} value={startDraft} onChange={(next) => setStartDraft(next)} aria-label="开始日期" />
              {!startDraft && <span className="consult-range-ph">开始日期</span>}
            </span>
            <span className="consult-range-arrow">→</span>
            <span className="consult-range-field">
              <DateTimePicker trigger="input" className={`consult-range-input ${endDraft ? '' : 'is-empty'}`} value={endDraft} onChange={(next) => setEndDraft(next)} aria-label="结束日期" />
              {!endDraft && <span className="consult-range-ph">结束日期</span>}
            </span>
            <CalendarDays size={14} className="consult-range-icon" />
          </div>
          <button type="button" className="consult-btn consult-btn-primary" onClick={() => setRange({ start: startDraft, end: endDraft })}>查询</button>
          <button type="button" className="consult-btn" onClick={resetFilter}>重置</button>
        </div>
      </div>

      {rows.length === 0 ? (
        <div className="consult-empty">
          <EmptyArt />
          <span>暂无数据</span>
        </div>
      ) : (
        <div className="consult-list">
          {rows.map((item) => {
            const isOpen = expandAll || expanded.includes(item.id);
            const consultant = users.find((user) => user.id === item.consultantId)?.name;
            return (
              <div className="consult-item" key={item.id}>
                <button type="button" className="consult-item-head" onClick={() => toggle(item.id)}>
                  <span className="consult-item-date">{formatDate(item.visitedAt, true)}</span>
                  <span className="consult-item-tag">{item.project || '未填项目'}</span>
                  {item.chiefComplaint && <span className="consult-item-sub">主诉：{item.chiefComplaint}</span>}
                  <span className="consult-item-consultant">咨询师：{consultant || '-'}</span>
                  <span className="consult-item-toggle">{isOpen ? '收起' : '展开'}{isOpen ? <ChevronUp size={13} /> : <ChevronDown size={13} />}</span>
                </button>
                {isOpen && (
                  <div className="consult-item-body">
                    <dl className="consult-item-fields">
                      {DETAIL_FIELDS.map((field) => (
                        <div className="consult-item-field" key={field.key}>
                          <dt>{field.label}</dt>
                          <dd>{item[field.key] || '-'}</dd>
                        </div>
                      ))}
                      <div className="consult-item-field">
                        <dt>成交意愿</dt>
                        <dd>{item.dealIntent ? CONSULT_DEAL_INTENT_LABELS[item.dealIntent] : '-'}</dd>
                      </div>
                      <div className="consult-item-field">
                        <dt>意向说明</dt>
                        <dd>{item.intentNote || '-'}</dd>
                      </div>
                      <div className="consult-item-field">
                        <dt>备注</dt>
                        <dd>{item.note || '-'}</dd>
                      </div>
                    </dl>
                    <div className="consult-item-actions">
                      <button type="button" className="consult-link" onClick={() => { setEditing(item); setFormOpen(true); }}>编辑</button>
                      <button type="button" className="consult-link is-danger" onClick={() => setRemoveTarget(item)}>删除</button>
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      <ConsultationFormModal
        open={formOpen}
        patient={patient}
        consultation={editing}
        onClose={() => setFormOpen(false)}
      />
      <ConfirmDialog
        open={!!removeTarget}
        title="删除咨询记录"
        danger
        confirmText="删除"
        onClose={() => setRemoveTarget(null)}
        onConfirm={async () => {
          if (!removeTarget || !currentUser?.id) return;
          await removeConsultation(removeTarget.id, currentUser.id);
          toast('咨询记录已删除。', 'success');
          setRemoveTarget(null);
        }}
      >
        <p>删除后该条咨询记录不再显示，操作会写入审计日志，确定删除吗？</p>
      </ConfirmDialog>
    </section>
  );
}
