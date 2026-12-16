import { db } from '@/data/db';
import type { TechnicalPriceRegionId, TechnicalRegionalPrice, TreatmentItem } from '@/domain/types';
import { nowIso } from './id';
import { baseFields, BusinessError } from './repository';

export const LEGACY_REGION_ID = 'LEGACY_IMPORT' as const satisfies TechnicalPriceRegionId;
export const TIANJIN_REGION_ID = 'TIANJIN' as const satisfies TechnicalPriceRegionId;

export const PRICE_REGIONS: Array<{
  id: TechnicalPriceRegionId;
  name: string;
  shortName: string;
  description: string;
  officialListUrl?: string;
}> = [
  {
    id: TIANJIN_REGION_ID,
    name: '天津',
    shortName: '天津',
    description: '天津市医疗保障局公开价格通知；首次使用需导入已核验的天津价目。',
    officialListUrl: 'https://ylbz.tj.gov.cn/xxgk/zcfg/ybjwj/',
  },
  {
    id: LEGACY_REGION_ID,
    name: '原导入价目（地区待确认）',
    shortName: '原导入价目',
    description: '来自最初上传的 Excel 及后续未标地区的维护，不自动认定为天津价格。',
  },
];

export function isPriceRegionId(value: unknown): value is TechnicalPriceRegionId {
  return value === TIANJIN_REGION_ID || value === LEGACY_REGION_ID;
}

export function priceRegionName(regionId: TechnicalPriceRegionId): string {
  return PRICE_REGIONS.find((region) => region.id === regionId)?.name ?? regionId;
}

export function hasAnyReferencePrice(item: Pick<TreatmentItem, 'level1PriceFen' | 'level2PriceFen' | 'level3PriceFen'>): boolean {
  return [item.level1PriceFen, item.level2PriceFen, item.level3PriceFen]
    .some((value) => value !== undefined && value !== null);
}

function legacyPriceFromItem(item: TreatmentItem): TechnicalRegionalPrice {
  const timestamp = item.referencePriceUpdatedAt ?? item.updatedAt ?? nowIso();
  return {
    ...baseFields(),
    regionId: LEGACY_REGION_ID,
    treatmentItemId: item.id,
    level1PriceFen: item.level1PriceFen,
    level2PriceFen: item.level2PriceFen,
    level3PriceFen: item.level3PriceFen,
    sourceRow: item.sourceRow,
    sourceFileHash: item.sourceFileHash,
    referencePriceVersion: item.referencePriceVersion ?? item.priceBookVersion,
    referencePriceUpdatedAt: item.referencePriceUpdatedAt,
    pricingNote: item.pricingNote,
    exclusions: item.exclusions,
    createdAt: timestamp,
    updatedAt: timestamp,
  };
}

/**
 * 将旧三档字段固化到原导入地区。
 * 只在地区记录不存在时创建；之后用户对原表地区的修改不会被重跑覆盖。
 */
export const LEGACY_PRICE_SUPPRESSED_META_KEY = 'technicalPrice.legacyRegionalSuppressed.v1';

export async function ensureLegacyRegionalPrices(): Promise<{ created: number; existing: number }> {
  return db.transaction('rw', [db.treatmentItems, db.technicalRegionalPrices, db.meta], async () => {
    // 清理/替换历史业务数据后保留抑制标记，避免主表兼容镜像再次回填已清除的档案。
    if (await db.meta.get(LEGACY_PRICE_SUPPRESSED_META_KEY)) {
      const existing = await db.technicalRegionalPrices.where('regionId').equals(LEGACY_REGION_ID).count();
      return { created: 0, existing };
    }
    const items = await db.treatmentItems.toArray();
    const existing = await db.technicalRegionalPrices.where('regionId').equals(LEGACY_REGION_ID).toArray();
    const occupied = new Set(existing.map((price) => price.treatmentItemId));
    const missing = items.filter((item) => !occupied.has(item.id) && hasAnyReferencePrice(item));
    if (missing.length) {
      await db.technicalRegionalPrices.bulkAdd(missing.map(legacyPriceFromItem));
    }
    return { created: missing.length, existing: existing.length };
  });
}

