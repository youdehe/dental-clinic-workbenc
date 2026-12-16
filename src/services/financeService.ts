import { db } from '@/data/db';
import type {
  FinanceCategory,
  FinancePaymentMethod,
  FinanceTransaction,
  FinanceTransactionType,
} from '@/domain/types';
import { nowIso, todayLocal } from './id';
import { recordAudit } from './audit';
import { baseFields, BusinessError, queueUpsert, requireActor } from './repository';

export interface FinanceTransactionInput {
  id?: string;
  type: FinanceTransactionType;
  category: FinanceCategory;
  amountFen: number;
  occurredAt: string;
  paymentMethod: FinancePaymentMethod;
  summary: string;
  counterparty?: string;
  patientId?: string;
  referenceNo?: string;
  note?: string;
  paymentMethodLabel?: string;
  receivableId?: string;
  cashEffect?: boolean;
  settlementId?: string;
  membershipId?: string;
  receipts?: FinanceTransaction['receipts'];
}

export const FINANCE_TYPE_LABELS: Record<FinanceTransactionType, string> = {
  INCOME: '收入',
  EXPENSE: '支出',
};

export const FINANCE_PAYMENT_LABELS: Record<FinancePaymentMethod, string> = {
  CASH: '现金',
  WECHAT: '微信',
  ALIPAY: '支付宝',
  BANK_CARD: '银行卡',
  BANK_TRANSFER: '银行转账',
  OTHER: '其他方式',
};

export const FINANCE_CATEGORIES: Record<FinanceTransactionType, Array<{ value: FinanceCategory; label: string }>> = {
  INCOME: [
    { value: 'TREATMENT', label: '治疗 / 修复收入' },
    { value: 'EXAM', label: '检查 / 影像收入' },
    { value: 'HYGIENE', label: '洁牙 / 牙周收入' },
    { value: 'MEDICINE', label: '药品 / 耗材销售收入' },
    { value: 'MEMBERSHIP_FEE', label: '会员卡费' },
    { value: 'MEMBERSHIP_RECHARGE', label: '会员储值充值' },
    { value: 'OTHER_INCOME', label: '其他收入' },
  ],
  EXPENSE: [
    { value: 'REFUND', label: '患者退款' },
    { value: 'LAB', label: '技工加工费' },
    { value: 'MATERIAL', label: '耗材 / 药品采购' },
    { value: 'SALARY', label: '人员薪酬' },
    { value: 'RENT', label: '房租 / 物业' },
    { value: 'UTILITIES', label: '水电 / 网络' },
    { value: 'MARKETING', label: '市场推广' },
    { value: 'EQUIPMENT', label: '设备 / 维修' },
    { value: 'OTHER_EXPENSE', label: '其他支出' },
  ],
};

export const FINANCE_CATEGORY_LABELS = Object.fromEntries(
  Object.values(FINANCE_CATEGORIES).flatMap((items) => items.map((item) => [item.value, item.label])),
) as Record<FinanceCategory, string>;

export function categoryLabel(category: FinanceCategory) {
  return FINANCE_CATEGORY_LABELS[category] ?? category;
}

/** 将用户输入的元转换为整数分；只接受最多两位小数，不使用浮点金额直接累加。 */
export function parseAmountToFen(input: string): number | null {
  const value = input.trim();
  if (!/^\d+(?:\.\d{1,2})?$/.test(value)) return null;
  const [yuan, decimal = ''] = value.split('.');
  const fen = Number(yuan) * 100 + Number(decimal.padEnd(2, '0') || 0);
  if (!Number.isSafeInteger(fen) || fen <= 0 || fen > 10_000_000_000) return null;
  return fen;
}

export function formatMoneyFen(fen: number, withSymbol = false): string {
  const amount = new Intl.NumberFormat('zh-CN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(Math.trunc(fen) / 100);
  return `${withSymbol ? '¥' : ''}${amount}`;
}

export function toAmountInput(fen: number): string {
  return (fen / 100).toFixed(2);
}

function optional(value?: string) {
  const trimmed = value?.trim();
  return trimmed || undefined;
}

function assertDate(value: string) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) throw new BusinessError('FINANCE_DATE_INVALID', '请选择有效的收付款日期。');
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(year, month - 1, day, 12);
  if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day) {
    throw new BusinessError('FINANCE_DATE_INVALID', '请选择有效的收付款日期。');
  }
  if (value > todayLocal()) {
    throw new BusinessError('FINANCE_DATE_FUTURE', '实际收付款日期不能晚于今天；未来计划请另做应收或付款计划。');
  }
}

