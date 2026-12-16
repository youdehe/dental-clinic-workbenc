import { db } from '@/data/db';
import type {
  CouponGrantRule, CouponGrantRun, CouponInstance, CouponRuleSnapshot, CouponTemplate,
  MemberDiscountScope, Membership, MembershipLevel, Patient, ReceivableItem,
} from '@/domain/types';
import { allocateIntegerAmounts } from '@/domain/chargePricing';
import { hasPermission } from '@/domain/permissions';
import { nowIso, todayLocal } from './id';
import { recordAudit } from './audit';
import { baseFields, BusinessError, queueUpsert, requireActor, requirePermission } from './repository';
import { patientEffectiveTags } from './membershipTagService';

export const COUPON_LEVEL_LABELS: Record<MembershipLevel, string> = {
  BASIC: '基础卡', VIP: 'VIP 卡', FAMILY: '家庭卡',
};

function addDays(value: string, days: number): string {
  const date = new Date(`${value}T12:00:00`);
  date.setDate(date.getDate() + days);
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function currentMembership<T extends { status: string; startDate: string; endDate: string; deletedAt?: string | null }>(cards: T[], asOf = todayLocal()): T | undefined {
  const active = cards.filter((card) => !card.deletedAt && card.status === 'ACTIVE' && card.startDate <= asOf && card.endDate >= asOf)
    .sort((a, b) => b.endDate.localeCompare(a.endDate));
  return active[0];
}

export interface CouponTemplateInput extends CouponRuleSnapshot {
  id?: string;
  name: string;
  totalQuantity?: number;
  perPatientLimit: number;
  active: boolean;
  note?: string;
}

export function couponRuleOf(template: CouponTemplate | CouponRuleSnapshot): CouponRuleSnapshot {
  return {
    kind: template.kind,
    amountFen: template.amountFen,
    discountPercent: template.discountPercent,
    maxDiscountFen: template.maxDiscountFen,
    minSpendFen: template.minSpendFen,
    scope: template.scope,
    validityType: template.validityType,
    startDate: template.startDate,
    endDate: template.endDate,
    validDays: template.validDays,
    allowMembershipStack: template.allowMembershipStack,
  };
}

function validDate(value: string | undefined, label: string): string {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value) || Number.isNaN(new Date(`${value}T12:00:00`).getTime())) {
    throw new BusinessError('COUPON_DATE_INVALID', `请选择有效的${label}。`);
  }
  return value;
}

function money(value: number | undefined, label: string, min = 1): number | undefined {
  if (value === undefined) return undefined;
  if (!Number.isSafeInteger(value) || value < min || value > 10_000_000_000) {
    throw new BusinessError('COUPON_AMOUNT_INVALID', `${label}需为不超过两位小数的有效金额。`);
  }
  return value;
}

export function validateCouponRule(rule: CouponRuleSnapshot): CouponRuleSnapshot {
  const minSpendFen = rule.minSpendFen ?? 0;
  if (!Number.isSafeInteger(minSpendFen) || minSpendFen < 0 || minSpendFen > 10_000_000_000) {
    throw new BusinessError('COUPON_THRESHOLD_INVALID', '使用门槛需为不小于 0 的有效金额。');
  }
  if (!rule.scope || !['ALL', 'ITEMS', 'CATEGORIES'].includes(rule.scope.mode)) {
    throw new BusinessError('COUPON_SCOPE_INVALID', '请选择优惠券适用项目范围。');
  }
  if (rule.scope.mode === 'ITEMS' && !(rule.scope.treatmentItemIds?.length || rule.scope.items?.length)) {
    throw new BusinessError('COUPON_SCOPE_EMPTY', '指定项目可用时，请至少选择一个收费项目。');
  }
  if (rule.scope.mode === 'CATEGORIES' && !rule.scope.categories?.length) {
    throw new BusinessError('COUPON_SCOPE_EMPTY', '指定分类可用时，请至少选择一个项目分类。');
  }
  const normalized: CouponRuleSnapshot = {
    ...couponRuleOf(rule),
    minSpendFen,
    scope: {
      ...rule.scope,
      treatmentItemIds: rule.scope.mode === 'ITEMS' ? [...new Set(rule.scope.treatmentItemIds ?? [])] : undefined,
      categories: rule.scope.mode === 'CATEGORIES' ? [...new Set((rule.scope.categories ?? []).map((item) => item.trim()).filter(Boolean))] : undefined,
      items: rule.scope.mode === 'ITEMS' ? rule.scope.items : undefined,
    },
  };
  if (rule.kind === 'CASH') {
    normalized.amountFen = money(rule.amountFen, '代金券面额');
    normalized.discountPercent = undefined;
    normalized.maxDiscountFen = undefined;
    if (!normalized.amountFen) throw new BusinessError('COUPON_AMOUNT_REQUIRED', '请填写代金券减免金额。');
  } else if (rule.kind === 'PERCENT') {
    const percent = rule.discountPercent;
    if (percent === undefined || !Number.isFinite(percent) || percent <= 0 || percent >= 100 || Math.round(percent * 100) !== percent * 100) {
      throw new BusinessError('COUPON_DISCOUNT_INVALID', '折扣比例需大于 0、小于 100，且最多两位小数；例如 88 表示 8.8 折。');
    }
    normalized.discountPercent = percent;
    normalized.amountFen = undefined;
    normalized.maxDiscountFen = money(rule.maxDiscountFen, '最高优惠金额');
  } else {
    throw new BusinessError('COUPON_KIND_INVALID', '优惠券类型无效。');
  }
  if (rule.validityType === 'FIXED') {
    normalized.startDate = validDate(rule.startDate, '生效日期');
    normalized.endDate = validDate(rule.endDate, '失效日期');
    normalized.validDays = undefined;
    if (normalized.endDate < normalized.startDate) {
      throw new BusinessError('COUPON_VALIDITY_INVALID', '失效日期不能早于生效日期。');
    }
  } else if (rule.validityType === 'RELATIVE') {
    const validDays = rule.validDays;
    if (!Number.isInteger(validDays) || (validDays ?? 0) < 1 || (validDays ?? 0) > 3650) {
      throw new BusinessError('COUPON_VALID_DAYS_INVALID', '领券后有效天数需为 1–3650 的整数。');
    }
    normalized.validDays = validDays!;
    normalized.startDate = undefined;
    normalized.endDate = undefined;
  } else {
    throw new BusinessError('COUPON_VALIDITY_INVALID', '优惠券有效期类型无效。');
  }
  normalized.allowMembershipStack = rule.allowMembershipStack !== false;
  return normalized;
}

