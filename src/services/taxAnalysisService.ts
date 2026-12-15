import dayjs from 'dayjs';
import type {
  FinanceTransaction, Receivable, MemberSettlement,
} from '@/domain/types';
import {
  FALLBACK_TAX_RULES,
  type TaxPeriodInput,
  type TaxPolicy,
  type TaxPolicyRuleValues,
  type TaxProfile,
} from '@/domain/taxAnalysis';
import { buildReceivableReport, type ReceivableReport } from './financeReportService';

/**
 * 财税分析纯函数层。
 * 本机流水只用于内部核对；任何“税务参考税额”都来自用户明确填写并确认的申报口径数据。
 */

const TREATMENT_CATEGORIES = new Set(['TREATMENT', 'EXAM', 'HYGIENE', 'MEDICINE']);
const PAYROLL_CATEGORIES = new Set(['SALARY']);
const RENT_CATEGORIES = new Set(['RENT']);

export interface TaxEvidence {
  from: string;
  to: string;
  transactionCount: number;
  treatmentCashFen: number;
  rechargeCashFen: number;
  membershipFeeCashFen: number;
  otherCashIncomeFen: number;
  cashRefundFen: number;
  nonCashTreatmentFen: number;
  couponDiscountFen: number;
  settlementCount: number;
  operatingExpenseCashFen: number;
  netCashFen: number;
  unlinkedTreatmentCount: number;
  expenseWithoutVoucherCount: number;
  otherPaymentCashCount: number;
  payrollCashFen: number;
  rentCashFen: number;
  equipmentCashFen: number;
  receivable: ReceivableReport;
  refundRatio: number | null;
  previousRefundRatio: number | null;
}

export interface TaxRisk {
  id: string;
  group: 'FINANCE' | 'TAX' | 'DATA';
  severity: 'HIGH' | 'MEDIUM' | 'INFO';
  title: string;
  fact: string;
  action: string;
  rule: string;
  policyIds?: string[];
  amountFen?: number;
}

export interface TaxSuggestion {
  id: string;
  title: string;
  description: string;
  action: string;
  priority: 'HIGH' | 'MEDIUM' | 'ROUTINE';
  policyIds: string[];
}

function activeTransactions(records: FinanceTransaction[], from: string, to: string) {
  return records.filter((item) => (
    item.status === 'ACTIVE' && !item.deletedAt
    && item.occurredAt.slice(0, 10) >= from
    && item.occurredAt.slice(0, 10) <= to
  ));
}

function sum(items: FinanceTransaction[], predicate: (item: FinanceTransaction) => boolean) {
  return items.filter(predicate).reduce((total, item) => total + Math.max(0, item.amountFen), 0);
}

function refundRatioOf(records: FinanceTransaction[]): number | null {
  const treatment = sum(records, (item) => item.type === 'INCOME' && item.cashEffect !== false && TREATMENT_CATEGORIES.has(item.category));
  const refund = sum(records, (item) => item.type === 'EXPENSE' && item.category === 'REFUND' && item.cashEffect !== false);
  return treatment > 0 ? refund / treatment * 100 : null;
}

export function buildTaxEvidence(
  transactions: FinanceTransaction[],
  receivables: Receivable[],
  settlements: MemberSettlement[],
  from: string,
  to: string,
  previousTransactions: FinanceTransaction[] = [],
  previousFrom = '',
  previousTo = '',
): TaxEvidence {
  const records = activeTransactions(transactions, from, to);
  const previous = previousFrom && previousTo ? activeTransactions(previousTransactions, previousFrom, previousTo) : [];
  const cash = records.filter((item) => item.cashEffect !== false);
  const treatmentCashFen = sum(cash, (item) => item.type === 'INCOME' && TREATMENT_CATEGORIES.has(item.category));
  const cashRefundFen = sum(cash, (item) => item.type === 'EXPENSE' && item.category === 'REFUND');
  const operatingExpenseCashFen = sum(cash, (item) => item.type === 'EXPENSE' && item.category !== 'EQUIPMENT');
  const allCashIncome = sum(cash, (item) => item.type === 'INCOME');
  const allCashExpense = sum(cash, (item) => item.type === 'EXPENSE');
  const nonCashTreatmentFen = sum(records, (item) => (
    item.type === 'INCOME' && item.cashEffect === false && TREATMENT_CATEGORIES.has(item.category)
  ));
  const scopedSettlements = settlements.filter((item) => (
    item.status === 'ACTIVE' && !item.deletedAt
    && item.occurredAt.slice(0, 10) >= from && item.occurredAt.slice(0, 10) <= to
  ));
  const couponDiscountFen = scopedSettlements.reduce((total, item) => total + Math.max(0, item.couponDiscountFen ?? 0), 0);
  const unlinkedTreatment = records.filter((item) => (
    item.type === 'INCOME' && TREATMENT_CATEGORIES.has(item.category) && !item.receivableId
  ));
  const expenses = records.filter((item) => item.type === 'EXPENSE' && item.category !== 'REFUND');
  const expenseWithoutVoucher = expenses.filter((item) => !item.referenceNo?.trim() && !item.counterparty?.trim());
  const otherPayments = cash.filter((item) => item.paymentMethod === 'OTHER');
  const receivable = buildReceivableReport(receivables, to);
  const rechargeCashFen = sum(cash, (item) => item.type === 'INCOME' && item.category === 'MEMBERSHIP_RECHARGE');
  const membershipFeeCashFen = sum(cash, (item) => item.type === 'INCOME' && item.category === 'MEMBERSHIP_FEE');

  return {
    from, to,
    transactionCount: records.length,
    treatmentCashFen,
    rechargeCashFen,
    membershipFeeCashFen,
    otherCashIncomeFen: Math.max(0, allCashIncome - treatmentCashFen - rechargeCashFen - membershipFeeCashFen),
    cashRefundFen,
    nonCashTreatmentFen,
    couponDiscountFen,
    settlementCount: scopedSettlements.length,
    operatingExpenseCashFen,
    netCashFen: allCashIncome - allCashExpense,
    unlinkedTreatmentCount: unlinkedTreatment.length,
    expenseWithoutVoucherCount: expenseWithoutVoucher.length,
    otherPaymentCashCount: otherPayments.length,
    payrollCashFen: sum(cash, (item) => item.type === 'EXPENSE' && PAYROLL_CATEGORIES.has(item.category)),
    rentCashFen: sum(cash, (item) => item.type === 'EXPENSE' && RENT_CATEGORIES.has(item.category)),
    equipmentCashFen: sum(cash, (item) => item.type === 'EXPENSE' && item.category === 'EQUIPMENT'),
    receivable,
    refundRatio: refundRatioOf(records),
    previousRefundRatio: previous.length ? refundRatioOf(previous) : null,
  };
}

