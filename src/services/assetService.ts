import { db } from '@/data/db';
import type { AssetCategory, ClinicalAsset } from '@/domain/types';
import { createId, nowIso, sha256 } from './id';
import { recordAudit } from './audit';
import { baseFields, BusinessError, queueUpsert, requireActor, requirePermission } from './repository';

const MAX_FILE_BYTES = 2 * 1024 * 1024 * 1024;

export interface AssetInput {
  file: File;
  patientId?: string;
  encounterId?: string;
  category: AssetCategory;
  title?: string;
  examinedAt: string;
  source?: string;
  objectName?: ClinicalAsset['objectName'];
  note?: string;
  toothCodes?: string[];
  /** 关联到具体病历字段（如 auxiliaryExam），便于病历内直接查看。 */
  recordField?: string;
}

export function isSupportedLocalPreview(asset: ClinicalAsset): boolean {
  return asset.mimeType.startsWith('image/') ||
    /\.(stl|ply|obj)$/i.test(asset.fileName) ||
    asset.category === 'REPORT_ATTACHMENT' && asset.mimeType === 'application/pdf';
}

export async function importClinicalAsset(input: AssetInput, actorId: string): Promise<ClinicalAsset> {
  await requireActor(actorId);
  if (input.file.size === 0) throw new BusinessError('EMPTY_FILE', '不能上传空文件。');
  if (input.file.size > MAX_FILE_BYTES) throw new BusinessError('FILE_TOO_LARGE', '单文件超过 2 GB；请通过迁移/设备导入流程处理超大资料。');
  if (input.patientId) {
    const patient = await db.patients.get(input.patientId);
    if (!patient || patient.status !== 'ACTIVE') throw new BusinessError('PATIENT_UNAVAILABLE', '关联患者无效，请重新确认患者身份。');
  }
  if (input.encounterId) {
    const encounter = await db.encounters.get(input.encounterId);
    if (!encounter || (input.patientId && encounter.patientId !== input.patientId)) {
      throw new BusinessError('ENCOUNTER_MISMATCH', '就诊与患者不匹配，请重新核对。');
    }
  }
  const digest = await sha256(input.file);
  const duplicate = await db.assets.where('sha256').equals(digest)
    .and((asset) => !asset.deletedAt
      && (asset.status === 'READY' || asset.status === 'NEEDS_MATCH')
      && (asset.patientId === input.patientId
        // 同一份待关联资料即使本次选择了患者，也应先关联原记录而不是再导入副本。
        || (!asset.patientId && asset.status === 'NEEDS_MATCH')))
    .first();
  if (duplicate) {
    throw new BusinessError('DUPLICATE_FILE', input.patientId
      ? `该患者已有相同文件：${duplicate.title}。为避免重复归档，已停止本次导入。`
      : `待关联资料中已有相同文件：${duplicate.title}。请先在影像列表中核对，避免重复导入。`);
  }
  const timestamp = nowIso();
  const blobId = createId('blob');
  const asset: ClinicalAsset = {
    ...baseFields(),
    patientId: input.patientId || undefined,
    encounterId: input.encounterId || undefined,
    category: input.category,
    title: input.title?.trim() || input.file.name.replace(/\.[^.]+$/, ''),
    examinedAt: input.examinedAt,
    source: input.source?.trim() || '本地上传',
    operatorId: actorId,
    status: input.patientId ? 'READY' : 'NEEDS_MATCH',
    fileName: input.file.name,
    mimeType: input.file.type || 'application/octet-stream',
    size: input.file.size,
    sha256: digest,
    blobId,
    objectName: input.objectName,
    toothCodes: input.toothCodes,
    recordField: input.recordField || undefined,
    note: input.note?.trim() || undefined,
  };
  await db.transaction('rw', db.assets, db.fileBlobs, db.outbox, db.auditEvents, async () => {
    await db.fileBlobs.add({ id: blobId, blob: input.file, fileName: input.file.name, sha256: digest, createdAt: timestamp });
    await db.assets.add(asset);
    await queueUpsert('ClinicalAsset', asset);
    await recordAudit({
      actorId, action: 'CREATE', entityType: 'ClinicalAsset', entityId: asset.id,
      summary: `导入资料 ${asset.fileName}${asset.patientId ? '' : '（待关联患者）'}`,
      after: { category: asset.category, size: asset.size, sha256: digest, patientId: asset.patientId },
    });
  });
  return asset;
}

