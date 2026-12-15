import * as dicomParser from 'dicom-parser';
import { unzip, zip } from 'fflate';
import { BlobReader, Uint8ArrayWriter, ZipReader, type FileEntry } from '@zip.js/zip.js';
import type { ClinicalAsset } from '@/domain/types';
import { getAssetBlob } from '@/services/assetService';

export type ScanViewerKind = 'dicom' | 'model' | 'unsupported';

export interface ArchiveEntry {
  path: string;
  name: string;
  bytes: Uint8Array;
  size: number;
}

export interface DicomSlice extends Omit<ArchiveEntry, 'bytes'> {
  /** 小文件扫描时可保留字节；大型 ZIP 只保留条目，查看时按需解压。 */
  bytes?: Uint8Array;
  seriesUid: string;
  seriesNumber: number;
  instanceNumber: number;
  frameCount: number;
  modality?: string;
  studyUid?: string;
  studyDate?: string;
  studyTime?: string;
  seriesDescription?: string;
  patientName?: string;
  rows?: number;
  columns?: number;
  frameOfReferenceUid?: string;
  imageOrientationPatient?: number[];
  imagePositionPatient?: number[];
  pixelSpacing?: [number, number];
  sliceThickness?: number;
  spacingBetweenSlices?: number;
  samplesPerPixel?: number;
  photometricInterpretation?: string;
  bitsAllocated?: number;
  bitsStored?: number;
  highBit?: number;
  pixelRepresentation?: number;
  rescaleIntercept?: number;
  rescaleSlope?: number;
  windowCenter?: number;
  windowWidth?: number;
}

export interface DicomSeries {
  uid: string;
  number: number;
  description: string;
  modality: string;
  slices: DicomSlice[];
  frameCount: number;
}

export interface DicomSeriesArchive {
  series: DicomSeries[];
  ignored: number;
  readSlice: (slice: DicomSlice) => Promise<Uint8Array>;
  close: () => Promise<void>;
}

export interface ModelFile {
  path: string;
  name: string;
  bytes: Uint8Array;
  format: 'stl' | 'ply' | 'obj' | 'glb' | 'gltf';
}

const DICOM_EXTENSION = /\.(dcm|dicom|ima)$/i;
const MODEL_EXTENSION = /\.(stl|ply|obj|glb|gltf)$/i;
const VENDOR_SCAN_SEGMENT_EXTENSION = /\.beb$/i;
const VENDOR_SCAN_PROJECT_EXTENSION = /\.(inproject|dentalproject)$/i;
const VENDOR_SCAN_HINT_FILES = /(^|\/)(dentalscan\.pro|design_project\.dpro|order\.extraData)$/i;
const VENDOR_SCAN_PREVIEW_EXTENSION = /\.(png|jpe?g|webp)$/i;
const IGNORED_ARCHIVE_PATH = /(^|\/)(__MACOSX|\.git|\.DS_Store|Thumbs\.db)(\/|$)/i;
const MAX_ARCHIVE_ENTRIES = 5000;
const KEEP_DECODED_ARCHIVE_BYTES = 64 * 1024 * 1024;
const MAX_DETECTION_SAMPLES = 12;
const MAX_DETECTION_ENTRY_BYTES = 64 * 1024 * 1024;

