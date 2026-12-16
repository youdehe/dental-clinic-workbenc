import React, { useMemo, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import dayjs from 'dayjs';
import {
  ArrowUpRight, Download, FileImage, Pencil, Plus, ReceiptText, Search, WalletCards,
} from 'lucide-react';
import { db } from '@/data/db';
import type { FinanceTransaction } from '@/domain/types';
import { useSession } from '@/services/session';
import {
  FINANCE_CATEGORIES, FINANCE_PAYMENT_LABELS, categoryLabel, formatMoneyFen,
  toAmountInput, voidFinanceTransaction,
} from '@/services/financeService';
import {
  buildExpenseMonthlyTrend, isOperatingExpense, summarizeExpenses,
} from '@/services/expenseReportService';
import { comparePercent } from '@/services/financeReportService';
import { recordAudit } from '@/services/audit';
import { downloadBlob, formatDate, todayLocal } from '@/services/id';
import { Badge, Button, Card, EmptyState, Field, Modal, Notice, PageHeader, useToast } from '@/components/ui';
import { DonutChart, TrendChart } from '@/components/charts';
import { DateTimePicker } from '@/components/DateTimePicker';
import { csvCell, FinanceFormModal } from './FinancePage';
import { ExpenseReceiptList } from '@/components/ExpenseReceiptUploader';

type RangePreset = 'month' | '30' | '90' | 'year' | 'custom';
const PAGE_LIMIT = 80;
const COLORS = ['#df8b36', '#d66060', '#7d6fc8', '#4598c2', '#48a78e', '#c3a13d', '#b96f96', '#7d8e9b', '#6fae8b'];
const OPERATING_CATEGORIES = FINANCE_CATEGORIES.EXPENSE.filter((item) => item.value !== 'REFUND');

function validDateKey(value: string) {
  return /^\d{4}-\d{2}-\d{2}$/.test(value) && dayjs(value).isValid() && dayjs(value).format('YYYY-MM-DD') === value;
}

function compactFen(fen: number): { value: string; unit: string } {
  if (Math.abs(fen) >= 1_000_000) {
    return { value: (fen / 1_000_000).toFixed(2).replace(/\.?0+$/, ''), unit: '万元' };
  }
  return { value: Math.round(fen / 100).toLocaleString('zh-CN'), unit: '元' };
}

export default function ExpensesPage() {
  const { currentUser } = useSession();
  const { toast } = useToast();
  const transactions = useLiveQuery(() => db.financeTransactions.orderBy('occurredAt').reverse().toArray(), [], []) ?? [];
  const [preset, setPreset] = useState<RangePreset>('month');
  const [customFrom, setCustomFrom] = useState(dayjs().startOf('month').format('YYYY-MM-DD'));
  const [customTo, setCustomTo] = useState(todayLocal());
  const [categoryFilter, setCategoryFilter] = useState('ALL');
  const [paymentFilter, setPaymentFilter] = useState('ALL');
  const [keyword, setKeyword] = useState('');
  const [includeVoid, setIncludeVoid] = useState(false);
  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<FinanceTransaction | null>(null);
  const [voidTarget, setVoidTarget] = useState<FinanceTransaction | null>(null);
  const [voidReason, setVoidReason] = useState('');
  const [voidError, setVoidError] = useState('');
  const [voiding, setVoiding] = useState(false);
  const [receiptTarget, setReceiptTarget] = useState<FinanceTransaction | null>(null);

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

  const summary = useMemo(() => summarizeExpenses(transactions, fromKey, toKey), [transactions, fromKey, toKey]);
  const previous = useMemo(() => summarizeExpenses(transactions, previousFrom, previousTo), [transactions, previousFrom, previousTo]);
  const monthly = useMemo(
    () => buildExpenseMonthlyTrend(transactions, rangeValid ? toKey : todayLocal(), 6),
    [transactions, rangeValid, toKey],
  );
  const operatingTransactions = useMemo(() => transactions.filter(isOperatingExpense), [transactions]);

  const filtered = useMemo(() => {
    const query = keyword.trim().toLowerCase();
    return operatingTransactions.filter((item) => {
      if (rangeValid) {
        const occurredOn = item.occurredAt.slice(0, 10);
        if (occurredOn < fromKey || occurredOn > toKey) return false;
      }
      if (!rangeValid) return false;
      if (!includeVoid && item.status === 'VOID') return false;
      if (categoryFilter !== 'ALL' && item.category !== categoryFilter) return false;
      if (paymentFilter !== 'ALL' && item.paymentMethod !== paymentFilter) return false;
      if (query) {
        const haystack = [
          item.transactionNo, item.summary, item.counterparty, item.referenceNo,
          item.note, categoryLabel(item.category),
        ].filter(Boolean).join(' ').toLowerCase();
        if (!haystack.includes(query)) return false;
      }
      return true;
    }).sort((a, b) => b.occurredAt.localeCompare(a.occurredAt) || b.createdAt.localeCompare(a.createdAt));
  }, [operatingTransactions, rangeValid, fromKey, toKey, includeVoid, categoryFilter, paymentFilter, keyword]);

  const openCreate = () => { setEditing(null); setFormOpen(true); };
  const openEdit = (item: FinanceTransaction) => { setEditing(item); setFormOpen(true); };
  const resetFilters = () => {
    setCategoryFilter('ALL'); setPaymentFilter('ALL'); setKeyword(''); setIncludeVoid(false);
  };

  const exportCsv = async () => {
    if (!currentUser || !rangeValid) return;
    const headers = ['支出单号', '付款日期', '支出分类', '支出事项', '收款方/供应商', '支付方式', '金额（元）', '状态', '关联票据/业务号', '备注', '作废原因', '作废时间'];
    const rows = filtered.map((item) => [
      item.transactionNo, item.occurredAt, categoryLabel(item.category), item.summary, item.counterparty,
      item.paymentMethodLabel || FINANCE_PAYMENT_LABELS[item.paymentMethod], toAmountInput(item.amountFen),
      item.status === 'ACTIVE' ? '有效' : '已作废', item.referenceNo, item.note, item.voidReason, item.voidedAt,
    ]);
    const csv = `\uFEFF${[headers, ...rows].map((row) => row.map(csvCell).join(',')).join('\r\n')}`;
    downloadBlob(new Blob([csv], { type: 'text/csv;charset=utf-8' }), `支出明细_${fromKey}_${toKey}.csv`);
    await recordAudit({
      actorId: currentUser.id, action: 'EXPORT', entityType: 'FinanceTransaction', entityId: `expense/${fromKey}/${toKey}`,
      summary: `导出支出 CSV：${filtered.length} 笔，区间 ${fromKey} 至 ${toKey}`,
      after: { count: filtered.length, from: fromKey, to: toKey, includeVoid },
    });
    toast(`已导出 ${filtered.length} 笔支出记录（含当前筛选条件）`);
  };

  const confirmVoid = async () => {
    if (!voidTarget || !currentUser) return;
    setVoiding(true); setVoidError('');
    try {
      await voidFinanceTransaction(voidTarget.id, currentUser.id, voidReason);
      toast('支出记录已作废，原记录和审计已保留');
      setVoidTarget(null); setVoidReason('');
    } catch (error) {
      setVoidError(error instanceof Error ? error.message : '作废失败');
    } finally {
      setVoiding(false);
    }
  };

  const center = compactFen(summary.totalFen);
  const sixMonthTotal = monthly.reduce((sum, item) => sum + item.amountFen, 0);
  const largest = summary.categories[0];

  return <div className="page expenses-page">
    <PageHeader
      title="运营支出"
      description="记录诊所自身经营实际支付的房租、薪酬、加工、采购、水电、推广、设备及其他费用。不登记患者退款；退款仍在财务分析的患者收支流水中核对。应付未付、成本计提和未来付款计划不在此页面虚构。"
      actions={<div className="finance-header-actions">
        <Button icon={<Download size={15} />} onClick={() => void exportCsv()} disabled={!rangeValid || !filtered.length}>导出当前明细</Button>
        <Button variant="primary" icon={<Plus size={15} />} onClick={openCreate}>登记支出</Button>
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
          <DateTimePicker className="input" trigger="input" aria-label="支出统计开始日期" value={customFrom} max={customTo || todayLocal()} onChange={(next) => setCustomFrom(next)} />
          <span>至</span>
          <DateTimePicker className="input" trigger="input" aria-label="支出统计结束日期" value={customTo} max={todayLocal()} onChange={(next) => setCustomTo(next)} />
        </div>}
        <span className="finance-range-label">{rangeValid ? `${fromKey} 至 ${toKey} · ${days} 天` : '日期区间无效，请检查开始和结束日期'}</span>
      </div>
    </Card>

    {!rangeValid && <Notice tone="red">请选择有效的日期区间：开始日期不能晚于结束日期，结束日期不能晚于今天。</Notice>}

    <div className="expense-kpi-grid">
      <Card className="metric expense-kpi-card">
        <div className="metric-label"><span>本期运营支出</span><i className="expense-kpi-icon"><WalletCards size={17} /></i></div>
        <div className="metric-value expense-text">{formatMoneyFen(summary.totalFen)}<small>元</small></div>
        <div className="metric-hint">{comparePercent(summary.totalFen, previous.totalFen)} · 上期 {formatMoneyFen(previous.totalFen)} 元</div>
      </Card>
      <Card className="metric expense-kpi-card">
        <div className="metric-label"><span>支出笔数</span><i className="expense-kpi-icon"><ReceiptText size={17} /></i></div>
        <div className="metric-value">{summary.count}<small>笔</small></div>
        <div className="metric-hint">仅有效付款记录，不含已作废</div>
      </Card>
      <Card className="metric expense-kpi-card">
        <div className="metric-label"><span>笔均支出</span><i className="expense-kpi-icon"><ArrowUpRight size={17} /></i></div>
        <div className="metric-value">{formatMoneyFen(summary.averageFen)}<small>元</small></div>
        <div className="metric-hint">支出总额 ÷ 有效支出笔数</div>
      </Card>
      <Card className="metric expense-kpi-card">
        <div className="metric-label"><span>最大支出分类</span><i className="expense-kpi-icon"><span className="expense-rank-mark">01</span></i></div>
        <div className="expense-kpi-category" title={largest?.label}>{largest?.label ?? '—'}</div>
        <div className="metric-hint">{largest ? `${formatMoneyFen(largest.amountFen)} 元 · 占 ${largest.share.toFixed(1)}%` : '当前区间暂无有效支出'}</div>
      </Card>
    </div>

    <div className="expense-chart-grid">
      <Card>
        <div className="card-header">
          <div><div className="card-title">运营支出趋势</div><span className="card-extra">截至所选结束月的近 6 个自然月 · 不含患者退款</span></div>
          <Badge tone="orange">6 个月合计 {formatMoneyFen(sixMonthTotal)} 元</Badge>
        </div>
        <div className="card-body">
          {monthly.some((item) => item.amountFen > 0)
            ? <TrendChart
              labels={monthly.map((item) => item.label)}
              series={[{ name: '月度支出', color: '#df8b36', values: monthly.map((item) => item.amountFen / 100) }]}
              height={230}
              yFormatter={(value) => value >= 10_000 ? `${(value / 10_000).toFixed(1)}万` : `${Math.round(value)}`}
            />
            : <EmptyState compact title="暂无月度支出" description="登记实际付款后，这里会形成近 6 个月支出趋势。" action={<Button size="sm" variant="primary" onClick={openCreate}>登记支出</Button>} />}
        </div>
      </Card>
      <Card>
        <div className="card-header"><div><div className="card-title">运营支出构成</div><span className="card-extra">按本期有效付款金额排序 · 不含患者退款</span></div></div>
        <div className="card-body">
          {summary.categories.length
            ? <DonutChart
              data={summary.categories.map((item, index) => ({ label: item.label, value: item.amountFen, color: COLORS[index % COLORS.length] }))}
              centerValue={center.value}
              centerLabel={`支出（${center.unit}）`}
              valueFormatter={(value) => `${formatMoneyFen(value)} 元`}
            />
            : <EmptyState compact title="本期暂无分类数据" />}
        </div>
      </Card>
    </div>

    {summary.payments.length > 0 && <Card className="expense-payment-card">
      <div className="card-header"><div className="card-title">付款方式</div><span className="card-extra">按实际支付方式汇总，不代表银行账户余额</span></div>
      <div className="expense-payment-grid">
        {summary.payments.map((item) => <div key={item.method}>
          <span>{item.label}<small>{item.count} 笔</small></span>
          <strong>{formatMoneyFen(item.amountFen)}<em>{item.share.toFixed(1)}%</em></strong>
          <i><b style={{ width: `${item.share}%` }} /></i>
        </div>)}
      </div>
    </Card>}

    <Card className="finance-ledger-card expense-ledger-card">
      <div className="card-header">
        <div className="card-title">运营支出流水 <span className="finance-count">{filtered.length} 笔</span></div>
        <span className="card-extra">按付款日期排列；作废记录需勾选“含已作废”查看</span>
      </div>
      <div className="finance-filter-bar">
        <div className="search-input finance-search"><Search size={15} /><input value={keyword} onChange={(event) => setKeyword(event.target.value)} placeholder="单号 / 摘要 / 收款方 / 关联号 / 备注" aria-label="搜索支出流水" /></div>
        <select className="select" value={categoryFilter} onChange={(event) => setCategoryFilter(event.target.value)} aria-label="支出分类筛选">
          <option value="ALL">全部运营支出分类</option>
          {OPERATING_CATEGORIES.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}
        </select>
        <select className="select" value={paymentFilter} onChange={(event) => setPaymentFilter(event.target.value)} aria-label="付款方式筛选">
          <option value="ALL">全部付款方式</option>
          {Object.entries(FINANCE_PAYMENT_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select>
        <label className="checkbox-line"><input type="checkbox" checked={includeVoid} onChange={(event) => setIncludeVoid(event.target.checked)} />含已作废</label>
        <Button variant="ghost" size="sm" onClick={resetFilters}>重置</Button>
      </div>
      <div className="table-wrap">
        <table className="data-table finance-table expense-table">
          <thead><tr><th>付款日期 / 单号</th><th>支出分类</th><th>摘要 / 收款方</th><th>付款方式</th><th className="number-cell">金额（元）</th><th>状态</th><th>操作</th></tr></thead>
          <tbody>
            {filtered.slice(0, PAGE_LIMIT).map((item) => <tr key={item.id} className={item.status === 'VOID' ? 'row-inactive' : ''}>
              <td className="finance-date-cell"><strong>{item.occurredAt}</strong><span className="mono">{item.transactionNo}</span></td>
              <td><Badge tone="orange"><ArrowUpRight size={11} />支出</Badge><div className="cell-secondary">{categoryLabel(item.category)}</div></td>
              <td><strong>{item.summary}</strong><div className="cell-secondary">{[item.counterparty, item.referenceNo && `关联 ${item.referenceNo}`].filter(Boolean).join(' · ') || '—'}</div>{item.note && <div className="cell-secondary">{item.note}</div>}{!!item.receipts?.length && <button type="button" className="expense-receipt-link" onClick={() => setReceiptTarget(item)}><FileImage size={12} />票据 {item.receipts.length} 张</button>}</td>
              <td>{item.paymentMethodLabel || FINANCE_PAYMENT_LABELS[item.paymentMethod]}</td>
              <td className="number-cell finance-amount expense-text">−{formatMoneyFen(item.amountFen)}</td>
              <td>{item.status === 'ACTIVE' ? <Badge tone="green">有效</Badge> : <Badge tone="gray">已作废</Badge>}{item.status === 'VOID' && <div className="cell-secondary" title={item.voidReason}>{item.voidReason}</div>}</td>
              <td><div className="table-actions">
                {item.status === 'ACTIVE' && <Button size="sm" variant="ghost" icon={<Pencil size={13} />} onClick={() => openEdit(item)}>编辑</Button>}
                {item.status === 'ACTIVE' && <Button size="sm" variant="link" className="finance-void-button" onClick={() => { setVoidTarget(item); setVoidReason(''); setVoidError(''); }}>作废</Button>}
                {item.status === 'VOID' && <span className="cell-secondary">{item.voidedAt ? formatDate(item.voidedAt, true) : '—'}</span>}
              </div></td>
            </tr>)}
            {!filtered.length && <tr><td colSpan={7}><EmptyState
              compact
              title={operatingTransactions.length ? '当前筛选条件下没有运营支出记录' : '还没有运营支出记录'}
              description={operatingTransactions.length ? '请调整日期、分类、付款方式或关键词。' : '点击“登记支出”记录房租、薪酬、加工或采购等诊所经营付款。'}
              action={<Button size="sm" variant="primary" onClick={openCreate}>登记支出</Button>}
            /></td></tr>}
          </tbody>
        </table>
      </div>
      <div className="table-summary"><span>显示 {Math.min(filtered.length, PAGE_LIMIT)} / {filtered.length} 笔{filtered.length > PAGE_LIMIT ? `（仅显示前 ${PAGE_LIMIT} 笔；CSV 导出包含全部 ${filtered.length} 笔）` : ''}</span><span>汇总仅含 ACTIVE 有效运营支出（不含患者退款），金额保留两位小数</span></div>
    </Card>

    <Notice tone="gray">运营支出是诊所自身的实际付款口径，不等于权责发生制成本，也不包含患者退款：未付款的加工单、已入库未结算采购、固定资产折旧和税费计提均未自动计入。患者退款请在“财务分析 → 收支流水”中按 REFUND 分类核对；加工成本分析请结合技加工模块。</Notice>

    <FinanceFormModal
      open={formOpen}
      order={editing}
      initialType="EXPENSE"
      lockType
      hidePatient
      categoryItems={OPERATING_CATEGORIES}
      title={editing ? `编辑运营支出 ${editing.transactionNo}` : '登记运营支出'}
      onClose={() => setFormOpen(false)}
      onSaved={() => { setFormOpen(false); toast(editing ? '支出记录已更新' : '支出已登记，汇总与财务分析已同步'); }}
    />

    <Modal open={!!receiptTarget} onClose={() => setReceiptTarget(null)} title="支出票据与原始凭证" width={680}
      description={receiptTarget ? `${receiptTarget.transactionNo} · ${receiptTarget.summary} · ${formatMoneyFen(receiptTarget.amountFen)} 元` : undefined}
      footer={<Button variant="primary" onClick={() => setReceiptTarget(null)}>关闭</Button>}>
      {receiptTarget && <ExpenseReceiptList receipts={receiptTarget.receipts ?? []} />}
    </Modal>

    <Modal open={!!voidTarget} onClose={() => setVoidTarget(null)} title="作废支出记录" width={500}
      description={voidTarget ? `${voidTarget.transactionNo} · ${voidTarget.summary} · ${formatMoneyFen(voidTarget.amountFen)} 元` : undefined}
      footer={<><Button onClick={() => setVoidTarget(null)}>保留记录</Button><Button variant="danger" loading={voiding} onClick={() => void confirmVoid()}>确认作废</Button></>}>
      <Notice tone="orange">作废后该笔金额不再参与支出汇总、图表和财务分析；原记录、作废原因和审计会保留，不能直接恢复或编辑。若录错，请作废后重新登记。</Notice>
      <div style={{ marginTop: 14 }}><Field label="作废原因" required><textarea className="textarea" rows={3} value={voidReason} onChange={(event) => setVoidReason(event.target.value)} placeholder="如：重复登记、金额录错、款项实际未支付" /></Field></div>
      {voidError && <Notice tone="red">{voidError}</Notice>}
    </Modal>
  </div>;
}
