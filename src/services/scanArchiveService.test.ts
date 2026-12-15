import { describe, expect, it } from 'vitest';
import { strToU8, zipSync } from 'fflate';
import type { ClinicalAsset } from '@/domain/types';
import {
  detectDicomSelection, detectModelSelection, detectVendorScanSelection, getModelFormat, getScanViewerKind,
  getVendorScanSegmentLabel, groupDicomSeries, isLikelyDicomFile,
  packageDicomFiles, packageModelFiles, packageVendorScanFiles, parseDicomSlice, parseVendorScanProject,
  unzipArchive, type ArchiveEntry,
} from './scanArchiveService';

function dicomElement(group: number, element: number, vr: string, value: string | number[]): Uint8Array {
  const payload = typeof value === 'string'
    ? strToU8(value.length % 2 ? `${value}\0` : value)
    : Uint8Array.from(value);
  const header = new Uint8Array(vr.length > 2 ? 12 : 8);
  const view = new DataView(header.buffer);
  view.setUint16(0, group, true);
  view.setUint16(2, element, true);
  header.set(strToU8(vr), 4);
  if (header.length === 12) {
    view.setUint16(6, 0, true);
    view.setUint32(8, payload.byteLength, true);
  } else {
    view.setUint16(6, payload.byteLength, true);
  }
  const result = new Uint8Array(header.length + payload.byteLength);
  result.set(header);
  result.set(payload, header.length);
  return result;
}

function makeDicomBytes(): Uint8Array {
  const preamble = new Uint8Array(132);
  preamble.set(strToU8('DICM'), 128);
  const elements = [
    dicomElement(0x0002, 0x0010, 'UI', '1.2.840.10008.1.2.1'),
    dicomElement(0x0008, 0x0060, 'CS', 'CT'),
    dicomElement(0x0020, 0x000d, 'UI', '1.2.3.4'),
    dicomElement(0x0020, 0x000e, 'UI', '1.2.3.4.1'),
    dicomElement(0x0020, 0x0011, 'IS', '1'),
    dicomElement(0x0020, 0x0013, 'IS', '1'),
    dicomElement(0x0028, 0x0010, 'US', [0, 2]),
    dicomElement(0x0028, 0x0011, 'US', [0, 2]),
  ];
  const length = preamble.length + elements.reduce((sum, item) => sum + item.byteLength, 0);
  const result = new Uint8Array(length);
  result.set(preamble);
  let offset = preamble.length;
  for (const item of elements) { result.set(item, offset); offset += item.byteLength; }
  return result;
}

function zipFile(files: Record<string, Uint8Array>, name = 'ct.zip'): File {
  const bytes = zipSync(files);
  return new File([bytes.slice().buffer as ArrayBuffer], name, { type: 'application/zip' });
}

function asset(patch: Partial<ClinicalAsset> = {}): ClinicalAsset {
  return {
    id: 'a1', tenantId: 't', clinicId: 'c', createdAt: '', updatedAt: '', syncVersion: 1,
    category: 'CBCT', title: '序列', examinedAt: '2026-12-14', status: 'READY',
    fileName: 'scan.zip', mimeType: 'application/zip', size: 1, sha256: 'x', ...patch,
  };
}

function entry(name: string, text = ''): ArchiveEntry {
  return { path: name, name, bytes: strToU8(text), size: text.length };
}

describe('scan archive format routing', () => {
  it('识别通用三维格式和对应分类的 ZIP，不把所有 ZIP 都当作可打开数据', () => {
    expect(getScanViewerKind(asset({ fileName: 'upper.stl', category: 'SCAN' }))).toBe('model');
    expect(getScanViewerKind(asset({ fileName: 'color.ply', category: 'SCAN' }))).toBe('model');
    expect(getScanViewerKind(asset({ fileName: 'mesh.obj', category: 'SCAN' }))).toBe('model');
    expect(getScanViewerKind(asset({ fileName: 'scan.glb', category: 'ORTHODONTIC' }))).toBe('model');
    expect(getScanViewerKind(asset({ fileName: 'models.zip', category: 'SCAN' }))).toBe('model');
    expect(getScanViewerKind(asset({ fileName: 'upper.beb', category: 'SCAN' }))).toBe('model');
    expect(getScanViewerKind(asset({ fileName: 'dicom.zip', category: 'CBCT' }))).toBe('dicom');
    expect(getScanViewerKind(asset({ fileName: 'private.zip', category: 'OTHER' }))).toBe('unsupported');
    expect(getScanViewerKind(asset({ fileName: 'private.dcm', category: 'CBCT' }))).toBe('dicom');
  });

  it('提取模型格式并识别 DICOM 后缀', async () => {
    expect(getModelFormat('models/Upper.STL')).toBe('stl');
    expect(getModelFormat('scene.gltf')).toBe('gltf');
    expect(getModelFormat('scan.dcm')).toBeUndefined();
    await expect(isLikelyDicomFile(new File([''], 'a.DCM'))).resolves.toBe(true);
    await expect(isLikelyDicomFile(new File([''], 'a.stl'))).resolves.toBe(false);
  });
});

