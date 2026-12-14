import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { SiteCode, SiteRecord, ToothRecord } from '@/domain/types';
import {
  LOWER_LEFT, LOWER_RIGHT, SITE_LABELS, TOOTH_NAMES,
  UPPER_LEFT, UPPER_RIGHT,
} from '@/domain/labels';
import { getEffectiveCal } from '@/domain/perio';

interface Props {
  teeth: ToothRecord[];
  sites: SiteRecord[];
  selectedToothCode: string;
  selectedSiteId?: string;
  baselineMap?: Map<string, SiteRecord>;
  compareMode?: boolean;
  currentExamLabel?: string;
  baselineExamLabel?: string;
  comparisonFocus?: boolean;
  reference?: 'CEJ' | 'FIXED' | 'UNKNOWN';
  /** 仅草稿且允许编辑时开启；已确认/作废版本不提供写入口。 */
  editable?: boolean;
  viewSide?: PerioViewSide;
  onViewSideChange?: (side: PerioViewSide) => void;
  onPpdChange?: (toothCode: string, site: SiteRecord, ppd: number | undefined) => void;
  onRequestRevision?: () => void;
  onSelectSite: (toothCode: string, site: SiteRecord) => void;
  onSelectTooth: (toothCode: string) => void;
}

export type PerioViewSide = 'BUCCAL' | 'LINGUAL';
type Jaw = 'upper' | 'lower';

const UPPER_CODES = [...UPPER_RIGHT, ...UPPER_LEFT];
// 与上颌一致：患者右侧在画面左侧，中线位于 41/31 之间。
const LOWER_CODES = [...LOWER_RIGHT].reverse().concat(LOWER_LEFT);
const MOBILITY_TEXT = { NONE: '', I: 'Ⅰ', II: 'Ⅱ', III: 'Ⅲ' } as const;
const FURCATION_TEXT = { NONE: '', I: 'Ⅰ', II: 'Ⅱ', III: 'Ⅲ' } as const;

/** 牙周总图：数值、龈缘条、CAL 与牙体共用 FDI 对齐网格。 */
export function PerioChart({
  teeth, sites, selectedToothCode, selectedSiteId, baselineMap, compareMode, currentExamLabel, baselineExamLabel, comparisonFocus, reference,
  editable, viewSide, onViewSideChange, onPpdChange, onRequestRevision, onSelectSite, onSelectTooth,
}: Props) {
  const [internalSide, setInternalSide] = useState<PerioViewSide>('BUCCAL');
  const side = viewSide ?? internalSide;
  const changeSide = (next: PerioViewSide) => {
    setInternalSide(next);
    onViewSideChange?.(next);
  };
  const toothMap = useMemo(() => new Map(teeth.map((tooth) => [tooth.toothCode, tooth])), [teeth]);
  const toothCodeById = useMemo(() => new Map(teeth.map((tooth) => [tooth.id, tooth.toothCode])), [teeth]);
  const siteMap = useMemo(() => {
    const map = new Map<string, SiteRecord>();
    for (const site of sites) {
      const code = toothCodeById.get(site.toothId);
      if (code) map.set(`${code}:${site.siteCode}`, site);
    }
    return map;
  }, [sites, toothCodeById]);

  return (
    <div className={`perio-chart-shell perio-clinical-chart ${comparisonFocus ? 'comparison-focus' : ''}`}>
      <div className="perio-chart-legend">
        <span><i className="legend-box normal" />1–3 mm</span>
        <span><i className="legend-box attention" />4–5 mm</span>
        <span><i className="legend-box deep" />≥6 mm</span>
        <span><i className="legend-shape bop" />BOP</span>
        <span><i className="legend-shape suppuration" />溢脓</span>
        <span><i className="legend-cal-swatch" />菌斑</span>
        {compareMode && <>
          <span className="perio-line-legend current"><i />{currentExamLabel ?? '本次实线'}</span>
          {baselineMap && <span className="perio-line-legend baseline"><i />{baselineExamLabel ?? '上次虚线'}</span>}
        </>}
        <span className="legend-note">{comparisonFocus ? '点击牙位或位点，右侧查看六点明细' : editable ? '点击袋深数字直接修改；未检查显示“·”' : '锁定版本仅可查看'}{!comparisonFocus && !editable && onRequestRevision && <button type="button" className="perio-inline-revision" onClick={onRequestRevision}>创建修订后修改</button>}</span>
        <div className="perio-side-switch" role="group" aria-label="牙周位点视图">
          <button type="button" className={side === 'BUCCAL' ? 'active' : ''} aria-pressed={side === 'BUCCAL'} onClick={() => changeSide('BUCCAL')}>颊侧</button>
          <button type="button" className={side === 'LINGUAL' ? 'active' : ''} aria-pressed={side === 'LINGUAL'} onClick={() => changeSide('LINGUAL')}>舌 / 腭侧</button>
        </div>
      </div>

      <JawChart
        jaw="upper"
        codes={UPPER_CODES}
        side={side}
        toothMap={toothMap}
        siteMap={siteMap}
        selectedToothCode={selectedToothCode}
        selectedSiteId={selectedSiteId}
        baselineMap={baselineMap}
        compareMode={compareMode}
        comparisonFocus={comparisonFocus}
        reference={reference}
        editable={editable}
        onPpdChange={onPpdChange}
        onSelectSite={onSelectSite}
        onSelectTooth={onSelectTooth}
      />
      <JawChart
        jaw="lower"
        codes={LOWER_CODES}
        side={side}
        toothMap={toothMap}
        siteMap={siteMap}
        selectedToothCode={selectedToothCode}
        selectedSiteId={selectedSiteId}
        baselineMap={baselineMap}
        compareMode={compareMode}
        comparisonFocus={comparisonFocus}
        reference={reference}
        editable={editable}
        onPpdChange={onPpdChange}
        onSelectSite={onSelectSite}
        onSelectTooth={onSelectTooth}
      />
    </div>
  );
}

