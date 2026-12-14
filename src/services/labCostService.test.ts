import { describe, expect, it } from 'vitest';
import type { LabFactory, LabFactoryPrice, LabOrder } from '@/domain/types';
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

  it('旧单没有 items 时仍按原单项目和数量计价一次', () => {
    const summary = buildLabCostSummary([order({ itemName: '氧化锆全冠', quantity: 3 })], [factory], [price('p1', '氧化锆全冠', 30000)], '2026-12');
    expect(summary.totalFen).toBe(90000);
    expect(summary.lines).toHaveLength(1);
    expect(summary.pricedItemCount).toBe(1);
  });
});
