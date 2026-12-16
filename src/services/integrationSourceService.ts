import { db } from '@/data/db';
import type { FunctionalModule, IntegrationDataSource } from '@/domain/integration';
import { baseFields, BusinessError, queueUpsert, requirePermission } from './repository';
import { recordAudit } from './audit';
import { nowIso } from './id';

export interface IntegrationSourceInput {
  id?: string;
  name: string;
  provider: string;
  kind: IntegrationDataSource['kind'];
  location: string;
  credential?: string;
  enabled: boolean;
  autoReadOnLeave: boolean;
  recursive: boolean;
}

export interface FunctionalModuleInput {
  id?: string;
  name: string;
  description?: string;
  entryUrl: string;
  enabled: boolean;
  sortOrder: number;
}

export function normalizeNetworkLocation(value: string): string {
  const trimmed = value.trim();
  const expanded = trimmed
    .replaceAll('{patientId}', 'sample')
    .replaceAll('{externalPatientId}', 'sample')
    .replaceAll('{chartNo}', 'sample')
    .replaceAll('{encounterId}', 'sample')
    .replaceAll('{date}', '2026-12-15');
  const url = new URL(expanded);
  if (!['http:', 'https:'].includes(url.protocol)) throw new Error('网络地址仅支持 HTTP 或 HTTPS。');
  if (url.username || url.password) throw new Error('请不要把账号、密码或访问密钥写在网络地址中。');
  return trimmed;
}

export function validateSourceLocation(kind: IntegrationDataSource['kind'], value: string): string | null {
  const location = value.trim();
  if (!location) return '请填写本机目录、UNC 共享路径或 HTTP(S) 网络地址。';
  if (kind === 'LOCAL_PATH') {
    const windowsAbsolute = /^(?:[a-zA-Z]:[\\/]|\\\\[^\\/:*?"<>|]+\\[^\\/:*?"<>|]+)/;
    if (!windowsAbsolute.test(location) && !location.startsWith('/')) {
      return '请填写绝对路径，例如 D:\\设备导出\\患者资料，或 \\\\服务器\\共享目录。';
    }
    return null;
  }
  try { normalizeNetworkLocation(location); } catch { return '网络地址格式不正确，请填写完整的 HTTP(S) URL；患者参数可使用 {chartNo} 等占位符。'; }
  return null;
}

export async function saveIntegrationSource(input: IntegrationSourceInput, actorId: string): Promise<IntegrationDataSource> {
  await requirePermission(actorId, 'action.integrationManage', '当前员工无权维护第三方数据接入。');
  const name = input.name.trim();
  if (!name) throw new BusinessError('SOURCE_NAME_REQUIRED', '请填写数据源名称。');
  if (name.length > 60) throw new BusinessError('SOURCE_NAME_TOO_LONG', '数据源名称不能超过 60 个字。');
  const locationError = validateSourceLocation(input.kind, input.location);
  if (locationError) throw new BusinessError('SOURCE_LOCATION_INVALID', locationError);

  const timestamp = nowIso();
  let saved: IntegrationDataSource;
  let before: IntegrationDataSource | undefined;
  await db.transaction('rw', db.integrationDataSources, db.outbox, db.auditEvents, async () => {
    if (input.id) {
      before = await db.integrationDataSources.get(input.id);
      if (!before || before.deletedAt) throw new BusinessError('SOURCE_NOT_FOUND', '数据源不存在或已删除。');
      saved = {
        ...before,
        name,
        provider: input.provider,
        kind: input.kind,
        location: input.location.trim(),
        credential: input.credential || before.credential,
        enabled: input.enabled,
        autoReadOnLeave: input.autoReadOnLeave,
        recursive: input.recursive,
        updatedAt: timestamp,
        syncVersion: before.syncVersion + 1,
      };
    } else {
      saved = {
        ...baseFields(),
        name,
        provider: input.provider,
        kind: input.kind,
        location: input.location.trim(),
        credential: input.credential || undefined,
        enabled: input.enabled,
        autoReadOnLeave: input.autoReadOnLeave,
        recursive: input.recursive,
      };
    }
    await db.integrationDataSources.put(saved);
    const { credential: _credential, ...syncSafeSource } = saved;
    await queueUpsert('IntegrationDataSource', syncSafeSource);
    await recordAudit({
      actorId, action: input.id ? 'UPDATE' : 'CREATE', entityType: 'IntegrationDataSource', entityId: saved.id,
      summary: `${input.id ? '更新' : '新增'}第三方数据源：${saved.name}（${saved.kind === 'LOCAL_PATH' ? '本地/共享目录' : '网络地址'}）`,
      before: before ? { ...before, credential: undefined, hasCredential: Boolean(before.credential) } : undefined,
      after: { ...saved, credential: undefined, hasCredential: Boolean(saved.credential) },
    });
  });
  return saved!;
}

