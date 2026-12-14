import React from 'react';
import { UPPER_LEFT, UPPER_RIGHT } from '@/domain/labels';
import { ORAL_FINDING_COLORS, ORAL_FINDING_LABELS, TOOTH_NAMES } from '@/domain/labels';
import type { OralToothFinding } from '@/domain/types';
import { isToothStatusKind, primaryObservedFinding, TOOTH_TREATMENT_META, type ToothHistorySummary } from '@/domain/toothHistory';

const UPPER = [...UPPER_RIGHT, ...UPPER_LEFT];
// 患者右侧始终位于视图左侧：右下 48→41，再到左下 31→38。
const LOWER = ['48', '47', '46', '45', '44', '43', '42', '41', '31', '32', '33', '34', '35', '36', '37', '38'];
// 从中切牙到第三磨牙的弧形距离，避免前牙被等距排列得过散。
const ARC_DISTANCE = [24, 76, 122, 164, 207, 252, 302, 352];

interface Props {
  findings: Record<string, OralToothFinding[]>;
  selectedCode: string;
  onSelect: (code: string) => void;
  history?: Map<string, ToothHistorySummary>;
}

/** 可交互恒牙列图；仅展示 FDI 18–28、31–48，不用颜色暗示未检查牙为正常。 */
export function OralToothChart({ findings, selectedCode, onSelect, history }: Props) {
  return (
    <div className="oral-chart-canvas">
      <div className="oral-chart-jaw-label"><span>上颌 · 患者右侧</span><span>FDI 恒牙位</span><span>患者左侧</span></div>
      <svg className="oral-tooth-svg" viewBox="0 0 1000 430" role="group" aria-label="口腔检查牙位图">
        <defs>
          <linearGradient id="oral-gum-upper" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#dce8f3" stopOpacity=".86" />
            <stop offset="100%" stopColor="#edf5fa" stopOpacity=".38" />
          </linearGradient>
          <linearGradient id="oral-gum-lower" x1="0" y1="1" x2="0" y2="0">
            <stop offset="0%" stopColor="#dce8f3" stopOpacity=".86" />
            <stop offset="100%" stopColor="#edf5fa" stopOpacity=".38" />
          </linearGradient>
          <filter id="oral-tooth-shadow" x="-30%" y="-30%" width="160%" height="170%">
            <feDropShadow dx="0" dy="2" stdDeviation="2.2" floodColor="#55738a" floodOpacity=".13" />
          </filter>
        </defs>
        <path className="oral-gum" d="M55 102 C160 25 330 58 500 58 C670 58 840 25 945 102 C928 151 884 169 832 157 C728 122 620 105 500 105 C380 105 272 122 168 157 C116 169 72 151 55 102Z" fill="url(#oral-gum-upper)" />
        <path className="oral-gum" d="M55 328 C160 405 330 372 500 372 C670 372 840 405 945 328 C928 279 884 261 832 273 C728 308 620 325 500 325 C380 325 272 308 168 273 C116 261 72 279 55 328Z" fill="url(#oral-gum-lower)" />
        <path className="oral-midline" d="M500 72 L500 356" />
        {UPPER.map((code, index) => (
          <Tooth
            key={code}
            code={code}
            jaw="upper"
            index={index}
            findings={findings[code] ?? []}
            history={history?.get(code)}
            selected={selectedCode === code}
            onSelect={onSelect}
          />
        ))}
        {LOWER.map((code, index) => (
          <Tooth
            key={code}
            code={code}
            jaw="lower"
            index={index}
            findings={findings[code] ?? []}
            history={history?.get(code)}
            selected={selectedCode === code}
            onSelect={onSelect}
          />
        ))}
      </svg>
      <div className="oral-chart-jaw-label lower"><span>下颌 · 患者右侧</span><span>点击牙位记录所见</span><span>患者左侧</span></div>
    </div>
  );
}

