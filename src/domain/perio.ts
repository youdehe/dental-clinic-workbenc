import { SITE_CODES, PERMANENT_TEETH } from './labels';
import type {
  ExamVersion,
  PeriodontalSnapshot,
  SiteRecord,
  ToothRecord,
  TriState,
} from './types';

export interface PerioThresholds {
  attentionPpd: number;
  deepPpd: number;
  stableChangeMm: number;
}

export interface PpdBin {
  label: string;
  count: number;
  percent: number | null;
}

export interface PeriodontalSummary {
  toothCount: number;
  expectedSites: number;
  examinedSites: number;
  unexaminedSites: number;
  unableSites: number;
  completionRate: number | null;
  ppdCount: number;
  meanPpd: number | null;
  medianPpd: number | null;
  p90Ppd: number | null;
  maxPpd: number | null;
  bopPositive: number;
  bopAssessable: number;
  bopRate: number | null;
  suppurationPositive: number;
  suppurationAssessable: number;
  suppurationRate: number | null;
  plaquePositive: number;
  plaqueAssessable: number;
  plaqueRate: number | null;
  calCount: number;
  meanCal: number | null;
  maxCal: number | null;
  attentionSites: number;
  deepSites: number;
  bins: PpdBin[];
  missingTeeth: string[];
  implantTeeth: string[];
}

export type ChangeCategory = 'IMPROVED' | 'STABLE' | 'WORSENED' | 'NOT_COMPARABLE';
export type BopChange = 'NEW' | 'PERSISTENT' | 'RESOLVED' | 'NONE' | 'NOT_COMPARABLE';

export interface SiteComparison {
  toothCode: string;
  siteCode: string;
  basePpd?: number;
  currentPpd?: number;
  ppdDiff?: number;
  baseCal?: number;
  currentCal?: number;
  calDiff?: number;
  baseBop: TriState;
  currentBop: TriState;
  bopChange: BopChange;
  category: ChangeCategory;
  reason?: string;
}

export interface ComparisonMetric {
  previous: number | null;
  current: number | null;
  delta: number | null;
  comparable: number;
}

export interface ComparisonMetrics {
  meanPpd: ComparisonMetric;
  meanCal: ComparisonMetric;
  bopRate: ComparisonMetric;
  attentionSites: ComparisonMetric;
  deepSites: ComparisonMetric;
}

export interface ComparisonResult {
  rows: SiteComparison[];
  comparable: number;
  improved: number;
  stable: number;
  worsened: number;
  notComparable: number;
  newBleeding: number;
  persistentBleeding: number;
  resolvedBleeding: number;
  toothStatusChanges: string[];
  commonAssessableSites: number;
  /** 总体指标只统计两侧均有有效值的共同位点，避免检查范围变化造成假升降。 */
  metrics: ComparisonMetrics;
}

const median = (values: number[]): number | null => {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
};

const percentile = (values: number[], p: number): number | null => {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.ceil((p / 100) * sorted.length) - 1;
  return sorted[Math.max(0, Math.min(index, sorted.length - 1))];
};

const mean = (values: number[]): number | null =>
  values.length ? Math.round((values.reduce((sum, value) => sum + value, 0) / values.length) * 10) / 10 : null;

const rate = (positive: number, denominator: number): number | null =>
  denominator > 0 ? Math.round((positive / denominator) * 1000) / 10 : null;

export function isSiteAssessable(site: SiteRecord): boolean {
  return site.status === 'EXAMINED';
}

export function getEffectiveCal(site: SiteRecord, reference?: 'CEJ' | 'FIXED' | 'UNKNOWN'): number | undefined {
  if (site.calSource === 'DIRECT') return site.directCal;
  // CEJ 模式下，龈缘或 PPD 可能在初始化后才补录，不能被旧的 UNAVAILABLE 标记挡住。
  if (reference === 'CEJ' && site.ppd !== undefined && site.gingivalMargin !== undefined) {
    return Math.round((site.ppd + site.gingivalMargin) * 10) / 10;
  }
  if (site.calSource === 'CALCULATED' && reference !== 'CEJ') return undefined;
  if (site.cal !== undefined && site.calSource !== 'UNAVAILABLE') return site.cal;
  return undefined;
}

