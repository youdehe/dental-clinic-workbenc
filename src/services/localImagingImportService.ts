import * as dicomParser from 'dicom-parser';
import { db } from '@/data/db';
import type { AssetCategory, Patient } from '@/domain/types';
import { ASSET_CATEGORY } from '@/domain/labels';
import { importClinicalAsset } from './assetService';
import { saveEncounter, type EncounterInput } from './patientService';
import { savePatient } from './patientService';
import { suggestChartNo } from './patientChartNoService';
import { recordAudit } from './audit';
import { dateKeyLocal, nowIso, sha256 } from './id';

export type LocalImagingProvider = 'FUSSEN' | 'LOCAL_IMAGING';
export type PatientLinkMode = 'EXISTING' | 'NEW' | 'UNLINKED';
export type EncounterLinkMode = 'NONE' | 'MATCH_EXISTING' | 'CREATE';

export interface LocalImageCandidate {
  id: string;
  file: File;
  relativePath: string;
  recognizedName?: string;
  recognizedCode?: string;
  identityKey: string;
  examinedAt: string;
  category: AssetCategory;
  recognition: 'DICOM' | 'PATH' | 'FILENAME' | 'NONE';
  matchedPatientIds: string[];
  patientId?: string;
  mode: PatientLinkMode;
  newName: string;
  include: boolean;
  issue?: string;
  warning?: string;
}

export interface LocalImportOptions {
  providerName: string;
  autoCreatePatients: boolean;
  encounterMode: EncounterLinkMode;
  dentistId?: string;
  scheduledAt?: string;
  visitType?: EncounterInput['visitType'];
}

export interface LocalImportResult {
  imported: number;
  skipped: number;
  failed: number;
  patientsCreated: number;
  encountersCreated: number;
  errors: string[];
}

const IMAGE_EXTENSIONS = /\.(?:jpe?g|png|bmp|gif|webp|tif?f|dcm|dicom)$/i;
const GENERIC_NAME_WORDS = new Set([
  '牙片', '牙片宝', '影像', '影像资料', '患者', '病人', '口腔', '门诊', '诊所', '飞森', '菲森',
  '根尖', '根尖片', '全景', '全景片', '小牙片', '口内', '口外', '照片', '图片', '扫描', '扫描件',
  '导入', '导出', '资料', '检查', '就诊', '病历', '新建文件夹', '未命名', 'dicom', 'image', 'images',
  'patient', 'patients', 'dental', 'xray', 'scan', 'export', 'import', 'data', 'dcim',
]);

export function getRelativePath(file: File): string {
  const candidate = file as File & { webkitRelativePath?: string; relativePath?: string };
  return candidate.webkitRelativePath || candidate.relativePath || file.name;
}

