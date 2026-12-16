import { db } from '@/data/db';
import type { Encounter, ID, Patient, TreatmentDraft } from '@/domain/types';
import { nowIso, todayLocal } from './id';
import { recordAudit } from './audit';
import { baseFields, BusinessError, ConcurrencyError, queueUpsert, requireActor, requirePermission } from './repository';
import { CLINIC_ID } from '@/data/db';
import { getRecordFieldSettings, RECORD_FIELD_KEYS, RECORD_FIELD_LABELS } from './recordSettingsService';
import { MEMBERSHIP_TAG_NAME, hasActiveMembershipCard } from './membershipTagService';

const RECENT_PATIENTS_KEY = 'clinic.recentPatientIds';
const RECENT_PATIENTS_LIMIT = 12;

export function getRecentPatientIds(): string[] {
  try {
    const value = JSON.parse(localStorage.getItem(RECENT_PATIENTS_KEY) ?? '[]');
    return Array.isArray(value) ? value.filter((id): id is string => typeof id === 'string').slice(0, RECENT_PATIENTS_LIMIT) : [];
  } catch {
    return [];
  }
}

export function rememberRecentPatient(patientId: string): string[] {
  const next = [patientId, ...getRecentPatientIds().filter((id) => id !== patientId)].slice(0, RECENT_PATIENTS_LIMIT);
  try { localStorage.setItem(RECENT_PATIENTS_KEY, JSON.stringify(next)); } catch { /* 隐私模式下仅不保留最近查看。 */ }
  return next;
}

export function removeRecentPatient(patientId: string): string[] {
  const next = getRecentPatientIds().filter((id) => id !== patientId);
  try { localStorage.setItem(RECENT_PATIENTS_KEY, JSON.stringify(next)); } catch { /* 忽略本机偏好写入失败。 */ }
  return next;
}

export interface PatientInput {
  id?: string;
  chartNo: string;
  name: string;
  gender: Patient['gender'];
  birthDate?: string;
  age?: number;
  idNumber?: string;
  phone?: string;
  phoneRelation?: string;
  secondaryPhone?: string;
  secondaryPhoneRelation?: string;
  avatar?: string;
  sourceChannel?: string;
  source?: string;
  sourcePatientId?: string;
  occupation?: string;
  groupName?: string;
  address?: string;
  primaryDentistId?: string;
  allergies?: string;
  medicalHistory?: string;
  notes?: string;
  tags?: string[];
  expectedUpdatedAt?: string;
}

export async function findPatientDuplicates(input: PatientInput): Promise<Patient[]> {
  const chartNo = input.chartNo.trim();
  const phone = input.phone?.trim();
  const name = input.name.trim();
  if (!chartNo && !phone && !name) return [];
  return db.patients.filter((patient) => {
    if (patient.id === input.id || patient.status === 'MERGED') return false;
    return (
      (!!chartNo && patient.chartNo.toLowerCase() === chartNo.toLowerCase()) ||
      (!!phone && patient.phone === phone) ||
      (!!name && patient.name === name && !!phone && patient.phone === phone)
    );
  }).toArray();
}

