import * as XLSX from 'xlsx';
import { db } from '@/data/db';
import type { TreatmentItem } from '@/domain/types';
import { createId, nowIso, sha256 } from './id';
import { recordAudit } from './audit';
import { baseFields, BusinessError, queueUpsert, requirePermission } from './repository';
import {
  assertRegionId, getRegionalPrice, legacyMirrorFields, LEGACY_REGION_ID, TIANJIN_REGION_ID, priceRegionName,
  upsertRegionalPrice,
} from './technicalPriceRegionService';
import type { TechnicalPriceRegionId } from '@/domain/types';

export type PriceLevel = 1 | 2 | 3;
export type TechnicalPriceRow = TreatmentItem & { referencePriceVersion?: string };

export interface PriceImportRecord {
  rowNumber: number;
  officialCode: string;
  name: string;
  unit: string;
  level1Fen?: number;
  level2Fen?: number;
  level3Fen?: number;
  sourceRow?: number;
  categoryName?: string;
  pricingNote?: string;
  exclusions?: string;
}

export interface PriceImportPreviewRow extends PriceImportRecord {
  action: 'UPDATE' | 'CREATE' | 'ERROR' | 'SKIP';
  treatmentItemId?: string;
  matchedName?: string;
  message?: string;
}

export interface PriceImportPreview {
  version: string;
  regionId: TechnicalPriceRegionId;
  /** 从某条官方通知的附件进入预检时记录；普通本地上传为空。 */
  noticeId?: string;
  fileName: string;
  fileHash: string;
  rows: PriceImportPreviewRow[];
  updateCount: number;
  createCount: number;
  errorCount: number;
  skipCount: number;
  /** 绑定地区、文件摘要、统计及全部预检行，防止确认前篡改目标地区或匹配结果。 */
  bindingHash: string;
}

const HEADERS = {
  officialCode: ['官方编码', '项目编码', '医保编码', '编码'],
  name: ['项目名称', '名称', '收费项目名称'],
  unit: ['单位', '计价单位'],
  level1: ['一级价格', '一级价', '一级医院价格', '一级医疗机构价格', '一级参考价'],
  level2: ['二级价格', '二级价', '二级医院价格', '二级医疗机构价格', '二级参考价'],
  level3: ['三级价格', '三级价', '三级医院价格', '三级医疗机构价格', '三级参考价'],
  sourceRow: ['来源行', '原表行号', '源行号'],
  category: ['分类', '收费分类', '建议分类'],
  pricingNote: ['计价说明', '价格说明', '医保备注'],
  exclusions: ['除外内容', '耗材除外内容', '可另收内容'],
} as const;

export function normalizePriceText(value: unknown): string {
  return String(value ?? '').replace(/\uFEFF/g, '').trim();
}

export function normalizePriceName(value: string): string {
  return value.replace(/[\s\-—_（）()【】\[\]]/g, '').toLowerCase();
}

export function parsePriceYuan(value: unknown): number | undefined {
  if (value === undefined || value === null) return undefined;
  let text = normalizePriceText(value);
  if (!text || /未定价|市场调节|暂无|无数字|待定|面议/.test(text)) return undefined;
  text = text.replace(/[,，¥￥元]/g, '').replace(/\/.*$/, '').trim();
  if (!text || !/^\d+(?:\.\d{1,2})?$/.test(text)) return undefined;
  const yuan = Number(text);
  if (!Number.isFinite(yuan) || yuan > 1000000) return undefined;
  return Math.round(yuan * 100);
}

function headerIndex(headers: string[], aliases: readonly string[]): number {
  return headers.findIndex((header) => aliases.some((alias) => header.replace(/\s/g, '') === alias.replace(/\s/g, '')));
}

function cell(row: unknown[], index: number): unknown {
  return index >= 0 ? row[index] : '';
}

