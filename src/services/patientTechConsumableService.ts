import {
  CHARGE_DISPLAY_GROUP_LABELS, chargeDisplayGroup, resolveBillItemReceivedFen,
  type ChargeDisplayGroup,
} from '@/domain/chargePricing';
import type { Receivable } from '@/domain/types';

/** 展示顺序固定为技术费、耗材费、其他、待确认，保证单次与全部视图的排序一致。 */
export const PATIENT_CHARGE_GROUP_ORDER: ChargeDisplayGroup[] = ['TECH', 'CONSUMABLE', 'OTHER', 'UNCONFIRMED'];

export interface PatientTechConsumableItem {
  billId: string;
  billNo: string;
  issuedAt: string;
  encounterId?: string;
  dentistId: string;
  group: ChargeDisplayGroup;
  groupLabel: string;
  name: string;
  code?: string;
  category: string;
  tooth?: string;
  quantity: number;
  unitPriceFen: number;
  originalFen: number;
  amountFen: number;
  receivedFen: number;
  outstandingFen: number;
}

export interface PatientTechConsumableGroupSummary {
  group: ChargeDisplayGroup;
  label: string;
  originalFen: number;
  amountFen: number;
  receivedFen: number;
  outstandingFen: number;
  quantity: number;
  itemCount: number;
  /** 折后应收占当前范围合计的比例，0~1；合计为 0 时为 0。 */
  share: number;
}

export interface PatientTechConsumableBillSummary {
  billId: string;
  billNo: string;
  encounterId?: string;
  issuedAt: string;
  dentistId: string;
  status: Receivable['status'];
  amountFen: number;
  receivedFen: number;
  outstandingFen: number;
  quantity: number;
  itemCount: number;
  groups: Record<ChargeDisplayGroup, { amountFen: number; receivedFen: number; outstandingFen: number; quantity: number; itemCount: number }>;
  items: PatientTechConsumableItem[];
}

export interface PatientTechConsumableTotals {
  billCount: number;
  itemCount: number;
  originalFen: number;
  amountFen: number;
  receivedFen: number;
  outstandingFen: number;
  quantity: number;
}

export interface PatientTechConsumableBreakdown {
  bills: PatientTechConsumableBillSummary[];
  items: PatientTechConsumableItem[];
  groups: PatientTechConsumableGroupSummary[];
  totals: PatientTechConsumableTotals;
}

export interface PatientTechConsumableScope {
  bill?: PatientTechConsumableBillSummary;
  groups: PatientTechConsumableGroupSummary[];
  items: PatientTechConsumableItem[];
  totals: PatientTechConsumableTotals;
}

function emptyGroupAmounts() {
  return { amountFen: 0, receivedFen: 0, outstandingFen: 0, quantity: 0, itemCount: 0 };
}

function sortItems(items: PatientTechConsumableItem[]): PatientTechConsumableItem[] {
  return [...items].sort((left, right) => {
    const groupDiff = PATIENT_CHARGE_GROUP_ORDER.indexOf(left.group) - PATIENT_CHARGE_GROUP_ORDER.indexOf(right.group);
    if (groupDiff !== 0) return groupDiff;
    if (right.amountFen !== left.amountFen) return right.amountFen - left.amountFen;
    return left.name.localeCompare(right.name, 'zh-CN');
  });
}

function summarizeItems(items: PatientTechConsumableItem[]): { groups: PatientTechConsumableGroupSummary[]; totals: PatientTechConsumableTotals } {
  const totals: PatientTechConsumableTotals = {
    billCount: 0, itemCount: 0, originalFen: 0, amountFen: 0, receivedFen: 0, outstandingFen: 0, quantity: 0,
  };
  const groupMap = new Map<ChargeDisplayGroup, PatientTechConsumableGroupSummary>(
    PATIENT_CHARGE_GROUP_ORDER.map((group) => [group, {
      group,
      label: CHARGE_DISPLAY_GROUP_LABELS[group],
      originalFen: 0, amountFen: 0, receivedFen: 0, outstandingFen: 0, quantity: 0, itemCount: 0, share: 0,
    }]),
  );
  const billIds = new Set<string>();
  for (const item of items) {
    billIds.add(item.billId);
    const row = groupMap.get(item.group)!;
    row.originalFen += item.originalFen;
    row.amountFen += item.amountFen;
    row.receivedFen += item.receivedFen;
    row.outstandingFen += item.outstandingFen;
    row.quantity += item.quantity;
    row.itemCount += 1;

    totals.originalFen += item.originalFen;
    totals.amountFen += item.amountFen;
    totals.receivedFen += item.receivedFen;
    totals.outstandingFen += item.outstandingFen;
    totals.quantity += item.quantity;
    totals.itemCount += 1;
  }
  totals.billCount = billIds.size;
  const groups = PATIENT_CHARGE_GROUP_ORDER.map((group) => {
    const row = groupMap.get(group)!;
    return { ...row, share: totals.amountFen > 0 ? row.amountFen / totals.amountFen : 0 };
  });
  return { groups, totals };
}

