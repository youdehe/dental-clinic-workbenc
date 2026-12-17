import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { db, DATA_FORMAT_VERSION } from '@/data/db';
import type { AuditEvent } from '@/domain/types';
import { createId, downloadBlob, nowIso, sha256 } from './id';
import { recordAudit } from './audit';
import { baseFields, BusinessError, requirePermission } from './repository';
import { advancePriceSyncEpochInTransaction, PRICE_SYNC_EPOCH_META_KEY } from './officialPriceSyncService';

const MANIFEST_NAME = 'manifest.json';
const DATA_NAME = 'database.json';
const FILES_PREFIX = 'files/';
const BACKUP_KIND = 'clinic-workstation-local-backup';
// 加密备份格式：4 字节魔数 + 16 字节盐 + 12 字节 IV + AES-GCM 密文（含认证标签）。
const ENCRYPTED_MAGIC = 'CLB1';
const PBKDF2_ITERATIONS = 210_000;

function isEncryptedBackup(bytes: Uint8Array): boolean {
  if (bytes.byteLength < 32) return false;
  return strFromU8(bytes.slice(0, 4)) === ENCRYPTED_MAGIC;
}

async function deriveBackupKey(passphrase: string, salt: Uint8Array): Promise<CryptoKey> {
  const keyMaterial = await crypto.subtle.importKey('raw', strToU8(passphrase), 'PBKDF2', false, ['deriveKey']);
  const saltBuffer = new Uint8Array(salt).buffer;
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt: saltBuffer, iterations: PBKDF2_ITERATIONS, hash: 'SHA-256' },
    keyMaterial,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

async function encryptBackupBytes(bytes: Uint8Array, passphrase: string): Promise<Uint8Array> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await deriveBackupKey(passphrase, salt);
  const cipher = new Uint8Array(await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv: new Uint8Array(iv).buffer },
    key,
    new Uint8Array(bytes).buffer,
  ));
  const payload = new Uint8Array(4 + salt.byteLength + iv.byteLength + cipher.byteLength);
  payload.set(strToU8(ENCRYPTED_MAGIC), 0);
  payload.set(salt, 4);
  payload.set(iv, 20);
  payload.set(cipher, 32);
  return payload;
}

async function decryptBackupBytes(payload: Uint8Array, passphrase: string): Promise<Uint8Array> {
  const salt = payload.slice(4, 20);
  const iv = payload.slice(20, 32);
  const cipher = payload.slice(32);
  const key = await deriveBackupKey(passphrase, salt);
  try {
    const plain = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: new Uint8Array(iv).buffer },
      key,
      new Uint8Array(cipher).buffer,
    );
    return new Uint8Array(plain);
  } catch {
    throw new BusinessError('BACKUP_DECRYPT', '备份口令不正确，或文件已被篡改。');
  }
}

interface BackupManifest {
  kind: typeof BACKUP_KIND;
  formatVersion: number;
  appVersion: string;
  exportedAt: string;
  clinicName: string;
  counts: Record<string, number>;
  files: Array<{ id: string; path: string; sha256: string; size: number }>;
  dataSha256: string;
}

function blobFromBytes(bytes: Uint8Array, type = 'application/octet-stream'): Blob {
  // 复制到独立 ArrayBuffer，兼容 TypeScript 5.7 的 Uint8Array 泛型与实际 byteOffset。
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return new Blob([copy.buffer], { type });
}

