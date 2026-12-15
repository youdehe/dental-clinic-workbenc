import { useEffect, useMemo, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  ArrowRight, CalendarDays, CheckCircle2, ClipboardCheck, Factory, Filter, RotateCcw,
} from 'lucide-react';
import { db } from '@/data/db';
import type { LabOrder } from '@/domain/types';
import { Badge, Button, Card, EmptyState, Field, Modal, Notice, useToast } from '@/components/ui';
import { DateTimePicker } from '@/components/DateTimePicker';
import { useSession } from '@/services/session';
import { formatDate } from '@/services/id';
import { LAB_STATUS_LABELS, LAB_STATUS_TONES, recordLabFactorySigned, recordLabRework } from '@/services/labService';
import { labOrderQuantity } from '@/domain/labOrder';
import { LabOrderItemsTableContent } from './LabOrderItemCards';
import {
  availableTaskPeriods, buildLabTaskReport, currentMonthKey,
  type LabTaskPeriod,
} from '@/services/labTaskStatsService';

/** 与患者、收费等列表一致：日期为主，详情和动态记录可显示到分钟。 */
export function LabDateValue({ value, withTime = false, missing = '未记录' }: {
  value?: string;
  withTime?: boolean;
  missing?: string;
}) {
  if (!value) return <span className="lab-date-text is-missing">{missing}</span>;
  return <time className="lab-date-text" dateTime={value} title={value.length === 10 ? formatDate(value) : formatDate(value, true)}>{formatDate(value, withTime)}</time>;
}

function periodLabel(period: LabTaskPeriod, key: string) {
  return period === 'month' ? key : `${key} 年`;
}

