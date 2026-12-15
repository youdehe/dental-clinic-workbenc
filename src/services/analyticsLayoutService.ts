import type { Layout } from 'react-grid-layout';

export type AnalyticsLayoutView = 'annual' | 'overview' | 'finance' | 'patients' | 'quality';
export type AnalyticsBreakpoint = 'lg' | 'md' | 'sm';
export type AnalyticsModuleWidth = 'third' | 'half' | 'twoThirds' | 'full';

export interface AnalyticsModuleDefinition {
  id: string;
  label: string;
  description: string;
  defaultWidth: AnalyticsModuleWidth;
  widths?: AnalyticsModuleWidth[];
  defaultHeight?: number;
  heightByBreakpoint?: Partial<Record<AnalyticsBreakpoint, number>>;
  minWidth?: number;
  minHeight?: number;
}

export interface AnalyticsModuleLayout extends Layout {
  id: string;
  visible: boolean;
  width?: AnalyticsModuleWidth;
}

export type AnalyticsViewLayout = AnalyticsModuleLayout[];
export type AnalyticsResponsiveLayouts = Record<AnalyticsBreakpoint, AnalyticsViewLayout>;
export type AnalyticsLayoutPreferences = Partial<Record<AnalyticsLayoutView, Partial<AnalyticsResponsiveLayouts>>>;

export const ANALYTICS_LAYOUT_STORAGE_PREFIX = 'clinic.analytics.layout.v2';
export const ANALYTICS_GRID_COLS: Record<AnalyticsBreakpoint, number> = { lg: 12, md: 8, sm: 4 };
export const ANALYTICS_GRID_ROW_HEIGHT = 28;

const FULL_WIDTH: AnalyticsModuleWidth[] = ['full'];
const CARD_WIDTHS: AnalyticsModuleWidth[] = ['third', 'half', 'twoThirds', 'full'];

/**
 * 模块注册表同时用于渲染与布局归一化。默认高度只是首次展示的估算值；
 * 用户拖动或缩放后保存的 x/y/w/h 优先，不被内容测量覆盖。
 */
