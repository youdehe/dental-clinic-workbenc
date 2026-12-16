import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Sparkles } from 'lucide-react';
import type { RecordTextField } from '@/domain/types';
import {
  applySuggestionText, getInlineGhost, getSuggestionQuery, getSuggestions, nextCompletionChunk,
  type ClinicalSpecialtyKey, type SuggestionCandidate, type SuggestionQuery,
} from '@/services/clinicalSuggestionService';
import {
  SUGGESTION_LEARNING_EVENT, getSuggestionLearning, learningKey, rememberSuggestionAccepted,
  type SuggestionLearningMap,
} from '@/services/clinicalSuggestionLearningService';
import { useSession } from '@/services/session';

interface SuggestingTextareaProps {
  field: RecordTextField;
  value: string;
  onChange: (value: string) => void;
  index: SuggestionCandidate[];
  specialties: ClinicalSpecialtyKey[];
  className?: string;
  placeholder?: string;
  maxLength?: number;
  rows?: number;
  disabled?: boolean;
  ariaLabel?: string;
  id?: string;
  /** 关闭后保留普通文本框行为，不弹出联想。 */
  enabled?: boolean;
  /** 顺序书写时，由前一字段生成的整段预填建议；仅空字段显示虚影，Tab/Enter 接受。 */
  nextFieldPrefill?: string;
  /** 接受预填后回调，供病历抽屉聚焦下一个未填字段。 */
  onPrefillAccepted?: () => void;
}

const MIRROR_STYLE_KEYS = [
  'boxSizing', 'width', 'height', 'paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft',
  'borderTopWidth', 'borderRightWidth', 'borderBottomWidth', 'borderLeftWidth',
  'fontFamily', 'fontSize', 'fontWeight', 'fontStyle', 'fontVariant', 'letterSpacing', 'lineHeight',
  'textTransform', 'wordSpacing', 'textIndent', 'whiteSpace', 'wordWrap', 'overflowWrap',
  'tabSize', 'textAlign', 'direction',
] as const;

/**
 * 病历输入框：代码补全式行内虚影 + 候选下拉。
 * Enter/Tab 接受虚影或选中候选；↑↓ 切换候选；Esc 关闭。中文组词期间不拦截按键。
 */