export async function normalizeScope(scope: MemberDiscountScope): Promise<MemberDiscountScope> {
  if (scope.mode === 'ALL') return { mode: 'ALL' };
  if (scope.mode === 'CATEGORIES') {
    const categories = [...new Set((scope.categories ?? []).map((item) => item.trim()).filter(Boolean))];
    if (!categories.length) throw new BusinessError('COUPON_SCOPE_EMPTY', '请至少选择一个项目分类。');
    return { mode: 'CATEGORIES', categories };
  }
  const ids = [...new Set((scope.treatmentItemIds ?? []).filter(Boolean))];
  if (!ids.length) throw new BusinessError('COUPON_SCOPE_EMPTY', '请至少选择一个收费项目。');
  const items = await db.treatmentItems.bulkGet(ids);
  const missingIndex = items.findIndex((item) => !item || item.deletedAt);
  if (missingIndex >= 0) {
    throw new BusinessError('TREATMENT_ITEM_NOT_FOUND', `所选收费项目「${ids[missingIndex]}」不存在，请重新选择。`);
  }
  const snapshots = items.filter((item): item is NonNullable<typeof item> => !!item).map((item) => ({
    treatmentItemId: item.id, name: item.name, code: item.code, category: item.category,
  }));
  return { mode: 'ITEMS', treatmentItemIds: ids, items: snapshots };
}

function coreRuleEqual(before: CouponRuleSnapshot, after: CouponRuleSnapshot): boolean {
  const a = validateCouponRule(before);
  const b = validateCouponRule(after);
  return JSON.stringify(a) === JSON.stringify(b);
}

export async function saveCouponTemplate(input: CouponTemplateInput, actorId: string): Promise<CouponTemplate> {
  await requirePermission(actorId, 'action.memberManage', '仅被授权管理会员与优惠券的员工可维护优惠券。');
  const name = input.name.trim();
  if (!name || name.length > 60) throw new BusinessError('COUPON_NAME_INVALID', '优惠券名称需为 1–60 个字符。');
  if (!Number.isInteger(input.perPatientLimit) || input.perPatientLimit < 1 || input.perPatientLimit > 999) {
    throw new BusinessError('COUPON_LIMIT_INVALID', '每人当前持有上限需为 1–999 张。');
  }
  if (input.totalQuantity !== undefined && (!Number.isInteger(input.totalQuantity) || input.totalQuantity < 1 || input.totalQuantity > 10_000_000)) {
    throw new BusinessError('COUPON_TOTAL_INVALID', '发行总量需为正整数；不限量请留空。');
  }
  const rule = validateCouponRule(input);
  const scope = await normalizeScope(rule.scope);
  rule.scope = scope;

  return db.transaction('rw', [db.couponTemplates, db.couponInstances, db.outbox, db.auditEvents], async () => {
    const before = input.id ? await db.couponTemplates.get(input.id) : undefined;
    if (input.id && (!before || before.deletedAt)) throw new BusinessError('COUPON_NOT_FOUND', '优惠券不存在，请刷新后重试。');
    const duplicated = await db.couponTemplates.filter((item) => !item.deletedAt && item.name === name && item.id !== input.id).first();
    if (duplicated) throw new BusinessError('COUPON_NAME_DUPLICATED', `已存在优惠券「${name}」。`);
    const issuedCount = before ? await db.couponInstances.where('templateId').equals(before.id).count() : 0;
    if (before && issuedCount > 0 && !coreRuleEqual(before, rule)) {
      throw new BusinessError('COUPON_RULE_LOCKED', '该券已有患者领取，类型、面额、门槛、适用范围、有效期和叠加规则不能修改；请停用后新建优惠券。');
    }
    if (before && input.totalQuantity !== undefined && input.totalQuantity < issuedCount) {
      throw new BusinessError('COUPON_TOTAL_BELOW_ISSUED', `已发行 ${issuedCount} 张，发行总量不能低于该数量。`);
    }
    const timestamp = nowIso();
    const saved: CouponTemplate = before ? {
      ...before, ...rule, name, totalQuantity: input.totalQuantity,
      perPatientLimit: input.perPatientLimit, active: !!input.active,
      note: input.note?.trim() || undefined, updatedAt: timestamp, syncVersion: before.syncVersion + 1,
    } : {
      ...baseFields(), ...rule, name, totalQuantity: input.totalQuantity,
      perPatientLimit: input.perPatientLimit, active: !!input.active,
      note: input.note?.trim() || undefined,
    };
    await db.couponTemplates.put(saved);
    await queueUpsert('CouponTemplate', saved);
    await recordAudit({
      actorId, action: before ? 'UPDATE' : 'CREATE', entityType: 'CouponTemplate', entityId: saved.id,
      summary: `${before ? '编辑' : '新增'}优惠券「${name}」：${couponRuleDescription(saved)}`,
      before, after: saved,
    });
    return saved;
  });
}

