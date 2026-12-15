import React, { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ArrowUpRight, CalendarCheck2, CircleHelp, Scale, UserPlus, Wallet, WalletCards } from 'lucide-react';
import type { VisitType } from '@/domain/types';
import { VISIT_TYPE_LABELS } from '@/domain/labels';
import { formatMoneyFen } from '@/services/financeService';
import { todayLocal } from '@/services/id';
import { useElementSize } from '@/hooks/useElementSize';
import type { AnnualOperationsSummary, AnnualMonthPoint } from '@/services/annualOperationsService';
import type { AnalyticsResponsiveLayouts } from '@/services/analyticsLayoutService';
import { AnalyticsGridCanvas } from '@/components/AnalyticsGridCanvas';
import { DonutChart } from '@/components/charts';
import { Badge, Button, Card, EmptyState } from '@/components/ui';

const COLORS = {
  billed: '#3f7fd4',
  received: '#18a391',
  expense: '#e39a45',
  net: '#7b6fd0',
  outstanding: '#d46767',
  new: '#25a58b',
  followUp: '#ef983d',
  emergency: '#d96565',
  hygiene: '#4b9edb',
  firstVisitBar: '#4f9bd7',
  followUpBar: '#ed8b3d',
  repeatLine: '#1aa391',
};
const VISIT_COLORS: Record<VisitType, string> = {
  NEW: COLORS.new,
  FOLLOW_UP: COLORS.followUp,
  EMERGENCY: COLORS.emergency,
  HYGIENE: COLORS.hygiene,
};
const PIE_COLORS = ['#25a58b', '#ef983d', '#4b9edb', '#d4b13f', '#8a78cf', '#6fae8b', '#c47d9b', '#9aa8b4'];

function trimNumber(value: number, digits = 2): string {
  return value.toFixed(digits).replace(/\.?0+$/, '');
}

function axisMoneyFen(fen: number, unit: '元' | '万元'): string {
  const value = unit === '万元' ? fen / 1_000_000 : fen / 100;
  return trimNumber(value, unit === '万元' ? 2 : 0);
}

function headlineFen(fen: number): { value: string; unit: string } {
  if (Math.abs(fen) >= 1_000_000) return { value: trimNumber(fen / 1_000_000), unit: '万元' };
  return { value: formatMoneyFen(fen), unit: '元' };
}