function yuan(fen: number | undefined): string {
  return `${((fen ?? 0) / 100).toLocaleString('zh-CN', { maximumFractionDigits: 2 })} 元`;
}

function percent(value: number | null): string {
  return value === null ? '—' : `${value.toFixed(1)}%`;
}

export function buildTaxRisks(
  evidence: TaxEvidence,
  profile: TaxProfile,
  rolling12MonthSalesFen?: number,
  annualTaxableIncomeFen?: number,
  rules: TaxPolicyRuleValues = FALLBACK_TAX_RULES,
): TaxRisk[] {
  const risks: TaxRisk[] = [];
  const add = (risk: TaxRisk) => risks.push(risk);

  if (!evidence.transactionCount) {
    add({
      id: 'no-transactions', group: 'DATA', severity: 'INFO', title: '所选区间暂无有效收支流水',
      fact: `${evidence.from} 至 ${evidence.to} 没有已登记的有效流水。`,
      action: '若实际已有收付款，请核对日期范围和是否漏记；没有业务时也应保留零申报/账簿核对记录。',
      rule: '仅检查本机有效流水；无记录不能证明实际无业务，也不能替代申报数据。',
    });
  }
  if (evidence.netCashFen < 0) {
    add({
      id: 'negative-cash', group: 'FINANCE', severity: 'HIGH', title: '本期现金净流出',
      fact: `全部已登记现金流入减流出为 ${yuan(-evidence.netCashFen)}（净流出）。`,
      action: '核对未来 30 天工资、房租、加工费、退款及债务偿付安排，并区分一次性设备支出与经常性支出。',
      rule: '内部流动性提示：现金净额小于 0；不是会计利润或偿债能力结论。', amountFen: -evidence.netCashFen,
    });
  }
  if (evidence.receivable.available && evidence.receivable.overdueFen > 0) {
    const rate = evidence.receivable.overdueRate ?? 0;
    add({
      id: 'overdue-receivable', group: 'FINANCE', severity: rate >= 30 ? 'HIGH' : 'MEDIUM',
      title: '存在逾期应收',
      fact: `${yuan(evidence.receivable.overdueFen)} 已逾期，占未结应收 ${percent(rate)}，涉及 ${evidence.receivable.overdueBillCount} 张单。`,
      action: '逐笔核对患者还款计划、争议、减免和坏账审批；实际坏账损失需按税法及会计要求留存资料，不能直接从税额中扣除。',
      rule: '内部提示：逾期余额大于 0；占比达到 30% 列为高优先级，不代表坏账已成立。',
      amountFen: evidence.receivable.overdueFen,
    });
  }
  if (evidence.cashRefundFen > 0 && evidence.refundRatio !== null && evidence.refundRatio >= 10) {
    const rising = evidence.previousRefundRatio !== null && evidence.previousRefundRatio > 0
      && evidence.refundRatio >= evidence.previousRefundRatio * 1.5;
    add({
      id: 'refund-ratio', group: 'FINANCE', severity: evidence.refundRatio >= 25 || rising ? 'HIGH' : 'MEDIUM',
      title: rising ? '退款占比较上期明显上升' : '退款占治疗收款比例偏高',
      fact: `本期现金退款 ${yuan(evidence.cashRefundFen)}，占治疗现金收款 ${percent(evidence.refundRatio)}${rising ? `，上期为 ${percent(evidence.previousRefundRatio)}` : ''}。`,
      action: '抽查退款原因、原收费单、支付路径、审批及红字发票/票据处理；区分医疗争议退款、预存退款和收入冲回。',
      rule: '内部核对线：退款/治疗现金收款 ≥10%；达到 25% 或较上期上升 50% 以上提高优先级。不是违法或偷税认定。',
      amountFen: evidence.cashRefundFen,
    });
  }
  if (evidence.rechargeCashFen > 0) {
    add({
      id: 'recharge-reconciliation', group: 'TAX', severity: 'INFO', title: '储值充值需与治疗收入分开核对',
      fact: `本期登记储值充值 ${yuan(evidence.rechargeCashFen)}；它不是当期治疗收入。`,
      action: '核对充值、余额消费、退款和期末余额；会计收入、增值税纳税义务与企业所得税收入分别按合同、服务完成及申报口径判断。',
      rule: '仅提示储值资金与收入确认差异，不将充值直接计入计税依据。', policyIds: ['vat-2026-10'],
      amountFen: evidence.rechargeCashFen,
    });
  }
  if (evidence.nonCashTreatmentFen > 0 || evidence.couponDiscountFen > 0) {
    add({
      id: 'noncash-reconciliation', group: 'DATA', severity: 'INFO', title: '存在余额、积分或优惠券核销',
      fact: `非现金治疗流水 ${yuan(evidence.nonCashTreatmentFen)}；有效结算单中的优惠券核销 ${yuan(evidence.couponDiscountFen)}。`,
      action: '将会员结算批次、积分/余额流水、券分摊与收费单逐项对账；优惠券、商业折扣、积分折现的税务处理请由财务按业务实质和发票情况确认。',
      rule: '非现金流水不形成本期现金流入；优惠券核销不重复记现金收入，也不直接等同于会计折让。',
    });
  }
  if (evidence.unlinkedTreatmentCount >= 3 && evidence.unlinkedTreatmentCount / Math.max(1, evidence.transactionCount) >= 0.2) {
    add({
      id: 'unlinked-receipts', group: 'DATA', severity: 'MEDIUM', title: '部分治疗收款未关联应收单',
      fact: `${evidence.unlinkedTreatmentCount} 笔治疗类收入流水没有关联应收单，可能无法按患者、项目和医生追溯。`,
      action: '补核对收费单、患者和项目明细；不要为了补齐关联而改写历史金额，可在凭证备注或账簿中建立对账索引。',
      rule: '未关联应收单的治疗收款 ≥3 笔且占所选流水 ≥20%。',
    });
  }
  if (evidence.expenseWithoutVoucherCount >= 3) {
    add({
      id: 'expense-voucher', group: 'DATA', severity: evidence.expenseWithoutVoucherCount >= 10 ? 'MEDIUM' : 'INFO',
      title: '支出缺少供应商或票据索引',
      fact: `${evidence.expenseWithoutVoucherCount} 笔非退款支出同时未填写往来单位和关联票据/业务号。`,
      action: '补齐合同、发票、付款回单、入库/验收或工资表等索引；是否可税前扣除由财务根据真实业务和有效凭证判断。',
      rule: '非退款支出缺少往来单位及票据/业务号即计数；≥3 笔提示，≥10 笔提高优先级。',
      policyIds: ['eit-implementation'],
    });
  }
  if (evidence.otherPaymentCashCount >= 3) {
    add({
      id: 'other-payment-method', group: 'DATA', severity: 'INFO', title: '存在多笔“其他”现金收款方式',
      fact: `${evidence.otherPaymentCashCount} 笔现金类收入/支出使用“其他”方式。`,
      action: '核实是否为个人微信/支付宝、银行卡、平台结算或现金，并与账户流水核对；避免同一笔款在多个账户重复登记。',
      rule: '“其他”支付方式 ≥3 笔提示；该标签本身不代表私人收款或违规。',
    });
  }
  if (evidence.treatmentCashFen > 0 && evidence.payrollCashFen === 0 && evidence.rentCashFen === 0) {
    add({
      id: 'missing-payroll-rent', group: 'DATA', severity: 'INFO', title: '所选区间未登记薪酬和房租支出',
      fact: `已有治疗类收款 ${yuan(evidence.treatmentCashFen)}，但未登记薪酬和房租/物业付款。`,
      action: '若由其他账户支付、按季度支付或尚未付款，请在账簿中核对权责发生制成本；本提示不表示实际未发生，也不要求为抵税补记虚假支出。',
      rule: '有治疗现金收款且薪酬、房租现金支出均为 0 时提示；仅适用于所选区间。',
    });
  }
  if (evidence.equipmentCashFen > 0) {
    add({
      id: 'equipment-repair-classification', group: 'DATA', severity: 'INFO', title: '设备购置与日常维修需拆分核算',
      fact: `本期“设备 / 维修”分类现金支出 ${yuan(evidence.equipmentCashFen)}，现有流水未区分资本性设备购置与日常维修。`,
      action: '核对合同、发票、验收单和资产卡片，按会计与税法判断固定资产、一次性扣除或当期维修费用；不要把设备款全部当作当期耗材成本。',
      rule: 'EQUIPMENT 为合并分类，仅作凭证完整性提示；是否资本化及如何扣除需依据资产性质、金额和适用政策。',
      policyIds: ['eit-implementation'], amountFen: evidence.equipmentCashFen,
    });
  }
  if (annualTaxableIncomeFen !== undefined && profile.entityType === 'COMPANY') {
    const cap = rules.smallProfitIncomeCapFen ?? FALLBACK_TAX_RULES.smallProfitIncomeCapFen;
    if (annualTaxableIncomeFen >= cap * 0.8) {
      add({
        id: 'small-profit-income-cap', group: 'TAX', severity: annualTaxableIncomeFen > cap ? 'HIGH' : 'MEDIUM',
        title: annualTaxableIncomeFen > cap ? '参考应纳税所得额超过小微优惠所得上限' : '年度所得接近小型微利优惠上限',
        fact: `本年度参考应纳税所得额 ${yuan(annualTaxableIncomeFen)}，小型微利所得上限为 ${yuan(cap)}。`,
        action: '复核纳税调整、以前年度亏损、从业人数、资产总额和行业条件；不得为压低所得虚构成本或延迟确认收入。超过上限时不能适用该项优惠。',
        rule: '内部预警线为 300 万元的 80%；所得额只是条件之一，还需同时满足从业人数、资产总额及行业要求。',
        policyIds: ['small-micro-2023-12'], amountFen: annualTaxableIncomeFen,
      });
    }
  }
  if (profile.entityType === 'UNKNOWN' || profile.taxpayerType === 'UNKNOWN') {
    add({
      id: 'tax-profile-incomplete', group: 'TAX', severity: 'MEDIUM', title: '税务主体信息尚未完整设置',
      fact: '主体类型或增值税纳税人身份未确认，无法选择适用的测算路径。',
      action: '在“税务档案”中按营业执照、税务登记和实际征收方式填写；不确定时选择未知并咨询主管税务机关。',
      rule: '未知信息不按公司、小规模或查账征收默认处理。',
    });
  }
  if (profile.medicalVatExemption === 'UNKNOWN') {
    add({
      id: 'medical-exemption-unconfirmed', group: 'TAX', severity: 'MEDIUM', title: '医疗服务免税条件待逐项确认',
      fact: '尚未确认医疗机构资质、医疗服务价格及《全国医疗服务价格项目规范》适用情况。',
      action: '核对执业许可、收费项目与价格、营利性美容医疗等排除项；免税与应税项目应分别核算，不确定的项目保留应税处理或向税务机关确认。',
      rule: '不能仅因“口腔门诊”或“医疗机构”名称默认全部收入免征增值税。',
      policyIds: ['medical-vat-qa', 'vat-2026-10'],
    });
  }
  const rollingStandard = rules.smallScaleRollingStandardFen ?? FALLBACK_TAX_RULES.smallScaleRollingStandardFen;
  if (rolling12MonthSalesFen !== undefined && rolling12MonthSalesFen > 0) {
    const ratio = rolling12MonthSalesFen / rollingStandard * 100;
    if (ratio >= 80) {
      add({
        id: 'small-scale-standard', group: 'TAX', severity: ratio >= 90 ? 'HIGH' : 'MEDIUM',
        title: '连续 12 个月销售额接近小规模标准',
        fact: `录入销售额 ${yuan(rolling12MonthSalesFen)}，约为 500 万元标准的 ${ratio.toFixed(1)}%。`,
        action: '按连续不超过 12 个月或 4 个季度的税务口径复核，并关注超过标准后的一般纳税人生效时点；不要通过延迟真实收入或拆分无业务实质主体规避登记。',
        rule: '内部预警线为标准的 80% / 90%；此处使用连续12个月应征增值税销售额，不是季度起征点销售额。正式登记义务以税收法规及主管税务机关口径为准。',
        policyIds: ['vat-law'], amountFen: rolling12MonthSalesFen,
      });
    }
  }
  return risks.sort((a, b) => ({ HIGH: 0, MEDIUM: 1, INFO: 2 })[a.severity] - ({ HIGH: 0, MEDIUM: 1, INFO: 2 })[b.severity]);
}