export function couponRuleDescription(rule: CouponRuleSnapshot): string {
  const discount = rule.kind === 'CASH'
    ? `减 ${(rule.amountFen ?? 0) / 100} 元`
    : `${rule.discountPercent}% 折扣${rule.maxDiscountFen ? `，最多减 ${rule.maxDiscountFen / 100} 元` : ''}`;
  const threshold = rule.minSpendFen > 0 ? `满 ${rule.minSpendFen / 100} 元` : '无门槛';
  const scope = rule.scope.mode === 'ALL' ? '全部项目' : rule.scope.mode === 'ITEMS' ? `指定 ${rule.scope.treatmentItemIds?.length ?? rule.scope.items?.length ?? 0} 个项目` : `分类：${rule.scope.categories?.join('、')}`;
  const validity = rule.validityType === 'FIXED' ? `${rule.startDate} 至 ${rule.endDate}` : `发放后 ${rule.validDays} 天`;
  return `${discount}；${threshold}；${scope}；${validity}`;
}

export async function deleteCouponTemplate(id: string, actorId: string): Promise<void> {
  const actor = await requireActor(actorId);
  if (!hasPermission(actor, 'action.memberManage')) throw new BusinessError('FORBIDDEN', '仅被授权管理会员与优惠券的员工可删除优惠券。');
  await db.transaction('rw', [db.couponTemplates, db.couponInstances, db.outbox, db.auditEvents], async () => {
    const before = await db.couponTemplates.get(id);
    if (!before || before.deletedAt) throw new BusinessError('COUPON_NOT_FOUND', '优惠券不存在。');
    const issued = await db.couponInstances.where('templateId').equals(id).count();
    if (issued > 0) throw new BusinessError('COUPON_IN_USE', '该券已有患者领取，不能删除；请停用，历史券包和核销记录会保留。');
    await db.couponTemplates.delete(id);
    await db.outbox.add({ ...baseFields(), entityType: 'CouponTemplate', entityId: id, operation: 'DELETE', payload: before, attemptCount: 0, status: 'PENDING' });
    await recordAudit({ actorId, action: 'DELETE', entityType: 'CouponTemplate', entityId: id, summary: `删除未发行优惠券「${before.name}」`, before });
  });
}

export function couponInstanceExpired(coupon: CouponInstance, asOf = todayLocal()): boolean {
  return coupon.validUntil < asOf || coupon.rule.validityType === 'FIXED' && !!coupon.rule.endDate && coupon.rule.endDate < asOf;
}

export function couponInstanceAvailable(coupon: CouponInstance, asOf = todayLocal()): boolean {
  return coupon.status === 'ISSUED' && coupon.validFrom <= asOf && !couponInstanceExpired(coupon, asOf) && !coupon.deletedAt;
}

export interface CouponEligibleLine {
  key: string;
  treatmentItemId?: string;
  code?: string;
  category?: string;
  outstandingFen: number;
}

export interface CouponEvaluation {
  applicable: boolean;
  available: boolean;
  reason?: string;
  eligibleBaseFen: number;
  shortfallFen: number;
  discountFen: number;
  allocations: Array<{ itemKey: string; amountFen: number }>;
}

export function scopeMatchesItem(scope: MemberDiscountScope, item: { treatmentItemId?: string; code?: string; category?: string }): boolean {
  if (scope.mode === 'ALL') return true;
  if (scope.mode === 'CATEGORIES') return !!item.category && !!scope.categories?.includes(item.category);
  if (!scope.mode || scope.mode !== 'ITEMS') return false;
  if (item.treatmentItemId && scope.treatmentItemIds?.includes(item.treatmentItemId)) return true;
  // 历史明细没有目录 ID 时，只接受可靠的项目编码匹配，不按名称猜测。
  if (!item.treatmentItemId && item.code) {
    return !!scope.items?.some((snapshot) => snapshot.code && snapshot.code === item.code);
  }
  return false;
}

