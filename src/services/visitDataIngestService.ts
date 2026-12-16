import { db } from '@/data/db';
import type { AssetCategory, Encounter, Patient } from '@/domain/types';
import type { IntegrationDataSource, IntegrationIngestRun } from '@/domain/integration';
import { ASSET_CATEGORY } from '@/domain/labels';
import { baseFields, BusinessError } from './repository';
import { recordAudit } from './audit';
import { dateKeyLocal, nowIso, sha256 } from './id';
import { importClinicalAsset } from './assetService';
import { getDesktopIntegrationBridge, type IntegrationLocalFile } from './desktopIntegration';
import { inspectLocalImagingFiles, readDicomIdentity, suggestCategory } from './localImagingImportService';

const MAX_FILES_PER_RUN = 200;
const MAX_NETWORK_MANIFEST_BYTES = 5 * 1024 * 1024;
const activeRuns = new Set<string>();

export interface VisitIngestSummary {
  scheduled: number;
  completed: number;
  failed: number;
  unmatched: number;
  skipped: number;
  errors: string[];
}

interface RemoteFileEntry {
  url: string;
  name: string;
  relativePath: string;
  examinedAt?: string;
  category?: AssetCategory;
  patientId?: string;
  chartNo?: string;
  patientName?: string;
  sourcePatientId?: string;
}

interface Candidate {
  name: string;
  relativePath: string;
  absolutePath?: string;
  size?: number;
  lastModified?: number;
  buffer?: ArrayBuffer;
  remote?: RemoteFileEntry;
}

function emptySummary(): VisitIngestSummary {
  return { scheduled: 0, completed: 0, failed: 0, unmatched: 0, skipped: 0, errors: [] };
}

function isActiveSource(source: IntegrationDataSource): boolean {
  return !source.deletedAt && source.enabled;
}

function expandLocation(template: string, patient: Patient, encounter: Encounter): string {
  const replacements: Record<string, string> = {
    patientId: patient.id,
    externalPatientId: patient.sourcePatientId ?? '',
    chartNo: patient.chartNo,
    encounterId: encounter.id,
    date: dateKeyLocal(encounter.leftAt ?? new Date()),
  };
  return template.replaceAll(/\{(patientId|externalPatientId|chartNo|encounterId|date)\}/g, (_, key: string) => {
    const value = replacements[key];
    if (!value) throw new BusinessError('SOURCE_PARAMETER_MISSING', `数据源地址需要 {${key}}，但当前患者没有对应编号。`);
    return encodeURIComponent(value);
  });
}

function normalizeDate(value: unknown, fallback: string): string {
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}/.test(value)) return value.slice(0, 10);
  return fallback;
}

function parseCategory(value: unknown, fileName: string, relativePath: string): AssetCategory {
  if (typeof value === 'string' && value in ASSET_CATEGORY) return value as AssetCategory;
  return suggestCategory(`${relativePath} ${fileName}`);
}

function safeRelativePath(value: unknown, name: string): string {
  const raw = typeof value === 'string' && value.trim() ? value.trim() : name;
  const normalized = raw.replaceAll('\\', '/').replace(/^\/+/, '');
  if (!normalized || /(?:^|\/)\.\.(?:\/|$)/.test(normalized) || pathHasWin32DriveOrUnc(raw)) throw new Error('清单包含越出目录的文件路径。');
  return normalized;
}

function pathHasWin32DriveOrUnc(value: string): boolean {
  return /^[a-zA-Z]:[\\/]/.test(value) || /^\\\\/.test(value);
}