export async function savePatient(input: PatientInput, actorId: string): Promise<Patient> {
  await requireActor(actorId);
  const name = input.name.trim();
  const chartNo = input.chartNo.trim();
  if (!name) throw new BusinessError('NAME_REQUIRED', '请填写患者姓名。');
  if (!chartNo) throw new BusinessError('CHART_NO_REQUIRED', '请填写门诊编号。');
  if (input.birthDate && input.birthDate > todayLocal()) {
    throw new BusinessError('BIRTH_DATE_INVALID', '出生日期不能晚于今天；不知道时请留空。');
  }
  if (input.age !== undefined && (!Number.isInteger(input.age) || input.age < 0 || input.age > 120)) {
    throw new BusinessError('AGE_INVALID', '年龄需为 0–120 之间的整数。');
  }
  if (input.phone && !/^[\d+\-*\s]{5,30}$/.test(input.phone.trim())) {
    throw new BusinessError('PHONE_INVALID', '手机号格式不正确，请核对后保存。');
  }
  if (input.secondaryPhone && !/^[\d+\-*\s]{5,30}$/.test(input.secondaryPhone.trim())) {
    throw new BusinessError('SECONDARY_PHONE_INVALID', '备用手机号格式不正确，请核对后保存。');
  }
  if (input.idNumber && input.idNumber.trim().length > 40) {
    throw new BusinessError('ID_NUMBER_TOO_LONG', '证件号不能超过 40 个字符。');
  }
  if (input.address && input.address.trim().length > 180) {
    throw new BusinessError('ADDRESS_TOO_LONG', '联系地址不能超过 180 个字符。');
  }

  const duplicateChart = await db.patients.where('chartNo').equals(chartNo)
    .and((patient) => patient.id !== input.id).first();
  if (duplicateChart) throw new BusinessError('CHART_NO_EXISTS', `门诊编号 ${chartNo} 已被 ${duplicateChart.name} 使用。`);
  if (input.source && input.sourcePatientId) {
    const sourceDuplicate = await db.patients.filter((patient) =>
      patient.id !== input.id && patient.source === input.source &&
      patient.sourcePatientId === input.sourcePatientId,
    ).first();
    if (sourceDuplicate) throw new BusinessError('SOURCE_ID_EXISTS', '该来源系统患者编号已存在，请核对身份映射。');
  }

  const timestamp = nowIso();
  let saved: Patient;
  let before: Patient | undefined;
  await db.transaction('rw', [db.patients, db.memberships, db.outbox, db.auditEvents], async () => {
    if (input.id) {
      before = await db.patients.get(input.id);
      if (!before || before.deletedAt) throw new BusinessError('PATIENT_NOT_FOUND', '患者档案不存在或已删除。');
      if (input.expectedUpdatedAt && before.updatedAt !== input.expectedUpdatedAt) {
        throw new ConcurrencyError(before);
      }
      const requestedGroup = input.groupName?.trim();
      // “会员”是会员卡的动态状态，不能通过患者分组手工指定或写回。
      const groupName = requestedGroup === MEMBERSHIP_TAG_NAME ? undefined : requestedGroup;
      const previousGroup = before.groupName === MEMBERSHIP_TAG_NAME ? undefined : before.groupName;
      const tags = input.groupName !== undefined
        ? [...new Set([
          ...before.tags.filter((tag) => tag !== previousGroup && tag !== MEMBERSHIP_TAG_NAME),
          ...(groupName ? [groupName] : []),
        ])]
        : (input.tags ?? before.tags).filter((tag) => tag !== MEMBERSHIP_TAG_NAME);
      const memberCards = await db.memberships.where('patientId').equals(before.id).toArray();
      saved = {
        ...before,
        name,
        chartNo,
        gender: input.gender,
        birthDate: input.birthDate || undefined,
        age: input.birthDate ? undefined : input.age,
        idNumber: input.idNumber?.trim() || undefined,
        phone: input.phone?.trim() || undefined,
        phoneRelation: input.phoneRelation || undefined,
        secondaryPhone: input.secondaryPhone?.trim() || undefined,
        secondaryPhoneRelation: input.secondaryPhoneRelation || undefined,
        avatar: input.avatar || undefined,
        sourceChannel: input.sourceChannel?.trim() || undefined,
        source: input.source?.trim() || undefined,
        sourcePatientId: input.sourcePatientId?.trim() || undefined,
        occupation: input.occupation?.trim() || undefined,
        groupName,
        address: input.address?.trim() || undefined,
        primaryDentistId: input.primaryDentistId || undefined,
        allergies: input.allergies?.trim() || undefined,
        medicalHistory: input.medicalHistory?.trim() || undefined,
        notes: input.notes?.trim() || undefined,
        // 会员标记以当前有效卡复核；普通编辑不能手工添加或移除。
        tags: [...new Set([...tags, ...(hasActiveMembershipCard(memberCards) ? [MEMBERSHIP_TAG_NAME] : [])])],
        updatedAt: timestamp,
        syncVersion: before.syncVersion + 1,
      };
    } else {
      const newGroupName = input.groupName?.trim();
      saved = {
        ...baseFields(),
        name,
        chartNo,
        gender: input.gender,
        birthDate: input.birthDate || undefined,
        age: input.birthDate ? undefined : input.age,
        idNumber: input.idNumber?.trim() || undefined,
        phone: input.phone?.trim() || undefined,
        phoneRelation: input.phoneRelation || '本人',
        secondaryPhone: input.secondaryPhone?.trim() || undefined,
        secondaryPhoneRelation: input.secondaryPhoneRelation || '本人',
        avatar: input.avatar || undefined,
        sourceChannel: input.sourceChannel?.trim() || undefined,
        source: input.source?.trim() || '本机录入',
        sourcePatientId: input.sourcePatientId?.trim() || undefined,
        occupation: input.occupation?.trim() || undefined,
        groupName: newGroupName === MEMBERSHIP_TAG_NAME ? undefined : newGroupName || undefined,
        address: input.address?.trim() || undefined,
        primaryDentistId: input.primaryDentistId || actorId,
        allergies: input.allergies?.trim() || undefined,
        medicalHistory: input.medicalHistory?.trim() || undefined,
        notes: input.notes?.trim() || undefined,
        tags: [...new Set([
          ...(input.tags ?? []).filter((tag) => tag !== MEMBERSHIP_TAG_NAME),
          ...(newGroupName && newGroupName !== MEMBERSHIP_TAG_NAME ? [newGroupName] : []),
        ])],
        status: 'ACTIVE',
        createdBy: actorId,
      };
    }
    await db.patients.put(saved);
    await queueUpsert('Patient', saved);
    await recordAudit({
      actorId, action: input.id ? 'UPDATE' : 'CREATE', entityType: 'Patient', entityId: saved.id,
      summary: `${input.id ? '编辑' : '新建'}患者 ${saved.name}（${saved.chartNo}）`,
      before, after: saved,
    });
  });
  return saved!;
}