export function evaluateCoupon(
  coupon: Pick<CouponInstance, 'patientId' | 'status' | 'validFrom' | 'validUntil' | 'rule' | 'deletedAt'>,
  lines: CouponEligibleLine[],
  options: { patientId: string; asOf?: string; templateActive?: boolean; membershipDiscountUsed?: boolean } = { patientId: '' },
): CouponEvaluation {
  const asOf = options.asOf ?? todayLocal();
  const eligibleLines = lines.filter((line) => line.outstandingFen > 0 && scopeMatchesItem(coupon.rule.scope, line));
  const eligibleBaseFen = eligibleLines.reduce((sum, line) => sum + line.outstandingFen, 0);
  const base: CouponEvaluation = {
    applicable: eligibleLines.length > 0, available: false, eligibleBaseFen,
    shortfallFen: Math.max(0, coupon.rule.minSpendFen - eligibleBaseFen), discountFen: 0, allocations: [],
  };
  const fail = (reason: string): CouponEvaluation => ({ ...base, reason });
  if (coupon.deletedAt || coupon.status === 'VOID') return fail('优惠券已作废');
  if (coupon.status === 'USED') return fail('优惠券已使用');
  if (coupon.patientId !== options.patientId) return fail('优惠券不属于当前患者');
  if (coupon.validFrom > asOf) return fail(`优惠券 ${coupon.validFrom} 起可用`);
  if (coupon.validUntil < asOf) return fail('优惠券已过期');
  if (options.templateActive === false) return fail('优惠券已停用');
  if (!coupon.rule.allowMembershipStack && options.membershipDiscountUsed) return fail('该券不可与会员折扣同用');
  if (!eligibleLines.length) return fail('所选项目不在优惠券适用范围内');
  if (eligibleBaseFen < coupon.rule.minSpendFen) {
    return fail(`适用项目还差 ${((coupon.rule.minSpendFen - eligibleBaseFen) / 100).toFixed(2)} 元达到门槛`);
  }
  let discountFen = coupon.rule.kind === 'CASH'
    ? Math.min(coupon.rule.amountFen ?? 0, eligibleBaseFen)
    : Math.min(
      eligibleBaseFen,
      Math.round(eligibleBaseFen * (100 - (coupon.rule.discountPercent ?? 100)) / 100),
    );
  if (coupon.rule.kind === 'PERCENT' && coupon.rule.maxDiscountFen !== undefined) {
    discountFen = Math.min(discountFen, coupon.rule.maxDiscountFen);
  }
  if (discountFen <= 0) return fail('当前适用金额下优惠为 0 元');
  const allocated = allocateIntegerAmounts(eligibleLines.map((line) => line.outstandingFen), discountFen);
  return {
    ...base, available: true, discountFen,
    allocations: eligibleLines.map((line, index) => ({ itemKey: line.key, amountFen: allocated[index] ?? 0 })).filter((row) => row.amountFen > 0),
  };
}

export async function listPatientCoupons(patientId: string): Promise<CouponInstance[]> {
  return db.couponInstances.where('patientId').equals(patientId).reverse().sortBy('issuedAt');
}

export async function getUsableCouponEvaluations(
  patientId: string,
  lines: CouponEligibleLine[],
  membershipDiscountUsed = false,
): Promise<Array<{ coupon: CouponInstance; evaluation: CouponEvaluation }>> {
  const coupons = await db.couponInstances.where('patientId').equals(patientId).toArray();
  const templateIds = [...new Set(coupons.map((coupon) => coupon.templateId))];
  const templates = await db.couponTemplates.bulkGet(templateIds);
  const activeMap = new Map(templates.map((template) => [template?.id, !!template?.active && !template.deletedAt]));
  return coupons
    .filter((coupon) => couponInstanceAvailable(coupon))
    .map((coupon) => ({
      coupon,
      evaluation: evaluateCoupon(coupon, lines, {
        patientId, templateActive: activeMap.get(coupon.templateId) ?? false, membershipDiscountUsed,
      }),
    }))
    .sort((a, b) => Number(b.evaluation.available) - Number(a.evaluation.available) || b.evaluation.discountFen - a.evaluation.discountFen);
}

export interface GrantCouponInput {
  templateId: string;
  patientId: string;
  quantity?: number;
  sourceType: CouponInstance['sourceType'];
  sourceRuleId?: string;
  membershipId?: string;
  idempotencyKey: string;
  reason?: string;
  actorId?: string;
}