function JawChart(props: {
  jaw: Jaw;
  codes: string[];
  side: PerioViewSide;
  toothMap: Map<string, ToothRecord>;
  siteMap: Map<string, SiteRecord>;
  selectedToothCode: string;
  selectedSiteId?: string;
  baselineMap?: Map<string, SiteRecord>;
  compareMode?: boolean;
  comparisonFocus?: boolean;
  currentExamLabel?: string;
  baselineExamLabel?: string;
  reference?: 'CEJ' | 'FIXED' | 'UNKNOWN';
  editable?: boolean;
  onPpdChange?: (toothCode: string, site: SiteRecord, ppd: number | undefined) => void;
  onSelectSite: (toothCode: string, site: SiteRecord) => void;
  onSelectTooth: (toothCode: string) => void;
}) {
  const { jaw, codes, side } = props;
  const label = jaw === 'upper' ? '上颌' : '下颌';
  const sideLabel = side === 'BUCCAL' ? '颊侧' : (jaw === 'upper' ? '腭侧' : '舌侧');

  const upperMeasures = (
    <div className="perio-measure-stack upper">
      {props.compareMode && <MeasureRow {...props} label="变化" field="change" />}
      <MeasureRow {...props} label="退缩" field="gm" />
      <MeasureRow {...props} label="袋深" field="ppd" emphasized />
    </div>
  );
  const lowerMeasures = (
    <div className="perio-measure-stack lower">
      <MeasureRow {...props} label="袋深" field="ppd" emphasized />
      <MeasureRow {...props} label="退缩" field="gm" />
    </div>
  );

  return (
    <section className={`perio-jaw-chart ${jaw}`} aria-label={`${label}${sideLabel}牙周检查`}>
      {jaw === 'upper' && !props.comparisonFocus ? <>
        <ToothValueRow {...props} label="松动度" field="mobility" />
        <ToothValueRow {...props} label="根分叉" field="furcation" />
      </> : null}
      {jaw === 'upper' ? upperMeasures : null}
      <div className="perio-graph-row">
        <div className="perio-row-label perio-jaw-side-label">
          <strong>{label}</strong><span>{sideLabel}</span>
        </div>
        <div className="perio-dental-plane">
          <div className="perio-midline" aria-hidden="true" />
          <div className="perio-tooth-grid">
            {codes.map((code) => <ToothColumn key={code} code={code} {...props} />)}
          </div>
          <PpdPolyline {...props} />
        </div>
      </div>
      <div className="perio-code-row">
        <div className="perio-row-label">牙位</div>
        <div className="perio-code-values">
          {codes.map((code) => <button
            type="button"
            key={code}
            className={props.selectedToothCode === code ? 'active' : ''}
            title={`${code} ${TOOTH_NAMES[code] ?? ''}`}
            onClick={() => props.onSelectTooth(code)}
          >{code}</button>)}
        </div>
      </div>
      {jaw === 'lower' ? lowerMeasures : null}
      {jaw === 'lower' && !props.comparisonFocus ? <>
        <ToothValueRow {...props} label="松动度" field="mobility" />
        <ToothValueRow {...props} label="根分叉" field="furcation" />
      </> : null}
    </section>
  );
}

