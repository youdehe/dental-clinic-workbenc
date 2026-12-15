import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ANALYTICS_MODULES,
  createDefaultResponsiveLayouts,
  createDefaultViewLayout,
  isLayoutCustomized,
  layoutStorageKey,
  mergeGridLayout,
  normalizeResponsiveLayouts,
  normalizeViewLayout,
  readLayoutPreferences,
  toGridLayout,
  writeLayoutPreferences,
} from '@/services/analyticsLayoutService';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('analyticsLayoutService', () => {
  it('每个主题的默认模块 ID 唯一，核心指标和通栏模块保持全宽', () => {
    (Object.keys(ANALYTICS_MODULES) as Array<keyof typeof ANALYTICS_MODULES>).forEach((view) => {
      const ids = ANALYTICS_MODULES[view].map((item) => item.id);
      expect(new Set(ids).size).toBe(ids.length);
      expect(createDefaultViewLayout(view).map((item) => item.id)).toEqual(ids);
    });
    expect(ANALYTICS_MODULES.overview[0].widths).toEqual(['full']);
    expect(ANALYTICS_MODULES.finance[1].defaultWidth).toBe('full');
    expect(createDefaultViewLayout('overview')[0]).toMatchObject({ w: 12, minW: 3 });
  });

  it('保留已保存的坐标、尺寸和显隐，不丢失注册表中的新模块', () => {
    const defaults = createDefaultViewLayout('overview');
    const saved = [
      { id: 'inventory-insight', i: 'inventory-insight', x: 8, y: 20, w: 4, h: 14, visible: false },
      { id: 'overview-metrics', i: 'overview-metrics', x: 0, y: 0, w: 12, h: 7, visible: true },
      { id: 'lab-insight', i: 'lab-insight', x: 4, y: 8, w: 4, h: 10, visible: true },
    ];
    const result = normalizeViewLayout('overview', saved);
    expect(result.slice(0, 3).map((row) => pick(row))).toEqual(saved);
    expect(result.slice(3).map((row) => row.id)).toEqual(['management-diagnostics', 'appointment-insight', 'overview-finance-trend', 'overview-visit-trend']);
    expect(result.find((row) => row.id === 'inventory-insight')?.visible).toBe(false);
    expect(defaults).toHaveLength(7);
  });

  it('过滤未知、重复和越界坐标，并限制模块最小尺寸', () => {
    const result = normalizeViewLayout('patients', [
      null,
      'invalid',
      { id: 'unknown-card', x: 0, y: 0 },
      { id: 'patient-status', x: -50, y: -20, w: 999, h: 1, visible: false },
      { id: 'patient-status', x: 2, y: 3, w: 6, h: 11, visible: true },
      { id: 'chair-utilization', x: 0, y: 4, w: 12, h: 2, visible: false },
    ]);
    expect(result.filter((row) => row.id === 'patient-status')).toHaveLength(1);
    expect(result.find((row) => row.id === 'patient-status')).toMatchObject({ visible: false, x: 0, y: 0, w: 12 });
    expect(result.find((row) => row.id === 'patient-status')?.h).toBeGreaterThanOrEqual(9);
    expect(result.find((row) => row.id === 'chair-utilization')).toMatchObject({ visible: false, w: 12 });
    expect(result.some((row) => row.id === 'unknown-card')).toBe(false);
    expect(result).toHaveLength(ANALYTICS_MODULES.patients.length);
  });

  it('合并拖动后的整组栅格坐标，同时保留显隐状态', () => {
    const layout = createDefaultViewLayout('overview').map((row) => row.id === 'lab-insight' ? { ...row, visible: false } : row);
    const grid = toGridLayout(layout).map((row, index) => index === 0 ? { ...row, x: 4, y: 30, w: 8, h: 9 } : row);
    const merged = mergeGridLayout(layout, grid);
    expect(merged[0]).toMatchObject({ x: 4, y: 30, w: 8, h: 9 });
    expect(merged.find((row) => row.id === 'lab-insight')?.visible).toBe(false);
    expect(merged).toHaveLength(layout.length);
  });

  it('识别坐标、尺寸或显隐变化，恢复默认后不再视为自定义', () => {
    const defaults = createDefaultResponsiveLayouts('overview');
    expect(isLayoutCustomized('overview', defaults)).toBe(false);
    expect(isLayoutCustomized('overview', defaults.lg)).toBe(false);
    const moved = { ...defaults, lg: defaults.lg.map((row, index) => index === 0 ? { ...row, y: 99 } : row) };
    expect(isLayoutCustomized('overview', moved)).toBe(true);
    const hidden = { ...defaults, md: defaults.md.map((row, index) => index === 1 ? { ...row, visible: false } : row) };
    expect(isLayoutCustomized('overview', hidden)).toBe(true);
  });

  it('将 v1 顺序和宽度迁移为顺序流式坐标，并按员工读写 v2 响应式偏好', () => {
    const storage = new Map<string, string>();
    const localStorageMock = {
      getItem: vi.fn((key: string) => storage.get(key) ?? null),
      setItem: vi.fn((key: string, value: string) => storage.set(key, value)),
    };
    vi.stubGlobal('localStorage', localStorageMock);

    const legacyKey = 'clinic.analytics.layout.v1.user-1';
    storage.set(legacyKey, JSON.stringify({
      quality: [
        { id: 'quality-performance', visible: false, width: 'full' },
        ...createDefaultViewLayout('quality')
          .filter((row) => row.id !== 'quality-performance')
          .map(({ id, visible, width }) => ({ id, visible, width })),
      ],
    }));
    const migrated = readLayoutPreferences('user-1');
    expect(migrated.quality?.lg?.[0]).toMatchObject({ id: 'quality-performance', visible: false, w: 12 });
    const migratedMetrics = migrated.quality?.lg?.find((row) => row.id === 'quality-metrics');
    const migratedClinical = migrated.quality?.lg?.find((row) => row.id === 'quality-clinical');
    const migratedWorkload = migrated.quality?.lg?.find((row) => row.id === 'quality-workload');
    expect(migratedMetrics).toMatchObject({ x: 0, w: 12 });
    expect(migratedClinical).toMatchObject({ x: 0, w: 6 });
    expect(migratedWorkload).toMatchObject({ x: 6, w: 6 });
    expect(migratedClinical?.y).toBe(migratedWorkload?.y);
    expect(migratedClinical?.y).toBeGreaterThan((migratedMetrics?.y ?? 0) + (migratedMetrics?.h ?? 0) - 1);

    const layouts = normalizeResponsiveLayouts('quality', {
      lg: [{ id: 'quality-workload', x: 3, y: 7, w: 5, h: 12, visible: false }],
    });
    expect(writeLayoutPreferences('user-1', { quality: layouts })).toBe(true);
    const saved = readLayoutPreferences('user-1');
    expect(saved.quality?.lg?.find((row) => row.id === 'quality-workload')).toMatchObject({ x: 3, y: 7, w: 5, h: 12, visible: false });
    expect(saved.quality?.md).toHaveLength(ANALYTICS_MODULES.quality.length);
    expect(readLayoutPreferences('user-2').quality).toBeUndefined();
    expect(layoutStorageKey('user-1')).not.toBe(layoutStorageKey('user-2'));

    storage.set(layoutStorageKey('user-1'), '{broken json');
    expect(readLayoutPreferences('user-1')).toEqual({});
  });

  it('本地存储不可写时返回失败，不抛出异常', () => {
    vi.stubGlobal('localStorage', {
      getItem: vi.fn(() => { throw new Error('blocked'); }),
      setItem: vi.fn(() => { throw new Error('quota'); }),
    });
    expect(readLayoutPreferences('user-1')).toEqual({});
    expect(writeLayoutPreferences('user-1', {})).toBe(false);
  });
});

function pick(row: ReturnType<typeof normalizeViewLayout>[number]) {
  return { id: row.id, i: row.i, x: row.x, y: row.y, w: row.w, h: row.h, visible: row.visible };
}