const TABLE_NAMES = [
  'clinics', 'users', 'patients', 'patientTags', 'familyRelationTypes', 'familyRelations', 'encounters', 'oralExams', 'exams', 'examVersions', 'teeth', 'sites',
  'assets', 'reports', 'reportVersions', 'followUps', 'inventoryItems', 'inventoryMovements', 'inventoryBatches', 'materialCatalog', 'inventoryRecognitionRules',
  'labOrders', 'labProgressEvents', 'labFactories', 'labProjects', 'labFactoryPrices', 'labReconciliations', 'financeTransactions', 'receivables', 'memberships', 'memberAccounts', 'memberLedger', 'memberSettlements', 'memberSettings', 'memberPlans', 'couponTemplates', 'couponInstances', 'couponGrantRules', 'couponGrantRuns', 'treatmentItems', 'technicalRegionalPrices', 'technicalPriceBatches', 'officialPriceNotices', 'technicalPriceSyncStates', 'chargeCategories', 'chargePackages', 'chargeMethods', 'doctorSchedules', 'recordTemplates', 'recordTemplateTypes', 'recordPhrases', 'recordPhraseDirectories', 'consentTemplates', 'encounterConsents', 'consultations', 'auditEvents', 'onlinePlatformProfiles', 'onlineWorkItems', 'taxProfiles', 'taxPeriodInputs', 'taxPolicies', 'routineTaskTemplates', 'routineTasks', 'routineTrainings', 'disinfectionDevices', 'disinfectionCycles', 'disinfectionMonitoring', 'disinfectionReports', 'disinfectionPacks', 'disinfectionUsages', 'disinfectionImports', 'integrationDataSources', 'integrationIngestRuns', 'functionalModules', 'outbox', 'fileBlobs', 'meta',
] as const;

type TableName = typeof TABLE_NAMES[number];

interface BackupData {
  tables: Record<TableName, unknown[]>;
}

export interface BackupProgress {
  stage: string;
  current?: number;
  total?: number;
}

export async function createBackup(
  actorId: string,
  onProgress?: (progress: BackupProgress) => void,
  passphrase?: string,
): Promise<void> {
  await requirePermission(actorId, 'action.dataManage', '当前员工没有导出完整备份的权限。');
  onProgress?.({ stage: '正在读取业务数据' });
  const tables = {} as Record<TableName, unknown[]>;
  const counts: Record<string, number> = {};
  for (const table of TABLE_NAMES) {
    tables[table] = await db[table].toArray();
    counts[table] = tables[table].length;
  }
  const blobs = await db.fileBlobs.toArray();
  const data: BackupData = { tables };
  const dataBytes = strToU8(JSON.stringify(data));
  const dataSha256 = await sha256(blobFromBytes(dataBytes));
  const fileEntries: Record<string, Uint8Array> = { [DATA_NAME]: dataBytes };
  const fileManifest: BackupManifest['files'] = [];

  for (let index = 0; index < blobs.length; index += 1) {
    const item = blobs[index];
    onProgress?.({ stage: '正在打包原始文件', current: index + 1, total: blobs.length });
    const bytes = new Uint8Array(await item.blob.arrayBuffer());
    const path = `${FILES_PREFIX}${encodeURIComponent(item.id)}/${encodeURIComponent(item.fileName)}`;
    fileEntries[path] = bytes;
    fileManifest.push({ id: item.id, path, sha256: item.sha256, size: bytes.byteLength });
  }

  const manifest: BackupManifest = {
    kind: BACKUP_KIND,
    formatVersion: DATA_FORMAT_VERSION,
    appVersion: '0.1.0',
    exportedAt: nowIso(),
    clinicName: '本门诊',
    counts,
    files: fileManifest,
    dataSha256,
  };
  fileEntries[MANIFEST_NAME] = strToU8(JSON.stringify(manifest, null, 2));
  onProgress?.({ stage: '正在压缩与校验' });
  const zipped = zipSync(fileEntries, { level: 6 });
  const encrypted = Boolean(passphrase);
  onProgress?.({ stage: encrypted ? '正在加密备份包' : '正在生成备份包' });
  const payload = passphrase ? await encryptBackupBytes(zipped, passphrase) : zipped;
  const stamp = new Date().toISOString().replaceAll(':', '-').replace(/\.\d{3}Z$/, 'Z');
  downloadBlob(
    new Blob([new Uint8Array(payload).buffer], { type: encrypted ? 'application/octet-stream' : 'application/zip' }),
    `口腔工作台_完整备份_${stamp}${encrypted ? '.clinicbak' : '.clinicbak.zip'}`,
  );
  await recordAudit({
    actorId, action: 'EXPORT', entityType: 'Backup', entityId: manifest.exportedAt,
    summary: `导出完整本地备份（${encrypted ? '已加密' : '未加密'}）：${counts.patients ?? 0} 位患者，${blobs.length} 个原始文件`,
    after: { dataSha256, fileCount: blobs.length, encrypted },
  });
}

export interface BackupInspection {
  manifest: BackupManifest;
  data: BackupData;
  zip: Record<string, Uint8Array>;
}