export function AnnualOperationsOverview({ year, yearOptions, onYearChange, summary, activeMemberCount, layouts, onSave, onReset }: {
  year: string;
  yearOptions: string[];
  onYearChange: (year: string) => void;
  summary: AnnualOperationsSummary;
  activeMemberCount: number;
  layouts?: Partial<AnalyticsResponsiveLayouts>;
  onSave: (layouts: AnalyticsResponsiveLayouts) => void;
  onReset: () => void;
}) {
  const navigate = useNavigate();
  const layoutProps = (id: string, _owner: 'annual', className = '') => ({
    'data-analytics-module': id,
    className: `analytics-grid-module ${className}`.trim(),
    hidden: false,
  });
  const revenue = headlineFen(summary.totals.billedFen);
  const netCash = headlineFen(summary.totals.netCashFen);
  const membershipFee = headlineFen(summary.totals.membershipFeeFen);
  const expenseHeadline = headlineFen(summary.totals.expenseFen);
  const businessUnit: '元' | '万元' = Math.max(
    ...summary.months.flatMap((month) => [month.billedFen, month.incomeFen, month.expenseFen, Math.abs(month.netCashFen)]),
  ) >= 1_000_000 ? '万元' : '元';
  const hasBusinessData = summary.totals.billedFen + summary.totals.incomeFen + summary.totals.expenseFen > 0;
  const diagnosisData = useMemo(() => {
    const top = summary.diagnoses.slice(0, 6);
    const rest = summary.diagnoses.slice(6).reduce((sum, item) => sum + item.value, 0);
    return top.map((item, index) => ({
      ...item,
      color: PIE_COLORS[index % PIE_COLORS.length],
    })).concat(rest > 0 ? [{ label: '其他原文条目', value: rest, color: PIE_COLORS[6] }] : []);
  }, [summary.diagnoses]);

  return <section className="annual-ops" aria-label={`${year}年度经营数据`}>
    <div className="annual-section-heading">
      <div><span>ANNUAL OVERVIEW</span><h2>{year}年数据</h2></div>
      <div className="annual-year-tools">
        <p>金额单位：人民币元 · 未来月份不虚构数据</p>
        <select className="select filter-select" aria-label="选择运营年度" value={year} onChange={(event) => onYearChange(event.target.value)}>
          {yearOptions.map((item) => <option key={item} value={item}>{item} 年</option>)}
        </select>
      </div>
    </div>
    <AnalyticsGridCanvas view="annual" layouts={layouts} onSave={onSave} onReset={onReset}>
      <div {...layoutProps('annual-revenue', 'annual', 'annual-revenue-stack')}>
        <Card className="annual-revenue-card">
          <div className="annual-card-label"><span>营业额</span><Badge tone="blue">应收开单</Badge></div>
          <div className="annual-revenue-value">{revenue.value}<small>{revenue.unit}</small></div>
          <div className="annual-revenue-exact">{formatMoneyFen(summary.totals.billedFen)} 元</div>
          <div className="annual-revenue-split">
            <div><span>已核销（含券，单据快照）</span><strong>{formatMoneyFen(summary.totals.billReceivedFen)}</strong></div>
            <div><span>未收余额</span><strong className={summary.totals.outstandingFen ? 'text-orange' : ''}>{formatMoneyFen(summary.totals.outstandingFen)}</strong></div>
          </div>
          <Button variant="ghost" size="sm" className="annual-revenue-link" onClick={() => navigate('/finance')}>
            查看财务分析 <ArrowUpRight size={13} />
          </Button>
        </Card>
        <div className="annual-mini-grid">
          <Card className="annual-mini-card">
            <div className="annual-card-label"><span>存款余额</span><WalletCards size={15} /></div>
            <strong className="annual-pending-value">待核算</strong>
            <p>需现金及各银行、支付账户余额</p>
          </Card>
          <Card className="annual-mini-card">
            <div className="annual-card-label"><span>净利润</span><Scale size={15} /></div>
            <strong className="annual-pending-value">待核算</strong>
            <p>净现金流 <b className={summary.totals.netCashFen >= 0 ? 'text-green' : 'text-red'}>{netCash.value}</b> {netCash.unit}，非净利润</p>
          </Card>
        </div>
      </div>

      <Card {...layoutProps('annual-business', 'annual', 'annual-business-chart-card')}>
        <div className="card-header">
          <div><div className="card-title">营业表</div><span className="card-extra">按月汇总应收、实际收付款与现金净额</span></div>
          <span className="annual-chart-unit">单位：{businessUnit}</span>
        </div>
        <div className="card-body">
          {hasBusinessData
            ? <BusinessLineChart months={summary.months} unit={businessUnit} />
            : <EmptyState compact title="本年度暂无营业数据" description="建立应收单或登记实际收支后，这里会生成年度营业趋势。" action={<Button size="sm" onClick={() => navigate('/finance')}>去登记收支</Button>} />}
        </div>
      </Card>

    <Card {...layoutProps('annual-flow', 'annual', 'annual-flow-card')}>
      <div className="card-header">
        <div>
          <div className="card-title">建档、复诊与再消费</div>
          <span className="card-extra">建档按创建日期；复诊按预约日期且不含取消；再消费按实际患者收款日期去重</span>
        </div>
      </div>
      <div className="card-body">
        <div className="annual-flow-stats">
          <div className="annual-flow-stat is-new">
            <span className="annual-flow-stat-icon"><UserPlus size={15} /></span>
            <div className="annual-flow-stat-main"><span className="annual-flow-stat-label"><span className="label-full">建档人数</span><span className="label-short">建档</span></span><strong>{summary.totals.newPatientCount}<small>人</small></strong></div>
          </div>
          <div className="annual-flow-stat is-follow">
            <span className="annual-flow-stat-icon"><CalendarCheck2 size={15} /></span>
            <div className="annual-flow-stat-main"><span className="annual-flow-stat-label"><span className="label-full">复诊人次</span><span className="label-short">复诊</span></span><strong>{summary.visitsByType.FOLLOW_UP}<small>人次</small></strong></div>
          </div>
          <div className="annual-flow-stat is-repeat">
            <span className="annual-flow-stat-icon"><Wallet size={15} /></span>
            <div className="annual-flow-stat-main"><span className="annual-flow-stat-label"><span className="label-full">再消费人数</span><span className="label-short">再消费</span></span><strong>{summary.totals.repeatPatientCount}<small>人</small></strong></div>
          </div>
        </div>
        {summary.totals.newPatientCount + summary.totals.visitCount + summary.totals.incomeFen > 0
          ? <>
            <VisitRepeatChart months={summary.months} />
            <div className="annual-flow-note">
              <CircleHelp size={13} />
              <span>左轴为建档人数和复诊人次，右轴为再消费患者人数。建档排除已删除、已合并档案；复诊不含取消，急诊、牙周复查仍可在下方就诊分析查看。再消费指本次收款日前已有有效患者收款、当月再次收款；同一患者同月多笔收款只计 1 人，全年人数另按患者去重。首次付款、当天首笔付款及无患者关联的手工流水不计。</span>
            </div>
          </>
          : <EmptyState compact title="本年度暂无可绘制的建档、复诊或收款数据" description="建立患者档案、预约复诊或登记患者收款后，这里会按真实月份生成图表，不使用演示曲线。" action={<Button size="sm" onClick={() => navigate('/patients')}>去建立档案</Button>} />}
      </div>
    </Card>

    <>
      <Card {...layoutProps('annual-visits', 'annual', 'annual-visit-card')}>
        <div className="card-header">
          <div><div className="card-title">就诊分析</div><span className="card-extra">不含取消；按预约日期与就诊类型统计</span></div>
          <Badge tone="green">{summary.totals.visitCount} 人次</Badge>
        </div>
        <div className="card-body">
          {summary.totals.visitCount
            ? <VisitStackedChart months={summary.months} totals={summary.visitsByType} />
            : <EmptyState compact title="本年度暂无就诊记录" />}
        </div>
      </Card>

      <Card {...layoutProps('annual-members', 'annual', 'annual-member-card')}>
        <div className="card-header">
          <div><div className="card-title">会员</div><span className="card-extra">开卡费额不等同实收；储值与积分请在会员中心核对</span></div>
          <div className="card-header-actions"><Badge tone="blue">当前有效 {activeMemberCount} 人</Badge><Button size="sm" variant="link" onClick={() => navigate('/members')}>会员中心 <ArrowUpRight size={13} /></Button></div>
        </div>
        <div className="card-body">
          <div className="annual-member-stats">
            <div><span>本年新开</span><strong>{summary.totals.newMemberships}<small>张</small></strong></div>
            <div><span>本年续费</span><strong>{summary.totals.renewalMemberships}<small>张</small></strong></div>
            <div><span>开卡费登记</span><strong>{membershipFee.value}<small>{membershipFee.unit}</small></strong></div>
          </div>
          {summary.totals.newMemberships + summary.totals.renewalMemberships
            ? <MemberGroupedChart months={summary.months} />
            : <EmptyState compact title="本年度暂无新开或续费" description="当前有效会员仍显示在右上角。" />}
        </div>
      </Card>

      <Card {...layoutProps('annual-expenses', 'annual', 'annual-expense-card')}>
        <div className="card-header">
          <div><div className="card-title">当年支出占比</div><span className="card-extra">仅实际付款流水</span></div>
        </div>
        <div className="card-body">
          {summary.expenseByCategory.length
            ? <DonutChart
              data={summary.expenseByCategory.map((item, index) => ({
                label: item.label, value: item.value, color: PIE_COLORS[index % PIE_COLORS.length],
              }))}
              centerValue={expenseHeadline.value}
              centerLabel={`支出（${expenseHeadline.unit}）`}
              valueFormatter={(value) => `${formatMoneyFen(value)} 元`}
            />
            : <EmptyState compact title="本年度暂无付款" description="登记房租、薪酬、加工及材料等付款后显示占比。" />}
        </div>
      </Card>
    </>

    <>
      <Card {...layoutProps('annual-projects', 'annual', 'annual-project-card')}>
        <div className="card-header">
          <div><div className="card-title">年项目统计</div><span className="card-extra">按应收项目汇总，按金额排序展示前 8 项</span></div>
          <span className="annual-chart-unit">合计 {formatMoneyFen(summary.projectTotalFen)} 元</span>
        </div>
        {summary.projects.length ? <div className="table-wrap">
          <table className="annual-project-table">
            <thead><tr><th>项目</th><th>分类</th><th className="numeric">数量</th><th className="numeric">应收金额（元）</th><th className="numeric">占比</th></tr></thead>
            <tbody>
              {summary.projects.slice(0, 8).map((project, index) => <tr key={project.key}>
                <td><span className="annual-project-rank">{String(index + 1).padStart(2, '0')}</span><strong>{project.name}</strong></td>
                <td><span className="annual-category-pill">{project.category}</span></td>
                <td className="numeric">{trimNumber(project.quantity)}</td>
                <td className="numeric">{formatMoneyFen(project.amountFen)}</td>
                <td className="numeric">{summary.projectTotalFen ? `${(project.amountFen / summary.projectTotalFen * 100).toFixed(1)}%` : '—'}</td>
              </tr>)}
            </tbody>
          </table>
        </div> : <div className="card-body"><EmptyState compact title="本年度暂无应收项目" description="完成划价并生成应收单后，按项目名称和分类统计。" /></div>}
      </Card>

      <Card {...layoutProps('annual-diagnoses', 'annual', 'annual-diagnosis-card')}>
        <div className="card-header">
          <div><div className="card-title">疾病诊断原文统计</div><span className="card-extra">完成病历中的诊断条目；尚未做标准疾病编码归一化</span></div>
          <Badge tone="orange">{summary.diagnosisEntryCount} 条</Badge>
        </div>
        <div className="card-body">
          {diagnosisData.length
            ? <DonutChart
              data={diagnosisData}
              centerValue={`${summary.diagnosisEntryCount}`}
              centerLabel="诊断条目"
              valueFormatter={(value) => `${value} 次`}
            />
            : <EmptyState compact title="暂无可统计的诊断" description="在已完成就诊的病历“诊断”字段中填写内容后展示。" />}
          <div className="annual-diagnosis-note">
            <CircleHelp size={13} />
            <span>覆盖 {summary.completedWithDiagnosisCount}/{summary.completedEncounterCount} 份已完成就诊；同一病历内相同原文只计一次。不同写法可能被拆成不同条目，不用于疾病顺位或疗效判断。</span>
          </div>
        </div>
      </Card>
    </>
    </AnalyticsGridCanvas>
  </section>;
}