export function normalizeSiteCal(
  site: SiteRecord,
  reference?: 'CEJ' | 'FIXED' | 'UNKNOWN',
): SiteRecord {
  if (site.calSource === 'DIRECT') {
    return { ...site, cal: site.directCal, calSource: 'DIRECT' };
  }
  if (reference !== 'CEJ') {
    return { ...site, cal: undefined, calSource: 'UNAVAILABLE' };
  }
  if (site.ppd === undefined || site.gingivalMargin === undefined) {
    return { ...site, cal: undefined, calSource: 'UNAVAILABLE' };
  }
  return {
    ...site,
    cal: Math.round((site.ppd + site.gingivalMargin) * 10) / 10,
    calSource: 'CALCULATED',
  };
}

export function summarizePeriodontal(
  snapshot: Pick<PeriodontalSnapshot, 'teeth' | 'sites'>,
  thresholds: PerioThresholds,
  reference?: 'CEJ' | 'FIXED' | 'UNKNOWN',
): PeriodontalSummary {
  const includedTeeth = snapshot.teeth.filter(
    (tooth) => tooth.included && tooth.objectType !== 'MISSING',
  );
  const includedToothIds = new Set(includedTeeth.map((tooth) => tooth.id));
  const sites = snapshot.sites.filter((site) => includedToothIds.has(site.toothId));
  const examined = sites.filter(isSiteAssessable);
  const unable = sites.filter((site) => site.status === 'UNABLE');
  const ppdValues = examined
    .map((site) => site.ppd)
    .filter((value): value is number => typeof value === 'number' && Number.isFinite(value));
  const calValues = examined
    .map((site) => getEffectiveCal(site, reference))
    .filter((value): value is number => typeof value === 'number' && Number.isFinite(value));

  const countTriState = (key: 'bop' | 'suppuration' | 'plaque') => {
    const assessable = examined.filter((site) => site[key] === 'YES' || site[key] === 'NO');
    return {
      positive: assessable.filter((site) => site[key] === 'YES').length,
      assessable: assessable.length,
    };
  };
  const bop = countTriState('bop');
  const suppuration = countTriState('suppuration');
  const plaque = countTriState('plaque');
  const expectedSites = includedTeeth.length * SITE_CODES.length;

  const binDefinitions = [
    { label: `1–3 mm`, test: (ppd: number) => ppd <= 3 },
    { label: `4–5 mm`, test: (ppd: number) => ppd >= 4 && ppd <= 5 },
    { label: `≥6 mm`, test: (ppd: number) => ppd >= 6 },
  ];
  const bins: PpdBin[] = binDefinitions.map((bin) => {
    const count = ppdValues.filter(bin.test).length;
    return { ...bin, count, percent: rate(count, ppdValues.length) };
  });

  return {
    toothCount: includedTeeth.length,
    expectedSites,
    examinedSites: examined.length,
    unexaminedSites: sites.filter((site) => site.status === 'NOT_EXAMINED').length,
    unableSites: unable.length,
    completionRate: rate(examined.length, expectedSites),
    ppdCount: ppdValues.length,
    meanPpd: mean(ppdValues),
    medianPpd: median(ppdValues),
    p90Ppd: percentile(ppdValues, 90),
    maxPpd: ppdValues.length ? Math.max(...ppdValues) : null,
    bopPositive: bop.positive,
    bopAssessable: bop.assessable,
    bopRate: rate(bop.positive, bop.assessable),
    suppurationPositive: suppuration.positive,
    suppurationAssessable: suppuration.assessable,
    suppurationRate: rate(suppuration.positive, suppuration.assessable),
    plaquePositive: plaque.positive,
    plaqueAssessable: plaque.assessable,
    plaqueRate: rate(plaque.positive, plaque.assessable),
    calCount: calValues.length,
    meanCal: mean(calValues),
    maxCal: calValues.length ? Math.max(...calValues) : null,
    attentionSites: ppdValues.filter((ppd) => ppd >= thresholds.attentionPpd).length,
    deepSites: ppdValues.filter((ppd) => ppd >= thresholds.deepPpd).length,
    bins,
    missingTeeth: snapshot.teeth.filter((tooth) => tooth.objectType === 'MISSING').map((tooth) => tooth.toothCode),
    implantTeeth: snapshot.teeth.filter((tooth) => tooth.objectType === 'IMPLANT').map((tooth) => tooth.toothCode),
  };
}

