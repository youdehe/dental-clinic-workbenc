import React, { useMemo } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  AlertTriangle, ArrowDownLeft, CircleCheck, Info, ReceiptText, Scale, WalletCards,
} from 'lucide-react';
import { db } from '@/data/db';
import type { FinanceCategory, FinanceTransaction } from '@/domain/types';
import { todayLocal } from '@/services/id';
import {
  FINANCE_CATEGORIES, FINANCE_PAYMENT_LABELS, categoryLabel, formatMoneyFen,
} from '@/services/financeService';
import {
  buildMonthlyCashFlow, buildReceivableReport, comparePercent, otherOperatingPaymentsFen,
  otherOperatingReceiptsFen, payrollPaymentsFen, purchasePaymentsFen, refundPaymentsFen,
  rentPaymentsFen, salesReceiptsFen, summarizeBillsForPeriod, summarizeCashFlow,
} from '@/services/financeReportService';
import { BarList, DonutChart } from '@/components/charts';
import { Card, EmptyState, Notice } from '@/components/ui';

export type FinanceReportView = 'overview' | 'cashflow' | 'balance';

interface FinanceReportPanelProps {
  view: FinanceReportView;
  rangeValid: boolean;
  fromKey: string;
  toKey: string;
  previousFrom: string;
  previousTo: string;
  records: FinanceTransaction[];
  previousRecords: FinanceTransaction[];
  allRecords: FinanceTransaction[];
}

const INCOME_COLORS = ['#16a394', '#3f8cff', '#6b7fd7', '#5bbf6a', '#9aa8b4'];
const EXPENSE_COLORS = ['#e28a3b', '#d96565', '#8b7bd8', '#4c9bc4', '#c49a45', '#7a8b99', '#d96a9a', '#6fae8b', '#a8b3bc'];
const AGING_COLORS = ['#43b7a5', '#7bc8b8', '#efb34f', '#e8874d', '#d85757'];

function compactMoneyFen(fen: number): string {
  if (Math.abs(fen) >= 1_000_000) return `${(fen / 1_000_000).toFixed(2)}万`;
  return Math.round(fen / 100).toLocaleString('zh-CN');
}

function ratio(value: number | null): string {
  return value === null || !Number.isFinite(value) ? '—' : `${value.toFixed(1)}%`;
}

