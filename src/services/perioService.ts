import { db, CLINIC_ID } from '@/data/db';
import type {
  ExamVersion,
  PeriodontalExam,
  PeriodontalSnapshot,
  SiteRecord,
  ToothRecord,
} from '@/domain/types';
import {
  createEmptySites,
  createTeethForVersion,
  normalizeSiteCal,
  stableSnapshotHash,
  validatePpd,
} from '@/domain/perio';
import { PERMANENT_TEETH, SITE_CODES } from '@/domain/labels';
import { createId, nowIso } from './id';
import { recordAudit } from './audit';
import { assertCanConfirm, assertPermission, baseFields, BusinessError, ConcurrencyError, queueUpsert, requireActor, requirePermission } from './repository';
import { hasPermission } from '@/domain/permissions';

export async function getExamSnapshot(examOrVersion: PeriodontalExam | string): Promise<PeriodontalSnapshot> {
  const exam = typeof examOrVersion === 'string' ? await db.exams.get(examOrVersion) : examOrVersion;
  if (!exam) throw new BusinessError('EXAM_NOT_FOUND', '牙周检查不存在。');
  return getVersionSnapshot(exam.currentVersionId);
}

export async function getVersionSnapshot(versionId: string): Promise<PeriodontalSnapshot> {
  const version = await db.examVersions.get(versionId);
  if (!version) throw new BusinessError('VERSION_NOT_FOUND', '检查版本不存在。');
  const exam = await db.exams.get(version.examId);
  if (!exam) throw new BusinessError('EXAM_NOT_FOUND', '检查单不存在。');
  const teeth = await db.teeth.where('examVersionId').equals(versionId).toArray();
  const sites = await db.sites.where('examVersionId').equals(versionId).toArray();
  const toothOrder = new Map(PERMANENT_TEETH.map((code, index) => [code, index]));
  const siteOrder = new Map(SITE_CODES.map((code, index) => [code, index]));
  teeth.sort((a, b) => (toothOrder.get(a.toothCode) ?? 999) - (toothOrder.get(b.toothCode) ?? 999));
  const toothCodeById = new Map(teeth.map((tooth) => [tooth.id, tooth.toothCode]));
  sites.sort((a, b) => {
    const toothDiff = (toothOrder.get(toothCodeById.get(a.toothId) ?? '') ?? 999)
      - (toothOrder.get(toothCodeById.get(b.toothId) ?? '') ?? 999);
    return toothDiff || (siteOrder.get(a.siteCode) ?? 99) - (siteOrder.get(b.siteCode) ?? 99);
  });
  return { exam, version, teeth, sites };
}

export interface CreateExamInput {
  patientId: string;
  encounterId?: string;
  type: PeriodontalExam['type'];
  examinedAt: string;
  examinerId: string;
  baselineExamId?: string;
  baselineReason?: string;
  reference?: PeriodontalExam['reference'];
  probeType?: string;
  note?: string;
  includedToothCodes?: string[];
  missingTeeth?: string[];
  implants?: string[];
}

