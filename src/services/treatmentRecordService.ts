import type {
  Encounter, Receivable, ReceivableItem, User, VisitType,
} from '@/domain/types';
import { VISIT_TYPE_LABELS } from '@/domain/labels';
import { parseToothCodes } from '@/domain/toothHistory';
import { formatDate } from './id';

export type TreatmentRecordStatus = 'UNPRICED' | 'PENDING' | 'COMPLETED' | 'DEBT';
export type TreatmentStatusFilter = 'ALL' | TreatmentRecordStatus;

export interface TreatmentRecordLine {
  id: string;
  name: string;
  unit?: string;
  quantity: number;
  /** 开单时的目录单价；旧明细缺失时用折后金额 / 数量推算，仅用于展示。 */
  unitPriceFen?: number;
  amountFen?: number;
  dentistName?: string;
  source: 'RECEIVABLE' | 'CLINICAL';
  /** 原始牙位/区域文本；牙位盘只使用可明确识别的 FDI 牙位。 */
  tooth?: string;
  region?: string;
  toothCodes: string[];
  pricingOptionName?: string;
}

export interface TreatmentRecordGroup {
  encounter: Encounter;
  visitTypeLabel: string;
  visitedAtLabel: string;
  clinicalStatusLabel: string;
  status: TreatmentRecordStatus;
  statusLabel: string;
  statusTone: 'gray' | 'orange' | 'green' | 'red';
  lines: TreatmentRecordLine[];
  receivableIds: string[];
  outstandingFen?: number;
  totalFen?: number;
  hasClinicalText: boolean;
  hasDraft: boolean;
}

export const TREATMENT_STATUS_LABELS: Record<TreatmentRecordStatus, string> = {
  UNPRICED: '待划价', PENDING: '待收费', COMPLETED: '完结', DEBT: '欠费',
};

function activeBillsForEncounter(bills: Receivable[], encounterId: string) {
  return bills.filter((bill) => bill.encounterId === encounterId && !bill.deletedAt && bill.status !== 'VOID');
}

/** 收费明细的 tooth 是结构化字段，兼容逗号、空格、顿号等历史分隔符及乳牙编号。 */
function explicitToothCodes(value?: string): string[] {
  if (!value) return [];
  return [...new Set(value.split(/[,，、;；\s/]+/).map((code) => code.trim()).filter((code) => /^[1-8][1-8]$/.test(code)))];
}

function itemUnitPrice(item: ReceivableItem): number | undefined {
  if (Number.isFinite(item.unitPriceFen) && item.unitPriceFen >= 0) return item.unitPriceFen;
  if (Number.isFinite(item.amountFen) && item.quantity > 0) return Math.round(item.amountFen / item.quantity);
  return undefined;
}

function clinicalLines(encounter: Encounter, dentistName?: string): TreatmentRecordLine[] {
  const source = encounter.treatment?.trim() || encounter.diagnosis?.trim();
  if (!source) return [];
  return source.split(/\r?\n/).map((text) => text.trim()).filter(Boolean).map((text, index) => {
    const toothCodes = parseToothCodes(text);
    return {
      id: `clinical-${encounter.id}-${index}`,
      name: text,
      quantity: 1,
      dentistName,
      source: 'CLINICAL' as const,
      tooth: toothCodes.join(',') || undefined,
      toothCodes,
    };
  });
}

