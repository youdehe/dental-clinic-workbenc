import 'fake-indexeddb/auto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { db } from '@/data/db';
import type {
  CouponInstance, CouponRuleSnapshot, Patient, TreatmentItem, User,
} from '@/domain/types';
import {
  couponRuleOf, deleteCouponTemplate, evaluateCoupon, grantCouponsManually, issueCouponInstances,
  runAutomaticCouponGrants, saveCouponGrantRule, saveCouponTemplate,
  type CouponEligibleLine, type CouponTemplateInput,
} from './couponService';
import { saveFinanceTransaction } from './financeService';
import { todayLocal } from './id';

const actor: User = {
  id: 'u-coupon-test', tenantId: 't', clinicId: 'c', createdAt: '', updatedAt: '', syncVersion: 1,
  name: '券管理员', role: 'ADMIN', title: '管理员', active: true, initials: '券', color: '#000',
};
const patient: Patient = {
  id: 'p-coupon-test', tenantId: 't', clinicId: 'c', createdAt: '', updatedAt: '', syncVersion: 1,
  chartNo: 'TEST-COUPON', name: '优惠券测试患者', gender: 'FEMALE', tags: [], status: 'ACTIVE',
};
const otherPatient: Patient = {
  ...patient, id: 'p-coupon-other', chartNo: 'TEST-COUPON-2', name: '其他患者',
};
const itemA: TreatmentItem = {
  id: 'ti-coupon-a', tenantId: 't', clinicId: 'c', createdAt: '', updatedAt: '', syncVersion: 1,
  code: 'A', name: '洁牙 A', category: '洁牙', price: 100, unit: '次', active: true, sortOrder: 1,
};
const itemB: TreatmentItem = {
  ...itemA, id: 'ti-coupon-b', code: 'B', name: '修复 B', category: '修复', price: 200, sortOrder: 2,
};

function rule(overrides: Partial<CouponRuleSnapshot> = {}): CouponRuleSnapshot {
  return {
    kind: 'CASH', amountFen: 2_000, minSpendFen: 0, scope: { mode: 'ALL' },
    validityType: 'FIXED', startDate: '2026-01-01', endDate: '2027-12-31',
    allowMembershipStack: true, ...overrides,
  };
}

function templateInput(overrides: Partial<CouponTemplateInput> = {}): CouponTemplateInput {
  return {
    ...rule(), name: '测试代金券', perPatientLimit: 5, active: true, ...overrides,
  };
}

async function createTemplate(overrides: Partial<CouponTemplateInput> = {}) {
  return saveCouponTemplate(templateInput(overrides), actor.id);
}

async function createGrantTemplate(overrides: Partial<CouponTemplateInput> = {}) {
  return createTemplate({
    validityType: 'RELATIVE', validDays: 30, startDate: undefined, endDate: undefined, ...overrides,
  });
}

function coupon(overrides: Partial<CouponInstance> = {}): CouponInstance {
  const couponRule = overrides.rule ?? rule();
  return {
    id: 'cp-test-1', tenantId: 't', clinicId: 'c', createdAt: '', updatedAt: '', syncVersion: 1,
    templateId: 'ct-test-1', patientId: patient.id, templateName: '测试券', rule: couponRule,
    status: 'ISSUED', validFrom: '2026-01-01', validUntil: '2027-12-31', issuedAt: '2026-01-01T00:00:00.000Z',
    sourceType: 'MANUAL', idempotencyKey: 'manual:test:1:1', ...overrides,
  };
}

function eligibleLine(key: string, outstandingFen: number, overrides: Partial<CouponEligibleLine> = {}): CouponEligibleLine {
  return { key, outstandingFen, ...overrides };
}

async function issue(input: Parameters<typeof issueCouponInstances>[0]) {
  return db.transaction('rw', db.tables, () => issueCouponInstances(input));
}

async function treatmentIncome(patientId: string, amountFen: number, occurredAt: string) {
  return saveFinanceTransaction({
    type: 'INCOME', category: 'TREATMENT', amountFen, occurredAt,
    paymentMethod: 'CASH', summary: `累计治疗收入 ${occurredAt}`, patientId, cashEffect: true,
  }, actor.id);
}