function ChartLegend({ items }: { items: Array<{ name: string; color: string; dashed?: boolean }> }) {
  return <ul className="chart-legend annual-line-legend">
    {items.map((item) => <li key={item.name}>
      <i className={item.dashed ? 'annual-legend-dash' : 'chart-legend-dot'} style={item.dashed ? { borderTopColor: item.color } : { background: item.color }} />
      {item.name}
    </li>)}
  </ul>;
}

function BusinessLineChart({ months, unit }: { months: AnnualMonthPoint[]; unit: '元' | '万元' }) {
  const [stageRef, stageSize] = useElementSize<HTMLDivElement>();
  const series = [
    { name: '应收开单', color: COLORS.billed, values: months.map((item) => item.billedFen) },
    { name: '实际收款', color: COLORS.received, values: months.map((item) => item.incomeFen) },
    { name: '实际支出', color: COLORS.expense, values: months.map((item) => item.expenseFen) },
    { name: '净现金流', color: COLORS.net, values: months.map((item) => item.netCashFen), dashed: true },
    { name: '应收未收', color: COLORS.outstanding, values: months.map((item) => item.outstandingFen) },
  ];
  const width = Math.max(1, Math.round(stageSize.width) || 860);
  const height = Math.max(120, Math.round(stageSize.height) || 310);
  const pad = { top: 20, right: 20, bottom: 34, left: width < 480 ? 48 : 62 };
  const innerWidth = width - pad.left - pad.right;
  const innerHeight = height - pad.top - pad.bottom;
  const allValues = series.flatMap((item) => item.values);
  const rawMax = Math.max(100, ...allValues);
  const max = rawMax * 1.08;
  const min = Math.min(0, ...allValues);
  const range = max - min;
  const x = (index: number) => pad.left + innerWidth / 11 * index;
  const y = (fen: number) => pad.top + (max - fen) / range * innerHeight;
  const ticks = Array.from({ length: 5 }, (_, index) => max - range / 4 * index);
  const monthLabelStep = width < 520 ? 3 : width < 760 ? 2 : 1;

  return <div className="annual-line-wrap">
    <ChartLegend items={series} />
    <div className="annual-chart-stage" ref={stageRef}>
    <svg className="annual-line-chart" viewBox={`0 0 ${width} ${height}`} role="img" aria-label="年度应收、实际收款、实际支出、净现金流和应收未收月度趋势">
      {ticks.map((tick, index) => <g key={index}>
        <line x1={pad.left} x2={width - pad.right} y1={y(tick)} y2={y(tick)} className={Math.abs(tick) < 1 ? 'annual-zero-line' : 'chart-grid-line'} />
        <text x={pad.left - 9} y={y(tick) + 3} textAnchor="end" className="chart-axis-label">{axisMoneyFen(tick, unit)}</text>
      </g>)}
      {months.map((month, index) => ((index % monthLabelStep === 0 || index === months.length - 1)
        ? <text key={month.key} x={x(index)} y={height - 9} textAnchor="middle" className="chart-axis-label">{month.label}</text>
        : null))}
      {series.map((item) => <g key={item.name}>
        <polyline
          points={item.values.map((value, index) => `${x(index)},${y(value)}`).join(' ')}
          fill="none" stroke={item.color} strokeWidth={item.name === '净现金流' ? 2 : 1.8}
          strokeDasharray={item.dashed ? '5 4' : undefined}
          strokeLinejoin="round" strokeLinecap="round"
        />
        {item.values.map((value, index) => <circle key={`${item.name}-${monthKey(index)}`} cx={x(index)} cy={y(value)} r={2.4} fill="#fff" stroke={item.color} strokeWidth={1.6} />)}
      </g>)}
      {months.map((month, index) => <g key={`hover-${month.key}`}>
        <rect x={x(index) - innerWidth / 22} y={pad.top} width={innerWidth / 11} height={innerHeight} fill="transparent">
          <title>{`${month.key}\n应收开单：${formatMoneyFen(month.billedFen)} 元\n实际收款：${formatMoneyFen(month.incomeFen)} 元\n实际支出：${formatMoneyFen(month.expenseFen)} 元\n净现金流：${formatMoneyFen(month.netCashFen)} 元\n应收未收：${formatMoneyFen(month.outstandingFen)} 元`}</title>
        </rect>
      </g>)}
    </svg>
    </div>
  </div>;

  function monthKey(index: number) { return months[index]?.key ?? index; }
}

