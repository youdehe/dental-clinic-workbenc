import type { DoctorSchedule, Encounter } from '@/domain/types';
import { dateKeyLocal } from './id';

/**
 * 牙椅使用率先采用“排班工位”口径：
 * - 每名出诊医生同一时段最多计一个开放工位，牙椅数量是同时开放上限；
 * - 同一医生的重叠预约合并计时，取消、软删除记录不计；
 * - 使用率 = 预约占用工位分钟 ÷ 可开放工位分钟。
 * 这不是按具体牙椅、患者实际到离店时间计算的真实椅位周转。
 */

export interface ChairUtilizationDay {
  date: string;
  label: string;
  openMinutes: number;
  occupiedMinutes: number;
  /** 各医生预约时长去重后的总计，包含排班外和超出工位上限的部分。 */
  bookedMinutes: number;
  /** bookedMinutes 中因无开放工位或超出同时段上限而未计入占用率的部分。 */
  uncountedMinutes: number;
  appointmentCount: number;
  chairAssignedCount: number;
  rate: number | null;
}

export interface ChairUtilizationSummary {
  from: string;
  to: string;
  chairCount?: number;
  missingChairCount: boolean;
  openMinutes: number;
  occupiedMinutes: number;
  bookedMinutes: number;
  uncountedMinutes: number;
  appointmentCount: number;
  chairAssignedCount: number;
  scheduledDays: number;
  appointmentDays: number;
  rate: number | null;
  daily: ChairUtilizationDay[];
}

interface MinuteInterval {
  start: number;
  end: number;
}

const DAY_MINUTES = 24 * 60;
const DEFAULT_APPOINTMENT_MINUTES = 30;

function parseDateKey(value: string): Date | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const [year, month, day] = value.split('-').map(Number);
  const date = new Date(year, month - 1, day, 12, 0, 0, 0);
  if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day) return null;
  return date;
}

function enumerateDates(from: string, to: string): string[] {
  const start = parseDateKey(from);
  const end = parseDateKey(to);
  if (!start || !end || start.getTime() > end.getTime()) return [];
  const result: string[] = [];
  const cursor = new Date(start);
  while (cursor.getTime() <= end.getTime() && result.length <= 3660) {
    result.push(dateKeyLocal(cursor));
    cursor.setDate(cursor.getDate() + 1);
  }
  return result;
}

function timeMinutes(value: string): number | null {
  const match = /^(\d{2}):(\d{2})$/.exec(value);
  if (!match) return null;
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59) return null;
  return hour * 60 + minute;
}

/** 合并同一医生的重叠/相邻时段，防止重复计算排班或预约。 */
function mergeIntervals(intervals: MinuteInterval[]): MinuteInterval[] {
  const sorted = intervals
    .filter((item) => item.end > item.start)
    .sort((left, right) => left.start - right.start || left.end - right.end);
  const merged: MinuteInterval[] = [];
  sorted.forEach((interval) => {
    const previous = merged[merged.length - 1];
    if (previous && interval.start <= previous.end) {
      previous.end = Math.max(previous.end, interval.end);
    } else {
      merged.push({ ...interval });
    }
  });
  return merged;
}

function appointmentInterval(encounter: Encounter, date: string): MinuteInterval | null {
  const startDate = new Date(encounter.scheduledAt);
  if (Number.isNaN(startDate.getTime()) || dateKeyLocal(startDate) !== date) return null;
  const start = startDate.getHours() * 60 + startDate.getMinutes();
  const rawDuration = encounter.durationMinutes ?? DEFAULT_APPOINTMENT_MINUTES;
  if (!Number.isFinite(rawDuration) || rawDuration <= 0) return null;
  // 跨午夜部分不记入预约开始日；通常口腔预约不会跨日，避免异常长时段污染指标。
  const end = Math.min(DAY_MINUTES, start + Math.round(Math.min(rawDuration, DAY_MINUTES)));
  return end > start ? { start, end } : null;
}

function roundRate(occupied: number, open: number): number | null {
  if (open <= 0) return null;
  return Math.round((occupied / open) * 1000) / 10;
}

