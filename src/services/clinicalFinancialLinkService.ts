import type { Encounter, FinanceTransaction, Receivable } from '@/domain/types';

/**
 * 就诊、应收单与流水的统一关联口径：
 * - 一张就诊可能有多张有效应收单，不能只取最新一张；
 * - 收款流水优先按 receivableId 归属，旧数据再兼容 referenceNo=encounterId；
 * - 没有应收单的历史就诊只依据直接关联流水判断是否收过款，不倒推欠费；
 * - 患者欠费包含未关联就诊的有效账单。
 */

export interface EncounterFinancialSummary {
  billIds: string[];
  hasReceivable: boolean;
  totalFen: number;
  /** 累计核销，含券减免；用于判断是否结清。 */
  receivedFen: number;
  couponDiscountFen?: number;
  outstandingFen: number;
  /** 有应收单时表示整单是否结清；无应收单时表示是否存在有效收入流水。 */
  paid: boolean;
  hasCharge: boolean;
  incomeFen: number;
}

export interface PatientFinancialSummary {
  billCount: number;
  receivableFen: number;
  receivedFen: number;
  couponDiscountFen?: number;
  outstandingFen: number;
  hasOutstanding: boolean;
}

export interface FinancialLinkIndex {
  byEncounter: Map<string, EncounterFinancialSummary>;
  byPatient: Map<string, PatientFinancialSummary>;
  billById: Map<string, Receivable>;
  activeBills: Receivable[];
}

export function isActiveReceivable(bill: Receivable): boolean {
  return !bill.deletedAt && bill.status !== 'VOID';
}

export function isActiveIncome(transaction: FinanceTransaction): boolean {
  return !transaction.deletedAt && transaction.status === 'ACTIVE' && transaction.type === 'INCOME';
}

/** 同一就诊有多张有效应收单时，优先打开最近一张仍有欠费的账单。 */
export function preferredCheckoutBillId(
  summary: Pick<EncounterFinancialSummary, 'billIds' | 'outstandingFen'> | undefined,
  billById?: ReadonlyMap<string, Receivable>,
): string | undefined {
  if (!summary?.outstandingFen || summary.outstandingFen <= 0) return undefined;
  for (let index = summary.billIds.length - 1; index >= 0; index -= 1) {
    const id = summary.billIds[index];
    const bill = billById?.get(id);
    if (!bill || Math.max(0, bill.totalFen - bill.receivedFen) > 0) return id;
  }
  return undefined;
}

export function buildFinancialLinkIndex(
  receivables: Receivable[],
  transactions: FinanceTransaction[] = [],
  validEncounterIds: ReadonlySet<string> = new Set(),
): FinancialLinkIndex {
  const activeBills = receivables.filter(isActiveReceivable);
  const billById = new Map(activeBills.map((bill) => [bill.id, bill]));
  const billsByEncounter = new Map<string, Receivable[]>();
  const billsByPatient = new Map<string, Receivable[]>();

  for (const bill of activeBills) {
    if (bill.encounterId) {
      const list = billsByEncounter.get(bill.encounterId) ?? [];
      list.push(bill);
      billsByEncounter.set(bill.encounterId, list);
    }
    const patientBills = billsByPatient.get(bill.patientId) ?? [];
    patientBills.push(bill);
    billsByPatient.set(bill.patientId, patientBills);
  }

  const directIncomeByEncounter = new Map<string, number>();
  for (const transaction of transactions) {
    if (!isActiveIncome(transaction)) continue;
    // 有 receivableId 的流水归属到对应账单，避免旧源收费单号被误当作就诊 ID。
    if (transaction.receivableId) continue;
    if (!transaction.referenceNo || !validEncounterIds.has(transaction.referenceNo)) continue;
    directIncomeByEncounter.set(
      transaction.referenceNo,
      (directIncomeByEncounter.get(transaction.referenceNo) ?? 0) + transaction.amountFen,
    );
  }

  const byEncounter = new Map<string, EncounterFinancialSummary>();
  for (const [encounterId, bills] of billsByEncounter) {
    const totalFen = bills.reduce((sum, bill) => sum + Math.max(0, bill.totalFen), 0);
    const receivedFen = bills.reduce((sum, bill) => sum + Math.max(0, bill.receivedFen), 0);
    const couponDiscountFen = bills.reduce((sum, bill) => sum + Math.max(0, bill.couponDiscountFen ?? 0), 0);
    const outstandingFen = bills.reduce(
      (sum, bill) => sum + Math.max(0, bill.totalFen - bill.receivedFen),
      0,
    );
    const directIncomeFen = directIncomeByEncounter.get(encounterId) ?? 0;
    byEncounter.set(encounterId, {
      billIds: bills.map((bill) => bill.id),
      hasReceivable: true,
      totalFen,
      receivedFen,
      couponDiscountFen,
      outstandingFen,
      paid: outstandingFen === 0,
      hasCharge: true,
      incomeFen: Math.max(receivedFen - couponDiscountFen, directIncomeFen),
    });
  }

  // 兼容没有应收单的历史收费：只有能直接按 encounterId 匹配的流水才算本就诊已收。
  for (const [encounterId, incomeFen] of directIncomeByEncounter) {
    if (byEncounter.has(encounterId)) continue;
    byEncounter.set(encounterId, {
      billIds: [],
      hasReceivable: false,
      totalFen: 0,
      receivedFen: incomeFen,
      outstandingFen: 0,
      paid: incomeFen > 0,
      hasCharge: incomeFen > 0,
      incomeFen,
    });
  }

  const byPatient = new Map<string, PatientFinancialSummary>();
  for (const [patientId, bills] of billsByPatient) {
    const receivableFen = bills.reduce((sum, bill) => sum + Math.max(0, bill.totalFen), 0);
    const receivedFen = bills.reduce((sum, bill) => sum + Math.max(0, bill.receivedFen), 0);
    const couponDiscountFen = bills.reduce((sum, bill) => sum + Math.max(0, bill.couponDiscountFen ?? 0), 0);
    const outstandingFen = bills.reduce(
      (sum, bill) => sum + Math.max(0, bill.totalFen - bill.receivedFen),
      0,
    );
    byPatient.set(patientId, {
      billCount: bills.length,
      receivableFen,
      receivedFen,
      couponDiscountFen,
      outstandingFen,
      hasOutstanding: outstandingFen > 0,
    });
  }

  return { byEncounter, byPatient, billById, activeBills };
}

export function getEncounterFinancialSummary(
  index: FinancialLinkIndex,
  encounter: Pick<Encounter, 'id' | 'treatment'>,
): EncounterFinancialSummary {
  const linked = index.byEncounter.get(encounter.id);
  if (linked) {
    return { ...linked, hasCharge: linked.hasCharge || !!encounter.treatment?.trim() };
  }
  const hasTreatment = !!encounter.treatment?.trim();
  return {
    billIds: [],
    hasReceivable: false,
    totalFen: 0,
    receivedFen: 0,
    outstandingFen: 0,
    paid: false,
    hasCharge: hasTreatment,
    incomeFen: 0,
  };
}

export function getPatientOutstandingFen(index: FinancialLinkIndex, patientId: string): number {
  return index.byPatient.get(patientId)?.outstandingFen ?? 0;
}
