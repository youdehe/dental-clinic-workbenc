import 'fake-indexeddb/auto';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { db } from '@/data/db';
import type { Encounter, LabOrder, Patient, User } from '@/domain/types';
import { hasSavedMedicalRecord, saveEncounter, updateEncounterStatus } from './patientService';
import { hasVisitRecordContent } from './recordSettingsService';
import {
  adjustAppointmentSchedule, calculateDragTimes, findAppointmentConflicts,
} from './appointmentBoardService';

const actor: User = {
  id: 'u-drag-dentist', tenantId: 't', clinicId: 'c', createdAt: '', updatedAt: '', syncVersion: 1,
  name: '拖拽测试医生', role: 'DENTIST', title: '医师', active: true, initials: '拖', color: '#000',
};
const otherDentist: User = {
  ...actor, id: 'u-drag-dentist-2', name: '第二医生', initials: '二',
};

function encounter(id: string, overrides: Partial<Encounter> = {}): Encounter {
  return {
    id, tenantId: 't', clinicId: 'c', createdAt: '2026-12-13T00:00:00.000Z',
    updatedAt: '2026-12-13T00:00:00.000Z', syncVersion: 1,
    patientId: 'p-drag-test', dentistId: actor.id, visitType: 'FOLLOW_UP',
    scheduledAt: '2026-12-14T09:00:00.000Z', durationMinutes: 30, status: 'BOOKED',
    ...overrides,
  };
}

beforeEach(async () => {
  await db.open();
  await Promise.all(db.tables.map((table) => table.clear()));
  await db.users.bulkPut([actor, otherDentist]);
  await db.patients.put({
    id: 'p-drag-test', tenantId: 't', clinicId: 'c', createdAt: '', updatedAt: '', syncVersion: 1,
    chartNo: 'DRAG-P-1', name: '拖拽患者', gender: 'MALE', phone: '13800000000', status: 'ACTIVE', tags: [],
  } satisfies Patient);
});

afterAll(async () => {
  await db.close();
  await db.delete();
});

describe('appointment drag time calculation', () => {
  it('整体平移保持时长，并吸附到最近的 15 分钟', () => {
    expect(calculateDragTimes({
      mode: 'move', initialStart: 9 * 60, initialDuration: 30, deltaMinutes: 20, minStart: 0, maxEnd: 1200,
    })).toEqual({ start: 555, end: 585, durationMinutes: 30 });
  });

  it('整体移动不越过看板结束时间', () => {
    expect(calculateDragTimes({
      mode: 'move', initialStart: 19 * 60, initialDuration: 30, deltaMinutes: 120, minStart: 480, maxEnd: 1200,
    })).toEqual({ start: 1170, end: 1200, durationMinutes: 30 });
  });

  it('上边缘固定结束时间并调整开始时间，最短保留 15 分钟', () => {
    expect(calculateDragTimes({
      mode: 'resize-start', initialStart: 540, initialDuration: 30, deltaMinutes: -15, minStart: 480, maxEnd: 1200,
    })).toEqual({ start: 525, end: 570, durationMinutes: 45 });
    expect(calculateDragTimes({
      mode: 'resize-start', initialStart: 540, initialDuration: 30, deltaMinutes: 120, minStart: 480, maxEnd: 1200,
    })).toEqual({ start: 555, end: 570, durationMinutes: 15 });
  });

  it('下边缘固定开始时间并调整结束时间', () => {
    expect(calculateDragTimes({
      mode: 'resize-end', initialStart: 540, initialDuration: 30, deltaMinutes: 30, minStart: 480, maxEnd: 1200,
    })).toEqual({ start: 540, end: 600, durationMinutes: 60 });
    expect(calculateDragTimes({
      mode: 'resize-end', initialStart: 540, initialDuration: 30, deltaMinutes: -120, minStart: 480, maxEnd: 1200,
    })).toEqual({ start: 540, end: 555, durationMinutes: 15 });
  });
});