/** 维护患者标签（如「老年人」「VIP」）；「演示数据」标记和分组名不会被移除。 */
export async function updatePatientTags(patientId: string, tags: string[], actorId: string): Promise<Patient> {
  await requireActor(actorId);
  const cleaned = [...new Set(tags.map((tag) => tag.trim()).filter((tag) => tag && tag !== MEMBERSHIP_TAG_NAME))];
  if (cleaned.some((tag) => tag.length > 20)) throw new BusinessError('TAG_TOO_LONG', '单个标签不能超过 20 个字符。');
  if (cleaned.length > 20) throw new BusinessError('TAG_TOO_MANY', '单个患者最多维护 20 个标签。');
  const timestamp = nowIso();
  return db.transaction('rw', [db.patients, db.memberships, db.outbox, db.auditEvents], async () => {
    const before = await db.patients.get(patientId);
    if (!before || before.deletedAt) throw new BusinessError('PATIENT_NOT_FOUND', '患者档案不存在或已删除。');
    const memberCards = await db.memberships.where('patientId').equals(patientId).toArray();
    const nextTags = [...new Set([
      ...cleaned,
      ...(hasActiveMembershipCard(memberCards) ? [MEMBERSHIP_TAG_NAME] : []),
      ...(before.tags.includes('演示数据') ? ['演示数据'] : []),
      ...(before.groupName && before.groupName !== MEMBERSHIP_TAG_NAME ? [before.groupName] : []),
    ])];
    const saved: Patient = { ...before, tags: nextTags, updatedAt: timestamp, syncVersion: before.syncVersion + 1 };
    await db.patients.put(saved);
    await queueUpsert('Patient', saved);
    await recordAudit({
      actorId, action: 'UPDATE', entityType: 'Patient', entityId: saved.id,
      summary: `更新患者标签：${saved.name}（${nextTags.filter((tag) => tag !== '演示数据').join('、') || '无'}）`,
      before: { tags: before.tags },
      after: { tags: saved.tags },
    });
    return saved;
  });
}