export async function createPeriodontalExam(input: CreateExamInput, actorId: string): Promise<PeriodontalExam> {
  await requireActor(actorId);
  const patient = await db.patients.get(input.patientId);
  if (!patient || patient.status !== 'ACTIVE') throw new BusinessError('PATIENT_UNAVAILABLE', '请选择有效患者。');
  if (!input.examinedAt) throw new BusinessError('DATE_REQUIRED', '请选择检查日期。');
  if (input.type === 'RECALL' && !input.baselineExamId && !input.baselineReason) {
    throw new BusinessError('BASELINE_REQUIRED', '复查应选择上一次已确认检查；无法选择时请注明原因。');
  }
  if (input.baselineExamId) {
    const baseline = await db.exams.get(input.baselineExamId);
    if (!baseline || baseline.patientId !== input.patientId) {
      throw new BusinessError('BASELINE_INVALID', '基线检查不存在或不属于当前患者。');
    }
    if (baseline.status === 'VOID' || !baseline.confirmedVersionId) {
      throw new BusinessError('BASELINE_NOT_CONFIRMED', '复查基线必须是已确认版本。');
    }
  }
  const examId = createId('per');
  const versionId = createId('pev');
  const count = await db.exams.where('patientId').equals(input.patientId).count();
  const exam: PeriodontalExam = {
    ...baseFields(),
    id: examId,
    patientId: input.patientId,
    encounterId: input.encounterId || undefined,
    examNo: `PER-${new Date().getFullYear()}-${String(count + 1).padStart(4, '0')}`,
    type: input.type,
    examinedAt: input.examinedAt,
    examinerId: input.examinerId,
    status: 'DRAFT',
    currentVersionId: versionId,
    baselineExamId: input.baselineExamId || undefined,
    baselineReason: input.baselineReason?.trim() || undefined,
    reference: input.reference ?? 'CEJ',
    probeType: input.probeType?.trim() || undefined,
    note: input.note?.trim() || undefined,
  };
  const version: ExamVersion = {
    ...baseFields(), id: versionId, examId, version: 1, createdBy: actorId, snapshotHash: '',
  };
  const teeth = createTeethForVersion(versionId, {
    includedToothCodes: input.includedToothCodes,
    missing: input.missingTeeth,
    implants: input.implants,
  });
  const sites = teeth.flatMap(createEmptySites);
  version.snapshotHash = stableSnapshotHash({ teeth, sites });

  await db.transaction('rw', [db.exams, db.examVersions, db.teeth, db.sites, db.outbox, db.auditEvents], async () => {
    await db.exams.add(exam);
    await db.examVersions.add(version);
    await db.teeth.bulkAdd(teeth);
    await db.sites.bulkAdd(sites);
    await queueUpsert('PeriodontalExam', exam);
    await recordAudit({
      actorId, action: 'CREATE', entityType: 'PeriodontalExam', entityId: examId,
      summary: `为 ${patient.name} 新建${input.type === 'FULL' ? '全口' : input.type === 'RECALL' ? '复查' : '局部'}牙周检查`,
      after: { exam, version, toothCount: teeth.length },
    });
  });
  return exam;
}

export interface SaveExamInput {
  examId: string;
  expectedUpdatedAt: string;
  teeth: ToothRecord[];
  sites: SiteRecord[];
  reference: PeriodontalExam['reference'];
  probeType?: string;
  referenceNote?: string;
  note?: string;
  advice?: string;
  followUpDate?: string;
}

export async function saveExamDraft(input: SaveExamInput, actorId: string): Promise<PeriodontalExam> {
  const actor = await requireActor(actorId);
  const exam = await db.exams.get(input.examId);
  if (!exam) throw new BusinessError('EXAM_NOT_FOUND', '检查单不存在。');
  if (exam.status === 'VOID') throw new BusinessError('EXAM_VOID', '已作废检查不能继续编辑。');
  if (exam.updatedAt !== input.expectedUpdatedAt) throw new ConcurrencyError(exam);
  if (exam.status === 'CONFIRMED') {
    throw new BusinessError('USE_REVISION', '已确认记录不能直接覆盖，请填写修订原因并生成新版本。');
  }
  if (exam.examinerId !== actorId && !hasPermission(actor, 'action.perioConfirm')) {
    throw new BusinessError('FORBIDDEN', '只能修改本人录入的检查草稿；修改他人草稿需要牙周确认权限。');
  }
  validateSites(input.sites);
  const timestamp = nowIso();
  const normalizedSites = input.sites.map((site) => normalizeSiteCal(site, input.reference));
  const version = await db.examVersions.get(exam.currentVersionId);
  if (!version) throw new BusinessError('VERSION_NOT_FOUND', '当前检查版本不存在。');
  const updatedTeeth = input.teeth.map((tooth) => ({ ...tooth, updatedAt: timestamp, syncVersion: tooth.syncVersion + 1 }));
  const updatedSites = normalizedSites.map((site) => ({ ...site, updatedAt: timestamp, syncVersion: site.syncVersion + 1 }));
  const updatedExam: PeriodontalExam = {
    ...exam,
    reference: input.reference,
    probeType: input.probeType?.trim() || undefined,
    referenceNote: input.referenceNote?.trim() || undefined,
    note: input.note?.trim() || undefined,
    advice: input.advice?.trim() || undefined,
    followUpDate: input.followUpDate || undefined,
    updatedAt: timestamp,
    syncVersion: exam.syncVersion + 1,
  };
  version.snapshotHash = stableSnapshotHash({ teeth: updatedTeeth, sites: updatedSites });
  version.updatedAt = timestamp;

  await db.transaction('rw', [db.exams, db.examVersions, db.teeth, db.sites, db.outbox, db.auditEvents], async () => {
    await db.teeth.bulkPut(updatedTeeth);
    await db.sites.bulkPut(updatedSites);
    await db.examVersions.put(version);
    await db.exams.put(updatedExam);
    await queueUpsert('PeriodontalExam', updatedExam);
    await queueUpsert('ExamVersion', version);
    await recordAudit({
      actorId, action: 'UPDATE', entityType: 'PeriodontalExam', entityId: exam.id,
      summary: `保存牙周检查草稿 ${exam.examNo}`,
      before: { reference: exam.reference, note: exam.note },
      after: { reference: updatedExam.reference, note: updatedExam.note, hash: version.snapshotHash },
    });
  });
  return updatedExam;
}

