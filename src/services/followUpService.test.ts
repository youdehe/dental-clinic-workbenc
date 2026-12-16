import 'fake-indexeddb/auto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { db } from '@/data/db';
import type { FollowUp, Patient, User } from '@/domain/types';
import { nowIso } from './id';
import {
  completeFollowUp, rescheduleFollowUp,
} from './followUpService';

const time = nowIso();
const actor: User = {
  id: 'u-followup', tenantId: 't', clinicId: 'c', createdAt: time, updatedAt: time, syncVersion: 1,
  name: '随访测试员', role: 'ASSISTANT', title: '护士', active: true, initials: '随', color: '#168f88',
};
const patient: Patient = {
  id: 'p-followup', tenantId: 't', clinicId: 'c', createdAt: time, updatedAt: time, syncVersion: 1,
  name: '随访测试患者', chartNo: 'FU-001', gender: 'FEMALE', tags: [], status: 'ACTIVE',
};

function followUp(id: string, patch: Partial<FollowUp> = {}): FollowUp {
  return {
    id, tenantId: 't', clinicId: 'c', createdAt: time, updatedAt: time, syncVersion: 1,
    patientId: patient.id, type: 'POST_OP', dueDate: '2026-12-15T09:00', status: 'PENDING',
    assigneeId: actor.id, note: '术后感受与注意事项', ...patch,
  };
}

const validExecution = { contactMethod: 'PHONE' as const, outcome: 'CONNECTED' as const };

beforeAll(async () => { await db.open(); });
beforeEach(async () => {
  await db.users.put(actor);
  await db.patients.put(patient);
  await db.followUps.put(followUp('f1'));
});
afterEach(async () => { await Promise.all(db.tables.map((table) => table.clear())); });
afterAll(async () => { await db.close(); await db.delete(); });

describe('completeFollowUp', () => {
  it('新执行入口缺少沟通方式或回访状态时拒绝保存', async () => {
    await expect(completeFollowUp('f1', '已沟通', actor.id, { outcome: 'CONNECTED' }))
      .rejects.toMatchObject({ code: 'CONTACT_METHOD_REQUIRED' });
    await expect(completeFollowUp('f1', '已沟通', actor.id, { contactMethod: 'PHONE' }))
      .rejects.toMatchObject({ code: 'OUTCOME_REQUIRED' });
    expect((await db.followUps.get('f1'))?.status).toBe('PENDING');
  });

  it('拒绝空白结果和超过 500 字的结果', async () => {
    await expect(completeFollowUp('f1', '   ', actor.id, validExecution))
      .rejects.toMatchObject({ code: 'RESULT_REQUIRED' });
    await expect(completeFollowUp('f1', '访'.repeat(501), actor.id, validExecution))
      .rejects.toMatchObject({ code: 'RESULT_TOO_LONG' });
    expect((await db.followUps.get('f1'))?.status).toBe('PENDING');
  });

  it('兼容旧字符串日期与旧版实际回访时间、人员参数', async () => {
    await completeFollowUp('f1', '  患者反馈良好  ', actor.id, '', '2026-12-16T08:48', actor.id);
    const saved = await db.followUps.get('f1');
    expect(saved).toMatchObject({
      status: 'DONE', result: '患者反馈良好', completedAt: '2026-12-16T08:48',
      completedById: actor.id, contactMethod: 'OTHER', outcome: 'OTHER',
    });
  });

  it('保存分类、实际执行信息和可选的下一次随访计划', async () => {
    await completeFollowUp('f1', '已预约下周复查', actor.id, {
      ...validExecution,
      outcome: 'APPOINTED',
      completedAt: '2026-12-16T08:48',
      completedById: actor.id,
      nextDueDate: '2026-12-23T09:00',
    });
    const saved = await db.followUps.get('f1');
    expect(saved).toMatchObject({ status: 'DONE', outcome: 'APPOINTED', contactMethod: 'PHONE' });
    const next = await db.followUps.where('patientId').equals(patient.id)
      .and((item) => item.id !== 'f1').first();
    expect(next).toMatchObject({ status: 'PENDING', dueDate: '2026-12-23T09:00', type: 'POST_OP' });
    expect(next?.note).toContain('已预约下周复查');
  });

  it('已完成或已取消任务不能再次执行', async () => {
    await completeFollowUp('f1', '第一次结果', actor.id, validExecution);
    await expect(completeFollowUp('f1', '覆盖结果', actor.id, validExecution))
      .rejects.toMatchObject({ code: 'ALREADY_DONE' });
    await db.followUps.put(followUp('f-cancelled', { status: 'CANCELLED', cancelReason: '患者要求取消' }));
    await expect(completeFollowUp('f-cancelled', '尝试执行', actor.id, validExecution))
      .rejects.toMatchObject({ code: 'FOLLOW_UP_CANCELLED' });
    expect((await db.followUps.get('f1'))?.result).toBe('第一次结果');
    expect((await db.followUps.get('f-cancelled'))?.status).toBe('CANCELLED');
  });
});

describe('rescheduleFollowUp', () => {
  it('待回访任务改期后保留原时间、原因、操作人和审计', async () => {
    await rescheduleFollowUp('f1', '2026-12-20T10:30', '患者出差，要求下周联系', actor.id);
    const saved = await db.followUps.get('f1');
    expect(saved).toMatchObject({
      status: 'PENDING', dueDate: '2026-12-20T10:30', rescheduledFrom: '2026-12-15T09:00',
      rescheduleReason: '患者出差，要求下周联系', rescheduledById: actor.id,
    });
    expect(saved?.rescheduledAt).toBeTruthy();
    const audit = await db.auditEvents.where('entityId').equals('f1').last();
    expect(audit).toMatchObject({ action: 'UPDATE', entityType: 'FollowUp', actorId: actor.id });
    expect(audit?.summary).toContain('改期');
  });

  it('历史逾期状态仍按待回访处理，可以执行和改期', async () => {
    await db.followUps.put(followUp('f-overdue', { status: 'OVERDUE' }));
    await rescheduleFollowUp('f-overdue', '2026-12-21T09:30', '逾期后重新约定时间', actor.id);
    expect((await db.followUps.get('f-overdue'))?.status).toBe('PENDING');
    await completeFollowUp('f-overdue', '已完成逾期回访', actor.id, validExecution);
    expect((await db.followUps.get('f-overdue'))?.status).toBe('DONE');
  });

  it('只有待回访任务可以改期，且必须填写新时间和原因', async () => {
    await expect(rescheduleFollowUp('f1', '2026-12-20T10:30', '  ', actor.id))
      .rejects.toMatchObject({ code: 'RESCHEDULE_REASON_REQUIRED' });
    await completeFollowUp('f1', '已完成', actor.id, validExecution);
    await expect(rescheduleFollowUp('f1', '2026-12-20T10:30', '尝试改期', actor.id))
      .rejects.toMatchObject({ code: 'FOLLOW_UP_NOT_PENDING' });
    await db.followUps.put(followUp('f-cancelled', { status: 'CANCELLED' }));
    await expect(rescheduleFollowUp('f-cancelled', '2026-12-20T10:30', '尝试改期', actor.id))
      .rejects.toMatchObject({ code: 'FOLLOW_UP_NOT_PENDING' });
  });
});
