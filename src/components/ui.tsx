import React, { createContext, useCallback, useContext, useEffect, useId, useMemo, useRef, useState } from 'react';
import { CheckCircle2, ChevronRight, Inbox, Info, X, XCircle } from 'lucide-react';

// 多层弹窗叠加时，只有最上层响应 Esc 与焦点循环，避免开卡 / 收费弹窗连带关闭下层窗口。
const openModalStack: string[] = [];

export type Tone = 'blue' | 'cyan' | 'green' | 'orange' | 'red' | 'purple' | 'gray';

export function Badge({ children, tone = 'gray', dot = false }: { children: React.ReactNode; tone?: Tone; dot?: boolean }) {
  return <span className={`badge badge-${tone}`}>{dot && <i className="badge-dot" />}{children}</span>;
}

export function Button({
  children, variant = 'secondary', size = 'md', icon, loading, className = '', type = 'button', ...props
}: React.ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: 'primary' | 'secondary' | 'ghost' | 'danger' | 'link';
  size?: 'sm' | 'md' | 'lg';
  icon?: React.ReactNode;
  loading?: boolean;
}) {
  return (
    <button
      className={`btn btn-${variant} btn-${size} ${className}`}
      type={type}
      {...props}
      disabled={props.disabled || loading}
    >
      {loading ? <span className="button-spinner" aria-hidden="true" /> : icon}
      {children}
    </button>
  );
}

export function IconButton({ label, children, className = '', ...props }: React.ButtonHTMLAttributes<HTMLButtonElement> & {
  label: string;
  children: React.ReactNode;
}) {
  return <button type="button" className={`icon-btn ${className}`} aria-label={label} title={label} {...props}>{children}</button>;
}

export function Card({ children, className = '', ...props }: React.HTMLAttributes<HTMLDivElement>) {
  return <div className={`card ${className}`} {...props}>{children}</div>;
}

export function PageHeader({
  title, description, actions, breadcrumb,
}: {
  title: React.ReactNode;
  description?: React.ReactNode;
  actions?: React.ReactNode;
  breadcrumb?: React.ReactNode;
}) {
  return (
    <div className="page-header">
      {breadcrumb && <div className="page-breadcrumb">{breadcrumb}</div>}
      <div className="page-heading-row">
        <div>
          <h1>{title}</h1>
          {description && <div className="page-description">{description}</div>}
        </div>
        {actions && <div className="page-actions">{actions}</div>}
      </div>
    </div>
  );
}

export function Field({
  label, required, hint, error, children, className = '', style,
}: {
  label: string;
  required?: boolean;
  hint?: React.ReactNode;
  error?: string | null;
  children: React.ReactNode;
  className?: string;
  style?: React.CSSProperties;
}) {
  return (
    <label className={`field ${className}`} style={style}>
      <span className="field-label">{label}{required && <em>*</em>}</span>
      {children}
      {error ? <span className="field-error">{error}</span> : hint ? <span className="field-hint">{hint}</span> : null}
    </label>
  );
}

export const inputClass = 'form-control';

export function EmptyState({
  icon, title, description, action, compact = false,
}: {
  icon?: React.ReactNode;
  title: string;
  description?: React.ReactNode;
  action?: React.ReactNode;
  compact?: boolean;
}) {
  return (
    <div className={`empty-state ${compact ? 'empty-compact' : ''}`}>
      <div className="empty-icon">{icon ?? <Inbox size={28} strokeWidth={1.5} />}</div>
      <div className="empty-title">{title}</div>
      {description && <div className="empty-description">{description}</div>}
      {action && <div className="empty-action">{action}</div>}
    </div>
  );
}

export function Modal({
  open, onClose, title, children, footer, width = 560, description,
  className = '', headerClassName = '', bodyClassName = '', footerClassName = '', backdropClassName = '',
}: {
  open: boolean;
  onClose: () => void;
  title: React.ReactNode;
  children: React.ReactNode;
  footer?: React.ReactNode;
  width?: number;
  description?: React.ReactNode;
  className?: string;
  headerClassName?: string;
  bodyClassName?: string;
  footerClassName?: string;
  /** 嵌套在病历等高层级抽屉上的弹窗，可单独提高遮罩层级。 */
  backdropClassName?: string;
}) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const modalId = titleId;
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    if (!open) return;
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const previousOverflow = document.body.style.overflow;
    openModalStack.push(modalId);
    document.body.style.overflow = 'hidden';
    const focusableSelector = 'button:not([disabled]), [href], input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
    const focusTimer = window.setTimeout(() => {
      const target = dialogRef.current?.querySelector<HTMLElement>('[autofocus]')
        ?? dialogRef.current?.querySelector<HTMLElement>(focusableSelector);
      target?.focus();
    }, 0);

    const onKeyDown = (event: KeyboardEvent) => {
      if (openModalStack[openModalStack.length - 1] !== modalId) return;
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        onCloseRef.current();
        return;
      }
      if (event.key !== 'Tab' || !dialogRef.current) return;
      const focusable = Array.from(dialogRef.current.querySelectorAll<HTMLElement>(focusableSelector))
        .filter((element) => element.offsetParent !== null);
      if (!focusable.length) {
        event.preventDefault();
        dialogRef.current.focus();
        return;
      }
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };

    document.addEventListener('keydown', onKeyDown);
    return () => {
      window.clearTimeout(focusTimer);
      document.removeEventListener('keydown', onKeyDown);
      const stackIndex = openModalStack.lastIndexOf(modalId);
      if (stackIndex >= 0) openModalStack.splice(stackIndex, 1);
      if (!openModalStack.length) document.body.style.overflow = previousOverflow;
      previousFocus?.focus();
    };
  }, [open, modalId]);

  if (!open) return null;
  return (
    <div className={`modal-backdrop ${backdropClassName}`} onMouseDown={(event) => {
      if (event.target === event.currentTarget) onClose();
    }}>
      <div ref={dialogRef} className={`modal ${className}`} role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1} style={{ width }}>
        <div className={`modal-header ${headerClassName}`}>
          <div>
            <h2 id={titleId}>{title}</h2>
            {description && <div className="modal-description">{description}</div>}
          </div>
          <IconButton label="关闭" onClick={onClose}><X size={19} /></IconButton>
        </div>
        <div className={`modal-body ${bodyClassName}`}>{children}</div>
        {footer && <div className={`modal-footer ${footerClassName}`}>{footer}</div>}
      </div>
    </div>
  );
}

