import { db } from '@/data/db';
import type { Membership, Patient } from '@/domain/types';
import { nowIso, todayLocal } from './id';
import { baseFields, queueUpsert } from './repository';

/** 患者标签中的系统会员标记；是否展示只由当前有效会员卡决定。 */
export const MEMBERSHIP_TAG_NAME = '会员';
const MEMBERSHIP_TAG_ID = 'patient-tag-membership-system';

export function hasActiveMembershipCard(cards: Membership[], asOf = todayLocal()): boolean {
  return cards.some((card) => !card.deletedAt
    && card.status === 'ACTIVE'
    && card.startDate <= asOf
    && card.endDate >= asOf);
}

/**
 * 返回用于展示、筛选和发券人群判断的标签。
 * 无论历史数据是否残留或缺少“会员”，都以当前有效卡实时派生。
 */
export function patientEffectiveTags(
  patient: Pick<Patient, 'tags'>,
  cards: Membership[] = [],
  asOf = todayLocal(),
): string[] {
  const retained = patient.tags.filter((tag) => tag !== MEMBERSHIP_TAG_NAME);
  return hasActiveMembershipCard(cards, asOf) ? [MEMBERSHIP_TAG_NAME, ...retained] : retained;
}

/** 开卡、续费或取消后调用；必须与会员卡写入处于同一事务。 */
export async function syncPatientMembershipTag(
  patientId: string,
  asOf = todayLocal(),
): Promise<boolean> {
  const [patient, cards] = await Promise.all([
    db.patients.get(patientId),
    db.memberships.where('patientId').equals(patientId).toArray(),
  ]);
  if (!patient || patient.deletedAt) return false;
  const active = hasActiveMembershipCard(cards, asOf);
  const tags = patient.tags.filter((tag) => tag !== MEMBERSHIP_TAG_NAME);
  const nextTags = active ? [MEMBERSHIP_TAG_NAME, ...tags] : tags;
  if (nextTags.length === patient.tags.length && nextTags.every((tag, index) => tag === patient.tags[index])) {
    return active;
  }
  const timestamp = nowIso();
  const updated: Patient = {
    ...patient,
    tags: nextTags,
    groupName: patient.groupName === MEMBERSHIP_TAG_NAME ? undefined : patient.groupName,
    updatedAt: timestamp,
    syncVersion: patient.syncVersion + 1,
  };
  await db.patients.put(updated);
  await queueUpsert('Patient', updated);
  return active;
}

/**
 * 启动时清理历史手工“会员”分组及过期残留标签。
 * 只同步患者档案和同步队列，不写业务审计，避免每天打开应用产生大量重复日志。
 */
export async function reconcileAllPatientMembershipTags(): Promise<{ updated: number }> {
  return db.transaction('rw', [db.patients, db.memberships, db.patientTags, db.outbox], async () => {
    const [patients, cards] = await Promise.all([
      db.patients.filter((patient) => !patient.deletedAt).toArray(),
      db.memberships.filter((card) => !card.deletedAt).toArray(),
    ]);
    const existingTag = await db.patientTags.filter((tag) => tag.name === MEMBERSHIP_TAG_NAME && !tag.deletedAt).first();
    if (!existingTag) {
      const timestamp = nowIso();
      const sortOrder = await db.patientTags.count();
      const tag = {
        ...baseFields(), id: MEMBERSHIP_TAG_ID, name: MEMBERSHIP_TAG_NAME, color: '#8b5cf6', active: true, sortOrder,
        note: '系统动态标签：随有效会员卡自动添加或移除',
      };
      await db.patientTags.put(tag);
      await queueUpsert('PatientTag', tag);
    }
    const today = todayLocal();
    const activeByPatient = new Map<string, boolean>();
    for (const card of cards) {
      if (!hasActiveMembershipCard([card], today)) continue;
      activeByPatient.set(card.patientId, true);
    }
    let updated = 0;
    for (const patient of patients) {
      const active = activeByPatient.get(patient.id) === true;
      const tags = patient.tags.filter((tag) => tag !== MEMBERSHIP_TAG_NAME);
      const nextTags = active ? [MEMBERSHIP_TAG_NAME, ...tags] : tags;
      const groupName = patient.groupName === MEMBERSHIP_TAG_NAME ? undefined : patient.groupName;
      if (groupName === patient.groupName && nextTags.length === patient.tags.length
        && nextTags.every((tag, index) => tag === patient.tags[index])) continue;
      const timestamp = nowIso();
      const next: Patient = {
        ...patient,
        tags: nextTags,
        groupName,
        updatedAt: timestamp,
        syncVersion: patient.syncVersion + 1,
      };
      await db.patients.put(next);
      await queueUpsert('Patient', next);
      updated += 1;
    }
    return { updated };
  });
}
