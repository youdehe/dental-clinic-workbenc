import { describe, expect, it } from 'vitest';
import type {
  Encounter,
  InventoryBatch,
  InventoryItem,
  InventoryMovement,
  LabOrder,
  LabProgressEvent,
} from '@/domain/types';
import { buildOperationsInsights, type OperationsInsightsParams } from './operationsInsightService';

const base = {
  tenantId: 't1',
  clinicId: 'c1',
  updatedAt: '2026-12-01T00:00:00.000Z',
  syncVersion: 1,
};

function encounter(id: string, patch: Partial<Encounter> = {}): Encounter {
  return {
    ...base,
    id,
    patientId: 'p1',
    dentistId: 'd1',
    scheduledAt: '2026-12-01',
    status: 'BOOKED',
    visitType: 'NEW',
    createdAt: '2026-12-01T00:00:00.000Z',
    ...patch,
  } as Encounter;
}

function labOrder(id: string, patch: Partial<LabOrder> = {}): LabOrder {
  return {
    ...base,
    id,
    orderNo: id.toUpperCase(),
    labName: '测试加工厂',
    category: '固定修复',
    itemName: '氧化锆全冠',
    quantity: 1,
    status: 'SENT',
    createdAt: '2026-12-01',
    ...patch,
  } as LabOrder;
}

function labEvent(id: string, patch: Partial<LabProgressEvent> = {}): LabProgressEvent {
  return {
    ...base,
    id,
    orderId: 'o1',
    action: 'REWORK',
    operatorId: 'u1',
    occurredAt: '2026-12-02',
    createdAt: '2026-12-02',
    ...patch,
  } as LabProgressEvent;
}

function movement(id: string, patch: Partial<InventoryMovement> = {}): InventoryMovement {
  return {
    ...base,
    id,
    itemId: 'a',
    type: 'OUT',
    quantity: 1,
    stockBefore: 10,
    stockAfter: 9,
    reason: '领用',
    operatorId: 'u1',
    occurredAt: '2026-12-02',
    createdAt: '2026-12-02',
    ...patch,
  } as InventoryMovement;
}

function item(id: string, patch: Partial<InventoryItem> = {}): InventoryItem {
  return {
    ...base,
    id,
    sku: id.toUpperCase(),
    name: `物资-${id}`,
    category: 'CONSUMABLE',
    unit: '件',
    stock: 10,
    lowStockThreshold: 1,
    active: true,
    createdAt: '2026-12-01',
    ...patch,
  } as InventoryItem;
}

function batch(id: string, patch: Partial<InventoryBatch> = {}): InventoryBatch {
  return {
    ...base,
    id,
    itemId: 'a',
    batchNo: `B-${id}`,
    quantity: 1,
    receivedQuantity: 1,
    receivedAt: '2026-12-01',
    status: 'ACTIVE',
    createdAt: '2026-12-01',
    ...patch,
  } as InventoryBatch;
}

function run(overrides: Partial<OperationsInsightsParams> = {}) {
  return buildOperationsInsights({
    from: '2026-12-01',
    to: '2026-12-31',
    today: '2026-12-08',
    asOfIso: '2026-12-08T00:00:00.000Z',
    encounters: [],
    labOrders: [],
    labEvents: [],
    inventoryMovements: [],
    inventoryBatches: [],
    inventoryItems: [],
    ...overrides,
  });
}