export const ANALYTICS_MODULES: Record<AnalyticsLayoutView, AnalyticsModuleDefinition[]> = {
  annual: [
    { id: 'annual-revenue', label: '营业额与待核算项', description: '年度开单、已收未收、存款余额与净利润边界', defaultWidth: 'third', defaultHeight: 12, minWidth: 4, minHeight: 10 },
    { id: 'annual-business', label: '营业表', description: '应收、实际收付款与现金净额的月度趋势', defaultWidth: 'twoThirds', defaultHeight: 12, minWidth: 6, minHeight: 10 },
    { id: 'annual-flow', label: '就诊与再消费', description: '初诊、复诊人次及再次患者收款人数', defaultWidth: 'full', defaultHeight: 16, minWidth: 8, minHeight: 12 },
    { id: 'annual-visits', label: '就诊分析', description: '初诊、复诊、急诊与牙周复查月度构成', defaultWidth: 'third', defaultHeight: 11, minWidth: 4, minHeight: 9 },
    { id: 'annual-members', label: '会员', description: '年度新开、续费、会员费与月度趋势', defaultWidth: 'third', defaultHeight: 11, minWidth: 4, minHeight: 9 },
    { id: 'annual-expenses', label: '当年支出占比', description: '按实际付款分类统计年度支出', defaultWidth: 'third', defaultHeight: 11, minWidth: 4, minHeight: 9 },
    { id: 'annual-projects', label: '年项目统计', description: '按项目名称和分类汇总数量及应收金额', defaultWidth: 'twoThirds', defaultHeight: 12, minWidth: 6, minHeight: 9 },
    { id: 'annual-diagnoses', label: '疾病诊断原文统计', description: '完成病历中的诊断原文条目频次', defaultWidth: 'third', defaultHeight: 12, minWidth: 4, minHeight: 10 },
  ],
  overview: [
    { id: 'overview-metrics', label: '核心指标', description: '应收、实际收款、现金流、预约与牙椅指标', defaultWidth: 'full', widths: FULL_WIDTH, defaultHeight: 4, heightByBreakpoint: { md: 7, sm: 11 }, minHeight: 4 },
    { id: 'management-diagnostics', label: '经营诊断与行动建议', description: '预约、复诊、椅位、治疗收入和回款的本店环比与异常核查', defaultWidth: 'full', widths: FULL_WIDTH, defaultHeight: 11, minHeight: 9 },
    { id: 'appointment-insight', label: '预约与随访', description: '应诊、完成、到院、取消及随访提醒', defaultWidth: 'third', defaultHeight: 9, minWidth: 4, minHeight: 7 },
    { id: 'lab-insight', label: '技加工交付', description: '准时率、在制、返工与逾期加工单', defaultWidth: 'third', defaultHeight: 9, minWidth: 4, minHeight: 7 },
    { id: 'inventory-insight', label: '库存与效期', description: '出库、报损、过期及临期批次', defaultWidth: 'third', defaultHeight: 9, minWidth: 4, minHeight: 7 },
    { id: 'overview-finance-trend', label: '收支趋势', description: '按实际收付款日期逐日汇总', defaultWidth: 'half', defaultHeight: 11, minWidth: 4, minHeight: 9 },
    { id: 'overview-visit-trend', label: '就诊与建档趋势', description: '按预约日期和建档时间逐日汇总', defaultWidth: 'half', defaultHeight: 11, minWidth: 4, minHeight: 9 },
  ],
  finance: [
    { id: 'finance-metrics', label: '收支核心指标', description: '区间应收、已收、欠费、收缴率与会员费', defaultWidth: 'full', widths: FULL_WIDTH, defaultHeight: 4, heightByBreakpoint: { md: 7, sm: 11 }, minHeight: 4 },
    { id: 'finance-compare', label: '应收与实收对比', description: '近 6 个月开单、当前累计已收及收缴率', defaultWidth: 'full', widths: FULL_WIDTH, defaultHeight: 14, minHeight: 10 },
    { id: 'finance-trend', label: '收支趋势', description: '按实际收付款日期逐日汇总', defaultWidth: 'half', defaultHeight: 11, minWidth: 4, minHeight: 9 },
    { id: 'finance-income-category', label: '收入构成', description: '按收入分类汇总实际收款', defaultWidth: 'half', defaultHeight: 11, minWidth: 4, minHeight: 9 },
    { id: 'finance-project-category', label: '项目构成', description: '按应收项目分类汇总', defaultWidth: 'half', defaultHeight: 11, minWidth: 4, minHeight: 9 },
    { id: 'finance-charge-kinds', label: '技耗品构成', description: '按医疗服务、可另收耗材和产品汇总折后应收', defaultWidth: 'half', defaultHeight: 11, minWidth: 4, minHeight: 9 },
    { id: 'finance-membership', label: '会员构成', description: '有效、过期与未开卡患者', defaultWidth: 'half', defaultHeight: 11, minWidth: 4, minHeight: 9 },
    { id: 'finance-top-projects', label: '高应收项目', description: '按应收金额排列的前 7 个项目', defaultWidth: 'half', defaultHeight: 11, minWidth: 4, minHeight: 9 },
    { id: 'finance-payment-methods', label: '支付方式', description: '按实际收入流水汇总支付渠道', defaultWidth: 'half', defaultHeight: 10, minWidth: 4, minHeight: 8 },
    { id: 'finance-expense-category', label: '支出构成', description: '按运营支出分类汇总', defaultWidth: 'half', defaultHeight: 11, minWidth: 4, minHeight: 9 },
  ],
  patients: [
    { id: 'patient-metrics', label: '就诊核心指标', description: '预约、完成、建档、牙椅与随访指标', defaultWidth: 'full', widths: FULL_WIDTH, defaultHeight: 4, heightByBreakpoint: { md: 7, sm: 11 }, minHeight: 4 },
    { id: 'chair-utilization', label: '牙椅使用情况', description: '排班工位开放与预约占用工时', defaultWidth: 'full', widths: FULL_WIDTH, defaultHeight: 17, minHeight: 12 },
    { id: 'patient-visit-trend', label: '就诊与建档趋势', description: '按预约日期和建档时间逐日汇总', defaultWidth: 'half', defaultHeight: 11, minWidth: 4, minHeight: 9 },
    { id: 'patient-status', label: '就诊状态分布', description: '含取消的预约状态计数', defaultWidth: 'half', defaultHeight: 11, minWidth: 4, minHeight: 9 },
    { id: 'visit-structure', label: '初复诊结构', description: '初诊、复诊、急诊和牙周复查人次及环比', defaultWidth: 'half', defaultHeight: 11, minWidth: 4, minHeight: 9 },
    { id: 'patient-age', label: '患者年龄构成', description: '在册患者各年龄段人数与占比，未知年龄单独统计', defaultWidth: 'half', defaultHeight: 11, minWidth: 4, minHeight: 9 },
    { id: 'patient-tags', label: '患者标签分布', description: '在册患者标签计数，取前 6 项', defaultWidth: 'half', defaultHeight: 11, minWidth: 4, minHeight: 9 },
    { id: 'inventory-alerts', label: '库存预警', description: '低于预警线的启用耗材', defaultWidth: 'half', defaultHeight: 11, minWidth: 4, minHeight: 9 },
    { id: 'inventory-outbound', label: '区间耗材出库', description: '按物资和单位汇总出库数量', defaultWidth: 'half', defaultHeight: 12, minWidth: 4, minHeight: 9 },
    { id: 'inventory-expiry', label: '批次效期风险', description: '过期及进入预警期的有余量批次', defaultWidth: 'half', defaultHeight: 12, minWidth: 4, minHeight: 9 },
  ],
  quality: [
    { id: 'quality-metrics', label: '质量核心指标', description: '牙周检查、报告、位点与医生绩效摘要', defaultWidth: 'full', widths: FULL_WIDTH, defaultHeight: 4, heightByBreakpoint: { md: 7, sm: 11 }, minHeight: 4 },
    { id: 'quality-clinical', label: '牙周临床质量汇总', description: '确认检查的位点、BOP、PPD 统计', defaultWidth: 'half', defaultHeight: 11, minWidth: 4, minHeight: 9 },
    { id: 'quality-workload', label: '医生工作量', description: '完成就诊、牙周检查与已发布报告', defaultWidth: 'half', defaultHeight: 11, minWidth: 4, minHeight: 9 },
    { id: 'quality-disinfection', label: '消毒供应质量', description: '真实灭菌批次、异常监测、放行与患者器械包使用追溯', defaultWidth: 'half', defaultHeight: 11, minWidth: 4, minHeight: 9 },
    { id: 'doctor-efficiency', label: '医生区间效率', description: '所选区间的排班工时、预约完成、初复诊和收费归属', defaultWidth: 'full', widths: FULL_WIDTH, defaultHeight: 13, minHeight: 9 },
    { id: 'quality-performance', label: '本月绩效', description: '按医生归集接诊、检查、应收与欠费', defaultWidth: 'full', widths: FULL_WIDTH, defaultHeight: 13, minHeight: 9 },
  ],
};

