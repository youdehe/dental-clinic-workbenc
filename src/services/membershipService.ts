import { db } from '@/data/db';
import type {
  FinancePaymentMethod, Membership, MembershipLevel, MemberPlan, MemberPlanCouponGrant, MemberDiscountScope, MemberSettings, User,
} from '@/domain/types';
import { formatMoneyFen, saveFinanceTransaction } from './financeService';
import { nowIso, todayLocal } from './id';
import { recordAudit } from './audit';
import { baseFields, BusinessError, queueUpsert, requireActor, requirePermission } from './repository';
import { issueCouponInstances, normalizeScope } from './couponService';
import { MEMBERSHIP_TAG_NAME, syncPatientMembershipTag } from './membershipTagService';

export const MEMBER_SETTINGS_ID = 'member-settings-default';

export const MEMBERSHIP_LEVEL_LABELS: Record<MembershipLevel, string> = {
  BASIC: '基础卡',
  VIP: 'VIP 卡',
  FAMILY: '家庭卡',
};

export const MEMBERSHIP_LEVELS: MembershipLevel[] = ['BASIC', 'VIP', 'FAMILY'];

export type MembershipDisplayStatus = 'PENDING' | 'ACTIVE' | 'EXPIRED' | 'CANCELLED';

export const MEMBERSHIP_STATUS_LABELS: Record<MembershipDisplayStatus, string> = {
  PENDING: '待生效',
  ACTIVE: '生效中',
  EXPIRED: '已到期',
  CANCELLED: '已取消',
};

export function defaultMemberSettings(): MemberSettings {
  return {
    ...baseFields(),
    id: MEMBER_SETTINGS_ID,
    levels: {
      BASIC: { discountPercent: 100, pointsMultiplier: 1 },
      VIP: { discountPercent: 100, pointsMultiplier: 1 },
      FAMILY: { discountPercent: 100, pointsMultiplier: 1 },
    },
    earnEnabled: false,
    pointsPerYuan: 1,
    redeemEnabled: false,
    pointsPerYuanForRedemption: 100,
    maxRedeemPercent: 100,
  };
}

function mergeSettings(saved: MemberSettings): MemberSettings {
  const fallback = defaultMemberSettings();
  return {
    ...fallback,
    ...saved,
    levels: {
      BASIC: { ...fallback.levels.BASIC, ...saved.levels?.BASIC },
      VIP: { ...fallback.levels.VIP, ...saved.levels?.VIP },
      FAMILY: { ...fallback.levels.FAMILY, ...saved.levels?.FAMILY },
    },
  };
}

export async function getMemberSettings(): Promise<MemberSettings> {
  const saved = await db.memberSettings.get(MEMBER_SETTINGS_ID);
  return saved ? mergeSettings(saved) : defaultMemberSettings();
}

/** 指定套餐卡按开卡快照；未指定套餐的历史卡沿用当前等级默认权益。 */
export function effectiveMembershipDiscount(membership: Membership | undefined, settings: MemberSettings | undefined): number {
  if (!membership) return 100;
  if (membership.packageDiscountPercent !== undefined) {
    return Math.min(100, Math.max(0, membership.packageDiscountPercent));
  }
  return settings?.levels?.[membership.level]?.discountPercent ?? 100;
}

export function membershipDisplayStatus(membership: Membership, asOf = todayLocal()): MembershipDisplayStatus {
  if (membership.status === 'CANCELLED' || membership.deletedAt) return 'CANCELLED';
  if (membership.startDate > asOf) return 'PENDING';
  if (membership.endDate < asOf || membership.status === 'EXPIRED') return 'EXPIRED';
  return 'ACTIVE';
}

export function sortMembershipsByPeriod(rows: Membership[]): Membership[] {
  return [...rows].filter((item) => !item.deletedAt).sort((a, b) => (
    b.startDate.localeCompare(a.startDate) || b.createdAt.localeCompare(a.createdAt)
  ));
}