describe('appointment conflict detection', () => {
  it('仅统计同医生且真正相交的有效预约，首尾相接不算冲突', () => {
    const current = encounter('current');
    const before = encounter('before', { scheduledAt: '2026-12-14T08:30:00.000Z' });
    const touching = encounter('touching', { scheduledAt: '2026-12-14T09:30:00.000Z' });
    const overlap = encounter('overlap', { scheduledAt: '2026-12-14T09:15:00.000Z' });
    const cancelled = encounter('cancelled', { scheduledAt: '2026-12-14T09:15:00.000Z', status: 'CANCELLED' });
    const otherDoctor = encounter('other-doctor', { dentistId: otherDentist.id, scheduledAt: '2026-12-14T09:15:00.000Z' });
    const conflicts = findAppointmentConflicts({
      encounters: [current, before, touching, overlap, cancelled, otherDoctor],
      encounterId: current.id,
      dentistId: actor.id,
      scheduledAt: current.scheduledAt,
      durationMinutes: 30,
    });
    expect(conflicts.map((item) => item.id)).toEqual(['overlap']);
  });
});

describe('加工单试戴预约关联', () => {
  function labOrder(patientId?: string): LabOrder {
    return {
      id: 'lab-tryin-order', tenantId: 't', clinicId: 'c', createdAt: '', updatedAt: '', syncVersion: 1,
      orderNo: 'LAB-TRY-IN-001', patientId, dentistId: actor.id, labName: '测试加工所',
      category: '固定修复', itemName: '氧化锆全冠', quantity: 1, status: 'READY_FOR_TRY_IN',
    };
  }

  it('新建预约时补齐患者并双向关联，编辑预约后保留加工单关联', async () => {
    const order = labOrder();
    await db.labOrders.put(order);
    const saved = await saveEncounter({
      patientId: 'p-drag-test', dentistId: actor.id, scheduledAt: '2026-12-15T02:00:00.000Z',
      durationMinutes: 30, visitType: 'FOLLOW_UP', treatmentTags: ['试戴'], labOrderId: order.id,
    }, actor.id);
    expect(saved.labOrderId).toBe(order.id);
    expect((await db.labOrders.get(order.id))).toMatchObject({ patientId: 'p-drag-test', tryInEncounterId: saved.id });

    const updated = await saveEncounter({
      id: saved.id, patientId: saved.patientId, dentistId: saved.dentistId,
      scheduledAt: '2026-12-16T03:00:00.000Z', durationMinutes: 45, visitType: 'FOLLOW_UP',
      treatmentTags: ['试戴', '戴牙'],
    }, actor.id);
    expect(updated.labOrderId).toBe(order.id);
    expect(updated.scheduledAt).toBe('2026-12-16T03:00:00.000Z');
  });

  it('不能把加工单的试戴预约建到其他患者名下', async () => {
    await db.patients.put({
      id: 'p-other-patient', tenantId: 't', clinicId: 'c', createdAt: '', updatedAt: '', syncVersion: 1,
      chartNo: 'OTHER-P-1', name: '其他患者', gender: 'FEMALE', phone: '13900000000', status: 'ACTIVE', tags: [],
    } satisfies Patient);
    await db.labOrders.put(labOrder('p-drag-test'));
    await expect(saveEncounter({
      patientId: 'p-other-patient', dentistId: actor.id, scheduledAt: '2026-12-15T02:00:00.000Z',
      durationMinutes: 30, visitType: 'FOLLOW_UP', labOrderId: 'lab-tryin-order',
    }, actor.id)).rejects.toMatchObject({ code: 'LAB_PATIENT_MISMATCH' });
    expect(await db.encounters.count()).toBe(0);
  });
});

