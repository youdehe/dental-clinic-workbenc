import { describe, expect, it } from 'vitest';
import type { DoctorSchedule, Encounter } from '@/domain/types';
import { buildChairUtilization } from './chairUtilizationService';

function localIso(day: string, hour: number, minute = 0) {
  return new Date(2026, 11, Number(day.slice(8, 10)), hour, minute).toISOString();
}

function encounter(id: string, patch: Partial<Encounter> = {}): Encounter {
  return {
    id, patientId: 'p1', dentistId: 'd1', scheduledAt: localIso('2026-12-14', 8),
    durationMinutes: 30, status: 'BOOKED', visitType: 'NEW',
    createdAt: '2026-12-14T00:00:00.000Z', updatedAt: '2026-12-14T00:00:00.000Z',
    ...patch,
  } as Encounter;
}

function schedule(id: string, dentistId: string, periods = [{ start: '08:00', end: '12:00' }]): DoctorSchedule {
  return {
    id, dentistId, workDate: '2026-12-14', status: 'WORK', periods,
    createdAt: '2026-12-14T00:00:00.000Z', updatedAt: '2026-12-14T00:00:00.000Z',
  } as DoctorSchedule;
}

describe('牙椅排班使用率', () => {
  it('合并同医生重叠预约，并按医生排班计算开放和占用分钟', () => {
    const result = buildChairUtilization({
      from: '2026-12-14', to: '2026-12-14', chairCount: 2,
      schedules: [schedule('s1', 'd1'), schedule('s2', 'd2')],
      encounters: [
        encounter('a', { scheduledAt: localIso('2026-12-14', 8), durationMinutes: 60, chair: '1' }),
        encounter('b', { scheduledAt: localIso('2026-12-14', 8, 30), durationMinutes: 60 }),
        encounter('c', { dentistId: 'd2', scheduledAt: localIso('2026-12-14', 10), durationMinutes: 60 }),
        encounter('cancelled', { status: 'CANCELLED', durationMinutes: 120 }),
        encounter('deleted', { deletedAt: '2026-12-14T01:00:00.000Z', durationMinutes: 120 }),
      ],
    });

    // 两名医生各开放 240 分钟；d1 的 60+60 分钟重叠 30 分钟，合并为 90 分钟。
    expect(result.openMinutes).toBe(480);
    expect(result.occupiedMinutes).toBe(150);
    expect(result.bookedMinutes).toBe(150);
    expect(result.uncountedMinutes).toBe(0);
    expect(result.appointmentCount).toBe(3);
    expect(result.chairAssignedCount).toBe(1);
    expect(result.rate).toBe(31.3);
    expect(result.daily).toHaveLength(1);
  });

  it('超过牙椅数量的并行预约只计可用工位，超出部分单独提示', () => {
    const result = buildChairUtilization({
      from: '2026-12-14', to: '2026-12-14', chairCount: 2,
      schedules: [schedule('s1', 'd1'), schedule('s2', 'd2'), schedule('s3', 'd3')],
      encounters: ['d1', 'd2', 'd3'].map((dentistId, index) => encounter(`a${index}`, {
        dentistId, scheduledAt: localIso('2026-12-14', 8), durationMinutes: 60,
      })),
    });

    // 3 名医生排班，但只有 2 张牙椅：每分钟最多计 2 个开放和占用工位。
    expect(result.openMinutes).toBe(480);
    expect(result.occupiedMinutes).toBe(120);
    expect(result.bookedMinutes).toBe(180);
    expect(result.uncountedMinutes).toBe(60);
    expect(result.rate).toBe(25);
  });

  it('没有有效排班时不硬算 0%，排班外预约列为未计入', () => {
    const result = buildChairUtilization({
      from: '2026-12-14', to: '2026-12-14', chairCount: 3,
      schedules: [schedule('rest', 'd1') && { ...schedule('rest', 'd1'), status: 'REST', periods: [] }],
      encounters: [encounter('extra', { durationMinutes: 45 })],
    });

    expect(result.openMinutes).toBe(0);
    expect(result.occupiedMinutes).toBe(0);
    expect(result.bookedMinutes).toBe(45);
    expect(result.uncountedMinutes).toBe(45);
    expect(result.rate).toBeNull();
    expect(result.scheduledDays).toBe(0);
    expect(result.appointmentDays).toBe(1);
  });

  it('牙椅数缺失时按出诊医生数计算并明确标记，非法区间返回空序列', () => {
    const result = buildChairUtilization({
      from: '2026-12-14', to: '2026-12-14',
      schedules: [schedule('s1', 'd1')],
      encounters: [encounter('a', { durationMinutes: 120 })],
    });
    expect(result.missingChairCount).toBe(true);
    expect(result.rate).toBe(50);

    const invalid = buildChairUtilization({
      from: '2026-12-15', to: '2026-12-14', encounters: [], schedules: [],
    });
    expect(invalid.daily).toEqual([]);
    expect(invalid.rate).toBeNull();
  });

  it('按预约本地日期归日，而不是按 UTC 日期', () => {
    const result = buildChairUtilization({
      from: '2026-12-14', to: '2026-12-14', chairCount: 1,
      schedules: [schedule('s1', 'd1')],
      encounters: [encounter('early', { scheduledAt: localIso('2026-12-14', 8), durationMinutes: 30 })],
    });
    expect(result.appointmentCount).toBe(1);
    expect(result.daily[0].appointmentCount).toBe(1);
  });
});
