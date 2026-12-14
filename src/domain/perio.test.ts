import { describe, expect, it } from 'vitest';
import {
  comparePeriodontalExams,
  createEmptySites,
  createTeethForVersion,
  normalizeSiteCal,
  resolvePerioSitePosition,
  summarizePeriodontal,
  type PerioThresholds,
} from './perio';
import type { SiteRecord, ToothRecord, TriState } from './types';

const thresholds: PerioThresholds = { attentionPpd: 4, deepPpd: 6, stableChangeMm: 1 };

function makeDentition(missing: string[] = []) {
  const teeth = createTeethForVersion('v1', { missing });
  const sites = teeth.flatMap(createEmptySites);
  return { teeth, sites };
}

function siteFor(teeth: ToothRecord[], sites: SiteRecord[], code: string, site = 'MB') {
  const tooth = teeth.find((item) => item.toothCode === code)!;
  return sites.find((item) => item.toothId === tooth.id && item.siteCode === site)!;
}

function examine(
  record: SiteRecord,
  ppd: number,
  bop: TriState = 'NO',
  extra: Partial<SiteRecord> = {},
) {
  Object.assign(record, {
    status: 'EXAMINED',
    ppd,
    bop,
    suppuration: 'NO',
    plaque: 'NO',
    ...extra,
  });
}

describe('牙周牙位与位点', () => {
  it('32 颗现存牙生成 192 个位点，28 颗生成 168 个位点', () => {
    const full = makeDentition();
    expect(full.teeth.filter((tooth) => tooth.included)).toHaveLength(32);
    expect(summarizePeriodontal(full, thresholds).expectedSites).toBe(192);

    const twentyEight = makeDentition(['18', '28', '38', '48']);
    const summary = summarizePeriodontal(twentyEight, thresholds);
    expect(summary.toothCount).toBe(28);
    expect(summary.expectedSites).toBe(168);
    expect(summary.missingTeeth).toEqual(['18', '28', '38', '48']);
  });

  it('局部检查只统计纳入牙位，缺失位不生成待录入位点', () => {
    const teeth = createTeethForVersion('v1', { includedToothCodes: ['16', '17'] });
    const sites = teeth.flatMap(createEmptySites);
    const summary = summarizePeriodontal({ teeth, sites }, thresholds);
    expect(summary.expectedSites).toBe(12);
    expect(summary.unexaminedSites).toBe(12);
    expect(summary.completionRate).toBe(0);
  });
});

describe('牙周统计口径', () => {
  it('未检查、无法评估和否严格区分，BOP 分母排除未评估', () => {
    const data = makeDentition(['18', '28', '38', '48']);
    const positive = siteFor(data.teeth, data.sites, '16', 'MB');
    const negative = siteFor(data.teeth, data.sites, '16', 'B');
    const unable = siteFor(data.teeth, data.sites, '16', 'DB');
    examine(positive, 5, 'YES');
    examine(negative, 3, 'NO');
    unable.status = 'UNABLE';
    unable.unableReason = '患者张口受限';

    const summary = summarizePeriodontal(data, thresholds);
    expect(summary.examinedSites).toBe(2);
    expect(summary.unableSites).toBe(1);
    expect(summary.unexaminedSites).toBe(165);
    expect(summary.bopAssessable).toBe(2);
    expect(summary.bopPositive).toBe(1);
    expect(summary.bopRate).toBe(50);
    expect(summary.ppdCount).toBe(2);
    expect(summary.meanPpd).toBe(4);
    expect(summary.attentionSites).toBe(1);
    expect(summary.deepSites).toBe(0);
  });

  it('空分母显示 null（界面为不适用），而不是 0%', () => {
    const data = makeDentition();
    const summary = summarizePeriodontal(data, thresholds);
    expect(summary.bopRate).toBeNull();
    expect(summary.meanPpd).toBeNull();
    expect(summary.completionRate).toBe(0);
  });

  it('PPD 分布与深袋提示使用同一批有效测量值', () => {
    const data = makeDentition();
    examine(siteFor(data.teeth, data.sites, '11', 'MB'), 3);
    examine(siteFor(data.teeth, data.sites, '11', 'B'), 4);
    examine(siteFor(data.teeth, data.sites, '11', 'DB'), 6);
    const summary = summarizePeriodontal(data, thresholds);
    expect(summary.bins.map((bin) => bin.count)).toEqual([1, 1, 1]);
    expect(summary.deepSites).toBe(1);
    expect(summary.maxPpd).toBe(6);
  });
});