export async function inspectBackup(file: File, passphrase?: string): Promise<BackupInspection> {
  if (!/\.(zip|clinicbak)$/i.test(file.name)) throw new BusinessError('BACKUP_FORMAT', '请选择由本工作台导出的 .clinicbak 或 .clinicbak.zip 备份文件。');
  const raw = new Uint8Array(await file.arrayBuffer());
  let zipBytes: Uint8Array = raw;
  if (isEncryptedBackup(raw)) {
    if (!passphrase) throw new BusinessError('BACKUP_LOCKED', '该备份已加密，请先填写导出时设置的备份口令。');
    zipBytes = await decryptBackupBytes(raw, passphrase);
  }
  let zip: Record<string, Uint8Array>;
  try { zip = unzipSync(zipBytes); }
  catch { throw new BusinessError('BACKUP_CORRUPT', '备份压缩包无法读取，可能未完整下载、口令错误或已损坏。'); }
  const manifestBytes = zip[MANIFEST_NAME];
  if (!manifestBytes) throw new BusinessError('BACKUP_MANIFEST_MISSING', '备份缺少 manifest.json，不是有效的工作台备份。');
  let manifest: BackupManifest;
  try { manifest = JSON.parse(strFromU8(manifestBytes)); }
  catch { throw new BusinessError('BACKUP_MANIFEST_INVALID', '备份清单无法解析。'); }
  if (manifest.kind !== BACKUP_KIND) throw new BusinessError('BACKUP_KIND', '这不是口腔工作台的备份包。');
  if (manifest.formatVersion > DATA_FORMAT_VERSION) {
    throw new BusinessError('BACKUP_NEWER', `备份格式 v${manifest.formatVersion} 高于当前 v${DATA_FORMAT_VERSION}，请升级工作台后再恢复。`);
  }
  const dataBytes = zip[DATA_NAME];
  if (!dataBytes) throw new BusinessError('BACKUP_DATA_MISSING', '备份缺少数据库文件。');
  const actualHash = await sha256(blobFromBytes(dataBytes));
  if (actualHash !== manifest.dataSha256) throw new BusinessError('BACKUP_HASH', '数据库校验值不一致，备份可能被修改或损坏，已停止恢复。');
  let data: BackupData;
  try { data = JSON.parse(strFromU8(dataBytes)); }
  catch { throw new BusinessError('BACKUP_DATA_INVALID', '备份数据库不是有效 JSON。'); }
  for (const table of TABLE_NAMES) {
    // v1 备份早于库房模块；缺失的新表按空集合兼容，其余核心表仍严格校验。
    if (!Array.isArray(data.tables[table])) {
      if (table === 'inventoryItems' || table === 'inventoryMovements' || table === 'inventoryBatches' || table === 'materialCatalog' || table === 'labOrders' || table === 'labProgressEvents' || table === 'labFactories' || table === 'labProjects' || table === 'labFactoryPrices' || table === 'labReconciliations' || table === 'financeTransactions' || table === 'receivables' || table === 'treatmentItems' || table === 'technicalRegionalPrices' || table === 'technicalPriceBatches' || table === 'officialPriceNotices' || table === 'technicalPriceSyncStates' || table === 'chargeCategories' || table === 'chargePackages' || table === 'chargeMethods' || table === 'recordTemplates' || table === 'recordTemplateTypes' || table === 'recordPhrases' || table === 'recordPhraseDirectories' || table === 'consentTemplates' || table === 'patientTags' || table === 'familyRelationTypes' || table === 'familyRelations' || table === 'oralExams' || table === 'memberships' || table === 'memberAccounts' || table === 'memberLedger' || table === 'memberSettlements' || table === 'memberSettings' || table === 'memberPlans' || table === 'couponTemplates' || table === 'couponInstances' || table === 'couponGrantRules' || table === 'couponGrantRuns' || table === 'onlinePlatformProfiles' || table === 'onlineWorkItems' || table === 'taxProfiles' || table === 'taxPeriodInputs' || table === 'taxPolicies' || table === 'routineTaskTemplates' || table === 'routineTasks' || table === 'routineTrainings' || table === 'disinfectionDevices' || table === 'disinfectionCycles' || table === 'disinfectionMonitoring' || table === 'disinfectionReports' || table === 'disinfectionPacks' || table === 'disinfectionUsages' || table === 'disinfectionImports' || table === 'integrationDataSources' || table === 'integrationIngestRuns' || table === 'functionalModules') {
        data.tables[table] = [];
        continue;
      }
      throw new BusinessError('BACKUP_TABLE_MISSING', `备份缺少数据表 ${table}。`);
    }
  }
  for (const file of manifest.files) {
    const bytes = zip[file.path];
    if (!bytes) throw new BusinessError('BACKUP_FILE_MISSING', `备份缺少原始文件：${file.path}`);
    if (bytes.byteLength !== file.size) throw new BusinessError('BACKUP_FILE_SIZE', `文件大小校验失败：${file.path}`);
    const digest = await sha256(blobFromBytes(bytes));
    if (digest !== file.sha256) throw new BusinessError('BACKUP_FILE_HASH', `原始文件校验失败：${file.path}`);
  }
  return { manifest, data, zip };
}