export async function readPriceBookFile(file: File): Promise<{ records: PriceImportRecord[]; sheetName: string }> {
  if (!/\.(xlsx|xls|csv)$/i.test(file.name)) {
    throw new BusinessError('PRICE_FILE_FORMAT', '请上传 .xlsx、.xls 或 .csv 价格表。');
  }
  const buffer = await file.arrayBuffer();
  const workbook = XLSX.read(buffer, { type: 'array', cellDates: false });
  const preferred = workbook.SheetNames.find((name) => /技术|医疗|收费|物价|价格/.test(name)) ?? workbook.SheetNames[0];
  if (!preferred) throw new BusinessError('PRICE_FILE_EMPTY', '文件中没有工作表。');
  const matrix = XLSX.utils.sheet_to_json<unknown[]>(workbook.Sheets[preferred], {
    header: 1, raw: false, defval: '', blankrows: false,
  });
  const headerRowIndex = matrix.findIndex((row) => {
    const headers = row.map((cell) => normalizePriceText(cell));
    return headerIndex(headers, HEADERS.name) >= 0
      && (headerIndex(headers, HEADERS.officialCode) >= 0 || HEADERS.level1.some((alias) => headerIndex(headers, [alias]) >= 0));
  });
  if (headerRowIndex < 0) {
    throw new BusinessError('PRICE_HEADER_NOT_FOUND', '未识别到表头。请使用模板，至少包含“项目名称”和“官方编码/一级价格”等列。');
  }
  const headers = matrix[headerRowIndex].map((cell) => normalizePriceText(cell));
  const indexes = Object.fromEntries(Object.entries(HEADERS).map(([key, aliases]) => [key, headerIndex(headers, aliases)]));
  const records: PriceImportRecord[] = [];
  matrix.slice(headerRowIndex + 1).forEach((row, offset) => {
    const name = normalizePriceText(cell(row, indexes.name));
    const officialCode = normalizePriceText(cell(row, indexes.officialCode));
    if (!name && !officialCode) return;
    const sourceRowValue = Number(normalizePriceText(cell(row, indexes.sourceRow)));
    records.push({
      rowNumber: headerRowIndex + offset + 2,
      officialCode,
      name,
      unit: normalizePriceText(cell(row, indexes.unit)) || '次',
      level1Fen: parsePriceYuan(cell(row, indexes.level1)),
      level2Fen: parsePriceYuan(cell(row, indexes.level2)),
      level3Fen: parsePriceYuan(cell(row, indexes.level3)),
      sourceRow: Number.isInteger(sourceRowValue) && sourceRowValue > 0 ? sourceRowValue : undefined,
      categoryName: normalizePriceText(cell(row, indexes.category)) || undefined,
      pricingNote: normalizePriceText(cell(row, indexes.pricingNote)) || undefined,
      exclusions: normalizePriceText(cell(row, indexes.exclusions)) || undefined,
    });
  });
  if (!records.length) throw new BusinessError('PRICE_FILE_NO_ROWS', '表头下没有可导入的价格项目。');
  return { records, sheetName: preferred };
}

export async function buildPriceImportPreview(
  file: File,
  actorId: string,
  regionId: TechnicalPriceRegionId = LEGACY_REGION_ID,
  noticeId?: string,
): Promise<PriceImportPreview> {
  await requirePriceAdmin(actorId);
  assertRegionId(regionId);
  let linkedNoticeId: string | undefined;
  if (noticeId !== undefined) {
    if (typeof noticeId !== 'string' || !noticeId) throw new BusinessError('PRICE_NOTICE_INVALID', '官方通知来源无效，请重新打开附件。');
    if (regionId !== TIANJIN_REGION_ID) throw new BusinessError('PRICE_NOTICE_REGION', '只有天津官方通知可以关联到天津地区导入。');
    const notice = await db.officialPriceNotices.get(noticeId);
    if (!notice || notice.regionId !== regionId) throw new BusinessError('PRICE_NOTICE_INVALID', '官方通知不存在或地区不匹配，请刷新后重试。');
    linkedNoticeId = notice.id;
  }
  const { records } = await readPriceBookFile(file);
  const items = await db.treatmentItems.toArray();
  const consumed = new Set<string>();
  const rows: PriceImportPreviewRow[] = records.map((record) => {
    if (!record.name) return { ...record, action: 'ERROR', message: '缺少项目名称。' };
    if (record.level1Fen === undefined && record.level2Fen === undefined && record.level3Fen === undefined) {
      const matchedByCodeOrName = items.some((item) => normalizePriceName(item.name) === normalizePriceName(record.name));
      return {
        ...record, action: 'SKIP',
        message: matchedByCodeOrName ? '官方无数字价格：保留原参考价和当前售价，需人工补价；本行不更新。' : '官方无数字价格：新增时不创建0元项目；请人工确认政策后单独新增。',
      };
    }
    const code = record.officialCode.replace(/\s/g, '').toLowerCase();
    const name = normalizePriceName(record.name);
    const matches = items.filter((item) => {
      if (item.kind === 'CONSUMABLE' || item.kind === 'PRODUCT' || item.kind === 'MEMBERSHIP') return false;
      if (record.sourceRow && item.sourceRow === record.sourceRow && item.priceBookVersion) return true;
      const official = (item.officialCode || item.code).replace(/\s/g, '').toLowerCase();
      if (code && official === code) return true;
      return normalizePriceName(item.name) === name;
    });
    const available = matches.filter((item) => !consumed.has(item.id));
    if (available.length > 1) {
      return { ...record, action: 'ERROR', message: `匹配到${available.length}个现有项目，请使用唯一官方编码或来源行，避免误改。` };
    }
    const matched = available[0];
    if (matched) {
      consumed.add(matched.id);
      return { ...record, action: 'UPDATE', treatmentItemId: matched.id, matchedName: matched.name };
    }
    if (matches.length) return { ...record, action: 'ERROR', message: '同一文件内重复匹配到已占用项目，请合并重复行或补充唯一来源行。' };
    return { ...record, action: 'CREATE' };
  });
  const version = `price-upload-${nowIso().replace(/\D/g, '').slice(0, 14)}-${createId().slice(-5)}`;
  let fileHash = '';
  try { fileHash = (await sha256(file)).toUpperCase(); } catch { fileHash = ''; }
  const counts = {
    updateCount: rows.filter((row) => row.action === 'UPDATE').length,
    createCount: rows.filter((row) => row.action === 'CREATE').length,
    errorCount: rows.filter((row) => row.action === 'ERROR').length,
    skipCount: rows.filter((row) => row.action === 'SKIP').length,
  };
  const unsigned = { version, regionId, noticeId: linkedNoticeId, fileName: file.name, fileHash, rows, ...counts };
  return { ...unsigned, bindingHash: await hashPreviewBinding(unsigned) };
}