async function nextTransactionNo() {
  const prefix = `FIN-${todayLocal().replaceAll('-', '')}-`;
  const records = await db.financeTransactions.filter((item) => item.transactionNo.startsWith(prefix)).toArray();
  const sequence = records.reduce((max, item) => {
    const value = Number(item.transactionNo.slice(prefix.length));
    return Number.isInteger(value) ? Math.max(max, value) : max;
  }, 0) + 1;
  return `${prefix}${String(sequence).padStart(3, '0')}`;
}

export async function saveFinanceTransaction(input: FinanceTransactionInput, actorId: string): Promise<FinanceTransaction> {
  await requireActor(actorId);
  const summary = input.summary.trim();
  if (!summary) throw new BusinessError('FINANCE_SUMMARY_REQUIRED', '请填写收支事项或摘要。');
  if (!Number.isSafeInteger(input.amountFen) || input.amountFen <= 0 || input.amountFen > 10_000_000_000) {
    throw new BusinessError('FINANCE_AMOUNT_INVALID', '金额需为大于 0、最多两位小数的有效数值。');
  }
  assertDate(input.occurredAt);
  if (!FINANCE_CATEGORIES[input.type].some((item) => item.value === input.category)) {
    throw new BusinessError('FINANCE_CATEGORY_MISMATCH', '收支分类与收入/支出类型不匹配。');
  }
  if (input.patientId && !(await db.patients.get(input.patientId))) {
    throw new BusinessError('PATIENT_NOT_FOUND', '关联患者不存在。');
  }

  return db.transaction('rw', [db.financeTransactions, db.patients, db.outbox, db.auditEvents], async () => {
    const timestamp = nowIso();
    const before = input.id ? await db.financeTransactions.get(input.id) : undefined;
    if (input.id && !before) throw new BusinessError('FINANCE_NOT_FOUND', '财务流水不存在。');
    if (before?.status === 'VOID') {
      throw new BusinessError('FINANCE_VOIDED', '已作废流水不能编辑；请重新登记一笔正确流水。');
    }
    const fields = {
      type: input.type,
      category: input.category,
      amountFen: input.amountFen,
      occurredAt: input.occurredAt,
      paymentMethod: input.paymentMethod,
      summary,
      counterparty: optional(input.counterparty),
      patientId: optional(input.patientId),
      referenceNo: optional(input.referenceNo),
      note: optional(input.note),
      paymentMethodLabel: optional(input.paymentMethodLabel),
      receivableId: optional(input.receivableId),
      cashEffect: input.cashEffect ?? true,
      settlementId: optional(input.settlementId),
      membershipId: optional(input.membershipId),
      receipts: input.receipts ?? before?.receipts ?? [],
    };
    const saved: FinanceTransaction = before ? {
      ...before,
      ...fields,
      updatedAt: timestamp,
      syncVersion: before.syncVersion + 1,
    } : {
      ...baseFields(),
      ...fields,
      transactionNo: await nextTransactionNo(),
      status: 'ACTIVE',
      recordedBy: actorId,
    };
    await db.financeTransactions.put(saved);
    await queueUpsert('FinanceTransaction', saved);
    await recordAudit({
      actorId,
      action: before ? 'UPDATE' : 'CREATE',
      entityType: 'FinanceTransaction',
      entityId: saved.id,
      summary: `${before ? '编辑' : '登记'}财务流水 ${saved.transactionNo}：${FINANCE_TYPE_LABELS[saved.type]} ${formatMoneyFen(saved.amountFen)} 元`,
      before,
      after: saved,
    });
    return saved;
  });
}

export async function voidFinanceTransaction(id: string, actorId: string, reason: string): Promise<FinanceTransaction> {
  await requireActor(actorId);
  const voidReason = reason.trim();
  if (!voidReason) throw new BusinessError('VOID_REASON_REQUIRED', '请填写作废原因。');
  return db.transaction('rw', [db.financeTransactions, db.outbox, db.auditEvents], async () => {
    const before = await db.financeTransactions.get(id);
    if (!before) throw new BusinessError('FINANCE_NOT_FOUND', '财务流水不存在。');
    if (before.status === 'VOID') throw new BusinessError('FINANCE_ALREADY_VOID', '该流水已经作废，不能重复操作。');
    const timestamp = nowIso();
    const updated: FinanceTransaction = {
      ...before,
      status: 'VOID',
      voidedAt: timestamp,
      voidedBy: actorId,
      voidReason,
      updatedAt: timestamp,
      syncVersion: before.syncVersion + 1,
    };
    await db.financeTransactions.put(updated);
    await queueUpsert('FinanceTransaction', updated);
    await recordAudit({
      actorId,
      action: 'VOID',
      entityType: 'FinanceTransaction',
      entityId: id,
      summary: `作废财务流水 ${before.transactionNo}：${voidReason}`,
      before,
      after: updated,
    });
    return updated;
  });
}
