import { db } from '@/data/db';
import type { Report, ReportVersion } from '@/domain/types';
import { getVersionSnapshot } from './perioService';
import { createId, nowIso } from './id';
import { recordAudit } from './audit';
import { assertCanSign, baseFields, BusinessError, ConcurrencyError, queueUpsert, requireActor } from './repository';

export interface ReportDraftInput {
  reportId?: string;
  patientId: string;
  encounterId?: string;
  title: string;
  examVersionIds: string[];
  assetIds: string[];
  findings: string;
  diagnosis: string;
  advice: string;
  patientSummary: string;
  followUpDate?: string;
  expectedUpdatedAt?: string;
  revisionReason?: string;
}

async function validateReferencedVersions(examVersionIds: string[]) {
  for (const versionId of examVersionIds) {
    const snapshot = await getVersionSnapshot(versionId);
    if (snapshot.exam.status === 'VOID') {
      throw new BusinessError('EXAM_VOID', `引用的牙周检查 ${snapshot.exam.examNo} 已作废，请移除后再提交。`);
    }
    if (!snapshot.exam.confirmedVersionId || snapshot.exam.confirmedVersionId !== versionId) {
      throw new BusinessError('EXAM_VERSION_NOT_CONFIRMED', `报告只能引用当前有效确认版本；${snapshot.exam.examNo} 的确认版本已更新，请重新选择。`);
    }
  }
}

export async function saveReportDraft(input: ReportDraftInput, actorId: string): Promise<Report> {
  await requireActor(actorId);
  if (!input.title.trim()) throw new BusinessError('TITLE_REQUIRED', '请填写报告标题。');
  const patient = await db.patients.get(input.patientId);
  if (!patient || patient.status !== 'ACTIVE') throw new BusinessError('PATIENT_UNAVAILABLE', '患者无效。');
  const timestamp = nowIso();
  let report: Report;
  let version: ReportVersion;
  let before: Report | undefined;

  await db.transaction('rw', db.reports, db.reportVersions, db.outbox, db.auditEvents, async () => {
    if (input.reportId) {
      before = await db.reports.get(input.reportId);
      if (!before) throw new BusinessError('REPORT_NOT_FOUND', '报告不存在。');
      if (input.expectedUpdatedAt && before.updatedAt !== input.expectedUpdatedAt) throw new ConcurrencyError(before);
      if (!before.currentVersionId) throw new BusinessError('VERSION_NOT_FOUND', '报告版本缺失。');
      const current = await db.reportVersions.get(before.currentVersionId);
      if (!current) throw new BusinessError('VERSION_NOT_FOUND', '报告当前版本不存在。');
      if (['PUBLISHED', 'SIGNED', 'IN_REVIEW'].includes(before.status)) {
        throw new BusinessError('REPORT_LOCKED', '已提交、签署或发布的报告不能直接编辑；请走修订流程。');
      }
      version = {
        ...current,
        examVersionIds: input.examVersionIds,
        assetIds: input.assetIds,
        findings: input.findings,
        diagnosis: input.diagnosis,
        advice: input.advice,
        patientSummary: input.patientSummary,
        rejectionReason: undefined,
        updatedAt: timestamp,
        syncVersion: current.syncVersion + 1,
      };
      report = {
        ...before,
        title: input.title.trim(),
        encounterId: input.encounterId,
        followUpDate: input.followUpDate,
        status: 'DRAFT',
        updatedAt: timestamp,
        syncVersion: before.syncVersion + 1,
      };
    } else {
      const count = await db.reports.where('patientId').equals(input.patientId).count();
      const reportId = createId('rpt');
      const versionId = createId('rpv');
      version = {
        ...baseFields(), id: versionId, reportId, version: 1,
        examVersionIds: input.examVersionIds, assetIds: input.assetIds,
        findings: input.findings, diagnosis: input.diagnosis, advice: input.advice,
        patientSummary: input.patientSummary, createdBy: actorId,
      };
      report = {
        ...baseFields(), id: reportId, patientId: input.patientId, encounterId: input.encounterId,
        reportNo: `RPT-${new Date().getFullYear()}-${String(count + 1).padStart(4, '0')}`,
        title: input.title.trim(), status: 'DRAFT', currentVersionId: versionId,
        authorId: actorId, followUpDate: input.followUpDate,
      };
      await db.reportVersions.add(version);
    }
    await db.reportVersions.put(version!);
    await db.reports.put(report!);
    await queueUpsert('Report', report!);
    await recordAudit({
      actorId, action: input.reportId ? 'UPDATE' : 'CREATE', entityType: 'Report', entityId: report!.id,
      summary: `${input.reportId ? '保存' : '新建'}报告 ${report!.reportNo}`, before, after: report,
    });
  });
  return report!;
}