export function getScanViewerKind(asset: ClinicalAsset): ScanViewerKind {
  const name = asset.fileName.toLowerCase();
  if (/\.(stl|ply|obj|glb|gltf|beb)$/i.test(name)) return 'model';
  // 无扩展名可能是设备导出的单个 DICOM；完整索引会再次校验标签，避免把普通二进制误判。
  if (DICOM_EXTENSION.test(name) || (asset.category === 'CBCT' && isDicomFileName(name))) return 'dicom';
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

export function parseDicomSlice(entry: Pick<ArchiveEntry, 'path' | 'name' | 'bytes' | 'size'>): DicomSlice | undefined {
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
    const numberValues = (tag: string, count: number): number[] | undefined => {
      const value = dataSet.string(tag);
      if (!value) return undefined;
      const values = value.split('\\').map((part) => Number(part.trim()));
      return values.length === count && values.every(Number.isFinite) ? values : undefined;
    };
    const pixelSpacing = numberValues('x00280030', 2);
    const firstWindowCenter = dataSet.floatString('x00281050');
    const firstWindowWidth = dataSet.floatString('x00281051');
    return {
      ...entry,
      seriesUid,
      seriesNumber: dataSet.intString('x00200011') ?? 0,
      instanceNumber: dataSet.intString('x00200013') ?? 0,
      frameCount: dataSet.intString('x00280008') ?? 1,
      modality,
      studyUid,
      studyDate: cleanDicomText(dataSet.string('x00080020')),
      studyTime: cleanDicomText(dataSet.string('x00080030')),
      seriesDescription: cleanDicomText(dataSet.string('x0008103e')),
      patientName: cleanDicomText(dataSet.string('x00100010')),
      rows,
      columns,
      frameOfReferenceUid: cleanDicomText(dataSet.string('x00200052')),
      imageOrientationPatient: numberValues('x00200037', 6),
      imagePositionPatient: numberValues('x00200032', 3),
      pixelSpacing: pixelSpacing as [number, number] | undefined,
      sliceThickness: dataSet.floatString('x00180050'),
      spacingBetweenSlices: dataSet.floatString('x00180088'),
      samplesPerPixel: dataSet.uint16('x00280002'),
      photometricInterpretation: cleanDicomText(dataSet.string('x00280004')),
      bitsAllocated: dataSet.uint16('x00280100'),
      bitsStored: dataSet.uint16('x00280101'),
      highBit: dataSet.uint16('x00280102'),
      pixelRepresentation: dataSet.uint16('x00280103'),
      rescaleIntercept: dataSet.floatString('x00281052'),
      rescaleSlope: dataSet.floatString('x00281053'),
      windowCenter: firstWindowCenter,
      windowWidth: firstWindowWidth,
    };
  } catch {
    return undefined;
  }
}

export interface DicomSelectionDetection {
  isDicom: boolean;
  candidateCount: number;
  modality?: string;
}

/**
 * 选择文件后、正式导入前识别标准 DICOM。ZIP 只读取少量样本，避免为了分类解压整个大包。
 * 普通 STL/PDF/图片 ZIP 不会仅因扩展名是 .zip 被判定为 CT。
 */
export async function detectDicomSelection(files: File[]): Promise<DicomSelectionDetection> {
  const candidates = files.filter((file) => file.name.toLowerCase().endsWith('.zip') || isDicomFileName(file.name));
  let candidateCount = 0;
  for (const file of candidates) {
    if (!file.name.toLowerCase().endsWith('.zip')) {
      candidateCount += 1;
      const bytes = new Uint8Array(await file.slice(0, 4 * 1024 * 1024).arrayBuffer());
      const parsed = parseDicomSlice({ path: file.name, name: file.name, bytes, size: file.size });
      if (parsed) return { isDicom: true, candidateCount, modality: parsed.modality };
      continue;
    }

    let reader: ZipReader<Blob> | undefined;
    try {
      reader = new ZipReader(new BlobReader(file));
      const entries = await reader.getEntries();
      const dicomEntries = entries.filter((entry): entry is FileEntry => (
        !entry.directory
        && !IGNORED_ARCHIVE_PATH.test(entry.filename)
        && isDicomFileName(entry.filename)
      ));
      candidateCount += dicomEntries.length;
      const sampleCount = Math.min(MAX_DETECTION_SAMPLES, dicomEntries.length);
      for (let index = 0; index < sampleCount; index += 1) {
        const entry = dicomEntries.length <= MAX_DETECTION_SAMPLES
          ? dicomEntries[index]
          : dicomEntries[Math.floor(index * (dicomEntries.length - 1) / Math.max(1, sampleCount - 1))];
        if (entry.uncompressedSize > MAX_DETECTION_ENTRY_BYTES) continue;
        const bytes = await entry.getData(new Uint8ArrayWriter());
        const parsed = parseDicomSlice({
          path: entry.filename,
          name: entry.filename.split('/').pop() || entry.filename,
          bytes,
          size: entry.uncompressedSize,
        });
        if (parsed) return { isDicom: true, candidateCount, modality: parsed.modality };
      }
    } finally {
      try { await reader?.close(); } catch { /* 识别失败不阻断用户手动选择分类 */ }
    }
  }
  return { isDicom: false, candidateCount };
}

function compareSlices(a: DicomSlice, b: DicomSlice): number {
  return a.seriesNumber - b.seriesNumber
    || a.instanceNumber - b.instanceNumber
    || a.path.localeCompare(b.path, 'zh-CN', { numeric: true });
}

function paddedDate(value?: string): string | undefined {
  if (!/^\d{8}$/.test(value ?? '')) return undefined;
  return `${value!.slice(0, 4)}-${value!.slice(4, 6)}-${value!.slice(6, 8)}`;
}

