import 'fake-indexeddb/auto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CLINIC_ID, db, TENANT_ID } from '@/data/db';
import { nowIso } from './id';
import { saveOnlineProfile, saveOnlineWork, setOnlineWorkStatus } from './onlineOperationsService';

const ACTOR = 'test-online-operator';

beforeAll(async () => {
  const timestamp = nowIso();
  await db.users.put({
    id: ACTOR, tenantId: TENANT_ID, clinicId: CLINIC_ID,
    createdAt: timestamp, updatedAt: timestamp, syncVersion: 1,
    name: '线上运营测试员', role: 'ADMIN', title: '管理员', active: true, initials: '测', color: '#000000',
  });
});

afterAll(async () => {
  await db.delete();
});

describe('online operations persistence', () => {
  it('upserts one platform profile and rejects non-http links', async () => {
    const first = await saveOnlineProfile('DOUYIN', {
      storeUrl: ' https://www.douyin.com/store/123 ',
      merchantUrl: 'https://life.douyin.com/',
      accountName: ' 测试门店 ',
      note: ' 仅用于隔离测试 ',
    }, ACTOR);
    const second = await saveOnlineProfile('DOUYIN', {
      storeUrl: 'https://www.douyin.com/store/456',
      merchantUrl: '',
      accountName: '测试口腔',
    }, ACTOR);

    expect(second.id).toBe(first.id);
    expect(second.storeUrl).toBe('https://www.douyin.com/store/456');
    expect(second.merchantUrl).toBeUndefined();
    expect(second.accountName).toBe('测试口腔');
    expect(await db.onlinePlatformProfiles.where('platform').equals('DOUYIN').count()).toBe(1);
    await expect(saveOnlineProfile('AMAP', { storeUrl: 'javascript:alert(1)' }, ACTOR))
      .rejects.toMatchObject({ code: 'ONLINE_URL_INVALID' });
  });

  it('creates, completes and reopens a work item with audit and outbox records', async () => {
    await expect(saveOnlineWork({ platform: 'MEITUAN', kind: 'TODO', title: '   ' }, ACTOR))
      .rejects.toMatchObject({ code: 'ONLINE_WORK_TITLE_REQUIRED' });

    const created = await saveOnlineWork({
      platform: 'MEITUAN', kind: 'REVIEW', title: '回复本周新评价', dueDate: '2026-12-20', detail: '逐条回复并记录共性问题',
    }, ACTOR);
    expect(created.status).toBe('OPEN');
    expect(created.dueDate).toBe('2026-12-20');

    const done = await setOnlineWorkStatus(created.id, 'DONE', ACTOR);
    expect(done.status).toBe('DONE');
    expect(done.completedById).toBe(ACTOR);
    expect(done.completedAt).toBeTruthy();

    const reopened = await setOnlineWorkStatus(created.id, 'OPEN', ACTOR);
    expect(reopened.status).toBe('OPEN');
    expect(reopened.completedAt).toBeUndefined();
    expect(reopened.completedById).toBeUndefined();

    expect(await db.onlineWorkItems.count()).toBe(1);
    expect(await db.outbox.where('entityType').equals('OnlineWorkItem').count()).toBe(1);
    expect(await db.auditEvents.where('entityType').equals('OnlineWorkItem').count()).toBe(3);
  });

  it('rejects invalid due dates and missing actors', async () => {
    await expect(saveOnlineWork({ platform: 'AMAP', kind: 'TODO', title: '更新地址', dueDate: '2026-02-31' }, ACTOR))
      .rejects.toMatchObject({ code: 'ONLINE_DUE_DATE_INVALID' });
    await expect(saveOnlineWork({ platform: 'AMAP', kind: 'TODO', title: '更新地址' }, 'missing-actor'))
      .rejects.toMatchObject({ code: 'ACTOR_INACTIVE' });
  });
});