export async function restoreBackup(
  inspection: BackupInspection,
  actorId: string,
  mode: 'REPLACE' | 'MERGE',
): Promise<void> {
  await requirePermission(actorId, 'action.dataManage', '当前员工没有恢复备份的权限。');
  const { manifest, data, zip } = inspection;
  const timestamp = nowIso();
  const blobs = manifest.files.map((file) => ({
    id: file.id,
    blob: blobFromBytes(zip[file.path]),
    fileName: decodeURIComponent(file.path.split('/')[1] ?? file.id),
    sha256: file.sha256,
    createdAt: timestamp,
  }));

  await db.transaction('rw', db.tables, async () => {
    const localEpochRow = await db.meta.get(PRICE_SYNC_EPOCH_META_KEY);
    const localEpoch = Number(localEpochRow?.value ?? 0);
    const backupMeta = data.tables.meta as Array<{ key?: unknown; value?: unknown }>;
    const backupEpochRow = backupMeta.find((row) => row?.key === PRICE_SYNC_EPOCH_META_KEY);
    const backupEpoch = Number(backupEpochRow?.value ?? 0);
    if (mode === 'REPLACE') {
      for (const table of db.tables) await table.clear();
    }
    await advancePriceSyncEpochInTransaction(Math.max(
      Number.isSafeInteger(localEpoch) ? localEpoch : 0,
      Number.isSafeInteger(backupEpoch) ? backupEpoch : 0,
    ));
    const batchIdMap = new Map<string, string>();
    const noticeIdMap = new Map<string, string>();
    const pendingNoticeRefs: Array<{ table: 'technicalPriceBatches' | 'technicalRegionalPrices'; id: string; noticeId: string }> = [];
    for (const table of TABLE_NAMES) {
      const rows = (data.tables[table] as Array<Record<string, unknown>>)
        // 后续自然键/引用重写只能修改本次恢复副本，失败重试不得污染 inspection.data。
        .map((row) => ({ ...row }))
        .filter((row) => table !== 'meta' || row.key !== PRICE_SYNC_EPOCH_META_KEY);
      if (!rows.length) continue;
      if (mode === 'REPLACE') {
        await (db[table] as unknown as { bulkAdd: (rows: unknown[]) => Promise<void> }).bulkAdd(rows);
      } else {
        // 合并模式按主键幂等写入，保留本机已存在记录，避免旧备份覆盖新病历。
        const tableApi = db[table] as unknown as {
          get: (key: string) => Promise<unknown>;
          where: (index: string) => { equals: (value: unknown) => { first: () => Promise<unknown> } };
          bulkAdd: (rows: unknown[]) => Promise<void>;
        };
        const missing = [];
        for (const row of rows) {
          const record = row as Record<string, unknown>;
          const key = String(table === 'meta' ? record.key : record.id);
          const sameId = await tableApi.get(key);
          if (sameId) {
            if (table === 'technicalPriceBatches') batchIdMap.set(key, key);
            if (table === 'officialPriceNotices') noticeIdMap.set(key, key);
            continue;
          }
          // 主键不同但自然唯一键相同也不能 bulkAdd，否则整次 MERGE 会被 ConstraintError 回滚。
          const naturalIndex = table === 'technicalRegionalPrices' ? '[regionId+treatmentItemId]'
            : table === 'technicalPriceBatches' ? '[regionId+version]'
              : table === 'officialPriceNotices' ? '[regionId+sourceKey]'
                : table === 'technicalPriceSyncStates' ? 'regionId' : undefined;
          const naturalValue = table === 'technicalRegionalPrices' ? [record.regionId, record.treatmentItemId]
            : table === 'technicalPriceBatches' ? [record.regionId, record.version]
              : table === 'officialPriceNotices' ? [record.regionId, record.sourceKey]
                : table === 'technicalPriceSyncStates' ? record.regionId : undefined;
          if (naturalIndex && naturalValue !== undefined) {
            const existingNatural = await tableApi.where(naturalIndex).equals(naturalValue).first() as { id?: string } | undefined;
            if (existingNatural?.id) {
              if (table === 'technicalPriceBatches') batchIdMap.set(String(record.id), existingNatural.id);
              if (table === 'officialPriceNotices') noticeIdMap.set(String(record.id), existingNatural.id);
              continue;
            }
          }
          if (table === 'officialPriceNotices' && record.importedBatchId) {
            record.importedBatchId = batchIdMap.get(String(record.importedBatchId))
              ?? (await db.technicalPriceBatches.get(String(record.importedBatchId)) ? String(record.importedBatchId) : undefined);
          }
          if ((table === 'technicalPriceBatches' || table === 'technicalRegionalPrices') && record.noticeId) {
            pendingNoticeRefs.push({ table, id: String(record.id), noticeId: String(record.noticeId) });
            delete record.noticeId;
          }
          if (table === 'technicalPriceBatches') batchIdMap.set(String(record.id), String(record.id));
          if (table === 'officialPriceNotices') noticeIdMap.set(String(record.id), String(record.id));
          missing.push(row);
        }
        if (missing.length) await tableApi.bulkAdd(missing);
      }
    }
    if (mode === 'MERGE') {
      for (const ref of pendingNoticeRefs) {
        const targetNoticeId = noticeIdMap.get(ref.noticeId)
          ?? (await db.officialPriceNotices.get(ref.noticeId) ? ref.noticeId : undefined);
        await db[ref.table].update(ref.id, { noticeId: targetNoticeId });
      }
    }
    if (blobs.length) await db.fileBlobs.bulkPut(blobs);
    // 保留事务开头写入的新纪元，不被备份中的旧 meta 覆盖。
    await db.meta.put({ key: 'lastRestoredAt', value: timestamp });
    await db.meta.put({ key: 'lastRestoreMode', value: mode });
  });

  await recordAudit({
    actorId, action: 'RESTORE', entityType: 'Backup', entityId: manifest.exportedAt,
    summary: `${mode === 'REPLACE' ? '完整替换恢复' : '增量合并恢复'}备份：${manifest.exportedAt}`,
    after: { counts: manifest.counts, mode }, source: 'RESTORE',
  });
}