function Tooth({ code, jaw, index, findings, history, selected, onSelect }: {
  code: string;
  jaw: 'upper' | 'lower';
  index: number;
  findings: OralToothFinding[];
  history?: ToothHistorySummary;
  selected: boolean;
  onSelect: (code: string) => void;
}) {
  const distance = ARC_DISTANCE[Number(code.slice(-1)) - 1] ?? 200;
  const side = index < 8 ? -1 : 1;
  const position = side * distance / 352;
  const x = 500 + side * distance;
  const y = jaw === 'upper' ? 148 + position * position * 30 : 282 - position * position * 30;
  const rotation = position * (jaw === 'upper' ? 13 : -13);
  const lastDigit = Number(code.slice(-1));
  const molar = lastDigit >= 6;
  const premolar = lastDigit === 4 || lastDigit === 5;
  const primary = findings[0]?.kind;
  const explicitCurrentFinding = primaryObservedFinding(findings);
  const currentKind = explicitCurrentFinding?.kind ?? history?.current?.kind;
  const treatmentMeta = currentKind
    ? TOOTH_TREATMENT_META[currentKind as keyof typeof TOOTH_TREATMENT_META]
      ?? (isToothStatusKind(currentKind) ? undefined : {
        label: ORAL_FINDING_LABELS[currentKind as keyof typeof ORAL_FINDING_LABELS],
        shortLabel: ORAL_FINDING_LABELS[currentKind as keyof typeof ORAL_FINDING_LABELS].slice(0, 1),
        color: ORAL_FINDING_COLORS[currentKind as keyof typeof ORAL_FINDING_COLORS],
      })
    : undefined;
  const color = treatmentMeta?.color ?? (primary ? ORAL_FINDING_COLORS[primary] : undefined);
  const missing = currentKind
    ? currentKind === 'EXTRACTION' || currentKind === 'MISSING'
    : findings.some((item) => item.kind === 'MISSING');
  const implant = currentKind ? currentKind === 'IMPLANT' : findings.some((item) => item.kind === 'IMPLANT');
  const title = `${code} ${TOOTH_NAMES[code] ?? ''}${treatmentMeta ? ` · 最近治疗：${treatmentMeta.label}` : ''}${findings.length ? ` · 本次检查：${findings.map((item) => ORAL_FINDING_LABELS[item.kind]).join('、')}` : ' · 本次未记录检查所见'}${history?.events.length ? ` · 共 ${history.events.length} 条牙位记录` : ''}`;

  const onKeyDown = (event: React.KeyboardEvent<SVGGElement>) => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      onSelect(code);
    }
    if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) {
      event.preventDefault();
      const rows = jaw === 'upper' ? UPPER : LOWER;
      let next = index;
      if (event.key === 'ArrowLeft') next = Math.max(0, index - 1);
      if (event.key === 'ArrowRight') next = Math.min(15, index + 1);
      if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
        onSelect(jaw === 'upper' ? LOWER[index] : UPPER[index]);
        return;
      }
      onSelect(rows[next]);
      const root = (event.currentTarget.ownerSVGElement as SVGSVGElement | null);
      root?.querySelector<SVGGElement>(`[data-tooth="${rows[next]}"]`)?.focus();
    }
  };

  return (
    <g
      data-tooth={code}
      className={`oral-tooth ${selected ? 'selected' : ''} ${missing ? 'missing' : ''}`}
      transform={`translate(${x} ${y}) rotate(${rotation})`}
      role="button"
      tabIndex={selected ? 0 : -1}
      aria-label={title}
      aria-pressed={selected}
      onClick={() => onSelect(code)}
      onKeyDown={onKeyDown}
    >
      <title>{title}</title>
      <rect className="oral-tooth-hit" x="-31" y={jaw === 'upper' ? -62 : -34} width="62" height="98" rx="13" />
      {selected && <rect className="oral-tooth-selection" x="-29" y={jaw === 'upper' ? -59 : -32} width="58" height="91" rx="12" />}
      <g
        className={`oral-tooth-shape ${color ? 'has-finding' : ''}`}
        style={{ '--finding-color': color } as React.CSSProperties}
        transform={jaw === 'lower' ? 'scale(1 -1)' : undefined}
        filter="url(#oral-tooth-shadow)"
      >
        {!missing && (molar ? <MolarShape color={color} /> : premolar ? <PremolarShape color={color} implant={implant} /> : <AnteriorShape color={color} implant={implant} />)}
        {missing && <g className="oral-missing-shape">
          <path d="M-15 4 C-18 13 -15 25 -9 29 M15 4 C18 13 15 25 9 29" />
          <path d="M-17 8 L17 28 M17 8 L-17 28" />
        </g>}
      </g>
      {!missing && <text className="oral-tooth-code" x="0" y={jaw === 'upper' ? 20 : -13} textAnchor="middle">{code}</text>}
      {treatmentMeta && !missing && <g className="oral-treatment-badge" transform={`translate(0 ${jaw === 'upper' ? 39 : -39})`} aria-hidden="true">
        <rect x="-15" y="-10" width="30" height="16" rx="8" fill={treatmentMeta.color} />
        <text x="0" y="-1" textAnchor="middle">{treatmentMeta.shortLabel}</text>
      </g>}
      {!treatmentMeta && findings.length > 1 && !missing && <g className="oral-finding-dots" transform={`translate(${-(findings.length - 1) * 4} ${jaw === 'upper' ? 38 : -38})`}>
        {findings.slice(0, 5).map((item, dotIndex) => <circle key={item.kind} cx={dotIndex * 8} cy="0" r="2.7" fill={ORAL_FINDING_COLORS[item.kind]} />)}
      </g>}
      {!treatmentMeta && findings.length === 1 && primary && primary !== 'MISSING' && (
        <circle cx="0" cy={jaw === 'upper' ? 38 : -38} r="3" fill={color} />
      )}
    </g>
  );
}

