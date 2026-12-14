import { db } from '@/data/db';
import type { Consultation, ConsultationDealIntent } from '@/domain/types';
import { nowIso } from './id';
import { BusinessError, baseFields, queueUpsert } from './repository';
import { recordAudit } from './audit';

export interface ConsultationInput {
  patientId: string;
  visitedAt: string;
  project?: string;
  chiefComplaint?: string;
  consultantId?: string;
  intraoral?: string;
  suggestion?: string;
  feePlan?: string;
  pendingPlan?: string;
  communication?: string;
  lostReason?: string;
  dealIntent?: ConsultationDealIntent;
  intentNote?: string;
  note?: string;
}

function normalize(input: ConsultationInput) {
  const trim = (value?: string) => value?.trim() || undefined;
  return {
    patientId: input.patientId,
    visitedAt: input.visitedAt,
    project: trim(input.project),
    chiefComplaint: trim(input.chiefComplaint),
    consultantId: input.consultantId || undefined,
    intraoral: trim(input.intraoral),
    suggestion: trim(input.suggestion),
    feePlan: trim(input.feePlan),
    pendingPlan: trim(input.pendingPlan),
    communication: trim(input.communication),
    lostReason: trim(input.lostReason),
    dealIntent: input.dealIntent || undefined,
    intentNote: trim(input.intentNote),
    note: trim(input.note),
  };
}

/** 新建或修改一条咨询记录；before / after 均写入审计，便于追溯改动。 */
export async function saveConsultation(
  input: ConsultationInput,
  actorId: string,
  id?: string,
): Promise<Consultation> {
  if (!input.patientId) throw new BusinessError('PATIENT_REQUIRED', '请先选择患者。');
  if (!input.visitedAt || Number.isNaN(new Date(input.visitedAt).getTime())) {
    throw new BusinessError('VISIT_AT_INVALID', '请选择有效的就诊日期。');
  }
  if (!input.project) throw new BusinessError('PROJECT_REQUIRED', '请选择咨询项目。');
  if (!input.consultantId) throw new BusinessError('CONSULTANT_REQUIRED', '请选择咨询师。');

  const timestamp = nowIso();
  const fields = normalize(input);
  let saved: Consultation;
  let before: Consultation | undefined;

  await db.transaction('rw', db.consultations, db.outbox, async () => {
    if (id) {
      before = await db.consultations.get(id);
      if (!before) throw new BusinessError('CONSULTATION_NOT_FOUND', '咨询记录不存在或已删除。');
      saved = { ...before, ...fields, updatedAt: timestamp, syncVersion: before.syncVersion + 1 };
    } else {
      saved = { ...baseFields(), ...fields };
    }
    await db.consultations.put(saved);
    await queueUpsert('Consultation', saved);
  });
  await recordAudit({
    actorId,
    action: before ? 'UPDATE' : 'CREATE',
    entityType: 'Consultation',
    entityId: saved!.id,
    summary: `${before ? '修改' : '新建'}咨询记录 · ${fields.project}`,
    before,
    after: saved!,
  });
  return saved!;
}

export async function removeConsultation(id: string, actorId: string): Promise<void> {
  const before = await db.consultations.get(id);
  if (!before) return;
  const timestamp = nowIso();
  const after: Consultation = { ...before, deletedAt: timestamp, updatedAt: timestamp, syncVersion: before.syncVersion + 1 };
  await db.transaction('rw', db.consultations, db.outbox, async () => {
    await db.consultations.put(after);
    await queueUpsert('Consultation', after);
  });
  await recordAudit({
    actorId,
    action: 'DELETE',
    entityType: 'Consultation',
    entityId: id,
    summary: `删除咨询记录 · ${before.project ?? ''}`,
    before,
    after,
  });
}

export const CONSULT_DEAL_INTENT_LABELS: Record<ConsultationDealIntent, string> = {
  HIGH: '高',
  MEDIUM: '中',
  LOW: '低',
  NONE: '未成交',
};