type PricePreviewBindingInput = Omit<PriceImportPreview, 'bindingHash'>;

async function hashPreviewBinding(preview: PricePreviewBindingInput): Promise<string> {
  // 这是完整性校验而非密钥签名；确认时重算，阻止普通状态篡改。攻击者若同时改哈希仍会经过项目现状复核与权限校验。
  const canonical = JSON.stringify({
    version: preview.version,
    regionId: preview.regionId,
    noticeId: preview.noticeId ?? null,
    fileName: preview.fileName,
    fileHash: preview.fileHash,
    updateCount: preview.updateCount,
    createCount: preview.createCount,
    errorCount: preview.errorCount,
    skipCount: preview.skipCount,
    rows: preview.rows.map((row) => row && typeof row === 'object' ? [
      row.rowNumber, row.officialCode, row.name, row.unit,
      row.level1Fen, row.level2Fen, row.level3Fen, row.sourceRow,
      row.categoryName, row.pricingNote, row.exclusions,
      row.action, row.treatmentItemId, row.matchedName, row.message,
    ] : null),
  });
  return (await sha256(new Blob([canonical]))).toUpperCase();
}

async function requirePriceAdmin(actorId: string): Promise<void> {
  await requirePermission(actorId, 'action.labPriceManage', '只有被授权维护加工厂价格的员工可以上传或批量采用技术价格。');
}

