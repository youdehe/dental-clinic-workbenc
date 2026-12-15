import type { BaseEntity } from './types';

/** 税务档案只保存测算假设，不替代税务登记或申报表。 */
export type TaxEntityType = 'UNKNOWN' | 'COMPANY' | 'INDIVIDUAL' | 'PARTNERSHIP' | 'NONPROFIT';
export type TaxpayerType = 'UNKNOWN' | 'SMALL_SCALE' | 'GENERAL';
export type TaxFilingPeriod = 'MONTH' | 'QUARTER';
export type MedicalVatExemption = 'UNKNOWN' | 'ELIGIBLE' | 'INELIGIBLE' | 'PARTIAL';
export type TaxCollectionMethod = 'UNKNOWN' | 'AUDIT' | 'DEEMED';
export type TaxConfirmation = 'UNKNOWN' | 'YES' | 'NO';

export interface TaxProfile extends BaseEntity {
  id: 'current';
  entityType: TaxEntityType;
  taxpayerType: TaxpayerType;
  filingPeriod: TaxFilingPeriod;
  medicalVatExemption: MedicalVatExemption;
  collectionMethod: TaxCollectionMethod;
  /** 用户确认符合小型微利企业全部条件；系统不仅凭利润推断从业人数、资产和行业条件。 */
  smallLowProfitConfirmed: boolean;
  sixTaxRelief: TaxConfirmation;
  /** 城建税所在地税率：7%、5%、1%；未确认时不计算附加税费。 */
  cityConstructionRatePercent?: 7 | 5 | 1;
  region?: string;
}

export type TaxPeriodType = 'VAT' | 'ANNUAL';

/**
 * 同一个年度可存在多个增值税所属期；年度所得税使用 periodKey=annual-YYYY。
 * 所有金额均为整数分。undefined 表示未填写，明确保存的 0 才表示用户确认无此项。
 */
export interface TaxPeriodInput extends BaseEntity {
  id: string;
  year: number;
  periodType: TaxPeriodType;
  /** VAT：YYYY-MM 或 YYYY-Qn；ANNUAL：YYYY。 */
  periodKey: string;

  // 增值税：均为税务申报口径，不是收银流水。
  /** 用于起征点判断的应征增值税销售额，含应申报的免税/视同销售等口径，不等同收银总额。 */
  vatTotalSalesFen?: number;
  vatTaxableSalesFen?: number;
  vatExemptSalesFen?: number;
  specialInvoiceSalesFen?: number;
  specialInvoiceRatePercent?: number;
  rolling12MonthSalesFen?: number;
  vatRatePercent?: number;
  vatInputTaxFen?: number;
  /** 用户确认所属期销售额已按纳税义务、应税/免税、发票及视同销售口径核对完整。 */
  vatDataConfirmed?: boolean;

  // 企业所得税 / 个体工商户经营所得年度数据。
  accountingRevenueFen?: number;
  accountingProfitFen?: number;
  otherAdjustmentIncreaseFen?: number;
  otherAdjustmentDecreaseFen?: number;
  priorLossFen?: number;
  entertainmentFen?: number;
  advertisingFen?: number;
  employeeWagesFen?: number;
  employeeWelfareFen?: number;

  operatingRevenueFen?: number;
  operatingCostFen?: number;
  investorDeductionFen?: number;
  deemedRevenueFen?: number;
  deemedProfitRatePercent?: number;
  /** 用户确认所属期申报口径及调整项已完整；未确认时只展示已能计算的扣除限额，不给最终税额。 */
  annualDataConfirmed?: boolean;
  /** 按所属年度确认小型微利全部条件；不使用税务档案中的全局勾选。 */
  smallLowProfitConfirmed?: boolean;
  note?: string;
}

export type TaxPolicyCategory = 'VAT' | 'MEDICAL' | 'INCOME' | 'DEDUCTION' | 'OTHER';
export type TaxPolicyStatus = 'VERIFIED' | 'UNVERIFIED' | 'UPDATE_AVAILABLE' | 'CHECK_FAILED';

/** 规则值采用通用数值字典，单位见 TAX_RULE_LABELS；待采用值不会参与计算。 */
export interface TaxPolicyRuleValues {
  monthlyVatThresholdFen?: number;
  quarterlyVatThresholdFen?: number;
  smallScaleRollingStandardFen?: number;
  smallScaleLevyPercent?: number;
  smallProfitIncomeCapFen?: number;
  smallProfitIncludedPercent?: number;
  smallProfitRatePercent?: number;
  individualHalfCapFen?: number;
  entertainmentDeductPercent?: number;
  entertainmentRevenueCapPermille?: number;
  advertisingDeductPercent?: number;
  welfareDeductPercent?: number;
  eitStatutoryRatePercent?: number;
  [key: string]: number | undefined;
}