export function resolveTaxRules(policies: TaxPolicy[]): TaxPolicyRuleValues {
  const resolved: TaxPolicyRuleValues = { ...FALLBACK_TAX_RULES };
  policies
    .filter((policy) => policy.official && policy.adoptedAt)
    .sort((a, b) => (a.adoptedAt ?? '').localeCompare(b.adoptedAt ?? ''))
    .forEach((policy) => {
      Object.entries(policy.rules).forEach(([key, value]) => {
        if (typeof value === 'number' && Number.isFinite(value)) resolved[key] = value;
      });
    });
  return resolved;
}

function roundFen(amountFen: number, percent: number): number {
  return Math.round(amountFen * percent / 100);
}

function requiredMissing(input: TaxPeriodInput | undefined, fields: Array<keyof TaxPeriodInput>, labels: Record<string, string>): string[] {
  if (!input) return ['请先填写本所属期数据'];
  return fields.filter((field) => input[field] === undefined || input[field] === null)
    .map((field) => labels[field] ?? String(field));
}

export interface TaxLine {
  label: string;
  valueFen?: number;
  formula: string;
  warning?: string;
}

export interface TaxCalculationResult {
  available: boolean;
  title: string;
  missing: string[];
  lines: TaxLine[];
  payableFen?: number;
  warnings: string[];
}

