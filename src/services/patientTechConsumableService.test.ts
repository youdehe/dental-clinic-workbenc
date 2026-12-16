import { describe, expect, it } from 'vitest';
import type { Receivable, ReceivableItem } from '@/domain/types';
import { buildPatientTechConsumableBreakdown, scopePatientTechConsumable } from './patientTechConsumableService';

function item(patch: Partial<ReceivableItem>): ReceivableItem {
  return {
    name: '项目', category: '综合', quantity: 1, unitPriceFen: 10000, amountFen: 10000, kind: 'SERVICE', ...patch,
  };
}

function bill(id: string, issuedAt: string, items: ReceivableItem[], patch: Partial<Receivable> = {}): Receivable {
  const totalFen = items.reduce((sum, row) => sum + row.amountFen, 0);
  return {
    id, billNo: `BILL-${id}`, patientId: 'p1', dentistId: 'd1', issuedAt,
    items, totalFen, receivedFen: 0, status: 'OPEN',
    tenantId: 't', clinicId: 'c', createdAt: issuedAt, updatedAt: issuedAt, syncVersion: 1,
    ...patch,
  };
}

describe('patient tech & consumable breakdown', () => {
  it('汇总技术费与耗材费，排除作废与删除收费单，并为旧账单分摊已收', () => {
    const bills: Receivable[] = [
      bill('b1', '2026-09-10T09:00:00.000Z', [
        item({ name: '根管治疗', category: '牙体牙髓', kind: 'SERVICE', quantity: 2, unitPriceFen: 10000, amountFen: 18000 }),
        item({ name: '一次性耗材包', category: '耗材', kind: 'CONSUMABLE', unitPriceFen: 2000, amountFen: 2000 }),
        item({ name: '临时冠', category: '修复', kind: 'PRODUCT', unitPriceFen: 1000, amountFen: 1000 }),
      ], { status: 'PARTIAL', receivedFen: 10500 }),
      bill('b2', '2026-09-12T09:00:00.000Z', [
        item({ name: '树脂充填', category: '牙体牙髓', kind: 'SERVICE', unitPriceFen: 5000, amountFen: 5000, receivedFen: 5000 }),
        item({ name: '旧项目', category: '综合', kind: undefined, unitPriceFen: 3000, amountFen: 3000, receivedFen: 0 }),
      ], { status: 'PARTIAL', receivedFen: 5000 }),
      bill('void', '2026-09-11T09:00:00.000Z', [item({ name: '作废项目', amountFen: 99900 })], { status: 'VOID' }),
      bill('deleted', '2026-09-09T09:00:00.000Z', [item({ name: '删除项目', amountFen: 88800 })], { deletedAt: '2026-09-10T00:00:00.000Z' }),
    ];

    const result = buildPatientTechConsumableBreakdown(bills);
    expect(result.bills.map((row) => row.billId)).toEqual(['b2', 'b1']);
    expect(result.totals).toMatchObject({
      billCount: 2, itemCount: 5, amountFen: 29000, receivedFen: 15500, outstandingFen: 13500, quantity: 6,
    });
    const byGroup = Object.fromEntries(result.groups.map((row) => [row.group, row]));
    // b1 旧式账单级已收 10500 按各明细折后金额 18000/2000/1000 比例分摊：9000 / 1000 / 500。
    expect(byGroup.TECH).toMatchObject({ amountFen: 23000, receivedFen: 14000, outstandingFen: 9000, itemCount: 2 });
    expect(byGroup.CONSUMABLE).toMatchObject({ amountFen: 2000, receivedFen: 1000, outstandingFen: 1000, itemCount: 1 });
    expect(byGroup.OTHER).toMatchObject({ amountFen: 1000, receivedFen: 500, outstandingFen: 500, itemCount: 1 });
    expect(byGroup.UNCONFIRMED).toMatchObject({ amountFen: 3000, receivedFen: 0, outstandingFen: 3000, itemCount: 1 });
    expect(byGroup.TECH.share).toBeCloseTo(23000 / 29000);
    const b1 = result.bills.find((row) => row.billId === 'b1')!;
    expect(b1).toMatchObject({ amountFen: 21000, receivedFen: 10500, outstandingFen: 10500, itemCount: 3 });
    expect(b1.groups.TECH.amountFen).toBe(18000);
    expect(result.items[0].group).toBe('TECH');
  });

  it('单次查看只返回所选收费单的统计，找不到单据时回退为全部', () => {
    const bills = [
      bill('b1', '2026-09-10T09:00:00.000Z', [
        item({ name: '治疗', kind: 'SERVICE', amountFen: 12000, receivedFen: 12000 }),
        item({ name: '耗材', kind: 'CONSUMABLE', amountFen: 3000, receivedFen: 0 }),
      ], { status: 'PARTIAL', receivedFen: 12000 }),
      bill('b2', '2026-09-12T09:00:00.000Z', [
        item({ name: '复查', kind: 'SERVICE', amountFen: 5000, receivedFen: 0 }),
      ]),
    ];
    const breakdown = buildPatientTechConsumableBreakdown(bills);
    const single = scopePatientTechConsumable(breakdown, 'b1');
    expect(single.bill?.billId).toBe('b1');
    expect(single.items).toHaveLength(2);
    expect(single.totals).toMatchObject({ billCount: 1, amountFen: 15000, receivedFen: 12000, outstandingFen: 3000 });
    expect(single.groups.find((row) => row.group === 'TECH')).toMatchObject({ amountFen: 12000, share: 0.8 });
    expect(single.groups.find((row) => row.group === 'CONSUMABLE')).toMatchObject({ amountFen: 3000, share: 0.2 });

    const fallback = scopePatientTechConsumable(breakdown, 'missing');
    expect(fallback.bill).toBeUndefined();
    expect(fallback.totals.amountFen).toBe(20000);
    expect(fallback.totals.billCount).toBe(2);
  });

  it('已收明细超过应收时不会产生负欠费，空数据返回零汇总', () => {
    const breakdown = buildPatientTechConsumableBreakdown([
      bill('b1', '2026-09-10T09:00:00.000Z', [item({ amountFen: 1000, receivedFen: 2000, kind: 'CONSUMABLE' })], { receivedFen: 2000, status: 'PAID' }),
    ]);
    expect(breakdown.totals).toMatchObject({ amountFen: 1000, receivedFen: 1000, outstandingFen: 0 });

    const empty = buildPatientTechConsumableBreakdown([]);
    expect(empty.bills).toEqual([]);
    expect(empty.totals).toMatchObject({ billCount: 0, amountFen: 0, receivedFen: 0, outstandingFen: 0 });
    expect(empty.groups).toHaveLength(4);
    expect(empty.groups.every((row) => row.share === 0)).toBe(true);
  });
});