/** 发出加工任务的统计与明细；与成本分析分开，不读取或改写价目。 */
export function LabTaskAnalytics({ onOpenOrder, standalone = false }: {
  onOpenOrder: (order: LabOrder) => void;
  /** 独立页面已有 PageHeader，卡片不再保留顶部外边距与重复主标题。 */
  standalone?: boolean;
}) {
  const orders = useLiveQuery(() => db.labOrders.toArray(), [], []) ?? [];
  const events = useLiveQuery(() => db.labProgressEvents.toArray(), [], []) ?? [];
  const patients = useLiveQuery(() => db.patients.toArray(), [], []) ?? [];
  const [period, setPeriod] = useState<LabTaskPeriod>('month');
  const [periodKey, setPeriodKey] = useState(currentMonthKey);
  const [factoryFilter, setFactoryFilter] = useState('ALL');

  const patientMap = useMemo(() => new Map(patients.map((patient) => [patient.id, patient])), [patients]);
  const periods = useMemo(() => availableTaskPeriods(orders), [orders]);
  const report = useMemo(
    () => buildLabTaskReport(orders, events, period, periodKey, factoryFilter),
    [orders, events, period, periodKey, factoryFilter],
  );

  // 切换月/年时尽量保留同一个时间归属；不存在的周期显示真实空状态。
  const switchPeriod = (next: LabTaskPeriod) => {
    if (next === period) return;
    if (next === 'year') {
      setPeriodKey(periodKey.slice(0, 4));
    } else {
      const year = periodKey.slice(0, 4);
      const month = periods.months.find((key) => key.startsWith(year));
      setPeriodKey(month ?? `${year}-${String(new Date().getMonth() + 1).padStart(2, '0')}`);
    }
    setPeriod(next);
  };

  const resetFactory = () => setFactoryFilter('ALL');
  const periodOptions = period === 'month' ? periods.months : periods.years;
  const selectedFactoryMissing = factoryFilter !== 'ALL' && !report.factorySummaries.some((item) => item.factoryName === factoryFilter);

  return <Card className={`lab-task-card${standalone ? ' is-standalone' : ''}`}>
    <div className="card-header lab-task-header">
      <div className="lab-task-header-copy">
        {!standalone ? <>
          <div className="card-title">加工任务统计</div>
          <span className="card-extra">按实际发出日期归月 / 年；展示厂签、收回、完结与返工情况</span>
        </> : <>
          <div className="lab-task-header-title"><Filter size={14} />统计范围</div>
          <span className="card-extra">仅统计已登记发出日期的加工单</span>
        </>}
      </div>
      <div className="lab-task-controls">
        <div className="lab-task-period-switch" aria-label="统计周期类型">
          <button type="button" className={period === 'month' ? 'active' : ''} aria-pressed={period === 'month'} onClick={() => switchPeriod('month')}>按月</button>
          <button type="button" className={period === 'year' ? 'active' : ''} aria-pressed={period === 'year'} onClick={() => switchPeriod('year')}>按年</button>
        </div>
        <label className="lab-task-select-wrap lab-task-period-select">
          <CalendarDays size={14} />
          <select className="select" value={periodKey} onChange={(event) => setPeriodKey(event.target.value)} aria-label="选择统计月份或年份">
            {!periodOptions.includes(periodKey) && <option value={periodKey}>{periodLabel(period, periodKey)}</option>}
            {periodOptions.map((key) => <option key={key} value={key}>{periodLabel(period, key)}</option>)}
          </select>
        </label>
        <label className="lab-task-select-wrap lab-task-factory-select">
          <Factory size={14} />
          <select className="select" value={factoryFilter} onChange={(event) => setFactoryFilter(event.target.value)} aria-label="按加工厂筛选统计">
            <option value="ALL">全部加工厂</option>
            {selectedFactoryMissing && <option value={factoryFilter}>{factoryFilter}</option>}
            {report.factorySummaries.map((item) => <option key={item.factoryName} value={item.factoryName}>{item.factoryName}</option>)}
          </select>
        </label>
      </div>
    </div>

    <div className="card-body lab-task-body">
      <div className="lab-task-metrics">
        <div><span>发出加工单</span><strong>{report.totals.orderCount}<small>单</small></strong></div>
        <div><span>加工数量</span><strong>{report.totals.quantity}<small>件 / 颗</small></strong></div>
        <div><span>厂签已记录 / 未记录</span><strong>{report.totals.signedCount}<small>/ {report.totals.missingSignCount} 单</small></strong></div>
        <div><span>收回已记录 / 未记录</span><strong>{report.totals.receivedCount}<small>/ {report.totals.missingReceiveCount} 单</small></strong></div>
        <div><span>已完结 / 未完结</span><strong>{report.totals.completedCount}<small>/ {report.totals.pendingCompleteCount} 单</small></strong></div>
        <div className={report.totals.reworkOrderCount ? 'has-rework' : ''}><span>返工单 / 返工次数</span><strong>{report.totals.reworkOrderCount}<small>/ {report.totals.reworkCount} 次</small></strong></div>
      </div>

      <section className="lab-task-factories">
        <div className="lab-task-section-head">
          <h4>加工厂任务汇总</h4>
          <span>点击厂名或“查看任务”筛选下方明细</span>
          {factoryFilter !== 'ALL' && <button type="button" className="notice-link" onClick={resetFactory}>查看全部加工厂</button>}
        </div>
        {report.factorySummaries.length ? <div className="table-wrap">
          <table className="data-table lab-task-factory-table">
            <thead><tr>
              <th>加工厂</th><th>加工单</th><th>数量</th><th>已厂签</th><th>已收回</th><th>已完结</th><th>返工单 / 次数</th><th>明细</th>
            </tr></thead>
            <tbody>
              {report.factorySummaries.map((item) => <tr key={item.factoryName} className={factoryFilter === item.factoryName ? 'active' : ''}>
                <td><button type="button" className="lab-task-factory-link" onClick={() => setFactoryFilter(factoryFilter === item.factoryName ? 'ALL' : item.factoryName)}><Factory size={13} />{item.factoryName}</button></td>
                <td>{item.orderCount} 单</td>
                <td>{item.quantity}</td>
                <td>{item.signedCount}<span className="lab-task-table-muted"> / {item.orderCount}</span></td>
                <td>{item.receivedCount}<span className="lab-task-table-muted"> / {item.orderCount}</span></td>
                <td>{item.completedCount}<span className="lab-task-table-muted"> / {item.orderCount}</span></td>
                <td>{item.reworkCount ? <Badge tone="orange">{item.reworkOrderCount} 单 / {item.reworkCount} 次</Badge> : <span className="lab-task-table-muted">无返工登记</span>}</td>
                <td><button type="button" className="table-primary-link" onClick={() => setFactoryFilter(item.factoryName)}>查看任务<ArrowRight size={12} /></button></td>
              </tr>)}
            </tbody>
          </table>
        </div> : <div className="lab-task-inline-empty">该{period === 'month' ? '月' : '年'}暂无已发出的加工任务。</div>}
      </section>

      <section className="lab-task-detail-section">
        <div className="lab-task-section-head">
          <h4>任务明细 <span>{factoryFilter === 'ALL' ? '全部加工厂' : factoryFilter} · {report.lines.length} 单</span></h4>
          <span title="厂签指加工厂签收；收回指诊所收到寄回修复体。无寄出日期不推定归期，返工按发出单累计。">厂签 = 加工厂签收 · 收回 = 诊所收到修复体 · 返工按发出单累计</span>
        </div>
        {report.lines.length ? <div className="table-wrap lab-task-detail-wrap">
          <table className="data-table lab-task-detail-table">
            <thead><tr>
              <th>加工单号 / 患者</th><th>加工项目</th><th>加工厂</th><th>数量</th><th>发出日期</th><th>加工厂签收</th><th>诊所签收 / 收回</th><th>完结日期</th><th>是否返工</th><th>当前状态</th><th>操作</th>
            </tr></thead>
            <tbody>
              {report.lines.map((line) => {
                const { order } = line;
                const patient = order.patientId ? patientMap.get(order.patientId) : undefined;
                return <tr key={order.id} onClick={() => onOpenOrder(order)} className="clickable">
                  <td><button type="button" className="table-primary-link mono" onClick={(event) => { event.stopPropagation(); onOpenOrder(order); }}>{order.orderNo}</button><div className="cell-secondary">{patient?.name || '未关联患者'}{patient?.chartNo ? ` · ${patient.chartNo}` : ''}</div></td>
                  <td><LabOrderItemsTableContent order={order} showDelivery /></td>
                  <td>{order.labName}</td>
                  <td>共 {labOrderQuantity(order)} 件</td>
                  <td className="lab-task-date-cell"><LabDateValue value={order.sentAt} /></td>
                  <td className="lab-task-date-cell"><LabDateValue value={line.factorySignedAt} /></td>
                  <td className="lab-task-date-cell"><LabDateValue value={order.receivedAt} /></td>
                  <td className="lab-task-date-cell"><LabDateValue value={order.completedAt} /></td>
                  <td>{line.reworkCount
                    ? <Badge tone="orange">{line.reworkCount} 次</Badge>
                    : <span className="lab-task-table-muted">—</span>}
                    {line.lastReworkNote && <div className="cell-secondary lab-task-rework-note" title={line.lastReworkNote}>{line.lastReworkNote}</div>}
                  </td>
                  <td>{order.status === 'CANCELLED' ? <Badge tone="gray">已取消</Badge> : <Badge tone={LAB_STATUS_TONES[order.status]}>{LAB_STATUS_LABELS[order.status]}</Badge>}</td>
                  <td><Button size="sm" variant="link" onClick={(event) => { event.stopPropagation(); onOpenOrder(order); }}>详情</Button></td>
                </tr>;
              })}
            </tbody>
          </table>
        </div> : <EmptyState
          compact
          icon={<ClipboardCheck size={25} />}
          title={factoryFilter === 'ALL' ? '当前周期没有已发出的加工单' : '该加工厂在当前周期没有任务'}
          description="待寄出草稿、已取消单和缺少寄出日期的历史单不计入；其他日期未登记时显示“未记录”，不用预计交期代替。"
          action={factoryFilter !== 'ALL' ? <Button size="sm" onClick={resetFactory}>查看全部加工厂</Button> : undefined}
        />}
      </section>
    </div>
  </Card>;
}