function seriesDescription(first: DicomSlice): string {
  if (first.seriesDescription) return first.seriesDescription;
  const folder = first.path.split('/').slice(-2, -1)[0] ?? '';
  const folderStamp = folder.match(/(20\d{2})(\d{2})(\d{2})_(\d{2})(\d{2})\d{2}/);
  const folderDate = folderStamp
    ? `${folderStamp[1]}-${folderStamp[2]}-${folderStamp[3]} ${folderStamp[4]}:${folderStamp[5]}`
    : undefined;
  const studyDate = paddedDate(first.studyDate);
  const studyTime = /^\d{6}/.test(first.studyTime ?? '') ? ` ${first.studyTime!.slice(0, 2)}:${first.studyTime!.slice(2, 4)}` : '';
  const date = folderDate || (studyDate ? `${studyDate}${studyTime}` : undefined);
  const modality = first.modality || 'DICOM';
  return date ? `${modality} · ${date} · 序列 ${first.seriesNumber || '—'}` : `${modality} · 序列 ${first.seriesNumber || '—'}`;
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
      description: seriesDescription(first),
      modality: first.modality ?? 'DICOM',
      slices: sorted,
      frameCount: sorted.reduce((sum, item) => sum + item.frameCount, 0),
    };
  }).sort((a, b) => a.number - b.number || a.slices[0].path.localeCompare(b.slices[0].path, 'zh-CN', { numeric: true }));
}

/**
 * 读取 DICOM 序列索引。大型 ZIP 不一次性解压：扫描时逐个释放字节，阅片时按 path 再次读取当前文件。
 */
export async function readDicomSeries(
  asset: ClinicalAsset,
  onProgress?: (scanned: number, total: number) => void,
): Promise<DicomSeriesArchive> {
  const blob = await getAssetBlob(asset);
  if (!blob) throw new Error('原始文件不存在，请从备份恢复后重试');
  const isZip = asset.fileName.toLowerCase().endsWith('.zip');
  const slices: DicomSlice[] = [];
  const readers = new Map<string, () => Promise<Uint8Array>>();
  let zipReader: ZipReader<Blob> | undefined;
  let closed = false;
  let allFileCount = 0;

  try {
    if (isZip) {
      zipReader = new ZipReader(new BlobReader(blob));
      const entries = await zipReader.getEntries();
      const files = entries.filter((entry): entry is FileEntry => !entry.directory && !IGNORED_ARCHIVE_PATH.test(entry.filename));
      allFileCount = files.length;
      if (allFileCount > MAX_ARCHIVE_ENTRIES) {
        throw new Error(`压缩包内文件超过 ${MAX_ARCHIVE_ENTRIES} 个，请拆分为较小的序列后重试`);
      }
      const candidates = files.filter((entry) => isDicomFileName(entry.filename));
      const keepBytes = blob.size <= KEEP_DECODED_ARCHIVE_BYTES;
      let scanned = 0;
      onProgress?.(0, candidates.length);
      for (const entry of candidates) {
        const bytes = await entry.getData(new Uint8ArrayWriter());
        const path = entry.filename;
        const parsed = parseDicomSlice({ path, name: path.split('/').pop() || path, bytes, size: entry.uncompressedSize });
        if (parsed) {
          if (!keepBytes) parsed.bytes = undefined;
          slices.push(parsed);
          readers.set(path, () => readZipEntry(entry));
        }
        scanned += 1;
        onProgress?.(scanned, candidates.length);
      }
    } else {
      const bytes = new Uint8Array(await blob.arrayBuffer());
      allFileCount = 1;
      const parsed = parseDicomSlice({ path: asset.fileName, name: asset.fileName, bytes, size: bytes.byteLength });
      if (parsed) slices.push(parsed);
    }

    if (!slices.length) {
      throw new Error('未识别到标准 DICOM 图像序列。厂商私有 DCM、原厂工程文件或压缩目录可能需要先在原厂软件中导出为标准 DICOM。');
    }

    return {
      series: groupDicomSeries(slices),
      ignored: allFileCount - slices.length,
      readSlice: async (slice) => {
        if (slice.bytes) return slice.bytes;
        if (closed) throw new Error('影像序列已关闭，请重新打开后再试');
        const read = readers.get(slice.path);
        if (!read) throw new Error('找不到该层在压缩包中的原始条目，请重新导入后再试');
        return read();
      },
      close: async () => {
        closed = true;
        readers.clear();
        try { await zipReader?.close(); } catch { /* 句柄已关闭 */ }
      },
    };
  } catch (error) {
    try { await zipReader?.close(); } catch { /* 保留原始异常 */ }
    throw error;
  }
}