export async function getRegionalPriceMap(regionId: TechnicalPriceRegionId): Promise<Map<string, TechnicalRegionalPrice>> {
  const rows = await db.technicalRegionalPrices.where('regionId').equals(regionId).toArray();
  return new Map(rows.map((row) => [row.treatmentItemId, row]));
}

export async function getRegionalPrice(
  regionId: TechnicalPriceRegionId,
  treatmentItemId: string,
): Promise<TechnicalRegionalPrice | undefined> {
  return db.technicalRegionalPrices.where('[regionId+treatmentItemId]').equals([regionId, treatmentItemId]).first();
}

export interface RegionalPriceInput {
  treatmentItemId: string;
  level1PriceFen?: number;
  level2PriceFen?: number;
  level3PriceFen?: number;
  sourceRow?: number;
  sourceFileHash?: string;
  referencePriceVersion?: string;
  referencePriceUpdatedAt?: string;
  pricingNote?: string;
  exclusions?: string;
  noticeId?: string;
}

/** 必须由调用方在外层事务中执行；按地区+项目更新，不触碰其他地区。 */
export async function upsertRegionalPrice(
  regionId: TechnicalPriceRegionId,
  input: RegionalPriceInput,
  timestamp: string,
): Promise<{ price: TechnicalRegionalPrice; created: boolean }> {
  const existing = await getRegionalPrice(regionId, input.treatmentItemId);
  if (!existing) {
    const created: TechnicalRegionalPrice = {
      ...baseFields(),
      ...input,
      regionId,
      referencePriceUpdatedAt: input.referencePriceUpdatedAt ?? timestamp,
      createdAt: timestamp,
      updatedAt: timestamp,
    };
    await db.technicalRegionalPrices.add(created);
    return { price: created, created: true };
  }
  const saved: TechnicalRegionalPrice = {
    ...existing,
    ...input,
    regionId,
    referencePriceUpdatedAt: input.referencePriceUpdatedAt ?? timestamp,
    updatedAt: timestamp,
    syncVersion: existing.syncVersion + 1,
  };
  await db.technicalRegionalPrices.put(saved);
  return { price: saved, created: false };
}

/** 导出来源/说明：只有原导入地区可以回退主表旧字段，天津不得继承。 */
export function regionalExportSource(
  regionId: TechnicalPriceRegionId,
  item: Pick<TreatmentItem, 'sourceRow' | 'pricingNote' | 'exclusions'>,
  regional?: TechnicalRegionalPrice,
): { sourceRow: number | ''; pricingNote: string; exclusions: string } {
  const legacyFallback = regionId === LEGACY_REGION_ID ? item : undefined;
  return {
    sourceRow: regional?.sourceRow ?? legacyFallback?.sourceRow ?? '',
    pricingNote: regional?.pricingNote ?? legacyFallback?.pricingNote ?? '',
    exclusions: regional?.exclusions ?? legacyFallback?.exclusions ?? '',
  };
}

/** 兼容旧页面：只有原导入地区可以回写项目主表三档字段。 */
export function legacyMirrorFields(price: TechnicalRegionalPrice): Partial<TreatmentItem> {
  return {
    level1PriceFen: price.level1PriceFen,
    level2PriceFen: price.level2PriceFen,
    level3PriceFen: price.level3PriceFen,
    referencePriceVersion: price.referencePriceVersion,
    referencePriceUpdatedAt: price.referencePriceUpdatedAt,
    pricingNote: price.pricingNote,
    exclusions: price.exclusions,
  };
}

export function assertRegionId(value: unknown): asserts value is TechnicalPriceRegionId {
  if (!isPriceRegionId(value)) throw new BusinessError('PRICE_REGION_INVALID', '价格地区无效，请刷新后重新选择。');
}
