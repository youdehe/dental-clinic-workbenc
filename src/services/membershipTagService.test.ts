import 'fake-indexeddb/auto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { db } from '@/data/db';
import type { Membership, Patient, User } from '@/domain/types';
import { saveMembership, cancelMembership } from './membershipService';
import {
  MEMBERSHIP_TAG_NAME, hasActiveMembershipCard, patientEffectiveTags,
  reconcileAllPatientMembershipTags,
} from './membershipTagService';
import { updatePatientTags } from './patientService';
import { deletePatientTag, savePatientTag } from './patientTagService';

const actor: User = {
  id: 'u-member-tag', tenantId: 't', clinicId: 'c', createdAt: '', updatedAt: '', syncVersion: 1,
  name: '会员标签管理员', role: 'ADMIN', title: '管理员', active: true, initials: '签', color: '#000',
};
const patient: Patient = {
  id: 'p-member-tag', tenantId: 't', clinicId: 'c', createdAt: '', updatedAt: '', syncVersion: 1,
  chartNo: 'TEST-MEMBER-TAG', name: '会员标签测试患者', gender: 'FEMALE',
  tags: ['会员', '种植'], groupName: '会员', status: 'ACTIVE',
};

function card(overrides: Partial<Membership> = {}): Membership {
  return {
    id: 'm-tag-1', tenantId: 't', clinicId: 'c', createdAt: '', updatedAt: '', syncVersion: 1,
    patientId: patient.id, planName: 'VIP', level: 'VIP', startDate: '2026-01-01', endDate: '2026-12-31',
    feeFen: 0, status: 'ACTIVE', isRenewal: false, ...overrides,
  };
}

const input = {
  patientId: patient.id, level: 'VIP' as const, planName: 'VIP 年卡',
  startDate: '2026-01-01', endDate: '2026-12-31', feeFen: 0, isRenewal: false,
};

beforeAll(async () => { await db.open(); });
beforeEach(async () => {
  await Promise.all(db.tables.map((table) => table.clear()));
  await db.users.put(actor);
  await db.patients.put(patient);
});
afterAll(async () => { await db.close(); await db.delete(); });

describe('membership dynamic tag', () => {
  it('仅当前有效卡保留会员标签，其他手工标签不受影响', () => {
    expect(patientEffectiveTags(patient, [card()], '2026-12-16')).toEqual(['会员', '种植']);
    expect(patientEffectiveTags(patient, [card({ endDate: '2026-12-15' })], '2026-12-16')).toEqual(['种植']);
    expect(patientEffectiveTags(patient, [card({ startDate: '2026-12-17' })], '2026-12-16')).toEqual(['种植']);
    expect(patientEffectiveTags(patient, [card({ status: 'CANCELLED' })], '2026-12-16')).toEqual(['种植']);
    expect(hasActiveMembershipCard([
      card({ id: 'old', endDate: '2026-12-15' }),
      card({ id: 'new', startDate: '2026-12-01', endDate: '2027-12-31' }),
    ], '2026-12-16')).toBe(true);
  });

  it('启动核对清理过期残留和会员分组，并补齐系统标签字典', async () => {
    await db.memberships.put(card({ endDate: '2020-01-01' }));
    const result = await reconcileAllPatientMembershipTags();
    const saved = await db.patients.get(patient.id);
    const tag = await db.patientTags.filter((item) => item.name === MEMBERSHIP_TAG_NAME).first();
    expect(result.updated).toBe(1);
    expect(saved?.tags).toEqual(['种植']);
    expect(saved?.groupName).toBeUndefined();
    expect(tag?.name).toBe(MEMBERSHIP_TAG_NAME);
  });

  it('开卡与取消在同一业务链路维护标签，仍有其他有效卡时不误删', async () => {
    await saveMembership({ ...input, startDate: '2026-12-01', endDate: '2027-12-31' }, actor.id);
    expect((await db.patients.get(patient.id))?.tags).toContain(MEMBERSHIP_TAG_NAME);
    const second = await saveMembership({ ...input, requestKey: 'second-card', startDate: '2026-12-01', endDate: '2027-06-30' }, actor.id);
    const first = (await db.memberships.where('patientId').equals(patient.id).toArray()).find((item) => item.id !== second.id)!;
    await cancelMembership(second.id, '测试取消其中一张卡', actor.id);
    expect((await db.patients.get(patient.id))?.tags).toContain(MEMBERSHIP_TAG_NAME);
    await cancelMembership(first.id, '取消最后一张有效卡', actor.id);
    expect((await db.patients.get(patient.id))?.tags).not.toContain(MEMBERSHIP_TAG_NAME);
  });

  it('手工编辑不能移除或重复添加系统会员标签', async () => {
    await db.memberships.put(card({ startDate: '2020-01-01', endDate: '2099-12-31' }));
    await updatePatientTags(patient.id, ['会员', '种植', '复诊'], actor.id);
    const saved = await db.patients.get(patient.id);
    expect(saved?.tags.filter((tag) => tag === MEMBERSHIP_TAG_NAME)).toHaveLength(1);
    expect(saved?.tags).toContain('复诊');
    await db.memberships.update(card().id, { status: 'CANCELLED' });
    await updatePatientTags(patient.id, ['种植'], actor.id);
    expect((await db.patients.get(patient.id))?.tags).not.toContain(MEMBERSHIP_TAG_NAME);
  });

  it('会员标签字典不能改名或删除，但可维护颜色和说明', async () => {
    await reconcileAllPatientMembershipTags();
    const tag = (await db.patientTags.filter((item) => item.name === MEMBERSHIP_TAG_NAME).first())!;
    await expect(deletePatientTag(tag.id, actor.id)).rejects.toMatchObject({ code: 'MEMBERSHIP_TAG_RESERVED' });
    await expect(savePatientTag({
      id: tag.id, name: 'VIP会员', color: tag.color, active: true,
    }, actor.id)).rejects.toMatchObject({ code: 'MEMBERSHIP_TAG_RESERVED' });
    await savePatientTag({ id: tag.id, name: '会员', color: '#12b3b3', note: '系统自动', active: true }, actor.id);
    expect((await db.patientTags.get(tag.id))?.color).toBe('#12b3b3');
    await savePatientTag({ id: tag.id, name: '会员', color: '#12b3b3', note: '系统自动', active: false }, actor.id);
    expect((await db.patientTags.get(tag.id))?.active).toBe(true);
  });
});