type JawSharedProps = Omit<Parameters<typeof JawChart>[0], 'jaw' | 'codes'>;

function MeasureRow({ label, codes, field, ...props }: JawSharedProps & {
  label: string;
  codes: string[];
  field: 'ppd' | 'gm' | 'change';
  emphasized?: boolean;
}) {
  return (
    <div className={`perio-measure-row ${field}`}>
      <div className="perio-row-label">{label}</div>
      <div className={`perio-measure-values ${field !== 'ppd' ? 'tooth-summary-values' : ''}`}>
        {codes.map((code) => {
          const tooth = props.toothMap.get(code);
          const siteCodes = visualSiteCodes(code, props.side);
          const toothSites = siteCodes.map((siteCode) => tooth ? props.siteMap.get(`${code}:${siteCode}`) : undefined);
          if (field !== 'ppd') {
            const values = toothSites.map((site) => field === 'gm' ? site?.gingivalMargin : undefined)
              .filter((value): value is number => value !== undefined);
            const changes = toothSites.map((site) => {
              const baseline = site ? props.baselineMap?.get(`${code}:${site.siteCode}`) : undefined;
              return site?.ppd !== undefined && baseline?.ppd !== undefined ? site.ppd - baseline.ppd : undefined;
            }).filter((value): value is number => value !== undefined);
            const summaryValues = field === 'gm' ? values : changes;
            const unique = [...new Set(summaryValues)].sort((a, b) => a - b);
            const text = unique.length === 0 ? '' : unique.length === 1
              ? formatSigned(unique[0])
              : `${formatSigned(unique[0])}…${formatSigned(unique[unique.length - 1])}`;
            const title = siteCodes.map((siteCode, index) => {
              const site = toothSites[index];
              const value = field === 'gm' ? site?.gingivalMargin : (() => {
                const base = site ? props.baselineMap?.get(`${code}:${siteCode}`) : undefined;
                return site?.ppd !== undefined && base?.ppd !== undefined ? site.ppd - base.ppd : undefined;
              })();
              return `${SITE_LABELS[siteCode]} ${value === undefined ? '—' : formatSigned(value)}`;
            }).join(' · ');
            return <span className={`perio-tooth-summary ${field}`} key={code} title={`${code} ${title}`}>{text}</span>;
          }
          return <div className="perio-measure-tooth" key={code}>
            {siteCodes.map((siteCode, index) => {
              const site = toothSites[index];
              const value = site?.ppd;
              const baseline = props.baselineMap?.get(`${code}:${siteCode}`);
              const diff = props.compareMode && baseline?.ppd !== undefined && value !== undefined
                ? value - baseline.ppd : undefined;
              const level = ppdLevel(value);
              const content = value === undefined ? (site ? '·' : '') : formatNumber(value);
              if (site) {
                return <PpdNumberInput
                  key={siteCode}
                  code={code}
                  site={site}
                  value={value}
                  content={content}
                  level={level}
                  diff={diff}
                  editable={props.editable}
                  selected={props.selectedSiteId === site.id}
                  onSelect={() => props.onSelectSite(code, site)}
                  onChange={(ppd) => props.onPpdChange?.(code, site, ppd)}
                />;
              }
              return <span key={siteCode} className={`perio-number unset`}>{content}</span>;
            })}
          </div>;
        })}
      </div>
    </div>
  );
}

