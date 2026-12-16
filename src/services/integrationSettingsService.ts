import { db } from '@/data/db';
import { requirePermission } from './repository';
import { recordAudit } from './audit';

export const INTEGRATION_SETTINGS_META_KEY = 'integration.settings.v1';

export type IntegrationProviderId = 'FUSSEN' | 'LOCAL_IMAGING' | 'SHINING3D' | 'DEEPCARE' | 'DISINFECTION_DEVICE' | 'GENERIC';

export interface IntegrationProviderConfig {
  endpoint: string;
  appKey: string;
  appSecret: string;
  organizationId: string;
  enabled: boolean;
  updatedAt?: string;
  updatedBy?: string;
}

export type IntegrationSettings = Record<IntegrationProviderId, IntegrationProviderConfig>;

export const EMPTY_INTEGRATION_PROVIDER_CONFIG: IntegrationProviderConfig = {
  endpoint: '', appKey: '', appSecret: '', organizationId: '', enabled: false,
};

export function emptyIntegrationSettings(): IntegrationSettings {
  return {
    FUSSEN: { ...EMPTY_INTEGRATION_PROVIDER_CONFIG },
    LOCAL_IMAGING: { ...EMPTY_INTEGRATION_PROVIDER_CONFIG },
    SHINING3D: { ...EMPTY_INTEGRATION_PROVIDER_CONFIG },
    DEEPCARE: { ...EMPTY_INTEGRATION_PROVIDER_CONFIG },
    DISINFECTION_DEVICE: { ...EMPTY_INTEGRATION_PROVIDER_CONFIG },
    GENERIC: { ...EMPTY_INTEGRATION_PROVIDER_CONFIG },
  };
}

export function parseIntegrationSettings(raw: string | undefined): IntegrationSettings {
  const result = emptyIntegrationSettings();
  if (!raw) return result;
  try {
    const parsed = JSON.parse(raw) as Partial<Record<IntegrationProviderId, Partial<IntegrationProviderConfig>>>;
    (Object.keys(result) as IntegrationProviderId[]).forEach((provider) => {
      const value = parsed[provider];
      if (!value || typeof value !== 'object') return;
      result[provider] = {
        endpoint: typeof value.endpoint === 'string' ? value.endpoint : '',
        appKey: typeof value.appKey === 'string' ? value.appKey : '',
        appSecret: typeof value.appSecret === 'string' ? value.appSecret : '',
        organizationId: typeof value.organizationId === 'string' ? value.organizationId : '',
        enabled: value.enabled === true,
        updatedAt: typeof value.updatedAt === 'string' ? value.updatedAt : undefined,
        updatedBy: typeof value.updatedBy === 'string' ? value.updatedBy : undefined,
      };
    });
  } catch {
    // 配置损坏时不影响业务数据和页面打开，用户可重新保存覆盖。
  }
  return result;
}

export async function getIntegrationSettings(): Promise<IntegrationSettings> {
  return parseIntegrationSettings((await db.meta.get(INTEGRATION_SETTINGS_META_KEY))?.value);
}

export function validateProviderConfig(config: IntegrationProviderConfig): string | null {
  const endpoint = config.endpoint.trim();
  if (config.enabled && !endpoint) return '启用模块前请填写厂商提供的接口地址。';
  if (!endpoint) return null;
  try {
    const url = new URL(endpoint);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return '接口地址仅支持 http 或 https。';
    if (url.username || url.password) return '请不要把账号或密码写在接口地址中。';
  } catch {
    return '接口地址格式不正确，请填写完整 URL，例如 https://open.example.com/api。';
  }
  return null;
}

export async function saveProviderConfig(
  provider: IntegrationProviderId,
  input: IntegrationProviderConfig,
  actorId: string,
  options: { clearSecret?: boolean } = {},
): Promise<IntegrationProviderConfig> {
  await requirePermission(actorId, 'action.integrationManage', '当前员工无权保存第三方模块接口参数与密钥。');
  const error = validateProviderConfig(input);
  if (error) throw new Error(error);

  const current = await getIntegrationSettings();
  const previous = current[provider];
  const config: IntegrationProviderConfig = {
    endpoint: input.endpoint.trim(),
    appKey: input.appKey.trim(),
    // 编辑时留空表示保留原密钥；只有用户明确清除时才删除已保存密钥。
    appSecret: options.clearSecret ? '' : (input.appSecret || previous.appSecret),
    organizationId: input.organizationId.trim(),
    enabled: input.enabled,
    updatedAt: new Date().toISOString(),
    updatedBy: actorId,
  };
  current[provider] = config;

  await db.meta.put({ key: INTEGRATION_SETTINGS_META_KEY, value: JSON.stringify(current) });
  await recordAudit({
    actorId,
    action: 'UPDATE',
    entityType: 'IntegrationSettings',
    entityId: provider,
    summary: `更新第三方模块配置：${provider}${config.enabled ? '（已保存启用状态）' : '（未启用）'}`,
    before: {
      endpoint: previous.endpoint,
      appKey: previous.appKey,
      organizationId: previous.organizationId,
      enabled: previous.enabled,
      hasAppSecret: Boolean(previous.appSecret),
    },
    after: {
      endpoint: config.endpoint,
      appKey: config.appKey,
      organizationId: config.organizationId,
      enabled: config.enabled,
      hasAppSecret: Boolean(config.appSecret),
    },
  });
  return config;
}
