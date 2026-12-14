import 'fake-indexeddb/auto';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { db } from '@/data/db';
import type { Patient, User } from '@/domain/types';
import { saveOralExam } from './oralExamService';

const actor: User = {
  id: 'u-oral-test', tenantId: 't', clinicId: 'c', createdAt: '', updatedAt: '', syncVersion: 1,
  name: '口腔检查医生', role: 'DENTIST', title: '医生', active: true, initials: '口', color: '#000',
};
const patient: Patient = {
  id: 'p-oral-test', tenantId: 't', clinicId: 'c', createdAt: '', updatedAt: '', syncVersion: 1,
  chartNo: 'TEST-ORAL', name: '口腔检查患者', gender: 'FEMALE', tags: [], status: 'ACTIVE',
};
const otherPatient: Patient = { ...patient, id: 'p-oral-other', chartNo: 'TEST-ORAL-2', name: '另一位患者' };

function input(patientId = patient.id) {
  return {
    patientId,
    examinedAt: '2026-12-13T09:30:00.000Z',
    examinerId: actor.id,
    findings: {
      '16': [
        { kind: 'CARIES' as const, surface: '咬合面', note: '深龋评估' },
        { kind: 'CARIES' as const },
      ],
      '37': [{ kind: 'DEFECT' as const, surface: '近中邻面' }],
    },
  };
}

beforeAll(async () => {
  await db.open();
  await db.users.put(actor);
  await db.patients.bulkPut([patient, otherPatient]);
});

afterEach(async () => {
  await Promise.all(db.tables.map((table) => table.clear()));
  await db.users.put(actor);
  await db.patients.bulkPut([patient, otherPatient]);
});

afterAll(async () => {
  await db.close();
  await db.delete();
});

describe('saveOralExam', () => {
  it('按 FDI 牙位保存多项所见，去除重复项目并记录审计与同步队列', async () => {
    const saved = await saveOralExam(input(), actor.id);

    expect(saved.findings['16']).toEqual([{ kind: 'CARIES', surface: '咬合面', note: '深龋评估' }]);
    expect(saved.findings['37']).toEqual([{ kind: 'DEFECT', surface: '近中邻面' }]);
    expect(saved.allNormal).toBe(false);
    expect(await db.oralExams.count()).toBe(1);
    expect(await db.outbox.where('entityType').equals('OralExam').count()).toBe(1);
    const audit = await db.auditEvents.where('entityType').equals('OralExam').first();
    expect(audit?.action).toBe('CREATE');
  });

  it('拒绝非恒牙位，空白检查不能被默认解释为正常', async () => {
    await expect(saveOralExam({
      ...input(), findings: { '99': [{ kind: 'CARIES' }] },
    }, actor.id)).rejects.toMatchObject({ code: 'TOOTH_INVALID' });

    await expect(saveOralExam({
      ...input(), findings: {}, note: '', allNormal: false,
    }, actor.id)).rejects.toMatchObject({ code: 'ORAL_EXAM_EMPTY' });
  });

  it('明确未见异常或填写整体备注后才允许保存无牙位标记的检查', async () => {
    const normal = await saveOralExam({ ...input(), findings: {}, allNormal: true }, actor.id);
    expect(normal.allNormal).toBe(true);

    const noted = await saveOralExam({ ...input(), findings: {}, allNormal: false, note: '黏膜未见明显异常' }, actor.id);
    expect(noted.note).toBe('黏膜未见明显异常');

    await expect(saveOralExam({ ...input(), allNormal: true }, actor.id))
      .rejects.toMatchObject({ code: 'ORAL_EXAM_CONFLICT' });
  });

  it('修改时校验记录归属与版本，不能把记录改挂到其他患者或覆盖并发更新', async () => {
    const created = await saveOralExam(input(), actor.id);
    await expect(saveOralExam({
      ...input(otherPatient.id), id: created.id, expectedUpdatedAt: created.updatedAt,
    }, actor.id)).rejects.toMatchObject({ code: 'ORAL_EXAM_NOT_FOUND' });

    await db.oralExams.update(created.id, { updatedAt: '2026-12-13T10:00:00.000Z' });
    await expect(saveOralExam({
      ...input(), id: created.id, expectedUpdatedAt: created.updatedAt,
      note: '过期页面提交',
    }, actor.id)).rejects.toMatchObject({ code: 'VERSION_CONFLICT' });
  });
});
