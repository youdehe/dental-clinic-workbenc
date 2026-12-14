import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronDown } from 'lucide-react';

const DURATION_OPTIONS = [15, 30, 45, 60, 90, 120];

/** 持续时长选择：使用圆角浮层替代边缘锐利的系统原生下拉。 */
export function DurationSelect({ value, onChange }: { value: number; onChange: (minutes: number) => void }) {
  const [open, setOpen] = useState(false);
  const [position, setPosition] = useState({ left: 0, top: 0, width: 0, placement: 'bottom' as 'bottom' | 'top' });
  const triggerRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);

  const updatePosition = useCallback(() => {
    const rect = triggerRef.current?.getBoundingClientRect();
    if (!rect) return;
    const height = popoverRef.current?.offsetHeight ?? 264;
    const gap = 8;
    const below = window.innerHeight - rect.bottom;
    const placement = below < height + gap && rect.top > below ? 'top' : 'bottom';
    setPosition({
      left: rect.left,
      width: rect.width,
      top: placement === 'bottom' ? rect.bottom + gap : Math.max(12, rect.top - height - gap),
      placement,
    });
  }, []);

  useLayoutEffect(() => {
    if (!open) return;
    updatePosition();
    window.addEventListener('resize', updatePosition);
    window.addEventListener('scroll', updatePosition, true);
    return () => {
      window.removeEventListener('resize', updatePosition);
      window.removeEventListener('scroll', updatePosition, true);
    };
  }, [open, updatePosition]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: MouseEvent) => {
      const target = event.target as Node;
      if (triggerRef.current?.contains(target) || popoverRef.current?.contains(target)) return;
      setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown, true);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown, true);
    };
  }, [open]);

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        className={`dt-trigger duration-trigger ${open ? 'is-open' : ''}`}
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => setOpen((current) => !current)}
      >
        <span>{value} 分钟</span>
        <ChevronDown size={17} className={`duration-arrow ${open ? 'is-open' : ''}`} />
      </button>
      {open && createPortal(
        <div
          ref={popoverRef}
          className={`duration-popover dt-placement-${position.placement}`}
          style={{ left: position.left, top: position.top, width: position.width }}
          role="listbox"
          aria-label="选择持续时长"
        >
          {DURATION_OPTIONS.map((minutes) => (
            <button
              type="button"
              key={minutes}
              role="option"
              aria-selected={value === minutes}
              className={`duration-option ${value === minutes ? 'is-selected' : ''}`}
              onClick={() => { onChange(minutes); setOpen(false); }}
            >
              <span>{minutes} 分钟</span>
              {value === minutes && <Check size={15} />}
            </button>
          ))}
        </div>,
        document.body,
      )}
    </>
  );
}