function triStateChanged(base: TriState, current: TriState): BopChange {
  if (base === 'NOT_ASSESSED' || current === 'NOT_ASSESSED') return 'NOT_COMPARABLE';
  if (base === 'NO' && current === 'YES') return 'NEW';
  if (base === 'YES' && current === 'YES') return 'PERSISTENT';
  if (base === 'YES' && current === 'NO') return 'RESOLVED';
  return 'NONE';
}

export function comparePeriodontalExams(
  baseline: Pick<PeriodontalSnapshot, 'teeth' | 'sites'>,
  current: Pick<PeriodontalSnapshot, 'teeth' | 'sites'>,
  thresholds: PerioThresholds,
  reference?: 'CEJ' | 'FIXED' | 'UNKNOWN',
  baselineReference: 'CEJ' | 'FIXED' | 'UNKNOWN' | undefined = reference,
): ComparisonResult {
  const baseTeeth = new Map(baseline.teeth.map((tooth) => [tooth.toothCode, tooth]));
  const currentTeeth = new Map(current.teeth.map((tooth) => [tooth.toothCode, tooth]));
  const toothStatusChanges: string[] = [];
  const allCodes = new Set([...baseTeeth.keys(), ...currentTeeth.keys()]);
  allCodes.forEach((code) => {
    const before = baseTeeth.get(code);
    const after = currentTeeth.get(code);
    if (!before || !after || before.objectType !== after.objectType || before.included !== after.included) {
      toothStatusChanges.push(code);
    }
  });

  const baseSiteMap = new Map<string, { site: SiteRecord; tooth: ToothRecord }>();
  baseline.teeth.forEach((tooth) => {
    if (!tooth.included || tooth.objectType === 'MISSING') return;
    baseline.sites.filter((site) => site.toothId === tooth.id).forEach((site) => {
      baseSiteMap.set(`${tooth.toothCode}:${site.siteCode}`, { site, tooth });
    });
  });
  const currentSiteMap = new Map<string, { site: SiteRecord; tooth: ToothRecord }>();
  current.teeth.forEach((tooth) => {
    if (!tooth.included || tooth.objectType === 'MISSING') return;
    current.sites.filter((site) => site.toothId === tooth.id).forEach((site) => {
      currentSiteMap.set(`${tooth.toothCode}:${site.siteCode}`, { site, tooth });
    });
  });

  const keys = new Set([...baseSiteMap.keys(), ...currentSiteMap.keys()]);
  const rows: SiteComparison[] = [];
  keys.forEach((key) => {
    const [toothCode, siteCode] = key.split(':');
    const beforeEntry = baseSiteMap.get(key);
    const afterEntry = currentSiteMap.get(key);
    const before = beforeEntry?.site;
    const after = afterEntry?.site;
    const objectChanged =
      !!beforeEntry && !!afterEntry && beforeEntry.tooth.objectType !== afterEntry.tooth.objectType;
    const basePpd = before && isSiteAssessable(before) ? before.ppd : undefined;
    const currentPpd = after && isSiteAssessable(after) ? after.ppd : undefined;
    const baseCal = before && isSiteAssessable(before) ? getEffectiveCal(before, baselineReference) : undefined;
    const currentCal = after && isSiteAssessable(after) ? getEffectiveCal(after, reference) : undefined;
    const calReferenceMatches = baselineReference === reference && reference !== 'UNKNOWN';
    const bopChange = before && after && !objectChanged
      ? triStateChanged(before.bop, after.bop)
      : 'NOT_COMPARABLE';

    let category: ChangeCategory = 'NOT_COMPARABLE';
    let reason: string | undefined;
    if (!before || !after) reason = '任一侧缺少对应位点';
    else if (objectChanged) reason = '牙位对象类型发生变化';
    else if (!isSiteAssessable(before) || !isSiteAssessable(after)) reason = '任一侧未检查或无法评估';
    else if (basePpd === undefined || currentPpd === undefined) reason = '任一侧缺少有效 PPD';
    else {
      const ppdDiff = currentPpd - basePpd;
      if (Math.abs(ppdDiff) <= thresholds.stableChangeMm) category = 'STABLE';
      else category = ppdDiff < 0 ? 'IMPROVED' : 'WORSENED';
    }

    rows.push({
      toothCode,
      siteCode,
      basePpd,
      currentPpd,
      ppdDiff: basePpd !== undefined && currentPpd !== undefined ? currentPpd - basePpd : undefined,
      baseCal,
      currentCal,
      calDiff: calReferenceMatches && baseCal !== undefined && currentCal !== undefined
        ? Math.round((currentCal - baseCal) * 10) / 10
        : undefined,
      baseBop: before?.bop ?? 'NOT_ASSESSED',
      currentBop: after?.bop ?? 'NOT_ASSESSED',
      bopChange,
      category,
      reason,
    });
  });

  const comparableRows = rows.filter((row) => row.category !== 'NOT_COMPARABLE');
  const ppdPairs = comparableRows.filter((row) => row.basePpd !== undefined && row.currentPpd !== undefined);
  const makeNumericMetric = (
    pairs: SiteComparison[],
    readPrevious: (row: SiteComparison) => number | undefined,
    readCurrent: (row: SiteComparison) => number | undefined,
    aggregate: (values: number[]) => number | null,
  ): ComparisonMetric => {
    const previousValues = pairs.map(readPrevious).filter((value): value is number => value !== undefined);
    const currentValues = pairs.map(readCurrent).filter((value): value is number => value !== undefined);
    const previous = aggregate(previousValues);
    const current = aggregate(currentValues);
    return {
      previous,
      current,
      delta: previous !== null && current !== null ? Math.round((current - previous) * 10) / 10 : null,
      comparable: Math.min(previousValues.length, currentValues.length),
    };
  };
  const calPairs = comparableRows.filter((row) => row.baseCal !== undefined && row.currentCal !== undefined);
  const bopPairs = comparableRows.filter((row) => row.baseBop !== 'NOT_ASSESSED' && row.currentBop !== 'NOT_ASSESSED');
  const countMetric = (test: (ppd: number) => boolean): ComparisonMetric => makeNumericMetric(
    ppdPairs,
    (row) => test(row.basePpd!) ? 1 : 0,
    (row) => test(row.currentPpd!) ? 1 : 0,
    (values) => values.reduce((sum, value) => sum + value, 0),
  );
  const metrics: ComparisonMetrics = {
    meanPpd: makeNumericMetric(ppdPairs, (row) => row.basePpd, (row) => row.currentPpd, mean),
    meanCal: makeNumericMetric(calPairs, (row) => row.baseCal, (row) => row.currentCal, mean),
    bopRate: makeNumericMetric(
      bopPairs,
      (row) => row.baseBop === 'YES' ? 100 : 0,
      (row) => row.currentBop === 'YES' ? 100 : 0,
      (values) => rate(values.reduce((sum, value) => sum + (value === 100 ? 1 : 0), 0), values.length),
    ),
    attentionSites: countMetric((ppd) => ppd >= thresholds.attentionPpd),
    deepSites: countMetric((ppd) => ppd >= thresholds.deepPpd),
  };
  return {
    rows,
    comparable: comparableRows.length,
    improved: rows.filter((row) => row.category === 'IMPROVED').length,
    stable: rows.filter((row) => row.category === 'STABLE').length,
    worsened: rows.filter((row) => row.category === 'WORSENED').length,
    notComparable: rows.filter((row) => row.category === 'NOT_COMPARABLE').length,
    newBleeding: rows.filter((row) => row.bopChange === 'NEW').length,
    persistentBleeding: rows.filter((row) => row.bopChange === 'PERSISTENT').length,
    resolvedBleeding: rows.filter((row) => row.bopChange === 'RESOLVED').length,
    toothStatusChanges,
    commonAssessableSites: comparableRows.length,
    metrics,
  };
}