describe('运营洞察：预约', () => {
  it('按区间和截止时刻统计，未来、取消、删除及区间外记录各就其位', () => {
    const result = run({
      encounters: [
        encounter('completed', { scheduledAt: '2026-12-01', status: 'COMPLETED' }),
        encounter('arrived', { scheduledAt: '2026-12-02', status: 'ARRIVED' }),
        encounter('progress', { scheduledAt: '2026-12-03', status: 'IN_PROGRESS' }),
        encounter('booked', { scheduledAt: '2026-12-04', status: 'BOOKED' }),
        encounter('cancelled', { scheduledAt: '2026-12-05', status: 'CANCELLED' }),
        encounter('future-booked', { scheduledAt: '2026-12-20', status: 'BOOKED' }),
        encounter('future-completed', { scheduledAt: '2026-12-21', status: 'COMPLETED' }),
        encounter('deleted', { scheduledAt: '2026-12-01', status: 'COMPLETED', deletedAt: '2026-12-02' }),
        encounter('before', { scheduledAt: '2026-11-30', status: 'COMPLETED' }),
        encounter('after', { scheduledAt: '2027-01-01', status: 'COMPLETED' }),
      ],
    });

    expect(result.appointment).toEqual({
      total: 7,
      valid: 6,
      due: 4,
      completed: 1,
      arrived: 3,
      cancelled: 1,
      unfinishedPast: 3,
      completionRate: 25,
      arrivalRate: 75,
    });
  });

  it('尚未到预计结束时间的预约不进入历史未完成分母', () => {
    const result = run({
      asOfIso: '2026-12-08T10:00:00.000Z',
      encounters: [
        encounter('ongoing', { scheduledAt: '2026-12-08T09:45:00.000Z', durationMinutes: 60, status: 'IN_PROGRESS' }),
        encounter('ended', { scheduledAt: '2026-12-08T08:00:00.000Z', durationMinutes: 30, status: 'BOOKED' }),
      ],
    });
    expect(result.appointment).toMatchObject({ due: 1, unfinishedPast: 1, completionRate: 0 });
  });

  it('区间端点包含当天，预计结束时刻不晚于截止时刻才算应诊；无应诊分母时比率为 null', () => {
    const includedAtFrom = encounter('from', { scheduledAt: '2026-12-01', status: 'COMPLETED' });
    const dueAtAsOf = encounter('as-of', { scheduledAt: '2026-12-08T00:00:00.000Z', durationMinutes: 30, status: 'BOOKED' });
    const future = encounter('future', { scheduledAt: '2026-12-09', status: 'COMPLETED' });
    const cancelled = encounter('cancelled', { scheduledAt: '2026-12-02', status: 'CANCELLED' });

    const result = run({ asOfIso: '2026-12-08T00:30:00.000Z', encounters: [includedAtFrom, dueAtAsOf, future, cancelled] });
    expect(result.appointment).toMatchObject({
      total: 4, valid: 3, due: 2, completed: 1, arrived: 1, unfinishedPast: 1,
      completionRate: 50, arrivalRate: 50,
    });

    const noDue = run({
      encounters: [future, cancelled],
      asOfIso: '2026-12-01T00:00:00.000Z',
    });
    expect(noDue.appointment).toMatchObject({
      due: 0, completed: 0, arrived: 0, unfinishedPast: 0,
      completionRate: null, arrivalRate: null,
    });
  });

  it('比率保留一位小数，不把已过预约但仍 BOOKED 推断为爽约', () => {
    const result = run({
      asOfIso: '2026-12-31T23:59:59.000Z',
      encounters: [
        encounter('one', { status: 'COMPLETED' }),
        encounter('two', { status: 'ARRIVED' }),
        encounter('three', { status: 'BOOKED' }),
      ],
    });
    expect(result.appointment).toMatchObject({
      due: 3, completed: 1, arrived: 2, unfinishedPast: 2,
      completionRate: 33.3, arrivalRate: 66.7,
    });
  });
});

