/**
 * AI 主题协议：只允许有限的视觉令牌。
 * 禁止把任意 CSS、选择器、URL、脚本或 HTML 带入应用。
 */
export const AI_THEME_SCHEMA_VERSION = 1;
export const AI_THEME_KEYS = [
  'brand', 'brandHover', 'brandSoft', 'nav', 'navText', 'background', 'surface', 'text', 'border',
] as const;

export type AiThemeKey = typeof AI_THEME_KEYS[number];
export type AiThemeColors = Record<AiThemeKey, string>;
export type AiDensity = 'COMPACT' | 'COMFORTABLE' | 'SPACIOUS';

export interface AiTheme {
  schemaVersion: 1;
  name: string;
  colors: AiThemeColors;
  radius: number;
  density: AiDensity;
}

export const DEFAULT_AI_THEME: AiTheme = {
  schemaVersion: 1,
  name: '门诊青绿（默认）',
  colors: {
    brand: '#43A99D',
    brandHover: '#287A71',
    brandSoft: '#EDF7F4',
    nav: '#EDF4F2',
    navText: '#586F72',
    background: '#F4F7F8',
    surface: '#FFFFFF',
    text: '#344954',
    border: '#E5ECEE',
  },
  radius: 8,
  density: 'COMFORTABLE',
};

export const AI_THEME_TOKEN_LABELS: Record<AiThemeKey, string> = {
  brand: '主色',
  brandHover: '主色悬停',
  brandSoft: '主色浅底',
  nav: '左侧导航背景',
  navText: '导航文字',
  background: '工作台背景',
  surface: '卡片背景',
  text: '主要文字',
  border: '分隔线',
};

const HEX_COLOR = /^#[0-9a-fA-F]{6}$/;
const DENSITIES: AiDensity[] = ['COMPACT', 'COMFORTABLE', 'SPACIOUS'];
const MAX_NAME_LENGTH = 30;

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

export interface ThemeValidationResult {
  ok: boolean;
  theme?: AiTheme;
  errors: string[];
}

/** 严格解析：未知字段直接拒绝，避免模型通过额外字段注入样式或内容。 */
export function parseAiTheme(input: unknown): ThemeValidationResult {
  const errors: string[] = [];
  if (!isRecord(input)) return { ok: false, errors: ['主题必须是 JSON 对象。'] };
  if (input.schemaVersion !== AI_THEME_SCHEMA_VERSION) errors.push('主题协议版本不受支持。');

  const allowedRoot = new Set(['schemaVersion', 'name', 'colors', 'radius', 'density']);
  Object.keys(input).forEach((key) => {
    if (!allowedRoot.has(key)) errors.push(`不允许主题字段：${key}`);
  });
  if (typeof input.name !== 'string' || !input.name.trim()) errors.push('主题名称不能为空。');
  if (typeof input.name === 'string' && input.name.trim().length > MAX_NAME_LENGTH) errors.push(`主题名称不能超过 ${MAX_NAME_LENGTH} 个字符。`);
  if (typeof input.name === 'string' && /[<>]/.test(input.name)) errors.push('主题名称不能包含尖括号。');

  if (!isRecord(input.colors)) {
    errors.push('colors 必须是颜色对象。');
  } else {
    Object.keys(input.colors).forEach((key) => {
      if (!(AI_THEME_KEYS as readonly string[]).includes(key)) errors.push(`不允许颜色字段：${key}`);
    });
  }

  const colors = { ...DEFAULT_AI_THEME.colors };
  AI_THEME_KEYS.forEach((key) => {
    const value = isRecord(input.colors) ? input.colors[key] : undefined;
    if (typeof value !== 'string' || !HEX_COLOR.test(value)) {
      errors.push(`${AI_THEME_TOKEN_LABELS[key]}必须是 #RRGGBB 六位颜色值。`);
    } else {
      colors[key] = value.toUpperCase();
    }
  });

  const radius = input.radius;
  if (typeof radius !== 'number' || !Number.isInteger(radius) || radius < 0 || radius > 16) {
    errors.push('圆角必须是 0–16 之间的整数。');
  }
  const density = input.density;
  if (typeof density !== 'string' || !DENSITIES.includes(density as AiDensity)) {
    errors.push('密度仅支持 COMPACT、COMFORTABLE、SPACIOUS。');
  }

  if (errors.length) return { ok: false, errors: Array.from(new Set(errors)) };
  const theme: AiTheme = {
    schemaVersion: 1,
    name: (input.name as string).trim().slice(0, MAX_NAME_LENGTH),
    colors,
    radius: radius as number,
    density: density as AiDensity,
  };
  const accessibilityErrors = validateThemeReadability(theme);
  if (accessibilityErrors.length) return { ok: false, errors: accessibilityErrors };
  return { ok: true, theme, errors: [] };
}

export function hexToRgb(hex: string): { r: number; g: number; b: number } {
  const value = hex.replace('#', '');
  return {
    r: parseInt(value.slice(0, 2), 16),
    g: parseInt(value.slice(2, 4), 16),
    b: parseInt(value.slice(4, 6), 16),
  };
}

function channelLuminance(channel: number): number {
  const normalized = channel / 255;
  return normalized <= 0.04045 ? normalized / 12.92 : ((normalized + 0.055) / 1.055) ** 2.4;
}

