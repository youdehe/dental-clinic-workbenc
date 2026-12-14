import { db } from '@/data/db';
import type { Encounter } from '@/domain/types';
import { nowIso } from './id';
import { recordAudit } from './audit';
import { BusinessError, ConcurrencyError, queueUpsert, requireActor } from './repository';

export const APPOINTMENT_DRAG_STEP_MINUTES = 15;
export const APPOINTMENT_MIN_DURATION_MINUTES = 15;
export const APPOINTMENT_MAX_DURATION_MINUTES = 480;

export type AppointmentDragMode = 'move' | 'resize-start' | 'resize-end';

export interface DragTimeInput {
  mode: AppointmentDragMode;
  initialStart: number;
  initialDuration: number;
  /** 指针相对拖动起点移动的分钟数，可以是未吸附的小数。 */
  deltaMinutes: number;
  minStart: number;
  maxEnd: number;
}

export interface DragTimeResult {
  start: number;
  end: number;
  durationMinutes: number;
}

export function snapAppointmentMinutes(value: number, minimum = 0, maximum = 24 * 60): number {
  if (!Number.isFinite(value)) return minimum;
  const snapped = Math.round(value / APPOINTMENT_DRAG_STEP_MINUTES) * APPOINTMENT_DRAG_STEP_MINUTES;
  return Math.min(maximum, Math.max(minimum, snapped));
}

/**
 * 计算拖动后的本地日内时间。
 * move：整体平移；resize-start：固定结束时间改开始时间；resize-end：固定开始时间改结束时间。
 */
export function calculateDragTimes(input: DragTimeInput): DragTimeResult {
  const initialDuration = Math.max(
    APPOINTMENT_MIN_DURATION_MINUTES,
    Math.min(APPOINTMENT_MAX_DURATION_MINUTES, Math.round(input.initialDuration)),
  );
  const initialEnd = input.initialStart + initialDuration;
  const minStart = Math.max(0, input.minStart);
  const maxEnd = Math.min(24 * 60, Math.max(input.maxEnd, initialEnd));
  const delta = Number.isFinite(input.deltaMinutes) ? input.deltaMinutes : 0;

  if (input.mode === 'resize-start') {
    const start = snapAppointmentMinutes(
      input.initialStart + delta,
      Math.max(minStart, initialEnd - APPOINTMENT_MAX_DURATION_MINUTES),
      initialEnd - APPOINTMENT_MIN_DURATION_MINUTES,
    );
    return { start, end: initialEnd, durationMinutes: initialEnd - start };
  }

  if (input.mode === 'resize-end') {
    const end = snapAppointmentMinutes(
      initialEnd + delta,
      input.initialStart + APPOINTMENT_MIN_DURATION_MINUTES,
      Math.min(maxEnd, input.initialStart + APPOINTMENT_MAX_DURATION_MINUTES),
    );
    return { start: input.initialStart, end, durationMinutes: end - input.initialStart };
  }

  const duration = Math.min(APPOINTMENT_MAX_DURATION_MINUTES, initialDuration);
  const start = snapAppointmentMinutes(
    input.initialStart + delta,
    minStart,
    maxEnd - duration,
  );
  return { start, end: start + duration, durationMinutes: duration };
}

interface ConflictInput {
  encounters: Encounter[];
  encounterId: string;
  dentistId: string;
  scheduledAt: string;
  durationMinutes: number;
}

/** 同医生、时间真正相交才算冲突；首尾相接、已取消和已删除记录不占用时段。 */
export function findAppointmentConflicts(input: ConflictInput): Encounter[] {
  const start = new Date(input.scheduledAt).getTime();
  if (!Number.isFinite(start)) return [];
  const end = start + input.durationMinutes * 60_000;
  return input.encounters.filter((encounter) => {
    if (encounter.id === input.encounterId) return false;
    if (encounter.deletedAt || encounter.status === 'CANCELLED') return false;
    if (encounter.dentistId !== input.dentistId) return false;
    const otherStart = new Date(encounter.scheduledAt).getTime();
    if (!Number.isFinite(otherStart)) return false;
    const otherEnd = otherStart + Math.max(15, encounter.durationMinutes ?? 30) * 60_000;
    return start < otherEnd && end > otherStart;
  });
}

/** 拖拽只改排期三字段，避免整表保存误清空未展示的病历、状态或收费关联。 */
export async function adjustAppointmentSchedule(input: {
  id: string;
  scheduledAt: string;
  dentistId: string;
  durationMinutes: number;
  expectedUpdatedAt?: string;
}, actorId: string): Promise<Encounter> {
  await requireActor(actorId);
  const before = await db.encounters.get(input.id);
  if (!before || before.deletedAt) throw new BusinessError('ENCOUNTER_NOT_FOUND', '预约不存在或已删除。');
  if (input.expectedUpdatedAt && before.updatedAt !== input.expectedUpdatedAt) {
    throw new ConcurrencyError(before);
  }
  if (!['BOOKED', 'ARRIVED'].includes(before.status)) {
    throw new BusinessError('APPOINTMENT_NOT_ADJUSTABLE', '治疗中、已完成或已取消的预约不能通过拖动改期。');
  }
  if (!Number.isFinite(new Date(input.scheduledAt).getTime())) {
    throw new BusinessError('TIME_REQUIRED', '请选择有效的预约时间。');
  }
  if (!Number.isFinite(input.durationMinutes) || input.durationMinutes < 5 || input.durationMinutes > 480) {
    throw new BusinessError('INVALID_DURATION', '预约时长需在 5–480 分钟之间。');
  }
  const dentist = await db.users.get(input.dentistId);
  if (!dentist || !dentist.active || !['DENTIST', 'ADMIN'].includes(dentist.role)) {
    throw new BusinessError('DENTIST_NOT_FOUND', '请选择有效的接诊医生。');
  }

  const unchanged = before.scheduledAt === input.scheduledAt
    && before.dentistId === input.dentistId
    && (before.durationMinutes ?? 30) === input.durationMinutes;
  if (unchanged) return before;

  const timestamp = nowIso();
  const saved: Encounter = {
    ...before,
    scheduledAt: input.scheduledAt,
    dentistId: input.dentistId,
    durationMinutes: input.durationMinutes,
    updatedAt: timestamp,
    syncVersion: before.syncVersion + 1,
  };

  await db.transaction('rw', db.encounters, db.outbox, db.auditEvents, async () => {
    const current = await db.encounters.get(input.id);
    if (!current || current.deletedAt) throw new BusinessError('ENCOUNTER_NOT_FOUND', '预约不存在或已删除。');
    if (current.updatedAt !== before.updatedAt) throw new ConcurrencyError(current);
    await db.encounters.put(saved);
    await queueUpsert('Encounter', saved);
    await recordAudit({
      actorId,
      action: 'UPDATE',
      entityType: 'Encounter',
      entityId: saved.id,
      summary: `拖动调整预约：${before.scheduledAt} → ${saved.scheduledAt}，医生 ${before.dentistId} → ${saved.dentistId}，时长 ${before.durationMinutes ?? 30} → ${saved.durationMinutes} 分钟`,
      before,
      after: saved,
      metadata: { source: 'APPOINTMENT_DRAG' },
    });
  });
  return saved;
}
