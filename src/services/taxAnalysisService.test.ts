import { describe, expect, it } from 'vitest';
import type { FinanceTransaction, MemberSettlement, Receivable } from '@/domain/types';
import { FALLBACK_TAX_RULES, type TaxPeriodInput, type TaxProfile } from '@/domain/taxAnalysis';
import {
  buildTaxEvidence, buildTaxRisks, calculateIncomeTax, calculateVat,
  individualBusinessTax, resolveTaxRules,
} from './taxAnalysisService';

const profile = (patch: Partial<TaxProfile> = {}): TaxProfile => ({
  id: 'current', tenantId: 't', clinicId: 'c', createdAt: '', updatedAt: '', syncVersion: 1,
  entityType: 'COMPANY', taxpayerType: 'SMALL_SCALE', filingPeriod: 'QUARTER',
  medicalVatExemption: 'PARTIAL', collectionMethod: 'AUDIT', smallLowProfitConfirmed: false,
  sixTaxRelief: 'UNKNOWN', ...patch,
});

const vatInput = (patch: Partial<TaxPeriodInput> = {}): TaxPeriodInput => ({
  id: 'v', tenantId: 't', clinicId: 'c', createdAt: '', updatedAt: '', syncVersion: 1,
  year: 2026, periodType: 'VAT', periodKey: '2026-Q4',
  vatTotalSalesFen: 30_000_000, vatTaxableSalesFen: 10_000_000,
  vatExemptSalesFen: 20_000_000, specialInvoiceSalesFen: 0,
  specialInvoiceRatePercent: 1, vatDataConfirmed: true, ...patch,
});

const annualInput = (patch: Partial<TaxPeriodInput> = {}): TaxPeriodInput => ({
  id: 'a', tenantId: 't', clinicId: 'c', createdAt: '', updatedAt: '', syncVersion: 1,
  year: 2026, periodType: 'ANNUAL', periodKey: '2026',
  accountingRevenueFen: 10_000_000, accountingProfitFen: 1_000_000,
  priorLossFen: 0, otherAdjustmentIncreaseFen: 0, otherAdjustmentDecreaseFen: 0,
  entertainmentFen: 100_000, advertisingFen: 2_000_000,
  employeeWagesFen: 1_000_000, employeeWelfareFen: 180_000,
  annualDataConfirmed: true, ...patch,
});

describe('增值税参考测算', () => {
  it('2026年起征点边界：季度销售额恰好30万元属于达到起征点，全额按1%参考计税', () => {
    const result = calculateVat(profile(), vatInput({
      vatTotalSalesFen: 30_000_000, vatTaxableSalesFen: 30_000_000, vatExemptSalesFen: 0,
    }), FALLBACK_TAX_RULES);
    expect(result.available).toBe(true);
    expect(result.payableFen).toBe(300_000); // 30万元 × 1% = 3000元
    const below = calculateVat(profile(), vatInput({
      vatTotalSalesFen: 29_999_999, vatTaxableSalesFen: 29_999_999, vatExemptSalesFen: 0,
    }), FALLBACK_TAX_RULES);
    expect(below.payableFen).toBe(0);
  });

  it('超过起征点后非专票应税销售按1%计算，专票单独计算', () => {
    const result = calculateVat(profile(), vatInput({
      vatTotalSalesFen: 30_000_001, vatTaxableSalesFen: 1_010_000,
      specialInvoiceSalesFen: 100_000, specialInvoiceRatePercent: 1,
    }), FALLBACK_TAX_RULES);
    expect(result.payableFen).toBe(10_100); // 9100 + 1000 分 = 101 元
  });

  it('医疗免税条件未知或数据未确认时不给出确定税额', () => {
    const unknown = calculateVat(profile({ medicalVatExemption: 'UNKNOWN' }), vatInput(), FALLBACK_TAX_RULES);
    expect(unknown.available).toBe(false);
    expect(unknown.missing.join(' ')).toContain('免税条件');
    const unconfirmed = calculateVat(profile(), vatInput({ vatDataConfirmed: false }), FALLBACK_TAX_RULES);
    expect(unconfirmed.available).toBe(false);
  });

  it('一般纳税人按销项减进项，进项大于销项不产生负税额', () => {
    const result = calculateVat(profile({ taxpayerType: 'GENERAL', medicalVatExemption: 'ELIGIBLE' }), vatInput({
      vatTaxableSalesFen: 1_000_000, vatRatePercent: 6, vatInputTaxFen: 100_000,
    }), FALLBACK_TAX_RULES);
    expect(result.payableFen).toBe(0);
    expect(result.warnings.join(' ')).toContain('留抵');
  });
});