export function parseRemoteManifest(
  raw: unknown,
  baseUrl: string,
  currentPatient: Patient,
): { entries: RemoteFileEntry[]; patientMismatch: number } {
  const rows = Array.isArray(raw)
    ? raw
    : raw && typeof raw === 'object' && Array.isArray((raw as { files?: unknown }).files)
      ? (raw as { files: unknown[] }).files
      : raw && typeof raw === 'object' && Array.isArray((raw as { data?: unknown }).data)
        ? (raw as { data: unknown[] }).data
        : null;
  if (!rows) throw new Error('网络清单必须是 JSON 数组，或包含 files / data 数组。');

  const entries: RemoteFileEntry[] = [];
  let patientMismatch = 0;
  for (const row of rows.slice(0, MAX_FILES_PER_RUN)) {
    if (typeof row === 'string') {
      const url = new URL(row, baseUrl);
      entries.push({ url: url.toString(), name: decodeURIComponent(url.pathname.split('/').at(-1) || '远程资料'), relativePath: url.pathname.slice(1) || url.pathname });
      continue;
    }
    if (!row || typeof row !== 'object') throw new Error('网络清单中存在无效文件项。');
    const item = row as Record<string, unknown>;
    const rawUrl = item.url ?? item.downloadUrl ?? item.fileUrl;
    if (typeof rawUrl !== 'string' || !rawUrl.trim()) throw new Error('清单文件项缺少 url / downloadUrl / fileUrl。');
    const patientId = typeof item.patientId === 'string' ? item.patientId : undefined;
    const chartNo = typeof item.chartNo === 'string' ? item.chartNo : typeof item.patientCode === 'string' ? item.patientCode : undefined;
    const patientName = typeof item.patientName === 'string' ? item.patientName : undefined;
    const sourcePatientId = typeof item.sourcePatientId === 'string' ? item.sourcePatientId : typeof item.externalPatientId === 'string' ? item.externalPatientId : undefined;

    // 清单明确属于其他患者时绝不下载归档；未提供身份字段时按“地址已带患者参数”处理并保留待核对说明。
    const identifiers = [patientId, chartNo, sourcePatientId].filter((value): value is string => Boolean(value));
    const matches = identifiers.length === 0 || identifiers.some((value) => [currentPatient.id, currentPatient.chartNo, currentPatient.sourcePatientId].filter(Boolean).some((candidate) => candidate === value));
    const nameMatches = !patientName || patientName.trim() === currentPatient.name;
    if (!matches || !nameMatches) { patientMismatch += 1; continue; }

    const name = typeof item.fileName === 'string' && item.fileName.trim()
      ? item.fileName.trim()
      : decodeURIComponent(new URL(rawUrl, baseUrl).pathname.split('/').at(-1) || '远程资料');
    const relativePath = safeRelativePath(item.relativePath ?? item.path, name);
    const url = new URL(rawUrl, baseUrl);
    if (!['http:', 'https:'].includes(url.protocol)) throw new Error('清单文件下载地址仅支持 HTTP(S)。');
    entries.push({
      url: url.toString(), name, relativePath,
      examinedAt: normalizeDate(item.examinedAt ?? item.studyDate, nowIso()),
      category: parseCategory(item.category, name, relativePath),
      patientId, chartNo, patientName, sourcePatientId,
    });
  }
  return { entries, patientMismatch };
}

async function readRemoteCandidates(source: IntegrationDataSource, location: string, patient: Patient): Promise<{ candidates: Candidate[]; mismatch: number; unscopedNames: string[] }> {
  const bridge = getDesktopIntegrationBridge();
  if (!bridge?.fetchIntegration) throw new Error('网页版不能直接读取任意网络数据源；请使用桌面版，或通过手动文件导入。');
  const manifestResult = await bridge.fetchIntegration({ url: location, credential: source.credential, accept: 'application/json', maxBytes: MAX_NETWORK_MANIFEST_BYTES });
  if (!manifestResult.ok || !manifestResult.data) throw new Error(manifestResult.error || '读取网络清单失败。');
  let raw: unknown;
  try { raw = JSON.parse(new TextDecoder().decode(manifestResult.data)); }
  catch { throw new Error('网络地址未返回有效 JSON 清单。'); }
  const parsed = parseRemoteManifest(raw, manifestResult.finalUrl || location, patient);
  const locationHasPatientPlaceholder = /\{(?:patientId|externalPatientId|chartNo)\}/.test(source.location);
  const candidates: Candidate[] = [];
  const unscopedNames: string[] = [];
  const manifestOrigin = new URL(location).origin;
  for (const entry of parsed.entries) {
    const hasIdentity = Boolean(entry.patientId || entry.chartNo || entry.sourcePatientId || entry.patientName);
    // 身份判断必须在下载文件之前完成；不能先下载其他患者或归属不明的内容再丢弃。
    if (!hasIdentity && !locationHasPatientPlaceholder) {
      unscopedNames.push(entry.name);
      continue;
    }
    // 文件跨源时不发送清单服务的 Token，避免把 PACS 凭据泄露给第三方文件域名。
    const fileCredential = new URL(entry.url).origin === manifestOrigin ? source.credential : undefined;
    const file = await bridge.fetchIntegration!({ url: entry.url, credential: fileCredential, accept: '*/*', maxBytes: 2 * 1024 * 1024 * 1024 });
    if (!file.ok || !file.data) throw new Error(`${entry.name}：${file.error || '下载失败'}`);
    candidates.push({ name: entry.name, relativePath: entry.relativePath, buffer: file.data, remote: entry, size: file.data.byteLength });
  }
  return { candidates, mismatch: parsed.patientMismatch + unscopedNames.length, unscopedNames };
}

