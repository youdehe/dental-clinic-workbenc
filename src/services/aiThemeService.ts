import { db } from '@/data/db';
import type { User } from '@/domain/types';
import {
  DEFAULT_AI_THEME, extractThemeJson, parseAiTheme, type AiTheme,
} from '@/domain/aiTheme';
import { createId, nowIso } from './id';
import { recordAudit } from './audit';
import { hasPermission } from '@/domain/permissions';

export const AI_THEME_SETTINGS_META_KEY = 'ai.theme.settings.v1';
const HISTORY_LIMIT = 10;
const REQUEST_TIMEOUT_MS = 30_000;

export interface AiProviderConfig {
  endpoint: string;
  model: string;
  apiKey: string;
}

interface AiThemePublication {
  id: string;
  theme: AiTheme;
  publishedAt: string;
  publishedBy: string;
  source: 'AI' | 'MANUAL' | 'PRESET' | 'ROLLBACK';
}

interface AiThemeSettings {
  active: AiTheme;
  activePublication?: AiThemePublication;
  history: AiThemePublication[];
  revision: number;
  provider: AiProviderConfig;
  updatedAt?: string;
}

export interface AiThemeOverview {
  active: AiTheme;
  revision: number;
  history: AiThemePublication[];
  provider: { endpoint: string; model: string; hasApiKey: boolean };
  updatedAt?: string;
}

export interface SaveAiProviderInput {
  endpoint: string;
  model: string;
  apiKey?: string;
  clearApiKey?: boolean;
}

function defaultSettings(): AiThemeSettings {
  return {
    active: DEFAULT_AI_THEME,
    history: [],
    revision: 0,
    provider: { endpoint: 'https://api.deepseek.com/v1', model: 'deepseek-chat', apiKey: '' },
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function parsePublication(value: unknown): AiThemePublication | null {
  if (!isRecord(value) || typeof value.id !== 'string' || typeof value.publishedAt !== 'string' || typeof value.publishedBy !== 'string') return null;
  const parsed = parseAiTheme(value.theme);
  if (!parsed.theme) return null;
  const sources = ['AI', 'MANUAL', 'PRESET', 'ROLLBACK'];
  if (typeof value.source !== 'string' || !sources.includes(value.source)) return null;
  return {
    id: value.id,
    theme: parsed.theme,
    publishedAt: value.publishedAt,
    publishedBy: value.publishedBy,
    source: value.source as AiThemePublication['source'],
  };
}

const LEGACY_DEFAULT_PALETTES: Array<Record<string, string>> = [
  {
    brand: '#12B3B3', brandHover: '#0E9E9E', brandSoft: '#EFF9FA', nav: '#293340', navText: '#A3A3A3',
    background: '#EBEEF5', surface: '#FFFFFF', text: '#333333', border: '#E6E6E6',
  },
  {
    brand: '#0B7D75', brandHover: '#096A63', brandSoft: '#EFF9FA', nav: '#293340', navText: '#A3A3A3',
    background: '#EBEEF5', surface: '#FFFFFF', text: '#333333', border: '#E6E6E6',
  },
];

/** 仅迁移与旧版默认色板完全一致的主题，不覆盖管理员自定义配色。 */
function migrateLegacyDefaultActive(value: Record<string, unknown>, fallback: AiThemeSettings): unknown {
  if (!isRecord(value.active) || !isRecord(value.active.colors)) return value.active;
  const colors = value.active.colors;
  const matched = LEGACY_DEFAULT_PALETTES.some((legacy) => Object.entries(legacy).every(([key, color]) => colors[key] === color));
  return matched ? fallback.active : value.active;
}

export function parseAiThemeSettings(raw: string | undefined): AiThemeSettings {
  const fallback = defaultSettings();
  if (!raw) return fallback;
  try {
    const value: unknown = JSON.parse(raw);
    if (!isRecord(value)) return fallback;
    const active = parseAiTheme(migrateLegacyDefaultActive(value, fallback));
    const provider = isRecord(value.provider) ? value.provider : {};
    const history = Array.isArray(value.history) ? value.history.map(parsePublication).filter((item): item is AiThemePublication => Boolean(item)).slice(0, HISTORY_LIMIT) : [];
    return {
      active: active.theme ?? fallback.active,
      activePublication: parsePublication(value.activePublication) ?? undefined,
      history,
      revision: typeof value.revision === 'number' && Number.isInteger(value.revision) && value.revision >= 0 ? value.revision : 0,
      provider: {
        endpoint: typeof provider.endpoint === 'string' ? provider.endpoint : fallback.provider.endpoint,
        model: typeof provider.model === 'string' ? provider.model : fallback.provider.model,
        apiKey: typeof provider.apiKey === 'string' ? provider.apiKey : '',
      },
      updatedAt: typeof value.updatedAt === 'string' ? value.updatedAt : undefined,
    };
  } catch {
    return fallback;
  }
}

async function readSettings(): Promise<AiThemeSettings> {
  return parseAiThemeSettings((await db.meta.get(AI_THEME_SETTINGS_META_KEY))?.value);
}

async function writeSettings(settings: AiThemeSettings): Promise<void> {
  await db.meta.put({ key: AI_THEME_SETTINGS_META_KEY, value: JSON.stringify(settings) });
}

async function requireAdmin(actorId: string): Promise<User> {
  const actor = await db.users.get(actorId);
  if (!actor || !actor.active || !hasPermission(actor, 'action.aiAdmin')) {
    throw new Error('AI 配置与工作台主题发布仅对最高管理员或被单独授权的员工开放。');
  }
  return actor;
}

export async function getActiveAiTheme(): Promise<AiTheme> {
  return (await readSettings()).active;
}

export async function getAiThemeOverview(actorId: string): Promise<AiThemeOverview> {
  await requireAdmin(actorId);
  const settings = await readSettings();
  return {
    active: settings.active,
    revision: settings.revision,
    history: settings.history,
    provider: { endpoint: settings.provider.endpoint, model: settings.provider.model, hasApiKey: Boolean(settings.provider.apiKey) },
    updatedAt: settings.updatedAt,
  };
}

function isLoopbackHost(hostname: string): boolean {
  return ['localhost', '127.0.0.1', '::1'].includes(hostname);
}

export function normalizeChatCompletionsEndpoint(raw: string): string {
  const endpoint = raw.trim().replace(/\/+$/, '');
  if (!endpoint) throw new Error('请填写 AI 服务接口地址。');
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    throw new Error('AI 接口地址格式不正确，请填写完整 URL。');
  }
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && isLoopbackHost(url.hostname))) {
    throw new Error('远程 AI 接口必须使用 HTTPS；仅本机服务允许 HTTP。');
  }
  if (url.username || url.password || url.search || url.hash) {
    throw new Error('接口地址不能包含账号、密码、查询参数或锚点。');
  }
  return endpoint.endsWith('/chat/completions') ? endpoint : `${endpoint}/chat/completions`;
}

