import 'fake-indexeddb/auto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { db } from '@/data/db';
import type { Encounter, Patient, User } from '@/domain/types';
import type { IntegrationDataSource } from '@/domain/integration';
import { nowIso } from './id';
import { parseRemoteManifest, runVisitDataIngest } from './visitDataIngestService';

const actor: User = {
  id: 'u-ingest-test', tenantId: 't', clinicId: 'c', createdAt: '', updatedAt: '', syncVersion: 1,
  name: '接入测试管理员', role: 'ADMIN', title: '管理员', active: true, initials: '接', color: '#0a8',
};

const patient: Patient = {
  id: 'p-ingest', tenantId: 't', clinicId: 'c', createdAt: '', updatedAt: '', syncVersion: 1,
  chartNo: 'A001', name: '张三', gender: 'UNKNOWN', tags: [], status: 'ACTIVE', sourcePatientId: 'EXT-001',
};

const encounter: Encounter = {
  id: 'e-ingest', tenantId: 't', clinicId: 'c', createdAt: '', updatedAt: '', syncVersion: 1,
  patientId: patient.id, dentistId: actor.id, scheduledAt: '2026-12-15T09:00:00.000Z',
  status: 'COMPLETED', visitType: 'FOLLOW_UP', leftAt: '2026-12-15T10:30:00.000Z',
};

function source(overrides: Partial<IntegrationDataSource> = {}): IntegrationDataSource {
  const time = nowIso();
  return {
    id: 's-ingest', tenantId: 't', clinicId: 'c', createdAt: time, updatedAt: time, syncVersion: 1,
    name: '测试数据源', provider: 'GENERIC', kind: 'NETWORK_URL',
    location: 'https://pacs.example.test/patients/{chartNo}/manifest',
    enabled: true, autoReadOnLeave: true, recursive: true, ...overrides,
  };
}

function installBridge(overrides: Record<string, unknown>) {
  vi.stubGlobal('window', {
    clinicDesktop: {
      fetchIntegration: vi.fn(),
      listLocalFiles: vi.fn(),
      readLocalFile: vi.fn(),
      ...overrides,
    },
  });
}

function bytes(value: string): ArrayBuffer {
  return new TextEncoder().encode(value).buffer as ArrayBuffer;
}

beforeAll(async () => { await db.open(); });
beforeEach(async () => {
  await db.users.put(actor);
  await db.patients.put(patient);
  await db.encounters.put(encounter);
});
afterEach(async () => {
  await Promise.all(db.tables.map((table) => table.clear()));
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});
afterAll(async () => { await db.close(); await db.delete(); });

describe('remote manifest identity checks', () => {
  it('只保留当前患者或未显式指定其他患者的条目，并统计明确属于他人的文件', () => {
    const result = parseRemoteManifest({
      files: [
        { fileName: 'current.jpg', url: '/files/current.jpg', chartNo: 'A001' },
        { fileName: 'other.jpg', url: '/files/other.jpg', chartNo: 'A999' },
        { fileName: 'other-name.jpg', url: '/files/other-name.jpg', patientName: '李四' },
      ],
    }, 'https://pacs.example.test/api', patient);
    expect(result.entries).toHaveLength(1);
    expect(result.entries[0].name).toBe('current.jpg');
    expect(result.patientMismatch).toBe(2);
  });

  it('拒绝路径穿越，不允许清单把文件写出归档目录', () => {
    expect(() => parseRemoteManifest({
      files: [{ fileName: 'a.jpg', url: 'https://pacs.example.test/a.jpg', path: '../../secret.jpg', chartNo: 'A001' }],
    }, 'https://pacs.example.test', patient)).toThrow(/越出目录/);
  });
});

describe('visit data ingest', () => {
  it('离店后读取网络清单，归档并关联本次就诊；同一离店事件重复执行保持幂等', async () => {
    await db.integrationDataSources.put(source());
    const fetchIntegration = vi.fn(async (input: { accept?: string; url: string }) => {
      if (input.accept === 'application/json') {
        return { ok: true, data: bytes(JSON.stringify({ files: [{ fileName: 'panoramic.jpg', url: '/files/panoramic.jpg', chartNo: 'A001', category: 'PANORAMIC' }] })), finalUrl: input.url };
      }
      return { ok: true, data: bytes('image-bytes'), contentType: 'image/jpeg' };
    });
    installBridge({ fetchIntegration });

    const run = await runVisitDataIngest(source().id, encounter.id, 'LEAVE', actor.id);
    expect(run.status).toBe('SUCCESS');
    expect(run).toMatchObject({ discovered: 1, imported: 1, failed: 0 });
    const asset = await db.assets.toArray();
    expect(asset).toHaveLength(1);
    expect(asset[0]).toMatchObject({ patientId: patient.id, encounterId: encounter.id, category: 'PANORAMIC' });
    expect(asset[0].source).toContain('测试数据源');

    const again = await runVisitDataIngest(source().id, encounter.id, 'LEAVE', actor.id);
    expect(again.id).toBe(run.id);
    expect(await db.assets.count()).toBe(1);
    expect(fetchIntegration).toHaveBeenCalledTimes(2);
  });

  it('未登记离店时拒绝自动读取，也不创建运行记录', async () => {
    await db.integrationDataSources.put(source());
    const notLeft = { ...encounter, leftAt: undefined };
    await db.encounters.put(notLeft);
    installBridge({});
    await expect(runVisitDataIngest(source().id, encounter.id, 'LEAVE', actor.id)).rejects.toThrow(/离店后/);
    expect(await db.integrationIngestRuns.count()).toBe(0);
  });

  it('本地目录只下载路径能确认属于当前患者的文件，其他姓名保持待核对', async () => {
    await db.integrationDataSources.put(source({ kind: 'LOCAL_PATH', location: 'D:\\设备导出' }));
    const listLocalFiles = vi.fn(async () => ({
      ok: true,
      files: [
        { name: 'a.jpg', relativePath: '张三/a.jpg', size: 11, lastModified: 1 },
        { name: 'b.jpg', relativePath: '李四/b.jpg', size: 12, lastModified: 2 },
      ],
    }));
    const readLocalFile = vi.fn(async (_root: string, relativePath: string) => ({ ok: true, data: bytes(relativePath) }));
    installBridge({ listLocalFiles, readLocalFile });

    const run = await runVisitDataIngest(source().id, encounter.id, 'MANUAL', actor.id);
    expect(run).toMatchObject({ discovered: 2, imported: 1, unmatched: 1, failed: 0, status: 'PARTIAL' });
    expect(readLocalFile).toHaveBeenCalledTimes(1);
    expect(readLocalFile.mock.calls[0][1]).toBe('张三/a.jpg');
    expect(await db.assets.count()).toBe(1);
  });

  it('网络清单未提供患者身份且地址未限定患者时，不下载归档', async () => {
    await db.integrationDataSources.put(source({ location: 'https://pacs.example.test/all-files' }));
    const fetchIntegration = vi.fn(async (input: { accept?: string; url: string }) => {
      if (input.accept === 'application/json') {
        return { ok: true, data: bytes(JSON.stringify({ files: [{ fileName: 'unknown.jpg', url: '/files/unknown.jpg' }] })), finalUrl: input.url };
      }
      return { ok: true, data: bytes('should-not-download') };
    });
    installBridge({ fetchIntegration });
    const run = await runVisitDataIngest(source().id, encounter.id, 'MANUAL', actor.id);
    expect(run.imported).toBe(0);
    expect(run.unmatched).toBe(1);
    expect(fetchIntegration).toHaveBeenCalledTimes(1);
    expect(await db.assets.count()).toBe(0);
  });
});