export function validatePpd(value: number | undefined): string | null {
  if (value === undefined || Number.isNaN(value)) return null;
  if (!Number.isInteger(value) || value < 1 || value > 20) return 'PPD 须为 1–20 mm 的整数';
  if (value > 15) return 'PPD 超过 15 mm，请复核';
  return null;
}

/** 图表录入顺序：右上 → 左上 → 左下 → 右下；牙位内固定 MB/B/DB/ML/L/DL。 */
export const PERIO_ENTRY_TOOTH_ORDER = [
  ...PERMANENT_TEETH.slice(0, 16),
  '48', '47', '46', '45', '44', '43', '42', '41',
  '31', '32', '33', '34', '35', '36', '37', '38',
];

export interface PerioSitePosition {
  toothCode: string;
  siteCode: string;
  siteId: string;
  toothIndex: number;
  siteIndex: number;
  sequence: number;
  total: number;
}

/**
 * 返回当前位点之前/之后的可录入位点；自动跳过缺失、未纳入和没有位点记录的牙。
 * direction=0 仅解析当前位置；到整口末尾/开头时返回 null，由界面显示完成状态。
 */
export function resolvePerioSitePosition(
  teeth: ToothRecord[],
  sites: SiteRecord[],
  selectedToothCode: string,
  selectedSiteId?: string,
  direction: -1 | 0 | 1 = 0,
): PerioSitePosition | null {
  const eligible = PERIO_ENTRY_TOOTH_ORDER
    .map((code) => teeth.find((tooth) => tooth.toothCode === code))
    .filter((tooth): tooth is ToothRecord => !!tooth && tooth.included && tooth.objectType !== 'MISSING')
    .map((tooth) => ({
      tooth,
      sites: SITE_CODES.map((code) => sites.find((site) => site.toothId === tooth.id && site.siteCode === code))
        .filter((site): site is SiteRecord => !!site),
    }))
    .filter((item) => item.sites.length > 0);
  const flat = eligible.flatMap(({ tooth, sites: toothSites }, toothIndex) => toothSites.map((site, siteIndex) => ({
    toothCode: tooth.toothCode,
    siteCode: site.siteCode,
    siteId: site.id,
    toothIndex,
    siteIndex,
  })));
  if (!flat.length) return null;
  const foundIndex = flat.findIndex((item) => item.siteId === selectedSiteId
    || (!selectedSiteId && item.toothCode === selectedToothCode));
  const currentIndex = Math.max(0, foundIndex);
  if (direction > 0 && currentIndex === flat.length - 1) return null;
  if (direction < 0 && currentIndex === 0) return null;
  const nextIndex = Math.max(0, Math.min(flat.length - 1, currentIndex + direction));
  const current = flat[nextIndex];
  return current ? { ...current, sequence: nextIndex + 1, total: flat.length } : null;
}