function VisitRepeatChart({ months }: { months: AnnualMonthPoint[] }) {
  const [hover, setHover] = useState<number | null>(null);
  const [stageRef, stageSize] = useElementSize<HTMLDivElement>();
  const width = Math.max(1, Math.round(stageSize.width) || 1120);
  const height = Math.max(100, Math.round(stageSize.height) || 390);
  const compact = height < 280;
  const pad = { top: compact ? 24 : 34, right: width < 560 ? 36 : 54, bottom: compact ? 34 : 48, left: width < 560 ? 38 : 52 };
  const innerWidth = width - pad.left - pad.right;
  const innerHeight = height - pad.top - pad.bottom;
  const baseline = pad.top + innerHeight;
  const leftMax = niceCountMax(Math.max(1, ...months.flatMap((month) => [month.newPatients, month.visits.FOLLOW_UP])));
  const rightMax = niceCountMax(Math.max(1, ...months.map((month) => month.repeatPatients)));
  const yLeft = (value: number) => baseline - value / leftMax * innerHeight;
  const yRight = (value: number) => baseline - value / rightMax * innerHeight;
  const step = innerWidth / 12;
  const barWidth = Math.max(3, Math.min(22, step * 0.28));
  const barGap = Math.max(1, Math.min(2, step * 0.06));
  const showValues = width >= 620;
  const monthLabelStep = width < 380 ? 3 : width < 620 ? 2 : 1;
  const points = months.map((month, index) => ({
    x: pad.left + step * (index + 0.5),
    y: yRight(month.repeatPatients),
  }));
  const currentKey = todayLocal().slice(0, 7);
  const active = hover == null ? null : months[hover];
  const areaPath = `M${points[0].x},${baseline} L${points.map((point) => `${point.x},${point.y}`).join(' L')} L${points[points.length - 1].x},${baseline} Z`;

  return <div className="annual-flow-chart-wrap">
    <div className="annual-flow-chart-stage" ref={stageRef}>
      <svg className="annual-flow-chart" viewBox={`0 0 ${width} ${height}`} role="img" aria-label="年度每月建档人数和复诊人次双柱图，以及再消费患者人数折线图；左右轴均为人数" onMouseLeave={() => setHover(null)}>
        <defs>
          <linearGradient id="annual-flow-bar-new" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#6cb1e2" />
            <stop offset="100%" stopColor={COLORS.firstVisitBar} />
          </linearGradient>
          <linearGradient id="annual-flow-bar-follow" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#f4a75e" />
            <stop offset="100%" stopColor={COLORS.followUpBar} />
          </linearGradient>
          <linearGradient id="annual-flow-repeat-area" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={COLORS.repeatLine} stopOpacity=".16" />
            <stop offset="100%" stopColor={COLORS.repeatLine} stopOpacity="0" />
          </linearGradient>
        </defs>
        {[0, 1, 2, 3, 4].map((index) => {
          const leftValue = leftMax / 4 * index;
          const rightValue = rightMax / 4 * index;
          const y = yLeft(leftValue);
          return <g key={index}>
            <line x1={pad.left} x2={width - pad.right} y1={y} y2={y} className={index === 0 ? 'annual-zero-line' : 'chart-grid-line'} />
            <text x={pad.left - 11} y={y + 4} textAnchor="end" className="chart-axis-label">{Math.round(leftValue)}</text>
            <text x={width - pad.right + 11} y={y + 4} textAnchor="start" className="chart-axis-label">{Math.round(rightValue)}</text>
          </g>;
        })}
        <text x={pad.left} y={16} textAnchor="start" className="annual-flow-axis-title">人数 / 人次</text>
        <text x={width - pad.right} y={16} textAnchor="end" className="annual-flow-axis-title">人数</text>

        {hover != null && <rect className="annual-flow-hover-band" x={pad.left + step * hover} y={pad.top} width={step} height={innerHeight} />}
        <path d={areaPath} fill="url(#annual-flow-repeat-area)" />

        {months.map((month, index) => {
          const center = points[index].x;
          const newHeight = month.newPatients / leftMax * innerHeight;
          const followHeight = month.visits.FOLLOW_UP / leftMax * innerHeight;
          return <g key={month.key}>
            {month.newPatients > 0 && <path d={topRoundedBar(center - barGap / 2 - barWidth, yLeft(month.newPatients), barWidth, newHeight, 4)} fill="url(#annual-flow-bar-new)" />}
            {month.visits.FOLLOW_UP > 0 && <path d={topRoundedBar(center + barGap / 2, yLeft(month.visits.FOLLOW_UP), barWidth, followHeight, 4)} fill="url(#annual-flow-bar-follow)" />}
            {showValues && month.newPatients > 0 && <text x={center - barGap / 2 - barWidth / 2} y={yLeft(month.newPatients) - 8} textAnchor="middle" className="annual-flow-value annual-flow-value-new">{month.newPatients}</text>}
            {showValues && month.visits.FOLLOW_UP > 0 && <text x={center + barGap / 2 + barWidth / 2} y={yLeft(month.visits.FOLLOW_UP) - 8} textAnchor="middle" className="annual-flow-value annual-flow-value-follow">{month.visits.FOLLOW_UP}</text>}
            {(index % monthLabelStep === 0 || (index === months.length - 1 && index % monthLabelStep >= 2)) && <text x={center} y={height - (compact ? 10 : 16)} textAnchor="middle" className={`chart-axis-label${month.key > currentKey ? ' is-future' : ''}`}>{index + 1}月</text>}
          </g>;
        })}

        <polyline
          points={points.map((point) => `${point.x},${point.y}`).join(' ')}
          fill="none" stroke={COLORS.repeatLine} strokeWidth={2.6}
          strokeLinejoin="round" strokeLinecap="round"
        />
        {points.map((point, index) => <g key={`repeat-${months[index].key}`}>
          <circle cx={point.x} cy={point.y} r={hover === index ? 5 : 4} fill="#fff" stroke={COLORS.repeatLine} strokeWidth={2.2} />
          {showValues && months[index].repeatPatients > 0 && <text x={point.x + 9} y={point.y - 9} textAnchor="start" className="annual-flow-value annual-flow-value-repeat">{months[index].repeatPatients}</text>}
        </g>)}
        {months.map((month, index) => <rect
          key={`hit-${month.key}`}
          x={pad.left + step * index} y={pad.top} width={step} height={innerHeight}
          fill="transparent" onMouseEnter={() => setHover(index)}
        />)}
      </svg>
      {active && hover != null && <div className="annual-flow-tooltip" style={{ left: `${Math.min(88, Math.max(12, points[hover].x / width * 100))}%` }}>
        <strong>{active.key}</strong>
        <span><i style={{ background: COLORS.firstVisitBar }} />建档<b>{active.newPatients} 人</b></span>
        <span><i style={{ background: COLORS.followUpBar }} />复诊<b>{active.visits.FOLLOW_UP} 人次</b></span>
        <span><i style={{ background: COLORS.repeatLine }} />再消费<b>{active.repeatPatients} 人</b></span>
        <span><i className="is-income" />实际收款<b>{formatMoneyFen(active.incomeFen)} 元</b></span>
      </div>}
    </div>
    <ChartLegend items={[
      { name: '建档人数', color: COLORS.firstVisitBar },
      { name: '复诊人次', color: COLORS.followUpBar },
      { name: '再消费人数', color: COLORS.repeatLine },
    ]} />
  </div>;
}

