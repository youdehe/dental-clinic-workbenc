import type {
  Consultation, FinanceTransaction, Patient, Receivable, ReceivableItem, User, UserRole,
} from '@/domain/types';
import { categoryLabel } from './financeService';
import { allocateIntegerAmounts } from './checkoutService';

export type PerformanceTeam = 'doctors' | 'consultants' | 'assistants' | 'nurses' | 'personal';
export type PerformanceBasis = 'bills' | 'categories';

export interface FinancePerformanceInput {
  users: User[];
  patients: Patient[];
  receivables: Receivable[];
  transactions: FinanceTransaction[];
  consultations: Consultation[];
}

export interface FinancePerformanceRow {
  userId: string;
  userName: string;
  role: UserRole | 'UNASSIGNED' | 'CATEGORY';
  title: string;
  receivableFen: number;
  discountFen: number;
  receivedFen: number;
  outstandingFen: number;
  detailCount: number;
}

export interface PerformanceDetailRow {
  id: string;
  transactionId: string;
  occurredAt: string;
  patientId?: string;
  patientName: string;
  chartNo: string;
  patientPhone?: string;
  chargeType: string;
  transactionNo: string;
  doctorId: string;
  doctorName: string;
  consultantId?: string;
  nurseIds: string[];
  itemName: string;
  category: string;
  amountFen: number;
}

export interface FinancePerformanceResult {
  rows: Record<Exclude<PerformanceTeam, 'personal'>, FinancePerformanceRow[]>;
  employees: FinancePerformanceRow[];
  categories: FinancePerformanceRow[];
  details: PerformanceDetailRow[];
  unassigned: FinancePerformanceRow;
}

const UNASSIGNED_ID = '__unassigned__';
const inRange = (date: string | undefined, from: string, to: string) => !!date && date.slice(0, 10) >= from && date.slice(0, 10) <= to;
const active = (entity: { deletedAt?: string | null }) => !entity.deletedAt;

function emptyRow(userId: string, users: Map<string, User>): FinancePerformanceRow {
  const user = users.get(userId);
  return {
    userId,
    userName: user?.name ?? '未归属',
    role: user?.role ?? 'UNASSIGNED',
    title: user?.title ?? '缺少医生、护士或咨询归属',
    receivableFen: 0,
    discountFen: 0,
    receivedFen: 0,
    outstandingFen: 0,
    detailCount: 0,
  };
}

export function isNursePerformanceUser(user: User) {
  return user.role === 'ASSISTANT' && /护士|护理/.test(user.title || '');
}

export function isConsultantPerformanceUser(user: User) {
  return /咨询/.test(user.title || '');
}

function allocatedItemAmounts(items: ReceivableItem[], amountFen: number): number[] {
  const sign = amountFen < 0 ? -1 : 1;
  const absolute = Math.abs(amountFen);
  const weights = items.map((item) => Math.max(0, item.amountFen));
  const allocated = weights.some((value) => value > 0)
    ? allocateIntegerAmounts(weights, absolute)
    : allocateIntegerAmounts(items.map(() => 1), absolute);
  return allocated.map((value) => value * sign);
}

function addAmount(row: FinancePerformanceRow, field: 'receivedFen' | 'detailCount', amount: number) {
  row[field] += amount;
}

/**
 * 应收/减免/欠费按开单日期；实收按有效流水的实际收付款日期。
 * 收款按项目应收权重分摊，退款为负数；缺少关联账单时不虚构医生、患者或项目。
 */