// 供未来服务器迁移使用：将脱敏后的业务数据导出为标准 JSON，不含文件 Blob。
export async function exportMigrationJson(actorId: string): Promise<void> {
  await requirePermission(actorId, 'action.dataManage', '当前员工没有导出迁移数据的权限。');
  const tables = {} as Record<TableName, unknown[]>;
  for (const table of TABLE_NAMES) tables[table] = await db[table].toArray();
  const payload = { formatVersion: DATA_FORMAT_VERSION, exportedAt: nowIso(), tenantId: 'local-tenant', tables };
  downloadBlob(new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' }), `口腔工作台_云端迁移数据_${todayStamp()}.json`);
  await recordAudit({ actorId, action: 'EXPORT', entityType: 'Migration', entityId: createId(), summary: '导出云端迁移 JSON（不含原始文件）' });
}

export function backupWarning(mode: 'REPLACE' | 'MERGE'): string {
  return mode === 'REPLACE'
    ? '完整替换会清空当前浏览器中的全部业务数据与原始文件，再恢复备份内容。此操作不可撤销，请先导出当前数据。'
    : '合并只补入本机不存在的主键记录，不覆盖当前已有记录。若备份是同一患者的旧版本，合并后仍需人工核对，不能视为时间点回滚。';
}

function todayStamp() {
  return new Date().toISOString().slice(0, 10);
}

export function emptyRestoreAudit(): AuditEvent | null { return null; }

export const backupBaseFields = baseFields;