function normalizePathToken(value: string): string {
  return value.replace(/[\s^\\/]/g, '').toLocaleLowerCase('zh-CN');
}

function localFileToFile(candidate: Candidate): File {
  if (!candidate.buffer) throw new Error('文件内容尚未读取。');
  const file = new File([candidate.buffer], candidate.name, { lastModified: candidate.lastModified ?? Date.now(), type: 'application/octet-stream' });
  Object.defineProperty(file, 'webkitRelativePath', { value: candidate.relativePath });
  return file;
}

async function readLocalCandidates(source: IntegrationDataSource, patient: Patient): Promise<{ candidates: Candidate[]; truncated: boolean }> {
  const bridge = getDesktopIntegrationBridge();
  if (!bridge?.listLocalFiles || !bridge.readLocalFile) {
    throw new Error('当前为网页浏览器，不能直接读取磁盘或 UNC 路径。请使用桌面版，或改用“手动选择文件 / 文件夹”。');
  }
  const listed = await bridge.listLocalFiles(source.location, source.recursive);
  if (!listed.ok) throw new Error(listed.error || '读取目录失败。');
  const files = [...(listed.files ?? [])].sort((a, b) => b.lastModified - a.lastModified);
  const hasPatientScope = /\{(?:patientId|externalPatientId|chartNo)\}/.test(source.location);
  let prioritized = files;
  if (!hasPatientScope) {
    const tokens = [patient.name, patient.chartNo, patient.sourcePatientId].filter((value): value is string => Boolean(value && value.length >= 2)).map(normalizePathToken);
    const identityMatches = files.filter((file) => {
      const path = normalizePathToken(file.relativePath);
      return tokens.some((token) => path.includes(token));
    });
    // 共用目录优先处理路径中明确带有当前患者姓名/编号的文件，其余按最近修改时间补充，后续仍会再次核对 DICOM 身份。
    prioritized = [...identityMatches, ...files.filter((file) => !identityMatches.includes(file))];
  }
  return {
    candidates: prioritized.slice(0, MAX_FILES_PER_RUN).map((file: IntegrationLocalFile) => ({
      name: file.name, relativePath: file.relativePath, absolutePath: file.absolutePath,
      size: file.size, lastModified: file.lastModified,
    })),
    truncated: Boolean(listed.truncated) || files.length > MAX_FILES_PER_RUN,
  };
}