export function FinanceReportPanel({
  view, rangeValid, fromKey, toKey, previousFrom, previousTo, records, previousRecords, allRecords,
}: FinanceReportPanelProps) {
  const receivables = useLiveQuery(() => db.receivables.toArray(), [], []) ?? [];
  const asOf = todayLocal();
  const summary = useMemo(() => summarizeCashFlow(records), [records]);
  const previous = useMemo(() => summarizeCashFlow(previousRecords), [previousRecords]);
  const monthly = useMemo(
    () => buildMonthlyCashFlow(allRecords, rangeValid ? toKey : asOf, 6),
    [allRecords, rangeValid, toKey, asOf],
  );
  const receivableReport = useMemo(() => buildReceivableReport(receivables, asOf), [receivables, asOf]);
  const periodBills = useMemo(
    () => rangeValid ? summarizeBillsForPeriod(receivables, fromKey, toKey) : summarizeBillsForPeriod([], '', ''),
    [receivables, rangeValid, fromKey, toKey],
  );

  const incomeData = useMemo(() => FINANCE_CATEGORIES.INCOME.map((item, index) => ({
    label: item.label,
    value: summary.incomeByCategory[item.value] ?? 0,
    color: INCOME_COLORS[index % INCOME_COLORS.length],
  })).filter((item) => item.value > 0), [summary]);

  const expenseData = useMemo(() => (
    Object.entries(summary.expenseByCategory) as Array<[FinanceCategory, number]>
  ).filter(([, value]) => value > 0)
    .sort((a, b) => b[1] - a[1])
    .map(([category, value], index) => ({
      label: categoryLabel(category),
      value,
      color: EXPENSE_COLORS[index % EXPENSE_COLORS.length],
    })), [summary]);

  const paymentStats = useMemo(() => (Object.keys(FINANCE_PAYMENT_LABELS) as Array<keyof typeof FINANCE_PAYMENT_LABELS>)
    .map((method) => {
      const rows = records.filter((item) => item.status === 'ACTIVE' && item.paymentMethod === method);
      return {
        method,
        count: rows.length,
        income: rows.filter((item) => item.type === 'INCOME').reduce((sum, item) => sum + item.amountFen, 0),
        expense: rows.filter((item) => item.type === 'EXPENSE').reduce((sum, item) => sum + item.amountFen, 0),
      };
    })
    .filter((item) => item.count > 0), [records]);

  const operatingNetMargin = summary.operatingIncomeFen > 0
    ? summary.operatingNetFen / summary.operatingIncomeFen * 100
    : null;
  const salesReceiptShare = summary.operatingIncomeFen > 0
    ? salesReceiptsFen(summary) / summary.operatingIncomeFen * 100
    : null;
  const expenseRatio = summary.incomeFen > 0 ? summary.expenseFen / summary.incomeFen * 100 : null;
  const hasCashFlow = summary.incomeFen + summary.expenseFen > 0;
  const hasMonthlyCashFlow = monthly.some((item) => item.operatingIncomeFen + item.operatingExpenseFen > 0);

  const kpis = [
    {
      label: '本期现金净流入', value: formatMoneyFen(summary.netFen), unit: '元',
      tone: summary.netFen >= 0 ? 'green' : 'red', icon: <WalletCards size={17} />,
      hint: `${comparePercent(summary.netFen, previous.netFen)} · 上期 ${formatMoneyFen(previous.netFen)} 元`,
    },
    {
      label: '经营活动现金净额', value: formatMoneyFen(summary.operatingNetFen), unit: '元',
      tone: summary.operatingNetFen >= 0 ? 'green' : 'red', icon: <ArrowDownLeft size={17} />,
      hint: `流入 ${formatMoneyFen(summary.operatingIncomeFen)} · 流出 ${formatMoneyFen(summary.operatingExpenseFen)}`,
    },
    {
      label: '应收账款余额', value: receivableReport.available ? formatMoneyFen(receivableReport.outstandingFen) : '—',
      unit: receivableReport.available ? '元' : '', tone: 'blue', icon: <ReceiptText size={17} />,
      hint: receivableReport.available
        ? `${receivableReport.billCount} 笔未结清 · 截至 ${asOf} 的单据快照`
        : '尚未建立有效应收单，不能视为 0 元',
    },
    {
      label: '逾期应收', value: receivableReport.available ? formatMoneyFen(receivableReport.overdueFen) : '—',
      unit: receivableReport.available ? '元' : '', tone: receivableReport.overdueFen > 0 ? 'red' : 'orange',
      icon: <AlertTriangle size={17} />,
      hint: receivableReport.overdueBillCount
        ? `${receivableReport.overdueBillCount} 笔逾期 · 最长 ${receivableReport.maxOverdueDays} 天`
        : '按应收单到期日判断，无到期日不判逾期',
    },
  ] as const;

  const ratios = [
    { label: '经营现金净流入率', value: ratio(operatingNetMargin), hint: '经营净额 ÷ 经营流入；非会计净利率' },
    { label: '医疗销售收现占比', value: ratio(salesReceiptShare), hint: '治疗、检查、洁牙及药品收款 ÷ 经营流入' },
    { label: '区间开单收缴率', value: periodBills.collectionRate === null ? '—' : ratio(periodBills.collectionRate), hint: `${periodBills.billCount} 张区间应收单；已收为当前快照` },
    { label: '逾期应收占比', value: receivableReport.overdueRate === null ? '—' : ratio(receivableReport.overdueRate), hint: '逾期余额 ÷ 当前应收余额' },
    { label: '现金支出 / 现金流入', value: ratio(expenseRatio), hint: '全部有效支出 ÷ 全部有效收入，含暂列投资支出' },
  ];

  return <div className="finance-report">
    <div className="finance-kpi-grid">
      {kpis.map((item) => <div className="metric finance-report-kpi" key={item.label}>
        <div className="metric-label"><span>{item.label}</span><i className={`finance-kpi-icon tone-${item.tone}`}>{item.icon}</i></div>
        <div className={`metric-value text-${item.tone}`}>{item.value}{item.unit && <small>{item.unit}</small>}</div>
        <div className="metric-hint" title={item.hint}>{item.hint}</div>
      </div>)}
    </div>

    <Card className="finance-ratio-card">
      <div className="finance-ratio-grid">
        {ratios.map((item) => <div className="finance-ratio-item" key={item.label}>
          <span>{item.label}</span><strong>{item.value}</strong><em title={item.hint}>{item.hint}</em>
        </div>)}
      </div>
    </Card>

    {view === 'overview' && <>
      <div className="finance-report-grid">
        <Card className="finance-chart-wide">
          <div className="card-header">
            <div><div className="card-title">经营现金流趋势</div><span className="card-extra">近 6 个自然月 · 流入为正、流出为负、净额为折线</span></div>
            <span className="finance-report-unit">单位：元（大额缩写为万）</span>
          </div>
          <div className="card-body">
            {hasMonthlyCashFlow
              ? <CashFlowComboChart months={monthly} />
              : <EmptyState compact title="暂无现金流数据" description="登记实际收款或付款后，这里会形成月度经营现金流图表。" />}
          </div>
        </Card>
        <Card>
          <div className="card-header"><div><div className="card-title">应收账龄结构</div><span className="card-extra">按开单日计算</span></div></div>
          <div className="card-body">
            {!receivableReport.available
              ? <EmptyState compact title="暂无应收单" description="没有应收单据时，不能把应收账款直接认定为 0。" />
              : receivableReport.outstandingFen > 0
                ? <DonutChart
                  data={receivableReport.aging.filter((item) => item.amountFen > 0).map((item, index) => ({
                    label: item.label, value: item.amountFen, color: AGING_COLORS[index] ?? AGING_COLORS[AGING_COLORS.length - 1],
                  }))}
                  centerValue={compactMoneyFen(receivableReport.outstandingFen)}
                  centerLabel={receivableReport.outstandingFen >= 1_000_000 ? '应收余额（万元）' : '应收余额（元）'}
                  valueFormatter={(value) => `${formatMoneyFen(value)} 元`}
                />
                : <EmptyState compact title="当前无未结清应收" description="所有有效应收单的已收金额均已覆盖应收金额。" />}
          </div>
        </Card>
      </div>

      <div className="finance-report-grid finance-structure-grid">
        <Card>
          <div className="card-header"><div><div className="card-title">现金收入结构</div><span className="card-extra">按实际收款分类</span></div></div>
          <div className="card-body">
            {incomeData.length
              ? <DonutChart data={incomeData} centerValue={compactMoneyFen(summary.incomeFen)} centerLabel={summary.incomeFen >= 1_000_000 ? '流入（万元）' : '流入（元）'} valueFormatter={(value) => `${formatMoneyFen(value)} 元`} />
              : <EmptyState compact title="暂无收款" />}
          </div>
        </Card>
        <Card>
          <div className="card-header"><div><div className="card-title">现金支出结构</div><span className="card-extra">按实际付款分类，按金额排序</span></div></div>
          <div className="card-body">
            {expenseData.length
              ? <BarList data={expenseData} valueFormatter={(value) => `${formatMoneyFen(value)} 元`} />
              : <EmptyState compact title="暂无付款" />}
          </div>
        </Card>
      </div>

      <Notice tone="gray" icon={<Info size={16} />}>
        财报分析只使用本机业务单据。现金流量表反映已登记实收实付，不代表全部收入、成本或利润；应收账款取当前未作废单据余额，货币资金、存货成本、固定资产、应付账款、税费及所有者权益缺少账簿余额，不做估算。
      </Notice>
    </>}

    {view === 'cashflow' && <CashFlowStatement
      summary={summary}
      previous={previous}
      fromKey={fromKey}
      toKey={toKey}
      previousFrom={previousFrom}
      previousTo={previousTo}
      paymentStats={paymentStats}
      hasCashFlow={hasCashFlow}
      monthly={monthly}
    />}

    {view === 'balance' && <BalanceSheet receivableReport={receivableReport} periodBills={periodBills} />}
  </div>;
}

