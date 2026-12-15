import { describe, expect, it } from 'vitest';
import {
  AI_THEME_KEYS, DEFAULT_AI_THEME, contrastRatio, extractThemeJson, parseAiTheme,
  readableOn, themeToCssVars, validateThemeReadability, type AiTheme,
} from './aiTheme';

function validTheme(): AiTheme {
  return structuredClone(DEFAULT_AI_THEME);
}

describe('AI theme protocol', () => {
  it('accepts the complete whitelist and normalizes colors', () => {
    const input = { ...validTheme(), colors: { ...validTheme().colors, brand: '#0b7d75' } };
    const result = parseAiTheme(input);
    expect(result.ok).toBe(true);
    expect(result.theme?.colors.brand).toBe('#0B7D75');
  });

  it('rejects arbitrary css, scripts, urls and unknown root fields', () => {
    const result = parseAiTheme({
      ...validTheme(),
      css: 'body{display:none}',
      colors: { ...validTheme().colors, brand: 'red', extra: 'url(javascript:alert(1))' },
    });
    expect(result.ok).toBe(false);
    expect(result.errors.join(' ')).toContain('不允许主题字段：css');
    expect(result.errors.join(' ')).toContain('不允许颜色字段：extra');
    expect(result.errors.join(' ')).toContain('六位颜色值');
  });

  it('requires every color instead of silently filling missing values', () => {
    const colors = { ...validTheme().colors };
    delete (colors as Partial<typeof colors>).nav;
    const result = parseAiTheme({ ...validTheme(), colors });
    expect(result.ok).toBe(false);
    expect(result.errors.join(' ')).toContain('左侧导航背景');
  });

  it('rejects out-of-range radius and unsupported density', () => {
    expect(parseAiTheme({ ...validTheme(), radius: 99 }).ok).toBe(false);
    expect(parseAiTheme({ ...validTheme(), density: 'COMPACT;position:fixed' }).ok).toBe(false);
    expect(parseAiTheme({ ...validTheme(), name: '<img onerror=alert(1)>' }).ok).toBe(false);
  });

  it('checks text and button contrast', () => {
    const lowContrast = validTheme();
    lowContrast.colors.text = '#DDDDDD';
    expect(validateThemeReadability(lowContrast).join(' ')).toContain('主要文字与卡片背景');

    const lightBrand = validTheme();
    lightBrand.colors.brand = '#777777';
    expect(validateThemeReadability(lightBrand).join(' ')).toContain('按钮文字对比度');
    expect(contrastRatio(readableOn('#0B7D75'), '#0B7D75')).toBeGreaterThanOrEqual(4.5);
  });

  it('maps only fixed CSS custom properties and density', () => {
    const { vars } = themeToCssVars(validTheme());
    expect(vars['--brand']).toBe(DEFAULT_AI_THEME.colors.brand);
    expect(Object.keys(vars).every((key) => key.startsWith('--'))).toBe(true);
    expect(Object.keys(vars)).not.toContain('css');
    expect(AI_THEME_KEYS).toHaveLength(9);
  });

  it('extracts one JSON object from fenced AI output without executing it', () => {
    const raw = '```json\n' + JSON.stringify(validTheme()) + '\n```';
    expect(extractThemeJson(raw)).toMatchObject({ schemaVersion: 1 });
    expect(() => extractThemeJson('no json here')).toThrow('未返回主题 JSON');
    expect(() => extractThemeJson('{"broken":}')).toThrow('JSON 无法解析');
  });
});