async function validatePriceImportPreview(preview: PriceImportPreview): Promise<void> {
  if (!preview || !/^price-upload-[\w-]+$/.test(preview.version ?? '') || !Array.isArray(preview.rows)) {
    throw new BusinessError('PRICE_IMPORT_PREVIEW_INVALID', '价格预检结果无效，请重新上传文件。');
  }
  assertRegionId(preview.regionId);
  if (typeof preview.fileName !== 'string' || !preview.fileName || typeof preview.fileHash !== 'string'
    || (preview.noticeId !== undefined && (typeof preview.noticeId !== 'string' || !preview.noticeId))
    || typeof preview.bindingHash !== 'string' || !Number.isInteger(preview.updateCount)
    || !Number.isInteger(preview.createCount) || !Number.isInteger(preview.errorCount)
    || !Number.isInteger(preview.skipCount)) {
    throw new BusinessError('PRICE_IMPORT_PREVIEW_INVALID', '预检信息不完整，请重新上传文件。');
  }
  const count = (action: string) => preview.rows.filter((row) => row?.action === action).length;
  if (preview.updateCount !== count('UPDATE') || preview.createCount !== count('CREATE')
    || preview.errorCount !== count('ERROR') || preview.skipCount !== count('SKIP')) {
    throw new BusinessError('PRICE_IMPORT_PREVIEW_INVALID', '预检统计已被改动，请重新上传文件。');
  }
  for (const row of preview.rows) {
    if (!row || typeof row !== 'object' || !Number.isInteger(row.rowNumber)
      || (row.action !== 'ERROR' && !row.name) || !['UPDATE', 'CREATE', 'ERROR', 'SKIP'].includes(row.action)) {
      throw new BusinessError('PRICE_IMPORT_PREVIEW_INVALID', '预检行不完整，请重新上传文件。');
    }
    for (const value of [row.level1Fen, row.level2Fen, row.level3Fen]) {
      if (value !== undefined && (!Number.isInteger(value) || value <= 0)) {
        throw new BusinessError('PRICE_IMPORT_PREVIEW_INVALID', `第${row.rowNumber}行价格无效，请重新上传文件。`);
      }
    }
    if (row.action === 'UPDATE' && (!row.treatmentItemId || !row.matchedName)) {
      throw new BusinessError('PRICE_IMPORT_PREVIEW_INVALID', `第${row.rowNumber}行缺少匹配项目，请重新预检。`);
    }
  }
  if (!/^(?:[A-F0-9]{64}|FNV1A-[A-F0-9]{1,8})$/.test(preview.bindingHash ?? '')
    || await hashPreviewBinding(preview) !== preview.bindingHash) {
    throw new BusinessError('PRICE_IMPORT_PREVIEW_INVALID', '预检内容或目标地区已被改动，请重新上传文件。');
  }
}