function validateModel(model: string): string {
  const value = model.trim();
  if (!value || value.length > 100 || /[\r\n]/.test(value)) throw new Error('请填写有效的模型名称。');
  return value;
}

export async function saveAiProviderSettings(actorId: string, input: SaveAiProviderInput): Promise<void> {
  await requireAdmin(actorId);
  const endpoint = normalizeChatCompletionsEndpoint(input.endpoint);
  const model = validateModel(input.model);
  const settings = await readSettings();
  const apiKey = input.clearApiKey ? '' : (input.apiKey?.trim() || settings.provider.apiKey);
  if (!input.clearApiKey && endpoint.startsWith('https://') && !apiKey) throw new Error('远程 AI 服务需要填写 API Key；本机模型可留空。');
  const previous = settings.provider;
  settings.provider = { endpoint: input.endpoint.trim().replace(/\/+$/, ''), model, apiKey };
  settings.updatedAt = nowIso();
  await writeSettings(settings);
  await recordAudit({
    actorId,
    action: 'UPDATE',
    entityType: 'AiProviderSettings',
    entityId: 'WORKSPACE_THEME_AI',
    summary: '保存工作台 AI 样式配置',
    before: { endpoint: previous.endpoint, model: previous.model, hasApiKey: Boolean(previous.apiKey) },
    after: { endpoint: settings.provider.endpoint, model, hasApiKey: Boolean(apiKey) },
  });
}

interface ChatMessage { role: 'system' | 'user' | 'assistant'; content: string }

async function chatCompletion(provider: AiProviderConfig, messages: ChatMessage[], maxTokens = 1400): Promise<string> {
  const endpoint = normalizeChatCompletionsEndpoint(provider.endpoint);
  if (!provider.apiKey && endpoint.startsWith('https://')) throw new Error('请先填写并保存 API Key。');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(provider.apiKey ? { Authorization: `Bearer ${provider.apiKey}` } : {}),
      },
      body: JSON.stringify({
        model: provider.model,
        messages,
        temperature: 0.2,
        max_tokens: maxTokens,
        stream: false,
      }),
      signal: controller.signal,
    });
    if (!response.ok) {
      const reason = response.status === 401 || response.status === 403
        ? '鉴权失败，请检查 API Key 与权限'
        : response.status === 429 ? '请求受限或额度不足，请稍后重试'
          : `服务返回 HTTP ${response.status}`;
      throw new Error(`${reason}。`);
    }
    const payload = await response.json() as { choices?: Array<{ message?: { content?: unknown } }> };
    const content = payload.choices?.[0]?.message?.content;
    if (typeof content !== 'string' || !content.trim()) throw new Error('AI 服务没有返回有效内容。');
    return content;
  } catch (error) {
    if (error instanceof Error && (error.message.includes('HTTP') || error.message.includes('API Key') || error.message.includes('AI 服务'))) throw error;
    if (error instanceof DOMException && error.name === 'AbortError') throw new Error('AI 请求超过 30 秒，请检查网络或稍后重试。');
    throw new Error('无法连接 AI 服务。请检查地址、网络、浏览器 CORS 限制；桌面端联网代理需另行配置。');
  } finally {
    clearTimeout(timer);
  }
}

