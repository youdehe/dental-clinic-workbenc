import { db } from '@/data/db';
import type { DoctorSchedule } from '@/domain/types';
import { nowIso } from './id';
import { recordAudit } from './audit';
import { baseFields, BusinessError, queueUpsert, requireActor } from './repository';

export interface SchedulePeriod {
  start: string;
  end: string;
}

export function dateKeyOf(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function parseDateKey(value: string): Date {
  const [year, month, day] = value.split('-').map(Number);
  return new Date(year, month - 1, day, 12, 0, 0, 0);
}

export function addDays(value: string, amount: number): string {
  const date = parseDateKey(value);
  date.setDate(date.getDate() + amount);
  return dateKeyOf(date);
}

/** 周一作为一周的第一天。 */
export function startOfWeek(value: string): string {
  const date = parseDateKey(value);
  return addDays(value, -((date.getDay() + 6) % 7));
}

export function minutesOfTime(value: string): number {
  const match = /^(\d{2}):(\d{2})$/.exec(value);
  if (!match) return Number.NaN;
  return Number(match[1]) * 60 + Number(match[2]);
}

export function normalizePeriods(periods: SchedulePeriod[]): SchedulePeriod[] {
  return periods
    .map((period) => ({ start: period.start, end: period.end }))
    .filter((period) => period.start && period.end)
    .sort((a, b) => minutesOfTime(a.start) - minutesOfTime(b.start));
}

export async function saveDoctorSchedule(input: {
  id?: string;
  dentistId: string;
  workDate: string;
  status: DoctorSchedule['status'];
  periods: SchedulePeriod[];
  note?: string;
}, actorId: string): Promise<DoctorSchedule> {
  await requireActor(actorId);
  const dentist = await db.users.get(input.dentistId);
  if (!dentist || !dentist.active || !['DENTIST', 'ADMIN'].includes(dentist.role)) {
    throw new BusinessError('DENTIST_NOT_FOUND', '请选择有效的接诊医生。');
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.workDate) || Number.isNaN(parseDateKey(input.workDate).getTime())) {
    throw new BusinessError('SCHEDULE_DATE_REQUIRED', '请选择排班日期。');
  }

  let periods: SchedulePeriod[] = [];
  if (input.status === 'WORK') {
    if (!input.periods.length) throw new BusinessError('SCHEDULE_PERIOD_REQUIRED', '出诊排班至少需要一个时段，或将当天设为休息。');
    periods = normalizePeriods(input.periods);
    for (const period of periods) {
      const start = minutesOfTime(period.start);
      const end = minutesOfTime(period.end);
      if (!Number.isFinite(start) || !Number.isFinite(end) || start >= end) {
        throw new BusinessError('INVALID_SCHEDULE_PERIOD', '排班时段的开始时间必须早于结束时间。');
      }
    }
    for (let index = 1; index < periods.length; index += 1) {
      if (minutesOfTime(periods[index].start) <= minutesOfTime(periods[index - 1].end)) {
        throw new BusinessError('SCHEDULE_PERIOD_OVERLAP', '排班时段不能重叠，请合并或调整时间。');
      }
    }
  }

  const duplicate = await db.doctorSchedules
    .where('[dentistId+workDate]').equals([input.dentistId, input.workDate])
    .and((item) => !item.deletedAt && item.id !== input.id)
    .first();
  if (duplicate) throw new BusinessError('SCHEDULE_EXISTS', '该医生当天已有排班，请直接点击对应日期编辑。');

  const timestamp = nowIso();
  let saved: DoctorSchedule;
  if (input.id) {
    const before = await db.doctorSchedules.get(input.id);
    if (!before || before.deletedAt) throw new BusinessError('SCHEDULE_NOT_FOUND', '排班记录不存在或已删除。');
    saved = {
      ...before, dentistId: input.dentistId, workDate: input.workDate,
      status: input.status, periods, note: input.note?.trim() || undefined,
      updatedAt: timestamp, syncVersion: before.syncVersion + 1,
    };
  } else {
    saved = {
      ...baseFields(), dentistId: input.dentistId, workDate: input.workDate,
      status: input.status, periods, note: input.note?.trim() || undefined,
    };
  }
  await db.doctorSchedules.put(saved);
  await queueUpsert('DoctorSchedule', saved);
  await recordAudit({
    actorId,
    action: input.id ? 'UPDATE' : 'CREATE',
    entityType: 'DoctorSchedule',
    entityId: saved.id,
    summary: `${input.id ? '更新' : '新增'}医生排班：${input.workDate} ${input.status === 'REST' ? '休息' : saved.periods.map((period) => `${period.start}-${period.end}`).join('、')}`,
  });
  return saved;
}

export async function deleteDoctorSchedule(id: string, actorId: string): Promise<void> {
  await requireActor(actorId);
  const schedule = await db.doctorSchedules.get(id);
  if (!schedule || schedule.deletedAt) return;
  const timestamp = nowIso();
  const updated = { ...schedule, deletedAt: timestamp, updatedAt: timestamp, syncVersion: schedule.syncVersion + 1 };
  await db.doctorSchedules.put(updated);
  await queueUpsert('DoctorSchedule', updated);
  await recordAudit({ actorId, action: 'DELETE', entityType: 'DoctorSchedule', entityId: id, summary: `删除医生排班：${schedule.workDate}`, before: schedule, after: updated });
}

export type ScheduleHintCode = 'AVAILABLE' | 'OUTSIDE' | 'REST' | 'NO_SCHEDULE';

export interface ScheduleHint {
  code: ScheduleHintCode;
  title: string;
  detail: string;
}

/** 只生成提示，不做保存拦截：休息日仍允许急诊、加号和临时预约。 */
export function getScheduleHint(
  schedule: DoctorSchedule | undefined,
  scheduledAt: string,
  durationMinutes = 30,
): ScheduleHint | null {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(scheduledAt)) return null;
  const time = scheduledAt.slice(11, 16);
  const start = minutesOfTime(time);
  const duration = Number.isFinite(durationMinutes) ? durationMinutes : 30;
  const end = start + duration;
  if (!schedule) {
    return { code: 'NO_SCHEDULE', title: '当日尚未设置排班', detail: '不影响本次预约，保存后仍可继续。' };
  }
  if (schedule.status === 'REST') {
    return {
      code: 'REST',
      title: '医生当日休息',
      detail: `${schedule.note ? `${schedule.note}；` : ''}如为急诊或临时加号，仍可继续预约。`,
    };
  }
  const periodText = schedule.periods.map((period) => `${period.start}–${period.end}`).join('、');
  const covers = schedule.periods.some((period) => start >= minutesOfTime(period.start) && end <= minutesOfTime(period.end));
  if (covers) {
    return { code: 'AVAILABLE', title: '预约时间在排班时段内', detail: `出诊时间 ${periodText}` };
  }
  return {
    code: 'OUTSIDE',
    title: '预约时间不在排班时段内',
    detail: `当日出诊 ${periodText}；可继续预约，必要时请与医生确认。`,
  };
}
