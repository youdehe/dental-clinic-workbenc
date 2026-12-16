import type { Encounter } from '@/domain/types';
import { dateKeyLocal, todayLocal } from './id';

/**
 * 尚未到院、未取消的预约。
 * 已到院 / 接诊中 / 已完成属于当前或历史就诊，不再作为“下次预约”。
 */
export function isPendingAppointment(encounter: Encounter): boolean {
  return !encounter.deletedAt && encounter.status === 'BOOKED';
}

export interface AppointmentStatusSummary {
  /** 原预约总笔数，包含取消，不包含软删除。 */
  total: number;
  /** 有效预约，排除取消；不等于实际到院或完成。 */
  valid: number;
  arrived: number;
  completed: number;
  cancelled: number;
}

/** 同一日期筛选下的预约状态统计；统一患者页与看板口径。 */
export function summarizeAppointmentStatuses(encounters: Encounter[]): AppointmentStatusSummary {
  const summary: AppointmentStatusSummary = { total: 0, valid: 0, arrived: 0, completed: 0, cancelled: 0 };
  for (const encounter of encounters) {
    if (encounter.deletedAt) continue;
    summary.total += 1;
    if (encounter.status === 'CANCELLED') {
      summary.cancelled += 1;
      continue;
    }
    summary.valid += 1;
    if (['ARRIVED', 'IN_PROGRESS', 'COMPLETED'].includes(encounter.status)) summary.arrived += 1;
    if (encounter.status === 'COMPLETED') summary.completed += 1;
  }
  return summary;
}

/**
 * 患者的有效未来预约；用于患者“预约”标签和下次预约时间。
 * 已过期但尚未处理的预约不在此列，避免标签在预约日期过后长期残留。
 */
export function getNextAppointment(
  encounters: Encounter[],
  patientId: string,
  today: string = todayLocal(),
): Encounter | undefined {
  return encounters
    .filter((encounter) => {
      if (encounter.patientId !== patientId || !isPendingAppointment(encounter)) return false;
      const scheduledAt = new Date(encounter.scheduledAt).getTime();
      return Number.isFinite(scheduledAt) && dateKeyLocal(new Date(scheduledAt)) >= today;
    })
    .sort((a, b) => a.scheduledAt.localeCompare(b.scheduledAt))[0];
}

/**
 * 今日就诊行的预约状态：只要该患者还有其他待就诊预约，当前行就显示已预约。
 * 不要求新预约晚于当前就诊，避免同一天较早的下次预约被漏判。
 */
export function hasOtherPendingAppointment(
  encounters: Encounter[],
  encounter: Encounter,
  today: string = todayLocal(),
): boolean {
  return encounters.some((next) => {
    if (next.id === encounter.id || next.patientId !== encounter.patientId || !isPendingAppointment(next)) return false;
    const scheduledAt = new Date(next.scheduledAt).getTime();
    return Number.isFinite(scheduledAt) && dateKeyLocal(new Date(scheduledAt)) >= today;
  });
}
