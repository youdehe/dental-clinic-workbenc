import { db } from '@/data/db';
import type {
  ID,
  OfficialPriceNotice,
  TechnicalPriceSyncState,
} from '@/domain/types';
import { createId, nowIso } from './id';
import { baseFields, requirePermission } from './repository';
import { recordAudit } from './audit';
import {
  isOfficialTianjinPriceUrl,
  OFFICIAL_PRICE_LIST_URL,
  parseOfficialNoticeDetail,
  parseOfficialNoticeList,
  TIANJIN_OFFICIAL_PRICE_LIST_URL,
  type OfficialNoticeDetail,
  type OfficialNoticeListItem,
} from './officialPriceSource';

export {
  isOfficialTianjinPriceUrl,
  OFFICIAL_PRICE_LIST_URL,
  parseOfficialNoticeDetail,
  parseOfficialNoticeList,
  TIANJIN_OFFICIAL_PRICE_LIST_URL,
} from './officialPriceSource';
export type { OfficialNoticeDetail, OfficialNoticeListItem } from './officialPriceSource';

export const TIANJIN_PRICE_REGION_ID = 'TIANJIN' as const;
export const PRICE_SYNC_EPOCH_META_KEY = 'technicalPrice.syncEpoch.v1';
export const DEFAULT_PRICE_SYNC_INTERVAL_HOURS = 12;
const MAX_HTML_BYTES = 3_000_000;
const REQUEST_TIMEOUT_MS = 18_000;

export interface OfficialPriceCheckOptions {
  /** 手动检查绕过 12 小时限频；进行中的检查仍会复用同一个 Promise。 */
  force?: boolean;
  /** 手动操作人；提供时写一条检查结果审计。启动自动检查留空，不伪造员工操作。 */
  actorId?: string;
  /** 仅用于本地测试或受控适配；URL 在调用前后仍会经过官方域名校验。 */
  fetchHtml?: OfficialPriceHtmlFetcher;
}

export interface OfficialPriceCheckResult {
  ok: boolean;
  skipped?: boolean;
  /** 本次新入库的通知数；跳过或失败时为 0。 */
  newCount: number;
  /** 当前本机保存的天津价格通知总数（不是本次列表页的条数）。 */
  totalCount: number;
  checkedAt?: string;
  error?: string;
}

export interface FetchedOfficialPriceHtml {
  html: string;
  finalUrl?: string;
}

export type OfficialPriceHtmlFetcher = (
  url: string,
) => Promise<string | FetchedOfficialPriceHtml>;

interface DesktopPolicyBridge {
  fetchOfficialPolicy?: (url: string) => Promise<{
    ok: boolean;
    finalUrl?: string;
    html?: string;
    error?: string;
  }>;
}

let inFlightCheck: Promise<OfficialPriceCheckResult> | null = null;

function errorMessage(error: unknown): string {
  return error instanceof Error && error.message.trim()
    ? error.message.trim().slice(0, 500)
    : '读取官方价格通知失败，请稍后重试或打开官方原文核对。';
}

function networkErrorMessage(error: unknown, subject: '列表' | '详情' | '页面'): string {
  const name = typeof error === 'object' && error !== null && 'name' in error
    ? String((error as { name?: unknown }).name ?? '')
    : error instanceof Error ? error.name : '';
  const message = error instanceof Error
    ? error.message
    : typeof error === 'object' && error !== null && 'message' in error
      ? String((error as { message?: unknown }).message ?? '')
      : '';
  if (name === 'AbortError' || name === 'TimeoutError') {
    return '连接天津市医保局官方网站超时，请稍后重试或打开官方原文核对；原有通知未改变。';
  }
  if (name === 'TypeError' || /failed to fetch|networkerror|load failed/i.test(message)) {
    return `浏览器因跨域或网络限制未能读取官方通知${subject}。请使用桌面版，或打开官方原文手动核对；原有通知未改变，门诊价格和历史账单不受影响。`;
  }
  return errorMessage(error);
}

