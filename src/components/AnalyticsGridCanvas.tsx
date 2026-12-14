import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Responsive, WidthProvider, type Layout, type Layouts } from 'react-grid-layout';
import { GripVertical, RotateCcw, Eye, EyeOff, Check } from 'lucide-react';
import { Button } from '@/components/ui';
import {
  ANALYTICS_GRID_COLS,
  ANALYTICS_GRID_ROW_HEIGHT,
  ANALYTICS_MODULES,
  type AnalyticsBreakpoint,
  type AnalyticsLayoutView,
  type AnalyticsResponsiveLayouts,
  type AnalyticsViewLayout,
  isLayoutCustomized,
  mergeGridLayout,
  normalizeResponsiveLayouts,
  toGridLayout,
} from '@/services/analyticsLayoutService';
import 'react-grid-layout/css/styles.css';

const ResponsiveGridLayout = WidthProvider(Responsive);

interface ModuleProps {
  'data-analytics-module'?: string;
  hidden?: boolean;
}

function collectModules(nodes: React.ReactNode, result: React.ReactElement<ModuleProps>[] = []) {
  React.Children.forEach(nodes, (node) => {
    if (!React.isValidElement(node)) return;
    const element = node as React.ReactElement<ModuleProps & { children?: React.ReactNode }>;
    const id = element.props['data-analytics-module'];
    if (id) {
      if (!element.props.hidden) result.push(element);
      return;
    }
    if (element.type === React.Fragment) collectModules(element.props.children, result);
  });
  return result;
}