export function relativeLuminance(hex: string): number {
  const { r, g, b } = hexToRgb(hex);
  return 0.2126 * channelLuminance(r) + 0.7152 * channelLuminance(g) + 0.0722 * channelLuminance(b);
}

export function contrastRatio(foreground: string, background: string): number {
  const a = relativeLuminance(foreground);
  const b = relativeLuminance(background);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

/** 主色上的文字由系统选择黑/白，不允许 AI 单独指定。 */
export function readableOn(color: string): '#FFFFFF' | '#17252F' {
  return contrastRatio('#FFFFFF', color) >= contrastRatio('#17252F', color) ? '#FFFFFF' : '#17252F';
}

export function validateThemeReadability(theme: AiTheme): string[] {
  const errors: string[] = [];
  const checks: Array<{ label: string; foreground: string; background: string; minimum: number }> = [
    { label: '主要文字与卡片背景', foreground: theme.colors.text, background: theme.colors.surface, minimum: 4.5 },
    { label: '导航文字与导航背景', foreground: theme.colors.navText, background: theme.colors.nav, minimum: 4.5 },
  ];
  checks.forEach((check) => {
    const ratio = contrastRatio(check.foreground, check.background);
    if (ratio < check.minimum) errors.push(`${check.label}对比度为 ${ratio.toFixed(2)}:1，至少需要 ${check.minimum}:1。`);
  });
  if (contrastRatio(theme.colors.brand, theme.colors.surface) < 2.2) {
    errors.push('主色与卡片背景过于接近，按钮和链接可能难以辨认。');
  }
  (['brand', 'brandHover'] as const).forEach((key) => {
    const color = theme.colors[key];
    const text = readableOn(color);
    const ratio = contrastRatio(text, color);
    if (ratio < 4.5) errors.push(`${AI_THEME_TOKEN_LABELS[key]}与自动选择的按钮文字对比度仅 ${ratio.toFixed(2)}:1，至少需要 4.5:1。`);
  });
  return errors;
}

export interface AiThemeCssVars {
  vars: Record<string, string>;
  density: AiDensity;
  buttonText: '#FFFFFF' | '#17252F';
}

/** 只生成固定属性的键值映射，绝不拼接 CSS 文本。 */
export function themeToCssVars(theme: AiTheme): AiThemeCssVars {
  return {
    vars: {
      '--brand': theme.colors.brand,
      '--brand-hover': theme.colors.brandHover,
      '--brand-soft': theme.colors.brandSoft,
      '--teal': theme.colors.brand,
      '--teal-dark': theme.colors.brandHover,
      '--nav': theme.colors.nav,
      '--nav-text': theme.colors.navText,
      '--bg': theme.colors.background,
      '--surface': theme.colors.surface,
      '--text': theme.colors.text,
      '--border': theme.colors.border,
      '--radius': `${theme.radius}px`,
      '--radius-md': `${Math.min(16, theme.radius + 2)}px`,
      '--ai-button-text': readableOn(theme.colors.brand),
      '--ai-button-text-hover': readableOn(theme.colors.brandHover),
    },
    density: theme.density,
    buttonText: readableOn(theme.colors.brand),
  };
}

/** 从模型输出中提取唯一 JSON 对象；仍需经过严格 parse。 */
export function extractThemeJson(text: string): unknown {
  const cleaned = text.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  if (start < 0 || end <= start) throw new Error('AI 未返回主题 JSON，请重试或手动调整。');
  try {
    return JSON.parse(cleaned.slice(start, end + 1));
  } catch {
    throw new Error('AI 返回的主题 JSON 无法解析，请重试。');
  }
}

export const AI_THEME_PRESETS: Array<{ id: string; description: string; theme: AiTheme }> = [
  {
    id: 'CLINIC_TEAL', description: '清爽青绿，延续现有门诊风格',
    theme: DEFAULT_AI_THEME,
  },
  {
    id: 'OCEAN_BLUE', description: '理性蓝灰，适合明亮安静的工作台',
    theme: {
      ...DEFAULT_AI_THEME, name: '海洋蓝灰', radius: 8,
      colors: { ...DEFAULT_AI_THEME.colors, brand: '#2563A6', brandHover: '#1D4F86', brandSoft: '#EDF4FB', nav: '#243447', navText: '#B8C4D0', background: '#EDF1F5', border: '#DEE5EB' },
    },
  },
  {
    id: 'WARM_CLINIC', description: '暖白与墨绿，降低冷色视觉疲劳',
    theme: {
      ...DEFAULT_AI_THEME, name: '暖白墨绿', radius: 10, density: 'COMFORTABLE',
      colors: { ...DEFAULT_AI_THEME.colors, brand: '#17766B', brandHover: '#115E55', brandSoft: '#EDF7F3', nav: '#263B37', navText: '#C0CEC9', background: '#F3F1EC', surface: '#FFFEFB', text: '#2F3532', border: '#E4E1D9' },
    },
  },
  {
    id: 'HIGH_CONTRAST', description: '高对比深色导航与清晰正文',
    theme: {
      ...DEFAULT_AI_THEME, name: '高对比清晰', radius: 4, density: 'COMPACT',
      colors: { ...DEFAULT_AI_THEME.colors, brand: '#087D73', brandHover: '#06645D', brandSoft: '#E7F5F2', nav: '#17232B', navText: '#F2F5F6', background: '#E9EEF0', text: '#17252F', border: '#D6DEE2' },
    },
  },
];
