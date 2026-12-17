import { describe, expect, it } from 'vitest';
import type { Encounter, Patient } from '@/domain/types';
import type { CasePresentationData } from './casePresentationService';
import { buildCaseDeck } from './caseDeckService';
import { exportCaseDeckPptx } from './caseDeckPptx';

const time = '2026-03-20T09:00:00.000Z';

const patient: Patient = {
  id: 'p-deck', tenantId: 't', clinicId: 'c', createdAt: time, updatedAt: time, syncVersion: 1,
  name: '赵敏', chartNo: 'CASE-300', gender: 'FEMALE', birthDate: '1995-02-01', tags: ['正畸'], status: 'ACTIVE',
};

function encounter(id: string, scheduledAt: string, patch: Partial<Encounter> = {}): Encounter {
  return {
    id, tenantId: 't', clinicId: 'c', createdAt: time, updatedAt: time, syncVersion: 1,
    patientId: patient.id, dentistId: 'u-1', scheduledAt, status: 'COMPLETED', visitType: 'FOLLOW_UP',
    chiefComplaint: '牙列不齐', diagnosis: '安氏I类错颌畸形', treatmentPlan: '固定矫治 18 个月',
    treatment: '粘接托槽', treatmentTags: ['正畸'], ...patch,
  };
}

function data(access = { encounters: true, assets: true, followUps: true, labOrders: true }): CasePresentationData {
  const visits = [
    { encounter: encounter('e2', '2026-03-20T09:00'), dentistName: '张医生', assetCount: 0, hasRecord: true, treatmentItems: ['正畸复诊'] },
    { encounter: encounter('e1', '2026-01-10T09:00', { treatment: '粘接托槽' }), dentistName: '张医生', assetCount: 0, hasRecord: true, treatmentItems: ['粘接托槽'] },
  ];
  return {
    patient, visits, assets: [], oralExams: [], perioExams: [], followUps: [], labOrders: [], dentists: [], access,
  };
}

describe('case deck pptx export', () => {
  it('没有影像时也能导出全部页面并生成可打开的 pptx 文件', async () => {
    const deck = buildCaseDeck(data(), { topicId: 'ortho', presenter: '张医生', organization: '示例口腔' });
    // 全部页面参与渲染，覆盖对比页与影像页的占位分支。
    const enabledDeck = { ...deck, slides: deck.slides.map((slide) => ({ ...slide, enabled: true })) };
    const { blob, fileName } = await exportCaseDeckPptx({ deck: enabledDeck, assets: [], fileName: '测试病例.pptx' });
    expect(fileName).toBe('测试病例.pptx');
    expect(blob.size).toBeGreaterThan(2000);
  });
});