/** 批量维护患者分组标签；分组可直接用于患者列表筛选。 */
export async function addPatientsToTagGroup(patientIds: string[], rawTag: string, actorId: string): Promise<number> {
  await requireActor(actorId);
  const tag = rawTag.trim();
  if (tag === MEMBERSHIP_TAG_NAME) throw new BusinessError('MEMBERSHIP_TAG_RESERVED', '“会员”由有效会员卡自动维护，不能手工批量添加。');
  if (!tag) throw new BusinessError('TAG_REQUIRED', '请填写分组名称。');
  if (tag.length > 30) throw new BusinessError('TAG_TOO_LONG', '分组名称不能超过 30 个字符。');
  const ids = [...new Set(patientIds)];
  if (!ids.length) return 0;
  const timestamp = nowIso();
  let updated = 0;
  await db.transaction('rw', db.patients, db.outbox, db.auditEvents, async () => {
    for (const id of ids) {
      const before = await db.patients.get(id);
      if (!before || before.deletedAt || before.tags.includes(tag)) continue;
      const after: Patient = {
        ...before,
        tags: [...before.tags, tag],
        updatedAt: timestamp,
        syncVersion: before.syncVersion + 1,
      };
      await db.patients.put(after);
      await queueUpsert('Patient', after);
      await recordAudit({
        actorId,
        action: 'UPDATE',
        entityType: 'Patient',
        entityId: after.id,
        summary: `将 ${after.name} 加入患者分组「${tag}」`,
        before: { tags: before.tags },
        after: { tags: after.tags },
      });
      updated += 1;
    }
  });
  return updated;
}

/** 从日常患者列表移除；保留病历、财务、审计和历史关联，不做物理删除。 */
export async function archivePatient(patientId: string, actorId: string): Promise<void> {
  await requirePermission(actorId, 'action.patientDelete', '当前员工没有删除患者列表档案的权限。');
  const timestamp = nowIso();
  await db.transaction('rw', db.patients, db.outbox, db.auditEvents, async () => {
    const before = await db.patients.get(patientId);
    if (!before || before.deletedAt) throw new BusinessError('PATIENT_NOT_FOUND', '患者档案不存在或已删除。');
    const saved: Patient = {
      ...before,
      status: 'ARCHIVED',
      deletedAt: timestamp,
      updatedAt: timestamp,
      syncVersion: before.syncVersion + 1,
    };
    await db.patients.put(saved);
    await queueUpsert('Patient', saved);
    await recordAudit({
      actorId,
      action: 'DELETE',
      entityType: 'Patient',
      entityId: saved.id,
      summary: `从患者列表删除 ${saved.name}（${saved.chartNo}）；历史病历与财务记录保留`,
      before,
      after: saved,
    });
  });
}

export async function searchPatients(keyword: string): Promise<Patient[]> {
  const query = keyword.trim().toLowerCase();
  const patients = await db.patients.filter((patient) => {
    if (patient.deletedAt || patient.status === 'MERGED') return false;
    if (!query) return true;
    return [patient.name, patient.chartNo, patient.phone, patient.sourcePatientId]
      .some((value) => value?.toLowerCase().includes(query));
  }).toArray();
  return patients.sort((a, b) =>
    (b.lastVisitAt ?? b.createdAt).localeCompare(a.lastVisitAt ?? a.createdAt));
}

export async function getPatientTimeline(patientId: string) {
  const [encounters, exams, assets, reports, followUps] = await Promise.all([
    db.encounters.where('patientId').equals(patientId).reverse().sortBy('scheduledAt'),
    db.exams.where('patientId').equals(patientId).reverse().sortBy('examinedAt'),
    db.assets.where('patientId').equals(patientId).reverse().sortBy('examinedAt'),
    db.reports.where('patientId').equals(patientId).reverse().sortBy('updatedAt'),
    db.followUps.where('patientId').equals(patientId).reverse().sortBy('dueDate'),
  ]);
  return { encounters, exams, assets, reports, followUps };
}