function validateSites(sites: SiteRecord[]): void {
  for (const site of sites) {
    if (site.status === 'EXAMINED') {
      const error = validatePpd(site.ppd);
      // >15mm 是复核提示而非阻止保存；非整数或越界才阻止。
      if (error && !error.startsWith('PPD 超过')) throw new BusinessError('PPD_INVALID', `${site.toothId} ${site.siteCode}：${error}`);
      if (site.ppd !== undefined && (site.ppd < 1 || site.ppd > 20)) {
        throw new BusinessError('PPD_INVALID', 'PPD 必须在 1–20 mm 范围内。');
      }
    }
    if (site.status === 'UNABLE' && !site.unableReason?.trim()) {
      throw new BusinessError('UNABLE_REASON_REQUIRED', '“无法评估”必须填写原因。');
    }
  }
}

export async function submitForConfirmation(examId: string, actorId: string): Promise<PeriodontalExam> {
  await requireActor(actorId);
  const exam = await db.exams.get(examId);
  if (!exam) throw new BusinessError('EXAM_NOT_FOUND', '检查单不存在。');
  if (exam.status !== 'DRAFT') throw new BusinessError('INVALID_STATUS', '只有草稿可以提交确认。');
  const snapshot = await getExamSnapshot(exam);
  validateSites(snapshot.sites);
  const timestamp = nowIso();
  const updated: PeriodontalExam = {
    ...exam, status: 'PENDING_CONFIRM', updatedAt: timestamp, syncVersion: exam.syncVersion + 1,
  };
  const version = { ...snapshot.version, submittedAt: timestamp, updatedAt: timestamp };
  await db.transaction('rw', db.exams, db.examVersions, db.outbox, db.auditEvents, async () => {
    await db.exams.put(updated);
    await db.examVersions.put(version);
    await queueUpsert('PeriodontalExam', updated);
    await recordAudit({
      actorId, action: 'SUBMIT', entityType: 'PeriodontalExam', entityId: examId,
      summary: `提交牙周检查 ${exam.examNo} 待医生确认`, after: { status: updated.status },
    });
  });
  return updated;
}