describe('DICOM selection auto detection', () => {
  it('识别 ZIP 内嵌套目录的标准 CT，并忽略文本与缩略图', async () => {
    const file = zipFile({
      'ct/ct20261214_111329_0000/demographics_effective.txt': strToU8('study information'),
      'ct/ct20261214_111329_0000/0000.dcm': makeDicomBytes(),
    });
    const result = await detectDicomSelection([file]);
    expect(result.isDicom).toBe(true);
    expect(result.modality).toBe('CT');
    expect(result.candidateCount).toBe(1);
  });

  it('识别无后缀 DICOM 设备文件', async () => {
    const file = new File([makeDicomBytes().slice().buffer as ArrayBuffer], 'IM000001');
    const result = await detectDicomSelection([file]);
    expect(result.isDicom).toBe(true);
  });

  it('不把普通 STL / PDF ZIP 或伪 DICOM 判定为 CT', async () => {
    const models = zipFile({ 'upper.stl': strToU8('solid upper'), 'README.txt': strToU8('notes') }, 'scan.zip');
    await expect(detectDicomSelection([models])).resolves.toMatchObject({ isDicom: false, candidateCount: 0 });
    const fake = new File([strToU8('not dicom')], 'fake.dcm');
    await expect(detectDicomSelection([fake])).resolves.toMatchObject({ isDicom: false });
  });
});

describe('DICOM metadata and series ordering', () => {
  it('拒绝缺少标准序列、行列标签的伪 DICOM / 厂商私有文件', () => {
    expect(parseDicomSlice(entry('private.dcm', '3Shape proprietary data'))).toBeUndefined();
    expect(parseDicomSlice(entry('random.dcm', 'not a medical image'))).toBeUndefined();
  });

  it('按序列号、实例号和路径自然排序，并累计多帧数量', () => {
    const rows = [
      { ...entry('b.dcm'), seriesUid: '1.2', seriesNumber: 1, instanceNumber: 10, frameCount: 1 },
      { ...entry('a.dcm'), seriesUid: '1.2', seriesNumber: 1, instanceNumber: 2, frameCount: 3 },
      { ...entry('other.dcm'), seriesUid: '9.9', seriesNumber: 2, instanceNumber: 1, frameCount: 1 },
    ] as any;
    const groups = groupDicomSeries(rows);
    expect(groups).toHaveLength(2);
    expect(groups[0].uid).toBe('1.2');
    expect(groups[0].slices.map((item) => item.instanceNumber)).toEqual([2, 10]);
    expect(groups[0].frameCount).toBe(4);
    expect(groups[1].uid).toBe('9.9');
  });

  it('不同检查目录即使序列号相同也分别成组，并优先使用目录中的规范检查时间', () => {
    const rows = [
      {
        ...entry('ct/ct20261214_111329_0000/0000.dcm'),
        seriesUid: '1.2.3', seriesNumber: 1, instanceNumber: 1, frameCount: 1,
        modality: 'CT', studyDate: '2026121', rows: 512, columns: 512,
      },
      {
        ...entry('ct/ct20261210_095735_0000/0000.dcm'),
        seriesUid: '9.8.7', seriesNumber: 1, instanceNumber: 1, frameCount: 1,
        modality: 'CT', studyDate: '2026121', rows: 512, columns: 512,
      },
    ] as any;
    const groups = groupDicomSeries(rows);
    expect(groups).toHaveLength(2);
    expect(groups.map((item) => item.description)).toEqual([
      'CT · 2026-12-10 09:57 · 序列 1',
      'CT · 2026-12-14 11:13 · 序列 1',
    ]);
  });
});