/** 手动测试只读取当前患者；没有患者上下文时不允许把整个目录自动导入。 */
export async function runVisitDataIngest(sourceId: string, encounterId: string, trigger: 'LEAVE' | 'MANUAL', actorId: string): Promise<IntegrationIngestRun> {
  const source = await db.integrationDataSources.get(sourceId);
  if (!source || !isActiveSource(source)) throw new Error('数据源不存在、已停用或已删除。');
  const encounter = await db.encounters.get(encounterId);
  if (!encounter || encounter.deletedAt) throw new Error('就诊记录不存在。');
  const patient = await db.patients.get(encounter.patientId);
  if (!patient || patient.deletedAt) throw new Error('患者档案不存在，不能自动读取第三方资料。');
  if (trigger === 'LEAVE' && !encounter.leftAt) throw new Error('仅在患者登记离店后执行自动读取。');

  const idempotencyKey = trigger === 'LEAVE'
    ? `${encounterId}:${sourceId}:${encounter.leftAt ?? ''}`
    : `${encounterId}:${sourceId}:manual:${nowIso()}`;
  const existing = await db.integrationIngestRuns.where('[sourceId+idempotencyKey]').equals([sourceId, idempotencyKey]).first();
  if (existing) return existing;
  if (activeRuns.has(idempotencyKey)) {
    const running = await db.integrationIngestRuns.where('[sourceId+idempotencyKey]').equals([sourceId, idempotencyKey]).first();
    if (running) return running;
  }
  activeRuns.add(idempotencyKey);

  const startedAt = nowIso();
  const run: IntegrationIngestRun = {
    ...baseFields(), sourceId, sourceName: source.name, encounterId, patientId: patient.id,
    trigger, idempotencyKey, status: 'RUNNING', startedAt,
    discovered: 0, imported: 0, skipped: 0, unmatched: 0, failed: 0,
  };
  try {
    await db.integrationIngestRuns.add(run);
  } catch (error) {
    // 多标签页/多终端同时触发时，复合唯一键保证同一离店事件只有一个执行记录。
    const raced = await db.integrationIngestRuns.where('[sourceId+idempotencyKey]').equals([sourceId, idempotencyKey]).first();
    activeRuns.delete(idempotencyKey);
    if (raced) return raced;
    throw error;
  }

  const errors: string[] = [];
  let mismatch = 0;
  try {
    const location = expandLocation(source.location, patient, encounter);
    let candidates: Candidate[];
    let unscopedNames: string[] = [];
    let localTruncated = false;
    if (source.kind === 'LOCAL_PATH') {
      const local = await readLocalCandidates({ ...source, location }, patient);
      candidates = local.candidates;
      localTruncated = local.truncated;
    } else {
      const remote = await readRemoteCandidates(source, location, patient);
      candidates = remote.candidates;
      mismatch = remote.mismatch;
      unscopedNames = remote.unscopedNames;
    }
    run.discovered = candidates.length + mismatch;
    run.unmatched = mismatch;
    if (unscopedNames.length) errors.push(...unscopedNames.map((name) => `${name}：网络清单未提供患者身份，且地址未限定患者，未下载。`));

    if (!candidates.length) {
      run.status = mismatch ? 'PARTIAL' : 'NO_DATA';
      run.message = mismatch ? `清单中 ${mismatch} 个文件属于其他患者或身份不明确，未下载归档。` : '目录或清单中没有可读取文件。';
    } else if (source.kind === 'LOCAL_PATH') {
      // 先检查身份，只自动归档唯一匹配当前患者的行；其余不下载内容、不猜测关联。
      const files = candidates.map(localFileToFileForInspection);
      const inspected = await inspectLocalImagingFiles(files, [patient]);
      for (let index = 0; index < candidates.length; index += 1) {
        const candidate = candidates[index];
        const row = inspected[index];
        // 通用影像/模型/PDF 不由 DICOM 检测器识别；其路径身份仍可用于匹配，不能因不在图片扩展名白名单而丢弃。
        const supportedAssetFormat = /\.(?:jpe?g|png|bmp|gif|webp|tiff?|dcm|dicom|stl|ply|obj|glb|gltf|zip|pdf)$/i.test(candidate.name);
        if (!row.include && !(supportedAssetFormat && row.issue?.startsWith('不支持的影像格式'))) {
          run.failed += 1; errors.push(`${candidate.name}：${row.issue || '格式不受支持'}`); continue;
        }
        const recognizedIdentity = Boolean(row.recognizedName || row.recognizedCode);
        let belongsToCurrent = row.patientId === patient.id && row.mode === 'EXISTING';
        const locationHasPatientPlaceholder = /\{(?:patientId|externalPatientId|chartNo)\}/.test(source.location);
        // 无目录/文件名身份的 DICOM 不能直接放行；先读取文件头核对患者，再决定是否读取完整文件。
        if (!belongsToCurrent && !recognizedIdentity && /\.(?:dcm|dicom)$/i.test(candidate.name)) {
          const bridge = getDesktopIntegrationBridge()!;
          const headerResult = await bridge.readLocalFile!(location, candidate.relativePath, 1024 * 1024);
          if (headerResult.ok && headerResult.data) {
            const headerFile = new File([headerResult.data], candidate.name, { lastModified: candidate.lastModified });
            const identity = await readDicomIdentity(headerFile);
            const sameName = identity?.name && identity.name.replace(/[\s^\\]/g, '').toLocaleLowerCase('zh-CN') === patient.name.toLocaleLowerCase('zh-CN');
            const sameCode = identity?.code && [patient.chartNo, patient.sourcePatientId].filter(Boolean).some((code) => code!.toLocaleLowerCase('zh-CN') === identity.code!.toLocaleLowerCase('zh-CN'));
            if (sameName || sameCode) {
              belongsToCurrent = true;
              row.examinedAt = identity?.examinedAt ?? row.examinedAt;
            } else if (identity?.name || identity?.code) {
              run.unmatched += 1;
              errors.push(`${candidate.name}：DICOM 患者与当前离店患者不一致，未读取完整文件`);
              continue;
            }
          }
        }
        if (!belongsToCurrent) {
          // 地址精确到当前患者目录时，允许无姓名/编号的文件直接归入当前就诊；否则必须能确认身份。
          if (!recognizedIdentity && locationHasPatientPlaceholder) row.patientId = patient.id;
          else {
            run.unmatched += 1;
            if (row.issue) errors.push(`${candidate.name}：${row.issue}`);
            continue;
          }
        }
        try {
          const bridge = getDesktopIntegrationBridge()!;
          const result = await bridge.readLocalFile!(location, candidate.relativePath);
          if (!result.ok || !result.data) throw new Error(result.error || '读取文件失败');
          const file = new File([result.data], candidate.name, { lastModified: candidate.lastModified, type: 'application/octet-stream' });
          const digest = await sha256(file);
          const duplicate = await db.assets.where('sha256').equals(digest).and((asset) => !asset.deletedAt && (asset.status === 'READY' || asset.status === 'NEEDS_MATCH') && asset.patientId === patient.id).first();
          if (duplicate) { run.skipped += 1; continue; }
          await importClinicalAsset({
            file, patientId: patient.id, encounterId: encounter.id, category: row.category,
            examinedAt: row.examinedAt, source: `第三方数据接入 · ${source.name}`,
            note: [`来源：${source.kind === 'LOCAL_PATH' ? '本机/共享目录' : '网络清单'} ${source.location}`, `相对路径：${candidate.relativePath}`, `离店自动读取批次：${run.id}`, '原始资料已归档，需医生核对；不自动生成诊断、病历或收费。'].join('\n'),
          }, actorId);
          run.imported += 1;
        } catch (error) {
          if ((error as { code?: string }).code === 'DUPLICATE_FILE') run.skipped += 1;
          else { run.failed += 1; errors.push(`${candidate.name}：${error instanceof Error ? error.message : '归档失败'}`); }
        }
      }
    } else {
      // 网络清单已经按患者身份过滤；地址带患者参数或清单身份一致时才关联本次就诊。
      for (const candidate of candidates) {
        try {
          const entry = candidate.remote!;
          const hasIdentity = Boolean(entry.patientId || entry.chartNo || entry.sourcePatientId || entry.patientName);
          const locationHasPatientPlaceholder = /\{(?:patientId|externalPatientId|chartNo)\}/.test(source.location);
          if (!hasIdentity && !locationHasPatientPlaceholder) {
            run.unmatched += 1;
            errors.push(`${candidate.name}：网络清单未提供患者身份，且地址未限定患者，未自动归档。`);
            continue;
          }
          const file = localFileToFile(candidate);
          const digest = await sha256(file);
          const duplicate = await db.assets.where('sha256').equals(digest).and((asset) => !asset.deletedAt && (asset.status === 'READY' || asset.status === 'NEEDS_MATCH') && asset.patientId === patient.id).first();
          if (duplicate) { run.skipped += 1; continue; }
          await importClinicalAsset({
            file, patientId: patient.id, encounterId: encounter.id,
            category: entry.category ?? suggestCategory(candidate.relativePath), examinedAt: entry.examinedAt ?? nowIso().slice(0, 10),
            source: `第三方数据接入 · ${source.name}`,
            note: [`来源：网络清单 ${source.location}`, `文件地址：${entry.url}`, `离店自动读取批次：${run.id}`, '原始资料已归档，需医生核对；不自动生成诊断、病历或收费。'].join('\n'),
          }, actorId);
          run.imported += 1;
        } catch (error) {
          if ((error as { code?: string }).code === 'DUPLICATE_FILE') run.skipped += 1;
          else { run.failed += 1; errors.push(`${candidate.name}：${error instanceof Error ? error.message : '归档失败'}`); }
        }
      }
    }

    if (run.status !== 'NO_DATA') {
      run.status = run.failed || run.unmatched || mismatch ? (run.imported || run.skipped ? 'PARTIAL' : run.failed ? 'FAILED' : 'PARTIAL') : 'SUCCESS';
      if (!run.imported && !run.skipped && !run.failed && run.unmatched) run.status = 'PARTIAL';
      run.message = `发现 ${run.discovered}，归档 ${run.imported}，重复跳过 ${run.skipped}，待核对 ${run.unmatched}，失败 ${run.failed}。${localTruncated ? '目录超过单次处理上限，仅优先处理前 200 个候选；如资料未出现，请用 {chartNo} 精确到患者目录后补读。' : ''}`;
    }
  } catch (error) {
    run.status = 'FAILED';
    run.message = error instanceof Error ? error.message : '读取数据源失败。';
    run.failed = Math.max(1, run.failed);
    errors.push(run.message);
  } finally {
    run.finishedAt = nowIso();
    run.errors = errors.slice(0, 30);
    await db.integrationIngestRuns.put(run);
    await db.integrationDataSources.update(source.id, { lastRunAt: run.finishedAt, lastRunStatus: run.status, updatedAt: nowIso() });
    try {
      await recordAudit({
        actorId, action: 'IMPORT', entityType: 'IntegrationIngestRun', entityId: run.id,
        summary: `第三方数据读取（${trigger === 'LEAVE' ? '离店自动' : '手动补读'}）：${source.name}；${run.message ?? run.status}`,
        after: { sourceId, encounterId, patientId: patient.id, status: run.status, discovered: run.discovered, imported: run.imported, skipped: run.skipped, unmatched: run.unmatched, failed: run.failed, errors: run.errors?.slice(0, 10) },
        result: run.status === 'FAILED' ? 'FAILED' : 'SUCCESS', source: 'IMPORT',
      });
    } catch (auditError) {
      console.error('第三方数据读取审计写入失败', auditError);
    }
    activeRuns.delete(idempotencyKey);
  }
  return run;
}