function PpdNumberInput({ code, site, value, content, level, diff, editable, selected, onSelect, onChange }: {
  code: string;
  site: SiteRecord;
  value?: number;
  content: string;
  level: ReturnType<typeof ppdLevel>;
  diff?: number;
  editable?: boolean;
  selected: boolean;
  onSelect: () => void;
  onChange: (ppd: number | undefined) => void;
}) {
  const [draft, setDraft] = useState(content);
  const [focused, setFocused] = useState(false);
  const [invalid, setInvalid] = useState(false);
  const escapeCancel = useRef(false);

  useEffect(() => {
    if (!focused) setDraft(value === undefined ? '' : formatNumber(value));
  }, [value, focused]);

  const reset = (keepInvalid = false) => {
    setDraft(value === undefined ? '' : formatNumber(value));
    if (!keepInvalid) setInvalid(false);
  };

  if (!editable) {
    return <button
      type="button"
      className={`perio-number ${level} ${selected ? 'selected' : ''}`}
      style={{ '--ppd-color': ppdColor(value) } as React.CSSProperties}
      title={`${code} ${SITE_LABELS[site.siteCode]} · PPD ${value ?? '未记录'} mm（已锁定，需修订后修改）`}
      aria-label={`${code} ${SITE_LABELS[site.siteCode]} 探诊深度 ${value ?? '未记录'}，只读`}
      aria-pressed={selected}
      onClick={onSelect}
    >{content}{!!diff && <small className={diff < 0 ? 'improve' : 'worsen'}>{diff > 0 ? `+${diff}` : diff}</small>}</button>;
  }

  return <span className={`perio-number-shell ${selected ? 'selected' : ''} ${invalid ? 'invalid' : ''}`}>
    <input
      type="number"
      inputMode="numeric"
      min={1}
      max={20}
      step={1}
      className={`perio-number ${level}`}
      style={{ '--ppd-color': ppdColor(value) } as React.CSSProperties}
      value={focused ? draft : (value === undefined ? '' : formatNumber(value))}
      placeholder="·"
      title={`${code} ${SITE_LABELS[site.siteCode]} · 直接修改 PPD（1–20 mm）`}
      aria-label={`${code} ${SITE_LABELS[site.siteCode]} 探诊深度，可直接修改`}
      aria-invalid={invalid}
      onFocus={(event) => { setFocused(true); setInvalid(false); setDraft(value === undefined ? '' : formatNumber(value)); event.target.select(); onSelect(); }}
      onChange={(event) => {
        setDraft(event.target.value);
        setInvalid(false);
      }}
      onBlur={() => {
        if (escapeCancel.current) {
          escapeCancel.current = false;
          reset();
          setFocused(false);
          return;
        }
        const next = Number(draft);
        if (draft.trim() !== '' && (!Number.isInteger(next) || next < 1 || next > 20)) {
          reset(true);
          setInvalid(true);
        } else if (draft.trim() === '') {
          if (value !== undefined) onChange(undefined);
          setDraft('');
          setInvalid(false);
        } else {
          if (next !== value) onChange(next);
          setDraft(String(next));
          setInvalid(false);
        }
        setFocused(false);
      }}
      onKeyDown={(event) => {
        if (event.key === 'Enter') { event.preventDefault(); event.currentTarget.blur(); }
        if (event.key === 'Escape') { event.preventDefault(); escapeCancel.current = true; reset(); event.currentTarget.blur(); }
      }}
    />
    {!!diff && <small className={diff < 0 ? 'improve' : 'worsen'}>{diff > 0 ? `+${diff}` : diff}</small>}
  </span>;
}