function widthToColumns(width: AnalyticsModuleWidth | undefined, cols: number, fallback: AnalyticsModuleWidth): number {
  const value = width ?? fallback;
  if (cols === 4) return 4;
  if (cols === 8) {
    if (value === 'third') return 4;
    if (value === 'twoThirds') return 8;
    return value === 'full' ? 8 : 4;
  }
  return { third: 4, half: 6, twoThirds: 8, full: 12 }[value];
}

function defaultLayoutFor(view: AnalyticsLayoutView, breakpoint: AnalyticsBreakpoint): AnalyticsViewLayout {
  const cols = ANALYTICS_GRID_COLS[breakpoint];
  let cursorX = 0;
  let cursorY = 0;
  let rowHeight = 0;
  return ANALYTICS_MODULES[view].map((definition) => {
    const w = widthToColumns(definition.defaultWidth, cols, definition.defaultWidth);
    const h = definition.heightByBreakpoint?.[breakpoint] ?? definition.defaultHeight ?? 11;
    if (cursorX + w > cols) {
      cursorX = 0;
      cursorY += rowHeight;
      rowHeight = 0;
    }
    const item: AnalyticsModuleLayout = {
      i: definition.id, id: definition.id, x: cursorX, y: cursorY, w, h,
      visible: true, width: definition.defaultWidth,
      minW: Math.min(w, breakpoint === 'sm' ? 1 : definition.minWidth ?? 3),
      minH: breakpoint === 'sm' && definition.heightByBreakpoint?.sm
        ? definition.heightByBreakpoint.sm
        : definition.minHeight ?? 7,
    };
    cursorX += w;
    rowHeight = Math.max(rowHeight, h);
    if (cursorX >= cols) {
      cursorX = 0;
      cursorY += rowHeight;
      rowHeight = 0;
    }
    return item;
  });
}