export interface TaxPolicy extends BaseEntity {
  id: string;
  title: string;
  documentNo: string;
  issuer: string;
  category: TaxPolicyCategory;
  publishedAt?: string;
  effectiveFrom?: string;
  effectiveTo?: string;
  url: string;
  summary: string;
  official: boolean;
  /** 内置关键条款会做自动定位；人工收录链接只做可访问性核对。 */
  verificationMode: 'CLAUSES' | 'LINK_ONLY';
  verificationMarkers: string[];
  rules: TaxPolicyRuleValues;
  proposedRules?: TaxPolicyRuleValues;
  status: TaxPolicyStatus;
  contentSha256?: string;
  pendingSha256?: string;
  lastCheckedAt?: string;
  lastSuccessfulAt?: string;
  lastObservedAt?: string;
  lastError?: string;
  lastHttpStatus?: number;
  adoptedAt?: string;
}

export const DEFAULT_TAX_PROFILE: Omit<TaxProfile, keyof BaseEntity | 'id'> = {
  entityType: 'UNKNOWN',
  taxpayerType: 'UNKNOWN',
  filingPeriod: 'QUARTER',
  medicalVatExemption: 'UNKNOWN',
  collectionMethod: 'UNKNOWN',
  smallLowProfitConfirmed: false,
  sixTaxRelief: 'UNKNOWN',
};

export const TAX_ENTITY_LABELS: Record<TaxEntityType, string> = {
  UNKNOWN: '请选择主体类型',
  COMPANY: '公司 / 企业',
  INDIVIDUAL: '个体工商户',
  PARTNERSHIP: '个人独资 / 合伙企业',
  NONPROFIT: '非营利性医疗机构',
};

export const TAXPAYER_LABELS: Record<TaxpayerType, string> = {
  UNKNOWN: '请选择纳税人身份',
  SMALL_SCALE: '增值税小规模纳税人',
  GENERAL: '增值税一般纳税人',
};

export const MEDICAL_EXEMPTION_LABELS: Record<MedicalVatExemption, string> = {
  UNKNOWN: '尚未确认医疗免税条件',
  ELIGIBLE: '符合（已逐项核对主体、价格与项目）',
  INELIGIBLE: '不符合 / 存在应税项目',
  PARTIAL: '部分项目符合，需分别核算',
};

export const TAX_RULE_LABELS: Record<string, string> = {
  monthlyVatThresholdFen: '小规模按月起征点（元）',
  quarterlyVatThresholdFen: '小规模按季起征点（元）',
  smallScaleRollingStandardFen: '小规模连续12个月销售额标准（元）',
  smallScaleLevyPercent: '3%征收率减按（%）',
  smallProfitIncomeCapFen: '小型微利应纳税所得额上限（元）',
  smallProfitIncludedPercent: '小型微利所得计入比例（%）',
  smallProfitRatePercent: '小型微利企业所得税率（%）',
  individualHalfCapFen: '个体户经营所得减半上限（元）',
  entertainmentDeductPercent: '业务招待费发生额扣除比例（%）',
  entertainmentRevenueCapPermille: '业务招待费收入上限（‰）',
  advertisingDeductPercent: '一般企业广宣费扣除比例（%）',
  welfareDeductPercent: '职工福利费工资总额扣除比例（%）',
  eitStatutoryRatePercent: '企业所得税法定税率（%）',
};

/** 内置规则缺失时使用的保守兜底；正常计算优先采用已核对/已采用的政策值。 */
export const FALLBACK_TAX_RULES: Required<Pick<TaxPolicyRuleValues,
  'monthlyVatThresholdFen' | 'quarterlyVatThresholdFen' | 'smallScaleRollingStandardFen'
  | 'smallScaleLevyPercent' | 'smallProfitIncomeCapFen' | 'smallProfitIncludedPercent'
  | 'smallProfitRatePercent' | 'individualHalfCapFen' | 'entertainmentDeductPercent'
  | 'entertainmentRevenueCapPermille' | 'advertisingDeductPercent' | 'welfareDeductPercent'
  | 'eitStatutoryRatePercent'>> = {
  monthlyVatThresholdFen: 10_000_000,
  quarterlyVatThresholdFen: 30_000_000,
  smallScaleRollingStandardFen: 500_000_000,
  smallScaleLevyPercent: 1,
  smallProfitIncomeCapFen: 300_000_000,
  smallProfitIncludedPercent: 25,
  smallProfitRatePercent: 20,
  individualHalfCapFen: 200_000_000,
  entertainmentDeductPercent: 60,
  entertainmentRevenueCapPermille: 5,
  advertisingDeductPercent: 15,
  welfareDeductPercent: 14,
  eitStatutoryRatePercent: 25,
};