export interface EncounterInput {
  id?: string;
  patientId: string;
  dentistId: string;
  scheduledAt: string;
  durationMinutes?: number;
  visitType: Encounter['visitType'];
  chiefComplaint?: string;
  presentIllness?: string;
  pastHistory?: string;
  allergies?: string;
  oralExam?: string;
  auxiliaryExam?: string;
  diagnosis?: string;
  treatmentPlan?: string;
  treatment?: string;
  /** 传入草稿表示保存处置；传 null 表示收费完成后清理草稿；不传则保留原值。 */
  treatmentDraft?: TreatmentDraft | null;
  orders?: string;
  notes?: string;
  chair?: string;
  nurseId?: string;
  status?: Encounter['status'];
  arrivedAt?: string;
  /** 预约确认时间，不改变 BOOKED 主状态。 */
  confirmedAt?: string;
  /** 前台实际完成挂号的时间，可早于医生接诊。 */
  registeredAt?: string;
  leftAt?: string;
  /** 仅由病历保存入口传入；普通预约、处置和状态更新不改变该标记。 */
  recordWrittenAt?: string;
  recordHasContent?: boolean;
  recordReviewedAt?: string;
  recordReviewedBy?: string;
  recordReviewSignature?: string;
  treatmentTags?: string[];
  smsRequested?: boolean;
  /** 从加工单发起试戴预约时传入；编辑原预约时未传则保留原关联。 */
  labOrderId?: ID;
}

/** 未提交的文本字段保持原值；只有显式提交空字符串才表示清空。 */
function mergeOptionalText(value: string | undefined, previous: string | undefined) {
  return value === undefined ? previous : value.trim() || undefined;
}

/**
 * 旧版没有独立的病历保存标记。
 * chiefComplaint 同时被用作预约项目 / 预约主诉，treatment 会写入处置摘要，
 * notes 可能只是预约备注，因此这三个字段不能单独作为历史病历已写的依据。
 */
const LEGACY_RECORD_CONTENT_KEYS = [
  'presentIllness', 'pastHistory', 'allergies',
  'oralExam', 'auxiliaryExam', 'diagnosis', 'treatmentPlan', 'orders',
] as const;

export function hasSavedMedicalRecord(encounter: Encounter): boolean {
  // 病历表单已明确保存为空时，后续追加的处置摘要不能把它重新变成“已写病历”。
  if (encounter.recordWrittenAt) {
    if (encounter.recordHasContent === false) return false;
    return RECORD_FIELD_KEYS.some((key) => !!encounter[key]?.trim());
  }
  // 兼容旧数据：treatment 可能是处置摘要，notes 可能是预约备注，均不能单独作为病历依据。
  return LEGACY_RECORD_CONTENT_KEYS.some((key) => !!encounter[key]?.trim());
}

const ENCOUNTER_STATUS_TRANSITIONS: Record<Encounter['status'], Encounter['status'][]> = {
  BOOKED: ['ARRIVED', 'CANCELLED'],
  ARRIVED: ['IN_PROGRESS', 'CANCELLED'],
  IN_PROGRESS: ['COMPLETED', 'CANCELLED'],
  COMPLETED: [],
  CANCELLED: [],
};

export function nextEncounterStatuses(status: Encounter['status']) {
  return ENCOUNTER_STATUS_TRANSITIONS[status];
}