export async function confirmExam(examId: string, actorId: string): Promise<PeriodontalExam> {
  const actor = await requireActor(actorId);
  assertCanConfirm(actor);
  const exam = await db.exams.get(examId);
  if (!exam) throw new BusinessError('EXAM_NOT_FOUND', '检查单不存在。');
  if (exam.status !== 'PENDING_CONFIRM') throw new BusinessError('INVALID_STATUS', '只有“待确认”检查可以确认。');
  const snapshot = await getExamSnapshot(exam);
  validateSites(snapshot.sites);
  if (!snapshot.sites.some((site) => site.status === 'EXAMINED')) {
    throw new BusinessError('EMPTY_EXAM', '尚未录入任何有效位点，不能确认。');
  }
  const timestamp = nowIso();
  const updated: PeriodontalExam = {
    ...exam,
    status: 'CONFIRMED',
    confirmedVersionId: exam.currentVersionId,
    confirmerId: actorId,
    confirmedAt: timestamp,
    updatedAt: timestamp,
    syncVersion: exam.syncVersion + 1,
  };
  const version: ExamVersion = { ...snapshot.version, confirmedAt: timestamp, updatedAt: timestamp };
  const followUp = exam.followUpDate ? await db.followUps.where('examId').equals(exam.id).first() : undefined;
  await db.transaction('rw', db.exams, db.examVersions, db.followUps, db.outbox, db.auditEvents, async () => {
    await db.exams.put(updated);
    await db.examVersions.put(version);
    if (exam.followUpDate && !followUp) {
      const patient = await db.patients.get(exam.patientId);
      await db.followUps.add({
        ...baseFields(), patientId: exam.patientId, encounterId: exam.encounterId, examId: exam.id,
        type: 'PERIODONTAL', dueDate: exam.followUpDate, status: 'PENDING',
        assigneeId: exam.examinerId, note: `牙周复查计划：${patient?.name ?? ''} ${exam.examNo}`,
      });
    }
    await queueUpsert('PeriodontalExam', updated);
    await recordAudit({
      actorId, action: 'CONFIRM', entityType: 'PeriodontalExam', entityId: examId,
      summary: `确认牙周检查 ${exam.examNo}（v${snapshot.version.version}）`,
      after: { versionId: exam.currentVersionId, hash: snapshot.version.snapshotHash },
    });
  });
  return updated;
}

export async function returnExamForRevision(examId: string, reason: string, actorId: string): Promise<PeriodontalExam> {
  const actor = await requireActor(actorId);
  assertCanConfirm(actor);
  if (!reason.trim()) throw new BusinessError('REASON_REQUIRED', '退回修订必须填写原因。');
  const exam = await db.exams.get(examId);
  if (!exam || exam.status !== 'PENDING_CONFIRM') throw new BusinessError('INVALID_STATUS', '只有待确认记录可以退回。');
  const timestamp = nowIso();
  const updated = { ...exam, status: 'DRAFT' as const, revisionReason: reason.trim(), updatedAt: timestamp, syncVersion: exam.syncVersion + 1 };
  await db.exams.put(updated);
  await recordAudit({ actorId, action: 'REVISE', entityType: 'PeriodontalExam', entityId: examId, summary: `退回 ${exam.examNo}：${reason}`, before: exam, after: updated });
  return updated;
}