function localFileToFileForInspection(candidate: Candidate): File {
  // 仅使用路径和文件元信息进行身份识别，不提前读取大文件内容。
  const file = new File([], candidate.name, { lastModified: candidate.lastModified ?? Date.now() });
  Object.defineProperty(file, 'webkitRelativePath', { value: candidate.relativePath });
  return file;
}

/** 离店事务提交后调用；单个数据源失败不影响其他数据源，也不阻断界面操作。 */
export async function scheduleVisitDataIngest(encounter: Encounter, actorId: string): Promise<number> {
  if (!encounter.leftAt) return 0;
  const sources = await db.integrationDataSources.filter((source) => isActiveSource(source) && source.autoReadOnLeave).toArray();
  for (const source of sources) {
    const key = `${encounter.id}:${source.id}:${encounter.leftAt}`;
    if (activeRuns.has(key)) continue;
    void runVisitDataIngest(source.id, encounter.id, 'LEAVE', actorId).catch((error) => {
      console.error('离店后第三方资料读取失败', source.name, error);
    });
  }
  return sources.length;
}

export async function listRecentIngestRuns(limit = 30): Promise<IntegrationIngestRun[]> {
  return db.integrationIngestRuns.orderBy('startedAt').reverse().limit(limit).toArray();
}

export async function testIntegrationSourceLocation(source: IntegrationDataSource, patient: Patient, encounter: Encounter): Promise<{ ok: boolean; message: string }> {
  try {
    const location = expandLocation(source.location, patient, encounter);
    if (source.kind === 'LOCAL_PATH') {
      const local = await readLocalCandidates({ ...source, location }, patient);
      return { ok: true, message: `目录可读取，发现 ${local.candidates.length} 个候选文件；正式读取时仍会逐一核对患者身份。` };
    }
    const bridge = getDesktopIntegrationBridge();
    if (!bridge?.fetchIntegration) return { ok: false, message: '网页版不能测试任意网络地址，请在桌面版中操作。' };
    const result = await bridge.fetchIntegration({ url: location, credential: source.credential, accept: 'application/json', maxBytes: MAX_NETWORK_MANIFEST_BYTES });
    if (!result.ok || !result.data) return { ok: false, message: result.error || '连接失败' };
    const raw = JSON.parse(new TextDecoder().decode(result.data));
    const parsed = parseRemoteManifest(raw, result.finalUrl || location, patient);
    return { ok: true, message: `网络清单可读取，未明确属于其他患者的文件 ${parsed.entries.length} 项，明确属于其他患者 ${parsed.patientMismatch} 项；无身份文件在正式读取时还需地址已限定患者。` };
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : '连接测试失败' };
  }
}
