import { db } from '@/data/db';
import type { FollowUp, FollowUpContactMethod, FollowUpOutcome } from '@/domain/types';
import { nowIso } from './id';
import { recordAudit } from './audit';
import { baseFields, BusinessError, queueUpsert, requireActor } from './repository';
import { getFollowUpTypeSettings, resolveFollowUpTemplate } from './followUpTypeService';

export async function saveFollowUp(input: {
  id?: string;
  patientId: string;
  encounterId?: string;
  examId?: string;
  type: FollowUp['type'];
  typeId?: string;
  projectId?: string;
  contentId?: string;
  dueDate: string;
  assigneeId?: string;
  note?: string;
}, actorId: string): Promise<FollowUp> {
  await requireActor(actorId);
  if (!input.dueDate) throw new BusinessError('DUE_DATE_REQUIRED', '请选择计划复查日期。');
  const patient = await db.patients.get(input.patientId);
  if (!patient) throw new BusinessError('PATIENT_NOT_FOUND', '患者不存在。');
  const settings = await getFollowUpTypeSettings();
  const timestamp = nowIso();
  const {
    id: inputId, type: _type, typeId: _typeId, projectId: _projectId, contentId: _contentId, ...fields
  } = input;
  let saved: FollowUp;
  if (inputId) {
    const before = await db.followUps.get(inputId);
    if (!before) throw new BusinessError('FOLLOW_UP_NOT_FOUND', '随访任务不存在。');
    if (before.status === 'DONE') throw new BusinessError('FOLLOW_UP_DONE', '已完成随访不能改写计划；如需再次随访请新建任务。');
    const template = resolveFollowUpTemplate(settings, input, before);
    saved = {
      ...before, ...fields, ...template,
      id: before.id, updatedAt: timestamp, syncVersion: before.syncVersion + 1,
    };
  } else {
    const template = resolveFollowUpTemplate(settings, input);
    saved = { ...baseFields(), ...fields, ...template, status: 'PENDING' };
  }
  await db.followUps.put(saved);
  await queueUpsert('FollowUp', saved);
  await recordAudit({ actorId, action: inputId ? 'UPDATE' : 'CREATE', entityType: 'FollowUp', entityId: saved.id, summary: `${inputId ? '更新' : '新建'} ${patient.name} 的随访计划：${saved.dueDate}` });
  return saved;
}

export interface CompleteFollowUpOptions {
  nextDueDate?: string;
  completedAt?: string;
  completedById?: string;
  contactMethod?: FollowUpContactMethod;
  outcome?: FollowUpOutcome;
}

export async function completeFollowUp(
  id: string,
  result: string,
  actorId: string,
  options: CompleteFollowUpOptions | string = {},
  legacyCompletedAt?: string,
  legacyCompletedById?: string,
): Promise<void> {
  // 旧入口只传下次日期及实际回访信息；归类字段缺失时明确记为“其他”，避免历史调用直接失效。
  const hasLegacyExecutionFields = legacyCompletedAt !== undefined || legacyCompletedById !== undefined;
  const normalizedOptions: CompleteFollowUpOptions = typeof options === 'string'
    ? {
      nextDueDate: options,
      completedAt: legacyCompletedAt,
      completedById: legacyCompletedById,
      contactMethod: 'OTHER',
      outcome: 'OTHER',
    }
    : {
      ...options,
      completedAt: options.completedAt ?? legacyCompletedAt,
      completedById: options.completedById ?? legacyCompletedById,
      contactMethod: options.contactMethod ?? (hasLegacyExecutionFields ? 'OTHER' : undefined),
      outcome: options.outcome ?? (hasLegacyExecutionFields ? 'OTHER' : undefined),
    };
  const { nextDueDate, completedAt, completedById, contactMethod, outcome } = normalizedOptions;
  await requireActor(actorId);
  if (!result.trim()) throw new BusinessError('RESULT_REQUIRED', '请记录本次回访结果，不能只点击完成。');
  if (result.trim().length > 500) throw new BusinessError('RESULT_TOO_LONG', '回访结果不能超过 500 字。');
  if (!contactMethod) throw new BusinessError('CONTACT_METHOD_REQUIRED', '请选择沟通方式。');
  if (!outcome) throw new BusinessError('OUTCOME_REQUIRED', '请选择回访状态。');
  const followUp = await db.followUps.get(id);
  if (!followUp || followUp.deletedAt) throw new BusinessError('FOLLOW_UP_NOT_FOUND', '回访任务不存在。');
  if (followUp.status === 'DONE') throw new BusinessError('ALREADY_DONE', '该任务已完成。');
  if (followUp.status === 'CANCELLED') throw new BusinessError('FOLLOW_UP_CANCELLED', '该任务已取消，不能记录执行结果；如需继续跟进请新建任务。');
  if (!['PENDING', 'OVERDUE'].includes(followUp.status)) throw new BusinessError('FOLLOW_UP_NOT_PENDING', '只有待回访任务可以记录执行结果。');
  const timestamp = nowIso();
  const actualTime = completedAt ? normalizeLocalDateTime(completedAt) : timestamp;
  const updated: FollowUp = {
    ...followUp, status: 'DONE', result: result.trim(), completedAt: actualTime,
    completedById: completedById || actorId,
    contactMethod: contactMethod ?? followUp.contactMethod,
    outcome: outcome ?? followUp.outcome,
    updatedAt: timestamp, syncVersion: followUp.syncVersion + 1,
  };
  await db.followUps.put(updated);
  await queueUpsert('FollowUp', updated);
  if (nextDueDate) {
    await saveFollowUp({
      patientId: followUp.patientId, encounterId: followUp.encounterId, examId: followUp.examId,
      type: followUp.type, dueDate: nextDueDate, assigneeId: followUp.assigneeId,
      note: `上次随访后续计划：${result.trim()}`,
    }, actorId);
  }
  await recordAudit({ actorId, action: 'UPDATE', entityType: 'FollowUp', entityId: id, summary: `完成随访：${result}`, before: followUp, after: updated });
}