export function calculateVat(
  profile: TaxProfile,
  input: TaxPeriodInput | undefined,
  rules: TaxPolicyRuleValues,
): TaxCalculationResult {
  const lines: TaxLine[] = [];
  const warnings: string[] = [];
  if (profile.taxpayerType === 'UNKNOWN') {
    return { available: false, title: '增值税参考测算', missing: ['请先选择纳税人身份'], lines, warnings };
  }
  const commonFields: Array<keyof TaxPeriodInput> = ['vatTaxableSalesFen', 'vatExemptSalesFen', 'specialInvoiceSalesFen'];
  if (profile.taxpayerType === 'SMALL_SCALE') commonFields.unshift('vatTotalSalesFen');
  const labels = {
    vatTotalSalesFen: '用于起征点判断的销售额', vatTaxableSalesFen: '应税销售额（不含税）',
    vatExemptSalesFen: '免税销售额（不含税）', specialInvoiceSalesFen: '专用发票销售额（不含税）',
    vatRatePercent: '适用税率', vatInputTaxFen: '可抵扣进项税额', specialInvoiceRatePercent: '专票适用征收率',
  };
  const missing = requiredMissing(input, commonFields, labels);
  if (profile.taxpayerType === 'GENERAL') missing.push(...requiredMissing(input, ['vatRatePercent', 'vatInputTaxFen'], labels));
  if (profile.taxpayerType === 'SMALL_SCALE' && (input?.specialInvoiceSalesFen ?? 0) > 0) {
    missing.push(...requiredMissing(input, ['specialInvoiceRatePercent'], labels));
  }
  if (profile.medicalVatExemption === 'UNKNOWN') missing.push('医疗免税条件尚未确认；请先完成税务档案核对');
  if (!input?.vatDataConfirmed) missing.push('请确认销售额、纳税义务时点、免税项目和发票口径已核对完整');
  if (input && (input.vatTaxableSalesFen ?? 0) < (input.specialInvoiceSalesFen ?? 0)) {
    missing.push('应税销售额不能小于其中的专用发票销售额，请核对');
  }
  if (input && profile.taxpayerType === 'SMALL_SCALE') {
    const decomposed = (input.vatTaxableSalesFen ?? 0) + (input.vatExemptSalesFen ?? 0);
    if (decomposed > 0 && input.vatTotalSalesFen !== undefined && Math.abs(decomposed - input.vatTotalSalesFen) > Math.max(100, Math.round(input.vatTotalSalesFen * 0.01))) {
      warnings.push(`起征点判断销售额 ${yuan(input.vatTotalSalesFen)} 与已填写的应税+免税销售额 ${yuan(decomposed)} 差异较大；可能还包含视同销售、差额扣除或其他口径，请核对，不会自动替您改数。`);
    }
  }
  if (!input || missing.length) return { available: false, title: '增值税参考测算', missing: [...new Set(missing)], lines, warnings };

  if (input.year > 2027 && profile.taxpayerType === 'SMALL_SCALE') {
    return {
      available: false, title: '增值税参考测算', lines,
      missing: ['内置起征点和3%减按1%政策仅核对至2027-12-31；请先更新并确认所属年度政策'],
      warnings: ['旧标准仍可用于历史年度核对，但不会自动作为以后年度的申报依据。'],
    };
  }
  const total = input.vatTotalSalesFen!;
  const taxable = input.vatTaxableSalesFen!;
  const special = input.specialInvoiceSalesFen!;
  const threshold = profile.filingPeriod === 'MONTH'
    ? rules.monthlyVatThresholdFen! : rules.quarterlyVatThresholdFen!;
  const thresholdLabel = profile.filingPeriod === 'MONTH' ? '月起征点' : '季起征点';
  lines.push({
    label: thresholdLabel, valueFen: threshold,
    formula: `${profile.filingPeriod === 'MONTH' ? '10 万元' : '30 万元'}标准，具体适用按已采用政策与主管税务机关口径`,
  });
  let payable = 0;
  if (profile.taxpayerType === 'SMALL_SCALE') {
    // 2026年增值税法及10号公告：未达到起征点免征；达到起征点全额计税。
    const belowThreshold = total < threshold;
    const ordinary = Math.max(0, taxable - special);
    const ordinaryTax = belowThreshold ? 0 : roundFen(ordinary, rules.smallScaleLevyPercent!);
    const specialRate = input.specialInvoiceRatePercent ?? rules.smallScaleLevyPercent!;
    const specialTax = roundFen(special, specialRate);
    payable = ordinaryTax + specialTax;
    lines.push({ label: '起征点判断销售额', valueFen: total, formula: `${yuan(total)} ${belowThreshold ? '未达到' : total === threshold ? '恰好达到' : '已超过'} ${yuan(threshold)}；达到起征点需全额计税` });
    lines.push({
      label: '非专票应税销售额参考税额', valueFen: ordinaryTax,
      formula: belowThreshold ? '未达到起征点时暂按 0 试算；其他免税政策、放弃减免等特殊情况除外' : `${yuan(ordinary)} × ${rules.smallScaleLevyPercent}%（不含税销售额）`,
      warning: belowThreshold && ordinary > 0 ? '如存在放弃减免、开具专用发票或其他特殊情形，需重新核对。' : undefined,
    });
    lines.push({ label: '专用发票销售额参考税额', valueFen: specialTax, formula: `${yuan(special)} × ${specialRate}%；专票部分不能直接按普通发票免税处理` });
    if (profile.medicalVatExemption === 'PARTIAL') {
      warnings.push('免税与应税项目必须分别核算；本测算要求应税、免税销售额由财务分开填写。符合其他增值税免税政策的销售额应单独申报，不填入“未达起征点销售额”。');
    }
    if (profile.medicalVatExemption === 'ELIGIBLE') warnings.push('仅对符合条件的医疗服务适用免税；本结果不把全部销售额自动视为免税。符合其他免税政策的销售额与未达起征点销售额在申报表中分别填列。');
  } else {
    const output = roundFen(taxable, input.vatRatePercent!);
    const credit = Math.max(0, input.vatInputTaxFen! - output);
    payable = Math.max(0, output - input.vatInputTaxFen!);
    lines.push({ label: '销项税额参考值', valueFen: output, formula: `${yuan(taxable)} × ${input.vatRatePercent}%` });
    lines.push({ label: '可抵扣进项税额', valueFen: input.vatInputTaxFen!, formula: '仅填入已确认可抵扣的进项；不得把全部采购付款直接作为进项' });
    if (credit > 0) warnings.push(`进项大于销项，参考留抵/待抵扣差额 ${yuan(credit)}；是否可留抵、退税或结转需按实际申报规则确认。`);
    if (profile.medicalVatExemption === 'PARTIAL' || profile.medicalVatExemption === 'ELIGIBLE') {
      warnings.push('兼营免税项目的进项税额划分、不得抵扣进项及转出需按实际用途和规定计算，系统不按医疗收入占比自动分摊。');
    }
  }
  if (profile.cityConstructionRatePercent && profile.sixTaxRelief !== 'UNKNOWN') {
    const surtaxBefore = roundFen(payable, profile.cityConstructionRatePercent + 3 + 2);
    const surtax = profile.sixTaxRelief === 'YES' ? roundFen(surtaxBefore, 50) : surtaxBefore;
    lines.push({
      label: '城建税及教育附加参考（单列）', valueFen: surtax,
      formula: `增值税 ${yuan(payable)} ×（城建税 ${profile.cityConstructionRatePercent}% + 教育费附加 3% + 地方教育附加 2%）${profile.sixTaxRelief === 'YES' ? '× 50%（已确认“六税两费”减半资格）' : ''}`,
      warning: '附加税费不并入上方增值税额；地方教育附加及优惠适用仍需按所在地和申报期复核。',
    });
  } else {
    warnings.push('城建税、教育费附加和地方教育附加尚未完整确认，未计入参考结果；请在税务档案中选择城建税税率及“六税两费”资格。');
  }
  warnings.push('未计算印花税、房产税、个人所得税等其他税费；多税率、差额计税、简易计税、视同销售及特殊发票业务需分项核对。');
  return { available: true, title: '增值税参考测算', missing: [], lines, payableFen: payable, warnings };
}