export async function commitPriceImport(preview: PriceImportPreview, actorId: string): Promise<{ updated: number; created: number }> {
  await requirePriceAdmin(actorId);
  await validatePriceImportPreview(preview);
  const valid = preview.rows.filter((row) => row.action === 'UPDATE' || row.action === 'CREATE');
  if (!valid.length) throw new BusinessError('PRICE_IMPORT_EMPTY', '没有可导入的有效行。');
  if (preview.rows.some((row) => row.action === 'ERROR')) {
    throw new BusinessError('PRICE_IMPORT_HAS_ERRORS', '仍有错误行，请移除或修正后重新预检；不会只导入部分数据。');
  }
  return db.transaction('rw', [db.treatmentItems, db.technicalRegionalPrices, db.technicalPriceBatches, db.officialPriceNotices, db.chargeCategories, db.outbox, db.auditEvents, db.meta], async () => {
    const existingBatch = await db.meta.get(`technicalPrice.import.${preview.version}`);
    if (existingBatch) {
      const saved = JSON.parse(existingBatch.value) as { updated?: number; created?: number };
      if (Number.isInteger(saved.updated) && Number.isInteger(saved.created)) {
        return { updated: saved.updated!, created: saved.created! };
      }
    }
    const timestamp = nowIso();
    let linkedNotice: { id: string; regionId: string; syncVersion: number } | undefined;
    if (preview.noticeId) {
      const notice = await db.officialPriceNotices.get(preview.noticeId);
      if (!notice || notice.regionId !== preview.regionId) {
        throw new BusinessError('PRICE_NOTICE_INVALID', '关联的官方通知已不存在或地区不匹配，整批未导入，请重新从通知附件开始预检。');
      }
      linkedNotice = notice;
    }
    const categories = await db.chargeCategories.toArray();
    const occupiedCodes = new Set((await db.treatmentItems.toArray()).map((item) => item.code.toLowerCase()));
    const occupiedNames = new Set((await db.treatmentItems.toArray()).map((item) => normalizePriceName(item.name)));
    let updated = 0;
    let created = 0;
    for (const row of valid) {
      if (row.action === 'UPDATE') {
        const before = await db.treatmentItems.get(row.treatmentItemId!);
        if (!before) throw new BusinessError('PRICE_IMPORT_ITEM_MISSING', `第${row.rowNumber}行匹配项目已被删除，整批已回滚，请重新上传预检。`);
        if (before.name !== row.matchedName) throw new BusinessError('PRICE_IMPORT_ITEM_CHANGED', `第${row.rowNumber}行项目名称已变化，整批未写入，请重新上传预检。`);
        const previousRegion = await getRegionalPrice(preview.regionId, before.id);
        const { price: regional } = await upsertRegionalPrice(preview.regionId, {
          treatmentItemId: before.id,
          level1PriceFen: row.level1Fen ?? previousRegion?.level1PriceFen,
          level2PriceFen: row.level2Fen ?? previousRegion?.level2PriceFen,
          level3PriceFen: row.level3Fen ?? previousRegion?.level3PriceFen,
          sourceRow: row.sourceRow ?? previousRegion?.sourceRow
            ?? (preview.regionId === LEGACY_REGION_ID ? before.sourceRow : undefined),
          sourceFileHash: preview.fileHash || previousRegion?.sourceFileHash,
          referencePriceVersion: preview.version,
          referencePriceUpdatedAt: timestamp,
          pricingNote: row.pricingNote ?? previousRegion?.pricingNote
            ?? (preview.regionId === LEGACY_REGION_ID ? before.pricingNote : undefined),
          exclusions: row.exclusions ?? previousRegion?.exclusions
            ?? (preview.regionId === LEGACY_REGION_ID ? before.exclusions : undefined),
          noticeId: preview.noticeId ?? previousRegion?.noticeId,
        }, timestamp);
        let saved = before;
        if (preview.regionId === LEGACY_REGION_ID) {
          saved = {
            ...before,
            ...legacyMirrorFields(regional),
            updatedAt: timestamp,
            syncVersion: before.syncVersion + 1,
          };
          await db.treatmentItems.put(saved);
          await queueUpsert('TreatmentItem', saved);
        }
        updated += 1;
      } else {
        const code = row.officialCode || `UPLOAD-${row.rowNumber}`;
        if (occupiedCodes.has(code.toLowerCase()) || occupiedNames.has(normalizePriceName(row.name))) {
          throw new BusinessError('PRICE_IMPORT_CREATE_CONFLICT', `第${row.rowNumber}行已存在同名/同编码项目，整批未写入，请重新上传预检。`);
        }
        let category = categories.find((item) => item.name === row.categoryName);
        if (!category) category = categories.find((item) => /检查|综合/.test(item.name)) ?? categories[0];
        if (!category) throw new BusinessError('PRICE_CATEGORY_REQUIRED', '请先建立收费分类，再上传新价格项目。');
        const sortOrder = await db.treatmentItems.count();
        const item: TreatmentItem = {
          ...baseFields(),
          category: category.id,
          code,
          officialCode: row.officialCode || undefined,
          name: row.name,
          unit: row.unit || '次',
          price: 0,
          active: false,
          sortOrder,
          allowItemDiscount: true,
          allowOrderDiscount: true,
          allowMembershipDiscount: true,
          kind: 'SERVICE',
          reviewStatus: 'PRICE_PENDING',
          sourceRow: row.sourceRow,
          sourcePriceText: [row.level1Fen, row.level2Fen, row.level3Fen].map((v) => v === undefined ? '' : (v / 100).toFixed(2)).join(' / '),
          ...(preview.regionId === LEGACY_REGION_ID ? {
            level1PriceFen: row.level1Fen,
            level2PriceFen: row.level2Fen,
            level3PriceFen: row.level3Fen,
            referencePriceVersion: preview.version,
            referencePriceUpdatedAt: timestamp,
            pricingNote: row.pricingNote,
            exclusions: row.exclusions,
          } : {}),
        };
        await db.treatmentItems.add(item);
        await upsertRegionalPrice(preview.regionId, {
          treatmentItemId: item.id,
          level1PriceFen: row.level1Fen,
          level2PriceFen: row.level2Fen,
          level3PriceFen: row.level3Fen,
          sourceRow: row.sourceRow,
          sourceFileHash: preview.fileHash || undefined,
          referencePriceVersion: preview.version,
          referencePriceUpdatedAt: timestamp,
          pricingNote: row.pricingNote,
          exclusions: row.exclusions,
          noticeId: preview.noticeId,
        }, timestamp);
        occupiedCodes.add(code.toLowerCase());
        occupiedNames.add(normalizePriceName(item.name));
        await queueUpsert('TreatmentItem', item);
        created += 1;
      }
    }
    const batch = {
      ...baseFields(),
      regionId: preview.regionId,
      version: preview.version,
      fileName: preview.fileName,
      fileHash: preview.fileHash,
      actorId,
      updated,
      created,
      skipped: preview.skipCount,
      importedAt: timestamp,
      noticeId: preview.noticeId,
      createdAt: timestamp,
      updatedAt: timestamp,
    };
    await db.technicalPriceBatches.add(batch);
    if (linkedNotice) {
      await db.officialPriceNotices.update(linkedNotice.id, {
        importedBatchId: batch.id,
        updatedAt: timestamp,
        syncVersion: linkedNotice.syncVersion + 1,
      });
    }
    await db.meta.put({ key: `technicalPrice.import.${preview.version}`, value: JSON.stringify({ regionId: preview.regionId, noticeId: preview.noticeId, fileName: preview.fileName, fileHash: preview.fileHash, at: timestamp, updated, created, actorId, batchId: batch.id }) });
    await recordAudit({ actorId, action: 'IMPORT', entityType: 'TechnicalPriceBook', entityId: preview.version, summary: `上传${priceRegionName(preview.regionId)}技术价格 ${preview.fileName}：更新参考价${updated}项，新增待定价${created}项`, metadata: { regionId: preview.regionId, noticeId: preview.noticeId, fileName: preview.fileName, fileHash: preview.fileHash, version: preview.version, previewJson: JSON.stringify(preview) } });
    return { updated, created };
  });
}

