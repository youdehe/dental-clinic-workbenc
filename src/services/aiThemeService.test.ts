import 'fake-indexeddb/auto';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { db } from '@/data/db';
import type { User } from '@/domain/types';
import { DEFAULT_AI_THEME } from '@/domain/aiTheme';
import {
  AI_THEME_SETTINGS_META_KEY, generateAiTheme, getAiThemeOverview, normalizeChatCompletionsEndpoint,
  parseAiThemeSettings, publishAiTheme, rollbackAiTheme, saveAiProviderSettings,
} from './aiThemeService';

const admin: User = {
  id: 'u-ai-admin', tenantId: 't', clinicId: 'c', createdAt: '', updatedAt: '', syncVersion: 1,
  name: 'AI 管理员', role: 'ADMIN', title: '管理员', active: true, initials: '管', color: '#000',
};
const dentist: User = {
  ...admin, id: 'u-ai-dentist', name: '医生', role: 'DENTIST', initials: '医',
};

beforeAll(async () => { await db.open(); });
afterEach(async () => {
  await Promise.all(db.tables.map((table) => table.clear()));
  await db.users.bulkPut([admin, dentist]);
});
afterAll(async () => { await db.close(); await db.delete(); });

describe('AI theme administration', () => {
  it('denies overview and publication to non-admin at the service boundary', async () => {
    await expect(getAiThemeOverview(dentist.id)).rejects.toThrow('最高管理员');
    await expect(publishAiTheme(dentist.id, DEFAULT_AI_THEME)).rejects.toThrow('最高管理员');
    expect(await db.meta.get(AI_THEME_SETTINGS_META_KEY)).toBeUndefined();
  });

  it('validates theme before publication and writes an auditable revision', async () => {
    await expect(publishAiTheme(admin.id, { ...DEFAULT_AI_THEME, radius: 99 })).rejects.toThrow('未通过校验');
    const first = await publishAiTheme(admin.id, { ...DEFAULT_AI_THEME, name: '第一版' }, 'AI');
    const second = await publishAiTheme(admin.id, { ...DEFAULT_AI_THEME, name: '第二版' }, 'MANUAL');
    const overview = await getAiThemeOverview(admin.id);
    expect(overview.revision).toBe(2);
    expect(overview.active.name).toBe('第二版');
    expect(overview.history[0].id).toBe(first.id);
    expect(overview.history[0].source).toBe('AI');
    const audits = await db.auditEvents.toArray();
    expect(audits.filter((event) => event.action === 'PUBLISH')).toHaveLength(2);
    expect(audits[0].after).not.toHaveProperty('apiKey');
    expect(second.id).not.toBe(first.id);
  });

  it('rolls back to a retained version without deleting current business data', async () => {
    const first = await publishAiTheme(admin.id, { ...DEFAULT_AI_THEME, name: '可回滚版本' });
    await publishAiTheme(admin.id, { ...DEFAULT_AI_THEME, name: '当前版本' });
    const restored = await rollbackAiTheme(admin.id, first.id);
    const overview = await getAiThemeOverview(admin.id);
    expect(restored.theme.name).toBe('可回滚版本');
    expect(restored.source).toBe('ROLLBACK');
    expect(overview.active.name).toBe('可回滚版本');
    expect(overview.history.some((item) => item.id === first.id)).toBe(false);
    expect(overview.history.some((item) => item.theme.name === '当前版本')).toBe(true);
    await expect(rollbackAiTheme(admin.id, first.id)).rejects.toThrow('未找到');
  });

  it('stores provider secret for requests but never returns it through overview or audit', async () => {
    await saveAiProviderSettings(admin.id, {
      endpoint: 'https://api.example.com/v1', model: 'remote-model', apiKey: 'super-secret-value',
    });
    const overview = await getAiThemeOverview(admin.id);
    expect(overview.provider).toEqual({ endpoint: 'https://api.example.com/v1', model: 'remote-model', hasApiKey: true });
    expect(JSON.stringify(overview)).not.toContain('super-secret-value');
    const auditText = JSON.stringify(await db.auditEvents.toArray());
    expect(auditText).not.toContain('super-secret-value');

    await saveAiProviderSettings(admin.id, { endpoint: 'https://api.example.com/v1', model: 'remote-model', clearApiKey: true });
    expect((await getAiThemeOverview(admin.id)).provider.hasApiKey).toBe(false);
  });

  it('requires HTTPS for remote providers and rejects credentials in URLs', () => {
    expect(normalizeChatCompletionsEndpoint('https://api.example.com/v1/')).toBe('https://api.example.com/v1/chat/completions');
    expect(normalizeChatCompletionsEndpoint('http://localhost:11434/v1/chat/completions')).toBe('http://localhost:11434/v1/chat/completions');
    expect(() => normalizeChatCompletionsEndpoint('http://api.example.com/v1')).toThrow('HTTPS');
    expect(() => normalizeChatCompletionsEndpoint('https://user:pass@example.com/v1')).toThrow('不能包含账号');
    expect(() => normalizeChatCompletionsEndpoint('https://example.com/v1?key=secret')).toThrow('查询参数');
  });

  it('uses the saved model and key, and rejects unsafe AI output before publication', async () => {
    await saveAiProviderSettings(admin.id, {
      endpoint: 'https://api.example.test/v1', model: 'theme-model', apiKey: 'request-secret',
    });
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
      expect(init?.headers).toMatchObject({ Authorization: 'Bearer request-secret' });
      const body = JSON.parse(String(init?.body)) as { model: string; messages: Array<{ content: string }> };
      expect(body.model).toBe('theme-model');
      expect(body.messages[1].content).toContain('只修改背景颜色');
      const theme = { ...DEFAULT_AI_THEME, name: 'AI 候选', colors: { ...DEFAULT_AI_THEME.colors, background: '#F5F5F5' } };
      return new Response(JSON.stringify({ choices: [{ message: { content: '```json\n' + JSON.stringify(theme) + '\n```' } }] }), { status: 200 });
    });
    try {
      const generated = await generateAiTheme(admin.id, '只修改背景颜色');
      expect(generated.colors.background).toBe('#F5F5F5');
      expect((await getAiThemeOverview(admin.id)).active.name).toBe(DEFAULT_AI_THEME.name);

      fetchMock.mockImplementation(async () => new Response(JSON.stringify({
        choices: [{ message: { content: JSON.stringify({ ...DEFAULT_AI_THEME, css: 'body{display:none}' }) } }],
      }), { status: 200 }));
      await expect(generateAiTheme(admin.id, '注入额外样式')).rejects.toThrow('不允许主题字段：css');
    } finally {
      fetchMock.mockRestore();
    }
  });

  it('migrates only the old stock dark navigation, preserving custom themes', () => {
    const legacy = {
      ...DEFAULT_AI_THEME,
      colors: {
        ...DEFAULT_AI_THEME.colors,
        brand: '#12B3B3', brandHover: '#0E9E9E', brandSoft: '#EFF9FA', nav: '#293340', navText: '#A3A3A3',
        background: '#EBEEF5', text: '#333333', border: '#E6E6E6',
      },
    };
    expect(parseAiThemeSettings(JSON.stringify({ active: legacy })).active.colors.nav).toBe(DEFAULT_AI_THEME.colors.nav);
    const custom = { ...legacy, colors: { ...legacy.colors, nav: '#315C85', navText: '#F2F5F6' } };
    expect(parseAiThemeSettings(JSON.stringify({ active: custom })).active.colors.nav).toBe('#315C85');
  });

  it('falls back safely when stored settings are corrupted', () => {
    expect(parseAiThemeSettings('{broken')).toMatchObject({ active: DEFAULT_AI_THEME, revision: 0, history: [] });
    expect(parseAiThemeSettings(JSON.stringify({ active: { radius: 99 }, revision: 8 })).active.name).toBe(DEFAULT_AI_THEME.name);
  });
});