export function createDefaultViewLayout(view: AnalyticsLayoutView): AnalyticsViewLayout {
  return defaultLayoutFor(view, 'lg');
}

export function createDefaultResponsiveLayouts(view: AnalyticsLayoutView): AnalyticsResponsiveLayouts {
  return {
    lg: defaultLayoutFor(view, 'lg'),
    md: defaultLayoutFor(view, 'md'),
    sm: defaultLayoutFor(view, 'sm'),
  };
}

function finiteNumber(value: unknown, fallback: number, min: number, max: number): number {
  const number = typeof value === 'number' && Number.isFinite(value) ? Math.round(value) : fallback;
  return Math.min(max, Math.max(min, number));
}

function packSequential(
  rows: AnalyticsModuleLayout[],
  cols: number,
): AnalyticsModuleLayout[] {
  let x = 0;
  let y = 0;
  let rowHeight = 0;
  return rows.map((row) => {
    const w = Math.min(cols, row.w);
    if (x + w > cols) {
      x = 0;
      y += rowHeight;
      rowHeight = 0;
    }
    const placed = { ...row, x, y, w };
    x += w;
    rowHeight = Math.max(rowHeight, row.h);
    if (x >= cols) {
      x = 0;
      y += rowHeight;
      rowHeight = 0;
    }
    return placed;
  });
}

/** 合并注册表与已保存坐标，过滤重复、未知和越界值；旧版顺序/宽度自动迁移。 */
export function normalizeViewLayout(
  view: AnalyticsLayoutView,
  saved?: unknown,
  breakpoint: AnalyticsBreakpoint = 'lg',
): AnalyticsViewLayout {
  const defaults = defaultLayoutFor(view, breakpoint);
  const definitions = new Map(ANALYTICS_MODULES[view].map((item) => [item.id, item]));
  const cols = ANALYTICS_GRID_COLS[breakpoint];
  const savedRows = Array.isArray(saved) ? saved : [];
  const hasCoordinates = savedRows.some((row) => row && typeof row === 'object' && Number.isFinite((row as Partial<Layout>).x) && Number.isFinite((row as Partial<Layout>).y));
  const result: AnalyticsViewLayout = [];
  const seen = new Set<string>();

  savedRows.forEach((row) => {
    if (!row || typeof row !== 'object') return;
    const candidate = row as Partial<AnalyticsModuleLayout> & { id?: unknown };
    const id = typeof candidate.id === 'string' ? candidate.id : typeof candidate.i === 'string' ? candidate.i : '';
    if (!id || seen.has(id)) return;
    const definition = definitions.get(id);
    const fallback = defaults.find((item) => item.id === id);
    if (!definition || !fallback) return;
    const w = finiteNumber(candidate.w, fallback.w, 1, cols);
    const allowedWidths = definition.widths ?? CARD_WIDTHS;
    const width = allowedWidths.includes(candidate.width as AnalyticsModuleWidth)
      ? candidate.width as AnalyticsModuleWidth
      : fallback.width;
    const requestedMinW = breakpoint === 'sm' ? 1 : definition.minWidth ?? fallback.minW ?? 3;
    const minW = Math.min(cols, Math.min(w, requestedMinW));
    const minH = breakpoint === 'sm' && definition.heightByBreakpoint?.sm
      ? definition.heightByBreakpoint.sm
      : definition.minHeight ?? fallback.minH ?? 7;
    result.push({
      ...fallback,
      ...candidate,
      i: id, id, width,
      x: finiteNumber(candidate.x, 0, 0, Math.max(0, cols - w)),
      y: finiteNumber(candidate.y, 0, 0, Number.MAX_SAFE_INTEGER),
      w,
      h: finiteNumber(candidate.h, fallback.h, minH, 400),
      minW,
      minH,
      visible: candidate.visible !== false,
    });
    seen.add(id);
  });

  defaults.forEach((row) => {
    if (!seen.has(row.id)) result.push({ ...row });
  });
  // v1 只保存模块顺序和宽度；按该顺序重新流式排位，而不是套回默认坐标。
  return hasCoordinates ? result : packSequential(result, cols);
}

