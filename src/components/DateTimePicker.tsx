import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  ChevronDown, ChevronLeft, ChevronRight, ChevronsLeft, ChevronsRight, CalendarDays,
} from 'lucide-react';
import { dateKeyLocal } from '@/services/id';

type DateTimeValue = string;

interface Parts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
  hasSeconds: boolean;
  empty: boolean;
}

function pad(value: number): string {
  return String(value).padStart(2, '0');
}

function nowParts(): Parts {
  const now = new Date();
  return {
    year: now.getFullYear(), month: now.getMonth(), day: now.getDate(),
    hour: now.getHours(), minute: now.getMinutes(), second: now.getSeconds(),
    hasSeconds: false, empty: false,
  };
}

function parseValue(value: string): Parts {
  const match = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2}))?)?/.exec(value ?? '');
  if (match) {
    return {
      year: Number(match[1]), month: Number(match[2]) - 1, day: Number(match[3]),
      hour: Number(match[4] ?? 0), minute: Number(match[5] ?? 0), second: Number(match[6] ?? 0),
      hasSeconds: match[6] !== undefined, empty: false,
    };
  }
  return { ...nowParts(), empty: !value };
}

function dateKey(parts: Pick<Parts, 'year' | 'month' | 'day'>): string {
  return `${parts.year}-${pad(parts.month + 1)}-${pad(parts.day)}`;
}

function toValue(parts: Parts, showTime: boolean, separator: 'T' | ' '): string {
  const day = dateKey(parts);
  if (!showTime) return day;
  return `${day}${separator}${pad(parts.hour)}:${pad(parts.minute)}${parts.hasSeconds ? `:${pad(parts.second)}` : ''}`;
}

function sameDay(a: Pick<Parts, 'year' | 'month' | 'day'>, b: Pick<Parts, 'year' | 'month' | 'day'>): boolean {
  return a.year === b.year && a.month === b.month && a.day === b.day;
}

function daysOfMonth(year: number, month: number): Date[] {
  const first = new Date(year, month, 1, 12);
  // 周一作为每周第一天。
  const offset = (first.getDay() + 6) % 7;
  const start = new Date(year, month, 1 - offset, 12);
  return Array.from({ length: 42 }, (_, index) => new Date(start.getFullYear(), start.getMonth(), start.getDate() + index, 12));
}

function valueTimestamp(value: string, endOfDay = false): number | null {
  if (!value) return null;
  const parts = parseValue(value);
  if (parts.empty) return null;
  const hasTime = /[T ]\d{2}:\d{2}/.test(value);
  return new Date(
    parts.year, parts.month, parts.day,
    hasTime ? parts.hour : endOfDay ? 23 : 0,
    hasTime ? parts.minute : endOfDay ? 59 : 0,
    hasTime ? parts.second : endOfDay ? 59 : 0,
    hasTime ? 0 : endOfDay ? 999 : 0,
  ).getTime();
}

const WEEKDAYS = ['一', '二', '三', '四', '五', '六', '日'];
const HOURS = Array.from({ length: 24 }, (_, index) => index);
const MINUTES = Array.from({ length: 60 }, (_, index) => index);

export interface DateTimePickerProps {
  value: DateTimeValue;
  onChange: (value: DateTimeValue) => void;
  showTime?: boolean;
  min?: string;
  max?: string;
  placeholder?: string;
  allowClear?: boolean;
  disabled?: boolean;
  readOnly?: boolean;
  required?: boolean;
  className?: string;
  style?: React.CSSProperties;
  id?: string;
  name?: string;
  'aria-label'?: string;
  trigger?: 'button' | 'input';
}