async function readZipEntry(entry: FileEntry): Promise<Uint8Array> {
  return entry.getData(new Uint8ArrayWriter());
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

export interface VendorScanSegment {
  path: string;
  name: string;
  label: string;
  size: number;
}

export interface VendorScanPreview {
  name: string;
  label: string;
  bytes: Uint8Array;
}

export interface VendorScanTooth {
  number: string;
  reconstructionType?: string;
  materialName?: string;
  preparationType?: string;
  situScan: boolean;
}

export interface VendorScanProject {
  vendorLabel: string;
  projectFileName?: string;
  orderFormat?: string;
  dentalNotation?: string;
  scanObject?: string;
  patientName?: string;
  patientCode?: string;
  patientSex?: string;
  patientBirthday?: string;
  trayNo?: string;
  scannedAt?: string;
  doctorName?: string;
  hospitalName?: string;
  toothColor?: string;
  notes?: string;
  teeth: VendorScanTooth[];
  segments: VendorScanSegment[];
  previews: VendorScanPreview[];
  otherFiles: Array<{ name: string; size: number }>;
}

/** 口扫工程包成员：.beb 网格、工程描述文件与随包预览图。 */
export function isVendorScanFileName(name: string): boolean {
  return VENDOR_SCAN_SEGMENT_EXTENSION.test(name)
    || VENDOR_SCAN_PROJECT_EXTENSION.test(name)
    || VENDOR_SCAN_HINT_FILES.test(name);
}

export function getVendorScanSegmentLabel(name: string): string {
  const base = name.replace(/\.beb$/i, '');
  if (/upperjaw[^/]*-?sit/i.test(base)) return '上颌（原位）';
  if (/upperjaw/i.test(base)) return '上颌';
  if (/lowerjaw/i.test(base)) return '下颌';
  const totalJaw = base.match(/totaljaw\s*(\d+)/i);
  if (totalJaw) return `全颌模型 ${Number(totalJaw[1]) + 1}`;
  if (/totaljaw/i.test(base)) return '全颌模型';
  return base.split(/[-_]/).filter(Boolean).pop() || base;
}

function decodeXmlEntities(value: string): string {
  return value
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

function xmlBlock(xml: string, tag: string): string | undefined {
  return xml.match(new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`))?.[1];
}

function xmlValue(scope: string | undefined, tag: string): string | undefined {
  if (!scope) return undefined;
  const raw = xmlBlock(scope, tag);
  if (!raw) return undefined;
  const text = decodeXmlEntities(raw.replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
  return text || undefined;
}

export function localizedLabel(reconstructionType?: string, preparationType?: string): string | undefined {
  const dictionary: Record<string, string> = {
    AnatomicCrown: '解剖冠', Crown: '全冠', Inlay: '嵌体', Onlay: '高嵌体', Veneer: '贴面',
    Bridge: '固定桥', Abutment: '基台', Coping: '内冠', Pontic: '桥体', None: '无',
  };
  return dictionary[reconstructionType ?? ''] ?? dictionary[preparationType ?? ''];
}

/**
 * 解析口扫设备厂商的私有工程包：只读取工程描述与随包预览图，
 * .beb 网格为厂商私有二进制，不能在浏览器内还原为三角网格。
 */
export function parseVendorScanProject(entries: ArchiveEntry[]): VendorScanProject | undefined {
  const segments: VendorScanSegment[] = entries
    .filter((entry) => VENDOR_SCAN_SEGMENT_EXTENSION.test(entry.name))
    .map((entry) => ({
      path: entry.path,
      name: entry.name,
      label: getVendorScanSegmentLabel(entry.name),
      size: entry.size,
    }))
    .sort((a, b) => a.path.localeCompare(b.path, 'zh-CN', { numeric: true }));
  // 同一工程包可能同时含 inProject（订单信息）与 dentalProject（设计参数），订单信息更完整，优先读取。
  const projectEntry = entries.find((entry) => /\.inproject$/i.test(entry.name))
    ?? entries.find((entry) => VENDOR_SCAN_PROJECT_EXTENSION.test(entry.name));
  if (!segments.length && !projectEntry) return undefined;

  const projectXml = projectEntry ? new TextDecoder('utf-8').decode(projectEntry.bytes) : '';
  const patientBlock = xmlBlock(projectXml, 'Patient');
  const doctorBlock = xmlBlock(projectXml, 'Doctor');
  const hospitalBlock = xmlBlock(projectXml, 'Hospital');
  const practiceBlock = xmlBlock(projectXml, 'Practice');
  const teeth = Array.from(projectXml.matchAll(/<Tooth>([\s\S]*?)<\/Tooth>/g))
    .map((match): VendorScanTooth | undefined => {
      const number = xmlValue(match[1], 'Number');
      if (!number) return undefined;
      return {
        number,
        reconstructionType: xmlValue(match[1], 'ReconstructionType'),
        materialName: xmlValue(match[1], 'MaterialName'),
        preparationType: xmlValue(match[1], 'PreparationType'),
        situScan: /<SituScan>\s*true\s*<\/SituScan>/i.test(match[1]),
      };
    })
    .filter((item): item is VendorScanTooth => !!item);

  const previews: VendorScanPreview[] = entries
    .filter((entry) => VENDOR_SCAN_PREVIEW_EXTENSION.test(entry.name))
    .map((entry) => ({
      name: entry.name,
      label: /modelpreview/i.test(entry.name) ? '模型预览图' : entry.name.replace(/\.[^.]+$/, ''),
      bytes: entry.bytes,
    }));

  return {
    vendorLabel: '口扫工程包（.beb 私有格式）',
    projectFileName: projectEntry?.name,
    orderFormat: xmlValue(projectXml, 'OrderFormat'),
    dentalNotation: xmlValue(projectXml, 'DentalNotation'),
    scanObject: xmlValue(projectXml, 'ScanObject'),
    patientName: xmlValue(patientBlock, 'PatientName') ?? xmlValue(projectXml, 'PatientName'),
    patientCode: xmlValue(patientBlock, 'PatientCode') ?? xmlValue(patientBlock, 'PatientId'),
    patientSex: xmlValue(patientBlock, 'PatientSex'),
    patientBirthday: xmlValue(patientBlock, 'PatientAge'),
    trayNo: xmlValue(projectXml, 'TrayNo'),
    scannedAt: xmlValue(projectXml, 'DateTime'),
    doctorName: xmlValue(doctorBlock, 'DoctorName') ?? xmlValue(practiceBlock, 'PracticeName'),
    hospitalName: xmlValue(hospitalBlock, 'HospitalName'),
    toothColor: xmlValue(projectXml, 'ToothColor'),
    notes: xmlValue(projectXml, 'Notes'),
    teeth,
    segments,
    previews,
    otherFiles: entries
      .filter((entry) => !VENDOR_SCAN_SEGMENT_EXTENSION.test(entry.name)
        && !VENDOR_SCAN_PREVIEW_EXTENSION.test(entry.name)
        && entry.path !== projectEntry?.path)
      .map((entry) => ({ name: entry.name, size: entry.size })),
  };
}

export interface ModelSelectionDetection {
  isModel: boolean;
  modelCount: number;
}

/** 上传前识别任意品牌导出的通用三维模型；只读 ZIP 目录，不解压大文件。 */
export async function detectModelSelection(files: File[]): Promise<ModelSelectionDetection> {
  let modelCount = 0;
  for (const file of files) {
    if (!file.name.toLowerCase().endsWith('.zip')) {
      if (MODEL_EXTENSION.test(file.name)) modelCount += 1;
      continue;
    }
    let reader: ZipReader<Blob> | undefined;
    try {
      reader = new ZipReader(new BlobReader(file));
      const entries = await reader.getEntries();
      modelCount += entries.filter((entry) => !entry.directory
        && !IGNORED_ARCHIVE_PATH.test(entry.filename)
        && MODEL_EXTENSION.test(entry.filename)).length;
    } finally {
      try { await reader?.close(); } catch { /* 识别失败不阻断导入 */ }
    }
  }
  return { isModel: modelCount > 0, modelCount };
}

export interface VendorScanSelectionDetection {
  isVendorScan: boolean;
  segmentCount: number;
  projectFileCount: number;
}

/** 选择文件后、导入前识别厂商私有口扫工程包（.beb），避免误判为通用三维模型。 */
export async function detectVendorScanSelection(files: File[]): Promise<VendorScanSelectionDetection> {
  let segmentCount = 0;
  let projectFileCount = 0;
  for (const file of files) {
    if (!file.name.toLowerCase().endsWith('.zip')) {
      if (VENDOR_SCAN_SEGMENT_EXTENSION.test(file.name)) segmentCount += 1;
      if (VENDOR_SCAN_PROJECT_EXTENSION.test(file.name)) projectFileCount += 1;
      continue;
    }
    let reader: ZipReader<Blob> | undefined;
    try {
      reader = new ZipReader(new BlobReader(file));
      const entries = await reader.getEntries();
      const segments = entries.filter((entry) => !entry.directory && VENDOR_SCAN_SEGMENT_EXTENSION.test(entry.filename));
      const projectFiles = entries.filter((entry) => !entry.directory && VENDOR_SCAN_PROJECT_EXTENSION.test(entry.filename));
      segmentCount += segments.length;
      projectFileCount += projectFiles.length;
      if (segments.length) break;
    } finally {
      try { await reader?.close(); } catch { /* 识别失败不阻断用户手动选择分类 */ }
    }
  }
  return { isVendorScan: segmentCount > 0 || projectFileCount > 0, segmentCount, projectFileCount };
}

/** 多选上颌/下颌模型时合并为一个 ZIP，保证在同一三维视图里对照查看。 */
export async function packageModelFiles(files: File[]): Promise<File[]> {
  const modelFiles = files.filter((file) => MODEL_EXTENSION.test(file.name));
  if (modelFiles.length <= 1) return files;
  const others = files.filter((file) => !MODEL_EXTENSION.test(file.name));
  const archive: Record<string, Uint8Array> = {};
  const used = new Set<string>();
  for (const file of modelFiles) {
    const base = normalizeArchivePath(file.webkitRelativePath || file.name) || file.name;
    let path = base;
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
    new File([zipped.slice().buffer as ArrayBuffer], `口扫模型-${stamp}-${modelFiles.length}个.zip`, { type: 'application/zip' }),
  ];
}

/** 工程包内的网格、工程文件与随包预览图整体归档为一个 ZIP，避免拆散成多条资料。 */
function isVendorScanPackageMember(name: string): boolean {
  return isVendorScanFileName(name) || VENDOR_SCAN_PREVIEW_EXTENSION.test(name);
}

export async function packageVendorScanFiles(files: File[]): Promise<File[]> {
  const segmentFiles = files.filter((file) => VENDOR_SCAN_SEGMENT_EXTENSION.test(file.name));
  if (!segmentFiles.length) return files;
  const members = files.filter((file) => isVendorScanPackageMember(file.name));
  if (members.length <= 1) return files;
  const others = files.filter((file) => !isVendorScanPackageMember(file.name));
  const archive: Record<string, Uint8Array> = {};
  const used = new Set<string>();
  for (const file of members) {
    const base = normalizeArchivePath(file.webkitRelativePath || file.name) || file.name;
    let path = base;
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
    new File([zipped.slice().buffer as ArrayBuffer], `口扫工程-${stamp}-${segmentFiles.length}段.zip`, { type: 'application/zip' }),
  ];
}


export async function isLikelyDicomFile(file: File): Promise<boolean> {
  if (DICOM_EXTENSION.test(file.name) || file.type === 'application/dicom') return true;
  if (!isDicomFileName(file.name) || file.size < 132) return false;
  // 无扩展名文件不能仅凭文件名打包；读取头部并验证 Series Instance UID、行列等关键标签。
  const bytes = new Uint8Array(await file.slice(0, 4 * 1024 * 1024).arrayBuffer());
  return parseDicomSlice({ path: file.name, name: file.name, bytes, size: file.size }) !== undefined;
}

/** 多层 DICOM 作为一个序列归档，避免上传时产生数百条重复临床资料。 */
export async function packageDicomFiles(files: File[]): Promise<File[]> {
  const likely = await Promise.all(files.map(async (file) => ({ file, dicom: await isLikelyDicomFile(file) })));
  const dicomFiles = likely.filter((item) => item.dicom).map((item) => item.file);
  if (dicomFiles.length <= 1) return files;
  const others = likely.filter((item) => !item.dicom).map((item) => item.file);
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
    // 固定条目时间；否则同一批 DICOM 每次打包都会因当前时间产生不同 SHA-256。
    zip(archive, { level: 0, mtime: new Date(1980, 0, 1) }, (error, data) => error ? reject(error) : resolve(data));
  });
  const now = new Date();
  const stamp = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}${String(now.getDate()).padStart(2, '0')}`;
  return [
    ...others,
    new File([zipped.slice().buffer as ArrayBuffer], `CBCT-DICOM-${stamp}-${dicomFiles.length}层.zip`, { type: 'application/zip' }),
  ];
}
