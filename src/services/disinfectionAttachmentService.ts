import { db } from '@/data/db';
import type { DisinfectionAttachment, DisinfectionAttachmentKind } from '@/domain/disinfection';
import { createId, downloadBlob, nowIso, sha256 } from './id';
import { BusinessError, queueUpsert, requireActor } from './repository';
import { recordAudit } from './audit';

export const MAX_DISINFECTION_ATTACHMENT_BYTES = 20 * 1024 * 1024;

export interface PendingDisinfectionAttachment {
  /** 新选择文件的临时键；尚未保存时用于精确编辑每一行。 */
  localId?: string;
  file: File;
  kind: DisinfectionAttachmentKind;
  caption?: string;
  capturedAt?: string;
}

export interface AttachmentMetadataInput {
  kind: DisinfectionAttachmentKind;
  caption?: string;
  capturedAt?: string;
}

export type DisinfectionAttachmentOwnerType = 'CYCLE' | 'MONITORING' | 'PACK' | 'USAGE';

const CAPTION_MAX_LENGTH = 500;

export function normalizeAttachmentCaption(value: string | undefined): string | undefined {
  const caption = value?.trim();
  if (!caption) return undefined;
  if (caption.length > CAPTION_MAX_LENGTH) throw new BusinessError('CAPTION_TOO_LONG', `每张凭证说明最多 ${CAPTION_MAX_LENGTH} 个字。`);
  return caption;
}

export function normalizeAttachmentCapturedAt(value: string | undefined): string | undefined {
  const capturedAt = value?.trim();
  if (!capturedAt) return undefined;
  if (!/^\d{4}-\d{2}-\d{2}([T ]\d{2}:\d{2})?$/.test(capturedAt) || Number.isNaN(new Date(capturedAt).getTime())) {
    throw new BusinessError('CAPTURED_AT_INVALID', '照片拍摄 / 记录时间格式不正确。');
  }
  return capturedAt.slice(0, 16).replace(' ', 'T');
}

/** 在业务记录保存前写入原始文件；调用方负责随后把元数据挂到对应记录。 */
export async function storeDisinfectionAttachments(
  files: PendingDisinfectionAttachment[] | undefined,
  actorId: string,
): Promise<DisinfectionAttachment[]> {
  if (!files?.length) return [];
  const timestamp = nowIso();
  const result: DisinfectionAttachment[] = [];
  for (const item of files) {
    const file = item.file;
    if (file.size === 0) throw new BusinessError('EMPTY_FILE', `凭证 ${file.name} 为空文件。`);
    if (file.size > MAX_DISINFECTION_ATTACHMENT_BYTES) {
      throw new BusinessError('FILE_TOO_LARGE', `凭证 ${file.name} 超过 20 MB，请压缩照片或拆分文件后重试。`);
    }
    const digest = await sha256(file);
    const blobId = createId('disinfection-blob');
    await db.fileBlobs.add({
      id: blobId,
      blob: file,
      fileName: file.name,
      sha256: digest,
      createdAt: timestamp,
    });
    result.push({
      id: createId('disinfection-file'),
      blobId,
      fileName: file.name,
      mimeType: file.type || 'application/octet-stream',
      size: file.size,
      sha256: digest,
      kind: item.kind,
      caption: normalizeAttachmentCaption(item.caption),
      capturedAt: normalizeAttachmentCapturedAt(item.capturedAt),
      uploadedById: actorId,
      uploadedAt: timestamp,
    });
  }
  return result;
}

export async function getDisinfectionAttachmentBlob(attachment: DisinfectionAttachment): Promise<Blob> {
  const row = await db.fileBlobs.get(attachment.blobId);
  if (!row) throw new BusinessError('FILE_MISSING', `凭证 ${attachment.fileName} 的原件不存在，请从备份恢复后重试。`);
  return row.blob;
}

export async function getDisinfectionAttachmentUrl(attachment: DisinfectionAttachment): Promise<string> {
  const blob = await getDisinfectionAttachmentBlob(attachment);
  return URL.createObjectURL(blob);
}

export async function downloadDisinfectionAttachment(attachment: DisinfectionAttachment): Promise<void> {
  const blob = await getDisinfectionAttachmentBlob(attachment);
  downloadBlob(blob, attachment.fileName);
}