function cleanText(value?: string): string | undefined {
  const text = value?.replace(/[\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim();
  return text || undefined;
}

/** DICOM PN 常用“姓^名”格式；中文去掉分隔符，英文保留空格。 */
export function normalizeDicomPersonName(value?: string): string | undefined {
  const text = cleanText(value);
  if (!text) return undefined;
  const parts = text.split('\\')[0].split('^').map((part) => part.trim()).filter(Boolean);
  if (!parts.length) return undefined;
  const joined = /[\u3400-\u9fff]/.test(parts.join('')) ? parts.join('') : parts.join(' ');
  return cleanText(joined);
}

export function dicomDateToIso(value?: string, time?: string): string | undefined {
  const date = value?.replace(/\D/g, '').slice(0, 8);
  if (!date || date.length !== 8) return undefined;
  const iso = `${date.slice(0, 4)}-${date.slice(4, 6)}-${date.slice(6, 8)}`;
  const parsed = new Date(`${iso}T00:00:00`);
  if (Number.isNaN(parsed.getTime()) || dateKeyLocal(parsed) !== iso) return undefined;
  const clock = time?.replace(/\D/g, '').slice(0, 4);
  if (clock && clock.length === 4) return `${iso}T${clock.slice(0, 2)}:${clock.slice(2, 4)}`;
  return iso;
}

function looksLikeDicom(file: File): boolean {
  if (/\.(?:dcm|dicom)$/i.test(file.name)) return true;
  // 常见位图不按无后缀 DICOM 猜测，避免批量导入时逐张读取文件头。
  if (/\.(?:jpe?g|png|bmp|gif|webp|tif?f)$/i.test(file.name)) return false;
  return file.size > 132;
}

export async function readDicomIdentity(file: File): Promise<{ name?: string; code?: string; examinedAt?: string; description?: string } | undefined> {
  if (!looksLikeDicom(file)) return undefined;
  try {
    // 读取到患者出生日期即可停止；检查日期、描述、姓名和编号均在该标签之前，无需解析像素数据。
    const bytes = new Uint8Array(await file.slice(0, 1024 * 1024).arrayBuffer());
    if (bytes.length >= 132) {
      const prefix = String.fromCharCode(...bytes.slice(128, 132));
      if (prefix !== 'DICM' && /\.(?:dcm|dicom)$/i.test(file.name) === false) return undefined;
    }
    const dataSet = dicomParser.parseDicom(bytes, { untilTag: 'x00100030' });
    return {
      name: normalizeDicomPersonName(dataSet.string('x00100010')),
      code: cleanText(dataSet.string('x00100020')),
      examinedAt: dicomDateToIso(dataSet.string('x00080020'), dataSet.string('x00080030')),
      description: [dataSet.string('x0008103e'), dataSet.string('x00081030')].filter(Boolean).join(' '),
    };
  } catch {
    return undefined;
  }
}

function normalizeIdentity(value: string): string {
  return value.replace(/[\s^\\]/g, '').toLocaleLowerCase('zh-CN');
}

function pathTokens(relativePath: string): string[] {
  return relativePath.split(/[\\/]/).filter(Boolean);
}

function directoryKey(relativePath: string): string {
  const segments = pathTokens(relativePath);
  segments.pop();
  return segments.join('/').toLocaleLowerCase('zh-CN');
}

function codeMatchesPatient(patient: Patient, code?: string): boolean {
  if (!code) return false;
  const normalized = normalizeIdentity(code);
  return normalizeIdentity(patient.chartNo) === normalized
    || (!!patient.sourcePatientId && normalizeIdentity(patient.sourcePatientId) === normalized);
}

function findPathPatientIds(patients: Patient[], relativePath: string): string[] {
  const path = relativePath.toLocaleLowerCase('zh-CN');
  const ids = new Set<string>();
  for (const patient of patients) {
    if (patient.deletedAt || patient.status === 'MERGED') continue;
    const names = [patient.name, patient.chartNo, patient.sourcePatientId]
      .filter((value): value is string => Boolean(value && value.length >= 2));
    if (names.some((value) => path.includes(value.toLocaleLowerCase('zh-CN')))) ids.add(patient.id);
  }
  return [...ids];
}

function plausiblePersonName(raw: string): string | undefined {
  let value = raw.replace(/\.[^.]+$/, '').trim();
  value = value.replace(/(?:19|20)\d{2}[-_.年]?\d{1,2}[-_.月]?\d{1,2}日?/g, ' ');
  value = value.replace(/\d{4,}/g, ' ');
  value = value.replace(/(患者|病人|姓名|名称|牙片宝|飞森|菲森|根尖片|全景片|小牙片|牙片|影像|照片|扫描|导出|导入|资料|检查)/g, ' ');
  value = value.replace(/[\s_\-+#()（）[\]【】{}]+/g, '').trim();
  if (!/^[\u3400-\u9fff]{2,4}$/.test(value)) return undefined;
  if (GENERIC_NAME_WORDS.has(value.toLocaleLowerCase('zh-CN'))) return undefined;
  return value;
}

export function inferNameFromPath(relativePath: string): string | undefined {
  const segments = pathTokens(relativePath);
  const directories = segments.slice(0, -1).reverse();
  for (const segment of directories) {
    const name = plausiblePersonName(segment);
    if (name) return name;
  }
  return plausiblePersonName(segments.at(-1) ?? '');
}

export function suggestCategory(relativePath: string, description = ''): AssetCategory {
  const text = `${relativePath} ${description}`.toLocaleLowerCase('zh-CN');
  if (/cbct|三维|volum|dicomdir/i.test(text)) return 'CBCT';
  if (/全景|曲面体层|panoramic|pan\b|opg/i.test(text)) return 'PANORAMIC';
  if (/头颅|侧位|ceph/i.test(text)) return 'CEPHALOGRAM';
  if (/口扫|扫描模型|stl|ply|obj|scan/i.test(text)) return 'SCAN';
  if (/口内|内窥|intraoral/i.test(text)) return 'INTRAORAL_CAMERA';
  if (/根尖|牙片|小牙片|periapical|bitewing/i.test(text)) return 'PERIAPICAL';
  return 'OTHER';
}

function fileDate(file: File): string {
  const date = new Date(file.lastModified || Date.now());
  return Number.isNaN(date.getTime()) ? dateKeyLocal(new Date()) : dateKeyLocal(date);
}

export async function inspectLocalImagingFiles(
  files: File[],
  patients: Patient[],
  defaultCategory: AssetCategory = 'PERIAPICAL',
): Promise<LocalImageCandidate[]> {
  const activePatients = patients.filter((patient) => !patient.deletedAt && patient.status !== 'MERGED');
  const rows: LocalImageCandidate[] = [];
  for (const file of files) {
    const relativePath = getRelativePath(file);
    const dicom = await readDicomIdentity(file);
    const extensionSupported = IMAGE_EXTENSIONS.test(file.name);
    const matchedByCode = dicom?.code ? activePatients.filter((patient) => codeMatchesPatient(patient, dicom.code)) : [];
    const dicomName = dicom?.name;
    const matchedByName = dicomName
      ? activePatients.filter((patient) => normalizeIdentity(patient.name) === normalizeIdentity(dicomName))
      : [];
    const pathIds = findPathPatientIds(activePatients, relativePath);
    let matched = matchedByCode.length ? matchedByCode : matchedByName;
    let recognition: LocalImageCandidate['recognition'] = dicom?.name || dicom?.code ? 'DICOM' : pathIds.length ? 'PATH' : 'NONE';
    let recognizedName = dicom?.name;
    const recognizedCode = dicom?.code;
    let issue: string | undefined;

    if (!recognizedName && !recognizedCode) {
      const inferred = inferNameFromPath(relativePath);
      if (inferred) {
        recognizedName = inferred;
        recognition = pathIds.length ? 'PATH' : 'FILENAME';
        if (!pathIds.length) {
          matched = activePatients.filter((patient) => normalizeIdentity(patient.name) === normalizeIdentity(inferred));
        }
      }
    }

    const dicomHasIdentity = !!dicom?.name || !!dicom?.code;
    const matchedFromDicom = matched.length > 0;
    if (!dicomHasIdentity && pathIds.length) matched = activePatients.filter((patient) => pathIds.includes(patient.id));
    const matchedIds = [...new Set(matched.map((patient) => patient.id))];
    if (matchedByCode.length === 1 && dicom?.name && normalizeIdentity(matchedByCode[0].name) !== normalizeIdentity(dicom.name)) {
      issue = `DICOM 编号对应 ${matchedByCode[0].name}，但患者姓名为 ${dicom.name}，请人工核对`;
      matchedIds.length = 0;
    } else if (dicomHasIdentity && (pathIds.some((id) => !matchedIds.includes(id)) || (pathIds.length > 0 && !matchedFromDicom))) {
      issue = 'DICOM 患者信息与文件目录中的现有患者不一致，请人工选择';
      matchedIds.length = 0;
    } else if (matchedIds.length > 1) {
      issue = `匹配到 ${matchedIds.length} 位同名或同编号患者，必须人工选择`;
    }

    let mode: PatientLinkMode = matchedIds.length === 1 ? 'EXISTING' : 'UNLINKED';
    let patientId: string | undefined = matchedIds.length === 1 ? matchedIds[0] : undefined;
    if (issue && matchedIds.length > 1) { mode = 'EXISTING'; patientId = undefined; }
    if (issue?.includes('不一致') || issue?.includes('请人工核对')) { mode = 'UNLINKED'; patientId = undefined; }
    if (!extensionSupported && !dicom) issue = '不支持的影像格式；请导出 DICOM、JPG、BMP、PNG 或 TIFF，或使用原厂软件打开';
    const categorySuggestion = suggestCategory(relativePath, dicom?.description);

    rows.push({
      id: `${file.name}:${file.size}:${file.lastModified}:${rows.length}`,
      file, relativePath, recognizedName, recognizedCode,
      identityKey: recognizedCode
        ? `code:${normalizeIdentity(recognizedCode)}`
        : `dir:${directoryKey(relativePath)}|name:${normalizeIdentity(recognizedName ?? '')}`,
      examinedAt: dicom?.examinedAt || fileDate(file),
      category: categorySuggestion === 'OTHER' ? defaultCategory : categorySuggestion,
      recognition, matchedPatientIds: matchedIds, patientId, mode,
      newName: recognizedName ?? '',
      include: !issue?.startsWith('不支持'),
      issue,
    });
  }
  return rows;
}

async function findExistingEncounter(patientId: string, date: string): Promise<string | undefined> {
  const encounters = await db.encounters.where('patientId').equals(patientId).toArray();
  const candidates = encounters.filter((item) => !item.deletedAt && item.status !== 'CANCELLED' && dateKeyLocal(item.scheduledAt) === dateKeyLocal(date));
  return candidates.length === 1 ? candidates[0].id : undefined;
}

export async function confirmLocalImagingImport(
  rows: LocalImageCandidate[],
  options: LocalImportOptions,
  actorId: string,
): Promise<LocalImportResult> {
  const result: LocalImportResult = { imported: 0, skipped: 0, failed: 0, patientsCreated: 0, encountersCreated: 0, errors: [] };
  const createdPatients = new Map<string, Patient>();
  const createdEncounters = new Map<string, string>();
  const batchId = nowIso().slice(0, 19).replace(/\D/g, '');

  if (options.encounterMode === 'CREATE' && !options.dentistId) {
    throw new Error('新建就诊单前请选择接诊医生。');
  }
  if (options.encounterMode === 'CREATE' && (!options.scheduledAt || Number.isNaN(new Date(options.scheduledAt).getTime()))) {
    throw new Error('请选择有效的预约 / 就诊时间。');
  }

  for (const row of rows.filter((item) => item.include)) {
    try {
      // 与 assetService 使用同一文件哈希和去重范围；在建档 / 建单之前跳过，避免重复导入留下空就诊。
      const digest = await sha256(row.file);
      const duplicate = await db.assets.where('sha256').equals(digest)
        .and((asset) => !asset.deletedAt
          && (asset.status === 'READY' || asset.status === 'NEEDS_MATCH')
          && (row.mode === 'NEW' || asset.patientId === row.patientId || (!asset.patientId && asset.status === 'NEEDS_MATCH')))
        .first();
      if (duplicate) { result.skipped += 1; continue; }

      let patient: Patient | undefined;
      if (row.mode === 'EXISTING') {
        if (!row.patientId) throw new Error('请先选择具体患者；重名记录不能自动关联。');
        patient = await db.patients.get(row.patientId);
        if (!patient || patient.deletedAt || patient.status === 'MERGED') throw new Error('所选患者不存在或已合并。');
      } else if (row.mode === 'NEW' && !options.autoCreatePatients) {
        throw new Error('该行选择了新建患者，但未启用自动建档；请开启后重试或改为暂不关联。');
      } else if (row.mode === 'NEW' && options.autoCreatePatients) {
        const name = row.newName.trim();
        if (!name) throw new Error('请填写新患者姓名，或改为“暂不关联”。');
        const cacheKey = row.identityKey || `name:${name}`;
        const cached = createdPatients.get(cacheKey);
        if (cached) patient = cached;
        else {
          if (row.recognizedCode) {
            const sourceExisting = await db.patients.filter((item) => !item.deletedAt && item.source === options.providerName && item.sourcePatientId === row.recognizedCode).first();
            if (sourceExisting) patient = sourceExisting;
          }
          if (!patient) {
            const chartNo = await suggestChartNo();
            patient = await savePatient({
              chartNo, name, gender: 'UNKNOWN', source: options.providerName,
              sourceChannel: '本地影像导入', sourcePatientId: row.recognizedCode,
              notes: `由${options.providerName}本地影像导入建档，请前台补全联系方式等资料。`,
              tags: [],
            }, actorId);
            result.patientsCreated += 1;
          }
          createdPatients.set(cacheKey, patient);
        }
      }

      let encounterId: string | undefined;
      if (patient && options.encounterMode === 'MATCH_EXISTING') {
        encounterId = await findExistingEncounter(patient.id, row.examinedAt);
      } else if (patient && options.encounterMode === 'CREATE') {
        const cachedEncounter = createdEncounters.get(patient.id);
        if (cachedEncounter) encounterId = cachedEncounter;
        else {
          const input: EncounterInput = {
            patientId: patient.id, dentistId: options.dentistId!, scheduledAt: options.scheduledAt!,
            visitType: options.visitType ?? 'FOLLOW_UP', status: 'BOOKED',
            chiefComplaint: '本地影像资料导入，请结合临床核对',
            notes: `来源：${options.providerName}；影像导入批次 ${batchId}。不代表已到院、已完成病历或已收费。`,
          };
          const encounter = await saveEncounter(input, actorId);
          encounterId = encounter.id;
          createdEncounters.set(patient.id, encounter.id);
          result.encountersCreated += 1;
        }
      }

      await importClinicalAsset({
        file: row.file,
        patientId: patient?.id,
        encounterId,
        category: row.category,
        examinedAt: row.examinedAt,
        source: `第三方模块 · ${options.providerName}本地导入`,
        note: [
          `来源路径：${row.relativePath}`,
          row.recognizedCode ? `设备患者编号：${row.recognizedCode}` : '',
          `识别方式：${row.recognition}`,
          encounterId ? `关联就诊：${encounterId}` : '未关联就诊',
          '设备原始资料，需医生核对；不自动生成诊断、病历或收费。',
        ].filter(Boolean).join('\n'),
      }, actorId);
      result.imported += 1;
    } catch (error) {
      const code = (error as { code?: string }).code;
      if (code === 'DUPLICATE_FILE') {
        result.skipped += 1;
      } else {
        result.failed += 1;
        result.errors.push(`${row.file.name}：${error instanceof Error ? error.message : '导入失败'}`);
      }
    }
  }

  await recordAudit({
    actorId, action: 'IMPORT', entityType: 'LocalImagingImport', entityId: batchId,
    summary: `${options.providerName}本地影像：导入 ${result.imported}，重复跳过 ${result.skipped}，失败 ${result.failed}；新建患者 ${result.patientsCreated}、就诊单 ${result.encountersCreated}`,
    after: { ...result, errors: result.errors.slice(0, 30), encounterMode: options.encounterMode },
  });
  return result;
}

export function categoryLabel(category: AssetCategory): string {
  return ASSET_CATEGORY[category]?.label ?? '其他';
}