export interface ProfitAdjustments {
  entertainmentDeductibleFen: number;
  entertainmentAdjustmentFen: number;
  advertisingLimitFen: number;
  advertisingAdjustmentFen: number;
  welfareLimitFen: number;
  welfareAdjustmentFen: number;
}

export function calculateProfitAdjustments(input: TaxPeriodInput, rules: TaxPolicyRuleValues): ProfitAdjustments {
  const revenue = Math.max(0, input.accountingRevenueFen ?? input.operatingRevenueFen ?? 0);
  const entertainment = Math.max(0, input.entertainmentFen ?? 0);
  const advertising = Math.max(0, input.advertisingFen ?? 0);
  const wages = Math.max(0, input.employeeWagesFen ?? 0);
  const welfare = Math.max(0, input.employeeWelfareFen ?? 0);
  const entertainmentByActual = roundFen(entertainment, rules.entertainmentDeductPercent!);
  const entertainmentByRevenue = Math.round(revenue * rules.entertainmentRevenueCapPermille! / 1000);
  const entertainmentDeductibleFen = Math.min(entertainmentByActual, entertainmentByRevenue);
  const advertisingLimitFen = roundFen(revenue, rules.advertisingDeductPercent!);
  const welfareLimitFen = roundFen(wages, rules.welfareDeductPercent!);
  return {
    entertainmentDeductibleFen,
    entertainmentAdjustmentFen: Math.max(0, entertainment - entertainmentDeductibleFen),
    advertisingLimitFen,
    advertisingAdjustmentFen: Math.max(0, advertising - advertisingLimitFen),
    welfareLimitFen,
    welfareAdjustmentFen: Math.max(0, welfare - welfareLimitFen),
  };
}

