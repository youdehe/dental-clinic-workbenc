import 'fake-indexeddb/auto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { db } from '@/data/db';
import type { Patient, User } from '@/domain/types';
import { createId, nowIso } from './id';
import { buildAiAnalysisSnapshot, getAiPreferences, prepareAiConfirmation } from './aiAssistantService';
import { parseAiAction, type AiAction } from '@/domain/aiAssistant';

const dentist: User = {
  id: 'u-ai-assistant', tenantId: 't', clinicId: 'c', createdAt: '', updatedAt: '', syncVersion: 1,
  name: 'AI 测试医生', role: 'DENTIST', title: '医生', active: true, initials: '医', color: '#000',
};

function patient(name: string, chartNo: string, phone?: string): Patient {
  const time = nowIso();
  return {
    id: createId('p'), tenantId: 't', clinicId: 'c', createdAt: time, updatedAt: time, syncVersion: 1,
    name, chartNo, phone, gender: 'FEMALE', tags: [], status: 'ACTIVE',
  };
}

function action(input: unknown): AiAction {
  const parsed = parseAiAction(input);
  if (!parsed.ok) throw new Error(parsed.errors.join('；'));
  return parsed.action;
}

beforeAll(async () => { await db.open(); });
beforeEach(async () => { await db.users.put(dentist); });
afterEach(async () => {
  await Promise.all(db.tables.map((table) => table.clear()));
  await db.users.put(dentist);
});
afterAll(async () => { await db.close(); await db.delete(); });

describe('AI confirmations and local analysis', () => {
  it('does not write a patient until the returned confirmation is executed', async () => {
    const draft = action({ type: 'preparePatient', input: { name: '待确认患者', gender: 'FEMALE', phone: '13800000000' } });
    const confirmation = await prepareAiConfirmation(dentist.id, draft);
    expect(confirmation?.title).toContain('新建患者');
    expect(await db.patients.count()).toBe(0);
    const result = await confirmation!.execute();
    expect(result.resultTitle).toContain('已为');
    expect(await db.patients.count()).toBe(1);
    const audits = await db.auditEvents.where('entityType').equals('AiAction').toArray();
    expect(audits).toHaveLength(1);
    expect(audits[0].summary).toContain('确认');
  });

  it('refuses ambiguous patient names and duplicate phones before confirmation', async () => {
    await db.patients.bulkPut([patient('同名', 'A001'), patient('同名', 'A002')]);
    const draft = action({ type: 'prepareFollowUp', input: { patientName: '同名', dueDate: '2026-12-20', type: 'VISIT' } });
    await expect(prepareAiConfirmation(dentist.id, draft)).rejects.toThrow('找到 2 位');
    const duplicate = action({ type: 'preparePatient', input: { name: '新患者', gender: 'MALE', phone: '13900000000' } });
    await db.patients.put(patient('已有', 'A003', '13900000000'));
    await expect(prepareAiConfirmation(dentist.id, duplicate)).rejects.toThrow('手机号已存在');
  });

  it('creates follow-up only after confirmation and preserves the selected patient', async () => {
    const existing = patient('随访患者', 'F001');
    await db.patients.put(existing);
    const draft = action({ type: 'prepareFollowUp', input: { patientId: existing.id, dueDate: '2026-12-20', type: 'PERIODONTAL', note: '复查牙周' } });
    const confirmation = await prepareAiConfirmation(dentist.id, draft);
    expect(await db.followUps.count()).toBe(0);
    await confirmation!.execute();
    const saved = await db.followUps.toArray();
    expect(saved).toHaveLength(1);
    expect(saved[0].patientId).toBe(existing.id);
    expect(saved[0].note).toBe('复查牙周');
    expect(saved[0].assigneeId).toBe(dentist.id);
  });

  it('creates an appointment only after confirmation and rechecks availability', async () => {
    const existing = patient('预约患者', 'A100');
    await db.patients.put(existing);
    const draft = action({ type: 'prepareAppointment', input: { patientId: existing.id, dentistName: dentist.name, dateTime: '2026-12-20T09:30', durationMinutes: 30, visitType: 'FOLLOW_UP' } });
    const confirmation = await prepareAiConfirmation(dentist.id, draft);
    expect(confirmation?.summary.some((item) => item.label === '医生' && item.value === dentist.name)).toBe(true);
    expect(await db.encounters.count()).toBe(0);
    await confirmation!.execute();
    const saved = await db.encounters.toArray();
    expect(saved).toHaveLength(1);
    expect(saved[0]).toMatchObject({ patientId: existing.id, dentistId: dentist.id, durationMinutes: 30, status: 'BOOKED' });
  });

  it('saves personal preferences only after confirmation', async () => {
    const preferences = await getAiPreferences(dentist.id);
    expect(preferences.hiddenHomeMetrics).toEqual([]);
    const draft = action({ type: 'updatePreferences', patch: { hiddenHomeMetrics: ['income'], homeShortcuts: ['newPatient'] } });
    const confirmation = await prepareAiConfirmation(dentist.id, draft);
    expect((await getAiPreferences(dentist.id)).hiddenHomeMetrics).toEqual([]);
    await confirmation!.execute();
    const saved = await getAiPreferences(dentist.id);
    expect(saved.hiddenHomeMetrics).toEqual(['income']);
    expect(saved.homeShortcuts).toEqual(['newPatient']);
  });

  it('computes a bounded local summary without requiring an AI request', async () => {
    const snapshot = await buildAiAnalysisSnapshot('today');
    expect(snapshot.metrics.newPatients).toBe(0);
    expect(snapshot.metrics.incomeFen).toBe(0);
    expect(snapshot.from).toBe(snapshot.to);
    const week = await buildAiAnalysisSnapshot('7d');
    expect(week.from).not.toBe(week.to);
  });
});