function CashFlowStatement({ summary, previous, fromKey, toKey, previousFrom, previousTo, paymentStats, hasCashFlow, monthly }: {
  summary: ReturnType<typeof summarizeCashFlow>;
  previous: ReturnType<typeof summarizeCashFlow>;
  fromKey: string;
  toKey: string;
  previousFrom: string;
  previousTo: string;
  paymentStats: Array<{ method: keyof typeof FINANCE_PAYMENT_LABELS; count: number; income: number; expense: number }>;
  hasCashFlow: boolean;
  monthly: ReturnType<typeof buildMonthlyCashFlow>;
}) {
  const sales = salesReceiptsFen(summary);
  const otherIncome = otherOperatingReceiptsFen(summary);
  const purchase = purchasePaymentsFen(summary);
  const payroll = payrollPaymentsFen(summary);
  const rent = rentPaymentsFen(summary);
  const refund = refundPaymentsFen(summary);
  const otherExpense = otherOperatingPaymentsFen(summary);
  const prevSales = salesReceiptsFen(previous);
  const prevOtherIncome = otherOperatingReceiptsFen(previous);
  const prevPurchase = purchasePaymentsFen(previous);
  const prevPayroll = payrollPaymentsFen(previous);
  const prevRent = rentPaymentsFen(previous);
  const prevRefund = refundPaymentsFen(previous);
  const prevOtherExpense = otherOperatingPaymentsFen(previous);

  return <>
    <Card className="finance-report-chart-card">
      <div className="card-header">
        <div><div className="card-title">月度经营现金流</div><span className="card-extra">近 6 个自然月 · 不随上方本期区间截断历史月份</span></div>
        <span className="finance-report-unit">单位：元（大额缩写为万）</span>
      </div>
      <div className="card-body">
        {monthly.some((item) => item.operatingIncomeFen + item.operatingExpenseFen > 0) ? <CashFlowComboChart months={monthly} /> : <EmptyState compact title="暂无月度现金流" description="登记实际收款或付款后生成图表。" />}
      </div>
    </Card>
    <Card className="finance-statement-card">
      <div className="card-header">
        <div><div className="card-title">现金流量表</div><span className="card-extra">按实际收付款日期与分类映射 · 金额单位：元</span></div>
        <span className="finance-statement-period">{fromKey} 至 {toKey}</span>
      </div>
      <div className="table-wrap">
        <table className="finance-statement-table">
          <thead><tr>
            <th>项目</th><th className="numeric">本期金额</th><th className="numeric">上期金额</th><th className="numeric">较上期</th>
          </tr></thead>
          <tbody>
            <StatementSection label="一、经营活动产生的现金流量" />
            <StatementRow label="销售医疗服务、药品等收到的现金" hint="治疗、检查、洁牙、药品/耗材销售收入分类" current={sales} previous={prevSales} />
            <StatementRow label="收到其他与经营活动有关的现金" current={otherIncome} previous={prevOtherIncome} />
            <StatementRow label="经营活动现金流入小计" current={summary.operatingIncomeFen} previous={previous.operatingIncomeFen} subtotal />
            <StatementRow label="购买材料、加工服务支付的现金" current={purchase} previous={prevPurchase} />
            <StatementRow label="支付职工薪酬的现金" current={payroll} previous={prevPayroll} />
            <StatementRow label="支付房租及物业的现金" current={rent} previous={prevRent} />
            <StatementRow label="退还患者款项支付的现金" current={refund} previous={prevRefund} />
            <StatementRow label="支付其他与经营活动有关的现金" hint="水电网络、市场推广及其他经营支出等" current={otherExpense} previous={prevOtherExpense} />
            <StatementRow label="经营活动现金流出小计" current={summary.operatingExpenseFen} previous={previous.operatingExpenseFen} subtotal />
            <StatementRow label="经营活动产生的现金流量净额" current={summary.operatingNetFen} previous={previous.operatingNetFen} total />

            <StatementSection label="二、投资活动产生的现金流量" />
            <StatementRow label="购建固定资产、设备维修等支付的现金" hint="现有分类为“设备 / 维修”，无法拆分设备购置与日常维修，暂列投资活动" current={summary.investingExpenseFen} previous={previous.investingExpenseFen} />
            <StatementRow label="投资活动现金流出小计" current={summary.investingExpenseFen} previous={previous.investingExpenseFen} subtotal />
            <StatementRow label="投资活动产生的现金流量净额" current={summary.investingNetFen} previous={previous.investingNetFen} total />

            <StatementSection label="三、筹资活动产生的现金流量" />
            <StatementRow label="吸收投资、取得借款、偿还债务及分配股利" unknown hint="现有收支分类不含筹资业务，需依据借款、投资及分红账簿另行编制" />
            <StatementRow label="筹资活动产生的现金流量净额" unknown total />

            <StatementSection label="四、现金及现金等价物净变动" />
            <StatementRow label="现金及现金等价物净增加额" unknown hint="缺少现金、银行账户的期初与期末余额，不能由期间流水替代" total />
            <StatementRow label="补充：本机已登记收支净现金流" hint="全部有效收入 − 全部有效支出，含暂列投资活动的设备/维修支出；不等同现金净增加额" current={summary.netFen} previous={previous.netFen} total />
          </tbody>
        </table>
      </div>
      <div className="finance-statement-footer">
        <span>比较期间：{previousFrom} 至 {previousTo}（紧邻本期、天数相同）</span>
        <span>作废流水不计入；0.00 表示已登记流水中该分类无金额，不代表全部实际业务均已入账。</span>
      </div>
    </Card>

    <div className="finance-report-grid finance-cash-bottom">
      <Card>
        <div className="card-header"><div className="card-title">收款方式明细</div><span className="card-extra">实际收付款流水</span></div>
        <div className="table-wrap">
          <table className="finance-statement-table">
            <thead><tr><th>方式</th><th className="numeric">笔数</th><th className="numeric">收款（元）</th><th className="numeric">付款（元）</th></tr></thead>
            <tbody>
              {paymentStats.map((item) => <tr key={item.method}>
                <td>{FINANCE_PAYMENT_LABELS[item.method]}</td>
                <td className="numeric">{item.count}</td>
                <td className="numeric income-text">{formatMoneyFen(item.income)}</td>
                <td className="numeric expense-text">{formatMoneyFen(item.expense)}</td>
              </tr>)}
              {!paymentStats.length && <tr><td colSpan={4} className="finance-empty-cell">{hasCashFlow ? '暂无支付方式明细' : '当前区间暂无有效流水'}</td></tr>}
            </tbody>
          </table>
        </div>
      </Card>
      <Card>
        <div className="card-header"><div className="card-title">现金流解读</div><span className="card-extra">仅基于已登记数据</span></div>
        <div className="card-body finance-insight-list">
          <Insight
            positive={summary.operatingNetFen >= 0}
            title={summary.operatingNetFen >= 0 ? '经营活动为净流入' : '经营活动为净流出'}
            text={`本期经营净流入 ${formatMoneyFen(summary.operatingIncomeFen)} 元，经营净流出 ${formatMoneyFen(summary.operatingExpenseFen)} 元，净额 ${formatMoneyFen(summary.operatingNetFen)} 元。`}
          />
          <Insight
            positive={refundPaymentsFen(summary) === 0}
            title={refundPaymentsFen(summary) > 0 ? '发生患者退款支出' : '未登记患者退款'}
            text={refundPaymentsFen(summary) > 0 ? `退款支出 ${formatMoneyFen(refundPaymentsFen(summary))} 元，建议结合退费审批与原收费单复核。` : '当前分类中没有患者退款记录；如实际发生但未登记，本结论不成立。'}
          />
          <Insight
            positive={false}
            title="尚不能计算利润与现金余额"
            text="收入确认、成本结转、折旧、税费、应收应付及期初期末现金资料不完整，因此不生成净利润、毛利率或完整现金净增加额。"
          />
        </div>
      </Card>
    </div>
  </>;
}