export async function submitReport(reportId: string, actorId: string): Promise<void> {
  await requireActor(actorId);
  const report = await db.reports.get(reportId);
  if (!report?.currentVersionId) throw new BusinessError('REPORT_NOT_FOUND', '报告或版本不存在。');
  if (report.status !== 'DRAFT') throw new BusinessError('INVALID_STATUS', '只有草稿可以提交审核。');
  const version = await db.reportVersions.get(report.currentVersionId);
  if (!version) throw new BusinessError('VERSION_NOT_FOUND', '报告版本不存在。');
  if (!version.findings.trim() || !version.diagnosis.trim() || !version.advice.trim()) {
    throw new BusinessError('REPORT_INCOMPLETE', '请完整填写检查所见、诊断和医嘱后再提交。');
  }
  await validateReferencedVersions(version.examVersionIds);
  const timestamp = nowIso();
  const updated = { ...report, status: 'IN_REVIEW' as const, updatedAt: timestamp, syncVersion: report.syncVersion + 1 };
  await db.reports.put(updated);
  await db.reportVersions.put({ ...version, submittedAt: timestamp, updatedAt: timestamp });
  await queueUpsert('Report', updated);
  await recordAudit({ actorId, action: 'SUBMIT', entityType: 'Report', entityId: reportId, summary: `提交报告 ${report.reportNo} 审核`, before: report, after: updated });
}

export async function reviewReport(reportId: string, approve: boolean, reason: string, actorId: string): Promise<void> {
  const actor = await requireActor(actorId);
  if (!approve) {
    if (!reason.trim()) throw new BusinessError('REASON_REQUIRED', '驳回必须填写修改意见。');
  } else {
    assertCanSign(actor);
  }
  const report = await db.reports.get(reportId);
  if (!report?.currentVersionId || report.status !== 'IN_REVIEW') throw new BusinessError('INVALID_STATUS', '只有待审核报告可以审核。');
  const version = await db.reportVersions.get(report.currentVersionId);
  if (!version) throw new BusinessError('VERSION_NOT_FOUND', '报告版本不存在。');
  const timestamp = nowIso();
  if (approve) {
    await validateReferencedVersions(version.examVersionIds);
    const updated: Report = { ...report, status: 'SIGNED', signedById: actorId, updatedAt: timestamp, syncVersion: report.syncVersion + 1 };
    await db.reports.put(updated);
    await db.reportVersions.put({ ...version, signedAt: timestamp, updatedAt: timestamp });
    await queueUpsert('Report', updated);
    await recordAudit({ actorId, action: 'SIGN', entityType: 'Report', entityId: reportId, summary: `审核并签署报告 ${report.reportNo}`, before: report, after: updated });
  } else {
    const updated: Report = { ...report, status: 'DRAFT', updatedAt: timestamp, syncVersion: report.syncVersion + 1 };
    await db.reports.put(updated);
    await db.reportVersions.put({ ...version, rejectionReason: reason.trim(), updatedAt: timestamp });
    await recordAudit({ actorId, action: 'REVISE', entityType: 'Report', entityId: reportId, summary: `驳回报告 ${report.reportNo}：${reason}`, before: report, after: updated });
  }
}

export async function publishReport(reportId: string, actorId: string): Promise<void> {
  const actor = await requireActor(actorId);
  assertCanSign(actor);
  const report = await db.reports.get(reportId);
  if (!report?.currentVersionId) throw new BusinessError('REPORT_NOT_FOUND', '报告不存在。');
  if (report.status !== 'SIGNED') throw new BusinessError('INVALID_STATUS', '只有已签署报告可以发布。');
  const version = await db.reportVersions.get(report.currentVersionId);
  if (!version) throw new BusinessError('VERSION_NOT_FOUND', '报告版本不存在。');
  await validateReferencedVersions(version.examVersionIds);
  const timestamp = nowIso();
  const updated: Report = {
    ...report, status: 'PUBLISHED', publishedVersionId: version.id, publishedAt: timestamp,
    updatedAt: timestamp, syncVersion: report.syncVersion + 1,
  };
  await db.reports.put(updated);
  await db.reportVersions.put({ ...version, publishedAt: timestamp, updatedAt: timestamp });
  if (report.followUpDate) {
    const existing = await db.followUps.where('patientId').equals(report.patientId)
      .and((item) => item.type === 'VISIT' && item.dueDate === report.followUpDate && item.status === 'PENDING').first();
    if (!existing) {
      await db.followUps.add({
        ...baseFields(), patientId: report.patientId, encounterId: report.encounterId,
        type: 'VISIT', dueDate: report.followUpDate, status: 'PENDING', assigneeId: report.authorId,
        note: `报告 ${report.reportNo} 复查计划`,
      });
    }
  }
  await queueUpsert('Report', updated);
  await recordAudit({ actorId, action: 'PUBLISH', entityType: 'Report', entityId: reportId, summary: `发布报告 ${report.reportNo}`, before: report, after: updated });
}

