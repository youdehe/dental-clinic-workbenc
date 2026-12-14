import { ASSET_FILTER_TABS } from '@/domain/labels';
import type { ClinicalAsset } from '@/domain/types';

export type ImagingSortKey = 'examined-desc' | 'examined-asc' | 'created-desc' | 'title';
export type AssetMediaKind = 'image' | 'model' | 'pdf' | 'dicom' | 'archive' | 'other';

export interface ImagingGalleryFilters {
  category: string;
  patientId: string;
  keyword: string;
  dateFrom: string;
  dateTo: string;
  sort: ImagingSortKey;
}

export const DEFAULT_IMAGING_FILTERS: ImagingGalleryFilters = {
  category: 'ALL',
  patientId: 'ALL',
  keyword: '',
  dateFrom: '',
  dateTo: '',
  sort: 'examined-desc',
};

interface PatientSearchInfo {
  name: string;
  chartNo?: string;
}

export function getAssetMediaKind(asset: ClinicalAsset): AssetMediaKind {
  if (/\.dcm$/i.test(asset.fileName)) return 'dicom';
  if (asset.mimeType.startsWith('image/')) return 'image';
  if (/\.(stl|ply|obj)$/i.test(asset.fileName)) return 'model';
  if (asset.mimeType === 'application/pdf' || /\.pdf$/i.test(asset.fileName)) return 'pdf';
  if (asset.category === 'CBCT') return 'dicom';
  if (/\.zip$/i.test(asset.fileName) || asset.mimeType === 'application/zip') return 'archive';
  return 'other';
}

export function getAssetCategoryGroupId(asset: ClinicalAsset): string {
  return ASSET_FILTER_TABS.find((group) => group.id !== 'ALL' && group.categories.includes(asset.category))?.id
    ?? 'OTHER';
}

export function filterImagingAssets(
  assets: ClinicalAsset[],
  filters: ImagingGalleryFilters,
  patientById: ReadonlyMap<string, PatientSearchInfo> = new Map(),
): ClinicalAsset[] {
  const keyword = filters.keyword.trim().toLocaleLowerCase('zh-CN');
  const from = filters.dateFrom;
  const to = filters.dateTo;

  const filtered = assets.filter((asset) => {
    if (asset.deletedAt) return false;
    if (filters.category !== 'ALL' && getAssetCategoryGroupId(asset) !== filters.category) return false;
    if (filters.patientId === 'UNMATCHED' && asset.patientId) return false;
    if (filters.patientId !== 'ALL' && filters.patientId !== 'UNMATCHED' && asset.patientId !== filters.patientId) return false;

    const examDate = asset.examinedAt.slice(0, 10);
    if (from && examDate < from) return false;
    if (to && examDate > to) return false;

    if (keyword) {
      const patient = asset.patientId ? patientById.get(asset.patientId) : undefined;
      const searchable = [
        asset.title, asset.fileName, asset.note, asset.source, asset.category,
        patient?.name, patient?.chartNo, ...(asset.toothCodes ?? []),
      ].filter(Boolean).join(' ').toLocaleLowerCase('zh-CN');
      if (!searchable.includes(keyword)) return false;
    }
    return true;
  });

  return filtered.sort((a, b) => {
    if (filters.sort === 'title') return a.title.localeCompare(b.title, 'zh-CN');
    if (filters.sort === 'created-desc') {
      return b.createdAt.localeCompare(a.createdAt) || b.examinedAt.localeCompare(a.examinedAt);
    }
    const dateCompare = a.examinedAt.slice(0, 10).localeCompare(b.examinedAt.slice(0, 10));
    if (dateCompare !== 0) return filters.sort === 'examined-asc' ? dateCompare : -dateCompare;
    return b.createdAt.localeCompare(a.createdAt);
  });
}

export function countImagingCategories(assets: ClinicalAsset[]): Record<string, number> {
  const activeAssets = assets.filter((asset) => !asset.deletedAt);
  const counts: Record<string, number> = { ALL: activeAssets.length };
  for (const group of ASSET_FILTER_TABS) {
    if (group.id !== 'ALL') counts[group.id] = 0;
  }
  for (const asset of activeAssets) {
    const groupId = getAssetCategoryGroupId(asset);
    counts[groupId] = (counts[groupId] ?? 0) + 1;
  }
  return counts;
}
