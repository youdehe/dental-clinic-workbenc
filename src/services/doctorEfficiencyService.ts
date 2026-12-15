import type { Encounter, DoctorSchedule, User } from '@/domain/types';
import { buildChairUtilization } from './chairUtilizationService';
import type { FinancePerformanceRow } from './financePerformanceService';

export interface DoctorEfficiencyRow {
  userId: string;
  userName: string;
  title: string;
  scheduledCount: number;
  completedCount: number;
  newCount: number;
  followUpCount: number;
  openMinutes: number;
  occupiedMinutes: number;
  bookedMinutes: number;
  utilization: number | null;
  receivableFen: number;
  receivedFen: number;
  outstandingFen: number;
}

function inRange(value: string | undefined, from: string, to: string): boolean {
  return !!value && value.slice(0, 10) >= from && value.slice(0, 10) <= to;
}

/**
 * 医生区间效率：预约与排班按 scheduledAt/workDate，财务数据复用收费绩效的项目归属。
 * 不把完成人次、收款或利用率转换成绩效分数；不同专科的项目时长和收费结构不可直接横向排名。
 */
export function buildDoctorEfficiencyRows(params: {
  users: User[];
  encounters: Encounter[];
  schedules: DoctorSchedule[];
  financeRows: FinancePerformanceRow[];
  from: string;
  to: string;
}): DoctorEfficiencyRow[] {
  const { users, encounters, schedules, financeRows, from, to } = params;
  const userMap = new Map(users.map((user) => [user.id, user]));
  const financeMap = new Map(financeRows.map((row) => [row.userId, row]));
  const doctorIds = new Set<string>();
  users.filter((user) => user.active && user.role === 'DENTIST' && !user.deletedAt).forEach((user) => doctorIds.add(user.id));
  encounters.forEach((item) => { if (item.dentistId) doctorIds.add(item.dentistId); });
  schedules.forEach((item) => { if (item.dentistId) doctorIds.add(item.dentistId); });

  return [...doctorIds].map((userId) => {
    const user = userMap.get(userId);
    const doctorEncounters = encounters.filter((item) => item.dentistId === userId);
    const scoped = doctorEncounters.filter((item) => !item.deletedAt && inRange(item.scheduledAt, from, to));
    const valid = scoped.filter((item) => item.status !== 'CANCELLED');
    const chair = buildChairUtilization({
      from, to, chairCount: 1,
      encounters: doctorEncounters,
      schedules: schedules.filter((item) => item.dentistId === userId),
    });
    const finance = financeMap.get(userId);
    return {
      userId,
      userName: user?.name ?? '未归属医生',
      title: user?.title ?? '预约或排班中存在已停用/未知医生',
      scheduledCount: valid.length,
      completedCount: valid.filter((item) => item.status === 'COMPLETED').length,
      newCount: valid.filter((item) => item.visitType === 'NEW').length,
      followUpCount: valid.filter((item) => item.visitType === 'FOLLOW_UP').length,
      openMinutes: chair.openMinutes,
      occupiedMinutes: chair.occupiedMinutes,
      bookedMinutes: chair.bookedMinutes,
      utilization: chair.rate,
      receivableFen: finance?.receivableFen ?? 0,
      receivedFen: finance?.receivedFen ?? 0,
      outstandingFen: finance?.outstandingFen ?? 0,
    };
  }).sort((left, right) => (
    right.completedCount - left.completedCount
    || right.receivableFen - left.receivableFen
    || left.userName.localeCompare(right.userName, 'zh-CN')
  ));
}
