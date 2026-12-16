import 'fake-indexeddb/auto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { db } from '@/data/db';
import type { User } from '@/domain/types';
import { nowIso } from './id';
import { advancePriceSyncEpochInTransaction } from './officialPriceSyncService';
import {
  checkOfficialPriceNotices,
  getOrCreatePriceSyncState,
  loadOfficialNoticeDetail,
  markOfficialNoticeImported,
  markOfficialNoticeRead,
  setAutomaticPriceSyncEnabled,
  type OfficialPriceHtmlFetcher,
} from './officialPriceSyncService';
import { TIANJIN_OFFICIAL_PRICE_LIST_URL } from './officialPriceSource';

const NOTICE_PATH = '/xxgk/zcfg/ybjwj/202612/t20261215_9001.html';
const NOTICE_URL = `https://ylbz.tj.gov.cn${NOTICE_PATH}`;
const admin: User = {
  id: 'u-price-admin', tenantId: 't', clinicId: 'c', createdAt: '', updatedAt: '', syncVersion: 1,
  name: '价格管理员', role: 'ADMIN', title: '管理员', active: true, initials: '价', color: '#000',
};

function listHtml(secondTitle?: string): string {
  return `<html><body><ul>
    <li><a href="${NOTICE_PATH}">关于规范调整部分医疗服务项目价格的通知</a><span>2026-12-15</span></li>
    ${secondTitle ? `<li><a href="/notice/second.html">${secondTitle}</a><span>2026-12-16</span></li>` : ''}
    <li><a href="/drug.html">关于药品挂网采购的通知</a><span>2026-12-14</span></li>
  </ul></body></html>`;
}

const fetchList: OfficialPriceHtmlFetcher = async () => listHtml();

beforeAll(async () => {
  await db.open();
});

beforeEach(async () => {
  await db.users.put(admin);
});