describe('CAL 符号与参照', () => {
  it('退缩为正：PPD 4 + 龈缘 2 = CAL 6', () => {
    const data = makeDentition();
    const site = siteFor(data.teeth, data.sites, '16');
    examine(site, 4, 'NO', { gingivalMargin: 2 });
    const normalized = normalizeSiteCal(site, 'CEJ');
    expect(normalized.cal).toBe(6);
    expect(normalized.calSource).toBe('CALCULATED');
    expect(summarizePeriodontal({ teeth: data.teeth, sites: [normalized] }, thresholds, 'CEJ').meanCal).toBe(6);
  });

  it('增生为负：PPD 4 + 龈缘 -2 = CAL 2', () => {
    const data = makeDentition();
    const site = siteFor(data.teeth, data.sites, '16');
    examine(site, 4, 'NO', { gingivalMargin: -2 });
    expect(normalizeSiteCal(site, 'CEJ').cal).toBe(2);
  });

  it('非 CEJ 参照或缺少龈缘值时不强行计算，直接 CAL 保留', () => {
    const data = makeDentition();
    const site = siteFor(data.teeth, data.sites, '16');
    examine(site, 4, 'NO', { gingivalMargin: 2 });
    expect(normalizeSiteCal(site, 'FIXED').cal).toBeUndefined();
    expect(normalizeSiteCal(site, 'CEJ').cal).toBe(6);
    const direct = normalizeSiteCal({ ...site, calSource: 'DIRECT', directCal: 5 }, 'FIXED');
    expect(direct.cal).toBe(5);
  });
});

describe('复查对比', () => {
  it('仅比较同牙位同位点；缺失值不按 0 计算变化', () => {
    const base = makeDentition();
    const current = makeDentition();
    const baseSite = siteFor(base.teeth, base.sites, '16', 'MB');
    const currentSite = siteFor(current.teeth, current.sites, '16', 'MB');
    examine(baseSite, 6, 'YES', { gingivalMargin: 1 });
    examine(currentSite, 4, 'NO', { gingivalMargin: 1 });

    const result = comparePeriodontalExams(base, current, thresholds, 'CEJ');
    const row = result.rows.find((item) => item.toothCode === '16' && item.siteCode === 'MB')!;
    expect(row.ppdDiff).toBe(-2);
    expect(row.calDiff).toBe(-2);
    expect(row.category).toBe('IMPROVED');
    expect(row.bopChange).toBe('RESOLVED');

    currentSite.status = 'UNABLE';
    currentSite.ppd = undefined;
    const afterUnable = comparePeriodontalExams(base, current, thresholds, 'CEJ');
    const unableRow = afterUnable.rows.find((item) => item.toothCode === '16' && item.siteCode === 'MB')!;
    expect(unableRow.category).toBe('NOT_COMPARABLE');
    expect(unableRow.ppdDiff).toBeUndefined();
  });

  it('CAL 参照不一致时仍比较 PPD，但不计算 CAL 差值', () => {
    const base = makeDentition();
    const current = makeDentition();
    examine(siteFor(base.teeth, base.sites, '16', 'MB'), 5, 'YES', { gingivalMargin: 1 });
    examine(siteFor(current.teeth, current.sites, '16', 'MB'), 4, 'NO', { gingivalMargin: 1 });
    const result = comparePeriodontalExams(base, current, thresholds, 'CEJ', 'FIXED');
    const row = result.rows.find((item) => item.toothCode === '16' && item.siteCode === 'MB')!;
    expect(row.ppdDiff).toBe(-1);
    expect(row.calDiff).toBeUndefined();
    expect(row.category).toBe('STABLE');
  });

  it('稳定阈值、新增出血、持续出血和牙位缺失单独呈现', () => {
    const base = makeDentition();
    const current = makeDentition(['16']);
    const codes: Array<[string, string, number, TriState, TriState]> = [
      ['11', 'MB', 3, 'NO', 'NO'],
      ['21', 'MB', 3, 'NO', 'YES'],
      ['31', 'MB', 4, 'YES', 'YES'],
    ];
    codes.forEach(([code, siteCode, ppd, baseBop, currentBop]) => {
      const before = siteFor(base.teeth, base.sites, code, siteCode);
      const after = siteFor(current.teeth, current.sites, code, siteCode);
      examine(before, ppd, baseBop);
      examine(after, ppd, currentBop);
    });
    const result = comparePeriodontalExams(base, current, thresholds);
    expect(result.stable).toBeGreaterThanOrEqual(2);
    expect(result.newBleeding).toBe(1);
    expect(result.persistentBleeding).toBe(1);
    expect(result.toothStatusChanges).toContain('16');
    const missingRow = result.rows.find((row) => row.toothCode === '16' && row.siteCode === 'MB')!;
    expect(missingRow.category).toBe('NOT_COMPARABLE');
  });

  it('总体升降只使用共同有效位点，分别计算 PPD、BOP、深袋和 CAL', () => {
    const base = makeDentition();
    const current = makeDentition();
    const pairs: Array<[string, string, number, number, TriState, TriState, number, number]> = [
      ['16', 'MB', 6, 4, 'YES', 'NO', 1, 1],
      ['16', 'B', 5, 7, 'NO', 'YES', 0, 0],
      ['17', 'MB', 3, 3, 'NO', 'NO', 0, 0],
    ];
    pairs.forEach(([code, siteCode, beforePpd, afterPpd, beforeBop, afterBop, beforeGm, afterGm]) => {
      examine(siteFor(base.teeth, base.sites, code, siteCode), beforePpd, beforeBop, { gingivalMargin: beforeGm });
      examine(siteFor(current.teeth, current.sites, code, siteCode), afterPpd, afterBop, { gingivalMargin: afterGm });
    });
    // 本次额外检查的位点没有历史值，不进入两次均值或计数。
    examine(siteFor(current.teeth, current.sites, '21', 'MB'), 20, 'YES', { gingivalMargin: 0 });

    const result = comparePeriodontalExams(base, current, thresholds, 'CEJ');
    expect(result.metrics.meanPpd).toEqual({ previous: 4.7, current: 4.7, delta: 0, comparable: 3 });
    expect(result.metrics.bopRate).toMatchObject({ previous: 33.3, current: 33.3, delta: 0, comparable: 3 });
    expect(result.metrics.attentionSites).toMatchObject({ previous: 2, current: 2, delta: 0, comparable: 3 });
    expect(result.metrics.deepSites).toMatchObject({ previous: 1, current: 1, delta: 0, comparable: 3 });
    expect(result.metrics.meanCal).toMatchObject({ previous: 5, current: 5, delta: 0, comparable: 3 });

    examine(siteFor(current.teeth, current.sites, '16', 'MB'), 3, 'NO', { gingivalMargin: 0 });
    const changed = comparePeriodontalExams(base, current, thresholds, 'CEJ');
    expect(changed.metrics.meanPpd).toMatchObject({ previous: 4.7, current: 4.3, delta: -0.4, comparable: 3 });
    expect(changed.metrics.bopRate).toMatchObject({ previous: 33.3, current: 33.3, delta: 0 });
    expect(changed.metrics.attentionSites).toMatchObject({ previous: 2, current: 1, delta: -1 });
    expect(changed.metrics.deepSites).toMatchObject({ previous: 1, current: 1, delta: 0 });
    expect(changed.metrics.meanCal).toMatchObject({ previous: 5, current: 4.3, delta: -0.7 });
  });
});