/** 必须在 db.transaction 内调用；按来源键和序号幂等，并复核总量及患者持有上限。 */
export async function issueCouponInstances(input: GrantCouponInput): Promise<CouponInstance[]> {
  const quantity = input.quantity ?? 1;
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > 100) throw new BusinessError('COUPON_GRANT_QUANTITY_INVALID', '单次发券数量需为 1–100 的整数。');
  const template = await db.couponTemplates.get(input.templateId);
  if (!template || template.deletedAt) throw new BusinessError('COUPON_NOT_FOUND', '优惠券不存在，请刷新后重试。');
  if (!template.active) throw new BusinessError('COUPON_INACTIVE', `优惠券「${template.name}」已停用，不能继续发放。`);
  const patient = await db.patients.get(input.patientId);
  if (!patient || patient.deletedAt) throw new BusinessError('PATIENT_NOT_FOUND', '患者不存在或已删除，无法发券。');
  const existing = await db.couponInstances.filter((coupon) => coupon.idempotencyKey.startsWith(`${input.idempotencyKey}:`)).toArray();
  const result: CouponInstance[] = [];
  const today = todayLocal();
  const activeHeld = (await db.couponInstances.where('patientId').equals(input.patientId).toArray())
    .filter((coupon) => coupon.templateId === template.id && couponInstanceAvailable(coupon, today)).length;
  const missingIndexes: number[] = [];
  for (let index = 1; index <= quantity; index += 1) {
    const key = `${input.idempotencyKey}:${index}`;
    const found = existing.find((coupon) => coupon.idempotencyKey === key);
    if (found) result.push(found);
    else missingIndexes.push(index);
  }
  if (!missingIndexes.length) return result;
  if (activeHeld + missingIndexes.length > template.perPatientLimit) {
    throw new BusinessError('COUPON_PATIENT_LIMIT', `患者当前最多可持有 ${template.perPatientLimit} 张「${template.name}」，请使用或过期后再发放。`);
  }
  if (template.totalQuantity !== undefined) {
    const issued = await db.couponInstances.where('templateId').equals(template.id).count();
    if (issued + missingIndexes.length > template.totalQuantity) {
      throw new BusinessError('COUPON_TOTAL_EXHAUSTED', `优惠券「${template.name}」发行总量不足，剩余 ${Math.max(0, template.totalQuantity - issued)} 张。`);
    }
  }
  const timestamp = nowIso();
  for (const index of missingIndexes) {
    const validFrom = template.validityType === 'FIXED' ? template.startDate! : today;
    const validUntil = template.validityType === 'FIXED' ? template.endDate! : addDays(today, Math.max(0, (template.validDays ?? 1) - 1));
    if (validUntil < today) throw new BusinessError('COUPON_EXPIRED', `优惠券「${template.name}」已过有效期，不能发放。`);
    const coupon: CouponInstance = {
      ...baseFields(),
      templateId: template.id,
      patientId: input.patientId,
      templateName: template.name,
      rule: couponRuleOf(template),
      status: 'ISSUED',
      validFrom,
      validUntil,
      issuedAt: timestamp,
      sourceType: input.sourceType,
      sourceRuleId: input.sourceRuleId,
      membershipId: input.membershipId,
      idempotencyKey: `${input.idempotencyKey}:${index}`,
      issuanceReason: input.reason?.trim() || undefined,
      issuedBy: input.actorId,
    };
    await db.couponInstances.add(coupon);
    await queueUpsert('CouponInstance', coupon);
    result.push(coupon);
  }
  return result.sort((a, b) => a.idempotencyKey.localeCompare(b.idempotencyKey));
}

export interface CouponRecipientFilter {
  search?: string;
  membershipStatus?: 'ALL' | 'ACTIVE' | 'NONE';
  membershipLevel?: MembershipLevel | 'ALL';
  patientTag?: string;
}

export async function findCouponRecipients(filter: CouponRecipientFilter): Promise<Array<{ patient: Patient; membershipLevel?: MembershipLevel }>> {
  const [patients, memberships] = await Promise.all([
    db.patients.filter((patient) => !patient.deletedAt && patient.status !== 'ARCHIVED' && patient.status !== 'MERGED').toArray(),
    db.memberships.filter((membership) => !membership.deletedAt).toArray(),
  ]);
  const byPatient = new Map<string, typeof memberships>();
  memberships.forEach((membership) => {
    const list = byPatient.get(membership.patientId) ?? [];
    list.push(membership);
    byPatient.set(membership.patientId, list);
  });
  const search = filter.search?.trim().toLowerCase();
  return patients.flatMap((patient) => {
    if (search && ![patient.name, patient.chartNo, patient.phone].some((value) => value?.toLowerCase().includes(search))) return [];
    const cards = byPatient.get(patient.id) ?? [];
    const effectiveTags = patientEffectiveTags(patient, cards);
    if (filter.patientTag && !effectiveTags.includes(filter.patientTag)) return [];
    const membership = currentMembership(cards);
    if (filter.membershipStatus === 'ACTIVE' && !membership) return [];
    if (filter.membershipStatus === 'NONE' && membership) return [];
    if (filter.membershipLevel && filter.membershipLevel !== 'ALL' && membership?.level !== filter.membershipLevel) return [];
    return [{ patient, membershipLevel: membership?.level }];
  });
}

export async function grantCouponsManually(input: {
  templateId: string;
  filter: CouponRecipientFilter;
  reason: string;
  requestKey: string;
  actorId: string;
}): Promise<{ issued: number; patients: number; skipped: Array<{ patientId: string; name: string; reason: string }> }> {
  const actor = await requireActor(input.actorId);
  if (!hasPermission(actor, 'action.memberManage')) throw new BusinessError('FORBIDDEN', '仅被授权管理会员与优惠券的员工可手动发放优惠券。');
  const reason = input.reason.trim();
  if (reason.length < 2 || reason.length > 200) throw new BusinessError('COUPON_GRANT_REASON_REQUIRED', '请填写 2–200 字的发放原因。');
  const recipients = await findCouponRecipients(input.filter);
  const skipped: Array<{ patientId: string; name: string; reason: string }> = [];
  let issued = 0;
  let patientCount = 0;
  for (const recipient of recipients) {
    try {
      const coupons = await db.transaction('rw', db.tables, () => issueCouponInstances({
        templateId: input.templateId, patientId: recipient.patient.id, sourceType: 'MANUAL',
        idempotencyKey: `manual:${input.requestKey}:${recipient.patient.id}`,
        reason, actorId: input.actorId,
      }));
      if (coupons.length) { issued += coupons.length; patientCount += 1; }
    } catch (error) {
      if (error instanceof BusinessError && ['COUPON_PATIENT_LIMIT', 'COUPON_TOTAL_EXHAUSTED', 'COUPON_INACTIVE', 'COUPON_EXPIRED'].includes(error.code)) {
        skipped.push({ patientId: recipient.patient.id, name: recipient.patient.name, reason: error.message });
      } else throw error;
    }
  }
  await recordAudit({
    actorId: input.actorId, action: 'CREATE', entityType: 'CouponGrantBatch', entityId: input.requestKey,
    summary: `手动发券：筛选 ${recipients.length} 人，成功 ${patientCount} 人 / ${issued} 张，跳过 ${skipped.length} 人；原因：${reason}`,
    after: { filter: input.filter, issued, patientCount, skipped },
  });
  return { issued, patients: patientCount, skipped };
}

