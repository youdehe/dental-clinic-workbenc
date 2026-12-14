import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { Search, UserRound, X } from 'lucide-react';
import { db } from '@/data/db';

const EMPTY_LIST_LIMIT = 8;

export function PatientSelect({
  value, onChange, disabled, allowEmpty = false,
  placeholder = '输入姓名、门诊编号或手机号查找',
  emptyHint,
  listOnEmpty = true,
  rightSlot,
}: {
  value?: string;
  onChange: (patientId: string | undefined) => void;
  disabled?: boolean;
  allowEmpty?: boolean;
  placeholder?: string;
  emptyHint?: string;
  listOnEmpty?: boolean;
  rightSlot?: React.ReactNode;
}) {
  const [keyword, setKeyword] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const itemRefs = useRef<Map<number, HTMLButtonElement>>(new Map());
  const patients = useLiveQuery(() => db.patients.filter((p) => p.status === 'ACTIVE' && !p.deletedAt).toArray(), [], []) ?? [];
  const selected = patients.find((patient) => patient.id === value);
  const query = keyword.trim().toLowerCase();
  const matched = useMemo(() => {
    return patients.filter((patient) => !query ||
      patient.name.toLowerCase().includes(query) ||
      patient.chartNo.toLowerCase().includes(query) ||
      patient.phone?.includes(query));
  }, [patients, query]);

  // 未输入关键词时只列前几条，避免长列表把表单整体顶下去。
  const displayed = query ? matched.slice(0, 30) : matched.slice(0, listOnEmpty ? EMPTY_LIST_LIMIT : 0);
  const options = useMemo(() => {
    const rows: Array<{ key: string; patient?: (typeof patients)[number] }> = displayed.map((patient) => ({ key: patient.id, patient }));
    return allowEmpty ? [{ key: '__unlinked__' }, ...rows] : rows;
  }, [displayed, allowEmpty, patients]);

  useEffect(() => { setActiveIndex(0); }, [keyword]);

  useEffect(() => {
    itemRefs.current.get(activeIndex)?.scrollIntoView({ block: 'nearest' });
  }, [activeIndex]);

  const pick = (index: number) => {
    const row = options[index];
    if (!row) return;
    if (!row.patient) { onChange(undefined); setKeyword(''); return; }
    onChange(row.patient.id);
    setKeyword('');
  };

  if (selected) {
    return (
      <div className="selected-patient">
        <span className="avatar">{selected.name.slice(-1)}</span>
        <div>
          <strong>{selected.name}</strong>
          <span>{selected.chartNo} · {selected.phone || '无手机号'} · {selected.gender === 'MALE' ? '男' : selected.gender === 'FEMALE' ? '女' : '性别未记录'}</span>
        </div>
        {!disabled && <button type="button" className="icon-btn" aria-label="更换患者" onClick={(event) => { event.preventDefault(); event.stopPropagation(); onChange(undefined); setKeyword(''); }}><X size={15} /></button>}
      </div>
    );
  }

  return (
    <div className="patient-select">
      <div className="search-box">
        <Search size={15} />
        <input
          className="input"
          value={keyword}
          onChange={(event) => setKeyword(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'ArrowDown') { event.preventDefault(); setActiveIndex((index) => Math.min(options.length - 1, index + 1)); return; }
            if (event.key === 'ArrowUp') { event.preventDefault(); setActiveIndex((index) => Math.max(0, index - 1)); return; }
            if (event.key === 'Enter') { event.preventDefault(); event.stopPropagation(); pick(activeIndex); return; }
            if (event.key === 'Escape' && keyword) { event.preventDefault(); event.stopPropagation(); setKeyword(''); }
          }}
          placeholder={placeholder}
          aria-label="查找患者"
          aria-autocomplete="list"
          autoComplete="off"
          autoFocus
        />
        {rightSlot}
      </div>
      {(!query && !listOnEmpty) ? null : options.length > 0 ? (
        <div className="patient-select-options" role="listbox" aria-label="患者候选">
          {query && matched.length > 0 && <div className="patient-select-count">匹配 {matched.length} 位患者{matched.length > 30 ? '，仅显示前 30 位' : ''}</div>}
          {options.map((option, index) => (
            <button
              type="button"
              key={option.key}
              role="option"
              aria-selected={activeIndex === index}
              ref={(node) => {
                if (node) itemRefs.current.set(index, node);
                else itemRefs.current.delete(index);
              }}
              className={`patient-select-option ${activeIndex === index ? 'is-active' : ''} ${option.patient ? '' : 'is-unlinked'}`}
              onMouseEnter={() => setActiveIndex(index)}
              onClick={(event) => { event.preventDefault(); event.stopPropagation(); pick(index); }}
            >
              {option.patient ? (
                <>
                  <span className="avatar">{option.patient.name.slice(-1)}</span>
                  <span className="patient-option-main">
                    <strong>{option.patient.name}</strong>
                    <small>{option.patient.chartNo} · {option.patient.phone || '无手机号'} · {option.patient.gender === 'MALE' ? '男' : option.patient.gender === 'FEMALE' ? '女' : '性别未记录'}</small>
                  </span>
                </>
              ) : (
                <><UserRound size={16} /><span>暂不关联患者（进入待关联）</span></>
              )}
            </button>
          ))}
        </div>
      ) : query ? (
        <div className="patient-select-empty">{emptyHint ?? '没有匹配患者，请确认姓名或先建立患者档案。'}</div>
      ) : null}
      {listOnEmpty && !query && matched.length > displayed.length && (
        <div className="patient-select-more">共 {matched.length} 位患者，输入姓名 / 病历号 / 手机号可快速筛选</div>
      )}
    </div>
  );
}
