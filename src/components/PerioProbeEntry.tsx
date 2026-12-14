import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ArrowRight, Check } from 'lucide-react';
import type { SiteRecord } from '@/domain/types';
import { SITE_LABELS } from '@/domain/labels';
import { validatePpd } from '@/domain/perio';

interface Props {
  site: SiteRecord;
  toothCode: string;
  disabled?: boolean;
  readOnly?: boolean;
  autoFocus?: boolean;
  isLast?: boolean;
  onCommit: (ppd: number | undefined, options?: { advance?: boolean }) => void;
  onAdvance: () => void;
}

/**
 * 连续 PPD 录入：Enter/按钮提交并前进，Esc 还原本次输入。
 * 输入在失焦或前进时只提交一次，避免逐位输入 12 时先写入 1。
 */
export function PerioProbeEntry({
  site, toothCode, disabled, readOnly, autoFocus = true, isLast, onCommit, onAdvance,
}: Props) {
  const [draft, setDraft] = useState(site.ppd === undefined ? '' : String(site.ppd));
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);
  const escapeCancel = useRef(false);

  useLayoutEffect(() => {
    setDraft(site.ppd === undefined ? '' : String(site.ppd));
    setEditing(false);
    setError('');
    escapeCancel.current = false;
    if (autoFocus && !readOnly && !disabled) {
      inputRef.current?.focus({ preventScroll: true });
      inputRef.current?.select();
    }
    // 仅切换位点时自动聚焦；当前位点 PPD 更新不能再次抢走焦点。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [site.id, autoFocus, readOnly, disabled]);

  useEffect(() => {
    if (document.activeElement !== inputRef.current) {
      setDraft(site.ppd === undefined ? '' : String(site.ppd));
    }
  }, [site.ppd]);

  const reset = () => {
    setDraft(site.ppd === undefined ? '' : String(site.ppd));
    setError('');
    setEditing(false);
  };

  const commit = (advance: boolean): boolean => {
    const raw = draft.trim();
    if (raw === '') {
      if (site.ppd !== undefined) onCommit(undefined, { advance });
      setError('');
      if (advance) onAdvance();
      return true;
    }
    const value = Number(raw);
    const validation = validatePpd(value);
    if (validation && !validation.startsWith('PPD 超过')) {
      setError(validation);
      inputRef.current?.focus();
      return false;
    }
    if (value !== site.ppd) onCommit(value, { advance });
    setError('');
    if (advance) onAdvance();
    return true;
  };

  if (readOnly) {
    return <div className="perio-probe-readonly">
      <span>PPD</span>
      <strong>{site.ppd ?? '—'}</strong><small>mm</small>
      <em>只读</em>
    </div>;
  }

  return <div className="perio-probe-entry">
    <label className="perio-probe-field">
      <span>探诊深度 PPD</span>
      <div className={`perio-probe-input-shell ${error ? 'invalid' : ''}`}>
        <input
          ref={inputRef}
          className="input"
          type="number"
          inputMode="numeric"
          min={1}
          max={20}
          step={1}
          value={draft}
          disabled={disabled}
          placeholder="未测"
          aria-label={`${toothCode} ${SITE_LABELS[site.siteCode]} PPD，输入后按 Enter 下一点`}
          aria-invalid={!!error}
          onFocus={(event) => { setEditing(true); event.target.select(); }}
          onChange={(event) => { setDraft(event.target.value); setError(''); }}
          onBlur={() => {
            if (escapeCancel.current) {
              escapeCancel.current = false;
              reset();
              return;
            }
            // 点击“下一点”时由按钮统一提交并前进，避免 blur 与 click 重复跳点。
            if (document.activeElement?.classList.contains('perio-probe-next')) return;
            commit(false);
            setEditing(false);
          }}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault();
              commit(true);
            } else if (event.key === 'Escape') {
              event.preventDefault();
              escapeCancel.current = true;
              reset();
              event.currentTarget.blur();
            }
          }}
        />
        <span>mm</span>
      </div>
    </label>
    {error ? <div className="perio-probe-error" role="alert">{error}</div>
      : validatePpd(site.ppd)?.startsWith('PPD 超过') ? <div className="perio-probe-warning">{validatePpd(site.ppd)}，请复核</div>
        : <div className="perio-probe-help">{editing ? 'Enter 记录并前进 · Esc 还原' : '输入 1–20 mm；留空表示未检查'}</div>}
    <div className="perio-probe-actions">
      <ButtonLike disabled={disabled} onClick={() => commit(true)} icon={isLast ? <Check size={15} /> : <ArrowRight size={15} />}>
        {isLast ? '保存最后一点' : '记录并下一点'}
      </ButtonLike>
    </div>
  </div>;
}

function ButtonLike({ children, disabled, onClick, icon }: {
  children: React.ReactNode;
  disabled?: boolean;
  onClick: () => void;
  icon: React.ReactNode;
}) {
  return <button type="button" className="btn btn-primary btn-sm perio-probe-next" disabled={disabled} onMouseDown={(event) => event.preventDefault()} onClick={onClick}>
    {children}{icon}
  </button>;
}