describe('运营洞察：加工', () => {
  const orders = [
    labOrder('o1', { createdAt: '2026-12-01', expectedAt: '2026-12-06', status: 'SENT' }),
    labOrder('o2', { createdAt: '2026-12-02', expectedAt: '2026-12-05', status: 'IN_PRODUCTION' }),
    labOrder('o3', { createdAt: '2026-12-03', expectedAt: '2026-12-08', status: 'READY_FOR_TRY_IN' }),
    labOrder('o4', { createdAt: '2026-12-01', completedAt: '2026-12-04', expectedAt: '2026-12-04', status: 'COMPLETED' }),
    labOrder('o5', { createdAt: '2026-12-02', completedAt: '2026-12-05', expectedAt: '2026-12-04', status: 'COMPLETED' }),
    labOrder('o6', { createdAt: '2026-12-03', completedAt: '2026-12-06', status: 'COMPLETED' }),
    labOrder('o7', { createdAt: '2026-11-30', completedAt: '2026-12-06', expectedAt: '2026-12-06', status: 'COMPLETED' }),
    labOrder('o8', { createdAt: '2026-12-01', completedAt: '2026-11-30', expectedAt: '2026-11-29', status: 'COMPLETED' }),
    labOrder('cancelled', { createdAt: '2026-12-01', completedAt: '2026-12-02', expectedAt: '2026-12-01', status: 'CANCELLED' }),
    labOrder('deleted', { createdAt: '2026-12-01', expectedAt: '2026-12-01', deletedAt: '2026-12-02' }),
    labOrder('o11', { createdAt: '2026-11-30', expectedAt: '2026-12-09', status: 'SENT' }),
    labOrder('draft', { createdAt: '2026-12-04', status: 'DRAFT' }),
  ];

  it('区分建单、完工和准时率分母，逾期只看未取消的进行中单据', () => {
    const result = run({
      labOrders: orders,
      labEvents: [
        labEvent('r1', { orderId: 'o1', occurredAt: '2026-12-02' }),
        labEvent('r2', { orderId: 'o1', occurredAt: '2026-12-03' }),
        labEvent('r3', { orderId: 'o2', occurredAt: '2026-12-04' }),
        labEvent('r-deleted', { orderId: 'o1', occurredAt: '2026-12-04', deletedAt: '2026-12-05' }),
        labEvent('note', { orderId: 'o1', action: 'NOTE', occurredAt: '2026-12-04' }),
        labEvent('r-before', { orderId: 'o1', occurredAt: '2026-11-30' }),
        labEvent('r-after', { orderId: 'o1', occurredAt: '2027-01-01' }),
      ],
    });

    expect(result.lab).toMatchObject({
      rangeCreated: 8,
      completedInRange: 4,
      onTimeEligible: 3,
      onTime: 2,
      onTimeRate: 66.7,
      active: 5,
      overdue: 2,
      reworkEvents: 3,
      reworkOrders: 2,
    });
    expect(result.lab.overdueRows.map((row) => row.id)).toEqual(['o2', 'o1']);
    expect(result.lab.overdueRows[0]).toEqual({
      id: 'o2',
      orderNo: 'O2',
      labName: '测试加工厂',
      itemName: '氧化锆全冠',
      expectedAt: '2026-12-05',
      status: 'IN_PRODUCTION',
    });
  });

  it('缺少 expectedAt 的完工单不进入准时率分母；没有有效分母时返回 null', () => {
    const result = run({
      labOrders: [
        labOrder('missing-expected', { completedAt: '2026-12-04', status: 'COMPLETED' }),
        labOrder('out-of-range', { completedAt: '2026-11-30', expectedAt: '2026-11-29', status: 'COMPLETED' }),
      ],
    });
    expect(result.lab).toMatchObject({
      completedInRange: 1, onTimeEligible: 0, onTime: 0, onTimeRate: null,
    });
  });

  it('逾期明细按 expectedAt 升序且最多 6 行，总数仍保留全部逾期单', () => {
    const seven = Array.from({ length: 7 }, (_, index) => labOrder(`late-${index + 1}`, {
      expectedAt: `2026-12-0${index + 1}`,
      status: 'SENT',
    }));
    const result = run({ labOrders: seven });
    expect(result.lab.overdue).toBe(7);
    expect(result.lab.overdueRows).toHaveLength(6);
    expect(result.lab.overdueRows.map((row) => row.id)).toEqual([
      'late-1', 'late-2', 'late-3', 'late-4', 'late-5', 'late-6',
    ]);
  });
});

describe('运营洞察：库存流水', () => {
  it('分别统计 OUT 与 SCRAP 笔数和数量，同名称不同单位也绝不合并', () => {
    const result = run({
      inventoryItems: [
        item('a', { name: '一次性手套', unit: '副' }),
        item('b', { name: '根管糊剂', unit: '支' }),
        item('c', { name: '一次性手套', unit: '盒' }),
      ],
      inventoryMovements: [
        movement('out-a1', { itemId: 'a', quantity: -2, occurredAt: '2026-12-01' }),
        movement('out-a2', { itemId: 'a', quantity: -3, occurredAt: '2026-12-02' }),
        movement('out-b', { itemId: 'b', quantity: 4, occurredAt: '2026-12-02' }),
        movement('out-c', { itemId: 'c', quantity: 6, occurredAt: '2026-12-03' }),
        movement('out-deleted', { itemId: 'a', quantity: 8, deletedAt: '2026-12-03' }),
        movement('out-before', { itemId: 'a', quantity: 9, occurredAt: '2026-11-30' }),
        movement('in-a', { type: 'IN', itemId: 'a', quantity: 100 }),
        movement('adjust-a', { type: 'ADJUST', itemId: 'a', quantity: 2 }),
        movement('scrap-a', { type: 'SCRAP', itemId: 'a', quantity: -1, occurredAt: '2026-12-03' }),
        movement('scrap-b', { type: 'SCRAP', itemId: 'b', quantity: 2, occurredAt: '2026-12-04' }),
        movement('scrap-deleted', { type: 'SCRAP', itemId: 'a', quantity: 7, deletedAt: '2026-12-04' }),
      ],
    });

    expect(result.inventory.outCount).toBe(4);
    expect(result.inventory.scrapCount).toBe(2);
    expect(result.inventory.outRows).toEqual([
      { itemId: 'c', name: '一次性手套', unit: '盒', quantity: 6 },
      { itemId: 'a', name: '一次性手套', unit: '副', quantity: 5 },
      { itemId: 'b', name: '根管糊剂', unit: '支', quantity: 4 },
    ]);
    expect(result.inventory.scrapQuantityByItem).toEqual([
      { itemId: 'b', name: '根管糊剂', unit: '支', quantity: 2 },
      { itemId: 'a', name: '一次性手套', unit: '副', quantity: 1 },
    ]);
  });
});

