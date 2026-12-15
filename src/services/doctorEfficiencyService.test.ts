import { describe, expect, it } from 'vitest';
import type { DoctorSchedule, Encounter, User } from '@/domain/types';
import { buildDoctorEfficiencyRows } from './doctorEfficiencyService';
import type { FinancePerformanceRow } from './financePerformanceService';

function localIso(day: string, hour: number) {
  return new Date(2026, 11, Number(day.slice(8, 10)), hour, 0).toISOString();
}

function encounter(id: string, patch: Partial<Encounter> = {}): Encounter {
  return {
    id, patientId: 'p1', dentistId: 'd1', scheduledAt: localIso('2026-12-14', 9),
    durationMinutes: 60, status: 'COMPLETED', visitType: 'FOLLOW_UP',
    createdAt: '2026-12-14T00:00:00', updatedAt: '2026-12-14T00:00:00',
    ...patch,
  } as Encounter;
}

const user = {
  id: 'd1', name: '林医生', role: 'DENTIST', title: '主治医师', active: true,
} as User;

const schedule = {
  id: 's1', dentistId: 'd1', workDate: '2026-12-14', status: 'WORK',
  periods: [{ start: '08:00', end: '12:00' }],
} as DoctorSchedule;

const financeRow = {
  userId: 'd1', receivableFen: 10_000, receivedFen: 6_000, outstandingFen: 4_000,
} as FinancePerformanceRow;

describe('医生区间效率', () => {
  it('汇总所选区间预约与财务，并按医生排班计算去重工时', () => {
    const rows = buildDoctorEfficiencyRows({
      users: [user],
      schedules: [schedule],
      financeRows: [financeRow],
      from: '2026-12-14', to: '2026-12-14',
      encounters: [
        encounter('a', { visitType: 'NEW' }),
        encounter('b', { scheduledAt: localIso('2026-12-14', 9, ), durationMinutes: 30, status: 'BOOKED' }),
        encounter('cancelled', { status: 'CANCELLED' }),
        encounter('outside', { scheduledAt: localIso('2026-12-13', 9) }),
      ],
    });

    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      scheduledCount: 2, completedCount: 1, newCount: 1, followUpCount: 1,
      openMinutes: 240, occupiedMinutes: 60, utilization: 25,
      receivableFen: 10_000, receivedFen: 6_000, outstandingFen: 4_000,
    });
  });

  it('无排班时利用率为 null；已停用但有预约的医生仍保留真实归属', () => {
    const rows = buildDoctorEfficiencyRows({
      users: [{ ...user, active: false }],
      schedules: [],
      financeRows: [],
      from: '2026-12-14', to: '2026-12-14',
      encounters: [encounter('a')],
    });

    expect(rows[0]).toMatchObject({ userName: '林医生', openMinutes: 0, utilization: null, scheduledCount: 1 });
  });
});