export function normalizeResponsiveLayouts(
  view: AnalyticsLayoutView,
  saved?: Partial<AnalyticsResponsiveLayouts> | AnalyticsViewLayout | Record<string, unknown>,
): AnalyticsResponsiveLayouts {
  const record = Array.isArray(saved) ? { lg: saved } : saved && typeof saved === 'object' ? saved as Record<string, unknown> : {};
  const hasBreakpoints = ['lg', 'md', 'sm'].some((key) => Array.isArray(record[key]));
  return {
    // v1 是平铺的顺序数组，可作为桌面布局迁移；其他断点按默认重排。
    lg: normalizeViewLayout(view, hasBreakpoints ? record.lg : record, 'lg'),
    md: normalizeViewLayout(view, hasBreakpoints ? record.md : undefined, 'md'),
    sm: normalizeViewLayout(view, hasBreakpoints ? record.sm : undefined, 'sm'),
  };
}

export function toGridLayout(layout: AnalyticsViewLayout): Layout[] {
  return layout.filter((item) => item.visible).map(({ i, x, y, w, h, minW, minH, maxW, maxH }) => ({
    i, x, y, w, h, minW, minH, maxW, maxH,
  }));
}

export function mergeGridLayout(
  current: AnalyticsViewLayout,
  grid: Layout[],
): AnalyticsViewLayout {
  const gridMap = new Map(grid.map((item) => [item.i, item]));
  return current.map((item) => {
    const next = gridMap.get(item.i);
    return next ? { ...item, ...next, id: item.id, visible: item.visible } : item;
  });
}

export function isLayoutCustomized(view: AnalyticsLayoutView, layouts: AnalyticsResponsiveLayouts | AnalyticsViewLayout): boolean {
  const compareBreakpoints: AnalyticsBreakpoint[] = Array.isArray(layouts) ? ['lg'] : ['lg', 'md', 'sm'];
  const responsive: Partial<AnalyticsResponsiveLayouts> = Array.isArray(layouts) ? { lg: layouts } : layouts;
  return compareBreakpoints.some((breakpoint) => {
    const saved = responsive[breakpoint] ?? [];
    const defaults = defaultLayoutFor(view, breakpoint);
    const normalize = (rows: AnalyticsViewLayout) => rows.map((item) => ({
      id: item.id, visible: item.visible, x: item.x, y: item.y, w: item.w, h: item.h,
    }));
    return JSON.stringify(normalize(saved)) !== JSON.stringify(normalize(defaults));
  });
}

export function layoutStorageKey(userId?: string): string {
  return `${ANALYTICS_LAYOUT_STORAGE_PREFIX}.${userId || 'local'}`;
}

export function readLayoutPreferences(userId?: string): AnalyticsLayoutPreferences {
  try {
    if (typeof localStorage === 'undefined') return {};
    // 读取 v2；若尚未保存过，则迁移同一员工的 v1 配置（只读取，首次编辑时写入 v2）。
    const raw = localStorage.getItem(layoutStorageKey(userId))
      ?? localStorage.getItem(`clinic.analytics.layout.v1.${userId || 'local'}`);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const envelope = parsed as { layouts?: unknown };
    const preferences = (envelope.layouts && typeof envelope.layouts === 'object'
      ? envelope.layouts
      : parsed) as Record<string, unknown>;
    return (Object.keys(ANALYTICS_MODULES) as AnalyticsLayoutView[]).reduce((result, view) => {
      if (preferences[view] !== undefined) {
        result[view] = normalizeResponsiveLayouts(view, preferences[view] as Partial<AnalyticsResponsiveLayouts>);
      }
      return result;
    }, {} as AnalyticsLayoutPreferences);
  } catch {
    return {};
  }
}

export function writeLayoutPreferences(
  userId: string | undefined,
  preferences: AnalyticsLayoutPreferences | Partial<Record<AnalyticsLayoutView, Partial<AnalyticsResponsiveLayouts> | AnalyticsViewLayout>>,
): boolean {
  try {
    const normalized = Object.fromEntries(Object.entries(preferences).map(([view, value]) => [
      view, normalizeResponsiveLayouts(view as AnalyticsLayoutView, value as Partial<AnalyticsResponsiveLayouts> | AnalyticsViewLayout),
    ])) as AnalyticsLayoutPreferences;
    localStorage.setItem(layoutStorageKey(userId), JSON.stringify({
      version: 2,
      updatedAt: new Date().toISOString(),
      layouts: normalized,
    }));
    return true;
  } catch {
    return false;
  }
}