describe('运营洞察：库存效期', () => {
  it('过期与临期分开计数，今天和预警上限均包含，默认预警 90 天', () => {
    const result = run({
      today: '2026-12-10',
      inventoryItems: [
        item('a', { name: '手套', unit: '副', expiryWarnDays: 5 }),
        item('b', { name: '材料', unit: '支' }),
      ],
      inventoryBatches: [
        batch('expired', { itemId: 'a', expiryDate: '2026-12-09', quantity: 2 }),
        batch('today', { itemId: 'a', expiryDate: '2026-12-10', quantity: 3 }),
        batch('edge', { itemId: 'a', expiryDate: '2026-12-15', quantity: 4 }),
        batch('after', { itemId: 'a', expiryDate: '2026-12-16', quantity: 5 }),
        batch('default-edge', { itemId: 'b', expiryDate: '2027-03-10', quantity: 1 }),
        batch('default-after', { itemId: 'b', expiryDate: '2027-03-11', quantity: 1 }),
        batch('exhausted', { expiryDate: '2026-12-01', quantity: 0, status: 'EXHAUSTED' }),
        batch('scrapped', { expiryDate: '2026-12-01', quantity: 9, status: 'SCRAPPED' }),
        batch('deleted', { expiryDate: '2026-12-01', quantity: 9, deletedAt: '2026-12-02' }),
        batch('no-expiry', { expiryDate: undefined, quantity: 9 }),
      ],
    });

    expect(result.inventory.expiredCount).toBe(1);
    expect(result.inventory.expiringCount).toBe(3);
    expect(result.inventory.expiryRows.map((row) => row.id)).toEqual([
      'expired', 'today', 'edge', 'default-edge',
    ]);
    expect(result.inventory.expiryRows.map((row) => row.daysToExpiry)).toEqual([-1, 0, 5, 90]);
    expect(result.inventory.expiryRows[0]).toEqual({
      id: 'expired', itemName: '手套', batchNo: 'B-expired', expiryDate: '2026-12-09',
      quantity: 2, unit: '副', daysToExpiry: -1, expired: true,
    });
    expect(result.inventory.expiryRows[1].expired).toBe(false);
  });

  it('日历日差不受夏令时影响，效期明细最多展示最早 6 个批次', () => {
    const dst = run({
      today: '2026-03-07',
      inventoryItems: [item('a', { expiryWarnDays: 30 })],
      inventoryBatches: [batch('dst', { expiryDate: '2026-03-09' })],
    });
    expect(dst.inventory.expiryRows[0].daysToExpiry).toBe(2);

    const eight = Array.from({ length: 8 }, (_, index) => batch(`old-${index + 1}`, {
      expiryDate: `2026-12-0${index + 1}`,
      quantity: index + 1,
    }));
    const result = run({ today: '2026-12-10', inventoryBatches: eight });
    expect(result.inventory.expiredCount).toBe(8);
    expect(result.inventory.expiringCount).toBe(0);
    expect(result.inventory.expiryRows).toHaveLength(6);
    expect(result.inventory.expiryRows.map((row) => row.id)).toEqual([
      'old-1', 'old-2', 'old-3', 'old-4', 'old-5', 'old-6',
    ]);
  });
});
