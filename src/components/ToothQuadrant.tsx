import type { MouseEvent as ReactMouseEvent } from 'react';

/**
 * 牙位盘 8 行：按医生面对患者的方位排布，图表左侧为患者右侧（1/4/5/8 区），右侧为患者左侧（2/3/6/7 区）。
 * 行顺序：上乳、上恒、下恒、下乳；乳牙用 A–E，恒牙用 1–8。
 */
export const TOOTH_QUADRANT_ROWS: Array<{ label: string; codes: string[]; displays: string[] }> = [
  { label: '右上乳牙', codes: ['55', '54', '53', '52', '51'], displays: ['E', 'D', 'C', 'B', 'A'] },
  { label: '右上恒牙', codes: ['18', '17', '16', '15', '14', '13', '12', '11'], displays: ['8', '7', '6', '5', '4', '3', '2', '1'] },
  { label: '左上恒牙', codes: ['21', '22', '23', '24', '25', '26', '27', '28'], displays: ['1', '2', '3', '4', '5', '6', '7', '8'] },
  { label: '左上乳牙', codes: ['61', '62', '63', '64', '65'], displays: ['A', 'B', 'C', 'D', 'E'] },
  { label: '右下恒牙', codes: ['48', '47', '46', '45', '44', '43', '42', '41'], displays: ['8', '7', '6', '5', '4', '3', '2', '1'] },
  { label: '右下乳牙', codes: ['85', '84', '83', '82', '81'], displays: ['E', 'D', 'C', 'B', 'A'] },
  { label: '左下恒牙', codes: ['31', '32', '33', '34', '35', '36', '37', '38'], displays: ['1', '2', '3', '4', '5', '6', '7', '8'] },
  { label: '左下乳牙', codes: ['71', '72', '73', '74', '75'], displays: ['A', 'B', 'C', 'D', 'E'] },
];

export const TOOTH_DISPLAY: Record<string, string> = Object.fromEntries(
  TOOTH_QUADRANT_ROWS.flatMap((row) => row.codes.map((code, index) => [code, row.displays[index]])),
);

/** 十字四区：左半为患者右侧（1·5 / 4·8 区），右半为患者左侧（2·6 / 3·7 区）。 */
export const TOOTH_CELLS: Array<{ key: 'leftTop' | 'rightTop' | 'leftBottom' | 'rightBottom'; prefixes: string[] }> = [
  { key: 'leftTop', prefixes: ['1', '5'] },
  { key: 'rightTop', prefixes: ['2', '6'] },
  { key: 'leftBottom', prefixes: ['4', '8'] },
  { key: 'rightBottom', prefixes: ['3', '7'] },
];

/** 牙位盘快捷范围：全口/上半口/下半口的乳牙与恒牙。 */
export const TOOTH_RANGES: Array<{ label: string; prefixes: string[] }> = [
  { label: '全口-乳', prefixes: ['5', '6', '7', '8'] },
  { label: '上半口-乳', prefixes: ['5', '6'] },
  { label: '下半口-乳', prefixes: ['7', '8'] },
  { label: '全口恒', prefixes: ['1', '2', '3', '4'] },
  { label: '上半口-恒', prefixes: ['1', '2'] },
  { label: '下半口-恒', prefixes: ['3', '4'] },
];

/** 牙位盘两列四行：左列为患者右侧、右列为患者左侧；自上而下为上乳、上恒、下恒、下乳，中间十字分区。 */
export const TOOTH_GRID: Array<[string, string]> = [
  ['右上乳牙', '左上乳牙'],
  ['右上恒牙', '左上恒牙'],
  ['右下恒牙', '左下恒牙'],
  ['右下乳牙', '左下乳牙'],
];

/** 快捷范围对应的牙位集合。 */
export const toothRangeCodes = (range: { prefixes: string[] }) => TOOTH_QUADRANT_ROWS
  .filter((row) => range.prefixes.includes(row.codes[0][0]))
  .flatMap((row) => row.codes);

/** 十字四区牙位盘：上方两行为上颌（乳牙/恒牙）、下方两行为下颌，中间大十字分区。 */
export function ToothQuadrantChart({ value, marks, onToggle, className }: {
  value: string[];
  marks?: Record<string, string[]>;
  /** 不传时为只读展示，牙位按钮不可点。 */
  onToggle?: (code: string) => void;
  className?: string;
}) {
  return <div className={`tq-chart${className ? ` ${className}` : ''}`}>
    <span className="tq-axis-v" aria-hidden="true" />
    <span className="tq-axis-h" aria-hidden="true" />
    {TOOTH_GRID.flatMap((pair) => pair.map((rowLabel) => {
      const row = TOOTH_QUADRANT_ROWS.find((item) => item.label === rowLabel);
      if (!row) return null;
      return <div className="tq-cell" key={row.label}>
        {row.codes.map((code, index) => {
          const mark = marks?.[code] ?? [];
          const active = value.includes(code);
          return <button
            key={code}
            type="button"
            title={`牙位 ${code}${mark.length ? ` · ${mark.join('/')}` : ''}`}
            aria-pressed={active}
            className={active ? 'active' : ''}
            disabled={!onToggle}
            onClick={onToggle ? () => onToggle(code) : undefined}
          >
            {row.displays[index]}
            {mark.length > 0 && <i className="tq-mark">{mark.join('')}</i>}
          </button>;
        })}
      </div>;
    }))}
  </div>;
}

/** 病历行左侧的牙位小图：四象限内按「左半区由外向内递减、右半区由中线向外递增」展示已选牙位。 */
export function ToothQuadrantMap({ teeth, marks, onClick, title }: {
  teeth: string[];
  marks?: Record<string, string[]>;
  onClick?: (event: ReactMouseEvent<HTMLButtonElement>) => void;
  title?: string;
}) {
  return <button type="button" className="tq-map" title={title} aria-label={title ?? '牙位图'} onClick={onClick}>
    {TOOTH_CELLS.map((cell) => {
      const fromOutside = cell.key.startsWith('left');
      const codes = [...new Set(teeth)]
        .filter((code) => cell.prefixes.includes(code[0]))
        .sort((a, b) => (fromOutside ? Number(b) - Number(a) : Number(a) - Number(b)));
      return <span key={cell.key} className={codes.length ? 'has' : ''}>
        {codes.map((code) => {
          const surface = (marks?.[code] ?? []).join('');
          return <b key={code}>
            {TOOTH_DISPLAY[code] ?? code}
            {surface && <i>{surface}</i>}
          </b>;
        })}
      </span>;
    })}
  </button>;
}
