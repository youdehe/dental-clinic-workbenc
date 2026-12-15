import React, { createContext, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { getActiveAiTheme } from './aiThemeService';
import { themeToCssVars, type AiTheme } from '@/domain/aiTheme';

interface AiThemePreviewValue {
  previewTheme: AiTheme | null;
  setPreviewTheme: (theme: AiTheme | null) => void;
}

const AiThemePreviewContext = createContext<AiThemePreviewValue | null>(null);

/** 只应用协议生成的固定 CSS 属性；主题内容从不作为 HTML/CSS 文本注入。 */
export function applyAiThemeToDocument(theme: AiTheme, root: HTMLElement = document.documentElement): string[] {
  const { vars, density } = themeToCssVars(theme);
  Object.entries(vars).forEach(([key, value]) => root.style.setProperty(key, value));
  root.dataset.aiDensity = density;
  return Object.keys(vars);
}

export function AiThemeProvider({ children }: { children: React.ReactNode }) {
  const activeTheme = useLiveQuery(() => getActiveAiTheme(), [], undefined);
  const [previewTheme, setPreviewTheme] = useState<AiTheme | null>(null);
  const appliedKeys = useRef<string[]>([]);
  const theme = previewTheme ?? activeTheme;

  useEffect(() => {
    if (!theme) return;
    const root = document.documentElement;
    appliedKeys.current.forEach((key) => root.style.removeProperty(key));
    appliedKeys.current = applyAiThemeToDocument(theme, root);
    root.dataset.aiDensity = theme.density;
  }, [theme]);

  useEffect(() => () => {
    const root = document.documentElement;
    appliedKeys.current.forEach((key) => root.style.removeProperty(key));
    delete root.dataset.aiDensity;
  }, []);

  const value = useMemo(() => ({ previewTheme, setPreviewTheme }), [previewTheme]);
  return <AiThemePreviewContext.Provider value={value}>{children}</AiThemePreviewContext.Provider>;
}

export function useAiThemePreview(): AiThemePreviewValue {
  const value = useContext(AiThemePreviewContext);
  if (!value) throw new Error('useAiThemePreview 必须在 AiThemeProvider 内使用');
  return value;
}