export function SuggestingTextarea({
  field, value, onChange, index, specialties, className, placeholder,
  maxLength = 500, rows = 1, disabled, ariaLabel, id, enabled = true,
  nextFieldPrefill, onPrefillAccepted,
}: SuggestingTextareaProps) {
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const mirrorRef = useRef<HTMLDivElement>(null);
  const { currentUser } = useSession();
  const actorId = currentUser?.id ?? '';
  const [learning, setLearning] = useState<SuggestionLearningMap>(() => getSuggestionLearning(actorId));
  const [open, setOpen] = useState(false);
  const [focused, setFocused] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const [queryState, setQueryState] = useState<SuggestionQuery>({ query: '', replaceLength: 0, start: 0, end: 0 });
  const [dropUp, setDropUp] = useState(false);
  const [ghostPos, setGhostPos] = useState<{ top: number; left: number; height: number } | null>(null);
  /** 用户在当前空字段主动关闭预填后，本次聚焦不再反复弹出。 */
  const [prefillDismissed, setPrefillDismissed] = useState(false);
  /** 接受一个小段后保留原候选剩余文本，实现连续 Enter 逐段补全。 */
  const continuationRef = useRef<{ content: string; remaining: string; source: SuggestionCandidate['source'] } | null>(null);

  useEffect(() => {
    const refreshLearning = () => setLearning(getSuggestionLearning(actorId));
    refreshLearning();
    window.addEventListener(SUGGESTION_LEARNING_EVENT, refreshLearning);
    return () => window.removeEventListener(SUGGESTION_LEARNING_EVENT, refreshLearning);
  }, [actorId]);

  const suggestions = useMemo(() => getSuggestions(index, {
    field, query: queryState.query, specialties, limit: 8, learning, learningKey,
  }), [index, field, queryState.query, specialties, learning]);

  const prefillText = useMemo(() => {
    if (!focused || prefillDismissed || value.trim() || !nextFieldPrefill?.trim()) return '';
    return nextFieldPrefill.trim().slice(0, maxLength);
  }, [focused, prefillDismissed, value, nextFieldPrefill, maxLength]);

  const ghost = useMemo(() => {
    if (prefillText) {
      return {
        candidate: { id: 'next-field-prefill', content: prefillText, source: '规范词库' as const, field, specialties: [] },
        suffix: prefillText, remaining: prefillText, matchedLength: 0, word: '',
      };
    }
    if (!focused || !open) return null;
    const continuation = continuationRef.current;
    if (continuation?.remaining.trim()) {
      const suffix = nextCompletionChunk(continuation.remaining.replace(/^\s+/, ''));
      return {
        candidate: { id: 'continuation', content: continuation.content, source: continuation.source },
        suffix, remaining: continuation.remaining, matchedLength: 0, word: '',
      };
    }
    // 光标不在末尾时不显示行内虚影，避免把后文错位。
    if (queryState.end !== value.length) return null;
    return getInlineGhost(suggestions, queryState.query, activeIndex);
  }, [prefillText, focused, open, queryState.end, queryState.query, suggestions, activeIndex, value.length]);

  const close = () => setOpen(false);

  const refresh = (nextValue: string, caret: number) => {
    continuationRef.current = null;
    setQueryState(getSuggestionQuery(nextValue, caret));
    setActiveIndex(0);
  };

  const updateGhostPosition = () => {
    const textarea = textareaRef.current;
    const mirror = mirrorRef.current;
    if (!textarea || !mirror) return;
    const style = window.getComputedStyle(textarea);
    for (const key of MIRROR_STYLE_KEYS) {
      (mirror.style as unknown as Record<string, string>)[key] = style[key];
    }
    // 镜像层与 textarea 外框重合，文字从 padding 内开始；坐标再减去边框与滚动。
    mirror.style.top = '0';
    mirror.style.left = '0';
    mirror.style.right = 'auto';
    mirror.style.bottom = 'auto';
    mirror.style.whiteSpace = 'pre-wrap';
    mirror.style.wordBreak = 'break-word';
    mirror.style.overflow = 'hidden';
    mirror.style.height = `${textarea.offsetHeight}px`;
    const marker = mirror.querySelector<HTMLSpanElement>('[data-ghost-marker]');
    if (!marker) { setGhostPos(null); return; }
    const borderTop = Number.parseFloat(style.borderTopWidth) || 0;
    const borderLeft = Number.parseFloat(style.borderLeftWidth) || 0;
    setGhostPos({
      top: marker.offsetTop - textarea.scrollTop + borderTop,
      left: marker.offsetLeft - textarea.scrollLeft + borderLeft,
      height: marker.offsetHeight || Number.parseFloat(style.lineHeight) || 20,
    });
  };

  useLayoutEffect(() => {
    if (ghost) updateGhostPosition();
    else setGhostPos(null);
  }, [ghost, value, className]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!ghost) return;
    const textarea = textareaRef.current;
    const onScroll = () => updateGhostPosition();
    textarea?.addEventListener('scroll', onScroll);
    window.addEventListener('resize', onScroll);
    return () => {
      textarea?.removeEventListener('scroll', onScroll);
      window.removeEventListener('resize', onScroll);
    };
  }, [ghost]); // eslint-disable-line react-hooks/exhaustive-deps

  const openPanel = () => {
    const element = textareaRef.current;
    if (!element || !enabled) return;
    refresh(element.value, element.selectionStart);
    const rect = element.getBoundingClientRect();
    setDropUp(window.innerHeight - rect.bottom < 300 && rect.top > 300);
    setOpen(true);
  };

  const accept = (candidate: SuggestionCandidate & { matchedLength?: number }, contentOverride?: string) => {
    const element = textareaRef.current;
    if (!element) return;
    const selectionStart = element.selectionStart;
    const selectionEnd = element.selectionEnd;
    const content = contentOverride ?? candidate.content;
    const matchedLength = contentOverride !== undefined ? 0 : candidate.matchedLength ?? 0;
    const result = applySuggestionText(
      value, selectionStart, selectionEnd, content,
      selectionStart === selectionEnd ? matchedLength : 0,
    );
    const nextValue = result.value.slice(0, maxLength);
    const nextCaret = Math.min(result.caret, nextValue.length);
    onChange(nextValue);
    // 整句采纳记录学习；连续接受同一候选的一个小句时，也按实际写入内容累计偏好。
    rememberSuggestionAccepted({ actorId, field, content: candidate.content, source: candidate.source });
    setOpen(false);
    setFocused(true);
    requestAnimationFrame(() => {
      const node = textareaRef.current;
      if (!node) return;
      node.focus();
      node.setSelectionRange(nextCaret, nextCaret);
      const query = getSuggestionQuery(nextValue, nextCaret);
      setQueryState(query);
      setOpen(true);
    });
  };

  const acceptGhost = (preview = ghost) => {
    if (!preview) return false;
    const element = textareaRef.current;
    if (!element) return false;
    // 虚影只在光标位于末尾时出现，接受时保留用户已输入的前缀，只追加后缀小段。
    const nextValue = `${value.slice(0, element.selectionStart)}${preview.suffix}${value.slice(element.selectionEnd)}`.slice(0, maxLength);
    const nextCaret = Math.min(element.selectionStart + preview.suffix.length, nextValue.length);
    const remainder = preview.remaining.slice(preview.suffix.length);
    continuationRef.current = remainder.trim()
      ? { content: preview.candidate.content, remaining: remainder, source: preview.candidate.source }
      : null;
    onChange(nextValue);
    rememberSuggestionAccepted({ actorId, field, content: preview.candidate.content, source: preview.candidate.source });
    const acceptedPrefill = Boolean(prefillText);
    if (acceptedPrefill) {
      continuationRef.current = null;
      setPrefillDismissed(true);
      onPrefillAccepted?.();
    }
    setFocused(true);
    requestAnimationFrame(() => {
      const node = textareaRef.current;
      if (!node) return;
      node.focus();
      node.setSelectionRange(nextCaret, nextCaret);
      setQueryState(getSuggestionQuery(nextValue, nextCaret));
      setOpen(true);
    });
    return true;
  };

  const onKeyDown = (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === 'Escape' && open) {
      event.preventDefault();
      event.stopPropagation();
      close();
      return;
    }
    const continuation = continuationRef.current;
    if (!open && !continuation) return;
    if (event.key === 'ArrowDown') {
      if (!suggestions.length) return;
      event.preventDefault();
      setActiveIndex((before) => (before + 1) % suggestions.length);
      return;
    }
    if (event.key === 'ArrowUp') {
      if (!suggestions.length) return;
      event.preventDefault();
      setActiveIndex((before) => (before - 1 + suggestions.length) % suggestions.length);
      return;
    }
    if (event.key === 'Tab') {
      if (ghost) {
        event.preventDefault();
        acceptGhost();
      }
      return;
    }
    if (event.key === 'Enter' && !event.shiftKey) {
      // 连续补全优先于换行：只要还有上一候选的余文，Enter 就继续追加下一小段。
      if (ghost || continuation?.remaining) {
        event.preventDefault();
        if (!acceptGhost() && continuation?.remaining) {
          const suffix = nextCompletionChunk(continuation.remaining.replace(/^\s+/, ''));
          acceptGhost({
            candidate: { id: 'continuation', content: continuation.content, source: continuation.source },
            suffix, remaining: continuation.remaining, matchedLength: 0, word: '',
          });
        }
      } else if (queryState.query && suggestions.length) {
        event.preventDefault();
        accept(suggestions[Math.min(activeIndex, suggestions.length - 1)]);
      }
    }
  };

  const ghostSuffix = ghost?.suffix ?? '';

  return <div className={`suggest-textarea-shell${dropUp ? ' drop-up' : ''}`}>
    <textarea
      ref={textareaRef}
      id={id}
      data-record-field={field}
      className={className}
      value={value}
      rows={rows}
      maxLength={maxLength}
      disabled={disabled}
      aria-label={ariaLabel}
      aria-autocomplete="list"
      aria-expanded={open && suggestions.length > 0}
      placeholder={focused ? '' : placeholder}
      onFocus={(event) => { setPrefillDismissed(false); setFocused(true); openPanel(); }}
      onBlur={() => { setFocused(false); setPrefillDismissed(false); window.setTimeout(close, 120); }}
      onClick={(event) => refresh(event.currentTarget.value, event.currentTarget.selectionStart)}
      onKeyUp={(event) => {
        if (['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) {
          refresh(event.currentTarget.value, event.currentTarget.selectionStart);
        }
      }}
      onChange={(event) => {
        onChange(event.target.value);
        refresh(event.target.value, event.target.selectionStart);
        if (enabled) setOpen(true);
      }}
      onKeyDown={onKeyDown}
    />

    {/* 隐藏镜像层用于计算光标坐标，文字本身不可见，避免出现双重文本。 */}
    <div ref={mirrorRef} className="record-ghost-mirror" aria-hidden="true">
      {value}
      {ghost && <span data-ghost-marker className="record-ghost-text">{ghostSuffix}</span>}
    </div>
    {ghost && ghostPos && <span
      className={`record-inline-ghost${prefillText ? ' is-next-prefill' : ''}`}
      style={{ top: ghostPos.top, left: ghostPos.left, lineHeight: `${ghostPos.height}px` }}
    >{ghostSuffix}<kbd>Tab{prefillText ? ' 填入' : ''}</kbd></span>}

    {open && suggestions.length > 0 && <div className="record-suggest-panel" role="listbox" aria-label="病历常用短语">
      <div className="record-suggest-head">
        <span><Sparkles size={11} />{queryState.query ? '匹配短语' : '常用短语'}</span>
        <span>↑↓ 切换 · Enter/Tab 补全 · Esc 关闭</span>
      </div>
      <div className="record-suggest-list">
        {suggestions.map((item, index) => <button
          type="button"
          key={item.id}
          role="option"
          aria-selected={index === activeIndex}
          className={`record-suggest-item${index === activeIndex ? ' active' : ''}`}
          onMouseDown={(event) => event.preventDefault()}
          onMouseEnter={() => setActiveIndex(index)}
          onClick={() => accept(item)}
          title={item.content}
        >
          <span className="record-suggest-content">{item.content}</span>
          <em className={`record-suggest-source source-${item.source}`}>{item.source}</em>
        </button>)}
      </div>
    </div>}
  </div>;
}