describe('所得税扣除与税额', () => {
  it('招待费按发生额60%与收入5‰孰低，广宣15%、福利14%计算调增', () => {
    const result = calculateIncomeTax(profile(), annualInput(), FALLBACK_TAX_RULES);
    const entertainment = result.lines.find((line) => line.label === '业务招待费扣除限额');
    const advertising = result.lines.find((line) => line.label === '广宣费扣除限额');
    const welfare = result.lines.find((line) => line.label === '职工福利费扣除限额');
    expect(entertainment?.valueFen).toBe(50_000); // min(600元, 500元)
    expect(advertising?.valueFen).toBe(1_500_000); // 15万元
    expect(welfare?.valueFen).toBe(140_000); // 14万元
    const taxable = result.lines.find((line) => line.label === '参考应纳税所得额')?.valueFen;
    // 利润10000 + 招待500 + 广宣5000 + 福利400 = 15900元
    expect(taxable).toBe(1_590_000);
    expect(result.payableFen).toBe(397_500); // 25% = 3975元
  });

  it('招待费发生额较小时按60%扣除；小型微利必须在该年度数据中单独确认', () => {
    const input = annualInput({ entertainmentFen: 50_000, accountingProfitFen: 0 });
    const normal = calculateIncomeTax(profile(), input, FALLBACK_TAX_RULES);
    expect(normal.lines.find((line) => line.label === '业务招待费扣除限额')?.valueFen).toBe(30_000);
    expect(normal.lines.find((line) => line.label === '参考企业所得税')?.formula).toContain('25%');
    const small = calculateIncomeTax(profile(), { ...input, smallLowProfitConfirmed: true }, FALLBACK_TAX_RULES);
    expect(small.lines.find((line) => line.label === '参考企业所得税')?.formula).toContain('小型微利');
  });

  it('亏损在限额内弥补，不出现负应纳税所得额', () => {
    const result = calculateIncomeTax(profile(), annualInput({ accountingProfitFen: -5_000_000, priorLossFen: 9_000_000 }), FALLBACK_TAX_RULES);
    expect(result.lines.find((line) => line.label === '参考应纳税所得额')?.valueFen).toBe(0);
  });

  it('经营所得超额累进计算并对200万元以内参考减半', () => {
    const tax = individualBusinessTax(100_000_000); // 100万元
    expect(tax.beforeReliefFen).toBe(28_450_000); // 100万元 × 35% − 6.55万元 = 28.45万元
    expect(tax.afterHalfFen).toBe(14_225_000);
    const result = calculateIncomeTax(profile({ entityType: 'INDIVIDUAL' }), annualInput({
      operatingRevenueFen: 2_000_000, operatingCostFen: 1_000_000, investorDeductionFen: 60_000,
      priorLossFen: 0,
    }), FALLBACK_TAX_RULES);
    expect(result.available).toBe(true);
  });

  it('个体户超过200万元不直接给出简单全额减半结果', () => {
    const result = calculateIncomeTax(profile({ entityType: 'INDIVIDUAL' }), annualInput({
      operatingRevenueFen: 300_000_000, operatingCostFen: 100_000, investorDeductionFen: 0,
    }), FALLBACK_TAX_RULES);
    expect(result.available).toBe(false);
    expect(result.missing.join(' ')).toContain('超过 200 万元');
  });

  it('未确认年度数据完整性时不输出最终税额', () => {
    const result = calculateIncomeTax(profile(), annualInput({ annualDataConfirmed: false }), FALLBACK_TAX_RULES);
    expect(result.available).toBe(false);
    expect(result.payableFen).toBeUndefined();
  });
});

