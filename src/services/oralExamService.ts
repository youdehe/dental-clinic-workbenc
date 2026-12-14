import { db } from '@/data/db';
import type { OralExam, OralFindingKind, OralToothFinding } from '@/domain/types';
import { PERMANENT_TEETH } from '@/domain/labels';
import { nowIso } from './id';
import { recordAudit } from './audit';
import { baseFields, BusinessError, ConcurrencyError, queueUpsert, requireActor } from './repository';

const FINDING_KINDS: OralFindingKind[] = [
  'CARIES', 'DEFECT', 'MISSING', 'IMPLANT', 'CROWN', 'ROOT_CANAL', 'WISDOM', 'OTHER',
];

export interface SaveOralExamInput {
  id?: string;
  expectedUpdatedAt?: string;
  patientId: string;
  encounterId?: string;
  examinedAt: string;
  examinerId: string;
  findings: Record<string, OralToothFinding[]>;
  allNormal?: boolean;
  note?: string;
}

function normalizeFindings(findings: Record<string, OralToothFinding[]>): Record<string, OralToothFinding[]> {
  const normalized: Record<string, OralToothFinding[]> = {};
  for (const [rawCode, rawItems] of Object.entries(findings)) {
    const code = rawCode.trim();
    if (!PERMANENT_TEETH.includes(code)) {
      throw new BusinessError('TOOTH_INVALID', `牙位 ${code} 不是有效的 FDI 恒牙位。`);
    }
    if (!Array.isArray(rawItems)) continue;
    const seen = new Set<OralFindingKind>();
    const items: OralToothFinding[] = [];
    for (const item of rawItems) {
      if (!FINDING_KINDS.includes(item.kind) || seen.has(item.kind)) continue;
      seen.add(item.kind);
      const surface = item.surface?.trim().slice(0, 40) || undefined;
      const note = item.note?.trim().slice(0, 300) || undefined;
      items.push({ kind: item.kind, surface, note });
    }
    if (items.length) normalized[code] = items;
  }
  return normalized;
}

export async function saveOralExam(input: SaveOralExamInput, actorId: string): Promise<OralExam> {
  await requireActor(actorId);
  const patient = await db.patients.get(input.patientId);
  if (!patient || patient.status !== 'ACTIVE') {
    throw new BusinessError('PATIENT_UNAVAILABLE', '请选择有效患者。');
  }
  if (!input.examinedAt || Number.isNaN(new Date(input.examinedAt).getTime())) {
    throw new BusinessError('DATE_INVALID', '请选择有效的检查日期。');
  }
  if (!input.examinerId) throw new BusinessError('EXAMINER_REQUIRED', '请选择检查医生。');
  const examiner = await db.users.get(input.examinerId);
  if (!examiner?.active) throw new BusinessError('EXAMINER_INACTIVE', '检查医生不存在或已停用。');
  if (input.encounterId) {
    const encounter = await db.encounters.get(input.encounterId);
    if (!encounter || encounter.patientId !== input.patientId) {
      throw new BusinessError('ENCOUNTER_INVALID', '关联就诊不存在或不属于当前患者。');
    }
  }

  const findings = normalizeFindings(input.findings);
  const note = input.note?.trim() || undefined;
  const hasFindings = Object.keys(findings).length > 0;
  if (!hasFindings && !input.allNormal && !note) {
    throw new BusinessError('ORAL_EXAM_EMPTY', '请标记检查所见、填写备注，或明确勾选“本次牙体未见异常”。');
  }
  if (hasFindings && input.allNormal) {
    throw new BusinessError('ORAL_EXAM_CONFLICT', '已有牙位异常标记时，不能同时勾选“未见异常”。');
  }

  const timestamp = nowIso();
  let saved: OralExam;
  let before: OralExam | undefined;

  await db.transaction('rw', [db.oralExams, db.outbox, db.auditEvents], async () => {
    if (input.id) {
      before = await db.oralExams.get(input.id);
      if (!before || before.patientId !== input.patientId) {
        throw new BusinessError('ORAL_EXAM_NOT_FOUND', '口腔检查记录不存在或不属于当前患者。');
      }
      if (input.expectedUpdatedAt && before.updatedAt !== input.expectedUpdatedAt) {
        throw new ConcurrencyError(before);
      }
      saved = {
        ...before,
        encounterId: input.encounterId || undefined,
        examinedAt: input.examinedAt,
        examinerId: input.examinerId,
        findings,
        allNormal: !!input.allNormal,
        note,
        updatedAt: timestamp,
        syncVersion: before.syncVersion + 1,
      };
    } else {
      saved = {
        ...baseFields(),
        patientId: input.patientId,
        encounterId: input.encounterId || undefined,
        examinedAt: input.examinedAt,
        examinerId: input.examinerId,
        findings,
        allNormal: !!input.allNormal,
        note,
      };
    }
    await db.oralExams.put(saved);
    await queueUpsert('OralExam', saved);
    await recordAudit({
      actorId,
      action: input.id ? 'UPDATE' : 'CREATE',
      entityType: 'OralExam',
      entityId: saved.id,
      summary: `${input.id ? '更新' : '保存'} ${patient.name} 的口腔检查，${Object.keys(findings).length} 个牙位有标记`,
      before,
      after: saved,
    });
  });

  return saved!;
}
