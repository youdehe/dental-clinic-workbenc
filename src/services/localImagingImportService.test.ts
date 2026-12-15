import 'fake-indexeddb/auto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { db } from '@/data/db';
import type { Patient, User } from '@/domain/types';
import { nowIso } from './id';
import {
  confirmLocalImagingImport, inspectLocalImagingFiles,
  type LocalImageCandidate,
} from './localImagingImportService';

const actor: User = {
  id: 'u-local-imaging', tenantId: 't', clinicId: 'c', createdAt: '', updatedAt: '', syncVersion: 1,
  name: '影像导入测试医生', role: 'ADMIN', title: '医生', active: true, initials: '影', color: '#0a8',
};

function patient(id: string, name: string, chartNo: string, phone?: string): Patient {
  const time = nowIso();
  return {
    id, tenantId: 't', clinicId: 'c', createdAt: time, updatedAt: time, syncVersion: 1,
    name, chartNo, phone, gender: 'UNKNOWN', tags: [], status: 'ACTIVE',
  };
}

function imageFile(name: string, relativePath: string, content = name): File {
  const file = new File([content], name, { type: 'image/jpeg', lastModified: new Date('2026-12-15T10:00:00').getTime() });
  Object.defineProperty(file, 'webkitRelativePath', { value: relativePath });
  return file;
}

async function inspected(files: File[]): Promise<LocalImageCandidate[]> {
  return inspectLocalImagingFiles(files, await db.patients.toArray());
}

beforeAll(async () => { await db.open(); });
beforeEach(async () => { await db.users.put(actor); });
afterEach(async () => { await Promise.all(db.tables.map((table) => table.clear())); });
afterAll(async () => { await db.close(); await db.delete(); });

const options = {
  providerName: '飞森牙片宝', autoCreatePatients: false, encounterMode: 'NONE' as const,
};

describe('local imaging identity matching', () => {
  it('按患者目录唯一匹配，并识别根尖片分类和检查日期', async () => {
    await db.patients.put(patient('p1', '张三', 'A001'));
    const rows = await inspected([imageFile('牙片1.jpg', '牙片导出/张三/2026-12-15/牙片1.jpg')]);
    expect(rows[0]).toMatchObject({ mode: 'EXISTING', patientId: 'p1', category: 'PERIAPICAL', recognition: 'PATH' });
  });

  it('同名多人不自动选择，必须由用户指定具体患者', async () => {
    await db.patients.bulkPut([patient('p1', '李四', 'A001', '13800000001'), patient('p2', '李四', 'A002', '13800000002')]);
    const rows = await inspected([imageFile('1.jpg', '李四/1.jpg')]);
    expect(rows[0].matchedPatientIds).toHaveLength(2);
    expect(rows[0].patientId).toBeUndefined();
    await expect(confirmLocalImagingImport(rows, options, actor.id)).resolves.toMatchObject({ failed: 1, imported: 0 });
    expect(await db.assets.count()).toBe(0);
  });

  it('未识别姓名默认待关联，不自动创建患者', async () => {
    const rows = await inspected([imageFile('IMG0001.jpg', 'IMG0001.jpg')]);
    expect(rows[0].mode).toBe('UNLINKED');
    const result = await confirmLocalImagingImport(rows, options, actor.id);
    expect(result.imported).toBe(1);
    expect(result.patientsCreated).toBe(0);
    const asset = (await db.assets.toArray())[0];
    expect(asset?.patientId).toBeUndefined();
    expect(asset?.status).toBe('NEEDS_MATCH');
  });
});

describe('local imaging confirmed writes', () => {
  it('同一患者目录的多个文件开启建档后只创建一位患者和一张就诊单', async () => {
    const rows = await inspected([
      imageFile('1.jpg', '新患者王五/1.jpg', 'one'),
      imageFile('2.jpg', '新患者王五/2.jpg', 'two'),
    ]);
    rows.forEach((row) => { row.mode = 'NEW'; row.newName = '王五'; });
    const result = await confirmLocalImagingImport(rows, {
      ...options,
      autoCreatePatients: true,
      encounterMode: 'CREATE',
      dentistId: actor.id,
      scheduledAt: '2026-12-15T10:30',
      visitType: 'FOLLOW_UP',
    }, actor.id);
    expect(result).toMatchObject({ imported: 2, failed: 0, patientsCreated: 1, encountersCreated: 1 });
    expect(await db.patients.count()).toBe(1);
    expect(await db.encounters.count()).toBe(1);
    const encounter = (await db.encounters.toArray())[0];
    expect(encounter?.status).toBe('BOOKED');
    expect(await db.assets.count()).toBe(2);
    expect((await db.assets.toArray()).every((asset) => asset.encounterId === encounter?.id)).toBe(true);
  });

  it('相同文件重复导入按 SHA-256 跳过，不生成重复影像', async () => {
    await db.patients.put(patient('p1', '张三', 'A001'));
    const file = imageFile('same.jpg', '张三/same.jpg', 'same-content');
    const first = await inspected([file]);
    expect((await confirmLocalImagingImport(first, options, actor.id)).imported).toBe(1);
    const second = await inspected([file]);
    const result = await confirmLocalImagingImport(second, options, actor.id);
    expect(result).toMatchObject({ imported: 0, skipped: 1, failed: 0 });
    expect(await db.assets.count()).toBe(1);
  });

  it('只关联检查当日唯一有效就诊，多就诊时不猜测', async () => {
    const current = nowIso();
    await db.patients.put(patient('p1', '张三', 'A001'));
    await db.encounters.bulkPut([
      {
        id: 'e1', tenantId: 't', clinicId: 'c', createdAt: current, updatedAt: current, syncVersion: 1,
        patientId: 'p1', dentistId: actor.id, scheduledAt: '2026-12-15T09:00', visitType: 'FOLLOW_UP', status: 'ARRIVED',
      },
      {
        id: 'e2', tenantId: 't', clinicId: 'c', createdAt: current, updatedAt: current, syncVersion: 1,
        patientId: 'p1', dentistId: actor.id, scheduledAt: '2026-12-15T11:00', visitType: 'FOLLOW_UP', status: 'BOOKED',
      },
    ]);
    const rows = await inspected([imageFile('1.jpg', '张三/1.jpg')]);
    const result = await confirmLocalImagingImport(rows, { ...options, encounterMode: 'MATCH_EXISTING' }, actor.id);
    expect(result.imported).toBe(1);
    expect((await db.assets.toArray())[0]?.encounterId).toBeUndefined();
  });
});
