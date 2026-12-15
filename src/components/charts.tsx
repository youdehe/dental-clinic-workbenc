import React from 'react';
import { useElementSize } from '@/hooks/useElementSize';

export interface TrendSeries {
  name: string;
  color: string;
  values: number[];
}

/** 轻量折线 / 面积图：纯 SVG，避免引入图表库；用于收支趋势与就诊趋势。 */
export function TrendChart({ series, labels, height = 200, yFormatter = (value: number) => String(Math.round(value)) }: {
  series: TrendSeries[];
  labels: string[];
  height?: number;
  yFormatter?: (value: number) => string;
}) {
  const [stageRef, stageSize] = useElementSize<HTMLDivElement>();
  const width = Math.max(1, Math.round(stageSize.width) || 720);
  const chartHeight = Math.max(80, Math.round(stageSize.height) || height);
  const pad = { top: 14, right: 14, bottom: 24, left: width < 420 ? 44 : 52 };
  const innerWidth = Math.max(1, width - pad.left - pad.right);
  const innerHeight = Math.max(1, chartHeight - pad.top - pad.bottom);
  const maxValue = Math.max(1, ...series.flatMap((item) => item.values));
  const x = (index: number) => pad.left + (labels.length > 1 ? (index / (labels.length - 1)) * innerWidth : innerWidth / 2);
  const y = (value: number) => pad.top + innerHeight - (value / maxValue) * innerHeight;
  const ticks = Array.from({ length: 4 }, (_, index) => (maxValue * index) / 3);
  const labelStep = Math.max(1, Math.ceil((labels.length * 76) / width));
  const areaPath = (values: number[]) => {
    if (!values.length) return '';
    const points = values.map((value, index) => `${x(index)},${y(value)}`).join(' L ');
    return `M ${x(0)},${pad.top + innerHeight} L ${points} L ${x(values.length - 1)},${pad.top + innerHeight} Z`;
  };
  return <div className="chart-trend-wrap">
    <div className="chart-trend-stage" ref={stageRef} style={{ '--chart-height': `${height}px` } as React.CSSProperties}>
    <svg className="chart-trend" viewBox={`0 0 ${width} ${chartHeight}`} role="img" aria-label={series.map((item) => item.name).join('、')}>
      {ticks.map((tick) => <g key={tick}>
        <line x1={pad.left} x2={width - pad.right} y1={y(tick)} y2={y(tick)} className="chart-grid-line" />
        <text x={pad.left - 8} y={y(tick) + 3} textAnchor="end" className="chart-axis-label">{yFormatter(tick)}</text>
      </g>)}
      {labels.map((label, index) => (index % labelStep === 0 || index === labels.length - 1)
        ? <text key={label + index} x={x(index)} y={chartHeight - 8} textAnchor="middle" className="chart-axis-label">{label}</text>
        : null)}
      {series.map((item) => <g key={item.name}>
        <path d={areaPath(item.values)} fill={item.color} opacity={0.1} />
        <polyline points={item.values.map((value, index) => `${x(index)},${y(value)}`).join(' ')} fill="none" stroke={item.color} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
        {item.values.length > 0 && <circle cx={x(item.values.length - 1)} cy={y(item.values[item.values.length - 1])} r={3} fill={item.color} />}
      </g>)}
    </svg>
    </div>
    <ul className="chart-legend">
      {series.map((item) => <li key={item.name} className="chart-legend-item">
        <i className="chart-legend-dot" style={{ background: item.color }} />{item.name}
        <strong>{yFormatter(item.values.reduce((sum, value) => sum + value, 0))}</strong>（区间合计）
      </li>)}
    </ul>
  </div>;
}

export interface DonutDatum { label: string; value: number; color: string; }

/** 环形图；value 为金额（分）或数量，由外部 formatter 决定展示。 */
export function DonutChart({ data, centerValue, centerLabel, valueFormatter }: {
  data: DonutDatum[];
  centerValue: string;
  centerLabel: string;
  valueFormatter?: (value: number) => string;
}) {
  const total = data.reduce((sum, item) => sum + item.value, 0);
  const radius = 60;
  const strokeWidth = 22;
  const circumference = 2 * Math.PI * radius;
  let offset = 0;
  return <div className="chart-donut-wrap">
    <svg className="chart-donut" viewBox="0 0 160 160" role="img" aria-label={centerLabel}>
      <circle cx={80} cy={80} r={radius} fill="none" stroke="#eef3f6" strokeWidth={strokeWidth} />
      {total > 0 && data.filter((item) => item.value > 0).map((item) => {
        const length = (item.value / total) * circumference;
        const element = <circle
          key={item.label} cx={80} cy={80} r={radius} fill="none" stroke={item.color} strokeWidth={strokeWidth}
          strokeDasharray={`${length} ${circumference - length}`} strokeDashoffset={-offset}
          transform="rotate(-90 80 80)"
        ><title>{`${item.label}：${valueFormatter ? valueFormatter(item.value) : item.value}`}</title></circle>;
        offset += length;
        return element;
      })}
      <text x={80} y={76} textAnchor="middle" className="chart-donut-value">{centerValue}</text>
      <text x={80} y={94} textAnchor="middle" className="chart-donut-label">{centerLabel}</text>
    </svg>
    {total > 0 && <ul className="chart-legend column">
      {data.filter((item) => item.value > 0).map((item) => <li key={item.label} className="chart-legend-item">
        <i className="chart-legend-dot" style={{ background: item.color }} />
        <span className="chart-legend-label">{item.label}</span>
        <span className="chart-legend-value">{valueFormatter ? valueFormatter(item.value) : item.value} · {Math.round((item.value / total) * 1000) / 10}%</span>
      </li>)}
    </ul>}
  </div>;
}

