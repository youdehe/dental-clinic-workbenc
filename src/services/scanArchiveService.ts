import * as dicomParser from 'dicom-parser';
import { unzip, zip } from 'fflate';
import type { ClinicalAsset } from '@/domain/types';
import { getAssetBlob } from '@/services/assetService';

export type ScanViewerKind = 'dicom' | 'model' | 'unsupported';

export interface ArchiveEntry {
  path: string;
  name: string;
  bytes: Uint8Array;
  size: number;
}

export interface DicomSlice extends ArchiveEntry {
  seriesUid: string;
  seriesNumber: number;
  instanceNumber: number;
  frameCount: number;
  modality?: string;
  studyUid?: string;
  patientName?: string;
  rows?: number;
  columns?: number;
}

export interface DicomSeries {
  uid: string;
  number: number;
  description: string;
  modality: string;
  slices: DicomSlice[];
  frameCount: number;
}

export interface ModelFile {
  path: string;
  name: string;
  bytes: Uint8Array;
  format: 'stl' | 'ply' | 'obj' | 'glb' | 'gltf';
}

const DICOM_EXTENSION = /\.(dcm|dicom|ima)$/i;
const MODEL_EXTENSION = /\.(stl|ply|obj|glb|gltf)$/i;
const IGNORED_ARCHIVE_PATH = /(^|\/)(__MACOSX|\.git|\.DS_Store|Thumbs\.db)(\/|$)/i;
const MAX_ARCHIVE_ENTRIES = 5000;

export function getScanViewerKind(asset: ClinicalAsset): ScanViewerKind {
  const name = asset.fileName.toLowerCase();
  if (/\.(stl|ply|obj|glb|gltf)$/i.test(name)) return 'model';
  if (DICOM_EXTENSION.test(name)) return 'dicom';
  if (name.endsWith('.zip')) {
    if (asset.category === 'SCAN' || asset.category === 'ORTHODONTIC' || asset.category === 'LAB_WORK') return 'model';
    if (asset.category === 'CBCT') return 'dicom';
  }
  return 'unsupported';
}

export function isDicomFileName(name: string): boolean {
  return DICOM_EXTENSION.test(name) || (!/\.[a-z0-9]{1,8}$/i.test(name) && !IGNORED_ARCHIVE_PATH.test(name));
}

export function getModelFormat(name: string): ModelFile['format'] | undefined {
  const match = name.toLowerCase().match(/\.(stl|ply|obj|glb|gltf)$/);
  return match?.[1] as ModelFile['format'] | undefined;
}

export async function unzipArchive(bytes: Uint8Array): Promise<ArchiveEntry[]> {
  const files = await new Promise<Record<string, Uint8Array>>((resolve, reject) => {
    unzip(bytes, (error, data) => error ? reject(error) : resolve(data));
  });
  const entries = Object.entries(files)
    .filter(([path]) => !path.endsWith('/') && !IGNORED_ARCHIVE_PATH.test(path))
    .map(([path, data]) => ({ path, name: path.split('/').pop() || path, bytes: data, size: data.byteLength }));
  if (entries.length > MAX_ARCHIVE_ENTRIES) throw new Error(`压缩包内文件超过 ${MAX_ARCHIVE_ENTRIES} 个，请拆分为较小的序列后重试`);
  return entries;
}

export async function readAssetArchiveEntries(asset: ClinicalAsset): Promise<ArchiveEntry[]> {
  const blob = await getAssetBlob(asset);
  if (!blob) throw new Error('原始文件不存在，请从备份恢复后重试');
  const bytes = new Uint8Array(await blob.arrayBuffer());
  if (asset.fileName.toLowerCase().endsWith('.zip')) return unzipArchive(bytes);
  return [{ path: asset.fileName, name: asset.fileName, bytes, size: bytes.byteLength }];
}

function cleanDicomText(value?: string): string | undefined {
  return value?.replace(/[\u0000]+$/g, '').trim() || undefined;
}

export function parseDicomSlice(entry: ArchiveEntry): DicomSlice | undefined {
  try {
    if (entry.bytes.byteLength < 132) return undefined;
    // Part 10 文件应有 DICM 前缀；部分设备生成无前缀裸数据，仅在能读取关键标签时接受。
    const hasPart10Prefix = String.fromCharCode(...entry.bytes.slice(128, 132)) === 'DICM';
    const dataSet = dicomParser.parseDicom(entry.bytes, { untilTag: 'x7fe00010' });
    const seriesUid = cleanDicomText(dataSet.string('x0020000e'));
    const studyUid = cleanDicomText(dataSet.string('x0020000d'));
    const rows = dataSet.uint16('x00280010');
    const columns = dataSet.uint16('x00280011');
    if (!seriesUid || !rows || !columns) return undefined;
    const modality = cleanDicomText(dataSet.string('x00080060'));
    if (!hasPart10Prefix && modality && !['CT', 'CBCT', 'DX', 'CR', 'MG', 'PT', 'MR'].includes(modality)) return undefined;
    return {
      ...entry,
      seriesUid,
      seriesNumber: dataSet.intString('x00200011') ?? 0,
      instanceNumber: dataSet.intString('x00200013') ?? 0,
      frameCount: dataSet.intString('x00280008') ?? 1,
      modality,
      studyUid,
      patientName: cleanDicomText(dataSet.string('x00100010')),
      rows,
      columns,
    };
  } catch {
    return undefined;
  }
}

