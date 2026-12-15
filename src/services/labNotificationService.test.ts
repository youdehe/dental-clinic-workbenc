import { describe, expect, it } from 'vitest';
import type { LabFactory, LabOrder } from '@/domain/types';
import { buildLabProgressNotices, filterUnreadLabNotices, labProgressNoticeKind, nextReadStateAfterOpening } from './labNotificationService';

const baseTime = '2026-12-01T08:00:00.000Z';
const factory: LabFactory = {
  id: 'f1', name: '测试加工厂', phone: '13800138000', active: true,
  tenantId: 't', clinicId: 'c', createdAt: baseTime, updatedAt: baseTime, syncVersion: 1,
};

function order(patch: Partial<LabOrder> = {}): LabOrder {
  return {
    id: 'o1', orderNo: 'LAB-001', tenantId: 't', clinicId: 'c', createdAt: baseTime, updatedAt: baseTime, syncVersion: 1,
    labName: '测试加工厂', category: '固定修复', itemName: '全瓷冠', quantity: 1,
    status: 'IN_PRODUCTION', expectedAt: '2026-12-16', ...patch,
  };
}

describe('加工进展通知', () => {
  it('逾期、今天和未来三天到期且未收到时提醒，并带工厂电话', () => {
    const notices = buildLabProgressNotices([
      order({ id: 'overdue', expectedAt: '2026-12-14' }),
      order({ id: 'today', expectedAt: '2026-12-15' }),
      order({ id: 'soon', expectedAt: '2026-12-18' }),
      order({ id: 'later', expectedAt: '2026-12-19' }),
      order({ id: 'no-date', expectedAt: undefined }),
    ], [factory], [], '2026-12-15');
    expect(notices.map((notice) => notice.orderId)).toEqual(['overdue', 'today', 'soon']);
    expect(notices[0]).toMatchObject({ kind: 'OVERDUE', severity: 'red', factoryPhone: '13800138000' });
    expect(notices[1].title).toContain('今天到期');
    expect(notices[2].title).toContain('3 天');
    expect(labProgressNoticeKind(order({ expectedAt: '2026-12-19' }), '2026-12-15')).toBeUndefined();
    expect(labProgressNoticeKind(order({ expectedAt: '2026-12-14' }), '2026-12-15')).toBe('OVERDUE');
    expect(labProgressNoticeKind(order({ status: 'READY_FOR_TRY_IN' }), '2026-12-15')).toBe('TRY_IN');
    const [fallback] = buildLabProgressNotices([order({ labContact: '王师傅（微信）' })], [factory], [], '2026-12-15');
    expect(fallback.factoryPhone).toBe('13800138000');
  });

  it('已完成、已取消和已收到待试戴不会继续按交期催工厂', () => {
    const notices = buildLabProgressNotices([
      order({ id: 'done', status: 'COMPLETED', completedAt: baseTime }),
      order({ id: 'cancelled', status: 'CANCELLED' }),
      order({ id: 'tryin', patientId: 'p1', status: 'READY_FOR_TRY_IN', receivedAt: baseTime }),
      order({ id: 'received-progress', status: 'IN_PRODUCTION', receivedAt: baseTime }),
    ], [factory], [{ id: 'p1', name: '张患者' }], '2026-12-15');
    expect(notices).toHaveLength(2);
    expect(notices.map((notice) => notice.orderId)).toEqual(['tryin', 'received-progress']);
    expect(notices.every((notice) => notice.kind === 'TRY_IN' && notice.severity === 'purple')).toBe(true);
    expect(notices[0].detail).toContain('张患者');
  });

  it('今日已读不计未读，次日重新提醒；全部已读不删除待办本身', () => {
    const notices = buildLabProgressNotices([order()], [factory], [], '2026-12-15');
    const read = nextReadStateAfterOpening(notices, {}, '2026-12-15');
    expect(filterUnreadLabNotices(notices, read, '2026-12-15')).toHaveLength(0);
    expect(notices).toHaveLength(1);
    expect(filterUnreadLabNotices(notices, read, '2026-12-16')).toHaveLength(1);
  });
});