export interface CouponGrantRuleInput {
  id?: string;
  name: string;
  enabled: boolean;
  templateId: string;
  trigger: CouponGrantRule['trigger'];
  leadDays?: number;
  metric?: CouponGrantRule['metric'];
  thresholdFen?: number;
  startDate?: string;
  frequency?: CouponGrantRule['frequency'];
  membershipLevels?: MembershipLevel[];
  patientTags?: string[];
}

export async function saveCouponGrantRule(input: CouponGrantRuleInput, actorId: string): Promise<CouponGrantRule> {
  const actor = await requireActor(actorId);
  if (!hasPermission(actor, 'action.memberManage')) throw new BusinessError('FORBIDDEN', '仅被授权管理会员与优惠券的员工可维护自动发券规则。');
  const name = input.name.trim();
  if (!name || name.length > 60) throw new BusinessError('GRANT_RULE_NAME_INVALID', '规则名称需为 1–60 个字符。');
  const template = await db.couponTemplates.get(input.templateId);
  if (!template || template.deletedAt) throw new BusinessError('COUPON_NOT_FOUND', '请选择有效的优惠券。');
  if (input.trigger === 'BIRTHDAY') {
    if (!Number.isInteger(input.leadDays) || (input.leadDays ?? -1) < 0 || (input.leadDays ?? 31) > 30) {
      throw new BusinessError('BIRTHDAY_LEAD_INVALID', '生日提前发放天数需为 0–30 的整数。');
    }
  } else if (input.trigger === 'CUMULATIVE') {
    if (!input.metric || !['TREATMENT_RECEIVED', 'RECHARGE_RECEIVED'].includes(input.metric)) throw new BusinessError('GRANT_METRIC_INVALID', '请选择累计达标口径。');
    if (!Number.isSafeInteger(input.thresholdFen) || (input.thresholdFen ?? 0) <= 0) throw new BusinessError('GRANT_THRESHOLD_INVALID', '达标金额需大于 0。');
    if (!input.startDate || !/^\d{4}-\d{2}-\d{2}$/.test(input.startDate)) throw new BusinessError('GRANT_START_REQUIRED', '请选择累计统计起点。');
    if (!input.id && input.enabled && input.startDate < todayLocal()) throw new BusinessError('GRANT_START_HISTORICAL', '新启用的累计规则不能追溯历史，请选择今天或未来日期作为起点。');
    if (!input.frequency || !['ONCE', 'MONTHLY'].includes(input.frequency)) throw new BusinessError('GRANT_FREQUENCY_INVALID', '请选择达标后的发放频率。');
  } else throw new BusinessError('GRANT_TRIGGER_INVALID', '自动发放类型无效。');

  return db.transaction('rw', [db.couponGrantRules, db.outbox, db.auditEvents], async () => {
    const before = input.id ? await db.couponGrantRules.get(input.id) : undefined;
    if (input.id && !before) throw new BusinessError('GRANT_RULE_NOT_FOUND', '自动发放规则不存在。');
    if (before && !before.enabled && input.enabled && input.trigger === 'CUMULATIVE' && input.startDate! < todayLocal()) {
      throw new BusinessError('GRANT_START_HISTORICAL', '重新启用累计规则时，统计起点不能早于今天；请更新起点以免追溯历史。');
    }
    const timestamp = nowIso();
    const saved: CouponGrantRule = {
      ...(before ?? baseFields()),
      name, enabled: !!input.enabled, templateId: input.templateId, trigger: input.trigger,
      leadDays: input.trigger === 'BIRTHDAY' ? input.leadDays : undefined,
      metric: input.trigger === 'CUMULATIVE' ? input.metric : undefined,
      thresholdFen: input.trigger === 'CUMULATIVE' ? input.thresholdFen : undefined,
      startDate: input.trigger === 'CUMULATIVE' ? input.startDate : undefined,
      frequency: input.trigger === 'CUMULATIVE' ? input.frequency : undefined,
      membershipLevels: input.membershipLevels?.length ? input.membershipLevels : undefined,
      patientTags: input.patientTags?.length ? [...new Set(input.patientTags)] : undefined,
      updatedAt: timestamp,
      syncVersion: before ? before.syncVersion + 1 : 1,
    } as CouponGrantRule;
    await db.couponGrantRules.put(saved);
    await queueUpsert('CouponGrantRule', saved);
    await recordAudit({ actorId, action: before ? 'UPDATE' : 'CREATE', entityType: 'CouponGrantRule', entityId: saved.id, summary: `${before ? '编辑' : '新增'}自动发券规则「${name}」`, before, after: saved });
    return saved;
  });
}