const INDIVIDUAL_BRACKETS = [
  { upToFen: 3_000_000, rate: 5, quickFen: 0 },
  { upToFen: 9_000_000, rate: 10, quickFen: 150_000 },
  { upToFen: 30_000_000, rate: 20, quickFen: 1_050_000 },
  { upToFen: 50_000_000, rate: 30, quickFen: 4_050_000 },
  { upToFen: Number.POSITIVE_INFINITY, rate: 35, quickFen: 6_550_000 },
];

export function individualBusinessTax(taxableFen: number): { beforeReliefFen: number; afterHalfFen: number; rate: number; quickFen: number } {
  const taxable = Math.max(0, Math.trunc(taxableFen));
  const bracket = INDIVIDUAL_BRACKETS.find((item) => taxable <= item.upToFen) ?? INDIVIDUAL_BRACKETS[INDIVIDUAL_BRACKETS.length - 1];
  const beforeReliefFen = Math.max(0, Math.round(taxable * bracket.rate / 100) - bracket.quickFen);
  return { beforeReliefFen, afterHalfFen: Math.round(beforeReliefFen / 2), rate: bracket.rate, quickFen: bracket.quickFen };
}

export function calculateIncomeTax(
  profile: TaxProfile,
  input: TaxPeriodInput | undefined,
  rules: TaxPolicyRuleValues,
): TaxCalculationResult {
  const lines: TaxLine[] = [];
  if (profile.entityType === 'UNKNOWN') return { available: false, title: '所得税参考测算', missing: ['请先选择主体类型'], lines, warnings: [] };
  if (profile.entityType === 'PARTNERSHIP' || profile.entityType === 'NONPROFIT') {
    return {
      available: false, title: '所得税核算清单', lines,
      missing: [profile.entityType === 'PARTNERSHIP'
        ? '个人独资/合伙企业需按投资人、分配比例及征收方式分别计算，本版本不输出确定税额'
        : '非营利组织免税资格及免税收入需单独认定，本版本不输出确定税额'],
      warnings: ['请依据登记性质、财政/税务资格认定和账簿资料由财务人员处理。'],
    };
  }
  if (!input) return { available: false, title: '所得税参考测算', missing: ['请先填写所属年度数据'], lines, warnings: [] };

  const labels: Record<string, string> = {
    accountingRevenueFen: '账载营业收入', accountingProfitFen: '账载利润总额',
    entertainmentFen: '业务招待费', advertisingFen: '广告费和业务宣传费',
    employeeWagesFen: '工资薪金总额', employeeWelfareFen: '职工福利费',
    operatingRevenueFen: '经营收入总额', operatingCostFen: '成本、费用及损失',
    investorDeductionFen: '投资者减除费用等', deemedRevenueFen: '核定收入总额',
    deemedProfitRatePercent: '核定应税所得率',
  };
  const isCompany = profile.entityType === 'COMPANY';
  const isIndividual = profile.entityType === 'INDIVIDUAL';
  const adjustmentFields: Array<keyof TaxPeriodInput> = ['priorLossFen', 'otherAdjustmentIncreaseFen', 'otherAdjustmentDecreaseFen'];
  const required: Array<keyof TaxPeriodInput> = isCompany
    ? ['accountingRevenueFen', 'accountingProfitFen', 'entertainmentFen', 'advertisingFen', 'employeeWagesFen', 'employeeWelfareFen', ...adjustmentFields]
    : profile.collectionMethod === 'DEEMED'
      ? ['deemedRevenueFen', 'deemedProfitRatePercent']
      : ['operatingRevenueFen', 'operatingCostFen', 'investorDeductionFen', 'entertainmentFen', 'advertisingFen', 'employeeWagesFen', 'employeeWelfareFen', ...adjustmentFields];
  const missing = requiredMissing(input, required, labels);
  if (isIndividual && profile.collectionMethod === 'UNKNOWN') missing.push('请选择经营所得征收方式（查账/核定）');
  if (!input.annualDataConfirmed) missing.push('请确认账载数据、纳税调整、以前年度亏损及特殊事项已核对完整');
  if (missing.length) return { available: false, title: isCompany ? '企业所得税参考测算' : '个体工商户经营所得参考测算', missing: [...new Set(missing)], lines, warnings: [] };

  const adjustments = calculateProfitAdjustments(input, rules);
  const showDeductionLines = isCompany || profile.collectionMethod === 'AUDIT';
  if (showDeductionLines) {
    lines.push({
      label: '业务招待费扣除限额', valueFen: adjustments.entertainmentDeductibleFen,
      formula: `min（发生额 × ${rules.entertainmentDeductPercent}%，营业收入 × ${rules.entertainmentRevenueCapPermille}‰）；调增 ${yuan(adjustments.entertainmentAdjustmentFen)}`,
    });
    lines.push({
      label: '广宣费扣除限额', valueFen: adjustments.advertisingLimitFen,
      formula: `一般企业按营业收入 × ${rules.advertisingDeductPercent}%；超限调增 ${yuan(adjustments.advertisingAdjustmentFen)}，是否可结转以后年度另核`,
    });
    lines.push({
      label: '职工福利费扣除限额', valueFen: adjustments.welfareLimitFen,
      formula: `工资薪金总额 × ${rules.welfareDeductPercent}%；超限调增 ${yuan(adjustments.welfareAdjustmentFen)}`,
    });
  }

  let taxable = 0;
  let payable = 0;
  const warnings: string[] = [];
  if (isCompany) {
    const beforeLoss = Math.max(0, input.accountingProfitFen!
      + adjustments.entertainmentAdjustmentFen + adjustments.advertisingAdjustmentFen + adjustments.welfareAdjustmentFen
      + input.otherAdjustmentIncreaseFen! - input.otherAdjustmentDecreaseFen!);
    const priorLoss = Math.min(input.priorLossFen!, beforeLoss);
    taxable = Math.max(0, beforeLoss - priorLoss);
    const smallProfitPeriodActive = input.year >= 2023 && input.year <= 2027;
    const smallProfit = input.smallLowProfitConfirmed === true && smallProfitPeriodActive && taxable <= rules.smallProfitIncomeCapFen!;
    if (input.smallLowProfitConfirmed && !smallProfitPeriodActive) warnings.push('当前年度不在已内置小型微利优惠执行期（2023—2027）内，未采用该优惠；请先更新并核对所属年度政策。');
    const rate = smallProfit ? rules.smallProfitIncludedPercent! * rules.smallProfitRatePercent! / 100 : rules.eitStatutoryRatePercent!;
    payable = Math.round(taxable * rate / 100);
    lines.push({ label: '纳税调整后、弥补亏损前所得', valueFen: beforeLoss, formula: '账载利润 + 三项限额调增 + 其他调增 − 其他调减' });
    lines.push({ label: '弥补以前年度亏损', valueFen: priorLoss, formula: '仅使用已确认可弥补且未超过结转年限的亏损；此处不自动确认亏损资格' });
    lines.push({ label: '参考应纳税所得额', valueFen: taxable, formula: `调整后所得 − 实际使用亏损；本年度小型微利条件${input.smallLowProfitConfirmed ? '已由用户确认' : '未确认，按法定税率试算'}` });
    lines.push({
      label: '参考企业所得税', valueFen: payable,
      formula: smallProfit
        ? `${yuan(taxable)} × ${rules.smallProfitIncludedPercent}% × ${rules.smallProfitRatePercent}%（小型微利优惠）`
        : `${yuan(taxable)} × ${rules.eitStatutoryRatePercent}%`,
      warning: input.smallLowProfitConfirmed && taxable > rules.smallProfitIncomeCapFen! ? '应纳税所得额超过 300 万元上限，本测算未采用小型微利优惠；仍需复核其他条件。' : undefined,
    });
  } else if (isIndividual) {
    if (profile.collectionMethod === 'DEEMED') {
      taxable = Math.round(input.deemedRevenueFen! * input.deemedProfitRatePercent! / 100);
      lines.push({ label: '核定应纳税所得额', valueFen: taxable, formula: `核定收入 ${yuan(input.deemedRevenueFen!)} × 应税所得率 ${input.deemedProfitRatePercent}%` });
    } else {
      const beforeLoss = Math.max(0, input.operatingRevenueFen! - input.operatingCostFen! - input.investorDeductionFen!
        + adjustments.entertainmentAdjustmentFen + adjustments.advertisingAdjustmentFen + adjustments.welfareAdjustmentFen
        + input.otherAdjustmentIncreaseFen! - input.otherAdjustmentDecreaseFen!);
      const priorLoss = Math.min(input.priorLossFen!, beforeLoss);
      taxable = Math.max(0, beforeLoss - priorLoss);
      lines.push({ label: '经营所得参考应纳税所得额', valueFen: taxable, formula: '收入 − 成本费用损失 − 投资者减除费用 + 纳税调增 − 调减 − 可弥补亏损' });
    }
    if (input.year < 2023 || input.year > 2027) {
      return {
        available: false, title: '个体工商户经营所得参考测算', lines,
        missing: ['当前年度不在已内置个体户减半优惠执行期（2023—2027）内，请先更新并核对该年度政策'],
        warnings: ['在确认适用政策前，不直接按旧优惠计算最终税额；扣除限额和已展示的调整过程仍可作为核对参考。'],
      };
    }
    if (taxable > rules.individualHalfCapFen!) {
      return {
        available: false, title: '个体工商户经营所得参考测算', lines,
        missing: ['年应纳税所得额超过 200 万元，减半优惠需分段计算；请由财务按申报表及多处经营所得情况复核'],
        warnings: ['本版本不对超过优惠上限的部分作简单全额减半，避免给出错误金额。'],
      };
    }
    const tax = individualBusinessTax(taxable);
    payable = tax.afterHalfFen;
    lines.push({ label: '经营所得适用税率 / 速算扣除数', formula: `${tax.rate}% / ${yuan(tax.quickFen)}；按年度超额累进税率表` });
    lines.push({ label: '减半前参考税额', valueFen: tax.beforeReliefFen, formula: '应纳税所得额 × 税率 − 速算扣除数' });
    lines.push({ label: '减半后参考税额', valueFen: payable, formula: '不超过 200 万元部分按现行政策参考减半；未考虑其他专项减免' });
    warnings.push('多处经营所得汇总、其他减免、投资者个人专项扣除及核定征收的具体申报口径需另行核对。');
  }
  return { available: true, title: isCompany ? '企业所得税参考测算' : '个体工商户经营所得参考测算', missing: [], lines, payableFen: payable, warnings };
}

