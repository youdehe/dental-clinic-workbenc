import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Sparkles } from 'lucide-react';
import type { RecordTextField } from '@/domain/types';
import {
  applySuggestionText, getSuggestionQuery, getSuggestions,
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
}

/**
 * 病历文本输入框：聚焦或输入时展示短语联想。
 * 使用中文输入法组词期间不拦截 Enter；↑↓ 选择，Enter/Tab 填入，Esc 仅关闭联想。
 */
export function SuggestingTextarea({
  field, value, onChange, index, specialties, className, placeholder,
  maxLength = 500, rows = 1, disabled, ariaLabel, id, enabled = true,
}: SuggestingTextareaProps) {
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const { currentUser } = useSession();
  const actorId = currentUser?.id ?? '';
  const [learning, setLearning] = useState<SuggestionLearningMap>(() => getSuggestionLearning(actorId));
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const [queryState, setQueryState] = useState<SuggestionQuery>({ query: '', replaceLength: 0, start: 0, end: 0 });
  const [dropUp, setDropUp] = useState(false);

  useEffect(() => {
    const refreshLearning = () => setLearning(getSuggestionLearning(actorId));
    refreshLearning();
    window.addEventListener(SUGGESTION_LEARNING_EVENT, refreshLearning);
    return () => window.removeEventListener(SUGGESTION_LEARNING_EVENT, refreshLearning);
  }, [actorId]);

  const suggestions = useMemo(() => getSuggestions(index, {
    field, query: queryState.query, specialties, limit: 8, learning, learningKey,
  }), [index, field, queryState.query, specialties, learning]);

  const close = () => setOpen(false);

  const refresh = (nextValue: string, caret: number) => {
    setQueryState(getSuggestionQuery(nextValue, caret));
    setActiveIndex(0);
  };

  const openPanel = () => {
    const element = textareaRef.current;
    if (!element || !enabled) return;
    refresh(element.value, element.selectionStart);
    const rect = element.getBoundingClientRect();
    setDropUp(window.innerHeight - rect.bottom < 300 && rect.top > 300);
    setOpen(true);
  };

  const accept = (candidate: SuggestionCandidate & { matchedLength?: number }) => {
    const element = textareaRef.current;
    if (!element) return;
    const selectionStart = element.selectionStart;
    const selectionEnd = element.selectionEnd;
    const result = applySuggestionText(
      value, selectionStart, selectionEnd, candidate.content,
      selectionStart === selectionEnd ? candidate.matchedLength ?? 0 : 0,
    );
    // 与原生 maxLength 保持一致，避免一键填入超出字段上限。
    const nextValue = result.value.slice(0, maxLength);
    const nextCaret = Math.min(result.caret, nextValue.length);
    onChange(nextValue);
    rememberSuggestionAccepted({ actorId, field, content: candidate.content, source: candidate.source });
    setOpen(false);
    requestAnimationFrame(() => {
      const node = textareaRef.current;
      if (!node) return;
      node.focus();
      node.setSelectionRange(nextCaret, nextCaret);
    });
  };

  const onKeyDown = (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (!open || !suggestions.length || event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setActiveIndex((before) => (before + 1) % suggestions.length);
      return;
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault();
      setActiveIndex((before) => (before - 1 + suggestions.length) % suggestions.length);
      return;
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      close();
      return;
    }
    // 空查询时 Enter 正常换行、Tab 正常切换字段；输入关键词后才接受联想。
    if (event.key === 'Enter' || event.key === 'Tab') {
      if (!queryState.query) return;
      event.preventDefault();
      accept(suggestions[Math.min(activeIndex, suggestions.length - 1)]);
    }
  };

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
      placeholder={placeholder}
      onFocus={openPanel}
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
      onBlur={() => window.setTimeout(close, 120)}
    />
    {open && suggestions.length > 0 && <div className="record-suggest-panel" role="listbox" aria-label="病历常用短语">
      <div className="record-suggest-head">
        <span><Sparkles size={11} />{queryState.query ? '匹配短语' : '常用短语'}</span>
        <span>↑↓ 选择 · Enter 填入</span>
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