export function AnalyticsGridCanvas({
  view,
  layouts: savedLayouts,
  onSave,
  onReset,
  children,
}: {
  view: AnalyticsLayoutView;
  layouts?: Partial<AnalyticsResponsiveLayouts>;
  onSave: (layouts: AnalyticsResponsiveLayouts) => boolean | void;
  onReset: () => void;
  children: React.ReactNode;
}) {
  const normalized = useMemo(() => normalizeResponsiveLayouts(view, savedLayouts), [view, savedLayouts]);
  const [draft, setDraft] = useState<AnalyticsResponsiveLayouts>(normalized);
  const [breakpoint, setBreakpoint] = useState<AnalyticsBreakpoint>('lg');
  const [saveState, setSaveState] = useState<'idle' | 'saved'>('idle');
  const [showHidden, setShowHidden] = useState(false);
  const saveTimer = useRef<number | null>(null);
  const breakpointRef = useRef<AnalyticsBreakpoint>('lg');
  const containerRef = useRef<HTMLDivElement>(null);
  const customized = isLayoutCustomized(view, normalized);
  const hiddenCount = draft[breakpoint].filter((item) => !item.visible).length;
  const modules = useMemo(() => collectModules(children), [children]);
  const visibleIds = useMemo(
    () => new Set(draft[breakpoint].filter((item) => item.visible).map((item) => item.id)),
    [draft, breakpoint],
  );

  useEffect(() => {
    setDraft(normalized);
  }, [normalized]);

  useEffect(() => {
    breakpointRef.current = breakpoint;
  }, [breakpoint]);

  useEffect(() => () => {
    if (saveTimer.current) window.clearTimeout(saveTimer.current);
  }, []);

  const persist = (next: AnalyticsResponsiveLayouts) => {
    if (onSave(next) === false) return;
    if (saveTimer.current) window.clearTimeout(saveTimer.current);
    setSaveState('saved');
    saveTimer.current = window.setTimeout(() => setSaveState('idle'), 1800);
  };

  const handleLayoutChange = (_current: Layout[], allLayouts: Layouts) => {
    // 初始化和宽度变化只更新内存；存储仅由拖拽、缩放和显隐操作触发。
    setDraft((previous) => {
      let changed = false;
      const next = { ...previous };
      (['lg', 'md', 'sm'] as AnalyticsBreakpoint[]).forEach((bp) => {
        const grid = allLayouts[bp];
        if (!grid) return;
        const merged = mergeGridLayout(previous[bp], grid);
        if (JSON.stringify(merged.map(pickGeometry)) !== JSON.stringify(previous[bp].map(pickGeometry))) {
          next[bp] = merged;
          changed = true;
        }
      });
      return changed ? next : previous;
    });
  };

  const commitGrid = (grid: Layout[]) => {
    const bp = breakpointRef.current;
    const next = { ...draft, [bp]: mergeGridLayout(draft[bp], grid) };
    setDraft(next);
    persist(next);
  };

  const toggleVisible = (id: string) => {
    const next = {
      ...draft,
      [breakpoint]: draft[breakpoint].map((item) => item.id === id ? { ...item, visible: !item.visible } : item),
    };
    setDraft(next);
    persist(next);
  };

  const reset = () => {
    onReset();
    setShowHidden(false);
  };

  const layoutsForGrid = useMemo(() => ({
    lg: toGridLayout(draft.lg),
    md: toGridLayout(draft.md),
    sm: toGridLayout(draft.sm),
  }), [draft]);

  return <div ref={containerRef} className="analytics-canvas">
    <div className="analytics-canvas-hint">
      <span><GripVertical size={13} />按住模块标题栏拖动换位，拖动右下角调整大小；松手自动保存。</span>
      <div className="analytics-canvas-actions">
        {saveState === 'saved' && <em className="analytics-save-state"><Check size={12} />已保存</em>}
        <button type="button" className={showHidden ? 'is-active' : ''} onClick={() => setShowHidden((value) => !value)}>
          <EyeOff size={13} />模块显隐{hiddenCount > 0 ? ` (${hiddenCount})` : ''}
        </button>
        {customized && <Button size="sm" variant="ghost" icon={<RotateCcw size={13} />} onClick={reset}>恢复默认</Button>}
      </div>
    </div>

    {showHidden && <div className="analytics-hidden-panel">
      <span>点击眼睛恢复或隐藏模块：</span>
      {ANALYTICS_MODULES[view].map((definition) => {
        const visible = draft[breakpoint].find((item) => item.id === definition.id)?.visible !== false;
        return <button key={definition.id} type="button" className={visible ? 'is-visible' : ''} onClick={() => toggleVisible(definition.id)}>
          {visible ? <Eye size={13} /> : <EyeOff size={13} />}{definition.label}
        </button>;
      })}
    </div>}

    <ResponsiveGridLayout
      className="analytics-grid-layout"
      layouts={layoutsForGrid}
      breakpoints={{ lg: 1280, md: 760, sm: 0 }}
      cols={ANALYTICS_GRID_COLS}
      rowHeight={ANALYTICS_GRID_ROW_HEIGHT}
      margin={[14, 14]}
      containerPadding={[0, 0]}
      draggableHandle=".analytics-drag-handle, .card-header, .metric-grid, .annual-card-label"
      draggableCancel="button, a, input, select, textarea, .table-wrap, .chart-trend, .annual-flow-chart-wrap, .annual-line-legend"
      resizeHandles={['se']}
      isBounded
      useCSSTransforms
      compactType="vertical"
      onBreakpointChange={(bp) => setBreakpoint(bp as AnalyticsBreakpoint)}
      onLayoutChange={handleLayoutChange}
      onDragStop={(layout) => commitGrid(layout)}
      onResizeStop={(layout) => commitGrid(layout)}
    >
      {modules.map((module) => {
        const id = module.props['data-analytics-module']!;
        const definition = ANALYTICS_MODULES[view].find((item) => item.id === id);
        if (!definition || !visibleIds.has(id)) return null;
        return <div key={id} className="analytics-grid-cell" data-grid-id={id}>
          <div className="analytics-grid-content">{module}</div>
          <span className="analytics-drag-handle" title={`拖动${definition.label}`} aria-label={`拖动${definition.label}`}><GripVertical size={14} /></span>
          <span className="analytics-resize-label">调整大小</span>
        </div>;
      })}
    </ResponsiveGridLayout>
  </div>;
}

function pickGeometry(item: AnalyticsViewLayout[number]) {
  return { id: item.id, x: item.x, y: item.y, w: item.w, h: item.h, visible: item.visible };
}