interface AttachmentOwnerRow {
  id: string;
  attachments?: DisinfectionAttachment[];
  updatedAt: string;
  syncVersion: number;
}

interface AttachmentOwnerTable {
  get(id: string): Promise<AttachmentOwnerRow | undefined>;
  put(row: AttachmentOwnerRow): Promise<unknown>;
}

// Dexie 的 put 使用 InsertType 泛型；此处先读取完整行再展开，仅更新附件元数据。
function asAttachmentOwnerTable(table: unknown): AttachmentOwnerTable {
  return table as AttachmentOwnerTable;
}

async function updateOwnerAttachmentMetadata(
  table: AttachmentOwnerTable,
  syncEntityType: string,
  ownerLabel: string,
  ownerId: string,
  attachmentId: string,
  input: AttachmentMetadataInput,
  actorId: string,
): Promise<DisinfectionAttachment> {
  const before = await table.get(ownerId);
  if (!before || (before as { deletedAt?: string }).deletedAt) throw new BusinessError('OWNER_NOT_FOUND', `${ownerLabel}不存在或已删除。`);
  const original = before.attachments?.find((item) => item.id === attachmentId);
  if (!original) throw new BusinessError('ATTACHMENT_NOT_FOUND', '凭证不存在，可能尚未保存或已随记录移除。');
  const metadata = {
    kind: input.kind,
    caption: normalizeAttachmentCaption(input.caption),
    capturedAt: normalizeAttachmentCapturedAt(input.capturedAt),
  };
  if (original.kind === metadata.kind && original.caption === metadata.caption && original.capturedAt === metadata.capturedAt) return original;
  const timestamp = nowIso();
  const updatedAttachment: DisinfectionAttachment = {
    ...original, ...metadata, editedById: actorId, editedAt: timestamp,
  };
  const updated = {
    ...before,
    attachments: before.attachments?.map((item) => item.id === attachmentId ? updatedAttachment : item),
    updatedAt: timestamp,
    syncVersion: before.syncVersion + 1,
  };
  await table.put(updated);
  await queueUpsert(syncEntityType, updated);
  await recordAudit({
    actorId,
    action: 'UPDATE',
    entityType: 'DisinfectionAttachment',
    entityId: attachmentId,
    summary: `修改${ownerLabel}凭证 ${original.fileName} 的类型、说明或拍摄时间`,
    before: { attachmentId, fileName: original.fileName, kind: original.kind, caption: original.caption, capturedAt: original.capturedAt },
    after: { attachmentId, fileName: original.fileName, ...metadata },
  });
  return updatedAttachment;
}

export async function updateDisinfectionAttachmentMetadata(
  ownerType: DisinfectionAttachmentOwnerType,
  ownerId: string,
  attachmentId: string,
  input: AttachmentMetadataInput,
  actorId: string,
): Promise<DisinfectionAttachment> {
  await requireActor(actorId);
  if (ownerType === 'CYCLE') return updateOwnerAttachmentMetadata(asAttachmentOwnerTable(db.disinfectionCycles), 'DisinfectionCycle', '消毒批次', ownerId, attachmentId, input, actorId);
  if (ownerType === 'MONITORING') return updateOwnerAttachmentMetadata(asAttachmentOwnerTable(db.disinfectionMonitoring), 'DisinfectionMonitoring', '监测记录', ownerId, attachmentId, input, actorId);
  if (ownerType === 'PACK') return updateOwnerAttachmentMetadata(asAttachmentOwnerTable(db.disinfectionPacks), 'DisinfectionPack', '器械包', ownerId, attachmentId, input, actorId);
  return updateOwnerAttachmentMetadata(asAttachmentOwnerTable(db.disinfectionUsages), 'DisinfectionUsage', '使用登记', ownerId, attachmentId, input, actorId);
}