export async function clearSourceCredential(sourceId: string, actorId: string): Promise<void> {
  await requirePermission(actorId, 'action.integrationManage', '当前员工无权清除接入密钥。');
  const before = await db.integrationDataSources.get(sourceId);
  if (!before) return;
  const updated = { ...before, credential: undefined, updatedAt: nowIso(), syncVersion: before.syncVersion + 1 };
  await db.integrationDataSources.put(updated);
  const { credential: _credential, ...syncSafeSource } = updated;
  await queueUpsert('IntegrationDataSource', syncSafeSource);
  await recordAudit({ actorId, action: 'UPDATE', entityType: 'IntegrationDataSource', entityId: sourceId, summary: `清除数据源「${before.name}」的访问密钥`, before: { hasCredential: Boolean(before.credential) }, after: { hasCredential: false } });
}

export async function deleteIntegrationSource(sourceId: string, actorId: string): Promise<void> {
  await requirePermission(actorId, 'action.integrationManage', '当前员工无权删除第三方数据源。');
  const before = await db.integrationDataSources.get(sourceId);
  if (!before) return;
  const timestamp = nowIso();
  const deleted = { ...before, deletedAt: timestamp, enabled: false, autoReadOnLeave: false, credential: undefined, updatedAt: timestamp, syncVersion: before.syncVersion + 1 };
  await db.integrationDataSources.put(deleted);
  await queueUpsert('IntegrationDataSource', deleted);
  await recordAudit({ actorId, action: 'DELETE', entityType: 'IntegrationDataSource', entityId: sourceId, summary: `删除第三方数据源「${before.name}」；历史读取记录与已归档资料保留` });
}

export async function saveFunctionalModule(input: FunctionalModuleInput, actorId: string): Promise<FunctionalModule> {
  await requirePermission(actorId, 'action.integrationManage', '仅管理员可以维护功能模块入口。');
  const name = input.name.trim();
  if (!name) throw new BusinessError('MODULE_NAME_REQUIRED', '请填写功能模块名称。');
  let entry: URL;
  try { entry = new URL(input.entryUrl.trim()); } catch { throw new BusinessError('MODULE_URL_INVALID', '请填写完整的功能入口地址。'); }
  if (!['http:', 'https:'].includes(entry.protocol)) throw new BusinessError('MODULE_URL_INVALID', '功能入口仅支持 HTTP(S) 地址，不能执行脚本或本地程序路径。');

  const timestamp = nowIso();
  let saved: FunctionalModule;
  let before: FunctionalModule | undefined;
  await db.transaction('rw', db.functionalModules, db.outbox, db.auditEvents, async () => {
    if (input.id) {
      before = await db.functionalModules.get(input.id);
      if (!before || before.deletedAt) throw new BusinessError('MODULE_NOT_FOUND', '功能模块不存在或已删除。');
      saved = { ...before, name, description: input.description?.trim() || undefined, entryUrl: entry.toString(), enabled: input.enabled, sortOrder: input.sortOrder, updatedAt: timestamp, syncVersion: before.syncVersion + 1 };
    } else {
      saved = { ...baseFields(), name, description: input.description?.trim() || undefined, entryUrl: entry.toString(), enabled: input.enabled, sortOrder: input.sortOrder };
    }
    await db.functionalModules.put(saved);
    await queueUpsert('FunctionalModule', saved);
    await recordAudit({ actorId, action: input.id ? 'UPDATE' : 'CREATE', entityType: 'FunctionalModule', entityId: saved.id, summary: `${input.id ? '更新' : '登记'}功能模块：${saved.name}`, before, after: saved });
  });
  return saved!;
}

export async function deleteFunctionalModule(moduleId: string, actorId: string): Promise<void> {
  await requirePermission(actorId, 'action.integrationManage', '仅管理员可以移除功能模块入口。');
  const before = await db.functionalModules.get(moduleId);
  if (!before) return;
  const timestamp = nowIso();
  const deleted = { ...before, deletedAt: timestamp, enabled: false, updatedAt: timestamp, syncVersion: before.syncVersion + 1 };
  await db.functionalModules.put(deleted);
  await queueUpsert('FunctionalModule', deleted);
  await recordAudit({ actorId, action: 'DELETE', entityType: 'FunctionalModule', entityId: moduleId, summary: `移除功能模块入口：${before.name}` });
}

export function providerLabel(provider: string): string {
  const labels: Record<string, string> = {
    FUSSEN: '飞森牙片宝', LOCAL_IMAGING: '其他影像设备', SHINING3D: '先临口扫',
    DEEPCARE: 'DeepCare 羽医甘蓝', DISINFECTION_DEVICE: '消毒 / 灭菌设备', GENERIC: '通用数据适配器',
  };
  return labels[provider] ?? provider;
}