async function cumulativeRule(templateId: string, frequency: 'ONCE' | 'MONTHLY', thresholdFen: number) {
  const today = todayLocal();
  return saveCouponGrantRule({
    name: `累计达标 ${frequency}`, enabled: true, templateId, trigger: 'CUMULATIVE',
    metric: 'TREATMENT_RECEIVED', thresholdFen, startDate: today, frequency,
  }, actor.id);
}

function dateOffset(value: string, days: number): string {
  const date = new Date(`${value}T12:00:00`);
  date.setDate(date.getDate() + days);
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function monthKeyOffset(value: string, months: number): string {
  const [year, month] = value.slice(0, 7).split('-').map(Number);
  const date = new Date(year, month - 1 + months, 1, 12);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;
}

async function seedSuccessfulGrantRun(ruleId: string, patientId: string, periodKey: string) {
  const timestamp = new Date().toISOString();
  const idempotencyKey = `auto:${ruleId}:${patientId}:${periodKey}`;
  await db.couponGrantRuns.add({
    id: `run-${ruleId}-${periodKey}`, tenantId: 't', clinicId: 'c',
    createdAt: timestamp, updatedAt: timestamp, syncVersion: 1,
    ruleId, patientId, periodKey, idempotencyKey, status: 'SUCCESS', source: 'PAGE', evaluatedAt: timestamp,
  });
}

beforeAll(async () => {
  await db.open();
});

beforeEach(async () => {
  await Promise.all(db.tables.map((table) => table.clear()));
  await db.users.put(actor);
  await db.patients.bulkPut([patient, otherPatient]);
  await db.treatmentItems.bulkPut([itemA, itemB]);
});

afterAll(async () => {
  await db.close();
  await db.delete();
});

describe('evaluateCoupon', () => {
  it('代金券按适用未收金额判断门槛并报告差额，达标后减免', () => {
    const instance = coupon({ rule: rule({ amountFen: 1_000, minSpendFen: 5_000 }) });
    const lines = [eligibleLine('a', 3_000), eligibleLine('b', 1_000)];
    const short = evaluateCoupon(instance, lines, { patientId: patient.id, asOf: '2026-12-14' });
    expect(short).toMatchObject({
      applicable: true, available: false, eligibleBaseFen: 4_000, shortfallFen: 1_000, discountFen: 0,
    });
    expect(short.reason).toContain('10.00 元');

    const enough = evaluateCoupon(instance, [...lines, eligibleLine('c', 1_000)], {
      patientId: patient.id, asOf: '2026-12-14',
    });
    expect(enough).toMatchObject({ available: true, eligibleBaseFen: 5_000, shortfallFen: 0, discountFen: 1_000 });
  });

  it('折扣券只计算分类内项目、执行封顶并按最大余数分摊', () => {
    const instance = coupon({
      rule: rule({
        kind: 'PERCENT', discountPercent: 80, maxDiscountFen: 5_000,
        scope: { mode: 'CATEGORIES', categories: ['洁牙'] },
      }),
    });
    const result = evaluateCoupon(instance, [
      eligibleLine('a', 10_000, { category: '洁牙' }),
      eligibleLine('b', 20_000, { category: '洁牙' }),
      eligibleLine('c', 99_900, { category: '修复' }),
    ], { patientId: patient.id, asOf: '2026-12-14' });
    expect(result).toMatchObject({
      applicable: true, available: true, eligibleBaseFen: 30_000, discountFen: 5_000,
    });
    expect(result.allocations).toEqual([
      { itemKey: 'a', amountFen: 1_667 }, { itemKey: 'b', amountFen: 3_333 },
    ]);
    expect(result.allocations.reduce((sum, row) => sum + row.amountFen, 0)).toBe(result.discountFen);
    expect(result.allocations.some((row) => row.itemKey === 'c')).toBe(false);
  });

  it('指定项目优先用目录 ID，无 ID 的历史明细仅按编码快照匹配', async () => {
    const template = await createTemplate({
      scope: { mode: 'ITEMS', treatmentItemIds: [itemA.id] },
    });
    expect(template.scope.items).toMatchObject([{ treatmentItemId: itemA.id, code: 'A', category: '洁牙' }]);
    const instance = coupon({ rule: couponRuleOf(template), templateId: template.id });
    const result = evaluateCoupon(instance, [
      eligibleLine('id-match', 10_000, { treatmentItemId: itemA.id, code: 'CHANGED' }),
      eligibleLine('legacy-code', 5_000, { code: 'A' }),
      eligibleLine('wrong-code', 7_000, { code: 'UNKNOWN' }),
      eligibleLine('id-b', 9_000, { treatmentItemId: itemB.id, code: 'A' }),
    ], { patientId: patient.id, asOf: todayLocal() });
    expect(result.eligibleBaseFen).toBe(15_000);
    expect(result.allocations.map((row) => row.itemKey)).toEqual(['id-match', 'legacy-code']);
  });

  it('过期、非本人、已使用和未生效券均拒绝', () => {
    const lines = [eligibleLine('a', 10_000)];
    const options = { patientId: patient.id, asOf: '2026-12-14' };
    expect(evaluateCoupon(coupon({ validUntil: '2026-12-13' }), lines, options).reason).toContain('过期');
    expect(evaluateCoupon(coupon(), lines, { ...options, patientId: otherPatient.id }).reason).toContain('不属于');
    expect(evaluateCoupon(coupon({ status: 'USED' }), lines, options).reason).toContain('已使用');
    expect(evaluateCoupon(coupon({ validFrom: '2026-12-15' }), lines, options).reason).toContain('起可用');
  });
});

describe('coupon template lifecycle and issuance', () => {
  it('发行后核心规则锁定但可停用和改说明；未发行可删除，已发行不可删除', async () => {
    const template = await createTemplate({ note: '原说明' });
    await issue({
      templateId: template.id, patientId: patient.id, sourceType: 'MANUAL',
      idempotencyKey: 'manual:lock-test', actorId: actor.id,
    });
    const stopped = await saveCouponTemplate(templateInput({
      id: template.id, name: template.name, active: false, note: '仅修改说明并停用',
    }), actor.id);
    expect(stopped).toMatchObject({ active: false, note: '仅修改说明并停用', amountFen: 2_000 });

    await expect(saveCouponTemplate(templateInput({
      id: template.id, name: template.name, amountFen: 2_500, active: false,
    }), actor.id)).rejects.toMatchObject({ code: 'COUPON_RULE_LOCKED' });
    await expect(deleteCouponTemplate(template.id, actor.id)).rejects.toMatchObject({ code: 'COUPON_IN_USE' });

    const unissued = await createTemplate({ name: '尚未发行' });
    await deleteCouponTemplate(unissued.id, actor.id);
    expect(await db.couponTemplates.get(unissued.id)).toBeUndefined();
    expect(await db.couponInstances.count()).toBe(1);
  });

  it('同一幂等键重复发券返回原记录，不重复生成实例', async () => {
    const template = await createTemplate({ totalQuantity: 5, perPatientLimit: 3 });
    const input = {
      templateId: template.id, patientId: patient.id, quantity: 2,
      sourceType: 'MANUAL' as const, idempotencyKey: 'manual:same-request', actorId: actor.id,
    };
    const first = await issue(input);
    const second = await issue(input);
    expect(first).toHaveLength(2);
    expect(second.map((row) => row.id).sort()).toEqual(first.map((row) => row.id).sort());
    expect(await db.couponInstances.count()).toBe(2);
    expect(first.every((row) => row.rule.amountFen === 2_000 && row.status === 'ISSUED')).toBe(true);
  });

  it('每人持有上限按该模板剩余可用券复核，新来源键超限整次拒绝', async () => {
    const template = await createTemplate({ perPatientLimit: 1, totalQuantity: 5 });
    await issue({
      templateId: template.id, patientId: patient.id, sourceType: 'MANUAL',
      idempotencyKey: 'manual:limit-first',
    });
    await expect(issue({
      templateId: template.id, patientId: patient.id, sourceType: 'MANUAL', quantity: 2,
      idempotencyKey: 'manual:limit-second',
    })).rejects.toMatchObject({ code: 'COUPON_PATIENT_LIMIT' });
    expect(await db.couponInstances.count()).toBe(1);
  });

  it('不同模板的每人限领额度互不占用', async () => {
    const firstTemplate = await createTemplate({ name: 'A 券', perPatientLimit: 1 });
    const secondTemplate = await createTemplate({ name: 'B 券', perPatientLimit: 1 });
    await issue({
      templateId: firstTemplate.id, patientId: patient.id, sourceType: 'MANUAL',
      idempotencyKey: 'manual:first-template',
    });
    // 最小复现：同一患者已持有 A 券后，领取 B 券被错误按全部模板持有数拦截。
    await expect(issue({
      templateId: secondTemplate.id, patientId: patient.id, sourceType: 'MANUAL',
      idempotencyKey: 'manual:second-template',
    })).resolves.toHaveLength(1);
    expect(await db.couponInstances.count()).toBe(2);
  });

  it('发行总量在事务内复核，达到上限后新患者也不能领取', async () => {
    const template = await createTemplate({ totalQuantity: 2, perPatientLimit: 5 });
    await issue({
      templateId: template.id, patientId: patient.id, sourceType: 'MANUAL',
      idempotencyKey: 'manual:total-1',
    });
    await issue({
      templateId: template.id, patientId: otherPatient.id, sourceType: 'MANUAL',
      idempotencyKey: 'manual:total-2',
    });
    await expect(issue({
      templateId: template.id, patientId: patient.id, sourceType: 'MANUAL',
      idempotencyKey: 'manual:total-3',
    })).rejects.toMatchObject({ code: 'COUPON_TOTAL_EXHAUSTED' });
    expect(await db.couponInstances.count()).toBe(2);
  });
});

describe('automatic and manual coupon grants', () => {
  it('生日规则只在窗口内发放，并按患者、规则和生日年度幂等', async () => {
    const today = todayLocal();
    const year = today.slice(0, 4);
    const tomorrow = dateOffset(today, 1).slice(5);
    await db.patients.update(patient.id, { birthDate: `2000-${today.slice(5)}` });
    await db.patients.update(otherPatient.id, { birthDate: `2000-${tomorrow}` });
    const template = await createGrantTemplate();
    const rule = await saveCouponGrantRule({
      name: '生日当天赠券', enabled: true, templateId: template.id,
      trigger: 'BIRTHDAY', leadDays: 0,
    }, actor.id);
    // 上一年度成功记录不应阻止本个生日年度再次发放。
    await seedSuccessfulGrantRun(rule.id, patient.id, String(Number(year) - 1));

    const first = await runAutomaticCouponGrants('MANUAL');
    expect(first).toMatchObject({ rules: 1, issued: 1, failed: 0 });
    const mine = await db.couponInstances.filter((row) => row.patientId === patient.id).toArray();
    expect(mine).toHaveLength(1);
    expect(mine[0]).toMatchObject({ sourceType: 'BIRTHDAY', sourceRuleId: rule.id, status: 'ISSUED' });
    expect(mine[0].idempotencyKey.endsWith(`:${year}:1`)).toBe(true);
    expect(await db.couponInstances.filter((row) => row.patientId === otherPatient.id).count()).toBe(0);

    const second = await runAutomaticCouponGrants('PAGE');
    expect(second).toMatchObject({ issued: 0, failed: 0 });
    expect(await db.couponInstances.count()).toBe(1);
    const successRuns = await db.couponGrantRuns.where('idempotencyKey')
      .equals(`auto:${rule.id}:${patient.id}:${year}`).toArray();
    expect(successRuns).toHaveLength(1);
    expect(successRuns[0]).toMatchObject({ status: 'SUCCESS', periodKey: year, source: 'MANUAL' });
  });

  it('累计治疗实收排除起点前流水，包含当天 ISO 时间，ONCE 成功后不重复', async () => {
    const today = todayLocal();
    const yesterday = dateOffset(today, -1);
    const template = await createGrantTemplate({ perPatientLimit: 10 });
    const rule = await cumulativeRule(template.id, 'ONCE', 10_000);
    const oldIncome = await treatmentIncome(patient.id, 6_000, yesterday);
    await db.financeTransactions.update(oldIncome.id, { occurredAt: `${yesterday}T12:00:00.000Z` });
    const todayIncome = await treatmentIncome(patient.id, 4_000, today);
    await db.financeTransactions.update(todayIncome.id, { occurredAt: `${today}T12:00:00.000Z` });

    const below = await runAutomaticCouponGrants('MANUAL');
    expect(below).toMatchObject({ issued: 0, failed: 0 });
    expect(await db.couponInstances.count()).toBe(0);
    expect(await db.couponGrantRuns.count()).toBe(0);

    const extra = await treatmentIncome(patient.id, 6_000, today);
    await db.financeTransactions.update(extra.id, { occurredAt: `${today}T12:00:00.000Z` });
    const reached = await runAutomaticCouponGrants('MANUAL');
    expect(reached).toMatchObject({ issued: 1, failed: 0 });
    expect(await db.couponInstances.count()).toBe(1);
    expect((await db.couponInstances.toArray())[0]).toMatchObject({
      sourceType: 'CUMULATIVE', sourceRuleId: rule.id,
    });

    const repeated = await runAutomaticCouponGrants('PAGE');
    expect(repeated).toMatchObject({ issued: 0, failed: 0 });
    expect(await db.couponInstances.count()).toBe(1);
    expect(await db.couponGrantRuns.count()).toBe(1);
    expect((await db.couponGrantRuns.toArray())[0].idempotencyKey.endsWith(':ONCE')).toBe(true);
  });

  it('MONTHLY 以自然月为周期，上月成功不阻塞本月且同月幂等', async () => {
    const today = todayLocal();
    const currentMonth = today.slice(0, 7);
    const previousMonth = monthKeyOffset(today, -1);
    const template = await createGrantTemplate({ perPatientLimit: 10 });
    const rule = await cumulativeRule(template.id, 'MONTHLY', 1_000);
    await seedSuccessfulGrantRun(rule.id, patient.id, previousMonth);
    const income = await treatmentIncome(patient.id, 1_000, today);
    await db.financeTransactions.update(income.id, { occurredAt: `${today}T12:00:00.000Z` });

    const first = await runAutomaticCouponGrants('MANUAL');
    expect(first).toMatchObject({ issued: 1, failed: 0 });
    const second = await runAutomaticCouponGrants('PAGE');
    expect(second).toMatchObject({ issued: 0, failed: 0 });
    expect(await db.couponInstances.count()).toBe(1);
    const currentRun = await db.couponGrantRuns.where('idempotencyKey')
      .equals(`auto:${rule.id}:${patient.id}:${currentMonth}`).first();
    expect(currentRun).toMatchObject({ status: 'SUCCESS', periodKey: currentMonth });
    expect(await db.couponGrantRuns.count()).toBe(2);
  });

  it('手动发放按患者标签筛选，总量耗尽进入 skipped，重复 requestKey 不超发', async () => {
    await db.patients.update(patient.id, { tags: ['活动'] });
    await db.patients.update(otherPatient.id, { tags: ['活动'] });
    await db.patients.put({
      ...patient, id: 'p-coupon-excluded', chartNo: 'TEST-COUPON-EXCLUDED', tags: ['其他'],
    });
    const template = await createGrantTemplate({ totalQuantity: 1, perPatientLimit: 5 });
    const input = {
      templateId: template.id, filter: { patientTag: '活动' as const },
      reason: '活动定向发放', requestKey: 'manual-request-1', actorId: actor.id,
    };

    const first = await grantCouponsManually(input);
    expect(first.issued).toBe(1);
    expect(first.patients).toBe(1);
    expect(first.skipped).toHaveLength(1);
    expect([patient.id, otherPatient.id]).toContain(first.skipped[0].patientId);
    expect(first.skipped[0].reason).toContain('总量不足');
    expect(first.issued === 1 && first.patients === 1).toBe(true);
    expect(await db.couponInstances.count()).toBe(1);
    expect(await db.couponInstances.filter((row) => row.patientId === 'p-coupon-excluded').count()).toBe(0);

    const duplicate = await grantCouponsManually(input);
    expect(duplicate.issued).toBe(1);
    expect(duplicate.patients).toBe(1);
    expect(duplicate.skipped).toHaveLength(1);
    expect(await db.couponInstances.count()).toBe(1);
  });
});