export function buildFinancePerformance(
  input: FinancePerformanceInput,
  from: string,
  to: string,
  basis: PerformanceBasis = 'bills',
): FinancePerformanceResult {
  const users = new Map(input.users.filter(active).map((user) => [user.id, user]));
  const patients = new Map(input.patients.map((patient) => [patient.id, patient]));
  const bills = new Map(input.receivables.filter((bill) => active(bill) && bill.status !== 'VOID').map((bill) => [bill.id, bill]));
  const rows = new Map<string, FinancePerformanceRow>();
  const rowOf = (userId: string) => {
    if (!rows.has(userId)) rows.set(userId, emptyRow(userId, users));
    return rows.get(userId)!;
  };
  users.forEach((_user, userId) => rowOf(userId));
  const categoryRows = new Map<string, FinancePerformanceRow>();
  const categoryRowOf = (category: string) => {
    const id = category || '未分类';
    if (!categoryRows.has(id)) {
      categoryRows.set(id, { ...emptyRow(id, users), userName: id, role: 'CATEGORY', title: '收费项目分类' });
    }
    return categoryRows.get(id)!;
  };
  const unassigned = emptyRow(UNASSIGNED_ID, users);
  const details: PerformanceDetailRow[] = [];

  const consultationsByPatient = new Map<string, Consultation[]>();
  input.consultations.filter((item) => active(item) && item.consultantId).forEach((item) => {
    const list = consultationsByPatient.get(item.patientId) ?? [];
    list.push(item);
    consultationsByPatient.set(item.patientId, list);
  });
  const latestConsultant = (patientId: string | undefined, date: string) => {
    if (!patientId) return undefined;
    return (consultationsByPatient.get(patientId) ?? [])
      .filter((item) => item.visitedAt.slice(0, 10) <= date.slice(0, 10))
      .sort((a, b) => b.visitedAt.localeCompare(a.visitedAt))[0]?.consultantId;
  };

  for (const bill of bills.values()) {
    if (!inRange(bill.issuedAt, from, to)) continue;
    const total = Math.max(0, bill.totalFen);
    const received = Math.max(0, bill.receivedFen);
    const discount = Math.max(0, bill.discountFen ?? (bill.originalFen !== undefined ? bill.originalFen - total : 0));
    const outstanding = Math.max(0, total - received);
    const targets = new Map<string, { receivableFen: number; outstandingFen: number }>();
    bill.items.forEach((item) => {
      const targetId = basis === 'bills' ? (item.dentistId || bill.dentistId) : (item.category || '未分类');
      const current = targets.get(targetId) ?? { receivableFen: 0, outstandingFen: 0 };
      current.receivableFen += Math.max(0, item.amountFen);
      current.outstandingFen += Math.max(0, item.amountFen - (item.receivedFen ?? 0));
      targets.set(targetId, current);
    });
    const itemTotal = [...targets.values()].reduce((sum, item) => sum + item.receivableFen, 0);
    if (itemTotal !== total) {
      const fallbackId = basis === 'bills' ? bill.dentistId : (bill.items[0]?.category || '未分类');
      const current = targets.get(fallbackId) ?? { receivableFen: 0, outstandingFen: 0 };
      current.receivableFen += total - itemTotal;
      targets.set(fallbackId, current);
    }
    if (!targets.size) {
      targets.set(basis === 'bills' ? bill.dentistId : '未分类', { receivableFen: total, outstandingFen: outstanding });
    }
    if (basis === 'bills') {
      // 分类始终按项目独立汇总，不能按医生分组后只取第一个项目分类。
      const categoryWeights = new Map<string, number>();
      bill.items.forEach((item) => {
        const category = item.category || '未分类';
        categoryWeights.set(category, (categoryWeights.get(category) ?? 0) + Math.max(0, item.amountFen));
      });
      const categoryIds = [...categoryWeights.keys()];
      const weights = categoryIds.map((id) => categoryWeights.get(id) ?? 0);
      const receivables = allocateIntegerAmounts(weights, total);
      const discounts = allocateIntegerAmounts(weights, discount);
      const outstandingValues = allocateIntegerAmounts(weights, outstanding);
      categoryIds.forEach((category, index) => {
        const categoryRow = categoryRowOf(category);
        categoryRow.receivableFen += receivables[index] ?? 0;
        categoryRow.discountFen += discounts[index] ?? 0;
        categoryRow.outstandingFen += outstandingValues[index] ?? 0;
      });
    }

    const targetIds = [...targets.keys()];
    const weights = targetIds.map((id) => targets.get(id)!.receivableFen);
    const discounts = allocateIntegerAmounts(weights, discount);
    const outstandingValues = allocateIntegerAmounts(weights, outstanding);
    targetIds.forEach((targetId, index) => {
      const target = targets.get(targetId)!;
      const receivable = target.receivableFen;
      const discount = discounts[index] ?? 0;
      const outstanding = basis === 'bills' && target.outstandingFen > 0
        ? Math.min(target.outstandingFen, outstandingValues[index])
        : outstandingValues[index] ?? 0;
      if (basis === 'categories') {
        const categoryRow = categoryRowOf(targetId);
        categoryRow.receivableFen += receivable;
        categoryRow.discountFen += discount;
        categoryRow.outstandingFen += outstanding;
        return;
      }
      const doctorRow = targetId && users.has(targetId) ? rowOf(targetId) : unassigned;
      doctorRow.receivableFen += receivable;
      doctorRow.discountFen += discount;
      doctorRow.outstandingFen += outstanding;

      // 同一笔项目金额分别进入护士/咨询自己的绩效口径，不做跨角色求和。
      const billItems = bill.items.filter((item) => (item.dentistId || bill.dentistId) === targetId);
      const itemWeights = billItems.map((item) => Math.max(0, item.amountFen));
      const itemReceivables = allocateIntegerAmounts(itemWeights, receivable);
      const itemDiscounts = allocateIntegerAmounts(itemWeights, discount);
      const itemOutstanding = allocateIntegerAmounts(itemWeights, outstanding);
      billItems.forEach((item, itemIndex) => {
        if (!item.nurseId || !users.has(item.nurseId)) return;
        const nurseRow = rowOf(item.nurseId);
        nurseRow.receivableFen += itemReceivables[itemIndex] ?? 0;
        nurseRow.discountFen += itemDiscounts[itemIndex] ?? 0;
        nurseRow.outstandingFen += itemOutstanding[itemIndex] ?? 0;
      });
      const consultantId = latestConsultant(bill.patientId, bill.issuedAt);
      if (consultantId && users.has(consultantId)) {
        const consultantRow = rowOf(consultantId);
        consultantRow.receivableFen += receivable;
        consultantRow.discountFen += discount;
        consultantRow.outstandingFen += outstanding;
      }
    });
  }

  for (const transaction of input.transactions) {
    if (transaction.status !== 'ACTIVE' || !active(transaction) || !inRange(transaction.occurredAt, from, to)) continue;
    // 充值是储值负债、卡费是会员收入，均非治疗项目实收；余额/积分对应的治疗流水仍参与绩效。
    if (transaction.type === 'INCOME' && (transaction.category === 'MEMBERSHIP_RECHARGE' || transaction.category === 'MEMBERSHIP_FEE')) continue;
    // 房租、工资、采购等运营支出不属于患者收退款，不进入绩效实收。
    if (transaction.type === 'EXPENSE' && transaction.category !== 'REFUND') continue;
    const signedAmount = transaction.category === 'REFUND' || transaction.type === 'EXPENSE'
      ? -Math.abs(transaction.amountFen)
      : transaction.amountFen;
    const bill = transaction.receivableId ? bills.get(transaction.receivableId) : undefined;
    const patient = transaction.patientId ? patients.get(transaction.patientId) : bill ? patients.get(bill.patientId) : undefined;
    const consultantId = latestConsultant(patient?.id, transaction.occurredAt);
    const fallbackItem: ReceivableItem = {
      name: transaction.summary || '未关联收费单',
      category: categoryLabel(transaction.category),
      quantity: 1,
      unitPriceFen: Math.abs(signedAmount),
      amountFen: Math.abs(signedAmount),
    };
    const items = bill?.items.length ? bill.items : [fallbackItem];
    const amounts = bill?.items.length ? allocatedItemAmounts(bill.items, signedAmount) : [signedAmount];
    const chargeType = transaction.category === 'REFUND' || transaction.type === 'EXPENSE'
      ? '退款 / 支出'
      : bill ? '收欠费' : categoryLabel(transaction.category);

    items.forEach((item, index) => {
      const amountFen = amounts[index] ?? 0;
      if (!amountFen) return;
      const itemDoctorId = item.dentistId || bill?.dentistId || '';
      const nurseIds = [...new Set([item.nurseId].filter((id): id is string => !!id))];
      const category = item.category || categoryLabel(transaction.category);
      details.push({
        id: `${transaction.id}-${item.id ?? index}`,
        transactionId: transaction.id,
        occurredAt: transaction.occurredAt,
        patientId: patient?.id,
        patientName: patient?.name ?? '未关联患者',
        chartNo: patient?.chartNo ?? '',
        patientPhone: patient?.phone,
        chargeType,
        transactionNo: transaction.transactionNo,
        doctorId: itemDoctorId,
        doctorName: users.get(itemDoctorId)?.name ?? '未归属医生',
        consultantId,
        nurseIds,
        itemName: item.name || transaction.summary || '收费项目',
        category,
        amountFen,
      });

      const doctorRow = itemDoctorId && users.has(itemDoctorId) ? rowOf(itemDoctorId) : unassigned;
      addAmount(doctorRow, 'receivedFen', amountFen);
      addAmount(doctorRow, 'detailCount', 1);
      const categoryRow = categoryRowOf(category);
      addAmount(categoryRow, 'receivedFen', amountFen);
      addAmount(categoryRow, 'detailCount', 1);
      if (consultantId && users.has(consultantId)) {
        const consultantRow = rowOf(consultantId);
        addAmount(consultantRow, 'receivedFen', amountFen);
        addAmount(consultantRow, 'detailCount', 1);
      }
      nurseIds.forEach((nurseId) => {
        if (!users.has(nurseId)) return;
        const nurseRow = rowOf(nurseId);
        addAmount(nurseRow, 'receivedFen', amountFen);
        addAmount(nurseRow, 'detailCount', 1);
      });
    });
  }

  const financeSort = (a: FinancePerformanceRow, b: FinancePerformanceRow) => b.receivedFen - a.receivedFen || b.receivableFen - a.receivableFen;
  const activeUsers = new Set(input.users.filter((user) => user.active !== false && active(user)).map((user) => user.id));
  const teamRows = (predicate: (user: User) => boolean) => [...rows.values()]
    .filter((row) => activeUsers.has(row.userId) && predicate(users.get(row.userId)!))
    .sort(financeSort);
  return {
    rows: {
      doctors: teamRows((user) => user.role === 'DENTIST'),
      consultants: teamRows(isConsultantPerformanceUser),
      assistants: teamRows((user) => user.role === 'ASSISTANT' && !isNursePerformanceUser(user)),
      nurses: teamRows(isNursePerformanceUser),
    },
    employees: teamRows(() => true),
    categories: [...categoryRows.values()].sort(financeSort),
    details: details.sort((a, b) => b.occurredAt.localeCompare(a.occurredAt) || b.transactionId.localeCompare(a.transactionId)),
    unassigned,
  };
}