function utf8ByteLength(value: string): number {
  return new TextEncoder().encode(value).byteLength;
}

function assertHtmlSize(html: string): void {
  if (utf8ByteLength(html) > MAX_HTML_BYTES) {
    throw new Error('官方页面超过 3 MB，已停止解析；请打开官方原文核对。');
  }
}

async function readResponseHtml(response: Response): Promise<string> {
  const contentLength = Number(response.headers?.get('content-length') ?? 0);
  if (Number.isFinite(contentLength) && contentLength > MAX_HTML_BYTES) {
    throw new Error('官方页面超过 3 MB，已停止读取；请打开官方原文核对。');
  }

  const body = response.body;
  if (body?.getReader) {
    const reader = body.getReader();
    const decoder = new TextDecoder('utf-8');
    const chunks: string[] = [];
    let size = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > MAX_HTML_BYTES) {
          await reader.cancel().catch(() => undefined);
          throw new Error('官方页面超过 3 MB，已停止读取；请打开官方原文核对。');
        }
        chunks.push(decoder.decode(value, { stream: true }));
      }
      chunks.push(decoder.decode());
      return chunks.join('');
    } finally {
      reader.releaseLock?.();
    }
  }

  const html = await response.text();
  assertHtmlSize(html);
  return html;
}

async function fetchOfficialHtml(url: string): Promise<FetchedOfficialPriceHtml> {
  if (!isOfficialTianjinPriceUrl(url)) {
    throw new Error('仅允许读取天津市医保局官方 HTTPS 页面。');
  }

  const bridge = typeof window !== 'undefined'
    ? (window as unknown as { clinicDesktop?: DesktopPolicyBridge }).clinicDesktop?.fetchOfficialPolicy
    : undefined;
  if (bridge) {
    const result = await bridge(url);
    if (!result.ok || typeof result.html !== 'string') {
      throw new Error(result.error || '桌面端未能读取官方政务公开页面。');
    }
    const finalUrl = result.finalUrl || url;
    if (!isOfficialTianjinPriceUrl(finalUrl)) {
      throw new Error('页面跳转到了非天津医保局官方允许域名，已停止读取。');
    }
    assertHtmlSize(result.html);
    return { html: result.html, finalUrl };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const response = await fetch(url, {
      method: 'GET',
      signal: controller.signal,
      credentials: 'omit',
      redirect: 'follow',
      referrerPolicy: 'no-referrer',
      headers: { Accept: 'text/html,application/xhtml+xml,text/plain' },
    });
    if (!response.ok) throw new Error(`官方网站返回 HTTP ${response.status}，请稍后重试或打开原文核对。`);
    const finalUrl = response.url || url;
    if (!isOfficialTianjinPriceUrl(finalUrl)) {
      throw new Error('页面跳转到了非天津医保局官方允许域名，已停止读取。');
    }
    const html = await readResponseHtml(response);
    return { html, finalUrl };
  } catch (error) {
    throw new Error(networkErrorMessage(error, '页面'), { cause: error });
  } finally {
    clearTimeout(timer);
  }
}

async function fetchWithInjectedAdapter(
  url: string,
  adapter?: OfficialPriceHtmlFetcher,
): Promise<FetchedOfficialPriceHtml> {
  // 固定入口与数据库通知都必须先过白名单；注入适配器不能成为任意 URL 代理。
  if (!isOfficialTianjinPriceUrl(url)) {
    throw new Error('仅允许读取天津市医保局官方 HTTPS 页面。');
  }
  if (!adapter) return fetchOfficialHtml(url);

  const result = await adapter(url);
  const html = typeof result === 'string' ? result : result.html;
  const finalUrl = typeof result === 'string' ? url : (result.finalUrl || url);
  if (typeof html !== 'string') throw new Error('官方页面读取结果无效。');
  if (!isOfficialTianjinPriceUrl(finalUrl)) {
    throw new Error('页面跳转到了非天津医保局官方允许域名，已停止读取。');
  }
  assertHtmlSize(html);
  return { html, finalUrl };
}