export async function createRevision(examId: string, reason: string, actorId: string): Promise<PeriodontalExam> {
  await requireActor(actorId);
  if (!reason.trim()) throw new BusinessError('REASON_REQUIRED', '修订已确认记录必须填写原因。');
  const exam = await db.exams.get(examId);
  if (!exam) throw new BusinessError('EXAM_NOT_FOUND', '检查单不存在。');
  if (exam.status !== 'CONFIRMED' || !exam.confirmedVersionId) {
    throw new BusinessError('INVALID_STATUS', '只有已确认记录可以生成修订版本。');
  }
  const previous = await getVersionSnapshot(exam.confirmedVersionId);
  const timestamp = nowIso();
  const newVersionId = createId('pev');
  const versionNumber = previous.version.version + 1;
  const teeth: ToothRecord[] = previous.teeth.map((tooth) => ({
    ...tooth, id: createId('tooth'), examVersionId: newVersionId,
    createdAt: timestamp, updatedAt: timestamp, syncVersion: 1,
  }));
  const toothIdMap = new Map(previous.teeth.map((tooth, index) => [tooth.id, teeth[index].id]));
  const sites: SiteRecord[] = previous.sites.map((site) => ({
    ...site, id: createId('site'), toothId: toothIdMap.get(site.toothId)!,
    examVersionId: newVersionId, createdAt: timestamp, updatedAt: timestamp, syncVersion: 1,
  }));
  const version: ExamVersion = {
    ...baseFields(), id: newVersionId, examId, version: versionNumber,
    reason: reason.trim(), createdBy: actorId, snapshotHash: stableSnapshotHash({ teeth, sites }),
  };
  const updated: PeriodontalExam = {
    ...exam, currentVersionId: newVersionId, status: 'DRAFT', revisionReason: reason.trim(),
    updatedAt: timestamp, syncVersion: exam.syncVersion + 1,
  };
  await db.transaction('rw', [db.exams, db.examVersions, db.teeth, db.sites, db.outbox, db.auditEvents], async () => {
    await db.examVersions.put({ ...previous.version, supersededAt: timestamp, updatedAt: timestamp });
    await db.examVersions.add(version);
    await db.teeth.bulkAdd(teeth);
    await db.sites.bulkAdd(sites);
    await db.exams.put(updated);
    await queueUpsert('PeriodontalExam', updated);
    await recordAudit({
      actorId, action: 'REVISE', entityType: 'PeriodontalExam', entityId: examId,
      summary: `基于 v${previous.version.version} 创建修订草稿 v${versionNumber}：${reason}`,
      before: { versionId: previous.version.id }, after: { versionId: newVersionId },
    });
  });
  return updated;
}

export async function voidExam(examId: string, reason: string, actorId: string): Promise<void> {
  const actor = await requireActor(actorId);
  assertCanConfirm(actor);
  if (!reason.trim()) throw new BusinessError('REASON_REQUIRED', '作废必须填写原因。');
  const exam = await db.exams.get(examId);
  if (!exam || exam.status === 'VOID') throw new BusinessError('INVALID_STATUS', '检查不存在或已作废。');
  if (exam.confirmedVersionId) {
    assertPermission(actor, 'action.perioVoidConfirmed', '已确认记录作废需管理员、质控人员或被单独授权的员工操作。');
  }
  const timestamp = nowIso();
  const updated = { ...exam, status: 'VOID' as const, voidReason: reason.trim(), updatedAt: timestamp, syncVersion: exam.syncVersion + 1 };
  await db.exams.put(updated);
  await recordAudit({ actorId, action: 'VOID', entityType: 'PeriodontalExam', entityId: examId, summary: `作废 ${exam.examNo}：${reason}`, before: exam, after: updated });
}

export async function listExamVersions(examId: string): Promise<ExamVersion[]> {
  return db.examVersions.where('examId').equals(examId).reverse().sortBy('version');
}

export async function getClinicThresholds() {
  const clinic = await db.clinics.get(CLINIC_ID);
  return clinic?.periodontalThresholds ?? { attentionPpd: 4, deepPpd: 6, stableChangeMm: 1 };
}

export async function saveClinicThresholds(thresholds: {
  attentionPpd: number; deepPpd: number; stableChangeMm: number;
}, actorId: string) {
  await requirePermission(actorId, 'action.clinicManage', '仅门诊管理员或被单独授权的员工可修改阈值。');
  if (thresholds.attentionPpd < 1 || thresholds.deepPpd < thresholds.attentionPpd || thresholds.stableChangeMm < 0) {
    throw new BusinessError('THRESHOLD_INVALID', '请检查阈值：深袋阈值不能小于提示阈值，稳定变化不能为负数。');
  }
  const clinic = await db.clinics.get(CLINIC_ID);
  if (!clinic) throw new BusinessError('CLINIC_NOT_FOUND', '门诊配置不存在。');
  const updated = { ...clinic, periodontalThresholds: thresholds, updatedAt: nowIso(), syncVersion: clinic.syncVersion + 1 };
  await db.clinics.put(updated);
  await recordAudit({ actorId, action: 'UPDATE', entityType: 'Clinic', entityId: clinic.id, summary: '更新牙周提示与稳定阈值', before: clinic.periodontalThresholds, after: thresholds });
}