function ToothValueRow({ label, codes, field, toothMap, selectedToothCode, onSelectTooth }: JawSharedProps & {
  label: string;
  codes: string[];
  field: 'mobility' | 'furcation';
}) {
  return (
    <div className={`perio-tooth-value-row ${field}`}>
      <div className="perio-row-label">{label}</div>
      <div className="perio-tooth-values">
        {codes.map((code) => {
          const tooth = toothMap.get(code);
          const value = tooth?.[field];
          return <button
            type="button"
            key={code}
            className={selectedToothCode === code ? 'active' : ''}
            title={`${code} ${label}：${value && value !== 'NONE' ? value : '无'}`}
            onClick={() => onSelectTooth(code)}
          >{value && value !== 'NONE' ? (field === 'mobility' ? MOBILITY_TEXT[value] : FURCATION_TEXT[value]) : ''}</button>;
        })}
      </div>
    </div>
  );
}

function ToothColumn({ code, jaw, side, toothMap, siteMap, selectedToothCode, selectedSiteId, reference, onSelectSite, onSelectTooth }: JawSharedProps & {
  code: string;
  jaw: Jaw;
}) {
  const tooth = toothMap.get(code);
  const selected = selectedToothCode === code;
  const excluded = !tooth || !tooth.included || tooth.objectType === 'MISSING';
  const siteCodes = visualSiteCodes(code, side);

  return (
    <div className={`perio-tooth-column ${selected ? 'selected' : ''} ${tooth?.objectType === 'IMPLANT' ? 'implant' : ''} ${excluded ? 'excluded' : ''}`}>
      <button type="button" className="perio-tooth-select" title={`${code} ${TOOTH_NAMES[code] ?? ''}`} aria-label={`选择牙位 ${code}`} aria-pressed={selected} onClick={() => onSelectTooth(code)}>
        <ToothDrawing code={code} type={tooth?.objectType ?? 'NATURAL'} excluded={excluded} />
      </button>
      {!excluded && <div className={`perio-probe-layer ${jaw}`}>
        {siteCodes.map((siteCode, index) => {
          const site = siteMap.get(`${code}:${siteCode}`);
          if (!site) return <span className="perio-probe-slot" key={siteCode} />;
          const ppd = site.ppd;
          const cal = getEffectiveCal(site, reference);
          const level = ppdLevel(ppd);
          const height = ppdBarHeight(ppd);
          const color = ppdColor(ppd);
          const bothMarks = site.bop === 'YES' && site.suppuration === 'YES';
          return <span className="perio-probe-slot" key={siteCode} style={{ '--site-index': index } as React.CSSProperties}>
            <button
              type="button"
              className={`perio-probe-bar ${level} ${selectedSiteId === site.id ? 'selected' : ''} ${site.status === 'UNABLE' ? 'unable' : ''}`}
              style={{ height, '--ppd-color': color } as React.CSSProperties}
              title={`${code} ${SITE_LABELS[siteCode]} · PPD ${ppd ?? '未记录'} mm${cal !== undefined ? ` · CAL ${formatNumber(cal)} mm` : ''}`}
              aria-label={`${code} ${SITE_LABELS[siteCode]}，PPD ${ppd ?? '未记录'} 毫米`}
              aria-pressed={selectedSiteId === site.id}
              onClick={(event) => { event.stopPropagation(); onSelectSite(code, site); }}
            >{site.status === 'UNABLE' ? 'N/A' : ''}</button>
            <span className={`perio-site-marks ${jaw}`}>
              {site.bop === 'YES' && <i className="bop-dot" title="BOP 阳性" />}
              {site.suppuration === 'YES' && <i className={`pus-diamond ${bothMarks ? 'offset' : ''}`} title="溢脓" />}
            </span>
            {site.plaque === 'YES' && <i className={`plaque-dot ${jaw} site-${index}`} title="菌斑" />}
          </span>;
        })}
      </div>}
      {!excluded && tooth?.furcation && tooth.furcation !== 'NONE' && <span className="perio-furcation-mark" title={`根分叉 ${tooth.furcation}`}>{FURCATION_TEXT[tooth.furcation]}</span>}
      {excluded && <span className="perio-excluded-label">{tooth?.objectType === 'MISSING' ? '缺失' : '未纳入'}</span>}
    </div>
  );
}