export function buildTaxSuggestions(profile: TaxProfile, risks: TaxRisk[], vat: TaxCalculationResult, income: TaxCalculationResult): TaxSuggestion[] {
  const suggestions: TaxSuggestion[] = [
    {
      id: 'medical-exemption-file', title: '建立医疗免税条件备查清单', priority: 'HIGH',
      description: '将执业资质、医疗服务价格、收费项目与《全国医疗服务价格项目规范》逐项映射，标记免税、应税和不确定项目。',
      action: '保留许可证、价格依据、项目编码、发票及分项核算记录；不确定项目先向主管税务机关确认，不把美容或非医疗商品销售收入随意并入免税。',
      policyIds: ['medical-vat-qa', 'vat-2026-10'],
    },
    {
      id: 'oral-project-classification', title: '按口腔项目逐项建立税务分类映射', priority: 'HIGH',
      description: '种植、正畸、修复、洁牙、牙周治疗、影像检查、药品及耗材销售的实际业务性质和价格口径可能不同，不能仅按收费大类或项目名称判定全部免税。',
      action: '将收费目录与执业许可、医疗服务价格项目、价格依据和发票编码对应；单独标识美容类、非医疗商品、高于规定价格或其他存疑项目，应税与免税收入分别核算。',
      policyIds: ['medical-vat-qa', 'vat-2026-10'],
    },
    {
      id: 'revenue-reconciliation', title: '建立“收费单—支付—收入—申报”月度对账', priority: 'HIGH',
      description: '分别核对现金收款、退款、储值充值与消费、卡费、积分、优惠券、应收及账簿收入，避免重复计税或漏报。',
      action: '按月导出收费与会员结算明细，与银行/微信/支付宝/现金日记账和发票汇总核对；差异保留原因和凭证索引。',
      policyIds: ['vat-law', 'eit-implementation'],
    },
    {
      id: 'cost-vouchers', title: '合规归集加工、耗材、薪酬和房租成本', priority: 'MEDIUM',
      description: '真实业务、合同/订单、入库或验收、付款记录和合法有效凭证共同支撑成本费用扣除。',
      action: '按供应商和费用类别归档加工单、采购发票、工资表、社保记录、租赁合同及付款回单；加工管理报表按发出月份归集，未匹配价目不计管理成本，但税务扣除仍以真实业务、账簿和合规凭证为准，不得直接照搬估算或补造、购买发票。',
      policyIds: ['eit-implementation'],
    },
    {
      id: 'external-doctor-platform', title: '核对外聘医生、平台佣金与推广费凭证', priority: 'MEDIUM',
      description: '外聘专家、多点执业医生、咨询/客服以及美团、抖音等平台费用，可能涉及工资薪金、劳务报酬或经营服务等不同业务性质，支付与发票主体也需一致。',
      action: '保存合同、服务记录、结算单、发票和付款回单，依法履行个税代扣代缴或取得合规经营发票；不得把个人劳务报酬随意转换为其他收入类型。',
      policyIds: ['individual-iit-law', 'eit-implementation'],
    },
    {
      id: 'entertainment-advertising-welfare', title: '年度汇算时复核三项扣除限额', priority: 'MEDIUM',
      description: '业务招待费、广宣费和职工福利费不能简单按账面发生额全额税前扣除。',
      action: '按年度营业收入、工资薪金总额和实际发生额计算限额，记录纳税调增及可结转差异；口腔医疗服务不套用医药制造企业的特殊广宣费比例。',
      policyIds: ['eit-implementation'],
    },
    {
      id: 'small-profit-conditions', title: '享受小微优惠前复核全部条件', priority: 'MEDIUM',
      description: '小型微利企业同时受行业、应纳税所得额、从业人数和资产总额条件约束，不能只看利润或收入。',
      action: '在季度预缴和年度汇算时复核从业人数、资产总额及限制/禁止行业；优惠政策有执行期限，更新后需重新确认。',
      policyIds: ['small-micro-2023-12'],
    },
    {
      id: 'refund-invoice', title: '规范退款、折扣与发票处理', priority: 'MEDIUM',
      description: '医疗争议退款、预存退款、销售折让和优惠券的业务性质不同，不能只做同一种账务冲减。',
      action: '保留退款审批、原收费单、原路退回凭证及红字发票/票据资料；由财务按实际业务确认收入冲减和税务处理。',
      policyIds: ['vat-law', 'medical-vat-qa'],
    },
  ];
  if (profile.entityType === 'INDIVIDUAL') {
    suggestions.push({
      id: 'individual-income', title: '区分经营所得、工资薪金与股息红利', priority: 'HIGH',
      description: '个体工商户业主、雇员和公司股东适用不同的个人所得税税目，不能通过随意转换收入性质降低税负。',
      action: '按真实身份、用工关系和分配决议核算工资、经营所得及分红，依法履行代扣代缴或预缴申报义务。',
      policyIds: ['individual-iit-law', 'small-micro-2023-12'],
    });
  }
  if (risks.some((risk) => risk.id === 'overdue-receivable')) {
    suggestions.push({
      id: 'bad-debt-evidence', title: '应收减免与坏账单独审批、留存证据', priority: 'ROUTINE',
      description: '会计上的欠费或核销不自动等于税务上的资产损失扣除。',
      action: '保留催收、争议处理、减免审批、债务人情况及损失年度资料；实际申报前由财务确认是否符合资产损失扣除条件。',
      policyIds: ['eit-implementation'],
    });
  }
  if (vat.available && vat.payableFen !== undefined && vat.payableFen > 0) {
    suggestions.push({
      id: 'vat-cash-plan', title: '按申报期预留税款资金', priority: 'ROUTINE',
      description: `在已确认的测算假设下，增值税参考税额为 ${yuan(vat.payableFen)}；这不是正式申报金额。`,
      action: '申报前与发票、账簿和电子税务局数据复核，再安排扣款资金；不要依据本地估算直接扣款或申报。',
      policyIds: ['vat-2026-10'],
    });
  }
  if (income.available && income.payableFen !== undefined && income.payableFen > 0) {
    suggestions.push({
      id: 'income-tax-provision', title: '按季度/月度预缴资料建立所得税准备', priority: 'ROUTINE',
      description: `年度参考所得税为 ${yuan(income.payableFen)}，未覆盖全部纳税调整、优惠和地方事项。`,
      action: '以财务账簿和预缴申报表为准预留资金；年度汇算时统一复核限额、亏损、优惠资格及已预缴税额。',
      policyIds: ['small-micro-2023-12', 'eit-implementation'],
    });
  }
  return suggestions;
}

export function taxPeriodKey(year: number, period: TaxProfile['filingPeriod'], date = dayjs()) {
  return period === 'MONTH' ? date.format('YYYY-MM') : `${date.year()}-Q${Math.floor(date.month() / 3) + 1}`;
}
