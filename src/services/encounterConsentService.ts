import { db } from '@/data/db';
import type { ConsentCategory, EncounterConsent } from '@/domain/types';
import { nowIso } from './id';
import { recordAudit } from './audit';
import { baseFields, BusinessError, queueUpsert, requireActor } from './repository';

/** 打印同意书时留存模板快照，作为本次病历中的一份文书记录。 */
export async function recordConsentPrint(input: {
  encounterId: string;
  templateId: string;
  actorId: string;
}): Promise<EncounterConsent> {
  const actor = await requireActor(input.actorId);
  const encounter = await db.encounters.get(input.encounterId);
  if (!encounter) throw new BusinessError('ENCOUNTER_NOT_FOUND', '本次就诊不存在，无法保存知情同意书。');
  const template = await db.consentTemplates.get(input.templateId);
  if (!template || !template.active) throw new BusinessError('CONSENT_TEMPLATE_UNAVAILABLE', '所选同意书模板不存在或已停用。');

  const saved: EncounterConsent = {
    ...baseFields(),
    patientId: encounter.patientId,
    encounterId: encounter.id,
    templateId: template.id,
    templateName: template.name,
    category: template.category,
    templateVersion: template.version,
    contentSnapshot: template.content,
    printedAt: nowIso(),
    printedBy: actor.id,
    assetIds: [],
  };
  await db.encounterConsents.add(saved);
  await queueUpsert('EncounterConsent', saved);
  await recordAudit({
    actorId: actor.id, action: 'EXPORT', entityType: 'EncounterConsent', entityId: saved.id,
    summary: `打印知情同意书：${template.name}`,
    after: { encounterId: encounter.id, templateId: template.id, version: template.version },
  });
  return saved;
}

/** 签署照片导入后追加到本次同意书；照片本体仍走统一影像资产与备份链路。 */
export async function addConsentAssets(
  consentId: string,
  assetIds: string[],
  actorId: string,
): Promise<void> {
  await requireActor(actorId);
  const consent = await db.encounterConsents.get(consentId);
  if (!consent || consent.deletedAt) throw new BusinessError('CONSENT_NOT_FOUND', '本次知情同意书记录不存在。');
  const nextIds = [...new Set([...consent.assetIds, ...assetIds])];
  if (nextIds.length === consent.assetIds.length) return;
  const updated: EncounterConsent = {
    ...consent,
    assetIds: nextIds,
    updatedAt: nowIso(),
    syncVersion: consent.syncVersion + 1,
  };
  await db.encounterConsents.put(updated);
  await queueUpsert('EncounterConsent', updated);
  await recordAudit({
    actorId, action: 'UPDATE', entityType: 'EncounterConsent', entityId: consentId,
    summary: `关联 ${assetIds.length} 张签署同意书照片`,
    before: { assetIds: consent.assetIds }, after: { assetIds: nextIds },
  });
}

/** 解除某张照片与同意书的关联；不删除影像资产，避免误删患者病历资料。 */
export async function removeConsentAsset(
  consentId: string,
  assetId: string,
  actorId: string,
): Promise<void> {
  await requireActor(actorId);
  const consent = await db.encounterConsents.get(consentId);
  if (!consent) return;
  const updated: EncounterConsent = {
    ...consent,
    assetIds: consent.assetIds.filter((id) => id !== assetId),
    updatedAt: nowIso(),
    syncVersion: consent.syncVersion + 1,
  };
  await db.encounterConsents.put(updated);
  await queueUpsert('EncounterConsent', updated);
  await recordAudit({
    actorId, action: 'UPDATE', entityType: 'EncounterConsent', entityId: consentId,
    summary: '移除知情同意书签署照片关联',
    before: { assetIds: consent.assetIds }, after: { assetIds: updated.assetIds },
  });
}