export interface LabProgressRecordTarget {
  order: LabOrder;
  type: 'FACTORY_SIGNED' | 'REWORK';
}

function localDateTimeInputValue(date = new Date()) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  const hour = String(date.getHours()).padStart(2, '0');
  const minute = String(date.getMinutes()).padStart(2, '0');
  const second = String(date.getSeconds()).padStart(2, '0');
  return `${year}-${month}-${day}T${hour}:${minute}:${second}`;
}

/** 厂签与返工均为追加式进度事件，不改变原加工单状态。 */
export function LabProgressRecordModal({ target, onClose }: {
  target: LabProgressRecordTarget | null;
  onClose: () => void;
}) {
  const { currentUser } = useSession();
  const { toast } = useToast();
  const [occurredAt, setOccurredAt] = useState(localDateTimeInputValue);
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!target) return;
    setOccurredAt(localDateTimeInputValue());
    setNote('');
    setError('');
    setSaving(false);
  }, [target]);

  if (!target) return null;
  const isRework = target.type === 'REWORK';
  const order = target.order;

  const submit = async () => {
    if (!currentUser || saving) return;
    if (!occurredAt) {
      setError('请选择实际发生时间。');
      return;
    }
    if (isRework && !note.trim()) {
      setError('请填写返工原因、内容或处理结果。');
      return;
    }
    setSaving(true);
    setError('');
    try {
      const input = { occurredAt: occurredAt ? new Date(occurredAt).toISOString() : undefined, note };
      if (isRework) {
        await recordLabRework(order.id, currentUser.id, input);
        toast('返工已登记，并写入加工单进度记录');
      } else {
        await recordLabFactorySigned(order.id, currentUser.id, input);
        toast('加工厂签收时间已补登');
      }
      onClose();
    } catch (submitError) {
      setError(submitError instanceof Error ? submitError.message : '登记失败');
    } finally {
      setSaving(false);
    }
  };

  return <Modal
    open
    onClose={onClose}
    title={isRework ? '登记返工' : '登记加工厂签收'}
    description={`${order.orderNo} · ${order.itemName}${(order.items?.length ?? 0) > 1 ? ` 等 ${order.items?.length} 项` : ''} · ${order.labName}`}
    width={480}
    footer={<>
      <Button onClick={onClose}>取消</Button>
      <Button variant="primary" loading={saving} onClick={() => void submit()}>保存登记</Button>
    </>}
  >
    <div className="lab-progress-record-form">
      {error && <div role="alert"><Notice tone="red">{error}</Notice></div>}
      <Field label={isRework ? '返工实际发生时间' : '厂签实际时间'} required>
        <DateTimePicker trigger="input" className="input" value={occurredAt} showTime max={localDateTimeInputValue()} onChange={(next) => setOccurredAt(next)} />
      </Field>
      <Field
        label={isRework ? '返工说明' : '签收备注'}
        required={isRework}
        hint={isRework ? '例如：边缘不密合退回重做、返工后已重新寄出。每次保存计为一次返工。' : '可填写厂方签收人、快递信息等；没有可留空。'}
      >
        <textarea className="textarea" rows={3} value={note} onChange={(event) => setNote(event.target.value)} placeholder={isRework ? '请填写返工原因、处理内容与当前结果' : '选填：签收人、快递单号或沟通记录'} />
      </Field>
      <div className="lab-progress-record-tip">
        {isRework ? <RotateCcw size={14} /> : <CheckCircle2 size={14} />}
        <span>只追加进度与统计记录，不回退当前加工状态，也不改变原有成本计算。</span>
      </div>
    </div>
  </Modal>;
}