export async function rescheduleFollowUp(id: string, dueDate: string, reason: string, actorId: string): Promise<void> {
  await requireActor(actorId);
  if (!dueDate || Number.isNaN(new Date(dueDate).getTime())) throw new BusinessError('DUE_DATE_REQUIRED', '请选择新的计划回访时间。');
  if (!reason.trim()) throw new BusinessError('RESCHEDULE_REASON_REQUIRED', '请填写改期原因，便于后续核对。');
  const before = await db.followUps.get(id);
  if (!before || before.deletedAt) throw new BusinessError('FOLLOW_UP_NOT_FOUND', '回访任务不存在。');
  if (!['PENDING', 'OVERDUE'].includes(before.status)) throw new BusinessError('FOLLOW_UP_NOT_PENDING', '只有待回访任务可以改期。');
  const timestamp = nowIso();
  const updated: FollowUp = {
    ...before, status: 'PENDING', dueDate, rescheduledFrom: before.dueDate, rescheduleReason: reason.trim(),
    rescheduledAt: timestamp, rescheduledById: actorId,
    updatedAt: timestamp, syncVersion: before.syncVersion + 1,
  };
  await db.followUps.put(updated);
  await queueUpsert('FollowUp', updated);
  await recordAudit({ actorId, action: 'UPDATE', entityType: 'FollowUp', entityId: id, summary: `回访计划由 ${formatFollowUpTime(before.dueDate)} 改期至 ${formatFollowUpTime(dueDate)}：${reason.trim()}`, before, after: updated });
}

export async function cancelFollowUp(id: string, reason: string, actorId: string): Promise<void> {
  await requireActor(actorId);
  if (!reason.trim()) throw new BusinessError('REASON_REQUIRED', '取消随访必须填写原因。');
  const followUp = await db.followUps.get(id);
  if (!followUp) return;
  const updated: FollowUp = { ...followUp, status: 'CANCELLED', cancelReason: reason.trim(), updatedAt: nowIso(), syncVersion: followUp.syncVersion + 1 };
  await db.followUps.put(updated);
  await queueUpsert('FollowUp', updated);
  await recordAudit({ actorId, action: 'VOID', entityType: 'FollowUp', entityId: id, summary: `取消随访：${reason}`, before: followUp, after: updated });
}

/** 软删除回访计划，历史审计仍保留。 */
export async function deleteFollowUp(id: string, actorId: string): Promise<void> {
  await requireActor(actorId);
  const followUp = await db.followUps.get(id);
  if (!followUp || followUp.deletedAt) return;
  const timestamp = nowIso();
  const updated: FollowUp = { ...followUp, deletedAt: timestamp, updatedAt: timestamp, syncVersion: followUp.syncVersion + 1 };
  await db.followUps.put(updated);
  await queueUpsert('FollowUp', updated);
  await recordAudit({ actorId, action: 'DELETE', entityType: 'FollowUp', entityId: id, summary: `删除回访计划：${followUp.dueDate}`, before: followUp, after: updated });
}

/** 回访计划时间兼容 YYYY-MM-DD（历史数据）与 YYYY-MM-DDTHH:mm。 */
export function normalizeLocalDateTime(value: string): string {
  if (!value) return value;
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return `${value}T09:00`;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  const offset = date.getTimezoneOffset() * 60000;
  return new Date(date.getTime() - offset).toISOString().slice(0, 16);
}

export function formatFollowUpTime(value?: string): string {
  if (!value) return '';
  const normalized = normalizeLocalDateTime(value);
  return normalized.replace('T', ' ').slice(0, 16);
}