function newSyncState(): TechnicalPriceSyncState {
  const timestamp = nowIso();
  return {
    ...baseFields(),
    id: 'technical-price-sync-TIANJIN',
    regionId: TIANJIN_PRICE_REGION_ID,
    autoCheckEnabled: true,
    intervalHours: DEFAULT_PRICE_SYNC_INTERVAL_HOURS,
    lastCheckedUrl: OFFICIAL_PRICE_LIST_URL,
    createdAt: timestamp,
    updatedAt: timestamp,
  };
}

/** 获取天津同步状态；首次调用建立默认 12 小时、启用自动检查的本机设置。 */
export async function getOrCreatePriceSyncState(): Promise<TechnicalPriceSyncState> {
  return db.transaction('rw', db.technicalPriceSyncStates, async () => {
    const existing = await db.technicalPriceSyncStates
      .where('regionId')
      .equals(TIANJIN_PRICE_REGION_ID)
      .first();
    if (existing) return existing;
    const created = newSyncState();
    await db.technicalPriceSyncStates.put(created);
    return created;
  });
}

async function patchSyncState(
  id: ID,
  patch: Partial<Omit<TechnicalPriceSyncState, 'id' | 'regionId'>>,
  expectedEpoch?: number,
): Promise<void> {
  await db.transaction('rw', [db.technicalPriceSyncStates, db.meta], async () => {
    if (expectedEpoch !== undefined && await currentSyncEpoch() !== expectedEpoch) throw new StalePriceSyncEpochError();
    const current = await db.technicalPriceSyncStates.get(id);
    if (!current) return;
    const timestamp = nowIso();
    await db.technicalPriceSyncStates.put({
      ...current,
      ...patch,
      id: current.id,
      regionId: current.regionId,
      updatedAt: timestamp,
      syncVersion: (current.syncVersion || 0) + 1,
    });
  });
}

/** 保存自动检查开关；仅被授权维护技术价格的员工可修改，并记录审计。 */
export async function setAutomaticPriceSyncEnabled(enabled: boolean, actorId: string): Promise<TechnicalPriceSyncState> {
  const actor = await requirePermission(actorId, 'action.labPriceManage', '只有被授权维护技术价格的员工可以修改官方更新自动检查设置。');
  const next = await db.transaction('rw', db.technicalPriceSyncStates, async () => {
    const existing = await db.technicalPriceSyncStates
      .where('regionId')
      .equals(TIANJIN_PRICE_REGION_ID)
      .first();
    const state = existing ?? newSyncState();
    const timestamp = nowIso();
    const next: TechnicalPriceSyncState = {
      ...state,
      autoCheckEnabled: enabled,
      updatedAt: timestamp,
      syncVersion: (state.syncVersion || 0) + 1,
    };
    await db.technicalPriceSyncStates.put(next);
    return next;
  });
  await recordAudit({
    actorId: actor.id, action: 'UPDATE', entityType: 'TechnicalPriceSyncState', entityId: next.id,
    summary: `${next.autoCheckEnabled ? '开启' : '关闭'}天津官方价格通知自动检查（默认12小时限频；仅应用打开时运行）`,
    after: { autoCheckEnabled: next.autoCheckEnabled, intervalHours: next.intervalHours },
  });
  return next;
}

function intervalMs(state: TechnicalPriceSyncState): number {
  const hours = state.intervalHours;
  return Number.isFinite(hours) && hours > 0 ? hours * 3_600_000 : DEFAULT_PRICE_SYNC_INTERVAL_HOURS * 3_600_000;
}

function lastAttemptTime(state: TechnicalPriceSyncState): number {
  const value = state.lastAttemptAt || state.lastSuccessAt;
  if (!value) return Number.NaN;
  return Date.parse(value);
}

async function storedNoticeCount(): Promise<number> {
  return db.officialPriceNotices.where('regionId').equals(TIANJIN_PRICE_REGION_ID).count();
}

