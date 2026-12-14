import { describe, expect, it } from 'vitest';
import type { ClinicalAsset, Patient } from '@/domain/types';
import {
  countImagingCategories, DEFAULT_IMAGING_FILTERS, filterImagingAssets, getAssetMediaKind,
} from './imagingGalleryService';

function asset(id: string, patch: Partial<ClinicalAsset> = {}): ClinicalAsset {
  return {
    id, tenantId: 't', clinicId: 'c', createdAt: `2026-12-${id.slice(-2).padStart(2, '0')}T08:00:00.000Z`,
    updatedAt: '', syncVersion: 1, category: 'PANORAMIC', title: `影像${id}`,
    examinedAt: '2026-12-10', status: 'READY', fileName: `${id}.jpg`, mimeType: 'image/jpeg',
    size: 1024, sha256: id, ...patch,
  };
}

const patient = { id: 'p1', name: '张三', chartNo: 'MZ001' } as Patient;
const patientMap = new Map([[patient.id, patient]]);

describe('imaging gallery filters', () => {
  it('将旧口内、口外和附件分类归入现有筛选页签', () => {
    expect(filterImagingAssets([
      asset('1', { category: 'INTRAORAL_PHOTO' }),
      asset('2', { category: 'INTRAORAL_CAMERA' }),
    ], { ...DEFAULT_IMAGING_FILTERS, category: 'INTRAORAL_CAMERA' })).toHaveLength(2);

    expect(filterImagingAssets([
      asset('3', { category: 'EXTRAORAL_PHOTO' }),
      asset('4', { category: 'REPORT_ATTACHMENT' }),
      asset('5', { category: 'OTHER' }),
    ], { ...DEFAULT_IMAGING_FILTERS, category: 'OTHER' })).toHaveLength(3);
  });

  it('支持患者、待关联、姓名、病历号、牙位与备注组合搜索，并排除已移除资料', () => {
    const rows = [
      asset('1', { patientId: 'p1', title: '根尖片', toothCodes: ['16'] }),
      asset('2', { patientId: 'p1', title: '全景片', note: '复诊对照' }),
      asset('3', { title: '待关联口内照', category: 'INTRAORAL_CAMERA' }),
      asset('4', { patientId: 'p1', deletedAt: '2026-12-14' }),
    ];

    expect(filterImagingAssets(rows, DEFAULT_IMAGING_FILTERS, patientMap)).toHaveLength(3);
    expect(filterImagingAssets(rows, { ...DEFAULT_IMAGING_FILTERS, patientId: 'p1' }, patientMap)).toHaveLength(2);
    expect(filterImagingAssets(rows, { ...DEFAULT_IMAGING_FILTERS, patientId: 'UNMATCHED' }, patientMap).map((item) => item.id)).toEqual(['3']);
    expect(filterImagingAssets(rows, { ...DEFAULT_IMAGING_FILTERS, keyword: 'mz001' }, patientMap)).toHaveLength(2);
    expect(filterImagingAssets(rows, { ...DEFAULT_IMAGING_FILTERS, keyword: '16' }, patientMap).map((item) => item.id)).toEqual(['1']);
    expect(filterImagingAssets(rows, { ...DEFAULT_IMAGING_FILTERS, keyword: '复诊' }, patientMap).map((item) => item.id)).toEqual(['2']);
    expect(filterImagingAssets(rows, { ...DEFAULT_IMAGING_FILTERS, keyword: '李四' }, patientMap)).toHaveLength(0);
  });

  it('按检查日期范围过滤，同日按导入时间倒序，并支持最早日期排序', () => {
    const rows = [
      asset('1', { examinedAt: '2026-12-01', createdAt: '2026-12-01T08:00:00Z' }),
      asset('2', { examinedAt: '2026-12-10', createdAt: '2026-12-10T08:00:00Z' }),
      asset('3', { examinedAt: '2026-12-10', createdAt: '2026-12-11T08:00:00Z' }),
      asset('4', { examinedAt: '2026-12-20' }),
    ];

    const latest = filterImagingAssets(rows, DEFAULT_IMAGING_FILTERS);
    expect(latest.map((item) => item.id)).toEqual(['4', '3', '2', '1']);

    const earliest = filterImagingAssets(rows, { ...DEFAULT_IMAGING_FILTERS, sort: 'examined-asc' });
    expect(earliest.map((item) => item.id)).toEqual(['1', '3', '2', '4']);

    const range = filterImagingAssets(rows, { ...DEFAULT_IMAGING_FILTERS, dateFrom: '2026-12-10', dateTo: '2026-12-10' });
    expect(range.map((item) => item.id)).toEqual(['3', '2']);
  });

  it('分类数量基于未移除的真实资料，媒体类型按文件与格式共同判断', () => {
    const rows = [
      asset('1'), asset('2', { category: 'PERIAPICAL' }),
      asset('3', { category: 'INTRAORAL_PHOTO' }),
      asset('4', { deletedAt: '2026-12-14' }),
    ];
    const counts = countImagingCategories(rows);
    expect(counts.ALL).toBe(3);
    expect(counts.PANORAMIC).toBe(1);
    expect(counts.PERIAPICAL).toBe(1);
    expect(counts.INTRAORAL_CAMERA).toBe(1);

    expect(getAssetMediaKind(asset('5', { mimeType: 'image/png' }))).toBe('image');
    expect(getAssetMediaKind(asset('6', { fileName: 'scan.stl', mimeType: 'application/octet-stream' }))).toBe('model');
    expect(getAssetMediaKind(asset('7', { fileName: 'report.pdf', mimeType: 'application/octet-stream' }))).toBe('pdf');
    expect(getAssetMediaKind(asset('8', { category: 'CBCT', fileName: 'volume.zip', mimeType: 'application/zip' }))).toBe('dicom');
    expect(getAssetMediaKind(asset('9', { fileName: 'model.dcm', category: 'OTHER' }))).toBe('dicom');
  });
});