export async function appendCycleAttachments(
  cycleId: string,
  files: PendingDisinfectionAttachment[],
  actorId: string,
) {
  await requireActor(actorId);
  const before = await db.disinfectionCycles.get(cycleId);
  if (!before || before.deletedAt) throw new BusinessError('CYCLE_NOT_FOUND', '消毒批次不存在。');
  const attachments = await storeDisinfectionAttachments(files, actorId);
  if (!attachments.length) throw new BusinessError('FILE_REQUIRED', '请先选择照片或文件。');
  const updated = {
    ...before,
    attachments: [...(before.attachments ?? []), ...attachments],
    updatedAt: nowIso(),
    syncVersion: before.syncVersion + 1,
  };
  await db.disinfectionCycles.put(updated);
  await recordAudit({
    actorId, action: 'CREATE', entityType: 'DisinfectionCycleAttachment', entityId: cycleId,
    summary: `为批次 ${before.cycleNo} 追加 ${attachments.length} 份凭证`,
    before: { attachmentCount: before.attachments?.length ?? 0 },
    after: { attachmentCount: updated.attachments.length, files: attachments.map(({ id, fileName, sha256 }) => ({ id, fileName, sha256 })) },
  });
  await queueUpsert('DisinfectionCycle', updated);
  return updated;
}

export async function appendPackAttachments(
  packId: string,
  files: PendingDisinfectionAttachment[],
  actorId: string,
) {
  await requireActor(actorId);
  const before = await db.disinfectionPacks.get(packId);
  if (!before || before.deletedAt) throw new BusinessError('PACK_NOT_FOUND', '器械包不存在。');
  const attachments = await storeDisinfectionAttachments(files, actorId);
  if (!attachments.length) throw new BusinessError('FILE_REQUIRED', '请先选择照片或文件。');
  const updated = {
    ...before,
    attachments: [...(before.attachments ?? []), ...attachments],
    updatedAt: nowIso(), syncVersion: before.syncVersion + 1,
  };
  await db.disinfectionPacks.put(updated);
  await recordAudit({ actorId, action: 'CREATE', entityType: 'DisinfectionPackAttachment', entityId: packId, summary: `为器械包 ${before.packNo} 追加 ${attachments.length} 份凭证`, after: { attachmentCount: updated.attachments.length } });
  await queueUpsert('DisinfectionPack', updated);
  return updated;
}

export async function appendUsageAttachments(
  usageId: string,
  files: PendingDisinfectionAttachment[],
  actorId: string,
) {
  await requireActor(actorId);
  const before = await db.disinfectionUsages.get(usageId);
  if (!before || before.deletedAt) throw new BusinessError('USAGE_NOT_FOUND', '使用登记不存在。');
  const attachments = await storeDisinfectionAttachments(files, actorId);
  if (!attachments.length) throw new BusinessError('FILE_REQUIRED', '请先选择照片或文件。');
  const updated = {
    ...before,
    attachments: [...(before.attachments ?? []), ...attachments],
    updatedAt: nowIso(), syncVersion: before.syncVersion + 1,
  };
  await db.disinfectionUsages.put(updated);
  await recordAudit({ actorId, action: 'CREATE', entityType: 'DisinfectionUsageAttachment', entityId: usageId, summary: `为器械包使用登记追加 ${attachments.length} 份凭证`, after: { attachmentCount: updated.attachments.length } });
  await queueUpsert('DisinfectionUsage', updated);
  return updated;
}

export async function appendMonitoringAttachments(
  monitoringId: string,
  files: PendingDisinfectionAttachment[],
  actorId: string,
): Promise<void> {
  await requireActor(actorId);
  const before = await db.disinfectionMonitoring.get(monitoringId);
  if (!before || before.deletedAt) throw new BusinessError('MONITORING_NOT_FOUND', '监测记录不存在。');
  const attachments = await storeDisinfectionAttachments(files, actorId);
  if (!attachments.length) throw new BusinessError('FILE_REQUIRED', '请先选择照片或文件。');
  const updated = {
    ...before,
    attachments: [...(before.attachments ?? []), ...attachments],
    updatedAt: nowIso(),
    syncVersion: before.syncVersion + 1,
  };
  await db.disinfectionMonitoring.put(updated);
  await recordAudit({
    actorId, action: 'CREATE', entityType: 'DisinfectionMonitoringAttachment', entityId: monitoringId,
    summary: `为监测 ${before.monitoringNo} 追加 ${attachments.length} 份凭证`,
    before: { attachmentCount: before.attachments?.length ?? 0 },
    after: { attachmentCount: updated.attachments.length, files: attachments.map(({ id, fileName, sha256 }) => ({ id, fileName, sha256 })) },
  });
  await queueUpsert('DisinfectionMonitoring', updated);
}