/** 连接已记录的 PPD，缺值处断开，避免把未检查当成 0。 */
function PpdPolyline({ jaw, codes, side, siteMap, baselineMap, compareMode }: JawSharedProps & { jaw: Jaw; codes: string[] }) {
  // 覆盖层与三位点层同为 48 列；纵向使用 154px 实际布局坐标。
  const gumY = jaw === 'upper' ? 97 : 57;
  const yFor = (ppd: number) => gumY + (jaw === 'upper' ? -1 : 1) * ppdBarHeight(ppd);
  const buildSegments = (readPpd: (key: string) => number | undefined) => {
    const segments: string[] = [];
    let segment: string[] = [];
    let previousIndex = -2;
    codes.forEach((code, toothIndex) => {
      visualSiteCodes(code, side).forEach((siteCode, siteIndex) => {
        const globalIndex = toothIndex * 3 + siteIndex;
        const ppd = readPpd(`${code}:${siteCode}`);
        if (ppd === undefined || globalIndex !== previousIndex + 1) {
          if (segment.length > 1) segments.push(segment.join(' '));
          segment = [];
        }
        if (ppd !== undefined) {
          const x = globalIndex + 0.5;
          segment.push(`${x},${yFor(ppd)}`);
          previousIndex = globalIndex;
        } else {
          previousIndex = -2;
        }
      });
    });
    if (segment.length > 1) segments.push(segment.join(' '));
    return segments;
  };
  const currentSegments = buildSegments((key) => siteMap.get(key)?.ppd);
  const baselineSegments = compareMode && baselineMap
    ? buildSegments((key) => baselineMap.get(key)?.ppd)
    : [];
  return <svg className={`perio-ppd-polyline ${jaw}`} viewBox="0 0 48 154" preserveAspectRatio="none" aria-hidden="true">
    <line className="perio-gum-line" x1="0" x2="48" y1={gumY} y2={gumY} vectorEffect="non-scaling-stroke" />
    <g className="perio-baseline-lines">
      {baselineSegments.map((pointsText, index) => <polyline key={index} points={pointsText} />)}
    </g>
    <g className="perio-current-lines">
      {currentSegments.map((pointsText, index) => <polyline key={index} points={pointsText} />)}
    </g>
  </svg>;
}

