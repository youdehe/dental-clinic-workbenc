import React, { useMemo, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import dayjs from 'dayjs';
import {
  ArrowDownRight, ArrowUpRight, Camera, Download, FileImage, LoaderCircle, Pencil, Plus, ScanText, Search, Trash2,
} from 'lucide-react';
import { db } from '@/data/db';
import type {
  FinanceCategory,
  FinancePaymentMethod,
  FinanceTransaction,
  FinanceTransactionType,
} from '@/domain/types';
import { useSession } from '@/services/session';
import {
  FINANCE_CATEGORIES, FINANCE_PAYMENT_LABELS, categoryLabel, formatMoneyFen,
  parseAmountToFen, saveFinanceTransaction, toAmountInput, voidFinanceTransaction,
} from '@/services/financeService';
import { recordAudit } from '@/services/audit';
import { dateKeyLocal, downloadBlob, formatDate, todayLocal } from '@/services/id';
import { PatientSelect } from '@/components/PatientSelect';
import {
  Badge, Button, Card, EmptyState, Field, Modal, Notice, PageHeader, useToast,
} from '@/components/ui';
import { FinanceReportPanel, type FinanceReportView } from '@/components/FinanceReportPanel';
import { FinanceTaxPanel } from '@/components/FinanceTaxPanel';
import { DateTimePicker } from '@/components/DateTimePicker';
import { ExpenseReceiptUploader } from '@/components/ExpenseReceiptUploader';
import { storeExpenseReceipts, type ExpenseReceiptDraft, type PendingExpenseReceipt } from '@/services/expenseReceiptService';

type RangePreset = 'month' | '30' | '90' | 'year' | 'custom';
type TypeFilter = 'ALL' | FinanceTransactionType;
type FinanceView = FinanceReportView | 'tax' | 'ledger';

const PAGE_LIMIT = 80;

function validDateKey(value: string) {
  return /^\d{4}-\d{2}-\d{2}$/.test(value) && dayjs(value).isValid() && dayjs(value).format('YYYY-MM-DD') === value;
}

const RMB_DIGITS = ['零', '壹', '贰', '叁', '肆', '伍', '陆', '柒', '捌', '玖'];
const RMB_UNITS = ['', '拾', '佰', '仟'];
const RMB_GROUP_UNITS = ['', '万', '亿', '兆'];

function rmbSection(value: number): string {
  let text = '';
  let pendingZero = false;
  for (let position = 3; position >= 0; position -= 1) {
    const divisor = 10 ** position;
    const digit = Math.floor(value / divisor) % 10;
    if (digit === 0) {
      if (text) pendingZero = true;
    } else {
      if (pendingZero && text) text += '零';
      text += RMB_DIGITS[digit] + RMB_UNITS[position];
      pendingZero = false;
    }
  }
  return text;
}

/** 仅用于支出登记前的金额复核；金额仍以整数分提交。 */
function rmbUpperFromFen(fen: number | null): string {
  if (fen === null || fen <= 0) return '';
  const integer = Math.floor(fen / 100);
  const jiao = Math.floor((fen % 100) / 10);
  const minute = fen % 10;
  let integerText = '';
  if (integer > 0) {
    const groups: number[] = [];
    let rest = integer;
    while (rest > 0 && groups.length < RMB_GROUP_UNITS.length) {
      groups.push(rest % 10000);
      rest = Math.floor(rest / 10000);
    }
    if (rest > 0) return '';
    let pendingGroupZero = false;
    for (let index = groups.length - 1; index >= 0; index -= 1) {
      const group = groups[index];
      if (group === 0) {
        if (integerText) pendingGroupZero = true;
        continue;
      }
      if (integerText && (pendingGroupZero || group < 1000)) integerText += '零';
      integerText += rmbSection(group) + RMB_GROUP_UNITS[index];
      pendingGroupZero = false;
    }
    integerText += '元';
  }
  if (jiao === 0 && minute === 0) return `${integerText || '零元'}整`;
  if (jiao > 0) integerText += `${RMB_DIGITS[jiao]}角`;
  if (minute > 0) {
    if (integer > 0 && jiao === 0) integerText += '零';
    integerText += `${RMB_DIGITS[minute]}分`;
  }
  return integerText;
}

export function csvCell(value: unknown) {
  let text = value == null ? '' : String(value);
  if (/^[=+\-@]/.test(text)) text = `'${text}`;
  return `"${text.replaceAll('"', '""')}"`;
}

const FINANCE_VIEW_VALUES: FinanceView[] = ['overview', 'cashflow', 'balance', 'tax', 'ledger'];

export default function FinancePage() {
  const { currentUser } = useSession();
  const { toast } = useToast();
  const navigate = useNavigate();
  const { view: routeView } = useParams<{ view?: string }>();
  const [params, setParams] = useSearchParams();
  const transactions = useLiveQuery(() => db.financeTransactions.orderBy('occurredAt').reverse().toArray(), [], []) ?? [];
  const patients = useLiveQuery(() => db.patients.toArray(), [], []) ?? [];
  const [preset, setPreset] = useState<RangePreset>('month');
  const view: FinanceView = !routeView ? 'overview' : FINANCE_VIEW_VALUES.includes(routeView as FinanceView) ? routeView as FinanceView : 'overview';
  const [customFrom, setCustomFrom] = useState(dayjs().startOf('month').format('YYYY-MM-DD'));
  const [customTo, setCustomTo] = useState(todayLocal());
  const [typeFilter, setTypeFilter] = useState<TypeFilter>('ALL');
  const [categoryFilter, setCategoryFilter] = useState('ALL');
  const [paymentFilter, setPaymentFilter] = useState('ALL');
  const [keyword, setKeyword] = useState('');
  const [includeVoid, setIncludeVoid] = useState(false);
  const [formOpen, setFormOpen] = useState(false);
  const [createPreset, setCreatePreset] = useState<{ patientId?: string; referenceNo?: string } | null>(null);
  const [editing, setEditing] = useState<FinanceTransaction | null>(null);
  const [voidTarget, setVoidTarget] = useState<FinanceTransaction | null>(null);
  const [voidReason, setVoidReason] = useState('');
  const [voidError, setVoidError] = useState('');
  const [voiding, setVoiding] = useState(false);

  const range = useMemo(() => {
    const today = dayjs();
    if (preset === 'month') return { from: today.startOf('month'), to: today };
    if (preset === '30') return { from: today.subtract(29, 'day'), to: today };
    if (preset === '90') return { from: today.subtract(89, 'day'), to: today };
    if (preset === 'year') return { from: today.subtract(364, 'day'), to: today };
    return { from: dayjs(customFrom), to: dayjs(customTo) };
  }, [preset, customFrom, customTo]);
  const rangeValid = preset !== 'custom' || (
    validDateKey(customFrom) && validDateKey(customTo)
    && !range.from.isAfter(range.to, 'day') && !range.to.isAfter(dayjs(), 'day')
  );
  const fromKey = rangeValid ? range.from.format('YYYY-MM-DD') : '';
  const toKey = rangeValid ? range.to.format('YYYY-MM-DD') : '';
  const days = rangeValid ? range.to.diff(range.from, 'day') + 1 : 0;
  const previousFrom = rangeValid ? range.from.subtract(days, 'day').format('YYYY-MM-DD') : '';
  const previousTo = rangeValid ? range.from.subtract(1, 'day').format('YYYY-MM-DD') : '';

  const inRange = (date: string, from: string, to: string) => {
    const dateKey = dateKeyLocal(date);
    return dateKey >= from && dateKey <= to;
  };
  const rangeRecords = useMemo(() => rangeValid
    ? transactions.filter((item) => inRange(item.occurredAt, fromKey, toKey))
    : [], [transactions, rangeValid, fromKey, toKey]);
  const previousRecords = useMemo(() => rangeValid
    ? transactions.filter((item) => inRange(item.occurredAt, previousFrom, previousTo))
    : [], [transactions, rangeValid, previousFrom, previousTo]);
  const patientMap = useMemo(() => new Map(patients.map((patient) => [patient.id, patient])), [patients]);

  const filtered = useMemo(() => {
    const query = keyword.trim().toLowerCase();
    return rangeRecords.filter((item) => {
      if (!includeVoid && item.status === 'VOID') return false;
      if (typeFilter !== 'ALL' && item.type !== typeFilter) return false;
      if (categoryFilter !== 'ALL' && item.category !== categoryFilter) return false;
      if (paymentFilter !== 'ALL' && item.paymentMethod !== paymentFilter) return false;
      if (query) {
        const patient = item.patientId ? patientMap.get(item.patientId) : undefined;
        const haystack = [
          item.transactionNo, item.summary, item.counterparty, item.referenceNo,
          item.note, patient?.name, patient?.chartNo, categoryLabel(item.category),
        ].filter(Boolean).join(' ').toLowerCase();
        if (!haystack.includes(query)) return false;
      }
      return true;
    }).sort((a, b) => b.occurredAt.localeCompare(a.occurredAt) || b.createdAt.localeCompare(a.createdAt));
  }, [rangeRecords, includeVoid, typeFilter, categoryFilter, paymentFilter, keyword, patientMap]);

  const openCreate = (type: FinanceTransactionType = 'INCOME', preset: { patientId?: string; referenceNo?: string } | null = null) => {
    setEditing(null);
    setFormType(type);
    setCreatePreset(preset);
    setFormOpen(true);
  };
  const [formType, setFormType] = useState<FinanceTransactionType>('INCOME');
  const openEdit = (item: FinanceTransaction) => { setEditing(item); setCreatePreset(null); setFormType(item.type); setFormOpen(true); };

  React.useEffect(() => {
    const legacyView = params.get('view');
    const viewRouteMap: Record<string, FinanceView> = {
      overview: 'overview', cashflow: 'cashflow', balance: 'balance', tax: 'tax',
      transactions: 'ledger', ledger: 'ledger',
    };
    if (legacyView && viewRouteMap[legacyView]) {
      const nextParams = new URLSearchParams(params);
      nextParams.delete('view');
      navigate(`/finance/${viewRouteMap[legacyView]}${nextParams.toString() ? `?${nextParams.toString()}` : ''}`, { replace: true });
      return;
    }
    if (routeView && !FINANCE_VIEW_VALUES.includes(routeView as FinanceView)) {
      navigate('/finance/overview', { replace: true });
      return;
    }
    const referenceNo = params.get('referenceNo') || undefined;
    const patientId = params.get('patientId') || undefined;
    const requestedFrom = params.get('from');
    const requestedTo = params.get('to');
    const needsLedger = Boolean(requestedFrom || requestedTo || referenceNo);
    // /finance 旧地址及带筛选参数的链接先完整保留 query，再进入对应三级路由。
    if (!routeView || (needsLedger && routeView !== 'ledger')) {
      const target = needsLedger ? 'ledger' : 'overview';
      const query = params.toString();
      navigate(`/finance/${target}${query ? `?${query}` : ''}`, { replace: true });
      return;
    }
    if (requestedFrom && validDateKey(requestedFrom) && requestedTo && validDateKey(requestedTo)) {
      setPreset('custom');
      setCustomFrom(requestedFrom);
      setCustomTo(requestedTo);
    }
    if (params.get('new') === '1') {
      openCreate('INCOME', { patientId, referenceNo });
    } else if (referenceNo) {
      setPreset('custom');
      setCustomFrom('2000-01-01');
      setCustomTo(todayLocal());
      setKeyword(referenceNo);
    } else {
      return;
    }
    params.delete('new');
    params.delete('patientId');
    params.delete('referenceNo');
    setParams(params, { replace: true });
    // 旧链接先重定向到三级路由，routeView 变化后再处理日期、单号和新建收款参数。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [routeView]);

  const resetFilters = () => {
    setTypeFilter('ALL'); setCategoryFilter('ALL'); setPaymentFilter('ALL'); setKeyword(''); setIncludeVoid(false);
  };

  const exportCsv = async () => {
    if (!currentUser) return;
    const headers = ['单号', '收付款日期', '类型', '分类', '摘要', '往来单位', '患者', '支付方式', '金额（元）', '状态', '关联业务号', '备注', '作废原因', '作废时间'];
    const rows = filtered.map((item) => [
      item.transactionNo, item.occurredAt, item.type === 'INCOME' ? '收入' : '支出', categoryLabel(item.category),
      item.summary, item.counterparty, item.patientId ? patientMap.get(item.patientId)?.name : '',
      item.paymentMethodLabel || FINANCE_PAYMENT_LABELS[item.paymentMethod], toAmountInput(item.amountFen), item.status === 'ACTIVE' ? '有效' : '已作废',
      item.referenceNo, item.note, item.voidReason, item.voidedAt,
    ]);
    const csv = `\uFEFF${[headers, ...rows].map((row) => row.map(csvCell).join(',')).join('\r\n')}`;
    downloadBlob(new Blob([csv], { type: 'text/csv;charset=utf-8' }), `财务收支明细_${fromKey || '日期无效'}_${toKey || '日期无效'}.csv`);
    await recordAudit({
      actorId: currentUser.id, action: 'EXPORT', entityType: 'FinanceTransaction', entityId: `${fromKey}/${toKey}`,
      summary: `导出财务收支 CSV：${filtered.length} 笔，区间 ${fromKey} 至 ${toKey}`,
      after: { count: filtered.length, from: fromKey, to: toKey },
    });
    toast(`已导出 ${filtered.length} 笔流水（含当前筛选条件）`);
  };

  const confirmVoid = async () => {
    if (!voidTarget || !currentUser) return;
    setVoiding(true); setVoidError('');
    try {
      await voidFinanceTransaction(voidTarget.id, currentUser.id, voidReason);
      toast('流水已作废，原记录和审计已保留');
      setVoidTarget(null); setVoidReason('');
    } catch (error) {
      setVoidError(error instanceof Error ? error.message : '作废失败');
    } finally {
      setVoiding(false);
    }
  };

  return <div className="page finance-page">
    <PageHeader
      title="财务分析"
      description="展示现金流、应收质量、资产负债核对及财税风险。现金流来自逐笔实收实付；缺少账簿余额与申报口径的项目明确标注，不推算利润或虚构税额。"
      actions={<div className="finance-header-actions">
        <Button icon={<Download size={15} />} onClick={() => void exportCsv()} disabled={!rangeValid || !filtered.length}>导出当前明细</Button>
        <Button variant="primary" icon={<Plus size={15} />} onClick={() => openCreate()}>登记收支</Button>
      </div>}
    />

    <Card className="finance-filter-card">
      <div className="finance-date-toolbar">
        <div className="finance-presets">
          {([['month', '本月'], ['30', '近30天'], ['90', '近90天'], ['year', '近一年'], ['custom', '自定义']] as Array<[RangePreset, string]>).map(([value, label]) => (
            <button key={value} type="button" className={preset === value ? 'active' : ''} onClick={() => setPreset(value)}>{label}</button>
          ))}
        </div>
        {preset === 'custom' && <div className="finance-custom-dates">
          <DateTimePicker className="input" trigger="input" aria-label="财务统计开始日期" value={customFrom} max={customTo || todayLocal()} onChange={(next) => setCustomFrom(next)} />
          <span>至</span>
          <DateTimePicker className="input" trigger="input" aria-label="财务统计结束日期" value={customTo} max={todayLocal()} onChange={(next) => setCustomTo(next)} />
        </div>}
        <span className="finance-range-label">{rangeValid ? `${fromKey} 至 ${toKey} · ${days} 天` : '日期区间无效，请检查开始和结束日期'}</span>
      </div>
    </Card>

    {!rangeValid && <Notice tone="red">请选择有效的日期区间：开始日期不能晚于结束日期，结束日期不能晚于今天。</Notice>}

    {view === 'tax' && <FinanceTaxPanel
      fromKey={fromKey}
      toKey={toKey}
      previousFrom={previousFrom}
      previousTo={previousTo}
      rangeValid={rangeValid}
    />}

    {view !== 'ledger' && view !== 'tax' && <FinanceReportPanel
      view={view}
      rangeValid={rangeValid}
      fromKey={fromKey}
      toKey={toKey}
      previousFrom={previousFrom}
      previousTo={previousTo}
      records={rangeRecords}
      previousRecords={previousRecords}
      allRecords={transactions}
    />}

    {view === 'ledger' && <Card className="finance-ledger-card">
      <div className="card-header">
        <div className="card-title">收支流水 <span className="finance-count">{filtered.length} 笔</span></div>
        <span className="card-extra">按收付款日期排列；作废记录需勾选“含已作废”查看</span>
      </div>
      <div className="finance-filter-bar">
        <div className="search-input finance-search"><Search size={15} /><input value={keyword} onChange={(event) => setKeyword(event.target.value)} placeholder="单号 / 摘要 / 患者 / 往来单位 / 关联号" aria-label="搜索财务流水" /></div>
        <select className="select" value={typeFilter} onChange={(event) => { setTypeFilter(event.target.value as TypeFilter); setCategoryFilter('ALL'); }} aria-label="收支类型筛选">
          <option value="ALL">全部收支</option><option value="INCOME">仅收入</option><option value="EXPENSE">仅支出</option>
        </select>
        <select className="select" value={categoryFilter} onChange={(event) => setCategoryFilter(event.target.value)} aria-label="财务分类筛选">
          <option value="ALL">全部分类</option>
          {(Object.keys(FINANCE_CATEGORIES) as FinanceTransactionType[]).flatMap((type) => FINANCE_CATEGORIES[type]).map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}
        </select>
        <select className="select" value={paymentFilter} onChange={(event) => setPaymentFilter(event.target.value)} aria-label="支付方式筛选">
          <option value="ALL">全部方式</option>
          {Object.entries(FINANCE_PAYMENT_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select>
        <label className="checkbox-line"><input type="checkbox" checked={includeVoid} onChange={(event) => setIncludeVoid(event.target.checked)} />含已作废</label>
        <Button variant="ghost" size="sm" onClick={resetFilters}>重置</Button>
      </div>
      <div className="table-wrap">
        <table className="data-table finance-table">
          <thead><tr><th>日期 / 单号</th><th>类型 / 分类</th><th>摘要 / 往来</th><th>患者</th><th>支付方式</th><th className="number-cell">金额（元）</th><th>状态</th><th>操作</th></tr></thead>
          <tbody>
            {filtered.slice(0, PAGE_LIMIT).map((item) => {
              const patient = item.patientId ? patientMap.get(item.patientId) : undefined;
              return <tr key={item.id} className={item.status === 'VOID' ? 'row-inactive' : ''}>
                <td className="finance-date-cell"><strong>{item.occurredAt}</strong><span className="mono">{item.transactionNo}</span></td>
                <td><Badge tone={item.type === 'INCOME' ? 'green' : 'orange'}>{item.type === 'INCOME' ? <ArrowDownRight size={11} /> : <ArrowUpRight size={11} />}{item.type === 'INCOME' ? '收入' : '支出'}</Badge><div className="cell-secondary">{categoryLabel(item.category)}</div></td>
                <td><strong>{item.summary}</strong><div className="cell-secondary">{[item.counterparty, item.referenceNo && `关联 ${item.referenceNo}`].filter(Boolean).join(' · ') || '—'}</div>{item.note && <div className="cell-secondary">{item.note}</div>}</td>
                <td>{patient?.name || '未关联'}<div className="cell-secondary">{patient?.chartNo || '—'}</div></td>
                <td>{item.paymentMethodLabel || FINANCE_PAYMENT_LABELS[item.paymentMethod]}</td>
                <td className={`number-cell finance-amount ${item.type === 'INCOME' ? 'income-text' : 'expense-text'}`}>{item.type === 'INCOME' ? '+' : '−'}{formatMoneyFen(item.amountFen)}</td>
                <td>{item.status === 'ACTIVE' ? <Badge tone="green">有效</Badge> : <Badge tone="gray">已作废</Badge>}{item.status === 'VOID' && <div className="cell-secondary" title={item.voidReason}>{item.voidReason}</div>}</td>
                <td><div className="table-actions">
                  {item.status === 'ACTIVE' && <Button size="sm" variant="ghost" icon={<Pencil size={13} />} onClick={() => openEdit(item)}>编辑</Button>}
                  {item.status === 'ACTIVE' && <Button size="sm" variant="link" className="finance-void-button" onClick={() => { setVoidTarget(item); setVoidReason(''); setVoidError(''); }}>作废</Button>}
                  {item.status === 'VOID' && <span className="cell-secondary">{item.voidedAt ? formatDate(item.voidedAt, true) : '—'}</span>}
                </div></td>
              </tr>;
            })}
            {!filtered.length && <tr><td colSpan={8}><EmptyState compact title={rangeRecords.length ? '当前筛选条件下没有流水' : '当前区间还没有收支记录'} description={rangeRecords.length ? '请调整类型、分类、支付方式或关键词。' : '点击“登记收支”记录第一笔实际收款或付款。'} action={!rangeRecords.length ? <Button size="sm" variant="primary" onClick={() => openCreate()}>登记收支</Button> : undefined} /></td></tr>}
          </tbody>
        </table>
      </div>
      <div className="table-summary"><span>显示 {Math.min(filtered.length, PAGE_LIMIT)} / {filtered.length} 笔{filtered.length > PAGE_LIMIT ? `（仅显示前 ${PAGE_LIMIT} 笔，请缩小筛选范围；CSV 导出包含全部 ${filtered.length} 笔）` : ''}</span><span>金额以整数分存储，页面显示保留两位小数</span></div>
    </Card>}

    <FinanceFormModal
      open={formOpen}
      order={editing}
      initialType={formType}
      initialPatientId={createPreset?.patientId}
      initialReferenceNo={createPreset?.referenceNo}
      onClose={() => setFormOpen(false)}
      onSaved={() => { setFormOpen(false); toast(editing ? '财务流水已更新' : '收支已登记，分析结果已更新'); }}
    />

    <Modal open={!!voidTarget} onClose={() => setVoidTarget(null)} title="作废财务流水" width={500}
      description={voidTarget ? `${voidTarget.transactionNo} · ${voidTarget.summary} · ${formatMoneyFen(voidTarget.amountFen)} 元` : undefined}
      footer={<><Button onClick={() => setVoidTarget(null)}>保留流水</Button><Button variant="danger" loading={voiding} onClick={() => void confirmVoid()}>确认作废</Button></>}>
      <Notice tone="orange">作废后该笔金额不再参与分析，原记录、作废原因和审计会保留；不能直接恢复或编辑。若录错，请作废后重新登记。</Notice>
      <div style={{ marginTop: 14 }}><Field label="作废原因" required><textarea className="textarea" rows={3} value={voidReason} onChange={(event) => setVoidReason(event.target.value)} placeholder="如：重复登记、金额录错、款项实际未支付" /></Field></div>
      {voidError && <Notice tone="red">{voidError}</Notice>}
    </Modal>
  </div>;
}

export function FinanceFormModal({ open, order, initialType, initialPatientId, initialReferenceNo, lockType = false, hidePatient = false, categoryItems, title, onClose, onSaved }: {
  open: boolean;
  order: FinanceTransaction | null;
  initialType: FinanceTransactionType;
  initialPatientId?: string;
  initialReferenceNo?: string;
  /** 支出专页锁定为 EXPENSE，避免在登记付款时误切到收入。 */
  lockType?: boolean;
  /** 诊所运营支出隐藏患者关联；新增不关联患者，编辑保留原有关联以免误清历史。 */
  hidePatient?: boolean;
  categoryItems?: Array<{ value: FinanceCategory; label: string }>;
  title?: string;
  onClose: () => void;
  onSaved: (item: FinanceTransaction) => void;
}) {
  const { currentUser } = useSession();
  const [type, setType] = useState<FinanceTransactionType>(initialType);
  const [category, setCategory] = useState<FinanceCategory>('TREATMENT');
  const [amount, setAmount] = useState('');
  const [occurredAt, setOccurredAt] = useState(todayLocal());
  const [paymentMethod, setPaymentMethod] = useState<FinancePaymentMethod>('WECHAT');
  const [summary, setSummary] = useState('');
  const [counterparty, setCounterparty] = useState('');
  const [patientId, setPatientId] = useState<string | undefined>();
  const [referenceNo, setReferenceNo] = useState('');
  const [note, setNote] = useState('');
  const [pendingReceipts, setPendingReceipts] = useState<PendingExpenseReceipt[]>([]);
  const [recognizingReceiptId, setRecognizingReceiptId] = useState('');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  React.useEffect(() => {
    if (!open) return;
    const nextType = order?.type ?? initialType;
    const availableCategories = categoryItems ?? FINANCE_CATEGORIES[nextType];
    setType(nextType);
    setCategory(order?.category && availableCategories.some((item) => item.value === order.category)
      ? order.category
      : availableCategories[0].value);
    setAmount(order ? toAmountInput(order.amountFen) : '');
    setOccurredAt(order?.occurredAt ?? todayLocal());
    setPaymentMethod(order?.paymentMethod ?? 'WECHAT');
    setSummary(order?.summary ?? (initialReferenceNo ? '本次就诊收费' : ''));
    setCounterparty(order?.counterparty ?? '');
    setPatientId(order?.patientId ?? initialPatientId);
    setReferenceNo(order?.referenceNo ?? initialReferenceNo ?? '');
    setNote(order?.note ?? '');
    setPendingReceipts([]);
    setRecognizingReceiptId('');
    setError('');
  }, [open, order, initialType, initialPatientId, initialReferenceNo, categoryItems]);

  const changeType = (next: FinanceTransactionType) => {
    setType(next);
    setCategory((categoryItems ?? FINANCE_CATEGORIES[next])[0].value);
  };

  const applyReceiptDraft = (draft: ExpenseReceiptDraft) => {
    if (draft.amount) setAmount(draft.amount);
    if (draft.occurredAt) setOccurredAt(draft.occurredAt);
    if (draft.counterparty) setCounterparty(draft.counterparty);
    if (draft.referenceNo) setReferenceNo(draft.referenceNo);
    if (draft.summary) setSummary(draft.summary);
    else if (!summary.trim()) {
      const suggestedCategory = draft.category && (categoryItems ?? FINANCE_CATEGORIES.EXPENSE).some((item) => item.value === draft.category)
        ? draft.category : category;
      const label = categoryLabel(suggestedCategory);
      setSummary(draft.counterparty ? `${label} · ${draft.counterparty}` : `${label}支出`);
    }
    if (draft.category && (categoryItems ?? FINANCE_CATEGORIES.EXPENSE).some((item) => item.value === draft.category)) setCategory(draft.category);
    if (draft.paymentMethod) setPaymentMethod(draft.paymentMethod);
    setError('');
  };

  const parsedAmountFen = parseAmountToFen(amount);
  const amountUpper = lockType && type === 'EXPENSE' ? rmbUpperFromFen(parsedAmountFen) : '';
  const selectedCategoryLabel = (categoryItems ?? FINANCE_CATEGORIES[type]).find((item) => item.value === category)?.label;

  const submit = async () => {
    if (!currentUser) return;
    const amountFen = parseAmountToFen(amount);
    if (amountFen === null) { setError('请输入大于 0、最多两位小数的金额。'); return; }
    if (recognizingReceiptId) { setError('票据仍在识别中，请等待识别完成或移除该照片后再保存。'); return; }
    setSaving(true); setError('');
    let storedReceipts: Awaited<ReturnType<typeof storeExpenseReceipts>> = [];
    try {
      storedReceipts = lockType && type === 'EXPENSE'
        ? await storeExpenseReceipts(pendingReceipts, currentUser.id)
        : [];
      const saved = await saveFinanceTransaction({
        id: order?.id, type, category, amountFen, occurredAt, paymentMethod,
        summary, counterparty, patientId: hidePatient && !order ? undefined : patientId, referenceNo, note,
        receipts: [...(order?.receipts ?? []), ...storedReceipts],
      }, currentUser.id);
      onSaved(saved);
    } catch (submitError) {
      // 流水保存失败时，删除本次尚未关联到记录的新图片；已关联的旧附件不受影响。
      if (storedReceipts.length) {
        await db.fileBlobs.bulkDelete(storedReceipts.map((item) => item.blobId)).catch(() => undefined);
      }
      setError(submitError instanceof Error ? submitError.message : '保存失败');
    } finally {
      setSaving(false);
    }
  };

  return <Modal
    open={open}
    onClose={onClose}
    title={title ?? (order ? `编辑 ${order.transactionNo}` : lockType ? '登记支出' : '登记实际收支')}
    description={lockType ? '记录诊所已经实际支付的运营费用，保存后同步到支出统计与财务流水。' : '仅记录已经发生的收款或付款；应收、预付款和未来付款计划不在此处登记。'}
    width={lockType ? 760 : 720}
    className={lockType ? 'operating-expense-modal' : undefined}
    headerClassName={lockType ? 'operating-expense-header' : undefined}
    bodyClassName={lockType ? 'operating-expense-body' : undefined}
    footer={lockType ? <div className="expense-modal-footer-inner">
      <div className="expense-footer-amount"><span>本次付款</span><strong>¥ {parsedAmountFen === null ? '0.00' : formatMoneyFen(parsedAmountFen)}</strong>{selectedCategoryLabel && <em>{selectedCategoryLabel}</em>}</div>
      <div className="expense-footer-actions"><Button onClick={onClose}>取消</Button><Button variant="primary" loading={saving} onClick={() => void submit()}>{order ? '保存修改' : '确认支出'}</Button></div>
    </div> : <><Button onClick={onClose}>取消</Button><Button variant="primary" loading={saving} onClick={() => void submit()}>{order ? '保存修改' : '确认登记'}</Button></>}
  >
    {!lockType && <div className="finance-type-switch">
      <button type="button" className={type === 'INCOME' ? 'active income' : ''} onClick={() => changeType('INCOME')}><ArrowDownRight size={16} />收款 / 收入</button>
      <button type="button" className={type === 'EXPENSE' ? 'active expense' : ''} onClick={() => changeType('EXPENSE')}><ArrowUpRight size={16} />付款 / 支出</button>
    </div>}
    <div className={`form-grid finance-form-grid${lockType ? ' operating-expense-grid' : ''}`}>
      {lockType ? <>
        <section className="expense-form-section expense-amount-section">
          <div className="expense-section-heading"><span>01</span><div><strong>金额与分类</strong><em>填写本次实际支付金额</em></div></div>
          <div className="expense-amount-category">
            <Field label="付款金额（元）" required><div className="finance-amount-field expense-amount-field"><span>¥</span><input className="input" autoFocus inputMode="decimal" value={amount} onChange={(event) => setAmount(event.target.value)} placeholder="0.00" aria-label="支出金额" /></div></Field>
            <Field label="支出分类" required><select className="select" value={category} onChange={(event) => setCategory(event.target.value as FinanceCategory)}>{(categoryItems ?? FINANCE_CATEGORIES[type]).map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}</select></Field>
          </div>
          <div className={`expense-amount-upper${amountUpper ? ' has-value' : ''}`}>{amountUpper || '可输入如 1280.50，金额最多保留两位小数'}</div>
        </section>

        <section className="expense-form-section">
          <div className="expense-section-heading"><span>02</span><div><strong>付款信息</strong><em>用于对账和筛选</em></div></div>
          <div className="expense-form-payment-grid">
            <Field label="付款日期" required><DateTimePicker className="input" trigger="input" max={todayLocal()} value={occurredAt} onChange={(next) => setOccurredAt(next)} /></Field>
            <Field label="支付方式"><select className="select" value={paymentMethod} onChange={(event) => setPaymentMethod(event.target.value as FinancePaymentMethod)}>{Object.entries(FINANCE_PAYMENT_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></Field>
          </div>
          <Field label="支出事项" required><input className="input" value={summary} onChange={(event) => setSummary(event.target.value)} placeholder="如：支付某技工所加工费、采购耗材" /></Field>
        </section>

        <section className="expense-form-section expense-details-section">
          <div className="expense-section-heading"><span>03</span><div><strong>补充凭证</strong><em>选填，便于后续查账与核对</em></div></div>
          <div className="expense-details-grid">
            <Field label="收款方 / 供应商"><input className="input" value={counterparty} onChange={(event) => setCounterparty(event.target.value)} placeholder="技工所、供应商、房东或员工" /></Field>
            <Field label="关联票据 / 业务号"><input className="input" value={referenceNo} onChange={(event) => setReferenceNo(event.target.value)} placeholder="发票、采购单或合同编号" /></Field>
            <Field label="备注" className="span-2"><textarea className="textarea expense-note-input" rows={2} value={note} onChange={(event) => setNote(event.target.value)} placeholder="补充付款说明（选填）" /></Field>
            <div className="span-2 expense-receipt-field">
              <Field label="票据照片识别与存档" hint="可拍照或选择发票、收据、付款截图；识别后点击“填入表单”，并对照原图核对。">
                <ExpenseReceiptUploader
                  existing={order?.receipts}
                  pending={pendingReceipts}
                  onChange={setPendingReceipts}
                  onApply={applyReceiptDraft}
                  onBusyChange={setRecognizingReceiptId}
                />
              </Field>
            </div>
          </div>
        </section>
      </> : <>
        <Field label="收支分类" required><select className="select" value={category} onChange={(event) => setCategory(event.target.value as FinanceCategory)}>{(categoryItems ?? FINANCE_CATEGORIES[type]).map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}</select></Field>
        <Field label="金额（元）" required><div className="finance-amount-field"><span>¥</span><input className="input" inputMode="decimal" value={amount} onChange={(event) => setAmount(event.target.value)} placeholder="0.00" aria-label="收支金额" /></div></Field>
        <Field label="收付款日期" required><DateTimePicker className="input" trigger="input" max={todayLocal()} value={occurredAt} onChange={(next) => setOccurredAt(next)} /></Field>
        <Field label="支付方式"><select className="select" value={paymentMethod} onChange={(event) => setPaymentMethod(event.target.value as FinancePaymentMethod)}>{Object.entries(FINANCE_PAYMENT_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></Field>
        <Field label="收支摘要" required className="span-2"><input className="input" value={summary} onChange={(event) => setSummary(event.target.value)} placeholder={type === 'INCOME' ? '如：全冠修复首期收款、牙周治疗收款' : '如：支付某技工所加工费、采购耗材'} /></Field>
        {!hidePatient && <Field label="关联患者（可选）"><PatientSelect value={patientId} onChange={setPatientId} allowEmpty /></Field>}
        <Field label={type === 'INCOME' ? '付款方 / 来源（可选）' : '收款方 / 供应商（可选）'}><input className="input" value={counterparty} onChange={(event) => setCounterparty(event.target.value)} placeholder="姓名、技工所、供应商或单位" /></Field>
        <Field label="关联业务号（可选）"><input className="input" value={referenceNo} onChange={(event) => setReferenceNo(event.target.value)} placeholder="收费单、加工单、采购单或票据号" /></Field>
        <Field label="备注（可选）" className={hidePatient ? 'span-2' : undefined}><input className="input" value={note} onChange={(event) => setNote(event.target.value)} placeholder="补充说明" /></Field>
      </>}
    </div>
    {error && <div style={{ marginTop: 14 }}><Notice tone="red">{error}</Notice></div>}
  </Modal>;
}
