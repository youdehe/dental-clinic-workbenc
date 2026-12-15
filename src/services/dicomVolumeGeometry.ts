import type { DicomSlice } from '@/services/scanArchiveService';

export interface DicomVolumeGeometry {
  slices: DicomSlice[];
  dimensions: [number, number, number];
  spacing: [number, number, number];
  origin: [number, number, number];
  direction: number[];
  normal: [number, number, number];
  frameOfReferenceUid?: string;
}

function subtract(a: number[], b: number[]): [number, number, number] {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

function dot(a: number[], b: number[]): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function cross(a: number[], b: number[]): [number, number, number] {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}

function closeArray(a: number[], b: number[], tolerance = 0.002): boolean {
  return a.length === b.length && a.every((value, index) => Math.abs(value - b[index]) <= tolerance);
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

/**
 * Cornerstone 体积使用统一间距和方向。不能把定位信息不完整、倾斜变化或缺层的序列
 * 直接塞进去，否则 MPR 会显示位置错误的切面；此类序列继续使用原 STACK 模式。
 */
export function buildDicomVolumeGeometry(input: DicomSlice[]): DicomVolumeGeometry {
  if (input.length < 2) throw new Error('至少需要两个连续层面才能建立多平面体积');
  const first = input[0];
  if (!first.columns || !first.rows) throw new Error('缺少影像行列尺寸');
  if (input.some((slice) => slice.columns !== first.columns || slice.rows !== first.rows)) {
    throw new Error('序列中各层尺寸不一致，无法进行标准多平面重建');
  }
  if (input.some((slice) => (slice.frameCount || 1) > 1)) {
    throw new Error('多帧序列暂不支持多平面重建，请使用逐层模式');
  }
  if (!first.imageOrientationPatient || first.imageOrientationPatient.length !== 6) {
    throw new Error('缺少图像方向标签');
  }
  if (!first.imagePositionPatient || first.imagePositionPatient.length !== 3) {
    throw new Error('缺少图像位置标签');
  }
  if (!first.pixelSpacing?.every((value) => Number.isFinite(value) && value > 0)) {
    throw new Error('缺少有效的像素间距');
  }

  const orientation = first.imageOrientationPatient;
  const rowCosines = orientation.slice(0, 3);
  const columnCosines = orientation.slice(3, 6);
  const normal = cross(rowCosines, columnCosines);
  const normalLength = Math.hypot(...normal);
  if (normalLength < 0.9) throw new Error('图像方向标签无效');
  // 当前三平面相机按患者轴位/冠状/矢状预设建立，层号也沿体积 I/J/K 轴换算。
  // 对非轴位采集直接回退 STACK，避免把其他采集方向误标成 AXIAL/CORONAL/SAGITTAL。
  const isStandardAxial = Math.abs(rowCosines[0]) > 0.95
    && Math.abs(columnCosines[1]) > 0.95
    && Math.abs(normal[2]) / normalLength > 0.95;
  if (!isStandardAxial) {
    throw new Error('当前仅标准轴位采集支持多平面重建，冠状、矢状或斜位序列请使用逐层浏览');
  }
  const unitNormal = normal.map((value) => value / normalLength) as [number, number, number];
  const frameUids = new Set(input.map((slice) => slice.frameOfReferenceUid).filter(Boolean));
  if (frameUids.size > 1) throw new Error('序列包含不同坐标系，不能合并为同一体积');

  for (const slice of input) {
    if (!slice.imageOrientationPatient || !closeArray(slice.imageOrientationPatient, orientation)) {
      throw new Error('序列中存在不同方向的层面，暂不支持倾斜变化的体积重建');
    }
    if (!slice.imagePositionPatient || slice.imagePositionPatient.length !== 3 || !slice.imagePositionPatient.every(Number.isFinite)) {
      throw new Error('序列中存在不完整的图像位置');
    }
    if (!closeArray(slice.pixelSpacing ?? [], first.pixelSpacing, 0.0001)) {
      throw new Error('序列中像素间距不一致');
    }
  }

  const firstPosition = first.imagePositionPatient;
  const positioned = input.map((slice) => ({
    slice,
    position: slice.imagePositionPatient!,
    distance: dot(subtract(slice.imagePositionPatient!, firstPosition), unitNormal),
  })).sort((a, b) => a.distance - b.distance);

  const gaps = positioned.slice(1).map((item, index) => item.distance - positioned[index].distance);
  if (gaps.some((gap) => gap <= 0.0001)) throw new Error('序列中存在重复位置的层面');
  const spacing = median(gaps);
  if (!Number.isFinite(spacing) || spacing <= 0.01) throw new Error('无法计算有效的层间距');
  const irregular = gaps.find((gap) => Math.abs(gap - spacing) > Math.max(0.05, spacing * 0.08));
  // 仅检查相邻间隔会漏掉每层轻微递增/递减的序列；累计误差同样会让末端 MPR 错位。
  const cumulativeTolerance = Math.max(0.1, spacing * 0.1);
  const drifted = positioned.some((item, index) => (
    Math.abs(item.distance - positioned[0].distance - index * spacing) > cumulativeTolerance
  ));
  if (irregular !== undefined || drifted) {
    throw new Error('序列存在缺层或明显不等间距，或累计位置漂移，无法保证多平面位置准确');
  }

  return {
    slices: positioned.map((item) => item.slice),
    dimensions: [first.columns, first.rows, input.length],
    spacing: [first.pixelSpacing[1], first.pixelSpacing[0], spacing],
    origin: [...positioned[0].position] as [number, number, number],
    direction: [...rowCosines, ...columnCosines, ...unitNormal],
    normal: unitNormal,
    frameOfReferenceUid: first.frameOfReferenceUid,
  };
}

const PATIENT_DIRECTION_LABELS: Array<[number, string, string]> = [
  [0, 'L', 'R'],
  [1, 'P', 'A'],
  [2, 'S', 'I'],
];

export function getPatientDirectionLabel(vector: number[]): string {
  let axis = 0;
  for (let index = 1; index < 3; index += 1) {
    if (Math.abs(vector[index]) > Math.abs(vector[axis])) axis = index;
  }
  const value = vector[axis];
  if (Math.abs(value) < 0.35) return '';
  const [, positive, negative] = PATIENT_DIRECTION_LABELS[axis];
  return value >= 0 ? positive : negative;
}

export function getDicomMetadataModules(slice: DicomSlice) {
  const orientation = slice.imageOrientationPatient!;
  const rowCosines = orientation.slice(0, 3);
  const columnCosines = orientation.slice(3, 6);
  return {
    imagePlaneModule: {
      frameOfReferenceUID: slice.frameOfReferenceUid,
      rows: slice.rows,
      columns: slice.columns,
      imageOrientationPatient: orientation,
      rowCosines,
      columnCosines,
      imagePositionPatient: slice.imagePositionPatient,
      sliceThickness: slice.sliceThickness,
      spacingBetweenSlices: slice.spacingBetweenSlices,
      pixelSpacing: slice.pixelSpacing,
      rowPixelSpacing: slice.pixelSpacing?.[0],
      columnPixelSpacing: slice.pixelSpacing?.[1],
      usingDefaultValues: false,
    },
    imagePixelModule: {
      samplesPerPixel: slice.samplesPerPixel ?? 1,
      photometricInterpretation: slice.photometricInterpretation ?? 'MONOCHROME2',
      rows: slice.rows,
      columns: slice.columns,
      bitsAllocated: slice.bitsAllocated ?? 16,
      bitsStored: slice.bitsStored ?? slice.bitsAllocated ?? 16,
      highBit: slice.highBit ?? (slice.bitsStored ?? 16) - 1,
      pixelRepresentation: slice.pixelRepresentation ?? 0,
    },
    generalSeriesModule: {
      modality: slice.modality,
      seriesInstanceUID: slice.seriesUid,
      seriesDescription: slice.seriesDescription,
      seriesNumber: slice.seriesNumber,
      studyInstanceUID: slice.studyUid,
    },
    generalImageModule: {
      instanceNumber: slice.instanceNumber,
    },
    voiLutModule: {
      windowCenter: slice.windowCenter,
      windowWidth: slice.windowWidth,
    },
    modalityLutModule: {
      rescaleIntercept: slice.rescaleIntercept,
      rescaleSlope: slice.rescaleSlope,
      rescaleType: 'HU',
    },
  };
}