function topRoundedBar(x: number, y: number, w: number, h: number, r: number): string {
  const radius = Math.min(r, h, w / 2);
  return `M${x},${y + h} L${x},${y + radius} Q${x},${y} ${x + radius},${y} L${x + w - radius},${y} Q${x + w},${y} ${x + w},${y + radius} L${x + w},${y + h} Z`;
}

function niceCountMax(value: number): number {
  if (value <= 4) return 4;
  const roughStep = value / 4;
  const magnitude = 10 ** Math.floor(Math.log10(roughStep));
  const normalized = roughStep / magnitude;
  const step = (normalized <= 1 ? 1 : normalized <= 2 ? 2 : normalized <= 5 ? 5 : 10) * magnitude;
  return step * 4;
}

function VisitStackedChart({ months, totals }: { months: AnnualMonthPoint[]; totals: Record<VisitType, number> }) {
  const [stageRef, stageSize] = useElementSize<HTMLDivElement>();
  const types: VisitType[] = ['NEW', 'FOLLOW_UP', 'EMERGENCY', 'HYGIENE'];
  const width = Math.max(1, Math.round(stageSize.width) || 650);
  const height = Math.max(110, Math.round(stageSize.height) || 250);
  const pad = { top: 26, right: 12, bottom: 32, left: 38 };
  const innerWidth = width - pad.left - pad.right;
  const innerHeight = height - pad.top - pad.bottom;
  const maxTotal = Math.max(1, ...months.map((item) => item.visitTotal));
  const monthLabelStep = width < 460 ? 3 : width < 620 ? 2 : 1;
  const max = Math.max(4, Math.ceil(maxTotal / 20) * 20);
  const y = (value: number) => pad.top + innerHeight - value / max * innerHeight;
  const step = innerWidth / 12;
  const barWidth = Math.min(27, step * 0.52);
  const ticks = Array.from({ length: 4 }, (_, index) => max / 3 * index);

  return <>
    <ChartLegend items={types.map((type) => ({ name: `${VISIT_TYPE_LABELS[type]} ${totals[type]}`, color: VISIT_COLORS[type] }))} />
    <div className="annual-chart-stage" ref={stageRef}>
    <svg className="annual-count-chart" viewBox={`0 0 ${width} ${height}`} role="img" aria-label="年度每月初诊、复诊、急诊和牙周复查人次堆叠柱状图">
      {ticks.map((tick) => <g key={tick}>
        <line x1={pad.left} x2={width - pad.right} y1={y(tick)} y2={y(tick)} className="chart-grid-line" />
        <text x={pad.left - 7} y={y(tick) + 3} textAnchor="end" className="chart-axis-label">{Math.round(tick)}</text>
      </g>)}
      {months.map((month, index) => {
        const center = pad.left + step * (index + 0.5);
        let accumulated = 0;
        return <g key={month.key}>
          <title>{`${month.key}：共 ${month.visitTotal} 人次\n${types.map((type) => `${VISIT_TYPE_LABELS[type]} ${month.visits[type]}`).join('\n')}`}</title>
          <text x={center} y={y(month.visitTotal) - 7} textAnchor="middle" className="annual-bar-total">{month.visitTotal || ''}</text>
          {types.map((type) => {
            const value = month.visits[type];
            const barHeight = value / max * innerHeight;
            const top = y(accumulated + value);
            accumulated += value;
            return <g key={type}>
              {value > 0 && <rect x={center - barWidth / 2} y={top} width={barWidth} height={Math.max(1, barHeight)} rx={2} fill={VISIT_COLORS[type]} />}
              {barHeight >= 17 && <text x={center} y={top + barHeight / 2 + 3} textAnchor="middle" className="annual-bar-value">{value}</text>}
            </g>;
          })}
          {(index % monthLabelStep === 0 || index === months.length - 1) && <text x={center} y={height - 9} textAnchor="middle" className="chart-axis-label">{index + 1}月</text>}
        </g>;
      })}
    </svg>
    </div>
  </>;
}

