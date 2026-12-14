import { describe, expect, it } from 'vitest';
import type { Encounter } from '@/domain/types';
import { getNextAppointment, hasOtherPendingAppointment, isPendingAppointment } from './appointmentStatusService';

function encounter(id: string, patch: Partial<Encounter> = {}): Encounter {
  return {
    id,
    tenantId: 't',
    clinicId: 'c',
    patientId: 'p1',
    dentistId: 'd1',
    scheduledAt: '2026-12-20T02:00:00.000Z',
    durationMinutes: 30,
    visitType: 'FOLLOW_UP',
    status: 'BOOKED',
    createdAt: '2026-12-14T02:00:00.000Z',
    updatedAt: '2026-12-14T02:00:00.000Z',
    syncVersion: 1,
    ...patch,
  };
}

describe('appointmentStatusService', () => {
  it('预约成功后显示为有效预约，取消、到院或删除后失效', () => {
    const booked = encounter('a1');
    expect(isPendingAppointment(booked)).toBe(true);
    expect(getNextAppointment([booked], 'p1', '2026-12-14')?.id).toBe('a1');

    expect(isPendingAppointment(encounter('cancelled', { status: 'CANCELLED' }))).toBe(false);
    expect(isPendingAppointment(encounter('arrived', { status: 'ARRIVED' }))).toBe(false);
    expect(isPendingAppointment(encounter('deleted', { deletedAt: '2026-12-14T03:00:00.000Z' }))).toBe(false);
    expect(getNextAppointment([
      encounter('cancelled', { status: 'CANCELLED' }),
      encounter('arrived', { status: 'ARRIVED' }),
    ], 'p1', '2026-12-14')).toBeUndefined();
  });

  it('今天待到院的预约仍显示，隔天仍未处理的历史预约不再形成标签', () => {
    const today = encounter('today', { scheduledAt: '2026-12-14T01:00:00.000Z' });
    expect(getNextAppointment([today], 'p1', '2026-12-14')?.id).toBe('today');
    expect(getNextAppointment([today], 'p1', '2026-12-15')).toBeUndefined();
  });

  it('当前记录自身是预约，或患者另有有效预约时，今日流程圆点均为已预约', () => {
    const current = encounter('current', { scheduledAt: '2026-12-14T02:00:00.000Z' });
    const next = encounter('next', { scheduledAt: '2026-12-21T02:00:00.000Z' });
    expect(isPendingAppointment(current)).toBe(true);
    expect(hasOtherPendingAppointment([current, next], current, '2026-12-14')).toBe(true);

    const arrivedCurrent = { ...current, status: 'IN_PROGRESS' as const };
    expect(hasOtherPendingAppointment([arrivedCurrent, next], arrivedCurrent, '2026-12-14')).toBe(true);
    const cancelledNext = { ...next, status: 'CANCELLED' as const };
    expect(hasOtherPendingAppointment([arrivedCurrent, cancelledNext], arrivedCurrent, '2026-12-14')).toBe(false);
  });
});