export function filterPerformanceDetails(
  details: PerformanceDetailRow[],
  filters: {
    team?: PerformanceTeam;
    userId?: string;
    patientKeyword?: string;
    projectKeyword?: string;
    chargeType?: string;
    transactionNo?: string;
    doctorId?: string;
  },
) {
  const patientKeyword = filters.patientKeyword?.trim().toLowerCase();
  const projectKeyword = filters.projectKeyword?.trim().toLowerCase();
  const transactionNo = filters.transactionNo?.trim().toLowerCase();
  return details.filter((row) => {
    if (filters.userId && filters.team === 'doctors' && row.doctorId !== filters.userId) return false;
    if (filters.userId && filters.team === 'consultants' && row.consultantId !== filters.userId) return false;
    if (filters.userId && (filters.team === 'assistants' || filters.team === 'nurses' || filters.team === 'personal') && !row.nurseIds.includes(filters.userId) && row.doctorId !== filters.userId && row.consultantId !== filters.userId) return false;
    if (filters.doctorId && row.doctorId !== filters.doctorId) return false;
    if (patientKeyword && !`${row.patientName} ${row.chartNo} ${row.patientPhone ?? ''}`.toLowerCase().includes(patientKeyword)) return false;
    if (projectKeyword && !`${row.itemName} ${row.category}`.toLowerCase().includes(projectKeyword)) return false;
    if (filters.chargeType && filters.chargeType !== 'ALL' && row.chargeType !== filters.chargeType) return false;
    if (transactionNo && !row.transactionNo.toLowerCase().includes(transactionNo)) return false;
    return true;
  });
}

export type PerformanceAmountRow = Pick<FinancePerformanceRow, 'receivableFen' | 'discountFen' | 'receivedFen' | 'outstandingFen' | 'detailCount'>;

export function sumPerformanceRows(rows: PerformanceAmountRow[]) {
  return rows.reduce((totals, row) => ({
    receivableFen: totals.receivableFen + row.receivableFen,
    discountFen: totals.discountFen + row.discountFen,
    receivedFen: totals.receivedFen + row.receivedFen,
    outstandingFen: totals.outstandingFen + row.outstandingFen,
    detailCount: totals.detailCount + row.detailCount,
  }), { receivableFen: 0, discountFen: 0, receivedFen: 0, outstandingFen: 0, detailCount: 0 });
}