describe('ZIP archive and DICOM packaging', () => {
  it('解压时跳过目录、macOS 元数据并保留中文路径', async () => {
    const bytes = zipSync({
      '上颌/upper.stl': strToU8('solid upper'),
      '__MACOSX/._upper.stl': strToU8('ignore'),
      'README.txt': strToU8('readme'),
    });
    const files = await unzipArchive(bytes);
    expect(files.map((item) => item.path)).toEqual(['上颌/upper.stl', 'README.txt']);
    expect(new TextDecoder().decode(files[0].bytes)).toBe('solid upper');
  });

  it('多个 DICOM 合并为一个 ZIP，普通模型保持独立', async () => {
    const dicom1 = new File(['d1'], '001.dcm', { type: 'application/dicom' });
    const dicom2 = new File(['d2'], '002.dcm', { type: 'application/dicom' });
    const stl = new File(['solid'], 'upper.stl');
    const packaged = await packageDicomFiles([dicom1, dicom2, stl]);
    expect(packaged).toHaveLength(2);
    const archive = packaged.find((file) => file.name.endsWith('.zip'));
    expect(archive?.name).toMatch(/CBCT-DICOM-\d{8}-2层\.zip/);
    const entries = await unzipArchive(new Uint8Array(await archive!.arrayBuffer()));
    expect(entries.map((item) => item.name)).toEqual(['001.dcm', '002.dcm']);
  });

  it('识别并合并无扩展名的真实 DICOM，而不是只看文件后缀', async () => {
    const first = new File([makeDicomBytes().slice().buffer as ArrayBuffer], 'IM000001');
    const second = new File([makeDicomBytes().slice().buffer as ArrayBuffer], 'IM000002');
    const packaged = await packageDicomFiles([first, second]);
    expect(packaged).toHaveLength(1);
    expect(packaged[0].name).toMatch(/\.zip$/);
    const entries = await unzipArchive(new Uint8Array(await packaged[0].arrayBuffer()));
    expect(entries.map((item) => item.name)).toEqual(['IM000001', 'IM000002']);
  });

  it('同一批 DICOM 重复打包保持字节稳定，避免重复导入哈希失效', async () => {
    const first = new File([makeDicomBytes().slice().buffer as ArrayBuffer], '001.dcm');
    const second = new File([makeDicomBytes().slice().buffer as ArrayBuffer], '002.dcm');
    const one = await packageDicomFiles([first, second]);
    await new Promise((resolve) => setTimeout(resolve, 1100));
    const two = await packageDicomFiles([first, second]);
    const oneBytes = new Uint8Array(await one[0].arrayBuffer());
    const twoBytes = new Uint8Array(await two[0].arrayBuffer());
    expect(oneBytes).toEqual(twoBytes);
  });

  it('单个 DICOM 不重复打包，非 DICOM 多文件不打包', async () => {
    const dcm = new File(['d1'], '001.dcm');
    const stl1 = new File(['a'], 'a.stl');
    const stl2 = new File(['b'], 'b.stl');
    expect(await packageDicomFiles([dcm])).toEqual([dcm]);
    expect(await packageDicomFiles([stl1, stl2])).toEqual([stl1, stl2]);
  });
});

const VENDOR_ORDER_XML = `<?xml version="1.0" encoding="UTF-8"?>
<SnDentalOrder>
  <DateTime>2026-12-14T13:54:08</DateTime>
  <OrderFormat>IntraOral</OrderFormat>
  <TrayNo>218</TrayNo>
  <Notes>爱尔创 颜色2m3</Notes>
  <Patient>
    <PatientCode>183</PatientCode>
    <PatientName>谢国富</PatientName>
    <PatientAge>1959/10/08</PatientAge>
    <PatientSex>male</PatientSex>
  </Patient>
  <Doctor><DoctorName>郑/15130130253</DoctorName></Doctor>
  <Hospital><HospitalName>天津市河西区牙世佳口腔诊所有限公司</HospitalName></Hospital>
  <ToothColor>A1</ToothColor>
  <ScanObject>DigitalImpressionScan</ScanObject>
  <Teeth>
    <Tooth>
      <Number>15</Number>
      <ReconstructionType>AnatomicCrown</ReconstructionType>
      <MaterialName>复合材料</MaterialName>
      <PreparationType>Crown</PreparationType>
      <SituScan>true</SituScan>
    </Tooth>
  </Teeth>
</SnDentalOrder>`;