export async function revokeReport(reportId: string, reason: string, actorId: string): Promise<void> {
  const actor = await requireActor(actorId);
  assertCanSign(actor);
  if (!reason.trim()) throw new BusinessError('REASON_REQUIRED', '撤回发布必须填写原因。');
  const report = await db.reports.get(reportId);
  if (!report || report.status !== 'PUBLISHED') throw new BusinessError('INVALID_STATUS', '只有已发布报告可以撤回。');
  const timestamp = nowIso();
  const updated: Report = { ...report, status: 'REVOKED', updatedAt: timestamp, syncVersion: report.syncVersion + 1 };
  if (report.publishedVersionId) {
    const version = await db.reportVersions.get(report.publishedVersionId);
    if (version) await db.reportVersions.put({ ...version, revokedAt: timestamp, updatedAt: timestamp });
  }
  await db.reports.put(updated);
  await queueUpsert('Report', updated);
  await recordAudit({ actorId, action: 'REVOKE', entityType: 'Report', entityId: reportId, summary: `撤回报告 ${report.reportNo}：${reason}`, before: report, after: updated });
}

export async function createReportRevision(reportId: string, reason: string, actorId: string): Promise<Report> {
  await requireActor(actorId);
  if (!reason.trim()) throw new BusinessError('REASON_REQUIRED', '修订已发布报告必须填写原因。');
  const report = await db.reports.get(reportId);
  if (!report?.currentVersionId) throw new BusinessError('REPORT_NOT_FOUND', '报告不存在。');
  if (!['PUBLISHED', 'REVOKED'].includes(report.status)) throw new BusinessError('INVALID_STATUS', '只有已发布或已撤回报告需要创建修订版本。');
  const previous = await db.reportVersions.get(report.currentVersionId);
  if (!previous) throw new BusinessError('VERSION_NOT_FOUND', '原报告版本不存在。');
  const timestamp = nowIso();
  const versionId = createId('rpv');
  const version: ReportVersion = {
    ...previous, id: versionId, version: previous.version + 1, reason: reason.trim(),
    createdBy: actorId, submittedAt: undefined, signedAt: undefined, publishedAt: undefined,
    revokedAt: undefined, rejectionReason: undefined, createdAt: timestamp, updatedAt: timestamp, syncVersion: 1,
  };
  const updated: Report = {
    ...report, currentVersionId: versionId, status: 'DRAFT', publishedVersionId: undefined,
    signedById: undefined, publishedAt: undefined, updatedAt: timestamp, syncVersion: report.syncVersion + 1,
  };
  await db.reportVersions.add(version);
  await db.reports.put(updated);
  await queueUpsert('Report', updated);
  await recordAudit({ actorId, action: 'REVISE', entityType: 'Report', entityId: reportId, summary: `创建报告 v${version.version}：${reason}`, before: report, after: updated });
  return updated;
}

export async function getReportDetail(reportId: string) {
  const report = await db.reports.get(reportId);
  if (!report?.currentVersionId) throw new BusinessError('REPORT_NOT_FOUND', '报告不存在。');
  const version = await db.reportVersions.get(report.currentVersionId);
  if (!version) throw new BusinessError('VERSION_NOT_FOUND', '报告版本不存在。');
  const versions = await db.reportVersions.where('reportId').equals(reportId).reverse().sortBy('version');
  const examSnapshots = [];
  for (const id of version.examVersionIds) {
    try { examSnapshots.push(await getVersionSnapshot(id)); } catch { /* 保留缺失引用提示 */ }
  }
  const assets = (await Promise.all(version.assetIds.map((id) => db.assets.get(id)))).filter((item) => !!item);
  return { report, version, versions, examSnapshots, assets };
}
