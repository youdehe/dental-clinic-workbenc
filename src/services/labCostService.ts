import type { LabFactory, LabFactoryPrice, LabOrder, LabOrderItem, LabProject } from '@/domain/types';
import { labOrderItems } from '@/domain/labOrder';
import { createProjectMatcher, matchLabProject } from '@/domain/labProject';

export interface LabCostLine {
  order: LabOrder;
  item: LabOrderItem;
  factoryId?: string;
  factoryName: string;
  unitPriceFen?: number;
  costFen: number;
  priced: boolean;
}

export interface LabCostSummary {
  month: string;
  lines: LabCostLine[];
  totalFen: number;
  orderCount: number;
  pricedCount: number;
  unmatchedCount: number;
  /** 订单数与计价项目数分开：一单可有多个修复项目。 */
  pricedItemCount: number;
  unmatchedItemCount: number;
  byFactory: Array<{ label: string; costFen: number; orderCount: number }>;
  byProduct: Array<{ label: string; costFen: number; orderCount: number }>;
  projectCoverage: { total: number; linked: number };
}

/** 成本归属月份：以加工单发出日期为准，尚未发出的草稿不计入。 */
export function costMonthOf(order: LabOrder): string | null {
  const date = order.sentAt ?? order.completedAt;
  return date ? date.slice(0, 7) : null;
}

const normalize = (value: string) => value.trim().toLowerCase();

/** 按月汇总加工成本：加工厂名 → 档案，产品名 → 价目，数量 × 单价。 */
export function buildLabCostSummary(
  orders: LabOrder[],
  factories: LabFactory[],
  prices: LabFactoryPrice[],
  month: string,
  projects: LabProject[] = [],
): LabCostSummary {
  const factoryByName = new Map(factories.map((factory) => [normalize(factory.name), factory]));
  const activePrices = prices.filter((price) => price.active);
  const priceMap = new Map(activePrices.map((price) => [`${price.factoryId}|${normalize(price.itemName)}`, price]));
  const projectPrices = new Map<string, LabFactoryPrice[]>();
  for (const price of activePrices.filter((item) => item.projectId)) {
    const key = `${price.factoryId}|${price.projectId}`;
    projectPrices.set(key, [...(projectPrices.get(key) ?? []), price]);
  }
  const matcher = createProjectMatcher(projects);
  const lines: LabCostLine[] = [];

  for (const order of orders) {
    if (order.status === 'CANCELLED') continue;
    if (costMonthOf(order) !== month) continue;
    const factory = factoryByName.get(normalize(order.labName));
    for (const item of labOrderItems(order)) {
      const project = matchLabProject(matcher, item.itemName, item.projectId);
      const exactPrice = factory ? priceMap.get(`${factory.id}|${normalize(item.itemName)}`) : undefined;
      const candidates = factory && project ? projectPrices.get(`${factory.id}|${project.id}`) : undefined;
      const price = exactPrice ?? (candidates?.length === 1 ? candidates[0] : undefined);
      if (!price) {
        lines.push({ order, item, factoryId: factory?.id, factoryName: order.labName, priced: false, costFen: 0 });
        continue;
      }
      lines.push({
        order, item,
        factoryId: factory?.id,
        factoryName: order.labName,
        unitPriceFen: price.unitPriceFen,
        costFen: price.unitPriceFen * Math.max(1, item.quantity),
        priced: true,
      });
    }
  }

  const priced = lines.filter((line) => line.priced);
  const sumBy = (key: (line: LabCostLine) => string) => {
    const map = new Map<string, { costFen: number; orderIds: Set<string> }>();
    for (const line of priced) {
      const label = key(line);
      const current = map.get(label) ?? { costFen: 0, orderIds: new Set<string>() };
      current.costFen += line.costFen;
      current.orderIds.add(line.order.id);
      map.set(label, current);
    }
    return [...map.entries()]
      .map(([label, value]) => ({ label, costFen: value.costFen, orderCount: value.orderIds.size }))
      .sort((a, b) => b.costFen - a.costFen);
  };

  const pricedLines = lines.filter((line) => line.priced);
  return {
    month,
    lines,
    totalFen: priced.reduce((sum, line) => sum + line.costFen, 0),
    orderCount: new Set(lines.map((line) => line.order.id)).size,
    pricedCount: new Set(priced.map((line) => line.order.id)).size,
    unmatchedCount: new Set(lines.filter((line) => !line.priced).map((line) => line.order.id)).size,
    pricedItemCount: priced.length,
    unmatchedItemCount: lines.length - priced.length,
    byFactory: sumBy((line) => line.factoryName),
    byProduct: sumBy((line) => {
      const project = matchLabProject(matcher, line.item.itemName, line.item.projectId);
      return project?.name ?? line.item.itemName;
    }),
    projectCoverage: {
      total: pricedLines.length,
      linked: pricedLines.filter((line) => matchLabProject(matcher, line.item.itemName, line.item.projectId)).length,
    },
  };
}

/** 近 N 个月成本合计，用于趋势图（含未定价月份为 0）。 */
export function buildLabCostTrend(
  orders: LabOrder[],
  factories: LabFactory[],
  prices: LabFactoryPrice[],
  months: string[],
  projects: LabProject[] = [],
): Array<{ month: string; costFen: number; orderCount: number }> {
  return months.map((month) => {
    const summary = buildLabCostSummary(orders, factories, prices, month, projects);
    return { month, costFen: summary.totalFen, orderCount: summary.orderCount };
  });
}
