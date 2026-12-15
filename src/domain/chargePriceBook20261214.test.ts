import { describe, expect, it } from 'vitest';
import { CHARGE_PRICE_BOOK, type ChargePriceBookEntry } from './chargePriceBook20261214';

const row = (sourceRow: number): ChargePriceBookEntry => {
  const entry = CHARGE_PRICE_BOOK.find((item) => item.sourceRow === sourceRow);
  if (!entry) throw new Error(`Missing source row ${sourceRow}`);
  return entry;
};

describe('2026-12 price book', () => {
  it('keeps one traceable identity per effective Excel row', () => {
    expect(CHARGE_PRICE_BOOK).toHaveLength(215);
    expect(new Set(CHARGE_PRICE_BOOK.map((item) => item.sourceRow)).size).toBe(215);
    expect(row(44).name).toContain('（全牙弓）');
    expect(row(44).continuedRows).toEqual([46]);
    expect(CHARGE_PRICE_BOOK.some((item) => item.sourceRow === 46)).toBe(false);
    expect(CHARGE_PRICE_BOOK.every((item) => item.code && item.name && item.section)).toBe(true);
  });

  it.each([
    [6, 2200, 2200, 2200],
    [19, 2400, 3200, 4000],
    [31, 500, 1000, 1500],
    [41, 141800, 157500, 175000],
    [47, 101300, 112500, 125000],
    [150, 11200, 12600, 14000],
    [179, 12800, 14400, 16000],
    [175, 12000, 13500, 15000],
  ])('maps level 1/2/3 prices for row %i', (sourceRow, level1, level2, level3) => {
    expect(row(sourceRow)).toMatchObject({ level1Fen: level1, level2Fen: level2, level3Fen: level3 });
  });

  it('preserves exclusions, notes and source text', () => {
    expect(row(41).exclusions).toBe('种植体系统');
    expect(row(47).exclusions).toBe('牙冠、种植体系统');
    expect(row(150).pricingNote).toContain('中重度弯曲根管');
    expect(row(179).addonText).toContain('暂封减收80%');
  });

  it('does not invent prices for market-priced or blank rows', () => {
    const unpriced = CHARGE_PRICE_BOOK.filter((item) => item.level1Fen === undefined);
    expect(unpriced.map((item) => item.sourceRow)).toEqual([184, 190, 194, 197, 198, 201, 245, 268]);
    expect(unpriced.every((item) => item.level2Fen === undefined && item.level3Fen === undefined)).toBe(true);
  });

  it('links every child variant to exactly one parent without merging duplicate codes', () => {
    const children = CHARGE_PRICE_BOOK.filter((item) => item.role !== 'BASE');
    expect(children).toHaveLength(82);
    expect(children.every((item) => item.parentSourceRow && !item.parentMatchIssue)).toBe(true);
    for (const child of children) {
      expect(row(child.parentSourceRow!).name.split('-')[0]).toBe(child.name.split('-')[0]);
    }
    expect(row(177).code).toBe(row(178).code);
    expect(row(177).sourceRow).not.toBe(row(178).sourceRow);
    expect(row(176).role).toBe('REDUCTION');
    expect(row(182).role).toBe('REDUCTION');
    expect(row(159).role).toBe('EXTENSION');
    expect(row(207)).toMatchObject({ role: 'SURCHARGE', parentSourceRow: 206, name: '阻生牙拔除费-儿童（加收）' });
    expect(row(216)).toMatchObject({ role: 'SURCHARGE', parentSourceRow: 215, name: '拔牙创搔刮费-儿童（加收）' });
    expect(row(237)).toMatchObject({ role: 'SURCHARGE', parentSourceRow: 236, name: '颌骨病变刮切费（颌面部）-儿童（加收）', continuedRows: [239] });
    expect(row(260)).toMatchObject({ role: 'SURCHARGE', parentSourceRow: 259, name: '脓肿切开引流费（颌面部）-儿童（加收）', continuedRows: [262] });
  });
});