export async function deleteCouponGrantRule(id: string, actorId: string): Promise<void> {
  const actor = await requireActor(actorId);
  if (!hasPermission(actor, 'action.memberManage')) throw new BusinessError('FORBIDDEN', '仅被授权管理会员与优惠券的员工可删除自动规则。');
  const before = await db.couponGrantRules.get(id);
  if (!before) return;
  await db.couponGrantRules.delete(id);
  await queueUpsert('CouponGrantRule', { ...before, deletedAt: nowIso() } as CouponGrantRule);
  await recordAudit({ actorId, action: 'DELETE', entityType: 'CouponGrantRule', entityId: id, summary: `删除自动发券规则「${before.name}」`, before });
}

function matchesRuleAudience(rule: CouponGrantRule, patient: Patient, membershipLevel?: MembershipLevel, cards: Membership[] = []): boolean {
  if (rule.membershipLevels?.length && (!membershipLevel || !rule.membershipLevels.includes(membershipLevel))) return false;
  if (rule.patientTags?.length) {
    const effectiveTags = patientEffectiveTags(patient, cards);
    if (!rule.patientTags.some((tag) => effectiveTags.includes(tag))) return false;
  }
  return true;
}

function birthdayForYear(birthDate: string, year: number): string | undefined {
  const match = /^\d{4}-(\d{2})-(\d{2})$/.exec(birthDate);
  if (!match) return undefined;
  const month = Number(match[1]);
  const day = Number(match[2]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return undefined;
  const candidate = new Date(year, month - 1, day, 12);
  if (candidate.getMonth() !== month - 1 || candidate.getDate() !== day) {
    if (month === 2 && day === 29) return `${year}-02-28`;
    return undefined;
  }
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

function inBirthdayWindow(rule: CouponGrantRule, birthDate: string | undefined, today: string): { periodKey: string; birthday: string } | undefined {
  if (!birthDate) return undefined;
  const year = Number(today.slice(0, 4));
  for (const candidateYear of [year - 1, year, year + 1]) {
    const birthday = birthdayForYear(birthDate, candidateYear);
    if (!birthday) continue;
    const start = addDays(birthday, -(rule.leadDays ?? 0));
    if (start <= today && today <= birthday) return { periodKey: String(candidateYear), birthday };
  }
  return undefined;
}

async function cumulativeAmount(rule: CouponGrantRule, patientId: string, today: string): Promise<number> {
  const monthStart = `${today.slice(0, 7)}-01`;
  const from = rule.frequency === 'MONTHLY' && monthStart > (rule.startDate ?? '') ? monthStart : rule.startDate!;
  const rows = await db.financeTransactions.filter((row) => (
    row.patientId === patientId && (row.type === 'INCOME' || (row.type === 'EXPENSE' && row.category === 'REFUND'))
    && row.status === 'ACTIVE' && !row.deletedAt
    && row.occurredAt.slice(0, 10) >= from && row.occurredAt.slice(0, 10) <= today
  )).toArray();
  if (rule.metric === 'RECHARGE_RECEIVED') {
    return rows.filter((row) => row.category === 'MEMBERSHIP_RECHARGE' && row.cashEffect !== false)
      .reduce((sum, row) => sum + row.amountFen, 0);
  }
  const treatmentCategories = ['TREATMENT', 'EXAM', 'HYGIENE', 'MEDICINE'];
  const cashTreatment = rows.filter((row) => treatmentCategories.includes(row.category) && row.cashEffect !== false)
    .reduce((sum, row) => sum + (row.type === 'EXPENSE' ? -row.amountFen : row.amountFen), 0);
  const settlements = await db.memberSettlements.filter((settlement) => (
    settlement.patientId === patientId && settlement.status === 'ACTIVE' && !settlement.deletedAt
    && settlement.occurredAt.slice(0, 10) >= from && settlement.occurredAt.slice(0, 10) <= today
  )).toArray();
  // 已冲正批次不计新增累计；其现金退款已在下方 REFUND 流水中扣减。
  const balancePayments = settlements.reduce((sum, settlement) => sum + settlement.balanceFen, 0);
  return Math.max(0, cashTreatment + balancePayments);
}

async function recordAutomaticFailure(rule: CouponGrantRule, patientId: string, periodKey: string, idempotencyKey: string, source: 'STARTUP' | 'PAGE' | 'MANUAL', error: unknown): Promise<void> {
  const message = error instanceof Error ? error.message : '自动发券失败';
  const existing = await db.couponGrantRuns.where('idempotencyKey').equals(idempotencyKey).first();
  const timestamp = nowIso();
  if (existing) {
    await db.couponGrantRuns.update(existing.id, { status: 'FAILED', lastError: message, evaluatedAt: timestamp, updatedAt: timestamp });
    return;
  }
  const run: CouponGrantRun = {
    ...baseFields(), ruleId: rule.id, patientId, periodKey, idempotencyKey,
    status: 'FAILED', source, lastError: message, evaluatedAt: timestamp,
  };
  await db.couponGrantRuns.add(run);
}

export async function runAutomaticCouponGrants(source: 'STARTUP' | 'PAGE' | 'MANUAL' = 'PAGE'): Promise<{ rules: number; issued: number; failed: number }> {
  const rules = await db.couponGrantRules.filter((rule) => rule.enabled && !rule.deletedAt).toArray();
  const patients = await db.patients.filter((patient) => !patient.deletedAt && patient.status !== 'ARCHIVED' && patient.status !== 'MERGED').limit(500).toArray();
  const memberships = await db.memberships.filter((membership) => !membership.deletedAt).toArray();
  let issued = 0;
  let failed = 0;
  const today = todayLocal();
  for (const rule of rules.slice(0, 50)) {
    for (const patient of patients) {
      const patientCards = memberships.filter((membership) => membership.patientId === patient.id);
      const level = currentMembership(patientCards)?.level;
      if (!matchesRuleAudience(rule, patient, level, patientCards)) continue;
      let periodKey: string;
      if (rule.trigger === 'BIRTHDAY') {
        const window = inBirthdayWindow(rule, patient.birthDate, today);
        if (!window) continue;
        periodKey = window.periodKey;
      } else {
        periodKey = rule.frequency === 'MONTHLY' ? today.slice(0, 7) : 'ONCE';
      }
      const idempotencyKey = `auto:${rule.id}:${patient.id}:${periodKey}`;
      const previousSuccess = await db.couponGrantRuns.where('idempotencyKey').equals(idempotencyKey).and((run) => run.status === 'SUCCESS').first();
      if (previousSuccess) continue;
      try {
        if (rule.trigger === 'CUMULATIVE') {
          const amount = await cumulativeAmount(rule, patient.id, today);
          if (amount < (rule.thresholdFen ?? 0)) continue;
        }
        const coupon = await db.transaction('rw', db.tables, async () => {
          const issuedCoupons = await issueCouponInstances({
            templateId: rule.templateId, patientId: patient.id, sourceType: rule.trigger === 'BIRTHDAY' ? 'BIRTHDAY' : 'CUMULATIVE',
            sourceRuleId: rule.id, idempotencyKey, reason: rule.name, actorId: 'system:auto-coupon',
          });
          const timestamp = nowIso();
          const run: CouponGrantRun = {
            ...baseFields(), ruleId: rule.id, patientId: patient.id, periodKey, idempotencyKey,
            status: 'SUCCESS', source, couponInstanceId: issuedCoupons[0]?.id,
            reason: rule.trigger === 'BIRTHDAY' ? '生日窗口自动发放' : '累计达标自动发放', evaluatedAt: timestamp,
          };
          await db.couponGrantRuns.add(run);
          return issuedCoupons[0];
        });
        if (coupon) issued += 1;
      } catch (error) {
        if (error instanceof BusinessError && ['COUPON_PATIENT_LIMIT', 'COUPON_TOTAL_EXHAUSTED', 'COUPON_INACTIVE', 'COUPON_EXPIRED'].includes(error.code)) {
          // 已达持有上限或总量耗尽不是系统故障；下个周期可再次评估。
          continue;
        }
        failed += 1;
        await recordAutomaticFailure(rule, patient.id, periodKey, idempotencyKey, source, error);
      }
    }
  }
  return { rules: rules.length, issued, failed };
}

/** 冲正成功后调用；过期券作废，未过期券恢复为未使用。 */
export async function returnCouponAfterReversal(couponInstanceId: string, settlementId: string, reason: string, actorId: string): Promise<void> {
  const coupon = await db.couponInstances.get(couponInstanceId);
  if (!coupon || coupon.usedSettlementId !== settlementId || coupon.status !== 'USED') return;
  const timestamp = nowIso();
  const expired = coupon.validUntil < todayLocal();
  const updated: CouponInstance = expired ? {
    ...coupon, status: 'VOID', voidedAt: timestamp, voidReason: `结算冲正时已过期：${reason}`,
    usedAt: undefined, usedSettlementId: undefined, usedBillId: undefined,
    updatedAt: timestamp, syncVersion: coupon.syncVersion + 1,
  } : {
    ...coupon, status: 'ISSUED', usedAt: undefined, usedSettlementId: undefined, usedBillId: undefined,
    updatedAt: timestamp, syncVersion: coupon.syncVersion + 1,
  };
  await db.couponInstances.put(updated);
  await queueUpsert('CouponInstance', updated);
  await recordAudit({
    actorId, action: 'UPDATE', entityType: 'CouponInstance', entityId: coupon.id,
    summary: expired ? `冲正后优惠券已过期，作废且不恢复：${coupon.templateName}` : `冲正后恢复优惠券：${coupon.templateName}`,
    before: coupon, after: updated,
  });
}

export function settlementCouponLabel(amountFen: number | undefined, name: string | undefined): string {
  return amountFen ? `${name ?? '优惠券'}抵 ${(amountFen / 100).toFixed(2)} 元` : '';
}

export function couponScopeForPlan(scope: MemberDiscountScope | undefined): MemberDiscountScope {
  return scope ?? { mode: 'ALL' };
}

export function couponRuleSnapshotOfInstance(coupon: CouponInstance): CouponRuleSnapshot {
  return coupon.rule;
}

export type { ReceivableItem };