function StatementSection({ label }: { label: string }) {
  return <tr className="finance-statement-section"><td colSpan={4}>{label}</td></tr>;
}

function StatementRow({ label, hint, current, previous, unknown = false, subtotal = false, total = false }: {
  label: string;
  hint?: string;
  current?: number;
  previous?: number;
  unknown?: boolean;
  subtotal?: boolean;
  total?: boolean;
}) {
  const hasAmount = current !== undefined && previous !== undefined;
  return <tr className={`${subtotal ? 'is-subtotal' : ''}${total ? 'is-total' : ''}`}>
    <td><span className="finance-row-label">{label}</span>{hint && <small>{hint}</small>}</td>
    <td className="numeric">{unknown || current === undefined ? <span className="finance-na">待核算</span> : formatMoneyFen(current)}</td>
    <td className="numeric">{unknown || previous === undefined ? <span className="finance-na">—</span> : formatMoneyFen(previous)}</td>
    <td className="numeric finance-change">{unknown || !hasAmount ? '—' : comparePercent(current, previous)}</td>
  </tr>;
}

interface BalanceRow {
  label: string;
  value?: number;
  available?: boolean;
  note: string;
  section?: boolean;
  subtotal?: boolean;
  total?: boolean;
}

function BalanceSheet({ receivableReport, periodBills }: {
  receivableReport: ReturnType<typeof buildReceivableReport>;
  periodBills: ReturnType<typeof summarizeBillsForPeriod>;
}) {
  const arValue = receivableReport.available ? receivableReport.outstandingFen : undefined;
  const assetRows: BalanceRow[] = [
    { label: '流动资产', note: '', section: true },
    { label: '货币资金', note: '缺现金、微信/支付宝及银行账户余额' },
    { label: '应收账款', value: arValue, available: receivableReport.available, note: receivableReport.available ? '未作废应收单：应收 − 已收；未扣坏账准备' : '尚未建立有效应收单，不能视为 0' },
    { label: '减：坏账准备', note: '无坏账政策与计提记录' },
    { label: '应收账款账面价值', note: '需先确定坏账准备，不能以余额代替净额', subtotal: true },
    { label: '预付款项', note: '无预付供应商、房租等账簿记录' },
    { label: '存货', note: '库房仅有数量，无采购单位成本与成本结转' },
    { label: '其他流动资产', note: '待会计科目余额' },
    { label: '流动资产合计', note: '货币资金等科目缺失，不计算合计', subtotal: true },
    { label: '非流动资产', note: '', section: true },
    { label: '固定资产原值', note: '无设备资产卡片、购置日期与原值' },
    { label: '减：累计折旧', note: '无折旧政策及累计折旧账簿' },
    { label: '固定资产账面价值', note: '待核算', subtotal: true },
    { label: '长期待摊费用及其他非流动资产', note: '如装修摊销等，缺完整台账' },
    { label: '非流动资产合计', note: '待核算', subtotal: true },
    { label: '资产总计', note: '资料不完整，不与负债及权益强行配平', total: true },
  ];
  const liabilityRows: BalanceRow[] = [
    { label: '流动负债', note: '', section: true },
    { label: '应付账款 / 应付加工费', note: '无供应商对账与未付款单据余额' },
    { label: '预收款项 / 合同负债', note: '会员卡费不等于储值或未履约负债，不能直接估算' },
    { label: '应付职工薪酬', note: '无工资计提与未发余额' },
    { label: '应交税费', note: '无税费申报与计提数据' },
    { label: '其他应付款', note: '待会计科目余额' },
    { label: '流动负债合计', note: '资料不完整，不计算合计', subtotal: true },
    { label: '非流动负债', note: '', section: true },
    { label: '长期借款及其他非流动负债', note: '无借款合同与余额' },
    { label: '负债合计', note: '待核算', total: true },
    { label: '所有者权益', note: '', section: true },
    { label: '实收资本', note: '无出资与实收资本记录' },
    { label: '未分配利润', note: '缺历年利润、结转与分红数据' },
    { label: '所有者权益合计', note: '待核算', subtotal: true },
    { label: '负债和所有者权益总计', note: '不生成虚构的平衡数', total: true },
  ];

  return <>
    <Notice tone="orange" icon={<Scale size={16} />}>
      <strong>这是业务科目核验表，不是完整的会计资产负债表。</strong>
      当前只有应收账款可由业务单据核实；缺少期初/期末科目余额、存货成本、固定资产折旧、应付、税费与权益数据，因此资产总计、负债合计和所有者权益合计均不计算，也不做“报表平衡”假设。
    </Notice>

    <div className="finance-balance-grid">
      <BalanceTable title="资产" rows={assetRows} asOf={receivableReport.asOf} />
      <BalanceTable title="负债和所有者权益" rows={liabilityRows} asOf={receivableReport.asOf} />
    </div>

    <div className="finance-report-grid finance-balance-bottom">
      <Card>
        <div className="card-header"><div><div className="card-title">应收账龄明细</div><span className="card-extra">未结清余额按开单日落入账龄区间</span></div></div>
        <div className="table-wrap">
          <table className="finance-statement-table">
            <thead><tr><th>账龄</th><th className="numeric">未结清单据</th><th className="numeric">余额（元）</th><th className="numeric">占应收</th></tr></thead>
            <tbody>
              {receivableReport.aging.map((bucket) => <tr key={bucket.key}>
                <td>{bucket.label}</td>
                <td className="numeric">{bucket.billCount}</td>
                <td className="numeric">{formatMoneyFen(bucket.amountFen)}</td>
                <td className="numeric">{receivableReport.outstandingFen ? ratio(bucket.amountFen / receivableReport.outstandingFen * 100) : '—'}</td>
              </tr>)}
              {!receivableReport.available && <tr><td colSpan={4} className="finance-empty-cell">暂无有效应收单；账龄不按 0 元结论展示。</td></tr>}
            </tbody>
          </table>
        </div>
      </Card>
      <Card>
        <div className="card-header"><div><div className="card-title">区间开单与回款</div><span className="card-extra">按开单日期，当前已收快照</span></div></div>
        <div className="card-body finance-bill-summary">
          <div><span>开单金额</span><strong>{formatMoneyFen(periodBills.billedFen)}<small>元</small></strong><em>{periodBills.billCount} 张有效应收单</em></div>
          <div><span>已收金额</span><strong className="income-text">{formatMoneyFen(periodBills.receivedFen)}<small>元</small></strong><em>含后续期间登记的回款</em></div>
          <div><span>未收余额</span><strong className={periodBills.outstandingFen ? 'expense-text' : ''}>{formatMoneyFen(periodBills.outstandingFen)}<small>元</small></strong><em>应收 − 当前已收，不含其他期间单据</em></div>
          <div><span>收缴率</span><strong>{periodBills.collectionRate === null ? '—' : ratio(periodBills.collectionRate)}</strong><em>已收 ÷ 开单金额，非现金流量表收款发生额</em></div>
        </div>
      </Card>
    </div>
  </>;
}