export async function getAssetBlob(asset: ClinicalAsset): Promise<Blob | null> {
  if (!asset.blobId) return null;
  return (await db.fileBlobs.get(asset.blobId))?.blob ?? null;
}

export async function getAssetObjectUrl(asset: ClinicalAsset): Promise<string | null> {
  const blob = await getAssetBlob(asset);
  return blob ? URL.createObjectURL(blob) : null;
}

export async function matchAssetToPatient(
  assetId: string,
  patientId: string,
  encounterId: string | undefined,
  actorId: string,
): Promise<void> {
  await requireActor(actorId);
  const asset = await db.assets.get(assetId);
  const patient = await db.patients.get(patientId);
  if (!asset || !patient) throw new BusinessError('NOT_FOUND', '资料或患者不存在。');
  if (encounterId) {
    const encounter = await db.encounters.get(encounterId);
    if (!encounter || encounter.patientId !== patientId) throw new BusinessError('ENCOUNTER_MISMATCH', '就诊与患者不匹配。');
  }
  const updated: ClinicalAsset = {
    ...asset, patientId, encounterId, status: 'READY', errorMessage: undefined,
    updatedAt: nowIso(), syncVersion: asset.syncVersion + 1,
  };
  await db.assets.put(updated);
  await queueUpsert('ClinicalAsset', updated);
  await recordAudit({ actorId, action: 'UPDATE', entityType: 'ClinicalAsset', entityId: assetId, summary: `将资料 ${asset.fileName} 关联至 ${patient.name}`, before: asset, after: updated });
}

/** 把已有影像关联到病历字段（传 undefined 取消关联），用于辅助检查引用本次影像。 */
export async function linkAssetToRecordField(
  assetId: string,
  recordField: string | undefined,
  actorId: string,
): Promise<void> {
  await requireActor(actorId);
  const asset = await db.assets.get(assetId);
  if (!asset || asset.deletedAt) throw new BusinessError('NOT_FOUND', '影像不存在或已移除。');
  const updated: ClinicalAsset = {
    ...asset, recordField: recordField || undefined,
    updatedAt: nowIso(), syncVersion: asset.syncVersion + 1,
  };
  await db.assets.put(updated);
  await queueUpsert('ClinicalAsset', updated);
  await recordAudit({
    actorId, action: 'UPDATE', entityType: 'ClinicalAsset', entityId: assetId,
    summary: recordField ? `将影像 ${asset.fileName} 关联到病历` : `取消影像 ${asset.fileName} 的病历关联`,
    before: { recordField: asset.recordField }, after: { recordField: updated.recordField },
  });
}

export async function removeAsset(assetId: string, reason: string, actorId: string): Promise<void> {
  await requirePermission(actorId, 'action.assetDelete', '当前员工没有删除影像或临床资料的权限。');
  if (!reason.trim()) throw new BusinessError('REASON_REQUIRED', '移除资料必须填写原因；医疗原件将保留审计标记。');
  const asset = await db.assets.get(assetId);
  if (!asset) return;
  // 本地版采用软删除，原始 Blob 不立即清除，避免误删造成不可恢复的数据损失。
  const updated = { ...asset, deletedAt: nowIso(), note: `${asset.note ?? ''}\n移除原因：${reason}`.trim(), updatedAt: nowIso() };
  await db.assets.put(updated);
  await recordAudit({ actorId, action: 'DELETE', entityType: 'ClinicalAsset', entityId: assetId, summary: `标记移除资料 ${asset.fileName}：${reason}`, before: asset, after: updated });
}