export async function saveEncounter(
  input: EncounterInput,
  actorId: string,
  options: { historicalImport?: boolean } = {},
): Promise<Encounter> {
  await requireActor(actorId);
  const patient = await db.patients.get(input.patientId);
  if (!patient || patient.status !== 'ACTIVE') throw new BusinessError('PATIENT_UNAVAILABLE', '患者档案不可用，请重新选择。');
  if (!input.scheduledAt) throw new BusinessError('TIME_REQUIRED', '请选择就诊时间。');
  if (input.durationMinutes !== undefined && (!Number.isFinite(input.durationMinutes) || input.durationMinutes < 5 || input.durationMinutes > 480)) {
    throw new BusinessError('INVALID_DURATION', '预约时长需在 5–480 分钟之间。');
  }
  const timestamp = nowIso();
  let saved: Encounter;
  let before: Encounter | undefined;
  await db.transaction('rw', [db.encounters, db.patients, db.clinics, db.receivables, db.labOrders, db.outbox, db.auditEvents], async () => {
    if (input.id) before = await db.encounters.get(input.id);
    const labOrderId = input.labOrderId ?? before?.labOrderId;
    if (labOrderId) {
      const labOrder = await db.labOrders.get(labOrderId);
      if (!labOrder || labOrder.deletedAt) throw new BusinessError('LAB_ORDER_NOT_FOUND', '关联加工单不存在或已删除。');
      if (labOrder.patientId && labOrder.patientId !== input.patientId) {
        throw new BusinessError('LAB_PATIENT_MISMATCH', '该加工单已关联其他患者，不能把试戴预约建到当前患者名下。');
      }
      if (['CANCELLED'].includes(labOrder.status)) {
        throw new BusinessError('LAB_ORDER_CANCELLED', '已取消的加工单不能建立试戴预约。');
      }
    }
    if (input.id) {
      if (!before) throw new BusinessError('ENCOUNTER_NOT_FOUND', '就诊记录不存在。');
      if (input.status && input.status !== before.status && !ENCOUNTER_STATUS_TRANSITIONS[before.status].includes(input.status)) {
        throw new BusinessError('INVALID_STATUS', `不能从 ${before.status} 变更为 ${input.status}；历史就诊不可直接改写状态。`);
      }
      saved = {
        ...before,
        ...input,
        id: before.id,
        durationMinutes: input.durationMinutes ?? before.durationMinutes ?? 30,
        recordWrittenAt: input.recordWrittenAt ?? before.recordWrittenAt,
        recordHasContent: input.recordHasContent ?? before.recordHasContent,
        recordReviewedAt: input.recordReviewedAt === '' ? undefined : input.recordReviewedAt ?? before.recordReviewedAt,
        recordReviewedBy: input.recordReviewedBy === '' ? undefined : input.recordReviewedBy ?? before.recordReviewedBy,
        recordReviewSignature: input.recordReviewSignature === '' ? undefined : input.recordReviewSignature ?? before.recordReviewSignature,
        updatedAt: timestamp,
        syncVersion: before.syncVersion + 1,
        chiefComplaint: mergeOptionalText(input.chiefComplaint, before.chiefComplaint),
        presentIllness: mergeOptionalText(input.presentIllness, before.presentIllness),
        pastHistory: mergeOptionalText(input.pastHistory, before.pastHistory),
        allergies: mergeOptionalText(input.allergies, before.allergies),
        oralExam: mergeOptionalText(input.oralExam, before.oralExam),
        auxiliaryExam: mergeOptionalText(input.auxiliaryExam, before.auxiliaryExam),
        diagnosis: mergeOptionalText(input.diagnosis, before.diagnosis),
        treatmentPlan: mergeOptionalText(input.treatmentPlan, before.treatmentPlan),
        treatment: mergeOptionalText(input.treatment, before.treatment),
        treatmentDraft: input.treatmentDraft === undefined ? before.treatmentDraft : input.treatmentDraft ?? undefined,
        orders: mergeOptionalText(input.orders, before.orders),
        notes: mergeOptionalText(input.notes, before.notes),
        nurseId: input.nurseId || before.nurseId,
        registeredAt: input.registeredAt ?? before.registeredAt,
        arrivedAt: input.arrivedAt ?? before.arrivedAt,
        treatmentTags: input.treatmentTags === undefined
          ? before.treatmentTags
          : input.treatmentTags.length ? input.treatmentTags : undefined,
        labOrderId: input.labOrderId ?? before.labOrderId,
        smsRequested: input.smsRequested ?? before.smsRequested,
      };
    } else {
      saved = {
        ...baseFields(),
        patientId: input.patientId,
        dentistId: input.dentistId,
        scheduledAt: input.scheduledAt,
        durationMinutes: input.durationMinutes ?? 30,
        visitType: input.visitType,
        status: input.status ?? 'BOOKED',
        recordWrittenAt: input.recordWrittenAt || undefined,
        recordHasContent: input.recordHasContent,
        recordReviewedAt: input.recordReviewedAt || undefined,
        recordReviewedBy: input.recordReviewedBy || undefined,
        recordReviewSignature: input.recordReviewSignature || undefined,
        chiefComplaint: input.chiefComplaint?.trim() || undefined,
        presentIllness: input.presentIllness?.trim() || undefined,
        pastHistory: input.pastHistory?.trim() || undefined,
        allergies: input.allergies?.trim() || undefined,
        oralExam: input.oralExam?.trim() || undefined,
        auxiliaryExam: input.auxiliaryExam?.trim() || undefined,
        diagnosis: input.diagnosis?.trim() || undefined,
        treatmentPlan: input.treatmentPlan?.trim() || undefined,
        treatment: input.treatment?.trim() || undefined,
        treatmentDraft: input.treatmentDraft ?? undefined,
        orders: input.orders?.trim() || undefined,
        notes: input.notes?.trim() || undefined,
        chair: input.chair?.trim() || undefined,
        nurseId: input.nurseId || undefined,
        registeredAt: input.registeredAt || undefined,
        treatmentTags: input.treatmentTags?.length ? input.treatmentTags : undefined,
        labOrderId: input.labOrderId,
        smsRequested: input.smsRequested,
      };
    }
    if (saved.status === 'COMPLETED' && before?.status !== 'COMPLETED' && !options.historicalImport) {
      // 完成就诊前必须已有实际处置；预约主诉、检查报告和空病历都不能替代处置。
      if (!saved.treatment?.trim()) {
        const treatmentBill = await db.receivables
          .where('encounterId').equals(saved.id)
          .and((bill) => !bill.deletedAt && bill.status !== 'VOID')
          .first();
        if (!treatmentBill) {
          throw new BusinessError('TREATMENT_REQUIRED_TO_COMPLETE', '请先开具并保存处置项目，再完成本次就诊。');
        }
      }
      const clinic = await db.clinics.get(CLINIC_ID);
      const fieldSettings = getRecordFieldSettings(clinic, saved.visitType);
      const missing = RECORD_FIELD_KEYS.filter((key) => fieldSettings.fields[key].requiredOnComplete && !saved[key]?.trim());
      if (missing.length) {
        throw new BusinessError('RECORD_FIELD_REQUIRED', `完成就诊前请填写：${missing.map((key) => RECORD_FIELD_LABELS[key]).join('、')}。`);
      }
    }
    if (saved.status === 'ARRIVED' && !saved.arrivedAt) saved.arrivedAt = timestamp;
    if (saved.status === 'IN_PROGRESS' && !saved.firstConsultAt) saved.firstConsultAt = timestamp;
    if (saved.status === 'COMPLETED' && !saved.completedAt) saved.completedAt = timestamp;
    await db.encounters.put(saved);
    if (labOrderId && (!input.id || !before?.labOrderId)) {
      const labOrder = await db.labOrders.get(labOrderId);
      if (labOrder) {
        const labTimestamp = nowIso();
        const linkedOrder: typeof labOrder = {
          ...labOrder,
          patientId: labOrder.patientId ?? saved.patientId,
          tryInEncounterId: saved.id,
          updatedAt: labTimestamp,
          syncVersion: labOrder.syncVersion + 1,
        };
        await db.labOrders.put(linkedOrder);
        await queueUpsert('LabOrder', linkedOrder);
      }
    }
    if (saved.status === 'COMPLETED') {
      await db.patients.update(patient.id, { lastVisitAt: saved.completedAt ?? timestamp, updatedAt: timestamp });
    }
    await queueUpsert('Encounter', saved);
    await recordAudit({
      actorId, action: input.id ? 'UPDATE' : 'CREATE', entityType: 'Encounter', entityId: saved.id,
      summary: `${input.id ? '更新' : '建立'}就诊：${patient.name}，状态 ${saved.status}`, before, after: saved,
    });
  });
  return saved!;
}