/**
 * 患者技耗收费统计：只纳入未删除、未作废的应收单；
 * 按开单时保存的收费项目性质归入技术费 / 耗材费 / 其他 / 待确认，金额为折后应收。
 * 已收优先取明细核销额，旧账单缺少逐行核销时按应收比例分摊账单级累计核销。
 */
export function buildPatientTechConsumableBreakdown(bills: Receivable[]): PatientTechConsumableBreakdown {
  const validBills = bills.filter((bill) => bill && !bill.deletedAt && bill.status !== 'VOID');
  const builtBills: PatientTechConsumableBillSummary[] = validBills.map((bill) => {
    const legacyReceived = resolveBillItemReceivedFen(bill.items, bill.receivedFen, bill.totalFen);
    const items: PatientTechConsumableItem[] = bill.items.map((item, index) => {
      const group = chargeDisplayGroup(item.kind);
      const originalFen = Math.max(0, Math.round((item.unitPriceFen ?? 0) * (item.quantity ?? 1)));
      const amountFen = Math.max(0, Math.round(item.amountFen ?? 0));
      const receivedFen = Math.min(amountFen, Math.max(0, Math.round(item.receivedFen ?? legacyReceived[index] ?? 0)));
      return {
        billId: bill.id,
        billNo: bill.billNo,
        issuedAt: bill.issuedAt,
        encounterId: bill.encounterId,
        dentistId: bill.dentistId,
        group,
        groupLabel: CHARGE_DISPLAY_GROUP_LABELS[group],
        name: item.name || '未命名项目',
        code: item.code,
        category: item.category || '未分类',
        tooth: item.tooth,
        quantity: Math.max(0, item.quantity ?? 0),
        unitPriceFen: Math.max(0, Math.round(item.unitPriceFen ?? 0)),
        originalFen,
        amountFen,
        receivedFen,
        outstandingFen: Math.max(0, amountFen - receivedFen),
      };
    });
    const sortedItems = sortItems(items);
    const groups = Object.fromEntries(PATIENT_CHARGE_GROUP_ORDER.map((group) => [group, emptyGroupAmounts()])) as PatientTechConsumableBillSummary['groups'];
    for (const item of sortedItems) {
      const bucket = groups[item.group];
      bucket.amountFen += item.amountFen;
      bucket.receivedFen += item.receivedFen;
      bucket.outstandingFen += item.outstandingFen;
      bucket.quantity += item.quantity;
      bucket.itemCount += 1;
    }
    return {
      billId: bill.id,
      billNo: bill.billNo,
      encounterId: bill.encounterId,
      issuedAt: bill.issuedAt,
      dentistId: bill.dentistId,
      status: bill.status,
      amountFen: sortedItems.reduce((sum, item) => sum + item.amountFen, 0),
      receivedFen: sortedItems.reduce((sum, item) => sum + item.receivedFen, 0),
      outstandingFen: sortedItems.reduce((sum, item) => sum + item.outstandingFen, 0),
      quantity: sortedItems.reduce((sum, item) => sum + item.quantity, 0),
      itemCount: sortedItems.length,
      groups,
      items: sortedItems,
    };
  });

  builtBills.sort((left, right) => {
    const dateDiff = right.issuedAt.localeCompare(left.issuedAt);
    return dateDiff !== 0 ? dateDiff : right.billId.localeCompare(left.billId);
  });
  const allItems = sortItems(builtBills.flatMap((bill) => bill.items));
  const { groups, totals } = summarizeItems(allItems);
  return { bills: builtBills, items: allItems, groups, totals };
}

/** 按单次收费单或全部收费单生成同结构的统计范围；找不到单据时回退为全部。 */
export function scopePatientTechConsumable(
  breakdown: PatientTechConsumableBreakdown,
  billId?: string | null,
): PatientTechConsumableScope {
  if (!billId) return { groups: breakdown.groups, items: breakdown.items, totals: breakdown.totals };
  const bill = breakdown.bills.find((item) => item.billId === billId);
  if (!bill) return { groups: breakdown.groups, items: breakdown.items, totals: breakdown.totals };
  const { groups, totals } = summarizeItems(bill.items);
  return { bill, groups, items: bill.items, totals };
}