describe('adjustAppointmentSchedule', () => {
  it('只更新排期字段并保留病历、状态和到院信息，同时写入同步与审计', async () => {
    const original = encounter('e-drag', {
      status: 'ARRIVED', arrivedAt: '2026-12-14T08:55:00.000Z',
      chiefComplaint: '右下后牙复痛', diagnosis: '待复查', notes: '保留备注',
    });
    await db.encounters.put(original);

    const saved = await adjustAppointmentSchedule({
      id: original.id,
      scheduledAt: '2026-12-14T10:15:00.000Z',
      dentistId: otherDentist.id,
      durationMinutes: 45,
      expectedUpdatedAt: original.updatedAt,
    }, actor.id);

    expect(saved).toMatchObject({
      id: original.id, patientId: original.patientId, status: 'ARRIVED',
      arrivedAt: original.arrivedAt, chiefComplaint: original.chiefComplaint,
      diagnosis: original.diagnosis, notes: original.notes,
      scheduledAt: '2026-12-14T10:15:00.000Z', dentistId: otherDentist.id,
      durationMinutes: 45, syncVersion: 2,
    });
    const persisted = await db.encounters.get(original.id);
    expect(persisted?.chiefComplaint).toBe(original.chiefComplaint);
    const outbox = await db.outbox.where('entityId').equals(original.id).first();
    expect(outbox?.entityType).toBe('Encounter');
    const audit = await db.auditEvents.where('entityId').equals(original.id).first();
    expect(audit?.metadata).toMatchObject({ source: 'APPOINTMENT_DRAG' });
  });

  it('拒绝拖动治疗中或已完成记录', async () => {
    const original = encounter('e-in-progress', { status: 'IN_PROGRESS' });
    await db.encounters.put(original);
    await expect(adjustAppointmentSchedule({
      id: original.id, scheduledAt: '2026-12-14T10:00:00.000Z',
      dentistId: actor.id, durationMinutes: 30,
    }, actor.id)).rejects.toMatchObject({ code: 'APPOINTMENT_NOT_ADJUSTABLE' });
    expect((await db.encounters.get(original.id))?.scheduledAt).toBe(original.scheduledAt);
  });

  it('预约编辑未提交病历文本时保留原值，显式传空字符串仍可清空', async () => {
    const original = encounter('e-partial-save', {
      chiefComplaint: '原主诉', diagnosis: '原诊断', notes: '原备注',
    });
    await db.encounters.put(original);
    const baseInput = {
      id: original.id, patientId: original.patientId, dentistId: original.dentistId,
      scheduledAt: original.scheduledAt, durationMinutes: original.durationMinutes,
      visitType: original.visitType, status: original.status, treatmentTags: original.treatmentTags,
      smsRequested: false,
    };
    const saved = await saveEncounter(baseInput, actor.id);
    expect(saved.chiefComplaint).toBe('原主诉');
    expect(saved.diagnosis).toBe('原诊断');
    expect(saved.notes).toBe('原备注');

    const cleared = await saveEncounter({ ...baseInput, chiefComplaint: '', diagnosis: '  ' }, actor.id);
    expect(cleared.chiefComplaint).toBeUndefined();
    expect(cleared.diagnosis).toBeUndefined();
    expect(cleared.notes).toBe('原备注');
  });

  it('处置摘要和预约备注不会把未填写的病历标记为已写', async () => {
    const original = encounter('e-treatment-only', { status: 'IN_PROGRESS' });
    await db.encounters.put(original);
    const input = {
      ...original,
      treatment: '树脂充填×1',
      notes: '预约备注：请提前十分钟到院',
    };

    const saved = await saveEncounter(input, actor.id);

    expect(saved.recordWrittenAt).toBeUndefined();
    expect(hasSavedMedicalRecord(saved)).toBe(false);
  });

  it('病历入口保存后正确勾选，后续追加处置不会清除病历状态', async () => {
    const original = encounter('e-record-saved', { status: 'IN_PROGRESS' });
    await db.encounters.put(original);
    const savedRecord = await saveEncounter({
      ...original,
      chiefComplaint: '右下后牙疼痛',
      diagnosis: '深龋',
      treatment: '去腐充填',
      recordWrittenAt: '2026-12-14T10:00:00.000Z',
      recordHasContent: true,
    }, actor.id);
    expect(hasSavedMedicalRecord(savedRecord)).toBe(true);

    const afterTreatment = await saveEncounter({
      ...savedRecord,
      treatment: '去腐充填；抛光×1',
    }, actor.id);
    expect(afterTreatment.recordWrittenAt).toBe(savedRecord.recordWrittenAt);
    expect(hasSavedMedicalRecord(afterTreatment)).toBe(true);
  });

  it('普通处置更新保留已审核标记，重新审核可更新审核人、时间和内容指纹', async () => {
    const original = encounter('e-record-reviewed', {
      status: 'IN_PROGRESS',
      diagnosis: '深龋',
      recordWrittenAt: '2026-12-14T10:00:00.000Z',
      recordHasContent: true,
      recordReviewedAt: '2026-12-14T10:05:00.000Z',
      recordReviewedBy: actor.id,
      recordReviewSignature: 'fnv1a-old',
    });
    await db.encounters.put(original);

    const afterTreatment = await saveEncounter({ ...original, treatment: '去腐充填' }, actor.id);
    expect(afterTreatment.recordReviewedAt).toBe(original.recordReviewedAt);
    expect(afterTreatment.recordReviewSignature).toBe('fnv1a-old');

    const reviewed = await saveEncounter({
      ...afterTreatment,
      recordReviewedAt: '2026-12-14T10:20:00.000Z',
      recordReviewedBy: otherDentist.id,
      recordReviewSignature: 'fnv1a-new',
    }, actor.id);
    expect(reviewed.recordReviewedAt).toBe('2026-12-14T10:20:00.000Z');
    expect(reviewed.recordReviewedBy).toBe(otherDentist.id);
    expect(reviewed.recordReviewSignature).toBe('fnv1a-new');
  });

  it('病历清空后保持未写，之后新增处置摘要也不会重新勾选', async () => {
    const original = encounter('e-record-cleared', {
      status: 'IN_PROGRESS',
      chiefComplaint: '原主诉',
      recordWrittenAt: '2026-12-14T09:00:00.000Z',
      recordHasContent: true,
    });
    await db.encounters.put(original);

    const cleared = await saveEncounter({
      ...original,
      chiefComplaint: '',
      recordWrittenAt: '2026-12-14T10:00:00.000Z',
      recordHasContent: false,
    }, actor.id);
    expect(hasSavedMedicalRecord(cleared)).toBe(false);

    const afterTreatment = await saveEncounter({
      ...cleared,
      treatment: '根管治疗×1',
    }, actor.id);
    expect(hasSavedMedicalRecord(afterTreatment)).toBe(false);
  });

  it('旧病历中的诊断等专属内容仍兼容显示为已写', () => {
    const legacy = encounter('e-legacy-record', { diagnosis: '慢性牙髓炎' });
    expect(hasSavedMedicalRecord(legacy)).toBe(true);
    expect(hasSavedMedicalRecord(encounter('e-legacy-chief', { chiefComplaint: '预约项目：洁牙' }))).toBe(false);
    expect(hasSavedMedicalRecord(encounter('e-legacy-treatment', { treatment: '洁治×1' }))).toBe(false);
    expect(hasSavedMedicalRecord(encounter('e-legacy-notes', { notes: '预约备注' }))).toBe(false);
  });

  it('就诊记录页按是否有病历正文切换填写/修改文案', () => {
    expect(hasVisitRecordContent(encounter('e-visit-chief', { chiefComplaint: '全瓷冠戴牙后复查' }))).toBe(true);
    expect(hasVisitRecordContent(encounter('e-visit-diagnosis', { diagnosis: '慢性牙髓炎' }))).toBe(true);
    expect(hasVisitRecordContent(encounter('e-visit-treatment', { treatment: '去腐充填' }))).toBe(true);
    expect(hasVisitRecordContent(encounter('e-visit-blank'))).toBe(false);
    expect(hasVisitRecordContent(encounter('e-visit-booking-note', { notes: '请提前十分钟到院' }))).toBe(false);
    expect(hasVisitRecordContent(encounter('e-visit-record-note', {
      notes: '病历内部备注', recordWrittenAt: '2026-12-14T10:00:00.000Z',
    }))).toBe(true);
    expect(hasVisitRecordContent(encounter('e-visit-cleared', {
      chiefComplaint: '已清空的旧文本', recordWrittenAt: '2026-12-14T10:00:00.000Z', recordHasContent: false,
    }))).toBe(false);
  });

  it('带预约主诉的就诊点击完成后仍不勾选病历', async () => {
    const original = encounter('e-complete-with-appointment-chief', {
      status: 'IN_PROGRESS',
      chiefComplaint: '预约项目：根管治疗',
      treatment: '根管治疗×1',
    });
    await db.encounters.put(original);

    const completed = await updateEncounterStatus(original.id, 'COMPLETED', actor.id);

    expect(completed.status).toBe('COMPLETED');
    expect(completed.recordWrittenAt).toBeUndefined();
    expect(hasSavedMedicalRecord(completed)).toBe(false);
  });

  it('未开具处置时不能完成就诊，保存处置后才允许完成', async () => {
    const original = encounter('e-complete-without-treatment', {
      status: 'IN_PROGRESS',
      chiefComplaint: '预约项目：待检查',
    });
    await db.encounters.put(original);

    await expect(updateEncounterStatus(original.id, 'COMPLETED', actor.id))
      .rejects.toMatchObject({ code: 'TREATMENT_REQUIRED_TO_COMPLETE' });
    expect((await db.encounters.get(original.id))?.status).toBe('IN_PROGRESS');

    await saveEncounter({ ...original, treatment: '口腔检查费×1' }, actor.id);
    const completed = await updateEncounterStatus(original.id, 'COMPLETED', actor.id);
    expect(completed.status).toBe('COMPLETED');
    expect(hasSavedMedicalRecord(completed)).toBe(false);
  });

  it('已有有效关联收费单时允许完成，历史已完成记录可继续补写病历', async () => {
    const withBill = encounter('e-complete-with-bill', { status: 'IN_PROGRESS' });
    await db.encounters.put(withBill);
    await db.receivables.put({
      id: 'bill-for-complete', tenantId: 't', clinicId: 'c', createdAt: '', updatedAt: '', syncVersion: 1,
      billNo: 'BILL-COMPLETE-1', patientId: withBill.patientId, encounterId: withBill.id,
      dentistId: actor.id, issuedAt: withBill.scheduledAt, items: [{ name: '根管治疗', category: '牙体牙髓', quantity: 1, unitPriceFen: 10000, amountFen: 10000 }],
      totalFen: 10000, receivedFen: 0, status: 'OPEN',
    });
    expect((await updateEncounterStatus(withBill.id, 'COMPLETED', actor.id)).status).toBe('COMPLETED');

    const historical = encounter('e-historical-completed', {
      status: 'COMPLETED', completedAt: '2026-12-13T02:00:00.000Z',
    });
    await db.encounters.put(historical);
    const updated = await saveEncounter({ ...historical, diagnosis: '历史病历补写' }, actor.id);
    expect(updated.diagnosis).toBe('历史病历补写');
  });

  it('仅在病历中填写主诉并保存后可以勾选', async () => {
    const original = encounter('e-chief-only-record', { status: 'IN_PROGRESS' });
    await db.encounters.put(original);

    const saved = await saveEncounter({
      ...original,
      chiefComplaint: '右下后牙疼痛三天',
      recordWrittenAt: '2026-12-14T10:30:00.000Z',
      recordHasContent: true,
    }, actor.id);

    expect(hasSavedMedicalRecord(saved)).toBe(true);
  });

  it('记录已被其他操作更新时拒绝覆盖', async () => {
    const original = encounter('e-version');
    await db.encounters.put(original);
    await expect(adjustAppointmentSchedule({
      id: original.id, scheduledAt: '2026-12-14T10:00:00.000Z',
      dentistId: actor.id, durationMinutes: 30, expectedUpdatedAt: 'stale',
    }, actor.id)).rejects.toMatchObject({ code: 'VERSION_CONFLICT' });
  });
});