export function buildChairUtilization(params: {
  from: string;
  to: string;
  chairCount?: number;
  encounters: Encounter[];
  schedules: DoctorSchedule[];
}): ChairUtilizationSummary {
  const { from, to, encounters, schedules } = params;
  const validChairCount = Number.isInteger(params.chairCount) && Number(params.chairCount) >= 1
    ? Math.min(100, Number(params.chairCount))
    : undefined;
  const dates = enumerateDates(from, to);

  const schedulesByDate = new Map<string, DoctorSchedule[]>();
  schedules.forEach((schedule) => {
    if (schedule.deletedAt || schedule.status !== 'WORK') return;
    if (!dates.includes(schedule.workDate)) return;
    const rows = schedulesByDate.get(schedule.workDate) ?? [];
    rows.push(schedule);
    schedulesByDate.set(schedule.workDate, rows);
  });

  const appointmentsByDate = new Map<string, Encounter[]>();
  encounters.forEach((encounter) => {
    if (encounter.deletedAt || encounter.status === 'CANCELLED') return;
    const date = dateKeyLocal(encounter.scheduledAt);
    if (!dates.includes(date)) return;
    const rows = appointmentsByDate.get(date) ?? [];
    rows.push(encounter);
    appointmentsByDate.set(date, rows);
  });

  const daily = dates.map((date): ChairUtilizationDay => {
    const openDelta = new Int32Array(DAY_MINUTES + 1);
    const busyDelta = new Int32Array(DAY_MINUTES + 1);

    // 先按医生合并排班，重复导入同一医生同一天的记录也不会重复放大产能。
    const scheduleIntervalsByDentist = new Map<string, MinuteInterval[]>();
    (schedulesByDate.get(date) ?? []).forEach((schedule) => {
      const intervals = scheduleIntervalsByDentist.get(schedule.dentistId) ?? [];
      schedule.periods.forEach((period) => {
        const start = timeMinutes(period.start);
        const end = timeMinutes(period.end);
        if (start === null || end === null || end <= start) return;
        intervals.push({ start, end });
      });
      scheduleIntervalsByDentist.set(schedule.dentistId, intervals);
    });
    scheduleIntervalsByDentist.forEach((intervals) => {
      mergeIntervals(intervals).forEach(({ start, end }) => {
        openDelta[start] += 1;
        openDelta[end] -= 1;
      });
    });

    // 同一医生的重叠预约只占用一个工位；不同医生的预约才计为并行占用。
    const appointmentIntervalsByDentist = new Map<string, MinuteInterval[]>();
    const dayEncounters = appointmentsByDate.get(date) ?? [];
    let appointmentCount = 0;
    let chairAssignedCount = 0;
    dayEncounters.forEach((encounter) => {
      const interval = appointmentInterval(encounter, date);
      if (!interval) return;
      appointmentCount += 1;
      if (encounter.chair?.trim()) chairAssignedCount += 1;
      const intervals = appointmentIntervalsByDentist.get(encounter.dentistId) ?? [];
      intervals.push(interval);
      appointmentIntervalsByDentist.set(encounter.dentistId, intervals);
    });
    let bookedMinutes = 0;
    appointmentIntervalsByDentist.forEach((intervals) => {
      mergeIntervals(intervals).forEach(({ start, end }) => {
        bookedMinutes += end - start;
        busyDelta[start] += 1;
        busyDelta[end] -= 1;
      });
    });

    let openDentists = 0;
    let busyDentists = 0;
    let openMinutes = 0;
    let occupiedMinutes = 0;
    for (let minute = 0; minute < DAY_MINUTES; minute += 1) {
      openDentists += openDelta[minute];
      busyDentists += busyDelta[minute];
      const availableChairs = validChairCount === undefined
        ? openDentists
        : Math.min(openDentists, validChairCount);
      openMinutes += availableChairs;
      occupiedMinutes += Math.min(busyDentists, availableChairs);
    }

    return {
      date,
      label: date.slice(5),
      openMinutes,
      occupiedMinutes,
      bookedMinutes,
      uncountedMinutes: Math.max(0, bookedMinutes - occupiedMinutes),
      appointmentCount,
      chairAssignedCount,
      rate: roundRate(occupiedMinutes, openMinutes),
    };
  });

  const totals = daily.reduce((sum, day) => ({
    openMinutes: sum.openMinutes + day.openMinutes,
    occupiedMinutes: sum.occupiedMinutes + day.occupiedMinutes,
    bookedMinutes: sum.bookedMinutes + day.bookedMinutes,
    uncountedMinutes: sum.uncountedMinutes + day.uncountedMinutes,
    appointmentCount: sum.appointmentCount + day.appointmentCount,
    chairAssignedCount: sum.chairAssignedCount + day.chairAssignedCount,
    scheduledDays: sum.scheduledDays + (day.openMinutes > 0 ? 1 : 0),
    appointmentDays: sum.appointmentDays + (day.appointmentCount > 0 ? 1 : 0),
  }), {
    openMinutes: 0, occupiedMinutes: 0, bookedMinutes: 0, uncountedMinutes: 0,
    appointmentCount: 0, chairAssignedCount: 0, scheduledDays: 0, appointmentDays: 0,
  });

  return {
    from,
    to,
    chairCount: validChairCount,
    missingChairCount: validChairCount === undefined,
    ...totals,
    rate: roundRate(totals.occupiedMinutes, totals.openMinutes),
    daily,
  };
}