describe('现金流证据与风险', () => {
  const base = {
    tenantId: 't', clinicId: 'c', createdAt: '', updatedAt: '', syncVersion: 1,
  };
  const tx = (patch: Partial<FinanceTransaction>): FinanceTransaction => ({
    ...base, id: Math.random().toString(), transactionNo: 'T', type: 'INCOME', category: 'TREATMENT',
    amountFen: 100_000, occurredAt: '2026-12-01', paymentMethod: 'WECHAT', summary: '收费',
    recordedBy: 'u', status: 'ACTIVE', cashEffect: true, ...patch,
  });
  const bill = (patch: Partial<Receivable> = {}): Receivable => ({
    ...base, id: 'b', billNo: 'B', patientId: 'p', dentistId: 'd', issuedAt: '2026-12-01',
    items: [], totalFen: 100_000, receivedFen: 0, status: 'OPEN', ...patch,
  });
  const settlement = (patch: Partial<MemberSettlement> = {}): MemberSettlement => ({
    ...base, id: 's', settlementNo: 'S', billId: 'b', patientId: 'p', allocations: [], cashPayments: [],
    cashFen: 0, balanceFen: 0, pointsUsed: 0, pointsDiscountFen: 0, pointsEarned: 0,
    totalFen: 0, status: 'ACTIVE', occurredAt: '2026-12-01', operatorId: 'u', ...patch,
  });

  it('充值、卡费、现金治疗、非现金核销、优惠券与退款分别统计且不重复', () => {
    const evidence = buildTaxEvidence([
      tx({}), tx({ category: 'MEMBERSHIP_RECHARGE', amountFen: 500_000 }),
      tx({ category: 'MEMBERSHIP_FEE', amountFen: 100_000 }),
      tx({ amountFen: 20_000, cashEffect: false, paymentMethodLabel: '储值余额' }),
      tx({ type: 'EXPENSE', category: 'REFUND', amountFen: 10_000 }),
    ], [], [settlement({ couponDiscountFen: 5_000 })], '2026-12-01', '2026-12-31');
    expect(evidence.treatmentCashFen).toBe(100_000);
    expect(evidence.rechargeCashFen).toBe(500_000);
    expect(evidence.membershipFeeCashFen).toBe(100_000);
    expect(evidence.nonCashTreatmentFen).toBe(20_000);
    expect(evidence.couponDiscountFen).toBe(5_000);
    expect(evidence.cashRefundFen).toBe(10_000);
  });

  it('逾期、退款和免税未知生成可追溯风险，未知销售规模不触发标准预警', () => {
    const evidence = buildTaxEvidence([
      tx({}), tx({ type: 'EXPENSE', category: 'REFUND', amountFen: 30_000 }),
    ], [bill({ dueDate: '2026-11-01' })], [], '2026-12-01', '2026-12-31');
    const risks = buildTaxRisks(evidence, profile({ entityType: 'UNKNOWN', medicalVatExemption: 'UNKNOWN' }));
    expect(risks.some((risk) => risk.id === 'overdue-receivable')).toBe(true);
    expect(risks.some((risk) => risk.id === 'refund-ratio')).toBe(true);
    expect(risks.some((risk) => risk.id === 'medical-exemption-unconfirmed')).toBe(true);
    expect(risks.every((risk) => risk.id !== 'small-scale-standard')).toBe(true);
  });

  it('政策更新未采用时不改变当前规则，采用后才覆盖', () => {
    const current = { ...FALLBACK_TAX_RULES };
    const policies = [{
      id: 'p', tenantId: 't', clinicId: 'c', createdAt: '', updatedAt: '', syncVersion: 1,
      title: '测试', documentNo: '', issuer: '', category: 'VAT' as const, url: 'https://www.gov.cn/',
      summary: '', official: true, verificationMode: 'CLAUSES' as const, verificationMarkers: [],
      rules: { monthlyVatThresholdFen: 1 }, proposedRules: { monthlyVatThresholdFen: 2 },
      status: 'UPDATE_AVAILABLE' as const, adoptedAt: '2026-01-01',
    }];
    expect(resolveTaxRules(policies).monthlyVatThresholdFen).toBe(1);
    expect(current.monthlyVatThresholdFen).toBe(10_000_000);
  });
});