function ToothDrawing({ code, type, excluded }: { code: string; type: ToothRecord['objectType']; excluded: boolean }) {
  const last = Number(code.slice(-1));
  const upper = code.startsWith('1') || code.startsWith('2');
  const kind = last === 3 ? 'canine' : last === 4 || last === 5 ? 'premolar' : last >= 6 ? 'molar' : 'incisor';
  const thirdMolar = last === 8;
  const rootId = `perio-root-${code}`;
  const enamelId = `perio-enamel-${code}`;
  const roots = toothRootPaths(kind, upper);
  const crown = toothCrownPath(kind, upper, last);
  const grooves = toothGroovePaths(kind, upper);
  const scale = thirdMolar ? 'translate(27 76) scale(.94) translate(-27 -76)' : undefined;

  return (
    <svg className={`perio-tooth-drawing ${kind} ${upper ? 'upper' : 'lower'} tooth-${last} ${type === 'IMPLANT' ? 'implant' : ''}`} viewBox="0 0 54 120" role="img" aria-label={`${TOOTH_NAMES[code] ?? code}${type === 'IMPLANT' ? '种植体' : excluded ? '，缺失或未纳入' : ''}`}>
      <defs>
        <linearGradient id={enamelId} gradientUnits="userSpaceOnUse" x1="12" y1="72" x2="41" y2="108">
          <stop offset="0" stopColor="#ffffff" />
          <stop offset=".48" stopColor="#fbfdfe" />
          <stop offset=".82" stopColor="#f0f6f8" />
          <stop offset="1" stopColor="#e4edf1" />
        </linearGradient>
        <linearGradient id={rootId} gradientUnits="userSpaceOnUse" x1="12" y1="12" x2="39" y2="78">
          <stop offset="0" stopColor="#fbfdfe" />
          <stop offset=".62" stopColor="#f2f7f9" />
          <stop offset="1" stopColor="#e6eef2" />
        </linearGradient>
      </defs>
      {excluded ? <g className="perio-missing-tooth"><path d="M16 43 L38 83 M38 43 L16 83" /></g> : <g transform={scale}>
        {type === 'IMPLANT' ? <g className="perio-implant-tooth">
          <path className="implant-screw" d="M20 75 L21 31 Q27 24 33 31 L34 75 Q27 80 20 75Z" />
          <path className="implant-threads" d="M21 38 L33 42 M21 46 L34 50 M20 54 L34 58 M20 62 L34 66" />
          <path className="implant-crown" d={crown} fill={`url(#${enamelId})`} />
          <path className="tooth-fissure" d={grooves} />
        </g> : <g>
          <g className="tooth-roots">
            {roots.map((path, index) => <path key={index} className={`tooth-root root-${index + 1}`} d={path} fill={`url(#${rootId})`} />)}
            <path className="root-canal" d={kind === 'molar' ? 'M18 69 C16 53 15 37 16 25 M35 69 C37 51 39 36 40 25' : 'M27 70 C26 52 26 33 27 18'} />
          </g>
          <path className="tooth-crown" d={crown} fill={`url(#${enamelId})`} />
          <path className="tooth-cej" d={kind === 'molar' ? 'M11 75 Q27 70 44 75' : 'M15 75 Q27 71 39 75'} />
          <path className="tooth-fissure" d={grooves} />
          <path className="tooth-enamel-highlight" d={kind === 'molar' ? 'M15 81 C13 87 14 94 17 98 M38 81 C41 87 40 94 37 98' : 'M19 81 C17 88 18 95 20 99'} />
          <path className="tooth-enamel-highlight secondary" d="M24 79 C23 84 23 89 24 93" />
        </g>}
      </g>}
    </svg>
  );
}

function toothRootPaths(kind: 'incisor' | 'canine' | 'premolar' | 'molar', upper: boolean): string[] {
  if (kind === 'molar') {
    if (upper) return [
      'M23 77 C20 62 20 42 23 20 C24 13 28 12 30 20 C33 40 33 61 31 78 C29 80 25 80 23 77Z',
      'M13 77 C10 63 8 43 11 25 C12 17 17 15 19 24 C22 42 23 61 23 76 C20 79 16 79 13 77Z',
      'M32 77 C32 59 34 39 38 23 C40 16 45 18 45 26 C45 46 42 64 39 78 C37 80 34 80 32 77Z',
    ];
    return [
      'M14 77 C10 62 10 42 13 23 C14 16 19 16 21 24 C24 42 24 61 23 77 C20 80 16 80 14 77Z',
      'M31 77 C30 59 32 39 36 22 C38 15 43 17 44 25 C45 45 42 64 39 78 C37 80 33 80 31 77Z',
    ];
  }
  if (kind === 'canine') return ['M21 78 C17 59 19 31 24 10 C26 3 30 3 32 11 C36 33 35 60 32 79 C29 82 24 81 21 78Z'];
  if (kind === 'premolar') return ['M21 78 C18 61 18 40 22 20 C24 12 29 12 31 20 C35 40 34 61 32 79 C29 82 24 81 21 78Z'];
  return [upper
    ? 'M20 78 C17 60 18 38 22 17 C24 10 29 10 31 18 C34 39 34 60 31 79 C28 81 23 81 20 78Z'
    : 'M21 78 C18 61 19 40 23 21 C25 14 29 14 31 21 C33 40 33 61 31 79 C28 81 24 81 21 78Z'];
}