describe('牙周六位点连续录入顺序', () => {
  it('牙内按 MB/B/DB/ML/L/DL，完成后进入下一颗牙', () => {
    const { teeth, sites } = makeDentition();
    let current = resolvePerioSitePosition(teeth, sites, '18', siteFor(teeth, sites, '18', 'MB').id)!;
    expect(current).toMatchObject({ toothCode: '18', siteCode: 'MB', siteIndex: 0, sequence: 1, total: 192 });
    const expected = ['B', 'DB', 'ML', 'L', 'DL'];
    expected.forEach((siteCode) => {
      current = resolvePerioSitePosition(teeth, sites, current.toothCode, current.siteId, 1)!;
      expect(current.siteCode).toBe(siteCode);
    });
    current = resolvePerioSitePosition(teeth, sites, current.toothCode, current.siteId, 1)!;
    expect(current).toMatchObject({ toothCode: '17', siteCode: 'MB', sequence: 7 });
    const back = resolvePerioSitePosition(teeth, sites, current.toothCode, current.siteId, -1)!;
    expect(back).toMatchObject({ toothCode: '18', siteCode: 'DL', sequence: 6 });
  });

  it('跳过缺失或未纳入牙，并在 28 后进入 48', () => {
    const { teeth, sites } = makeDentition(['17']);
    const last28 = siteFor(teeth, sites, '28', 'DL');
    const next = resolvePerioSitePosition(teeth, sites, '28', last28.id, 1)!;
    expect(next.toothCode).toBe('48');
    expect(next.siteCode).toBe('MB');

    const first18 = siteFor(teeth, sites, '18', 'DL');
    const after18 = resolvePerioSitePosition(teeth, sites, '18', first18.id, 1)!;
    expect(after18.toothCode).toBe('16');
    expect(resolvePerioSitePosition(teeth, sites, '18', siteFor(teeth, sites, '18', 'MB').id, -1)).toBeNull();
  });

  it('最后一颗牙的最后位点之后不回绕到第一点', () => {
    const { teeth, sites } = makeDentition();
    const last = siteFor(teeth, sites, '38', 'DL');
    const position = resolvePerioSitePosition(teeth, sites, '38', last.id)!;
    expect(position.sequence).toBe(192);
    expect(resolvePerioSitePosition(teeth, sites, '38', last.id, 1)).toBeNull();
  });
});