export function createTeethForVersion(
  examVersionId: string,
  options: { missing?: string[]; implants?: string[]; includedToothCodes?: string[] } = {},
): ToothRecord[] {
  const missing = new Set(options.missing ?? []);
  const implants = new Set(options.implants ?? []);
  const included = options.includedToothCodes ? new Set(options.includedToothCodes) : null;
  const now = new Date().toISOString();
  return PERMANENT_TEETH.map((toothCode) => {
    const objectType = missing.has(toothCode) ? 'MISSING' : implants.has(toothCode) ? 'IMPLANT' : 'NATURAL';
    return {
      id: `${examVersionId}:${toothCode}`,
      examVersionId,
      toothCode,
      objectType,
      included: objectType !== 'MISSING' && (included ? included.has(toothCode) : true),
      mobility: 'NONE',
      furcation: 'NONE',
      note: '',
      createdAt: now,
      updatedAt: now,
      syncVersion: 1,
    } as ToothRecord;
  });
}

export function createEmptySites(tooth: ToothRecord): SiteRecord[] {
  if (!tooth.included || tooth.objectType === 'MISSING') return [];
  return SITE_CODES.map((siteCode) => ({
    id: `${tooth.id}:${siteCode}`,
    toothId: tooth.id,
    examVersionId: tooth.examVersionId,
    siteCode,
    status: 'NOT_EXAMINED',
    bop: 'NOT_ASSESSED',
    suppuration: 'NOT_ASSESSED',
    plaque: 'NOT_ASSESSED',
    calSource: 'UNAVAILABLE',
    note: '',
    createdAt: tooth.createdAt,
    updatedAt: tooth.updatedAt,
    syncVersion: 1,
  }));
}

// 生成稳定的内容摘要，用于判断确认后是否存在未提交变化。
export function stableSnapshotHash(snapshot: Omit<PeriodontalSnapshot, 'exam' | 'version'>): string {
  const content = JSON.stringify({
    teeth: [...snapshot.teeth].sort((a, b) => a.toothCode.localeCompare(b.toothCode)),
    sites: [...snapshot.sites].sort((a, b) => a.id.localeCompare(b.id)),
  });
  let hash = 2166136261;
  for (let index = 0; index < content.length; index += 1) {
    hash ^= content.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

export function examVersionLabel(version: ExamVersion): string {
  return `v${version.version}`;
}