export function buildTreatmentRecordGroups(input: {
  encounters: Encounter[];
  receivables: Receivable[];
  users: User[];
}): TreatmentRecordGroup[] {
  const { encounters, receivables, users } = input;
  const userMap = new Map(users.map((user) => [user.id, user]));
  return encounters
    .filter((encounter) => !encounter.deletedAt && encounter.status !== 'CANCELLED')
    .map((encounter) => {
      const bills = activeBillsForEncounter(receivables, encounter.id);
      const lines: TreatmentRecordLine[] = bills.flatMap((bill) => bill.items.map((item, index) => {
        const tooth = item.tooth?.trim() || undefined;
        const region = item.region?.trim() || undefined;
        return {
          id: item.id ?? `${bill.id}-item-${index}`,
          name: item.pricingOptionName ? `${item.name}（${item.pricingOptionName}）` : item.name,
          unit: item.unit,
          quantity: Number.isFinite(item.quantity) && item.quantity > 0 ? item.quantity : 1,
          unitPriceFen: itemUnitPrice(item),
          amountFen: Number.isFinite(item.amountFen) ? item.amountFen : undefined,
          dentistName: userMap.get(item.dentistId ?? encounter.dentistId)?.name
            ?? userMap.get(encounter.dentistId)?.name,
          source: 'RECEIVABLE' as const,
          tooth,
          region,
          toothCodes: explicitToothCodes(tooth),
          pricingOptionName: item.pricingOptionName,
        };
      }));
      const hasReceivable = bills.length > 0;
      const totalFen = hasReceivable ? bills.reduce((sum, bill) => sum + Math.max(0, bill.totalFen), 0) : undefined;
      const receivedFen = bills.reduce((sum, bill) => sum + Math.max(0, bill.receivedFen), 0);
      const outstandingFen = hasReceivable
        ? bills.reduce((sum, bill) => sum + Math.max(0, bill.totalFen - bill.receivedFen), 0)
        : undefined;
      const hasClinicalText = !!(encounter.treatment?.trim() || encounter.diagnosis?.trim());
      if (!lines.length) lines.push(...clinicalLines(encounter, userMap.get(encounter.dentistId)?.name));
      const status: TreatmentRecordStatus = !hasReceivable
        ? 'UNPRICED'
        : outstandingFen === 0 ? 'COMPLETED' : receivedFen > 0 ? 'DEBT' : 'PENDING';
      const statusMeta: Record<TreatmentRecordStatus, { label: string; tone: TreatmentRecordGroup['statusTone'] }> = {
        UNPRICED: { label: '待划价', tone: 'gray' },
        PENDING: { label: '待收费', tone: 'orange' },
        COMPLETED: { label: '完结', tone: 'green' },
        DEBT: { label: '欠费', tone: 'red' },
      };
      return {
        encounter,
        visitTypeLabel: VISIT_TYPE_LABELS[encounter.visitType as VisitType] ?? '就诊',
        visitedAtLabel: formatDate(encounter.scheduledAt, true),
        clinicalStatusLabel: encounter.status === 'COMPLETED' ? '已完结' : encounter.status === 'IN_PROGRESS' ? '接诊中' : encounter.status === 'ARRIVED' ? '已到院' : '待就诊',
        status,
        statusLabel: statusMeta[status].label,
        statusTone: statusMeta[status].tone,
        lines,
        receivableIds: bills.map((bill) => bill.id),
        outstandingFen,
        totalFen,
        hasClinicalText,
        hasDraft: !!encounter.treatmentDraft,
      };
    })
    .filter((group) => group.lines.length > 0 || group.hasClinicalText)
    .sort((a, b) => b.encounter.scheduledAt.localeCompare(a.encounter.scheduledAt));
}

export function filterTreatmentRecordGroups(
  groups: TreatmentRecordGroup[],
  filter: TreatmentStatusFilter,
  from: string,
  to: string,
  keyword = '',
): TreatmentRecordGroup[] {
  const query = keyword.trim().toLowerCase();
  return groups.filter((group) => {
    if (filter !== 'ALL' && group.status !== filter) return false;
    const day = group.encounter.scheduledAt.slice(0, 10);
    if (from && day < from) return false;
    if (to && day > to) return false;
    if (query) {
      const clinicalText = `${group.encounter.treatment ?? ''}\n${group.encounter.diagnosis ?? ''}`.toLowerCase();
      const matched = group.lines.some((line) => line.name.toLowerCase().includes(query)) || clinicalText.includes(query);
      if (!matched) return false;
    }
    return true;
  });
}
