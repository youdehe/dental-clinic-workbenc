import { describe, expect, it } from 'vitest';
import {
  membershipEndDate, membershipDisplayStatus, renewalStartDate,
} from './membershipService';
import type { Membership } from '@/domain/types';
import { buildReceivableItems } from './checkoutService';

function card(overrides: Partial<Membership> = {}): Membership {
  return {
    id: 'm1', tenantId: 't', clinicId: 'c', createdAt: '', updatedAt: '', syncVersion: 1,
    patientId: 'p1', planName: 'VIP', level: 'VIP', startDate: '2026-01-01', endDate: '2026-12-31',
    feeFen: 10000, status: 'ACTIVE', isRenewal: false, ...overrides,
  };
}

describe('membership period', () => {
  it('按自然月计算到期日并处理月末溢出', () => {
    expect(membershipEndDate('2026-01-01', 12)).toBe('2026-12-31');
    expect(membershipEndDate('2026-01-31', 1)).toBe('2026-02-28');
    expect(membershipEndDate('2024-01-31', 1)).toBe('2024-02-29');
    expect(membershipEndDate('2026-12-15', 1)).toBe('2027-01-14');
  });

  it('区分待生效、生效、到期与取消', () => {
    expect(membershipDisplayStatus(card(), '2026-12-14')).toBe('ACTIVE');
    expect(membershipDisplayStatus(card(), '2027-01-01')).toBe('EXPIRED');
    expect(membershipDisplayStatus(card({ startDate: '2027-01-01' }), '2026-12-14')).toBe('PENDING');
    expect(membershipDisplayStatus(card({ status: 'CANCELLED' }), '2026-12-14')).toBe('CANCELLED');
  });

  it('会员折扣与整单折扣使用同一分摊结果，项目合计等于应收', () => {
    const lines = [
      { key: 'a', name: '项目 A', category: '治疗', quantity: 1, unitPriceFen: 333, discountPercent: 100 },
      { key: 'b', name: '项目 B', category: '治疗', quantity: 1, unitPriceFen: 333, discountPercent: 100 },
      { key: 'c', name: '项目 C', category: '治疗', quantity: 1, unitPriceFen: 333, discountPercent: 100 },
    ];
    const built = buildReceivableItems(lines, 90 * 95 / 100, { level: 'VIP', discountPercent: 95 });
    expect(built.totalFen).toBe(854);
    expect(built.items.reduce((sum, item) => sum + item.amountFen, 0)).toBe(built.totalFen);
    expect(built.items.every((item) => item.membershipLevel === 'VIP' && item.membershipDiscountPercent === 95)).toBe(true);
  });

  it('从最晚有效或待生效卡的到期次日续费，不缩短有效期', () => {
    const rows = [
      card(),
      card({ id: 'm2', startDate: '2027-01-01', endDate: '2027-12-31', isRenewal: true }),
    ];
    expect(renewalStartDate(rows, '2026-12-14')).toBe('2028-01-01');
    expect(renewalStartDate([card({ endDate: '2026-11-30' })], '2026-12-14')).toBe('2026-12-14');
    expect(renewalStartDate([card({ status: 'CANCELLED' })], '2026-12-14')).toBe('2026-12-14');
  });
});
