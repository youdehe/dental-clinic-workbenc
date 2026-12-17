import { useEffect, useMemo, useState } from 'react';
import {
  ChevronDown, CircleHelp, Plus, Search, X,
} from 'lucide-react';
import type { Encounter, Receivable, User } from '@/domain/types';
import { formatMoneyFen } from '@/services/financeService';
import {
  buildTreatmentRecordGroups, filterTreatmentRecordGroups,
  type TreatmentStatusFilter,
} from '@/services/treatmentRecordService';
import { Badge, Button, EmptyState } from '@/components/ui';
import { DateTimePicker } from '@/components/DateTimePicker';
import { ToothQuadrantMap } from '@/components/ToothQuadrant';

const STATUS_OPTIONS: Array<{ value: TreatmentStatusFilter; label: string }> = [
  { value: 'ALL', label: '全部状态' },
  { value: 'UNPRICED', label: '待划价' },
  { value: 'PENDING', label: '待收费' },
  { value: 'COMPLETED', label: '完结' },
  { value: 'DEBT', label: '欠费' },
];

export function TreatmentRecordPanel({
  encounters, receivables, users, onAdd, onPriceEncounter, onPriceCharge, onCheckout, onViewDetail,
}: {
  encounters: Encounter[];
  receivables: Receivable[];
  users: User[];
  onAdd: () => void;
  onPriceEncounter: (encounter: Encounter) => void;
  onPriceCharge: (encounter: Encounter) => void;
  onCheckout: (receivableId: string) => void;
  onViewDetail: (encounterId: string) => void;
}) {
  const [statusDraft, setStatusDraft] = useState<TreatmentStatusFilter>('ALL');
  const [status, setStatus] = useState<TreatmentStatusFilter>('ALL');
  const [fromDraft, setFromDraft] = useState('');
  const [toDraft, setToDraft] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [keyword, setKeyword] = useState('');
  const [appliedKeyword, setAppliedKeyword] = useState('');
  const [expandAll, setExpandAll] = useState(true);
  const [collapsedIds, setCollapsedIds] = useState<Set<string>>(new Set());

  const groups = useMemo(() => buildTreatmentRecordGroups({ encounters, receivables, users }), [encounters, receivables, users]);
  const filtered = useMemo(() => filterTreatmentRecordGroups(groups, status, from, to, appliedKeyword), [groups, status, from, to, appliedKeyword]);

  useEffect(() => { setCollapsedIds(new Set()); }, [expandAll]);

  const applyFilters = () => {
    setStatus(statusDraft);
    setFrom(fromDraft.slice(0, 10));
    setTo(toDraft.slice(0, 10));
    setAppliedKeyword(keyword);
  };
  const reset = () => {
    setStatusDraft('ALL'); setStatus('ALL');
    setFromDraft(''); setToDraft(''); setFrom(''); setTo('');
    setKeyword(''); setAppliedKeyword('');
  };

  return <section className="treatment-record-panel">
    <div className="treatment-record-toolbar">
      <Button variant="primary" icon={<Plus size={14} />} onClick={onAdd}>新增处置</Button>
      <label className="treatment-expand-check"><input type="checkbox" checked={expandAll} onChange={(event) => setExpandAll(event.target.checked)} />全部展开</label>
      <span className="treatment-help" title="处置项目来自划价应收单；未划价的病历处置按原文展示，金额标注未核算。"><CircleHelp size={14} />帮助指导</span>
    </div>

    <div className="treatment-filter-bar">
      <div className="treatment-status-filter" role="group" aria-label="处置状态筛选">
        <span>状态：</span>
        {STATUS_OPTIONS.filter((option) => option.value !== 'ALL').map((option) => {
          const active = statusDraft === option.value;
          return <button
            key={option.value}
            type="button"
            className={`treatment-status-chip ${active ? 'active' : ''}`}
            aria-pressed={active}
            onClick={() => setStatusDraft(active ? 'ALL' : option.value)}
          >
            {option.label}<X size={11} />
          </button>;
        })}
      </div>
      <label className="treatment-date-filter">
        <span>就诊日期：</span>
        <DateTimePicker trigger="input" value={fromDraft} placeholder="开始日期" onChange={setFromDraft} />
        <i>→</i>
        <DateTimePicker trigger="input" value={toDraft} placeholder="结束日期" onChange={setToDraft} />
      </label>
      <label className="treatment-search">
        <Search size={14} />
        <input value={keyword} onChange={(event) => setKeyword(event.target.value)} onKeyDown={(event) => { if (event.key === 'Enter') applyFilters(); }} placeholder="搜索处置项目" aria-label="搜索处置项目" />
      </label>
      <Button size="sm" variant="primary" onClick={applyFilters}>查询</Button>
      <Button size="sm" variant="secondary" onClick={reset}>重置</Button>
    </div>

    <div className="treatment-group-list">
      {filtered.map((group) => {
        const expanded = expandAll ? !collapsedIds.has(group.encounter.id) : collapsedIds.has(group.encounter.id);
        const toggle = () => setCollapsedIds((before) => {
          const next = new Set(before);
          if (next.has(group.encounter.id)) next.delete(group.encounter.id);
          else next.add(group.encounter.id);
          return next;
        });
        return <article className={`treatment-group-card ${expanded ? 'expanded' : 'collapsed'}`} key={group.encounter.id}>
          <header className="treatment-group-head">
            <button type="button" className="treatment-group-summary" onClick={toggle} aria-expanded={expanded}>
              <span>就诊类型：<b>{group.visitTypeLabel}</b></span>
              <span>就诊日期：<b>{group.visitedAtLabel}</b></span>
              <Badge tone={group.statusTone}>{group.statusLabel}</Badge>
              {group.encounter.status !== 'COMPLETED' && group.clinicalStatusLabel !== group.statusLabel && <span className="treatment-clinical-status">{group.clinicalStatusLabel}</span>}
              {group.outstandingFen !== undefined && group.outstandingFen > 0 && <span className="treatment-outstanding">欠费 ¥{formatMoneyFen(group.outstandingFen)}</span>}
              <ChevronDown size={14} className={expanded ? '' : 'collapsed'} />
            </button>
            <div className="treatment-group-actions">
              <button type="button" onClick={() => onViewDetail(group.encounter.id)}>查看</button>
              <button type="button" onClick={() => onPriceEncounter(group.encounter)}>处置</button>
              {group.receivableIds.length === 0 && <button
                type="button"
                className="primary"
                onClick={() => onPriceCharge(group.encounter)}
              >{group.hasDraft ? '生成账单' : '划价收费'}</button>}
              {group.receivableIds.length > 0 && group.outstandingFen !== 0 && <button
                type="button"
                className="primary"
                onClick={() => onCheckout(group.receivableIds[group.receivableIds.length - 1])}
              >{group.status === 'DEBT' ? '收欠费' : '收费'}</button>}
            </div>
          </header>
          {expanded && <div className="treatment-lines">
            {group.lines.map((line) => <div className="treatment-line" key={line.id}>
              <div className="treatment-line-mark">
                <ToothQuadrantMap
                  teeth={line.toothCodes}
                  title={line.tooth || line.region ? `牙位：${[line.tooth, line.region].filter(Boolean).join(' · ')}` : '未选择牙位'}
                />
              </div>
              <div className="treatment-line-main">
                <strong>{line.name}</strong>
                {(line.region || (line.tooth && line.toothCodes.length === 0)) && <em className="treatment-tooth">
                  {line.region ? `区域：${line.region}` : `牙位：${line.tooth}`}
                </em>}
              </div>
              <dl className="treatment-line-meta">
                <div><dt>单价：</dt><dd>{line.unitPriceFen === undefined ? '未核算' : `¥${formatMoneyFen(line.unitPriceFen)}`}</dd></div>
                <div><dt>数量：</dt><dd>{line.quantity} {line.unit || (line.source === 'RECEIVABLE' ? '项' : '次')}</dd></div>
                <div><dt>总价：</dt><dd>{line.amountFen === undefined ? '未核算' : `¥${formatMoneyFen(line.amountFen)}`}</dd></div>
                <div><dt>医生：</dt><dd>{line.dentistName || '—'}</dd></div>
              </dl>
            </div>)}
            {!group.lines.length && <div className="treatment-group-empty">本次就诊暂无处置项目</div>}
            {group.totalFen !== undefined && <footer className="treatment-group-total">
              <span>应收合计：<b>¥{formatMoneyFen(group.totalFen)}</b></span>
              <span>未收 / 欠费：<b className={group.outstandingFen ? 'text-red' : ''}>{group.outstandingFen === undefined ? '—' : `¥${formatMoneyFen(group.outstandingFen)}`}</b></span>
            </footer>}
          </div>}
        </article>;
      })}
      {!filtered.length && <EmptyState compact title={groups.length ? '当前筛选条件下没有处置记录' : '暂无处置记录'} description={groups.length ? '请调整状态、日期或项目关键词。' : '可点击“新增处置”选择收费项目；病历中的诊断与治疗内容也会显示在这里。'} />}
    </div>
  </section>;
}
