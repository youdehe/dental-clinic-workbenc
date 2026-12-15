import { describe, expect, it } from 'vitest';
import type { LabFactory, LabFactoryPrice, LabOrder, LabProject } from '@/domain/types';
import { buildLabCostSummary } from './labCostService';

const baseTime = '2026-12-01T08:00:00.000Z';

function order(patch: Partial<LabOrder> = {}): LabOrder {
  return {
    id: 'order-1', orderNo: 'LAB-COST-TEST', tenantId: 't', clinicId: 'c', createdAt: baseTime, updatedAt: baseTime, syncVersion: 1,
    labName: '测试加工厂', category: '固定修复', itemName: '氧化锆全冠', quantity: 1,
    status: 'SENT', sentAt: '2026-12-10T08:00:00.000Z', ...patch,
  };
}

const factory: LabFactory = {
  id: 'factory-1', tenantId: 't', clinicId: 'c', createdAt: baseTime, updatedAt: baseTime, syncVersion: 1,
  name: '测试加工厂', active: true,
};

function price(id: string, itemName: string, unitPriceFen: number): LabFactoryPrice {
  return {
    id, tenantId: 't', clinicId: 'c', createdAt: baseTime, updatedAt: baseTime, syncVersion: 1,
    factoryId: factory.id, itemName, unitPriceFen, unit: '颗', active: true,
  };
}

const project: LabProject = {
  id: 'project-crown', tenantId: 't', clinicId: 'c', createdAt: baseTime, updatedAt: baseTime, syncVersion: 1,
  name: '爱尔创全瓷冠', aliases: ['爱尔创', '爱尔创氧化锆'], category: '固定修复', defaultUnit: '颗', active: true, sortOrder: 1,
};

describe('多项目加工成本', () => {
  it('按每个项目自身名称和数量计价，未定价项目不影响同单已定价项目', () => {
    const summary = buildLabCostSummary([order({
      quantity: 3,
      items: [
        { id: 'a', category: '固定修复', itemName: '氧化锆全冠', quantity: 2 },
        { id: 'b', category: '活动修复', itemName: '活动义齿', quantity: 1 },
      ],
    })], [factory], [price('p1', '氧化锆全冠', 30000)], '2026-12');

    expect(summary.orderCount).toBe(1);
    expect(summary.lines).toHaveLength(2);
    expect(summary.pricedItemCount).toBe(1);
    expect(summary.unmatchedItemCount).toBe(1);
    expect(summary.pricedCount).toBe(1);
    expect(summary.unmatchedCount).toBe(1);
    expect(summary.totalFen).toBe(60000);
    expect(summary.byProduct).toEqual([{ label: '氧化锆全冠', costFen: 60000, orderCount: 1 }]);
    expect(summary.lines.find((line) => line.item.id === 'b')).toMatchObject({ priced: false, costFen: 0 });
  });

  it('牙位前缀和品牌别名通过项目库匹配唯一报价，成本按标准项目归组', () => {
    const factoryPrice = { ...price('p1', '爱尔创', 80000), projectId: project.id };
    const summary = buildLabCostSummary([order({
      items: [{ id: 'a', projectId: project.id, category: '固定修复', itemName: '11、21 爱尔创全瓷冠', quantity: 2 }],
    })], [factory], [factoryPrice], '2026-12', [project]);
    expect(summary.totalFen).toBe(160000);
    expect(summary.byProduct[0].label).toBe('爱尔创全瓷冠');
    expect(summary.projectCoverage.linked).toBe(1);
  });

  it('同项目存在多个规格报价且名称不同时不猜测价格，精确报价名仍优先', () => {
    const prices = [
      { ...price('p1', '爱尔创基础款', 70000), projectId: project.id },
      { ...price('p2', '爱尔创高端款', 90000), projectId: project.id },
    ];
    const ambiguous = buildLabCostSummary([order({ itemName: '11 爱尔创全瓷冠' })], [factory], prices, '2026-12', [project]);
    expect(ambiguous.unmatchedItemCount).toBe(1);
    const exact = buildLabCostSummary([order({ itemName: '爱尔创高端款' })], [factory], prices, '2026-12', [project]);
    expect(exact.totalFen).toBe(90000);
  });

  it('旧单没有 items 时仍按原单项目和数量计价一次', () => {
    const summary = buildLabCostSummary([order({ itemName: '氧化锆全冠', quantity: 3 })], [factory], [price('p1', '氧化锆全冠', 30000)], '2026-12');
    expect(summary.totalFen).toBe(90000);
    expect(summary.lines).toHaveLength(1);
    expect(summary.pricedItemCount).toBe(1);
  });
});
