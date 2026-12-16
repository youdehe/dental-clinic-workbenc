import React, { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useLiveQuery } from 'dexie-react-hooks';
import { AlertTriangle, ReceiptText } from 'lucide-react';
import { db } from '@/data/db';
import { buildLabCostSummary, buildLabCostTrend } from '@/services/labCostService';
import { formatMoneyFen } from '@/services/financeService';
import { BarList, DonutChart, TrendChart } from '@/components/charts';
import { Button, Card, EmptyState } from '@/components/ui';

const COLORS = ['#12b3b3', '#3f8cff', '#f0a020', '#8b5cf6', '#5bbf6a', '#d96a9a', '#7a8b99', '#e5484d'];

const monthKey = (date: Date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;

/** 技加工页的成本分析：按月看给各加工厂多少钱、做了哪些产品。 */
export function LabCostAnalytics({ standalone = false, onReviewProjects }: { standalone?: boolean; onReviewProjects?: () => void }) {
  const navigate = useNavigate();
  const orders = useLiveQuery(() => db.labOrders.toArray(), [], []) ?? [];
  const factories = useLiveQuery(() => db.labFactories.toArray(), [], []) ?? [];
  const prices = useLiveQuery(() => db.labFactoryPrices.toArray(), [], []) ?? [];
  const projects = useLiveQuery(() => db.labProjects.toArray(), [], []) ?? [];

  const months = useMemo(() => {
    const list: Array<{ key: string; label: string }> = [];
    const cursor = new Date();
    cursor.setDate(1);
    for (let index = 0; index < 12; index += 1) {
      const key = monthKey(cursor);
      list.push({ key, label: `${cursor.getFullYear()} 年 ${cursor.getMonth() + 1} 月` });
      cursor.setMonth(cursor.getMonth() - 1);
    }
    return list;
  }, []);
  const [month, setMonth] = useState(months[0].key);

  const summary = useMemo(() => buildLabCostSummary(orders, factories, prices, month, projects), [orders, factories, prices, month, projects]);
  const trendMonths = useMemo(() => months.slice(0, 6).reverse().map((item) => item.key), [months]);
  const trend = useMemo(() => buildLabCostTrend(orders, factories, prices, trendMonths, projects), [orders, factories, prices, trendMonths, projects]);

  return <Card className={`lab-cost-card${standalone ? ' is-standalone' : ''}`}>
    <div className="card-header">
      <div>
        {!standalone && <div className="card-title">加工成本分析</div>}
        <span className="card-extra">按发出月份汇总已定价项目；缺报价的项目单独提示，不计入成本</span>
      </div>
      <div className="lab-cost-controls">
        <select className="select" value={month} onChange={(event) => setMonth(event.target.value)} aria-label="选择统计月份">
          {months.map((item) => <option key={item.key} value={item.key}>{item.label}</option>)}
        </select>
        <Button size="sm" icon={<ReceiptText size={13} />} onClick={() => navigate('/lab/factories')}>维护价目</Button>
      </div>
    </div>
    <div className="card-body">
      <div className="lab-cost-metrics">
        <div className="lab-cost-metric is-total"><span>已定价成本</span><strong>{formatMoneyFen(summary.totalFen)}<small>元</small></strong><em>缺报价项目未计入</em></div>
        <div className="lab-cost-metric"><span>发出加工单</span><strong>{summary.orderCount}<small>单</small></strong><em>按实际发出月份归集</em></div>
        <div className="lab-cost-metric"><span>已定价项目</span><strong>{summary.pricedItemCount}<small>项 / {summary.pricedCount} 单</small></strong><em>同一加工单可含多个项目</em></div>
        <div className="lab-cost-metric"><span>待补价项目</span><strong className={summary.unmatchedItemCount ? 'warn' : ''}>{summary.unmatchedItemCount}<small>项 / {summary.unmatchedCount} 单</small></strong><em>{summary.orderCount === 0 ? '本月暂无发出加工单' : summary.unmatchedItemCount ? '补齐报价后自动计入' : '本月项目均已匹配报价'}</em></div>
        <div className="lab-cost-metric"><span>涉及加工厂</span><strong>{summary.byFactory.length}<small>家</small></strong><em>按本月已定价费用统计</em></div>
      </div>

      <div className="lab-cost-charts">
        <section className="lab-cost-chart">
          <h4>近 6 个月成本趋势</h4>
          <TrendChart
            labels={trendMonths.map((key) => `${Number(key.slice(5))}月`)}
            series={[{ name: '加工成本', color: '#12b3b3', values: trend.map((item) => Math.round(item.costFen / 100)) }]}
            yFormatter={(value) => Math.round(value).toLocaleString('zh-CN')}
          />
        </section>
        <section className="lab-cost-chart">
          <h4>当月加工厂费用</h4>
          {summary.byFactory.length
            ? <DonutChart
              data={summary.byFactory.map((item, index) => ({ label: item.label, value: item.costFen, color: COLORS[index % COLORS.length] }))}
              centerValue={formatMoneyFen(summary.totalFen)}
              centerLabel="当月成本（元）"
              valueFormatter={(value) => formatMoneyFen(value)}
            />
            : <EmptyState compact title="当月暂无已定价订单" description="先为加工厂维护价目，再登记加工单即可自动估算成本。" />}
        </section>
        <section className="lab-cost-chart">
          <h4>当月产品构成</h4>
          <BarList
            data={summary.byProduct.map((item) => ({ label: item.label, value: item.costFen, color: '#3f8cff', hint: `${item.orderCount} 单` }))}
            valueFormatter={(value) => formatMoneyFen(value)}
            emptyText="当月暂无已定价产品"
          />
        </section>
      </div>

      {summary.unmatchedCount > 0 && <div className="lab-cost-alert">
        <AlertTriangle size={15} />
        <span><strong>{month} 有 {summary.unmatchedItemCount} 项待补价</strong>（{summary.lines.filter((line) => !line.priced).slice(0, 3).map((line) => `${line.item.itemName}@${line.factoryName}`).join('、')}{summary.unmatchedItemCount > 3 ? ' 等' : ''}）。这些项目暂未计入成本，同单已定价项目仍正常统计。</span>
        <span className="lab-cost-alert-actions">
          {onReviewProjects && <button type="button" className="notice-link" onClick={onReviewProjects}>检查项目名称</button>}
          <button type="button" className="notice-link" onClick={() => navigate('/lab/factories')}>去补工厂价目</button>
        </span>
      </div>}
    </div>
  </Card>;
}