function BalanceTable({ title, rows, asOf }: { title: string; rows: BalanceRow[]; asOf: string }) {
  return <Card className="finance-balance-card">
    <div className="card-header"><div className="card-title">{title}</div><span className="card-extra">截至 {asOf}</span></div>
    <div className="table-wrap">
      <table className="finance-statement-table finance-balance-table">
        <thead><tr><th>项目</th><th className="numeric">期末余额（元）</th><th>数据说明</th></tr></thead>
        <tbody>
          {rows.map((row) => row.section
            ? <tr className="finance-statement-section" key={row.label}><td colSpan={3}>{row.label}</td></tr>
            : <tr key={row.label} className={`${row.subtotal ? 'is-subtotal' : ''}${row.total ? 'is-total' : ''}`}>
              <td>{row.label}</td>
              <td className="numeric">{row.value === undefined ? <span className="finance-na">待核算</span> : formatMoneyFen(row.value)}</td>
              <td><span className={`finance-source${row.value !== undefined && row.available ? ' known' : ''}`}>{row.value !== undefined && row.available ? <CircleCheck size={12} /> : null}{row.note}</span></td>
            </tr>)}
        </tbody>
      </table>
    </div>
  </Card>;
}

function Insight({ title, text, positive }: { title: string; text: string; positive: boolean }) {
  return <div className="finance-insight-item">
    <i className={positive ? 'is-positive' : 'is-warning'}>{positive ? <CircleCheck size={16} /> : <Info size={16} />}</i>
    <div><strong>{title}</strong><p>{text}</p></div>
  </div>;
}