function MemberGroupedChart({ months }: { months: AnnualMonthPoint[] }) {
  const [stageRef, stageSize] = useElementSize<HTMLDivElement>();
  const width = Math.max(1, Math.round(stageSize.width) || 520);
  const height = Math.max(100, Math.round(stageSize.height) || 150);
  const pad = { top: 16, right: 8, bottom: 26, left: 28 };
  const innerWidth = width - pad.left - pad.right;
  const innerHeight = height - pad.top - pad.bottom;
  const maxValue = Math.max(1, ...months.flatMap((item) => [item.newMemberships, item.renewalMemberships]));
  const y = (value: number) => pad.top + innerHeight - value / maxValue * innerHeight;
  const step = innerWidth / 12;
  const barWidth = Math.min(10, step * 0.25);
  const monthLabelStep = width < 420 ? 3 : 1;

  return <div className="annual-chart-stage" ref={stageRef}>
  <svg className="annual-member-chart" viewBox={`0 0 ${width} ${height}`} role="img" aria-label="年度每月新开卡与续费数量">
    <line x1={pad.left} x2={width - pad.right} y1={pad.top + innerHeight} y2={pad.top + innerHeight} className="chart-grid-line" />
    <text x={pad.left - 5} y={pad.top + 3} textAnchor="end" className="chart-axis-label">{maxValue}</text>
    {months.map((month, index) => {
      const center = pad.left + step * (index + 0.5);
      return <g key={month.key}>
        <title>{`${month.key}：新开 ${month.newMemberships} 张，续费 ${month.renewalMemberships} 张`}</title>
        <rect x={center - barWidth - 1} y={y(month.newMemberships)} width={barWidth} height={Math.max(0, pad.top + innerHeight - y(month.newMemberships))} rx={2} fill={COLORS.new} />
        <rect x={center + 1} y={y(month.renewalMemberships)} width={barWidth} height={Math.max(0, pad.top + innerHeight - y(month.renewalMemberships))} rx={2} fill={COLORS.followUp} />
        {index % monthLabelStep === 0 && <text x={center} y={height - 7} textAnchor="middle" className="chart-axis-label">{index + 1}</text>}
      </g>;
    })}
  </svg>
  </div>;
}
