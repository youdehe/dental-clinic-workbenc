import { describe, expect, it } from 'vitest';
import {
  DEFAULT_AI_PREFERENCES, extractAiActionJson, parseAiAction, parseAiPreferences,
} from './aiAssistant';

describe('AI assistant action protocol', () => {
  it('accepts only allowlisted navigation paths', () => {
    expect(parseAiAction({ type: 'navigate', path: '/patients' }).ok).toBe(true);
    const rejected = parseAiAction({ type: 'navigate', path: 'https://example.com/steal' });
    expect(rejected.ok).toBe(false);
    const arbitrary = parseAiAction({ type: 'navigate', path: '/patients', script: 'alert(1)' });
    expect(arbitrary.ok).toBe(false);
  });

  it('rejects unknown fields and unsupported business actions', () => {
    expect(parseAiAction({ type: 'deletePatient', id: 'p1' }).ok).toBe(false);
    expect(parseAiAction({ type: 'prepareFollowUp', input: { patientId: 'p1', dueDate: '2026-12-20', type: 'VISIT', sql: 'DROP TABLE patients' } }).ok).toBe(false);
    expect(parseAiAction({ type: 'prepareAppointment', input: { patientId: 'p1', dateTime: 'not-a-date' } }).ok).toBe(false);
  });

  it('keeps patient and preference values inside fixed enums', () => {
    expect(parseAiAction({ type: 'setPatientFilters', filters: { gender: 'MALE', arrears: true } }).ok).toBe(true);
    expect(parseAiAction({ type: 'setPatientFilters', filters: { gender: 'ANY', callback: 'x' } }).ok).toBe(false);
    expect(parseAiAction({ type: 'updatePreferences', patch: { hiddenHomeMetrics: ['income', 'unknownCard'] } }).ok).toBe(false);
    expect(parseAiAction({ type: 'updatePreferences', patch: { homeShortcuts: ['finance'] } }).ok).toBe(true);
  });

  it('does not treat malformed model text as executable JSON', () => {
    const parsed = extractAiActionJson('{"reply":"你好","action":{"type":"navigate","path":"/today"}}');
    expect(parsed.reply).toBe('你好');
    expect(parsed.action).toMatchObject({ type: 'navigate' });
    expect(extractAiActionJson('普通回复').action).toBeUndefined();
  });

  it('extracts protocol JSON wrapped in prose or code fences', () => {
    const wrapped = '好的，下面是结果：\n```json\n{"reply":"已处理","action":{"type":"findPatient","query":"张三"}}\n```\n如需继续请告诉我。';
    const parsed = extractAiActionJson(wrapped);
    expect(parsed.reply).toBe('已处理');
    expect(parsed.action).toMatchObject({ type: 'findPatient' });

    const withBracesInProse = '请按 {姓名} 补充信息。{"reply":"需要补充","action":{"type":"preparePatient","input":{"name":"张三","gender":"MALE"}}}';
    expect(extractAiActionJson(withBracesInProse).action).toMatchObject({ type: 'preparePatient' });

    const stringAction = JSON.stringify({ reply: '打开', action: JSON.stringify({ type: 'navigate', path: '/patients' }) });
    expect(extractAiActionJson(stringAction).action).toMatchObject({ type: 'navigate' });
  });

  it('sanitizes stored preferences without losing defaults', () => {
    const parsed = parseAiPreferences({ schemaVersion: 1, hiddenHomeMetrics: ['income', 'bad'], homeShortcuts: ['newPatient'], defaultFilters: { patient: { arrears: true }, assets: { category: 'CBCT' } } });
    expect(parsed.hiddenHomeMetrics).toEqual(['income']);
    expect(parsed.homeShortcuts).toEqual(['newPatient']);
    expect(parsed.defaultFilters.assets.category).toBe('CBCT');
    expect(parseAiPreferences({ schemaVersion: 99, hiddenHomeMetrics: ['income'] })).toEqual(DEFAULT_AI_PREFERENCES);
  });
});
