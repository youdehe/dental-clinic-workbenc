import 'fake-indexeddb/auto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { db } from '@/data/db';
import type { User } from '@/domain/types';
import { saveCycle, saveDevice } from './disinfectionService';
import {
  appendCycleAttachments, normalizeAttachmentCapturedAt, normalizeAttachmentCaption,
  updateDisinfectionAttachmentMetadata,
} from './disinfectionAttachmentService';

const admin: User = {
  id: 'u-attachment-admin', tenantId: 't', clinicId: 'c', createdAt: '', updatedAt: '', syncVersion: 1,
  name: '凭证管理员', role: 'ADMIN', title: '护士', active: true, initials: '凭', color: '#0a8',
};

beforeAll(async () => { await db.open(); });
beforeEach(async () => { await db.users.put(admin); });
afterEach(async () => { await Promise.all(db.tables.map((table) => table.clear())); });
afterAll(async () => { await db.close(); await db.delete(); });

describe('disinfection attachment metadata', () => {
  it('上传时保存每张照片的独立说明、类型和拍摄时间', async () => {
    const device = await saveDevice({ name: '灭菌器', code: 'MJ-FILE-1', type: 'AUTOCLAVE' }, admin.id);
    const cycle = await saveCycle({
      deviceId: device.id, kind: 'STERILIZATION', method: 'STEAM', startedAt: '2026-12-15T08:00', result: 'PASS',
    }, admin.id);
    const file = new File(['printout-content'], 'printout.txt', { type: 'text/plain' });
    await appendCycleAttachments(cycle.id, [{
      file, kind: 'CYCLE_PRINTOUT', caption: '第 3 锅运行曲线，操作人核对', capturedAt: '2026-12-15T08:45',
    }], admin.id);
    const saved = (await db.disinfectionCycles.get(cycle.id))?.attachments?.[0];
    expect(saved).toMatchObject({
      fileName: 'printout.txt', caption: '第 3 锅运行曲线，操作人核对', capturedAt: '2026-12-15T08:45',
      kind: 'CYCLE_PRINTOUT', uploadedById: admin.id,
    });
    expect(await db.fileBlobs.get(saved!.blobId)).toBeTruthy();
  });

  it('已保存照片可补充说明和修改类型，原文件、上传信息及审计轨迹保留', async () => {
    const device = await saveDevice({ name: '灭菌器', code: 'MJ-FILE-2', type: 'AUTOCLAVE' }, admin.id);
    const cycle = await saveCycle({
      deviceId: device.id, kind: 'STERILIZATION', method: 'STEAM', startedAt: '2026-12-15T09:00', result: 'PASS',
    }, admin.id);
    await appendCycleAttachments(cycle.id, [{ file: new File(['x'], 'indicator.jpg', { type: 'image/jpeg' }), kind: 'PHYSICAL_CHEMICAL' }], admin.id);
    const before = (await db.disinfectionCycles.get(cycle.id))!;
    const attachment = before.attachments![0];
    const updated = await updateDisinfectionAttachmentMetadata('CYCLE', cycle.id, attachment.id, {
      kind: 'EXCEPTION_REVIEW', caption: '  复查指示卡：变色均匀  ', capturedAt: '2026-12-15 09:30',
    }, admin.id);
    expect(updated.caption).toBe('复查指示卡：变色均匀');
    expect(updated.capturedAt).toBe('2026-12-15T09:30');
    expect(updated).toMatchObject({ blobId: attachment.blobId, sha256: attachment.sha256, uploadedAt: attachment.uploadedAt, editedById: admin.id });
    const after = await db.disinfectionCycles.get(cycle.id);
    expect(after?.syncVersion).toBe(before.syncVersion + 1);
    expect(await db.auditEvents.where('entityType').equals('DisinfectionAttachment').count()).toBe(1);
    expect(await db.outbox.where('entityType').equals('DisinfectionCycle').count()).toBeGreaterThan(0);

    const unchanged = await updateDisinfectionAttachmentMetadata('CYCLE', cycle.id, attachment.id, {
      kind: 'EXCEPTION_REVIEW', caption: '复查指示卡：变色均匀', capturedAt: '2026-12-15T09:30',
    }, admin.id);
    expect(unchanged.editedAt).toBe(updated.editedAt);
    expect(await db.auditEvents.where('entityType').equals('DisinfectionAttachment').count()).toBe(1);
  });

  it('说明长度和时间格式明确校验，不接受非法内容', () => {
    expect(normalizeAttachmentCaption('  备注  ')).toBe('备注');
    expect(normalizeAttachmentCaption('')).toBeUndefined();
    expect(() => normalizeAttachmentCaption('a'.repeat(501))).toThrow('最多 500');
    expect(normalizeAttachmentCapturedAt('2026-12-15 10:20')).toBe('2026-12-15T10:20');
    expect(() => normalizeAttachmentCapturedAt('not-a-time')).toThrow('时间格式不正确');
  });
});
