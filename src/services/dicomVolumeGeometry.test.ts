import { describe, expect, it } from 'vitest';
import type { DicomSlice } from './scanArchiveService';
import { buildDicomVolumeGeometry, getDicomMetadataModules } from './dicomVolumeGeometry';

const ORIENTATION = [1, 0, 0, 0, 1, 0];
const PIXEL_SPACING: [number, number] = [0.3, 0.4];
const FRAME_OF_REFERENCE_UID = '1.2.826.0.1.3680043.10.999.1';

function syntheticSlice(z: number, patch: Partial<DicomSlice> = {}): DicomSlice {
  return {
    path: `synthetic/${z}.dcm`,
    name: `synthetic-${z}.dcm`,
    size: 0,
    seriesUid: '1.2.826.0.1.3680043.10.999.2',
    seriesNumber: 1,
    instanceNumber: 1,
    frameCount: 1,
    rows: 8,
    columns: 8,
    frameOfReferenceUid: FRAME_OF_REFERENCE_UID,
    imageOrientationPatient: [...ORIENTATION],
    imagePositionPatient: [10, 20, z],
    pixelSpacing: [...PIXEL_SPACING],
    ...patch,
  };
}

describe('buildDicomVolumeGeometry', () => {
  it('按位置排序三层标准轴位影像，并返回正确的体积几何', () => {
    const input = [syntheticSlice(1), syntheticSlice(0.5), syntheticSlice(0)];

    const geometry = buildDicomVolumeGeometry(input);

    expect(geometry.dimensions).toEqual([8, 8, 3]);
    expect(geometry.spacing).toEqual([0.4, 0.3, 0.5]);
    expect(geometry.origin).toEqual([10, 20, 0]);
    expect(geometry.direction).toEqual([1, 0, 0, 0, 1, 0, 0, 0, 1]);
    expect(geometry.normal).toEqual([0, 0, 1]);
    expect(geometry.frameOfReferenceUid).toBe(FRAME_OF_REFERENCE_UID);
    expect(geometry.slices.map((slice) => slice.imagePositionPatient?.[2])).toEqual([0, 0.5, 1]);
    expect(geometry.slices.map((slice) => slice.name)).toEqual([
      'synthetic-0.dcm',
      'synthetic-0.5.dcm',
      'synthetic-1.dcm',
    ]);
  });

  it('拒绝重复位置的层面', () => {
    const input = [syntheticSlice(0), syntheticSlice(0), syntheticSlice(0.5)];

    expect(() => buildDicomVolumeGeometry(input)).toThrow('重复位置');
  });

  it('拒绝存在缺层或明显不等间距的序列', () => {
    const missingSlice = [syntheticSlice(0), syntheticSlice(0.5), syntheticSlice(1.5)];
    const irregularSpacing = [syntheticSlice(0), syntheticSlice(0.5), syntheticSlice(0.75)];

    expect(() => buildDicomVolumeGeometry(missingSlice)).toThrow('缺层或明显不等间距');
    expect(() => buildDicomVolumeGeometry(irregularSpacing)).toThrow('缺层或明显不等间距');
  });

  it('拒绝每层间距轻微递增造成的累计位置漂移', () => {
    const input = Array.from({ length: 20 }, (_, index) => (
      syntheticSlice(index * 0.5 + index * index * 0.004)
    ));

    expect(() => buildDicomVolumeGeometry(input)).toThrow('累计');
  });

  it('非轴位采集安全回退逐层模式，不冒用轴位三平面方向', () => {
    const coronalOrientation = [1, 0, 0, 0, 0, -1];
    const input = [0, 0.5, 1].map((z) => syntheticSlice(z, {
      imageOrientationPatient: coronalOrientation,
    }));

    expect(() => buildDicomVolumeGeometry(input)).toThrow('仅标准轴位');
  });

  it('拒绝方向不一致的层面', () => {
    const input = [
      syntheticSlice(0),
      syntheticSlice(0.5, { imageOrientationPatient: [0, 1, 0, 1, 0, 0] }),
      syntheticSlice(1),
    ];

    expect(() => buildDicomVolumeGeometry(input)).toThrow('不同方向');
  });

  it('拒绝行列尺寸不一致的层面', () => {
    const input = [
      syntheticSlice(0),
      syntheticSlice(0.5, { rows: 9 }),
      syntheticSlice(1),
    ];

    expect(() => buildDicomVolumeGeometry(input)).toThrow('各层尺寸不一致');
  });
});

describe('getDicomMetadataModules', () => {
  it('提供 IMAGE_PLANE、IMAGE_PIXEL 和 generalSeries 的关键字段', () => {
    const slice = syntheticSlice(0, {
      sliceThickness: 0.6,
      spacingBetweenSlices: 0.5,
      samplesPerPixel: 1,
      photometricInterpretation: 'MONOCHROME2',
      bitsAllocated: 16,
      bitsStored: 12,
      highBit: 11,
      pixelRepresentation: 0,
      modality: 'CT',
      studyUid: '1.2.826.0.1.3680043.10.999.3',
      seriesDescription: 'Synthetic axial QA',
      seriesNumber: 7,
    });

    const modules = getDicomMetadataModules(slice);

    expect(modules.imagePlaneModule).toMatchObject({
      frameOfReferenceUID: FRAME_OF_REFERENCE_UID,
      rows: 8,
      columns: 8,
      imageOrientationPatient: ORIENTATION,
      rowCosines: [1, 0, 0],
      columnCosines: [0, 1, 0],
      imagePositionPatient: [10, 20, 0],
      sliceThickness: 0.6,
      spacingBetweenSlices: 0.5,
      pixelSpacing: [0.3, 0.4],
      rowPixelSpacing: 0.3,
      columnPixelSpacing: 0.4,
      usingDefaultValues: false,
    });
    expect(modules.imagePixelModule).toMatchObject({
      samplesPerPixel: 1,
      photometricInterpretation: 'MONOCHROME2',
      rows: 8,
      columns: 8,
      bitsAllocated: 16,
      bitsStored: 12,
      highBit: 11,
      pixelRepresentation: 0,
    });
    expect(modules.generalSeriesModule).toMatchObject({
      modality: 'CT',
      seriesInstanceUID: slice.seriesUid,
      seriesDescription: 'Synthetic axial QA',
      seriesNumber: 7,
      studyInstanceUID: slice.studyUid,
    });
  });
});