export async function adoptTechnicalPrices(
  items: Array<{ id: string; expectedPrice: number; priceFen: number }>,
  level: PriceLevel,
  actorId: string,
  regionId: TechnicalPriceRegionId = LEGACY_REGION_ID,
): Promise<number> {
  await requirePriceAdmin(actorId);
  assertRegionId(regionId);
  if (!items.length) throw new BusinessError('PRICE_ADOPT_EMPTY', '请选择有有效参考价的项目。');
  return db.transaction('rw', [db.treatmentItems, db.technicalRegionalPrices, db.outbox, db.auditEvents], async () => {
    const timestamp = nowIso();
    let adopted = 0;
    for (const selection of items) {
      const before = await db.treatmentItems.get(selection.id);
      if (!before) throw new BusinessError('PRICE_ADOPT_ITEM_MISSING', '项目已被删除，整批未采用，请刷新后重试。');
      if (before.price !== selection.expectedPrice) {
        throw new BusinessError('PRICE_ADOPT_CONFLICT', `「${before.name}」当前售价已变化，整批未采用，请刷新预览后重试。`);
      }
      let regional = await getRegionalPrice(regionId, before.id);
      if (!regional && regionId === LEGACY_REGION_ID) {
        // 兼容未跑初始化的直接服务调用/旧测试夹具；天津绝不从旧字段回退。
        const migrated = await upsertRegionalPrice(LEGACY_REGION_ID, {
          treatmentItemId: before.id,
          level1PriceFen: before.level1PriceFen,
          level2PriceFen: before.level2PriceFen,
          level3PriceFen: before.level3PriceFen,
          sourceRow: before.sourceRow,
          sourceFileHash: before.sourceFileHash,
          referencePriceVersion: before.referencePriceVersion ?? before.priceBookVersion,
          referencePriceUpdatedAt: before.referencePriceUpdatedAt,
          pricingNote: before.pricingNote,
          exclusions: before.exclusions,
        }, timestamp);
        regional = migrated.price;
      }
      const authoritativeFen = regional?.[`level${level}PriceFen` as const];
      if (!Number.isInteger(authoritativeFen) || (authoritativeFen ?? 0) <= 0
        || authoritativeFen !== selection.priceFen) {
        throw new BusinessError('PRICE_ADOPT_INVALID', `「${before.name}」在${priceRegionName(regionId)}没有有效的正数${level}级价格，或参考价已变化，整批未采用。`);
      }
      const price = authoritativeFen / 100;
      const referencePriceVersion = regional?.referencePriceVersion;
      const saved: TreatmentItem = {
        ...before,
        price,
        clinicPriceLevel: level,
        priceAdoptedAt: timestamp,
        reviewStatus: before.reviewStatus === 'PRICE_PENDING' ? (before.priceBookVersion ? 'OFFICIAL' : 'CLINIC_CUSTOM') : before.reviewStatus,
        catalogReviewedAt: before.reviewStatus === 'PRICE_PENDING' ? timestamp : before.catalogReviewedAt,
        updatedAt: timestamp,
        syncVersion: before.syncVersion + 1,
      };
      await db.treatmentItems.put(saved);
      await queueUpsert('TreatmentItem', saved);
      await recordAudit({ actorId, action: 'UPDATE', entityType: 'TreatmentItem', entityId: before.id, summary: `采用${priceRegionName(regionId)}${level}级技术价格：${before.name} ¥${before.price} → ¥${price}`, before: { price: before.price, reviewStatus: before.reviewStatus }, after: { price: saved.price, reviewStatus: saved.reviewStatus, clinicPriceLevel: level, regionId, referencePriceVersion } });
      adopted += 1;
    }
    return adopted;
  });
}