function compareSlices(a: DicomSlice, b: DicomSlice): number {
  return a.seriesNumber - b.seriesNumber
    || a.instanceNumber - b.instanceNumber
    || a.path.localeCompare(b.path, 'zh-CN', { numeric: true });
}

export function groupDicomSeries(slices: DicomSlice[]): DicomSeries[] {
  const groups = new Map<string, DicomSlice[]>();
  for (const slice of slices) {
    const list = groups.get(slice.seriesUid) ?? [];
    list.push(slice);
    groups.set(slice.seriesUid, list);
  }
  return Array.from(groups.entries()).map(([uid, rows]) => {
    const sorted = [...rows].sort(compareSlices);
    const first = sorted[0];
    return {
      uid,
      number: first.seriesNumber,
      description: first.modality ? `${first.modality} · 序列 ${first.seriesNumber || '—'}` : `序列 ${first.seriesNumber || '—'}`,
      modality: first.modality ?? 'DICOM',
      slices: sorted,
      frameCount: sorted.reduce((sum, item) => sum + item.frameCount, 0),
    };
  }).sort((a, b) => a.number - b.number);
}

export async function readDicomSeries(asset: ClinicalAsset): Promise<{ series: DicomSeries[]; ignored: number }> {
  const entries = await readAssetArchiveEntries(asset);
  const candidates = entries.filter((entry) => isDicomFileName(entry.name) || asset.fileName.toLowerCase().endsWith('.dcm'));
  const slices: DicomSlice[] = [];
  for (const entry of candidates) {
    const parsed = parseDicomSlice(entry);
    if (parsed) slices.push(parsed);
  }
  if (!slices.length) {
    throw new Error('未识别到标准 DICOM 图像序列。厂商私有 DCM、原厂工程文件或压缩目录可能需要先在原厂软件中导出为标准 DICOM。');
  }
  return { series: groupDicomSeries(slices), ignored: entries.length - slices.length };
}

export async function readModelFiles(asset: ClinicalAsset): Promise<ModelFile[]> {
  const entries = await readAssetArchiveEntries(asset);
  const models = entries.flatMap((entry) => {
    const format = getModelFormat(entry.name);
    return format ? [{ path: entry.path, name: entry.name, bytes: entry.bytes, format }] : [];
  });
  if (!models.length) throw new Error('压缩包内未找到 STL / PLY / OBJ / GLB / glTF 模型文件');
  return models.sort((a, b) => a.path.localeCompare(b.path, 'zh-CN', { numeric: true }));
}

function normalizeArchivePath(path: string): string {
  return path.replace(/\\/g, '/').replace(/^\/+/, '').split('/').filter((part) => part && part !== '.' && part !== '..').join('/');
}

export function isLikelyDicomFile(file: File): boolean {
  return DICOM_EXTENSION.test(file.name) || file.type === 'application/dicom';
}

/** 多层 DICOM 作为一个序列归档，避免上传时产生数百条重复临床资料。 */
export async function packageDicomFiles(files: File[]): Promise<File[]> {
  const dicomFiles = files.filter(isLikelyDicomFile);
  if (dicomFiles.length <= 1 || dicomFiles.length === files.length && files.length <= 1) return files;
  const others = files.filter((file) => !isLikelyDicomFile(file));
  const archive: Record<string, Uint8Array> = {};
  const used = new Set<string>();
  for (const file of dicomFiles) {
    let path = normalizeArchivePath(file.webkitRelativePath || file.name) || file.name;
    const base = path;
    let suffix = 2;
    while (used.has(path)) path = base.replace(/(\.[^.]+)?$/, `-${suffix++}$1`);
    used.add(path);
    archive[path] = new Uint8Array(await file.arrayBuffer());
  }
  const zipped = await new Promise<Uint8Array>((resolve, reject) => {
    zip(archive, { level: 0 }, (error, data) => error ? reject(error) : resolve(data));
  });
  const now = new Date();
  const stamp = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}${String(now.getDate()).padStart(2, '0')}`;
  return [
    ...others,
    new File([zipped.slice().buffer as ArrayBuffer], `CBCT-DICOM-${stamp}-${dicomFiles.length}层.zip`, { type: 'application/zip' }),
  ];
}