export function ConfirmDialog({
  open, title, children, confirmText = '确认', danger, loading, onConfirm, onClose,
}: {
  open: boolean;
  title: string;
  children: React.ReactNode;
  confirmText?: string;
  danger?: boolean;
  loading?: boolean;
  onConfirm: () => void | Promise<void>;
  onClose: () => void;
}) {
  return (
    <Modal
      open={open}
      onClose={onClose}
      title={title}
      width={460}
      footer={<>
        <Button onClick={onClose}>取消</Button>
        <Button variant={danger ? 'danger' : 'primary'} loading={loading} onClick={onConfirm}>{confirmText}</Button>
      </>}
    >
      <div className="confirm-content">{children}</div>
    </Modal>
  );
}

export function Tabs<T extends string>({
  items, value, onChange,
}: {
  items: Array<{ value: T; label: React.ReactNode; count?: number }>;
  value: T;
  onChange: (value: T) => void;
}) {
  return (
    <div className="tabs" role="tablist">
      {items.map((item) => (
        <button
          key={item.value}
          role="tab"
          aria-selected={value === item.value}
          className={`tab ${value === item.value ? 'active' : ''}`}
          onClick={() => onChange(item.value)}
        >
          {item.label}
          {item.count !== undefined && <span className="tab-count">{item.count}</span>}
        </button>
      ))}
    </div>
  );
}

export function DefinitionRow({ label, children }: { label: React.ReactNode; children: React.ReactNode }) {
  return <div className="definition-row"><dt>{label}</dt><dd>{children ?? '—'}</dd></div>;
}

export function BreadcrumbLink({ children, onClick }: { children: React.ReactNode; onClick?: () => void }) {
  return <button className="breadcrumb-link" onClick={onClick}>{children}</button>;
}

export function SectionTitle({ title, extra }: { title: React.ReactNode; extra?: React.ReactNode }) {
  return <div className="section-title"><h3>{title}</h3>{extra}</div>;
}

export function Notice({ children, tone = 'blue', icon, className = '' }: { children: React.ReactNode; tone?: Tone; icon?: React.ReactNode; className?: string }) {
  return <div className={`notice notice-${tone} ${className}`.trim()}>{icon ?? <Info size={16} />}<div>{children}</div></div>;
}

export function Metric({ label, value, unit, hint, tone, onClick, active }: {
  label: string;
  value: React.ReactNode;
  unit?: string;
  hint?: React.ReactNode;
  tone?: Tone;
  onClick?: () => void;
  active?: boolean;
}) {
  const content = <>
    <div className="metric-label">{label}</div>
    <div className={`metric-value ${tone ? `text-${tone}` : ''}`}>{value}{unit && <small>{unit}</small>}</div>
    {hint && <div className="metric-hint">{hint}</div>}
  </>;
  if (onClick) return <button type="button" className={`metric is-clickable${active ? ' is-active' : ''}`} onClick={onClick} aria-pressed={active}>{content}</button>;
  return <div className="metric">{content}</div>;
}

interface ToastItem { id: number; message: string; type: 'success' | 'error' | 'info' }
const ToastContext = createContext<{ toast: (message: string, type?: ToastItem['type'], duration?: number) => void }>({
  toast: () => undefined,
});

export function ToastProvider({ children }: { children: React.ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([]);
  const toast = useCallback((message: string, type: ToastItem['type'] = 'success', duration = 3800) => {
    const id = Date.now() + Math.random();
    setItems((current) => [...current, { id, message, type }]);
    window.setTimeout(() => setItems((current) => current.filter((item) => item.id !== id)), duration);
  }, []);
  const value = useMemo(() => ({ toast }), [toast]);
  return (
    <ToastContext.Provider value={value}>
      {children}
      <div className="toast-stack" aria-live="polite">
        {items.map((item) => (
          <div key={item.id} className={`toast toast-${item.type}`}>
            {item.type === 'success' ? <CheckCircle2 size={17} /> : item.type === 'error' ? <XCircle size={17} /> : <Info size={17} />}
            <span>{item.message}</span>
            <button onClick={() => setItems((current) => current.filter((entry) => entry.id !== item.id))} aria-label="关闭提示"><X size={14} /></button>
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  );
}

export function useToast() {
  return useContext(ToastContext);
}

export function TableEmpty({ colSpan, text = '暂无符合条件的记录' }: { colSpan: number; text?: string }) {
  return <tr><td colSpan={colSpan}><EmptyState compact title={text} /></td></tr>;
}

export function LinkChevron() {
  return <ChevronRight size={15} className="row-chevron" />;
}