async function providerForRequest(actorId: string): Promise<AiProviderConfig> {
  await requireAdmin(actorId);
  return (await readSettings()).provider;
}

export async function testAiProviderConnection(actorId: string): Promise<void> {
  const provider = await providerForRequest(actorId);
  validateModel(provider.model);
  await chatCompletion(provider, [
    { role: 'system', content: '你是连接测试助手，只回复 OK。' },
    { role: 'user', content: '连接测试' },
  ], 8);
}

const THEME_SYSTEM_PROMPT = `你是门诊工作台视觉主题生成器。你只能输出一个 JSON 对象，不能输出 Markdown、解释、HTML、CSS 或脚本。
JSON 结构必须严格为：
{"schemaVersion":1,"name":"主题名称","colors":{"brand":"#RRGGBB","brandHover":"#RRGGBB","brandSoft":"#RRGGBB","nav":"#RRGGBB","navText":"#RRGGBB","background":"#RRGGBB","surface":"#RRGGBB","text":"#RRGGBB","border":"#RRGGBB"},"radius":6,"density":"COMFORTABLE"}
规则：所有颜色必须是六位十六进制；radius 为 0 到 16 的整数；density 只能是 COMPACT、COMFORTABLE、SPACIOUS；不得增加任何字段。
保持医疗工作台专业、克制、清晰。主要文字与卡片背景对比度至少 4.5:1，导航文字与深色导航背景至少 4.5:1。不要改变业务布局、字段、导航结构或文字内容。`;

export async function generateAiTheme(actorId: string, request: string): Promise<AiTheme> {
  const provider = await providerForRequest(actorId);
  const requirement = request.trim();
  if (!requirement) throw new Error('请描述想要的工作台风格。');
  if (requirement.length > 1000) throw new Error('风格描述不能超过 1000 个字符。');
  const settings = await readSettings();
  const content = await chatCompletion(provider, [
    { role: 'system', content: THEME_SYSTEM_PROMPT },
    { role: 'user', content: `当前主题 JSON：${JSON.stringify(settings.active)}\n\n管理员的风格要求：${requirement}\n\n请输出修改后的完整主题 JSON。` },
  ]);
  const parsed = parseAiTheme(extractThemeJson(content));
  if (!parsed.theme) throw new Error(`AI 主题未通过安全或可读性校验：${parsed.errors.join('；')}`);
  await recordAudit({
    actorId,
    action: 'UPDATE',
    entityType: 'AiThemeDraft',
    entityId: settings.activePublication?.id ?? `revision-${settings.revision}`,
    summary: 'AI 生成了待预览的工作台主题，尚未发布',
    metadata: { themeName: parsed.theme.name, model: provider.model },
  });
  return parsed.theme;
}

export async function publishAiTheme(
  actorId: string,
  input: unknown,
  source: AiThemePublication['source'] = 'MANUAL',
): Promise<AiThemePublication> {
  await requireAdmin(actorId);
  const parsed = parseAiTheme(input);
  if (!parsed.theme) throw new Error(`主题未通过校验：${parsed.errors.join('；')}`);
  const settings = await readSettings();
  const publication: AiThemePublication = {
    id: createId('theme'),
    theme: parsed.theme,
    publishedAt: nowIso(),
    publishedBy: actorId,
    source,
  };
  if (settings.activePublication) settings.history.unshift(settings.activePublication);
  settings.history = settings.history.slice(0, HISTORY_LIMIT);
  settings.active = parsed.theme;
  settings.activePublication = publication;
  settings.revision += 1;
  settings.updatedAt = publication.publishedAt;
  await writeSettings(settings);
  await recordAudit({
    actorId,
    action: 'PUBLISH',
    entityType: 'WorkspaceTheme',
    entityId: publication.id,
    summary: `发布工作台主题「${parsed.theme.name}」`,
    before: { revision: settings.revision - 1, theme: settings.history[0]?.theme ?? DEFAULT_AI_THEME },
    after: { revision: settings.revision, theme: parsed.theme, source },
  });
  return publication;
}

export async function rollbackAiTheme(actorId: string, publicationId: string): Promise<AiThemePublication> {
  await requireAdmin(actorId);
  const settings = await readSettings();
  const target = settings.history.find((item) => item.id === publicationId);
  if (!target) throw new Error('未找到该历史版本，可能已超过保留数量。');
  const restored = await publishAiTheme(actorId, target.theme, 'ROLLBACK');
  // publish 会把当前版本置于历史首位；移除被恢复的旧版本，避免重复出现。
  const latest = await readSettings();
  latest.history = latest.history.filter((item) => item.id !== publicationId);
  await writeSettings(latest);
  return restored;
}

export async function resetAiTheme(actorId: string): Promise<void> {
  await publishAiTheme(actorId, DEFAULT_AI_THEME, 'PRESET');
}