export interface AgeChartDatum {
  id: string;
  label: string;
  shortLabel: string;
  count: number;
  percent: number | null;
}

/** 患者年龄段柱状图：按容器实测尺寸绘制，人数与占比同时展示。 */
export function AgeDistributionChart({ data }: { data: AgeChartDatum[] }) {
  const [stageRef, stageSize] = useElementSize<HTMLDivElement>();
  const width = Math.max(1, Math.round(stageSize.width) || 520);
  const height = Math.max(120, Math.round(stageSize.height) || 220);
  const compact = width < 390;
  const pad = { top: 28, right: 8, bottom: 34, left: compact ? 27 : 33 };
  const innerWidth = Math.max(1, width - pad.left - pad.right);
  const innerHeight = Math.max(1, height - pad.top - pad.bottom);
  const maxCount = Math.max(1, ...data.map((item) => item.count));
  const axisMax = Math.max(4, Math.ceil(maxCount / 4) * 4);
  const step = innerWidth / Math.max(1, data.length);
  const barWidth = Math.max(8, Math.min(34, step * 0.56));
  const ticks = Array.from({ length: 5 }, (_, index) => axisMax - axisMax / 4 * index);

  return <div className="patient-age-chart-wrap">
    <div className="patient-age-chart-stage" ref={stageRef}>
      <svg className="patient-age-chart" viewBox={`0 0 ${width} ${height}`} role="img" aria-label="患者年龄构成，按年龄段统计人数和占比">
        {ticks.map((tick) => {
          const y = pad.top + (axisMax - tick) / axisMax * innerHeight;
          return <g key={tick}>
            <line x1={pad.left} x2={width - pad.right} y1={y} y2={y} className="chart-grid-line" />
            <text x={pad.left - 7} y={y + 3} textAnchor="end" className="chart-axis-label">{tick}</text>
          </g>;
        })}
        {data.map((item, index) => {
          const center = pad.left + step * (index + 0.5);
          const barHeight = item.count / axisMax * innerHeight;
          const top = pad.top + innerHeight - barHeight;
          return <g key={item.id} className="patient-age-column">
            <title>{`${item.label}：${item.count} 人${item.percent === null ? '' : `，占已知年龄患者 ${item.percent}%`}`}</title>
            <rect x={center - step / 2} y={pad.top} width={step} height={innerHeight} fill="transparent" />
            {item.count > 0 && <rect
              x={center - barWidth / 2} y={top} width={barWidth} height={Math.max(1, barHeight)}
              rx={Math.min(4, barWidth / 3)} className="patient-age-bar"
            />}
            {item.count > 0 && <text x={center} y={Math.max(11, top - 6)} textAnchor="middle" className="patient-age-count">{item.count}</text>}
            <text x={center} y={height - (compact ? 15 : 18)} textAnchor="middle" className="patient-age-axis-label">{item.shortLabel}</text>
            <text x={center} y={height - 4} textAnchor="middle" className="patient-age-percent">{item.percent === null ? '—' : `${item.percent}%`}</text>
          </g>;
        })}
      </svg>
    </div>
  </div>;
}

export interface BarDatum { label: string; value: number; color?: string; hint?: string; }

/** 横向条形排行：支出构成、就诊状态、库存预警等。 */
export function BarList({ data, valueFormatter = (value: number) => String(value), emptyText = '当前区间暂无数据' }: {
  data: BarDatum[];
  valueFormatter?: (value: number) => string;
  emptyText?: string;
}) {
  if (!data.length) return <p className="chart-empty">{emptyText}</p>;
  const max = Math.max(1, ...data.map((item) => item.value));
  return <div className="chart-bar-list">
    {data.map((item) => <div className="chart-bar-row" key={item.label}>
      <div className="chart-bar-meta"><span className="chart-bar-label">{item.label}</span><span className="chart-bar-value">{valueFormatter(item.value)}</span></div>
      <div className="chart-bar-track"><i style={{ width: `${(item.value / max) * 100}%`, background: item.color ?? '#12b3b3' }} /></div>
      {item.hint && <span className="chart-bar-hint">{item.hint}</span>}
    </div>)}
  </div>;
}
