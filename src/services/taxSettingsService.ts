import { db } from '@/data/db';
import {
  DEFAULT_TAX_PROFILE,
  type TaxPeriodInput,
  type TaxPeriodType,
  type TaxProfile,
} from '@/domain/taxAnalysis';
import { baseFields, BusinessError, requireActor } from './repository';
import { hasPermission } from '@/domain/permissions';
import { nowIso } from './id';
import { recordAudit } from './audit';

export async function getTaxProfile(): Promise<TaxProfile> {
  const saved = await db.taxProfiles.get('current');
  if (saved) return saved;
  return { ...baseFields(), ...DEFAULT_TAX_PROFILE, id: 'current' };
}

export async function saveTaxProfile(
  input: Omit<TaxProfile, 'id' | keyof ReturnType<typeof baseFields>>,
  actorId: string,
): Promise<TaxProfile> {
  const actor = await requireActor(actorId);
  if (!hasPermission(actor, 'action.taxManage')) throw new BusinessError('FORBIDDEN', '当前员工无权维护税务档案。');
  const before = await db.taxProfiles.get('current');
  const timestamp = nowIso();
  const profile: TaxProfile = {
    ...baseFields(),
    ...before,
    ...input,
    id: 'current',
    createdAt: before?.createdAt ?? timestamp,
    syncVersion: (before?.syncVersion ?? 0) + 1,
    updatedAt: timestamp,
  };
  await db.taxProfiles.put(profile);
  await recordAudit({
    actorId, action: before ? 'UPDATE' : 'CREATE', entityType: 'TaxProfile', entityId: profile.id,
    summary: '保存财税分析主体、纳税人及优惠确认条件', before, after: profile,
  });
  return profile;
}

export function taxPeriodInputId(year: number, periodType: TaxPeriodType, periodKey: string) {
  return periodType === 'ANNUAL' ? `annual-${year}` : `vat-${year}-${periodKey}`;
}

export async function getTaxPeriodInput(year: number, periodType: TaxPeriodType, periodKey: string): Promise<TaxPeriodInput | undefined> {
  return db.taxPeriodInputs.get(taxPeriodInputId(year, periodType, periodKey));
}

const AMOUNT_FIELDS: Array<keyof TaxPeriodInput> = [
  'vatTotalSalesFen', 'vatTaxableSalesFen', 'vatExemptSalesFen', 'specialInvoiceSalesFen',
  'vatInputTaxFen', 'rolling12MonthSalesFen', 'accountingRevenueFen', 'accountingProfitFen',
  'otherAdjustmentIncreaseFen', 'otherAdjustmentDecreaseFen', 'priorLossFen', 'entertainmentFen',
  'advertisingFen', 'employeeWagesFen', 'employeeWelfareFen', 'operatingRevenueFen',
  'operatingCostFen', 'investorDeductionFen', 'deemedRevenueFen',
];

const SIGNED_AMOUNT_FIELDS: Array<keyof TaxPeriodInput> = ['accountingProfitFen'];

const PERCENT_FIELDS: Array<keyof TaxPeriodInput> = [
  'vatRatePercent', 'specialInvoiceRatePercent', 'deemedProfitRatePercent',
];

export function validateTaxPeriodInput(input: TaxPeriodInput): void {
  if (!Number.isInteger(input.year) || input.year < 2000 || input.year > 2100) {
    throw new BusinessError('TAX_YEAR_INVALID', '纳税年度无效。');
  }
  for (const key of [...AMOUNT_FIELDS, ...SIGNED_AMOUNT_FIELDS]) {
    const value = input[key];
    const signed = SIGNED_AMOUNT_FIELDS.includes(key);
    if (value !== undefined && (!Number.isSafeInteger(value as number) || (!signed && (value as number) < 0))) {
      throw new BusinessError('TAX_AMOUNT_INVALID', `${String(key)} ${signed ? '必须是有效整数金额（整数分）' : '必须是不小于 0 的有效金额（整数分）'}。`);
    }
  }
  for (const key of PERCENT_FIELDS) {
    const value = input[key] as number | undefined;
    if (value !== undefined && (!Number.isFinite(value) || value < 0 || value > 100)) {
      throw new BusinessError('TAX_PERCENT_INVALID', '税率或应税所得率必须在 0—100 之间。');
    }
  }
}

export type TaxPeriodInputDraft = Omit<TaxPeriodInput,
  'id' | 'year' | 'periodType' | 'periodKey' | keyof ReturnType<typeof baseFields>
>;

export async function saveTaxPeriodInput(
  year: number,
  periodType: TaxPeriodType,
  periodKey: string,
  draft: TaxPeriodInputDraft,
  actorId: string,
): Promise<TaxPeriodInput> {
  const actor = await requireActor(actorId);
  if (!hasPermission(actor, 'action.taxManage')) throw new BusinessError('FORBIDDEN', '当前员工无权录入财税测算数据。');
  const id = taxPeriodInputId(year, periodType, periodKey);
  const before = await db.taxPeriodInputs.get(id);
  const timestamp = nowIso();
  const input: TaxPeriodInput = {
    ...baseFields(), ...before, ...draft,
    id, year, periodType, periodKey,
    createdAt: before?.createdAt ?? timestamp,
    updatedAt: timestamp,
    syncVersion: (before?.syncVersion ?? 0) + 1,
  };
  validateTaxPeriodInput(input);
  await db.taxPeriodInputs.put(input);
  await recordAudit({
    actorId, action: before ? 'UPDATE' : 'CREATE', entityType: 'TaxPeriodInput', entityId: id,
    summary: `保存 ${periodKey} 财税测算申报口径数据`, before, after: input,
  });
  return input;
}