async function currentSyncEpoch(): Promise<number> {
  const row = await db.meta.get(PRICE_SYNC_EPOCH_META_KEY);
  const value = Number(row?.value ?? 0);
  return Number.isSafeInteger(value) && value >= 0 ? value : 0;
}

/** 必须与恢复/清理在同一事务中调用，使恢复前发出的网络响应失效。 */
export async function advancePriceSyncEpochInTransaction(minimumEpoch = 0): Promise<number> {
  const epoch = Math.max(await currentSyncEpoch(), Number.isSafeInteger(minimumEpoch) ? minimumEpoch : 0);
  const next = epoch + 1;
  await db.meta.put({ key: PRICE_SYNC_EPOCH_META_KEY, value: String(next) });
  return next;
}

class StalePriceSyncEpochError extends Error {
  constructor() {
    super('数据备份恢复或清理已完成，本次恢复前的官方检查结果已丢弃；请重新检查更新。');
    this.name = 'StalePriceSyncEpochError';
  }
}

async function upsertListedNotices(items: OfficialNoticeListItem[], seenAt: string, epoch: number): Promise<{
  newCount: number;
  totalCount: number;
}> {
  return db.transaction('rw', [db.officialPriceNotices, db.meta], async () => {
    if (await currentSyncEpoch() !== epoch) throw new StalePriceSyncEpochError();
    const existingRows = await db.officialPriceNotices
      .where('regionId')
      .equals(TIANJIN_PRICE_REGION_ID)
      .toArray();
    const existingByKey = new Map(existingRows.map((notice) => [notice.sourceKey, notice]));
    const writes: OfficialPriceNotice[] = [];
    let newCount = 0;

    for (const item of items) {
      const existing = existingByKey.get(item.sourceKey);
      if (existing) {
        writes.push({
          ...existing,
          title: item.title,
          url: item.url,
          // 列表没有日期时保留已核实日期，不用 undefined 覆盖旧值。
          publishedAt: item.publishedAt || existing.publishedAt,
          lastSeenAt: seenAt,
          updatedAt: seenAt,
          syncVersion: (existing.syncVersion || 0) + 1,
          // attachments、executionDate、readAt、importedBatchId 均由展开保留。
        });
        continue;
      }

      newCount += 1;
      const fields = baseFields();
      writes.push({
        ...fields,
        id: createId('opn'),
        regionId: TIANJIN_PRICE_REGION_ID,
        sourceKey: item.sourceKey,
        title: item.title,
        publishedAt: item.publishedAt,
        url: item.url,
        attachments: [],
        firstSeenAt: seenAt,
        lastSeenAt: seenAt,
        createdAt: seenAt,
        updatedAt: seenAt,
      });
    }

    if (writes.length) await db.officialPriceNotices.bulkPut(writes);
    const totalCount = await db.officialPriceNotices
      .where('regionId')
      .equals(TIANJIN_PRICE_REGION_ID)
      .count();
    return { newCount, totalCount };
  });
}