afterEach(async () => {
  await Promise.all([
    db.officialPriceNotices.clear(),
    db.technicalPriceSyncStates.clear(),
    db.auditEvents.clear(),
  ]);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

afterAll(async () => {
  await db.close();
});

describe('官方价格同步设置与检查', () => {
  it('首次创建稳定的天津状态，默认启用并每12小时检查；开关可持久化', async () => {
    const first = await getOrCreatePriceSyncState();
    const second = await getOrCreatePriceSyncState();
    expect(second.id).toBe(first.id);
    expect(first).toMatchObject({
      regionId: 'TIANJIN',
      autoCheckEnabled: true,
      intervalHours: 12,
      lastCheckedUrl: TIANJIN_OFFICIAL_PRICE_LIST_URL,
    });
    const disabled = await setAutomaticPriceSyncEnabled(false, admin.id);
    expect(disabled.autoCheckEnabled).toBe(false);
    expect((await getOrCreatePriceSyncState()).autoCheckEnabled).toBe(false);
    await setAutomaticPriceSyncEnabled(true, admin.id);
    expect((await getOrCreatePriceSyncState()).autoCheckEnabled).toBe(true);
  });

  it('手动检查写审计，自动检查不伪造员工审计；普通员工可检查但不能改开关，无收费设置权限者拒绝', async () => {
    const dentist: User = { ...admin, id: 'u-price-dentist', role: 'DENTIST', name: '医生' };
    await db.users.put(dentist);
    await expect(setAutomaticPriceSyncEnabled(false, dentist.id)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await checkOfficialPriceNotices({ force: true, actorId: dentist.id, fetchHtml: fetchList });
    expect(await db.officialPriceNotices.count()).toBe(1);
    expect((await db.auditEvents.toArray())[0]).toMatchObject({ actorId: dentist.id, result: 'SUCCESS' });

    const outsider: User = {
      ...admin, id: 'u-price-outsider', role: 'DENTIST', name: '无收费设置权限',
      permissionOverrides: { 'module.chargeSettings': false },
    };
    await db.users.put(outsider);
    await expect(checkOfficialPriceNotices({ force: true, actorId: outsider.id, fetchHtml: fetchList }))
      .rejects.toMatchObject({ code: 'FORBIDDEN' });

    await db.auditEvents.clear();
    await checkOfficialPriceNotices({ force: true, fetchHtml: fetchList });
    expect(await db.auditEvents.count()).toBe(0);
    await checkOfficialPriceNotices({ force: true, actorId: admin.id, fetchHtml: fetchList });
    expect((await db.auditEvents.toArray())[0]).toMatchObject({ actorId: admin.id, entityType: 'TechnicalPriceSyncState', result: 'SUCCESS' });
    await setAutomaticPriceSyncEnabled(false, admin.id);
    expect(await db.auditEvents.count()).toBe(2);
  });

  it('首次检查保存通知和成功状态，不写员工审计', async () => {
    const result = await checkOfficialPriceNotices({ force: true, fetchHtml: fetchList });
    expect(result).toMatchObject({ ok: true, newCount: 1, totalCount: 1 });
    expect(result.checkedAt).toBeTruthy();

    const notices = await db.officialPriceNotices.toArray();
    expect(notices).toHaveLength(1);
    expect(notices[0]).toMatchObject({
      regionId: 'TIANJIN',
      sourceKey: NOTICE_URL,
      url: NOTICE_URL,
      title: '关于规范调整部分医疗服务项目价格的通知',
      publishedAt: '2026-12-15',
      attachments: [],
    });
    expect(notices[0].firstSeenAt).toBe(notices[0].lastSeenAt);

    const state = await getOrCreatePriceSyncState();
    expect(state.lastAttemptAt).toBeTruthy();
    expect(state.lastSuccessAt).toBeTruthy();
    expect(state.lastFailureAt).toBeUndefined();
    expect(state.lastError).toBeUndefined();
    expect(state.lastNewCount).toBe(1);
    expect(state.lastCheckedUrl).toBe(TIANJIN_OFFICIAL_PRICE_LIST_URL);
    expect(await db.auditEvents.count()).toBe(0);
  });

  it('12小时内自动检查跳过，force绕过；超过间隔后允许自动检查', async () => {
    const state = await getOrCreatePriceSyncState();
    await db.technicalPriceSyncStates.update(state.id, { lastAttemptAt: nowIso() });
    const fetcher = vi.fn(fetchList);

    const skipped = await checkOfficialPriceNotices({ fetchHtml: fetcher });
    expect(skipped).toMatchObject({ ok: true, skipped: true, newCount: 0 });
    expect(fetcher).not.toHaveBeenCalled();

    const forced = await checkOfficialPriceNotices({ force: true, fetchHtml: fetcher });
    expect(forced.ok).toBe(true);
    expect(fetcher).toHaveBeenCalledTimes(1);

    await db.technicalPriceSyncStates.update(state.id, {
      lastAttemptAt: new Date(Date.now() - 13 * 3_600_000).toISOString(),
    });
    const due = await checkOfficialPriceNotices({ fetchHtml: fetcher });
    expect(due.skipped).toBeUndefined();
    expect(due.ok).toBe(true);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('自动检查关闭时返回skipped且不抓取；手动force仍可主动检查', async () => {
    await setAutomaticPriceSyncEnabled(false, admin.id);
    const fetcher = vi.fn(fetchList);
    const skipped = await checkOfficialPriceNotices({ fetchHtml: fetcher });
    expect(skipped).toMatchObject({ ok: true, skipped: true, newCount: 0, totalCount: 0 });
    expect(fetcher).not.toHaveBeenCalled();

    const manual = await checkOfficialPriceNotices({ force: true, fetchHtml: fetcher });
    expect(manual.ok).toBe(true);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect((await getOrCreatePriceSyncState()).autoCheckEnabled).toBe(false);
  });

  it('并发检查复用同一个进行中Promise且只抓取一次', async () => {
    let resolveFetch: (value: string) => void = () => undefined;
    const fetcher = vi.fn(() => new Promise<string>((resolve) => { resolveFetch = resolve; }));
    const first = checkOfficialPriceNotices({ force: true, fetchHtml: fetcher });
    const second = checkOfficialPriceNotices({ force: true, fetchHtml: fetchList });
    await vi.waitFor(() => expect(fetcher).toHaveBeenCalledTimes(1));

    resolveFetch(listHtml());
    const [firstResult, secondResult] = await Promise.all([first, second]);
    expect(firstResult).toEqual(secondResult);
    expect(firstResult.newCount).toBe(1);
    expect(fetcher).toHaveBeenCalledTimes(1);

    await checkOfficialPriceNotices({ force: true, fetchHtml: fetchList });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('恢复/清理递增同步纪元后，旧请求的迟到响应不会复活通知或改写状态', async () => {
    let resolveFetch: (value: string) => void = () => undefined;
    const pending = checkOfficialPriceNotices({
      force: true,
      fetchHtml: () => new Promise<string>((resolve) => { resolveFetch = resolve; }),
    });
    await vi.waitFor(() => expect(db.technicalPriceSyncStates.count()).resolves.toBe(1));
    await advancePriceSyncEpochInTransaction();
    resolveFetch(listHtml());
    const result = await pending;
    expect(result.ok).toBe(false);
    expect(result.error).toContain('恢复或清理');
    expect(await db.officialPriceNotices.count()).toBe(0);
    const state = await getOrCreatePriceSyncState();
    expect(state.lastSuccessAt).toBeUndefined();
  });

  it('再次检查保留readAt和importedBatchId，更新标题与lastSeenAt并新增通知', async () => {
    await checkOfficialPriceNotices({ force: true, fetchHtml: fetchList });
    const original = (await db.officialPriceNotices.toArray())[0];
    const read = await markOfficialNoticeRead(original.id);
    const imported = await markOfficialNoticeImported(read.id, 'price-batch-1');
    await db.officialPriceNotices.update(original.id, {
      executionDate: '2026-10-20',
      attachments: [{ name: '价格表.xlsx', url: 'https://ylbz.tj.gov.cn/files/a.xlsx', fileType: 'XLSX' }],
    });
    const before = await db.officialPriceNotices.get(original.id);
    expect(before?.readAt).toBeTruthy();
    expect(before?.importedBatchId).toBe('price-batch-1');

    const later = new Date(Date.now() + 1000).toISOString();
    vi.spyOn(Date.prototype, 'toISOString').mockReturnValue(later);
    const result = await checkOfficialPriceNotices({
      force: true,
      fetchHtml: async () => listHtml('关于完善医疗服务项目支付标准的通知'),
    });
    expect(result).toMatchObject({ ok: true, newCount: 1, totalCount: 2 });

    const updated = await db.officialPriceNotices.get(original.id);
    expect(updated).toMatchObject({
      title: original.title,
      readAt: before?.readAt,
      importedBatchId: 'price-batch-1',
      executionDate: '2026-10-20',
      lastSeenAt: later,
    });
    expect(updated?.attachments).toEqual(before?.attachments);
    expect((await markOfficialNoticeRead(original.id, false)).readAt).toBeUndefined();
    expect((await markOfficialNoticeImported(original.id, 'price-batch-2')).importedBatchId).toBe('price-batch-2');
  });

  it('网络失败保留旧通知和上次成功时间，记录失败且不增加计数', async () => {
    await checkOfficialPriceNotices({ force: true, fetchHtml: fetchList });
    const beforeNotice = (await db.officialPriceNotices.toArray())[0];
    const beforeState = await getOrCreatePriceSyncState();
    const successAt = beforeState.lastSuccessAt;

    const result = await checkOfficialPriceNotices({
      force: true,
      fetchHtml: async () => { throw new TypeError('Failed to fetch'); },
    });
    expect(result.ok).toBe(false);
    expect(result.newCount).toBe(0);
    expect(result.totalCount).toBe(1);
    expect(result.error).toContain('跨域或网络限制');
    expect(result.error).toContain('原有通知未改变');

    const afterNotice = await db.officialPriceNotices.get(beforeNotice.id);
    expect(afterNotice).toEqual(beforeNotice);
    const afterState = await getOrCreatePriceSyncState();
    expect(afterState.lastSuccessAt).toBe(successAt);
    expect(afterState.lastFailureAt).toBeTruthy();
    expect(afterState.lastAttemptAt).toBeTruthy();
    expect(afterState.lastError).toContain('跨域');
    expect(afterState.lastNewCount).toBe(1);
  });

  it('拒绝跳转到外域和超大页面，不把失败写成成功', async () => {
    const redirected = await checkOfficialPriceNotices({
      force: true,
      fetchHtml: async () => ({ html: listHtml(), finalUrl: 'https://evil.example/list' }),
    });
    expect(redirected.ok).toBe(false);
    expect(redirected.error).toContain('非天津医保局官方允许域名');
    expect(await db.officialPriceNotices.count()).toBe(0);

    const oversized = await checkOfficialPriceNotices({
      force: true,
      fetchHtml: async () => 'x'.repeat(3_000_001),
    });
    expect(oversized.ok).toBe(false);
    expect(oversized.error).toContain('超过 3 MB');
    expect((await getOrCreatePriceSyncState()).lastSuccessAt).toBeUndefined();
  });
});

describe('官方通知详情读取', () => {
  async function seedNotice(): Promise<string> {
    await checkOfficialPriceNotices({ force: true, fetchHtml: fetchList });
    return (await db.officialPriceNotices.toArray())[0].id;
  }

  it('按需读取并保存附件和执行日期，请求不携带业务凭据', async () => {
    const id = await seedNotice();
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => ({
      ok: true,
      url: NOTICE_URL,
      headers: { get: () => null },
      body: undefined,
      text: async () => `<html><p>自2026年12月20日起执行</p>
        <a href="/files/price.xlsx">价格表</a><a href="/files/notice.pdf">正文</a></html>`,
    }));
    vi.stubGlobal('fetch', fetchMock);

    const notice = await loadOfficialNoticeDetail(id);
    expect(notice.executionDate).toBe('2026-12-20');
    expect(notice.attachments.map((item) => item.fileType)).toEqual(['XLSX', 'PDF']);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [requestUrl, init] = fetchMock.mock.calls[0];
    expect(requestUrl).toBe(NOTICE_URL);
    expect(init).toMatchObject({ method: 'GET', credentials: 'omit', redirect: 'follow' });
    expect(init?.headers).toEqual({ Accept: 'text/html,application/xhtml+xml,text/plain' });
    expect(JSON.stringify(init)).not.toContain('patient');

    const persisted = await db.officialPriceNotices.get(id);
    expect(persisted?.attachments).toHaveLength(2);
    expect(persisted?.executionDate).toBe('2026-12-20');
  });

  it('详情慢响应只更新附件，不覆盖期间已读/导入状态；恢复后丢弃旧详情', async () => {
    const id = await seedNotice();
    let resolveDetail: (value: string) => void = () => undefined;
    const pending = loadOfficialNoticeDetail(id, () => new Promise<string>((resolve) => { resolveDetail = resolve; }));
    await Promise.resolve();
    await markOfficialNoticeRead(id);
    await markOfficialNoticeImported(id, 'batch-late');
    resolveDetail('<html><a href="/files/a.xlsx">价格表</a></html>');
    const updated = await pending;
    expect(updated.attachments).toHaveLength(1);
    expect(updated.readAt).toBeTruthy();
    expect(updated.importedBatchId).toBe('batch-late');

    let resolveStale: (value: string) => void = () => undefined;
    const stalePending = loadOfficialNoticeDetail(id, () => new Promise<string>((resolve) => { resolveStale = resolve; }));
    await Promise.resolve();
    await advancePriceSyncEpochInTransaction();
    resolveStale('<html><a href="/files/b.xlsx">另一表</a></html>');
    await expect(stalePending).rejects.toThrow('恢复或清理');
    expect((await db.officialPriceNotices.get(id))?.attachments[0].name).toBe('价格表');
  });

  it('详情跨域失败明确降级且不覆盖已有附件', async () => {
    const id = await seedNotice();
    await db.officialPriceNotices.update(id, {
      attachments: [{ name: 'old.pdf', url: 'https://ylbz.tj.gov.cn/old.pdf', fileType: 'PDF' }],
      executionDate: '2026-01-01',
    });
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('Failed to fetch'); }));
    await expect(loadOfficialNoticeDetail(id)).rejects.toThrow('浏览器因跨域或网络限制');
    const unchanged = await db.officialPriceNotices.get(id);
    expect(unchanged?.attachments[0].name).toBe('old.pdf');
    expect(unchanged?.executionDate).toBe('2026-01-01');
  });

  it('不存在、非天津或恶意通知URL均拒绝读取', async () => {
    await expect(loadOfficialNoticeDetail('missing')).rejects.toThrow('不存在');
    const id = await seedNotice();
    await db.officialPriceNotices.update(id, { url: 'https://evil.example/notice', sourceKey: 'evil' });
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    await expect(loadOfficialNoticeDetail(id)).rejects.toThrow('官方链接无效');
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