describe('厂商私有口扫工程包（.beb）', () => {
  it('任意品牌的通用模型 ZIP 都能在上传前识别，不依赖资料分类', async () => {
    const zip = zipFile({
      'scan/UpperJaw.stl': strToU8('solid upper'),
      'scan/LowerJaw.ply': strToU8('ply'),
      'scan/order.txt': strToU8('order'),
    }, 'generic-scan.zip');
    await expect(detectModelSelection([zip])).resolves.toEqual({ isModel: true, modelCount: 2 });
    await expect(detectModelSelection([new File(['solid'], 'upper.stl')])).resolves.toEqual({ isModel: true, modelCount: 1 });
    const beb = zipFile({ 'UpperJaw.beb': strToU8('encrypted') }, 'beb.zip');
    await expect(detectModelSelection([beb])).resolves.toEqual({ isModel: false, modelCount: 0 });
  });

  it('选择 ZIP 后识别出 .beb 扫描段与工程描述文件', async () => {
    const file = zipFile({
      '口扫/谢国富-UpperJaw.beb': strToU8('binary-upper'),
      '口扫/谢国富-LowerJaw.beb': strToU8('binary-lower'),
      '口扫/谢国富.inProject': strToU8(VENDOR_ORDER_XML),
      '口扫/modelPreview.png': strToU8('png-preview'),
    }, '口扫工程.zip');
    await expect(detectVendorScanSelection([file]))
      .resolves.toMatchObject({ isVendorScan: true, segmentCount: 2, projectFileCount: 1 });
  });

  it('普通 STL ZIP 与图片不会误判为口扫工程包', async () => {
    const models = zipFile({ 'upper.stl': strToU8('solid upper') }, 'scan.zip');
    await expect(detectVendorScanSelection([models])).resolves.toMatchObject({ isVendorScan: false, segmentCount: 0 });
    await expect(detectVendorScanSelection([new File(['photo'], 'photo.png')])).resolves.toMatchObject({ isVendorScan: false });
  });

  it('解析工程描述、设计牙位、扫描段与随包预览图', () => {
    const project = parseVendorScanProject([
      { path: 'x/UpperJaw.beb', name: 'UpperJaw.beb', bytes: strToU8('a'), size: 10 },
      { path: 'x/LowerJaw.beb', name: 'LowerJaw.beb', bytes: strToU8('b'), size: 20 },
      { path: 'x/TotalJaw0.beb', name: 'TotalJaw0.beb', bytes: strToU8('c'), size: 30 },
      { path: 'x/p.inProject', name: 'p.inProject', bytes: strToU8(VENDOR_ORDER_XML), size: VENDOR_ORDER_XML.length },
      { path: 'x/modelPreview.png', name: 'modelPreview.png', bytes: strToU8('png'), size: 3 },
    ]);
    expect(project).toBeDefined();
    expect(project!.segments.map((item) => item.label)).toEqual(['下颌', '全颌模型 1', '上颌']);
    expect(project!.patientName).toBe('谢国富');
    expect(project!.patientCode).toBe('183');
    expect(project!.trayNo).toBe('218');
    expect(project!.doctorName).toBe('郑/15130130253');
    expect(project!.hospitalName).toBe('天津市河西区牙世佳口腔诊所有限公司');
    expect(project!.scanObject).toBe('DigitalImpressionScan');
    expect(project!.toothColor).toBe('A1');
    expect(project!.notes).toBe('爱尔创 颜色2m3');
    expect(project!.teeth).toEqual([{
      number: '15', reconstructionType: 'AnatomicCrown', materialName: '复合材料',
      preparationType: 'Crown', situScan: true,
    }]);
    expect(project!.previews.map((item) => item.label)).toEqual(['模型预览图']);
    expect(getVendorScanSegmentLabel('x-UpperJaw-Situ.beb')).toBe('上颌（原位）');
  });

  it('普通网格归档不会被识别为口扫工程包', () => {
    expect(parseVendorScanProject([{ path: 'upper.stl', name: 'upper.stl', bytes: strToU8('solid'), size: 5 }])).toBeUndefined();
  });

  it('多选上颌/下颌模型合并为一个 ZIP，单个模型与无关附件不打包', async () => {
    const upper = new File(['solid upper'], 'upper.stl');
    const lower = new File(['solid lower'], 'lower.ply');
    const packaged = await packageModelFiles([upper, lower]);
    expect(packaged).toHaveLength(1);
    expect(packaged[0].name).toMatch(/口扫模型-\d{8}-2个\.zip/);
    const entries = await unzipArchive(new Uint8Array(await packaged[0].arrayBuffer()));
    expect(entries.map((item) => item.name)).toEqual(['upper.stl', 'lower.ply']);
    expect(await packageModelFiles([upper])).toEqual([upper]);
  });

  it('多个口扫工程文件合并为一个 ZIP，普通附件保持独立', async () => {
    const files = [
      new File(['upper'], 'UpperJaw.beb'),
      new File(['lower'], 'LowerJaw.beb'),
      new File([VENDOR_ORDER_XML], 'p.inProject'),
      new File(['png'], 'modelPreview.png'),
      new File(['pdf'], 'consent.pdf'),
    ];
    const packaged = await packageVendorScanFiles(files);
    expect(packaged).toHaveLength(2);
    const archive = packaged.find((file) => file.name.endsWith('.zip'));
    expect(archive?.name).toMatch(/口扫工程-\d{8}-2段\.zip/);
    const entries = await unzipArchive(new Uint8Array(await archive!.arrayBuffer()));
    expect(entries.map((item) => item.name)).toEqual(['UpperJaw.beb', 'LowerJaw.beb', 'p.inProject', 'modelPreview.png']);
    expect(packaged.some((file) => file.name === 'consent.pdf')).toBe(true);
    const single = new File(['only'], 'Only.beb');
    expect(await packageVendorScanFiles([single])).toEqual([single]);
  });
});