async function performCheck(options: OfficialPriceCheckOptions): Promise<OfficialPriceCheckResult> {
  let state: TechnicalPriceSyncState;
  try {
    state = await getOrCreatePriceSyncState();
  } catch (error) {
    return {
      ok: false,
      newCount: 0,
      totalCount: 0,
      error: `无法读取本机同步设置：${errorMessage(error)}`,
    };
  }

  const force = options.force === true;
  if (!force && !state.autoCheckEnabled) {
    return { ok: true, skipped: true, newCount: 0, totalCount: await storedNoticeCount().catch(() => 0) };
  }

  if (!force) {
    const lastAttempt = lastAttemptTime(state);
    if (Number.isFinite(lastAttempt) && Date.now() - lastAttempt < intervalMs(state)) {
      return {
        ok: true,
        skipped: true,
        newCount: 0,
        totalCount: await storedNoticeCount().catch(() => 0),
        checkedAt: state.lastAttemptAt || state.lastSuccessAt,
      };
    }
  }

  const epoch = await currentSyncEpoch();
  const attemptAt = nowIso();
  try {
    await patchSyncState(state.id, {
      lastAttemptAt: attemptAt,
      lastCheckedUrl: OFFICIAL_PRICE_LIST_URL,
    }, epoch);
  } catch (error) {
    return {
      ok: false,
      newCount: 0,
      totalCount: await storedNoticeCount().catch(() => 0),
      checkedAt: attemptAt,
      error: `无法保存检查状态：${errorMessage(error)}`,
    };
  }

  try {
    const { html } = await fetchWithInjectedAdapter(OFFICIAL_PRICE_LIST_URL, options.fetchHtml);
    const items = parseOfficialNoticeList(html, OFFICIAL_PRICE_LIST_URL);
    if (!items.length && !/<a\b[^>]+href\s*=\s*["'][^"']+["'][^>]*>/i.test(html)) {
      throw new Error('已打开页面，但未识别到通知链接；可能是网站改版或访问验证。为避免误报成功，本次未更新通知。');
    }

    const successAt = nowIso();
    const { newCount, totalCount } = await upsertListedNotices(items, successAt, epoch);
    if (await currentSyncEpoch() !== epoch) throw new StalePriceSyncEpochError();
    await patchSyncState(state.id, {
      lastSuccessAt: successAt,
      lastError: undefined,
      lastNewCount: newCount,
      lastCheckedUrl: OFFICIAL_PRICE_LIST_URL,
    }, epoch);
    return { ok: true, newCount, totalCount, checkedAt: successAt };
  } catch (error) {
    if (error instanceof StalePriceSyncEpochError) {
      return { ok: false, newCount: 0, totalCount: await storedNoticeCount().catch(() => 0), checkedAt: nowIso(), error: error.message };
    }
    const failureAt = nowIso();
    const message = networkErrorMessage(error, '列表');
    if (await currentSyncEpoch().catch(() => epoch) !== epoch) {
      return { ok: false, newCount: 0, totalCount: await storedNoticeCount().catch(() => 0), checkedAt: failureAt, error: '恢复或清理已完成，本次官方检查的旧请求结果已丢弃；请重新检查。' };
    }
    await patchSyncState(state.id, {
      lastFailureAt: failureAt,
      lastError: message,
      lastCheckedUrl: OFFICIAL_PRICE_LIST_URL,
    }, epoch).catch(() => undefined);
    return {
      ok: false,
      newCount: 0,
      totalCount: await storedNoticeCount().catch(() => 0),
      checkedAt: failureAt,
      error: message,
    };
  }
}

async function auditManualCheck(options: OfficialPriceCheckOptions, result: OfficialPriceCheckResult): Promise<void> {
  if (!options.actorId || result.skipped) return;
  try {
    await recordAudit({
      actorId: options.actorId,
      action: result.ok ? 'CONFIRM' : 'UPDATE',
      entityType: 'TechnicalPriceSyncState',
      entityId: TIANJIN_PRICE_REGION_ID,
      result: result.ok ? 'SUCCESS' : 'FAILED',
      summary: result.ok
        ? `手动检查天津官方价格通知：新增 ${result.newCount} 条，本机共保存 ${result.totalCount} 条；未自动导入或采用价格`
        : `手动检查天津官方价格通知失败：${result.error ?? '未知错误'}；已有价格未改变`,
      metadata: { regionId: TIANJIN_PRICE_REGION_ID, newCount: result.newCount, totalCount: result.totalCount, error: result.error?.slice(0, 300) },
    });
  } catch {
    // 审计写入失败不把已成功的公开列表读取伪造成失败；同步状态仍独立保存。
  }
}

/**
 * 检查天津官方价格通知。
 * 自动调用默认受 lastAttemptAt + intervalHours 限频；force 供手动按钮绕过间隔。
 * 无论 force 与否，同一运行会话中的进行中检查都复用同一 Promise。
 */