/** 当前生效卡；若历史数据异常存在多张，取开始日期最晚的一张。 */
export function currentMembership(rows: Membership[], asOf = todayLocal()): Membership | undefined {
  return sortMembershipsByPeriod(rows)
    .filter((item) => membershipDisplayStatus(item, asOf) === 'ACTIVE')[0];
}

export function upcomingMembership(rows: Membership[], asOf = todayLocal()): Membership | undefined {
  return sortMembershipsByPeriod(rows)
    .filter((item) => membershipDisplayStatus(item, asOf) === 'PENDING')[0];
}

function assertDate(value: string, label: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || Number.isNaN(new Date(`${value}T12:00:00`).getTime())) {
    throw new BusinessError('MEMBERSHIP_DATE_INVALID', `请选择有效的${label}。`);
  }
}

export function addDays(date: string, days: number): string {
  const parsed = new Date(`${date}T12:00:00`);
  parsed.setDate(parsed.getDate() + days);
  const year = parsed.getFullYear();
  const month = String(parsed.getMonth() + 1).padStart(2, '0');
  const day = String(parsed.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

/** 按自然月计算有效期：开始日起 N 个月，到期日为对应日期的前一天。 */
export function membershipEndDate(startDate: string, months: number): string {
  if (!Number.isInteger(months) || months < 1 || months > 120) {
    throw new BusinessError('MEMBERSHIP_TERM_INVALID', '会员有效期需为 1–120 个月。');
  }
  const start = new Date(`${startDate}T12:00:00`);
  const target = new Date(start.getFullYear(), start.getMonth() + months, start.getDate(), 12);
  // 例如 1 月 31 日加一个月溢出到 3 月，setDate(0) 已回到 2 月最后一天，不能再减一天。
  const monthOverflow = target.getDate() !== start.getDate();
  if (monthOverflow) target.setDate(0);
  else target.setDate(target.getDate() - 1);
  const year = target.getFullYear();
  const month = String(target.getMonth() + 1).padStart(2, '0');
  const day = String(target.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

/** 从最晚一张仍有效或待生效卡的到期次日续费，绝不缩短已有有效期。 */
export function renewalStartDate(rows: Membership[], asOf = todayLocal()): string {
  const future = sortMembershipsByPeriod(rows).filter((item) => {
    const status = membershipDisplayStatus(item, asOf);
    return (status === 'ACTIVE' || status === 'PENDING') && item.endDate >= asOf;
  });
  const latestEnd = future.reduce((max, item) => item.endDate > max ? item.endDate : max, '');
  return latestEnd ? addDays(latestEnd, 1) : asOf;
}

export interface SaveMembershipInput {
  patientId: string;
  level: MembershipLevel;
  planName: string;
  startDate: string;
  endDate: string;
  feeFen: number;
  isRenewal: boolean;
  previousId?: string;
  packageId?: string;
  requestKey?: string;
  note?: string;
  /** 本次是否已实际收到卡费；未收款时只建卡，不虚构财务流水。 */
  feePaid?: boolean;
  paymentMethod?: FinancePaymentMethod;
  paymentMethodLabel?: string;
}

export async function saveMembership(input: SaveMembershipInput, actorId: string): Promise<Membership> {
  await requireActor(actorId);
  const planName = input.planName.trim();
  if (!planName) throw new BusinessError('MEMBERSHIP_PLAN_REQUIRED', '请填写会员卡名称。');
  if (!MEMBERSHIP_LEVELS.includes(input.level)) throw new BusinessError('MEMBERSHIP_LEVEL_INVALID', '会员等级无效。');
  assertDate(input.startDate, '开始日期');
  assertDate(input.endDate, '到期日期');
  if (input.endDate < input.startDate) throw new BusinessError('MEMBERSHIP_PERIOD_INVALID', '到期日期不能早于开始日期。');
  if (!Number.isSafeInteger(input.feeFen) || input.feeFen < 0 || input.feeFen > 10_000_000_000) {
    throw new BusinessError('MEMBERSHIP_FEE_INVALID', '卡费需为不超过两位小数的有效金额。');
  }

  return db.transaction('rw', db.tables, async () => {
    if (input.requestKey) {
      const duplicate = await db.memberships.where('requestKey').equals(input.requestKey).first();
      if (duplicate && duplicate.patientId === input.patientId) return duplicate;
      if (duplicate) throw new BusinessError('MEMBERSHIP_REQUEST_CONFLICT', '开卡请求键已用于其他患者，请刷新后重试。');
    }
    const patient = await db.patients.get(input.patientId);
    if (!patient || patient.deletedAt) throw new BusinessError('PATIENT_NOT_FOUND', '患者档案不存在或已删除。');
    if (input.previousId && !(await db.memberships.get(input.previousId))) {
      throw new BusinessError('MEMBERSHIP_PREVIOUS_NOT_FOUND', '关联的原会员卡不存在，请刷新后重试。');
    }
    const plan = input.packageId ? await db.memberPlans.get(input.packageId) : undefined;
    if (input.packageId && (!plan || plan.deletedAt)) {
      throw new BusinessError('MEMBER_PLAN_NOT_FOUND', '所选会员套餐不存在，请刷新后重新选择。');
    }
    if (plan && !plan.active) {
      throw new BusinessError('MEMBER_PLAN_INACTIVE', '所选会员套餐已停用，请选择其他套餐。');
    }
    const timestamp = nowIso();
    const saved: Membership = {
      ...baseFields(),
      patientId: input.patientId,
      planName,
      level: input.level,
      startDate: input.startDate,
      endDate: input.endDate,
      feeFen: input.feeFen,
      status: 'ACTIVE',
      isRenewal: input.isRenewal,
      previousId: input.previousId,
      packageId: plan?.id,
      packageDiscountPercent: plan?.discountPercent,
      packageScope: plan?.discountScope,
      packageThresholdFen: plan?.discountThresholdFen ?? 0,
      packageCouponGrants: plan?.couponGrants,
      requestKey: input.requestKey,
      note: input.note?.trim() || undefined,
    };
    await db.memberships.put(saved);
    // 按今天判断当前标签：未来卡不提前打标，补录的过期卡也不会重新获得会员标记。
    await syncPatientMembershipTag(input.patientId);
    if (plan?.couponGrants?.length) {
      const grantKey = input.requestKey ? `membership:${input.requestKey}` : `membership:${saved.id}`;
      for (const grant of plan.couponGrants) {
        await issueCouponInstances({
          templateId: grant.templateId, patientId: input.patientId, quantity: grant.quantity,
          sourceType: 'PLAN', membershipId: saved.id,
          idempotencyKey: `${grantKey}:${saved.id}:${grant.templateId}`,
          reason: `${input.isRenewal ? '续费' : '开卡'}套餐「${plan.name}」赠送`, actorId,
        });
      }
    }

    if (input.feePaid && input.feeFen > 0) {
      await saveFinanceTransaction({
        type: 'INCOME',
        category: 'MEMBERSHIP_FEE',
        amountFen: input.feeFen,
        occurredAt: todayLocal(),
        paymentMethod: input.paymentMethod ?? 'CASH',
        paymentMethodLabel: input.paymentMethodLabel,
        summary: `${patient.name} 会员卡费：${planName}`,
        patientId: patient.id,
        membershipId: saved.id,
        cashEffect: true,
        note: input.note,
      }, actorId);
    }

    await queueUpsert('Membership', saved);
    await recordAudit({
      actorId,
      action: 'CREATE',
      entityType: 'Membership',
      entityId: saved.id,
      summary: `${input.isRenewal ? '续费' : '开卡'} ${patient.name}：${planName}，${input.startDate} 至 ${input.endDate}，卡费 ${formatMoneyFen(input.feeFen)} 元${input.feePaid && input.feeFen > 0 ? '（已收）' : '（未登记收款）'}`,
      after: saved,
    });
    return saved;
  });
}

export async function cancelMembership(membershipId: string, reason: string, actorId: string): Promise<Membership> {
  await requirePermission(actorId, 'action.memberManage', '当前员工没有取消会员卡的权限；已收卡费退款请在财务流水中另行核对。');
  const cancelReason = reason.trim();
  if (!cancelReason) throw new BusinessError('CANCEL_REASON_REQUIRED', '请填写取消原因。');
  return db.transaction('rw', [db.memberships, db.patients, db.outbox, db.auditEvents], async () => {
    const before = await db.memberships.get(membershipId);
    if (!before || before.deletedAt) throw new BusinessError('MEMBERSHIP_NOT_FOUND', '会员卡不存在。');
    if (before.status === 'CANCELLED') throw new BusinessError('MEMBERSHIP_ALREADY_CANCELLED', '该会员卡已经取消。');
    const timestamp = nowIso();
    const updated: Membership = {
      ...before,
      status: 'CANCELLED',
      cancelledAt: timestamp,
      cancelReason,
      updatedAt: timestamp,
      syncVersion: before.syncVersion + 1,
    };
    await db.memberships.put(updated);
    const remainsMember = await syncPatientMembershipTag(before.patientId);
    await queueUpsert('Membership', updated);
    await recordAudit({
      actorId, action: 'UPDATE', entityType: 'Membership', entityId: updated.id,
      summary: `取消会员卡 ${before.planName}：${cancelReason}${remainsMember ? '' : '；系统“会员”标签已移除'}`, before, after: updated,
    });
    return updated;
  });
}

export interface MemberSettingsInput {
  levels: Record<MembershipLevel, { discountPercent: number; pointsMultiplier: number }>;
  earnEnabled: boolean;
  pointsPerYuan: number;
  redeemEnabled: boolean;
  pointsPerYuanForRedemption: number;
  maxRedeemPercent: number;
}

function percent(value: number, label: string): number {
  if (!Number.isFinite(value) || value < 0 || value > 100) {
    throw new BusinessError('MEMBER_SETTING_INVALID', `${label}需为 0–100 之间的数值。`);
  }
  return Math.round(value * 100) / 100;
}

export async function saveMemberSettings(input: MemberSettingsInput, actorId: string): Promise<MemberSettings> {
  await requirePermission(actorId, 'action.memberManage', '仅被授权管理会员的员工可修改会员等级与积分规则。');
  if (!Number.isFinite(input.pointsPerYuan) || input.pointsPerYuan < 0 || input.pointsPerYuan > 100 || Math.round(input.pointsPerYuan * 10) !== input.pointsPerYuan * 10) {
    throw new BusinessError('POINTS_RATE_INVALID', '每元积分需为 0–100 之间、最多一位小数的数值。');
  }
  if (!Number.isInteger(input.pointsPerYuanForRedemption) || input.pointsPerYuanForRedemption < 1 || input.pointsPerYuanForRedemption > 100_000) {
    throw new BusinessError('POINTS_REDEEM_RATE_INVALID', '积分抵扣比例需为 1–100000 的整数，表示多少积分抵 1 元。');
  }
  const values: MemberSettingsInput = {
    levels: {
      BASIC: {
        discountPercent: percent(input.levels.BASIC.discountPercent, '基础卡折扣'),
        pointsMultiplier: percent(input.levels.BASIC.pointsMultiplier, '基础卡积分倍率'),
      },
      VIP: {
        discountPercent: percent(input.levels.VIP.discountPercent, 'VIP 卡折扣'),
        pointsMultiplier: percent(input.levels.VIP.pointsMultiplier, 'VIP 卡积分倍率'),
      },
      FAMILY: {
        discountPercent: percent(input.levels.FAMILY.discountPercent, '家庭卡折扣'),
        pointsMultiplier: percent(input.levels.FAMILY.pointsMultiplier, '家庭卡积分倍率'),
      },
    },
    earnEnabled: !!input.earnEnabled,
    pointsPerYuan: input.pointsPerYuan,
    redeemEnabled: !!input.redeemEnabled,
    pointsPerYuanForRedemption: input.pointsPerYuanForRedemption,
    maxRedeemPercent: percent(input.maxRedeemPercent, '积分抵扣上限'),
  };
  return db.transaction('rw', [db.memberSettings, db.outbox, db.auditEvents], async () => {
    const before = await db.memberSettings.get(MEMBER_SETTINGS_ID);
    const timestamp = nowIso();
    const saved: MemberSettings = before ? {
      ...before, ...values, updatedAt: timestamp, syncVersion: before.syncVersion + 1,
    } : { ...baseFields(), ...values, id: MEMBER_SETTINGS_ID };
    await db.memberSettings.put(saved);
    await queueUpsert('MemberSettings', saved);
    await recordAudit({
      actorId, action: before ? 'UPDATE' : 'CREATE', entityType: 'MemberSettings', entityId: saved.id,
      summary: '保存会员等级折扣、积分获取与抵扣规则', before, after: saved,
    });
    return saved;
  });
}

export interface SaveMemberPlanInput {
  id?: string;
  name: string;
  level: MembershipLevel;
  durationMonths: number;
  feeFen: number;
  discountEnabled: boolean;
  discountPercent: number;
  discountScope?: MemberDiscountScope;
  discountThresholdFen?: number;
  couponGrants?: MemberPlanCouponGrant[];
  active: boolean;
  note?: string;
}

export async function saveMemberPlan(input: SaveMemberPlanInput, actorId: string): Promise<MemberPlan> {
  await requirePermission(actorId, 'action.memberManage', '仅被授权管理会员的员工可维护会员套餐。');
  const name = input.name.trim();
  if (!name || name.length > 60) throw new BusinessError('MEMBER_PLAN_NAME_INVALID', '套餐名称需为 1–60 个字符。');
  if (!MEMBERSHIP_LEVELS.includes(input.level)) throw new BusinessError('MEMBERSHIP_LEVEL_INVALID', '会员等级无效。');
  if (!Number.isInteger(input.durationMonths) || input.durationMonths < 1 || input.durationMonths > 120) {
    throw new BusinessError('MEMBER_PLAN_DURATION_INVALID', '套餐有效期需为 1–120 个月。');
  }
  if (!Number.isSafeInteger(input.feeFen) || input.feeFen < 0 || input.feeFen > 10_000_000_000) {
    throw new BusinessError('MEMBER_PLAN_FEE_INVALID', '套餐卡费需为不超过两位小数的有效金额。');
  }
  const discountPercent = input.discountEnabled ? percent(input.discountPercent, '套餐折扣') : 100;
  if (input.discountEnabled && discountPercent >= 100) {
    throw new BusinessError('MEMBER_PLAN_DISCOUNT_INVALID', '有优惠折扣时请填写小于 100 的折扣比例；无优惠请关闭折扣。');
  }
  const thresholdFen = input.discountThresholdFen ?? 0;
  if (!Number.isSafeInteger(thresholdFen) || thresholdFen < 0 || thresholdFen > 10_000_000_000) {
    throw new BusinessError('MEMBER_PLAN_THRESHOLD_INVALID', '套餐使用门槛需为不小于 0 的有效金额。');
  }
  const discountScope = input.discountEnabled
    ? await normalizeScope(input.discountScope ?? { mode: 'ALL' })
    : input.discountScope;
  const couponGrants = input.couponGrants?.filter((grant) => grant.quantity > 0) ?? [];
  if (couponGrants.length > 20) throw new BusinessError('MEMBER_PLAN_COUPON_LIMIT', '每个套餐最多配置 20 种赠券。');
  if (new Set(couponGrants.map((grant) => grant.templateId)).size !== couponGrants.length) {
    throw new BusinessError('MEMBER_PLAN_COUPON_DUPLICATED', '同一优惠券不能重复添加，请直接调整赠送数量。');
  }
  for (const grant of couponGrants) {
    if (!Number.isInteger(grant.quantity) || grant.quantity < 1 || grant.quantity > 100) {
      throw new BusinessError('MEMBER_PLAN_COUPON_QUANTITY', '每种赠券数量需为 1–100 的整数。');
    }
  }
  const templates = await db.couponTemplates.bulkGet(couponGrants.map((grant) => grant.templateId));
  const normalizedGrants = couponGrants.map((grant, index) => {
    const template = templates[index];
    if (!template || template.deletedAt) throw new BusinessError('COUPON_NOT_FOUND', '套餐包含的优惠券不存在，请移除后重新选择。');
    return { templateId: template.id, quantity: grant.quantity, name: template.name };
  });
  return db.transaction('rw', [db.memberPlans, db.memberships, db.outbox, db.auditEvents], async () => {
    const duplicated = await db.memberPlans.filter((item) => !item.deletedAt && item.name === name && item.id !== input.id).first();
    if (duplicated) throw new BusinessError('MEMBER_PLAN_DUPLICATED', `已存在会员套餐「${name}」。`);
    const before = input.id ? await db.memberPlans.get(input.id) : undefined;
    if (input.id && (!before || before.deletedAt)) throw new BusinessError('MEMBER_PLAN_NOT_FOUND', '会员套餐不存在，请刷新后重试。');
    const timestamp = nowIso();
    const saved: MemberPlan = before ? {
      ...before,
      name, level: input.level, durationMonths: input.durationMonths, feeFen: input.feeFen,
      discountEnabled: !!input.discountEnabled, discountPercent,
      discountScope, discountThresholdFen: thresholdFen, couponGrants: normalizedGrants,
      active: !!input.active,
      note: input.note?.trim() || undefined, updatedAt: timestamp, syncVersion: before.syncVersion + 1,
    } : {
      ...baseFields(), name, level: input.level, durationMonths: input.durationMonths, feeFen: input.feeFen,
      discountEnabled: !!input.discountEnabled, discountPercent,
      discountScope, discountThresholdFen: thresholdFen, couponGrants: normalizedGrants,
      active: !!input.active,
      sortOrder: await db.memberPlans.count(), note: input.note?.trim() || undefined,
    };
    await db.memberPlans.put(saved);
    await queueUpsert('MemberPlan', saved);
    await recordAudit({
      actorId, action: before ? 'UPDATE' : 'CREATE', entityType: 'MemberPlan', entityId: saved.id,
      summary: `${before ? '编辑' : '新增'}会员套餐「${name}」：${input.discountEnabled ? `${discountPercent}% 折扣` : '无优惠折扣'}`,
      before, after: saved,
    });
    return saved;
  });
}

export async function deleteMemberPlan(id: string, actorId: string): Promise<void> {
  await requirePermission(actorId, 'action.memberManage', '当前员工无权删除会员套餐。');
  await db.transaction('rw', [db.memberPlans, db.memberships, db.outbox, db.auditEvents], async () => {
    const before = await db.memberPlans.get(id);
    if (!before || before.deletedAt) throw new BusinessError('MEMBER_PLAN_NOT_FOUND', '会员套餐不存在。');
    const used = await db.memberships.filter((item) => item.packageId === id).count();
    if (used > 0) throw new BusinessError('MEMBER_PLAN_IN_USE', `已有 ${used} 张会员卡使用该套餐，不能删除；请改为停用，历史卡和流水会继续保留。`);
    await db.memberPlans.delete(id);
    await db.outbox.add({
      ...baseFields(), entityType: 'MemberPlan', entityId: id, operation: 'DELETE',
      payload: before, attemptCount: 0, status: 'PENDING',
    });
    await recordAudit({
      actorId, action: 'DELETE', entityType: 'MemberPlan', entityId: id,
      summary: `删除未使用的会员套餐「${before.name}」`, before, after: undefined,
    });
  });
}

export async function actorIsAdmin(actorId: string): Promise<User> {
  return requirePermission(actorId, 'action.memberManage', '当前员工没有会员资金、积分或整批冲正的管理权限。');
}