function MolarShape({ color }: { color?: string }) {
  return <g className="oral-tooth-shape" style={{ '--finding-color': color } as React.CSSProperties}>
    <path className="oral-tooth-root" d="M-20 4 C-23 -12 -23 -32 -18 -48 C-16 -55 -11 -54 -10 -46 L-7 3Z" />
    <path className="oral-tooth-root" d="M-4 3 L-4 -45 C-4 -54 3 -54 4 -45 L6 3Z" />
    <path className="oral-tooth-root" d="M20 4 C23 -12 23 -32 18 -48 C16 -55 11 -54 10 -46 L7 3Z" />
    <path className="oral-tooth-crown" d="M-25 3 C-28 12 -25 25 -18 30 C-11 34 -5 30 0 32 C5 30 11 34 18 30 C25 25 28 12 25 3 C17 -3 -17 -3 -25 3Z" />
    <path className="oral-tooth-groove" d="M-14 12 C-6 15 6 15 14 12 M0 8 L0 25" />
  </g>;
}

function PremolarShape({ color, implant }: { color?: string; implant: boolean }) {
  return <g className="oral-tooth-shape" style={{ '--finding-color': color } as React.CSSProperties}>
    {implant ? <ImplantRoot /> : <path className="oral-tooth-root" d="M-9 3 C-11 -13 -8 -33 -4 -50 C-2 -57 3 -57 5 -50 C9 -32 11 -13 9 3Z" />}
    <path className="oral-tooth-crown" d="M-18 3 C-21 12 -19 25 -12 30 C-5 34 5 34 12 30 C19 25 21 12 18 3 C11 -2 -11 -2 -18 3Z" />
    <path className="oral-tooth-groove" d="M-9 13 C-3 16 4 16 10 13" />
  </g>;
}

function AnteriorShape({ color, implant }: { color?: string; implant: boolean }) {
  return <g className="oral-tooth-shape" style={{ '--finding-color': color } as React.CSSProperties}>
    {implant ? <ImplantRoot /> : <path className="oral-tooth-root" d="M-8 3 C-10 -14 -7 -35 -3 -53 C-1 -59 2 -59 4 -53 C8 -35 10 -14 8 3Z" />}
    <path className="oral-tooth-crown" d="M-14 3 C-16 12 -13 26 -7 30 C-2 33 3 33 8 30 C14 26 16 12 13 3 C7 -2 -7 -2 -14 3Z" />
  </g>;
}

function ImplantRoot() {
  return <g className="oral-implant-root">
    <path d="M-8 2 L-7 -43 Q0 -51 7 -43 L8 2Z" />
    <path d="M-7 -35 L7 -30 M-7 -26 L7 -21 M-7 -17 L7 -12 M-7 -8 L7 -3" />
  </g>;
}