export async function checkOfficialPriceNotices(
  options: OfficialPriceCheckOptions = {},
): Promise<OfficialPriceCheckResult> {
  if (options.actorId) {
    await requirePermission(options.actorId, 'module.chargeSettings', '当前员工没有进入收费项目设置或检查官方价格通知的权限。');
  }
  if (inFlightCheck) return inFlightCheck;
  const task = performCheck(options).then(async (result) => {
    await auditManualCheck(options, result);
    return result;
  });
  inFlightCheck = task;
  void task.then(
    () => { if (inFlightCheck === task) inFlightCheck = null; },
    () => { if (inFlightCheck === task) inFlightCheck = null; },
  );
  return task;
}

/**
 * 按需读取并保存某条通知的附件和执行日期。
 * 网络/跨域失败时不修改已有通知；错误信息明确提示桌面版或官方原文降级。
 */
export async function loadOfficialNoticeDetail(
  noticeId: string,
  fetchHtml?: OfficialPriceHtmlFetcher,
): Promise<OfficialPriceNotice> {
  const notice = await db.officialPriceNotices.get(noticeId);
  if (!notice || notice.regionId !== TIANJIN_PRICE_REGION_ID) {
    throw new Error('官方价格通知不存在，请重新检查更新。');
  }
  if (!isOfficialTianjinPriceUrl(notice.url)) {
    throw new Error('该通知的官方链接无效，已停止读取。');
  }
  const epoch = await currentSyncEpoch();

  let detail: OfficialNoticeDetail;
  let finalUrl = notice.url;
  try {
    const fetched = await fetchWithInjectedAdapter(notice.url, fetchHtml);
    finalUrl = fetched.finalUrl || notice.url;
    detail = parseOfficialNoticeDetail(fetched.html, finalUrl);
  } catch (error) {
    throw new Error(networkErrorMessage(error, '详情'), { cause: error });
  }

  return db.transaction('rw', [db.officialPriceNotices, db.meta], async () => {
    if (await currentSyncEpoch() !== epoch) throw new StalePriceSyncEpochError();
    // 只更新详情字段；网络期间的已读/导入批次由各自操作保留。
    const current = await db.officialPriceNotices.get(noticeId);
    if (!current) throw new Error('官方价格通知已被删除，无法保存详情。');
    const timestamp = nowIso();
    await db.officialPriceNotices.update(noticeId, {
      attachments: detail.attachments,
      executionDate: detail.executionDate,
      url: finalUrl,
      updatedAt: timestamp,
      syncVersion: (current.syncVersion || 0) + 1,
    });
    return { ...current, attachments: detail.attachments, executionDate: detail.executionDate, url: finalUrl };
  });
}

/** 只切换本机已读标记；标为已读不代表价格已核验、导入或采用。 */
export async function markOfficialNoticeRead(
  id: string,
  read = true,
): Promise<OfficialPriceNotice> {
  return db.transaction('rw', db.officialPriceNotices, async () => {
    const notice = await db.officialPriceNotices.get(id);
    if (!notice) throw new Error('官方价格通知不存在。');
    const timestamp = nowIso();
    const updated: OfficialPriceNotice = {
      ...notice,
      readAt: read ? (notice.readAt || timestamp) : undefined,
      updatedAt: timestamp,
      syncVersion: (notice.syncVersion || 0) + 1,
    };
    await db.officialPriceNotices.put(updated);
    return updated;
  });
}

/** 将通知与实际导入批次关联；不修改已读状态，也不代表门诊售价已采用。 */
export async function markOfficialNoticeImported(
  noticeId: string,
  batchId: ID,
): Promise<OfficialPriceNotice> {
  if (!batchId) throw new Error('缺少有效导入批次。');
  return db.transaction('rw', db.officialPriceNotices, async () => {
    const notice = await db.officialPriceNotices.get(noticeId);
    if (!notice) throw new Error('官方价格通知不存在。');
    const timestamp = nowIso();
    const updated: OfficialPriceNotice = {
      ...notice,
      importedBatchId: batchId,
      updatedAt: timestamp,
      syncVersion: (notice.syncVersion || 0) + 1,
    };
    await db.officialPriceNotices.put(updated);
    return updated;
  });
}