/** 经营现金流入 / 流出使用正负柱，净额使用折线；SVG 自适应卡片宽度。 */
function CashFlowComboChart({ months }: { months: ReturnType<typeof buildMonthlyCashFlow> }) {
  const width = 760;
  const height = 286;
  const pad = { top: 18, right: 18, bottom: 32, left: 66 };
  const innerWidth = width - pad.left - pad.right;
  const innerHeight = height - pad.top - pad.bottom;
  const maxValue = Math.max(1, ...months.flatMap((item) => [
    item.operatingIncomeFen, item.operatingExpenseFen, Math.abs(item.operatingNetFen),
  ]));
  const zeroY = pad.top + innerHeight / 2;
  const step = innerWidth / Math.max(1, months.length);
  const x = (index: number) => pad.left + step * (index + 0.5);
  const y = (value: number) => zeroY - (value / maxValue) * (innerHeight / 2);
  const barWidth = Math.min(18, step * 0.23);
  const ticks = [maxValue, maxValue / 2, 0, -maxValue / 2, -maxValue];
  const labelStep = Math.max(1, Math.ceil(months.length / 8));
  const netPoints = months.map((item, index) => `${x(index)},${y(item.operatingNetFen)}`).join(' ');

  return <div className="finance-combo-wrap">
    <svg className="finance-combo-chart" viewBox={`0 0 ${width} ${height}`} role="img" aria-label="近六个月经营现金流入、流出和净额">
      {ticks.map((tick, index) => {
        const tickY = pad.top + (innerHeight / 4) * index;
        return <g key={`${tick}-${index}`}>
          <line x1={pad.left} x2={width - pad.right} y1={tickY} y2={tickY} className={tick === 0 ? 'finance-zero-line' : 'chart-grid-line'} />
          <text x={pad.left - 9} y={tickY + 3} textAnchor="end" className="chart-axis-label">{formatAxisFen(tick)}</text>
        </g>;
      })}
      {months.map((item, index) => {
        const incomeY = y(item.operatingIncomeFen);
        const expenseY = y(-item.operatingExpenseFen);
        return <g key={item.key}>
          <title>{`${item.key}\n经营流入 ${formatMoneyFen(item.operatingIncomeFen)} 元\n经营流出 ${formatMoneyFen(item.operatingExpenseFen)} 元\n经营净额 ${formatMoneyFen(item.operatingNetFen)} 元`}</title>
          <rect x={x(index) - barWidth - 2} y={incomeY} width={barWidth} height={Math.max(0, zeroY - incomeY)} rx={3} className="finance-bar-income" />
          <rect x={x(index) + 2} y={zeroY} width={barWidth} height={Math.max(0, expenseY - zeroY)} rx={3} className="finance-bar-expense" />
          {(index % labelStep === 0 || index === months.length - 1) && <text x={x(index)} y={height - 9} textAnchor="middle" className="chart-axis-label">{item.label}</text>}
        </g>;
      })}
      <polyline points={netPoints} fill="none" stroke="#3f7fd4" strokeWidth={2.2} strokeLinejoin="round" strokeLinecap="round" />
      {months.map((item, index) => <circle key={`net-${item.key}`} cx={x(index)} cy={y(item.operatingNetFen)} r={3.2} fill="#fff" stroke="#3f7fd4" strokeWidth={2} />)}
    </svg>
    <ul className="chart-legend finance-combo-legend">
      <li><i className="finance-legend-square income" />经营流入</li>
      <li><i className="finance-legend-square expense" />经营流出</li>
      <li><i className="finance-legend-line" />经营净额</li>
    </ul>
  </div>;
}

function formatAxisFen(fen: number): string {
  const yuan = Math.abs(fen) / 100;
  if (yuan >= 10_000) return `${(yuan / 10_000).toFixed(yuan >= 100_000 ? 0 : 1)}万`;
  return `${fen < 0 ? '−' : ''}${Math.round(yuan).toLocaleString('zh-CN')}`;
}