/** 统一日期/日期时间选择器：周一开头，日历 + 时分，确定后才提交。 */
export function DateTimePicker({
  value, onChange, showTime, min, max, placeholder, allowClear,
  disabled = false, readOnly = false, required = false, className = '', style,
  id, name, 'aria-label': ariaLabel, trigger = 'button',
}: DateTimePickerProps) {
  const inferredTime = showTime ?? /[T ]\d{2}:\d{2}/.test(value);
  const canClear = allowClear ?? !required;
  const separator = value.includes(' ') && !value.includes('T') ? ' ' : 'T';
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<Parts>(() => parseValue(value));
  const [error, setError] = useState('');
  const [view, setView] = useState(() => {
    const parts = parseValue(value);
    return { year: parts.year, month: parts.month };
  });
  const [position, setPosition] = useState({ left: 0, top: 0, placement: 'bottom' as 'bottom' | 'top' });
  const triggerRef = useRef<HTMLButtonElement | HTMLInputElement | null>(null);
  const popoverRef = useRef<HTMLDivElement>(null);

  const today = new Date();
  const todayParts = { year: today.getFullYear(), month: today.getMonth(), day: today.getDate() };
  const display = value
    ? value.replace(/^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::\d{2})?)?.*$/, (_, y, m, d, hh, mm) => (
      inferredTime && hh !== undefined ? `${y}-${m}-${d} ${hh}:${mm}` : `${y}-${m}-${d}`
    ))
    : '';
  const defaultPlaceholder = inferredTime ? '请选择日期和时间' : '请选择日期';

  const isDisabledDay = (date: Date) => {
    const day = dateKey({ year: date.getFullYear(), month: date.getMonth(), day: date.getDate() });
    if (min && day < min.slice(0, 10)) return true;
    if (max && day > max.slice(0, 10)) return true;
    return false;
  };

  const updatePosition = useCallback(() => {
    const rect = triggerRef.current?.getBoundingClientRect();
    if (!rect) return;
    const popoverHeight = popoverRef.current?.offsetHeight ?? (inferredTime ? 486 : 434);
    const gap = 8;
    const spaceBelow = window.innerHeight - rect.bottom;
    const placement = spaceBelow < popoverHeight + gap && rect.top > spaceBelow ? 'top' : 'bottom';
    const width = popoverRef.current?.offsetWidth || 344;
    const left = Math.max(8, Math.min(rect.left, window.innerWidth - width - 8));
    const preferredTop = placement === 'bottom' ? rect.bottom + gap : rect.top - popoverHeight - gap;
    // 上下空间都不足时也要完整露出底部操作区，不能只按“哪侧更宽”选择后超出视口。
    const top = Math.max(8, Math.min(preferredTop, window.innerHeight - popoverHeight - 8));
    setPosition({ left, top, placement });
  }, [inferredTime]);

  useLayoutEffect(() => {
    if (!open) return;
    updatePosition();
    const frame = requestAnimationFrame(updatePosition);
    window.addEventListener('resize', updatePosition);
    window.addEventListener('scroll', updatePosition, true);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('resize', updatePosition);
      window.removeEventListener('scroll', updatePosition, true);
    };
  }, [open, updatePosition]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node;
      const trigger = triggerRef.current;
      if (trigger?.contains(target) || popoverRef.current?.contains(target)) return;
      setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        setOpen(false);
        triggerRef.current?.focus();
        return;
      }
      if (event.key !== 'Tab' || !popoverRef.current) return;
      // 日历通过 Portal 挂在 body；避免外层 Modal 的焦点循环把 Tab 拦回表单。
      event.preventDefault();
      event.stopPropagation();
      const focusable = Array.from(popoverRef.current.querySelectorAll<HTMLElement>(
        'button:not([disabled]), select:not([disabled]), input:not([disabled])',
      )).filter((element) => element.offsetParent !== null);
      if (!focusable.length) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      const active = document.activeElement;
      if (event.shiftKey && (!popoverRef.current.contains(active) || active === first)) {
        last.focus();
      } else if (!event.shiftKey && (!popoverRef.current.contains(active) || active === last)) {
        first.focus();
      } else if (active instanceof HTMLElement) {
        const index = focusable.indexOf(active);
        const next = event.shiftKey ? focusable[index - 1] : focusable[index + 1];
        next?.focus();
      }
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    document.addEventListener('keydown', onKeyDown, true);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      document.removeEventListener('keydown', onKeyDown, true);
    };
  }, [open]);

  const openPicker = () => {
    if (disabled || readOnly) return;
    if (open) { setOpen(false); return; }
    const next = parseValue(value);
    setDraft(next);
    setView({ year: next.year, month: next.month });
    setError('');
    setOpen(true);
  };

  const changeMonth = (offset: number) => {
    const next = new Date(view.year, view.month + offset, 1, 12);
    setView({ year: next.getFullYear(), month: next.getMonth() });
  };

  const selectDate = (date: Date) => {
    setDraft((current) => ({
      ...current, year: date.getFullYear(), month: date.getMonth(), day: date.getDate(), empty: false,
    }));
    setError('');
    if (date.getMonth() !== view.month || date.getFullYear() !== view.year) {
      setView({ year: date.getFullYear(), month: date.getMonth() });
    }
  };

  const selectQuickDay = (offset: number) => {
    const now = new Date();
    const date = new Date(now.getFullYear(), now.getMonth(), now.getDate() + offset, 12);
    if (isDisabledDay(date)) return;
    const next: Parts = {
      ...draft,
      year: date.getFullYear(), month: date.getMonth(), day: date.getDate(), empty: false,
    };
    // 日期选择可直接生效；带时间的选择保留当前时分，仍由“确定”校验时间范围。
    if (inferredTime) {
      setDraft(next);
      setView({ year: next.year, month: next.month });
      setError('');
      return;
    }
    onChange(toValue(next, false, separator));
    setOpen(false);
  };

  const selectNow = () => {
    const now = new Date();
    const next: Parts = {
      year: now.getFullYear(), month: now.getMonth(), day: now.getDate(),
      hour: now.getHours(), minute: now.getMinutes(), second: now.getSeconds(),
      hasSeconds: draft.hasSeconds, empty: false,
    };
    setDraft(next);
    setView({ year: next.year, month: next.month });
    setError('');
  };

  const confirm = () => {
    if (draft.empty || isDisabledDay(new Date(draft.year, draft.month, draft.day, 12))) return;
    const date = new Date(draft.year, draft.month, draft.day, draft.hour, draft.minute, draft.second);
    const normalized: Parts = {
      ...draft,
      year: date.getFullYear(), month: date.getMonth(), day: date.getDate(),
      hour: date.getHours(), minute: date.getMinutes(), second: date.getSeconds(), empty: false,
    };
    if (inferredTime) {
      const candidate = date.getTime();
      const minTime = valueTimestamp(min ?? '');
      const maxTime = valueTimestamp(max ?? '', true);
      if (minTime !== null && candidate < minTime) {
        setError(`不能早于 ${min!.replace('T', ' ').slice(0, 16)}`);
        return;
      }
      if (maxTime !== null && candidate > maxTime) {
        setError(`不能晚于 ${max!.replace('T', ' ').slice(0, 16)}`);
        return;
      }
    }
    onChange(toValue(normalized, inferredTime, separator));
    setOpen(false);
  };

  const clear = () => {
    onChange('');
    setOpen(false);
  };

  const days = daysOfMonth(view.year, view.month);
  const selected = !draft.empty ? draft : null;

  return (
    <>
      {trigger === 'button' ? (
        <button
          ref={triggerRef as React.RefObject<HTMLButtonElement>}
          type="button"
          className={`dt-trigger ${open ? 'is-open' : ''} ${className}`}
          style={style}
          disabled={disabled}
          aria-haspopup="dialog"
          aria-expanded={open}
          aria-label={ariaLabel}
          onClick={openPicker}
        >
          <span className={value ? 'dt-value' : 'dt-placeholder'}>{display || placeholder || defaultPlaceholder}</span>
          <CalendarDays size={18} className="dt-icon" />
        </button>
      ) : (
        <span className="date-input-shell">
          <input
            ref={triggerRef as React.RefObject<HTMLInputElement>}
            id={id}
            name={name}
            type="text"
            className={className}
            style={style}
            value={display}
            placeholder={placeholder || defaultPlaceholder}
            disabled={disabled}
            readOnly
            required={required}
            aria-label={ariaLabel}
            aria-haspopup="dialog"
            aria-expanded={open}
            onClick={openPicker}
            onKeyDown={(event) => {
              if (['Enter', ' ', 'ArrowDown'].includes(event.key)) {
                event.preventDefault();
                openPicker();
              }
            }}
          />
          <CalendarDays className="date-input-calendar-icon" size={14} aria-hidden="true" />
        </span>
      )}

      {open && createPortal(
        <div
          ref={popoverRef}
          className={`dt-popover dt-placement-${position.placement}`}
          style={{ left: position.left, top: position.top }}
          role="dialog"
          aria-label={inferredTime ? '选择日期和时间' : '选择日期'}
        >
          <div className="dt-calendar-head">
            <span className="dt-head-group">
              <button type="button" className="dt-icon-btn" aria-label="上一年" onClick={() => setView((current) => ({ ...current, year: current.year - 1 }))}><ChevronsLeft size={15} /></button>
              <button type="button" className="dt-icon-btn" aria-label="上一月" onClick={() => changeMonth(-1)}><ChevronLeft size={16} /></button>
            </span>
            <span className="dt-month-label">{view.year} 年 {view.month + 1} 月</span>
            <span className="dt-head-group">
              <button type="button" className="dt-icon-btn" aria-label="下一月" onClick={() => changeMonth(1)}><ChevronRight size={16} /></button>
              <button type="button" className="dt-icon-btn" aria-label="下一年" onClick={() => setView((current) => ({ ...current, year: current.year + 1 }))}><ChevronsRight size={15} /></button>
            </span>
          </div>

          <div className="dt-weekdays">
            {WEEKDAYS.map((day, index) => <span key={day} className={index >= 5 ? 'is-weekend' : ''}>{day}</span>)}
          </div>
          <div className="dt-days">
            {days.map((date) => {
              const parts = { year: date.getFullYear(), month: date.getMonth(), day: date.getDate() };
              const outside = date.getMonth() !== view.month;
              const isSelected = !!selected && sameDay(parts, selected);
              const isToday = sameDay(parts, todayParts);
              const weekend = date.getDay() === 0 || date.getDay() === 6;
              const disabledDay = isDisabledDay(date);
              return (
                <button
                  type="button"
                  key={dateKey(parts)}
                  className={[
                    'dt-day', outside ? 'is-outside' : '', weekend ? 'is-weekend' : '',
                    isSelected ? 'is-selected' : '', isToday ? 'is-today' : '',
                  ].filter(Boolean).join(' ')}
                  aria-label={dateKey(parts)}
                  aria-pressed={isSelected}
                  disabled={disabledDay}
                  onClick={() => selectDate(date)}
                >
                  {date.getDate()}
                </button>
              );
            })}
          </div>

          {inferredTime && <div className="dt-time-row">
            <span className="dt-time-label">时间</span>
            <span className="dt-time-select">
              <select aria-label="小时" value={draft.hour} onChange={(event) => setDraft((current) => ({ ...current, hour: Number(event.target.value) }))}>
                {HOURS.map((hour) => <option key={hour} value={hour}>{pad(hour)} 时</option>)}
              </select>
              <ChevronDown size={13} />
            </span>
            <span className="dt-time-colon">:</span>
            <span className="dt-time-select">
              <select aria-label="分钟" value={draft.minute} onChange={(event) => setDraft((current) => ({ ...current, minute: Number(event.target.value) }))}>
                {MINUTES.map((minute) => <option key={minute} value={minute}>{pad(minute)} 分</option>)}
              </select>
              <ChevronDown size={13} />
            </span>
          </div>}

          {error && <div className="dt-error" role="alert">{error}</div>}

          <div className="dt-quick-row" role="group" aria-label="快捷日期">
            {[
              { label: '今天', offset: 0 },
              { label: '昨天', offset: -1 },
              { label: '明天', offset: 1 },
            ].map((option) => {
              const now = new Date();
              const date = new Date(now.getFullYear(), now.getMonth(), now.getDate() + option.offset, 12);
              const parts = { year: date.getFullYear(), month: date.getMonth(), day: date.getDate() };
              const active = !draft.empty && sameDay(parts, draft);
              return <button
                key={option.label}
                type="button"
                className={active ? 'is-active' : ''}
                disabled={isDisabledDay(date)}
                onClick={() => selectQuickDay(option.offset)}
              >{option.label}</button>;
            })}
          </div>

          <div className="dt-footer">
            <span className="dt-footer-left">
              <button type="button" className="dt-now-btn" onClick={selectNow}>此刻</button>
              {canClear && value && <button type="button" className="dt-clear-btn" onClick={clear}>清除</button>}
            </span>
            <button type="button" className="dt-confirm-btn" onClick={confirm} disabled={draft.empty || isDisabledDay(new Date(draft.year, draft.month, draft.day, 12))}>确定</button>
          </div>
        </div>,
        document.body,
      )}
    </>
  );
}