export async function updateEncounterStatus(id: string, status: Encounter['status'], actorId: string) {
  const encounter = await db.encounters.get(id);
  if (!encounter) throw new BusinessError('ENCOUNTER_NOT_FOUND', '就诊记录不存在。');
  const allowed = ENCOUNTER_STATUS_TRANSITIONS[encounter.status];
  if (status !== encounter.status && !allowed.includes(status)) {
    throw new BusinessError('INVALID_STATUS', `不能从 ${encounter.status} 变更为 ${status}；历史就诊不可直接改写状态。`);
  }
  return saveEncounter({ ...encounter, status }, actorId);
}

export type UndoEncounterStep = 'ARRIVED' | 'REGISTERED' | 'COMPLETED' | 'LEFT';

/**
 * 撤销「到达 / 挂号 / 完成 / 离店」步骤，供工作台圆点再次点击时回退。
 * 不经过状态机正向校验（状态机只约束正向流转），但会施加业务前置约束，
 * 避免出现「已挂号却未到达」「接诊中却已离店」等矛盾状态。
 */
export async function undoEncounterStep(id: string, step: UndoEncounterStep, actorId: string): Promise<Encounter> {
  await requireActor(actorId);
  const before = await db.encounters.get(id);
  if (!before) throw new BusinessError('ENCOUNTER_NOT_FOUND', '就诊记录不存在。');
  if (before.status === 'CANCELLED') {
    throw new BusinessError('INVALID_STATUS', '已取消的就诊不能撤销操作。');
  }

  const timestamp = nowIso();
  let saved: Encounter | undefined;
  let summary = '';
  await db.transaction('rw', db.encounters, db.patients, db.clinics, db.outbox, db.auditEvents, async () => {
    const current = await db.encounters.get(id);
    if (!current) throw new BusinessError('ENCOUNTER_NOT_FOUND', '就诊记录不存在。');
    saved = { ...current, updatedAt: timestamp, syncVersion: current.syncVersion + 1 };

    switch (step) {
      case 'ARRIVED':
        if (!current.arrivedAt) throw new BusinessError('NOTHING_TO_UNDO', '该患者尚未登记到达，无需撤销。');
        if (current.status !== 'ARRIVED') {
          throw new BusinessError('INVALID_STATUS', '已开始接诊或已完成，不能撤销到达；请先撤销后续步骤。');
        }
        if (current.registeredAt) {
          throw new BusinessError('INVALID_STATUS', '该患者已挂号，请先撤销挂号再撤销到达。');
        }
        saved.status = 'BOOKED';
        saved.arrivedAt = undefined;
        summary = '撤销到达登记';
        break;
      case 'REGISTERED':
        if (!current.registeredAt) throw new BusinessError('NOTHING_TO_UNDO', '该患者尚未挂号，无需撤销。');
        saved.registeredAt = undefined;
        summary = '撤销挂号';
        break;
      case 'COMPLETED':
        if (current.status !== 'COMPLETED') {
          throw new BusinessError('NOTHING_TO_UNDO', '本次就诊尚未完成，无需撤销。');
        }
        if (current.leftAt) {
          throw new BusinessError('INVALID_STATUS', '该患者已登记离店，请先撤销离店再撤销完成。');
        }
        saved.status = 'IN_PROGRESS';
        saved.completedAt = undefined;
        if (!saved.firstConsultAt) saved.firstConsultAt = timestamp;
        summary = '撤销完成就诊';
        break;
      case 'LEFT':
        if (!current.leftAt) throw new BusinessError('NOTHING_TO_UNDO', '该患者尚未登记离店，无需撤销。');
        saved.leftAt = undefined;
        summary = '撤销离店登记';
        break;
    }

    await db.encounters.put(saved);
    await queueUpsert('Encounter', saved);
    await recordAudit({
      actorId, action: 'UPDATE', entityType: 'Encounter', entityId: saved.id,
      summary, before: current, after: saved,
    });
  });
  return saved!;
}