function toothCrownPath(kind: 'incisor' | 'canine' | 'premolar' | 'molar', upper: boolean, position: number): string {
  if (kind === 'molar') {
    return 'M10 75 C8 82 8 92 11 99 C13 104 18 107 22 104 C25 102 28 102 31 105 C36 108 42 103 44 97 C47 89 46 81 43 75 C34 70 19 70 10 75Z';
  }
  if (kind === 'premolar') {
    return 'M13 75 C10 83 11 95 18 102 C22 107 27 108 31 103 C38 97 42 86 39 77 C32 71 20 70 13 75Z';
  }
  if (kind === 'canine') {
    return 'M14 75 C12 84 15 96 24 106 C26 109 28 109 30 105 C37 95 41 84 39 76 C32 70 21 70 14 75Z';
  }
  if (!upper) return 'M17 75 C15 83 15 95 18 101 C22 104 32 104 36 101 C39 94 39 83 37 75 C31 71 23 71 17 75Z';
  const narrow = position === 2;
  return narrow
    ? 'M15 75 C13 83 13 96 16 102 C20 105 34 105 38 102 C41 94 41 83 39 75 C32 71 22 71 15 75Z'
    : 'M12 75 C10 83 10 96 13 102 C17 106 37 106 41 102 C44 94 44 83 41 75 C33 70 20 70 12 75Z';
}

function toothGroovePaths(kind: 'incisor' | 'canine' | 'premolar' | 'molar', upper: boolean): string {
  if (kind === 'molar') {
    return upper
      ? 'M16 82 C21 85 24 88 27 93 C30 88 34 84 39 81 M27 79 L27 98 M17 95 C22 92 32 92 38 95'
      : 'M16 82 C21 86 24 88 27 94 C30 88 34 85 39 82 M27 80 L27 98 M18 95 C23 92 31 92 37 95';
  }
  if (kind === 'premolar') return 'M18 83 C23 87 31 87 35 82 M27 81 L27 98';
  if (kind === 'canine') return 'M27 81 C26 88 26 96 27 102';
  return upper ? 'M18 83 C23 81 31 81 36 83 M27 82 L27 96' : 'M21 83 C25 81 30 81 34 83';
}

export function visualSiteCodes(code: string, side: PerioViewSide): SiteCode[] {
  const rightSide = code.startsWith('1') || code.startsWith('4');
  if (side === 'BUCCAL') return rightSide ? ['DB', 'B', 'MB'] : ['MB', 'B', 'DB'];
  return rightSide ? ['DL', 'L', 'ML'] : ['ML', 'L', 'DL'];
}

function ppdLevel(ppd?: number): 'unset' | 'normal' | 'attention' | 'deep' {
  if (ppd === undefined) return 'unset';
  if (ppd >= 6) return 'deep';
  if (ppd >= 4) return 'attention';
  return 'normal';
}

/** 柱长直接映射毫米数；8px 为可见的最浅基线，最深不超出图形区。 */
function ppdBarHeight(ppd?: number): number {
  if (ppd === undefined || !Number.isFinite(ppd)) return 8;
  return Math.round(8 + Math.max(1, Math.min(20, ppd)) * 3.05);
}

/** 浅袋黑灰，随深度由砖红过渡到深红；不使用黄色斜纹表达深度。 */
function ppdColor(ppd?: number): string {
  if (ppd === undefined) return '#77838b';
  const depth = Math.max(1, Math.min(20, ppd));
  if (depth <= 3) return '#414a50';
  if (depth <= 8) {
    const t = (depth - 3) / 5;
    const red = Math.round(218 - 24 * t);
    const green = Math.round(72 - 48 * t);
    const blue = Math.round(66 - 42 * t);
    return `rgb(${red}, ${green}, ${blue})`;
  }
  const t = Math.max(0, Math.min(1, (depth - 8) / 12));
  const red = Math.round(194 - 66 * t);
  const green = Math.round(24 - 10 * t);
  const blue = Math.round(24 + 4 * t);
  return `rgb(${red}, ${green}, ${blue})`;
}

function formatNumber(value: number): string {
  return Math.round(value * 10) / 10 + '';
}

export function formatSigned(value: number): string {
  return value > 0 ? `+${formatNumber(value)}` : formatNumber(value);
}

export function siteOrderIndex(siteCode: string): number {
  return ['MB', 'B', 'DB', 'ML', 'L', 'DL'].indexOf(siteCode);
}
