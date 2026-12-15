import type { ChargeItemKind, ChargePricingRole, MemberDiscountScope, ReceivableItem, TreatmentItem } from './types';

export type PricingOptionRole = ChargePricingRole;

export interface PricingOption {
  id?: string;
  sourceRow: number;
  parentSourceRow?: number;
  role: PricingOptionRole;
  name: string;
  code: string;
  priceFen: number;
  unit?: string;
  pricingNote?: string;
  addonText?: string;
  level1PriceFen?: number;
  reviewStatus?: TreatmentItem['reviewStatus'];
  active?: boolean;
}

export interface PurchaseCostLine {
  quantity: number;
  price: number;
  unitPriceFen: number;
  purchasePriceFen?: number;
  purchasePriceLoading?: boolean;
  priceError?: string;
}

/** 成本回包只修改对应数量的行；到达时若已退出自主价，售价必须同步为最新成本。 */
export function mergeLoadedPurchaseCost<T extends PurchaseCostLine>(
  line: T,
  requestQuantity: number,
  loaded: Pick<PurchaseCostLine, 'purchasePriceFen' | 'priceError'>,
  manual: boolean,
): T {
  if (line.quantity !== requestQuantity) return line;
  return {
    ...line,
    purchasePriceFen: loaded.purchasePriceFen,
    purchasePriceLoading: false,
    priceError: loaded.priceError,
    ...(!manual && loaded.purchasePriceFen !== undefined ? {
      unitPriceFen: loaded.purchasePriceFen,
      price: loaded.purchasePriceFen / 100,
    } : {}),
  };
}

export class PricingSelectionError extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = 'PricingSelectionError';
    this.code = code;
  }
}

export interface ResolvedPricing {
  unitPriceFen: number;
  name: string;
  code: string;
  pricingRole: PricingOptionRole;
  pricingOptionSourceRow?: number;
  pricingOptionSourceRows?: number[];
  pricingOptionName?: string;
}

/** 一行主项目可叠加多个加收，但减收/扩展是互斥的替代变体。 */
export function resolvePricingSelection(
  base: Pick<TreatmentItem, 'name' | 'code' | 'price' | 'pricingRole' | 'sourceRow' | 'reviewStatus'>,
  options: PricingOption[],
): ResolvedPricing {
  if (base.reviewStatus === 'PRICE_PENDING' || !Number.isFinite(base.price) || base.price < 0) {
    throw new PricingSelectionError('PRICE_PENDING', `项目「${base.name}」尚未定价，请先在收费项目中补价。`);
  }
  if (base.pricingRole && base.pricingRole !== 'BASE') {
    throw new PricingSelectionError('CHILD_ITEM_REQUIRES_PARENT', `「${base.name}」是计价子项，必须随所属主项目选择，不能单独收费。`);
  }
  if (!options.length) {
    return { unitPriceFen: Math.round(base.price * 100), name: base.name, code: base.code, pricingRole: 'BASE' };
  }
  options.forEach((option) => validatePricingOption(base, option));
  const uniqueOptions = options.filter((option, index) => {
    const identity = option.id ?? `row-${option.sourceRow}`;
    return options.findIndex((candidate) => (candidate.id ?? `row-${candidate.sourceRow}`) === identity) === index;
  });
  if (uniqueOptions.length !== options.length) {
    throw new PricingSelectionError('DUPLICATE_PRICING_OPTION', `「${base.name}」的同一计价选项不能重复选择。`);
  }
  const replacements = options.filter((option) => option.role === 'REDUCTION' || option.role === 'EXTENSION');
  if (replacements.length > 1 || replacements.length && options.some((option) => option.role === 'SURCHARGE')) {
    throw new PricingSelectionError('CONFLICTING_PRICING_OPTIONS', `「${base.name}」的减收/扩展变体互斥，且不能与加收同时选择。`);
  }
  const basePriceFen = Math.round(base.price * 100);
  if (replacements.length === 1) return resolvePricingOption(base, replacements[0], basePriceFen);
  const surcharges = options.filter((option) => option.role === 'SURCHARGE');
  const first = resolvePricingOption(base, surcharges[0], basePriceFen);
  const extra = surcharges.slice(1).reduce((sum, option) => sum + option.priceFen, 0);
  const names = surcharges.map((option) => option.name.split('-').slice(1).join('-').replace(/（加收）$/, ''));
  return {
    ...first,
    unitPriceFen: first.unitPriceFen + extra,
    pricingOptionSourceRow: surcharges[0].sourceRow,
    pricingOptionSourceRows: surcharges.map((option) => option.sourceRow),
    pricingOptionName: names.join('、'),
  };
}

function toFen(price: number | undefined): number | undefined {
  if (typeof price !== 'number' || !Number.isFinite(price) || price <= 0) return undefined;
  return Math.round(price * 100);
}

export function isPriceBookItemPriced(item: Pick<TreatmentItem, 'reviewStatus' | 'price'>): boolean {
  return item.reviewStatus !== 'PRICE_PENDING' && Number.isFinite(item.price) && item.price >= 0;
}

/** 子项价格均来自该来源行的机构等级价；减收行保存的是变体最终总价。 */
/** 子项只能挂在同一 Excel 来源父项目下；旧门诊项目没有来源关系时不接受官方选项。 */
export function validatePricingOption(
  base: Pick<TreatmentItem, 'name' | 'code' | 'price' | 'pricingRole' | 'sourceRow' | 'reviewStatus'>,
  option: PricingOption,
): void {
  if (!base.sourceRow || base.pricingRole !== 'BASE') {
    throw new PricingSelectionError('INVALID_PARENT_OPTION', `「${base.name}」不是可选择计价子项的主项目。`);
  }
  if (option.role === 'BASE' || option.parentSourceRow !== base.sourceRow) {
    throw new PricingSelectionError('INVALID_PARENT_OPTION', `计价选项「${option.name}」不属于「${base.name}」。`);
  }
  if (option.active === false || option.reviewStatus === 'PRICE_PENDING'
    || !Number.isFinite(option.priceFen) || option.priceFen <= 0) {
    throw new PricingSelectionError('PRICING_OPTION_UNAVAILABLE', `计价选项「${option.name}」已停用或尚未定价。`);
  }
}

export function resolvePricingOption(
  base: Pick<TreatmentItem, 'name' | 'code' | 'price' | 'pricingRole' | 'sourceRow' | 'reviewStatus'>,
  option: PricingOption,
  basePriceFen?: number,
): ResolvedPricing {
  validatePricingOption(base, option);
  if (option.role === 'BASE') {
    return { unitPriceFen: option.priceFen, name: base.name, code: option.code, pricingRole: 'BASE' };
  }
  if (option.role === 'EXTENSION') {
    return {
      unitPriceFen: option.priceFen,
      name: option.name,
      code: option.code,
      pricingRole: 'EXTENSION',
      pricingOptionSourceRow: option.sourceRow,
      pricingOptionName: option.name,
    };
  }
  if (option.role === 'REDUCTION') {
    return {
      unitPriceFen: option.priceFen,
      name: base.name,
      code: option.code,
      pricingRole: 'REDUCTION',
      pricingOptionSourceRow: option.sourceRow,
      pricingOptionName: option.name,
    };
  }
  const parentPrice = basePriceFen ?? toFen(base.price);
  if (parentPrice === undefined) throw new Error('主项目尚未定价，不能计算加收金额。');
  return {
    unitPriceFen: parentPrice + option.priceFen,
    name: base.name,
    code: base.code,
    pricingRole: 'SURCHARGE',
    pricingOptionSourceRow: option.sourceRow,
    pricingOptionName: option.name,
  };
}

export interface DiscountLine {
  quantity: number;
  unitPriceFen: number;
  discountPercent?: number;
  allowItemDiscount?: boolean;
  allowOrderDiscount?: boolean;
  allowMembershipDiscount?: boolean;
  treatmentItemId?: string;
  code?: string;
  category?: string;
  /** 收费分类稳定ID；旧会员范围保存名称，因此两种标识都参与匹配。 */
  categoryId?: string;
}

export interface PackageDiscountOptions {
  percent: number;
  scope?: MemberDiscountScope;
  thresholdFen?: number;
}

export function discountScopeMatches(
  scope: MemberDiscountScope | undefined,
  line: Pick<DiscountLine, 'treatmentItemId' | 'code' | 'category' | 'categoryId'>,
): boolean {
  if (!scope || scope.mode === 'ALL') return true;
  if (scope.mode === 'CATEGORIES') return !!scope.categories?.some((category) => category === line.categoryId || category === line.category);
  if (line.treatmentItemId) return !!scope.treatmentItemIds?.includes(line.treatmentItemId);
  if (line.code) return !!scope.items?.some((item) => item.code && item.code === line.code);
  return false;
}

export interface DiscountResult {
  originalFen: number;
  afterItemFen: number;
  afterOrderFen: number;
  totalFen: number;
  itemAmountsFen: number[];
  itemDiscountFen: number;
  orderDiscountFen: number;
  membershipDiscountFen: number;
  packageDiscountFen?: number;
  packageThresholdMet?: boolean;
  packageEligibleBaseFen?: number;
}

export function clampPercent(value: number | undefined): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 100;
  return Math.min(100, Math.max(0, value));
}

/** 最大余数法：只在符合当前折扣资格的行之间分摊，不产生负金额或越界优惠。 */
export function allocateDiscount(
  amounts: number[],
  percent: number,
  eligible: boolean[],
): number[] {
  const safe = amounts.map((amount) => Math.max(0, Math.round(amount)));
  const p = clampPercent(percent);
  if (p === 100) return safe;
  const eligibleIndexes = safe.map((_, index) => index).filter((index) => eligible[index] && safe[index] > 0);
  if (!eligibleIndexes.length || p === 100) return safe;
  const eligibleTotal = eligibleIndexes.reduce((sum, index) => sum + safe[index], 0);
  const target = Math.round(eligibleTotal * p / 100);
  const reduction = eligibleTotal - target;
  const weights = eligibleIndexes.map((index) => safe[index]);
  const allocatedReduction = allocateByWeights(weights, reduction);
  const next = [...safe];
  eligibleIndexes.forEach((index, position) => {
    next[index] = safe[index] - allocatedReduction[position];
  });
  return next;
}

function allocateByWeights(weights: number[], total: number): number[] {
  const safeTotal = Math.max(0, Math.round(total));
  if (!weights.length) return [];
  const sum = weights.reduce((a, b) => a + Math.max(0, Math.round(b)), 0);
  if (sum <= 0 || safeTotal <= 0) return weights.map(() => 0);
  const raw = weights.map((weight) => Math.max(0, weight) * safeTotal / sum);
  const result = raw.map(Math.floor);
  let remainder = safeTotal - result.reduce((a, b) => a + b, 0);
  const order = raw.map((value, index) => ({ index, fraction: value - Math.floor(value) }))
    .sort((a, b) => b.fraction - a.fraction || a.index - b.index);
  for (let cursor = 0; remainder > 0; cursor += 1, remainder -= 1) {
    result[order[cursor % order.length].index] += 1;
  }
  return result;
}

/** 单项、整单、会员三阶段统一计算；缺省授权按旧版兼容为允许。 */
export function calculateDiscounts(
  lines: DiscountLine[],
  wholeDiscountPercent = 100,
  membershipDiscountPercent = 100,
  packageOptions?: PackageDiscountOptions,
): DiscountResult {
  const original = lines.map((line) => (
    Math.max(0, Math.round(line.unitPriceFen)) * Math.max(1, Math.round(line.quantity))
  ));
  const afterItem = original.map((amount, index) => {
    const allowed = lines[index].allowItemDiscount !== false;
    const percent = allowed ? clampPercent(lines[index].discountPercent) : 100;
    return Math.round(amount * percent / 100);
  });
  const afterOrder = allocateDiscount(
    afterItem,
    wholeDiscountPercent,
    lines.map((line) => line.allowOrderDiscount !== false),
  );
  const memberFinal = allocateDiscount(
    afterOrder,
    membershipDiscountPercent,
    lines.map((line) => line.allowMembershipDiscount !== false),
  );
  const packageEligible = lines.map((line) => line.allowMembershipDiscount !== false && discountScopeMatches(packageOptions?.scope, line));
  const packageEligibleBaseFen = memberFinal.reduce((sum, amount, index) => sum + (packageEligible[index] ? amount : 0), 0);
  const packageThresholdMet = !!packageOptions && packageEligibleBaseFen >= (packageOptions.thresholdFen ?? 0);
  const final = packageOptions && packageThresholdMet
    ? allocateDiscount(memberFinal, packageOptions.percent, packageEligible)
    : memberFinal;
  const sum = (values: number[]) => values.reduce((total, value) => total + value, 0);
  const originalFen = sum(original);
  const afterItemFen = sum(afterItem);
  const afterOrderFen = sum(afterOrder);
  const totalFen = sum(final);
  return {
    originalFen,
    afterItemFen,
    afterOrderFen,
    totalFen,
    itemAmountsFen: final,
    itemDiscountFen: originalFen - afterItemFen,
    orderDiscountFen: afterItemFen - afterOrderFen,
    membershipDiscountFen: afterOrderFen - sum(memberFinal),
    packageDiscountFen: sum(memberFinal) - totalFen,
    packageThresholdMet,
    packageEligibleBaseFen,
  };
}

/** 按权重分摊整数金额，最大余数法保证分项之和恰好等于总额。 */
export function allocateIntegerAmounts(weights: number[], total: number): number[] {
  const safeTotal = Math.max(0, Math.round(total));
  if (!weights.length) return [];
  const safeWeights = weights.map((weight) => Math.max(0, Math.round(weight)));
  const weightSum = safeWeights.reduce((sum, weight) => sum + weight, 0);
  if (weightSum <= 0 || safeTotal <= 0) return weights.map(() => 0);
  const raw = safeWeights.map((weight) => weight * safeTotal / weightSum);
  const result = raw.map((value) => Math.floor(value));
  let remainder = safeTotal - result.reduce((sum, value) => sum + value, 0);
  const order = raw.map((value, index) => ({ index, fraction: value - Math.floor(value) }))
    .sort((a, b) => b.fraction - a.fraction || a.index - b.index);
  for (let cursor = 0; remainder > 0; cursor += 1, remainder -= 1) {
    result[order[cursor % order.length].index] += 1;
  }
  return result;
}

export function discountSnapshots(line: DiscountLine): Pick<ReceivableItem,
  'itemDiscountAllowed' | 'orderDiscountAllowed' | 'membershipDiscountAllowed'> {
  return {
    itemDiscountAllowed: line.allowItemDiscount !== false,
    orderDiscountAllowed: line.allowOrderDiscount !== false,
    membershipDiscountAllowed: line.allowMembershipDiscount !== false,
  };
}

export const CHARGE_KIND_LABELS: Record<ChargeItemKind | 'LEGACY', string> = {
  SERVICE: '医疗服务', CONSUMABLE: '可另收耗材', PRODUCT: '个性化产品',
  MEMBERSHIP: '会员费用', OTHER: '其他收费', UNCONFIRMED: '待确认性质', LEGACY: '历史/其他',
};

export type ChargeDisplayGroup = 'TECH' | 'CONSUMABLE' | 'OTHER' | 'UNCONFIRMED';

export const CHARGE_DISPLAY_GROUP_LABELS: Record<ChargeDisplayGroup, string> = {
  TECH: '技术费', CONSUMABLE: '耗材费', OTHER: '产品/会员/其他', UNCONFIRMED: '待确认性质',
};

/** 收费时只把明确的医疗服务和可另收耗材分别称为“技”和“耗”，其余不强行归类。 */
export function chargeDisplayGroup(kind?: ChargeItemKind | 'LEGACY'): ChargeDisplayGroup {
  if (kind === 'SERVICE') return 'TECH';
  if (kind === 'CONSUMABLE') return 'CONSUMABLE';
  if (kind === 'UNCONFIRMED' || kind === 'LEGACY' || !kind) return 'UNCONFIRMED';
  return 'OTHER';
}

export interface ChargeDisplayAmountInput {
  kind?: ChargeItemKind | 'LEGACY';
  originalFen: number;
  amountFen: number;
  quantity?: number;
}

export interface ChargeDisplayAmountSummary {
  group: ChargeDisplayGroup;
  label: string;
  originalFen: number;
  amountFen: number;
  quantity: number;
  itemCount: number;
}

const DISPLAY_GROUP_ORDER: ChargeDisplayGroup[] = ['TECH', 'CONSUMABLE', 'OTHER', 'UNCONFIRMED'];

/** 仅汇总调用方给出的金额；modal传折后分摊额，结算页传账单快照，不参与折扣计算。 */
export function summarizeChargeDisplayGroups(lines: ChargeDisplayAmountInput[]): ChargeDisplayAmountSummary[] {
  const map = new Map<ChargeDisplayGroup, ChargeDisplayAmountSummary>(DISPLAY_GROUP_ORDER.map((group) => [group, {
    group, label: CHARGE_DISPLAY_GROUP_LABELS[group], originalFen: 0, amountFen: 0, quantity: 0, itemCount: 0,
  }]));
  for (const line of lines) {
    const row = map.get(chargeDisplayGroup(line.kind))!;
    row.originalFen += Math.max(0, Math.round(line.originalFen || 0));
    row.amountFen += Math.max(0, Math.round(line.amountFen || 0));
    row.quantity += Math.max(0, Math.round(line.quantity ?? 0));
    row.itemCount += 1;
  }
  return DISPLAY_GROUP_ORDER.map((group) => map.get(group)!);
}

export interface ChargeKindProjectSummaryRow {
  name: string;
  code?: string;
  category: string;
  quantity: number;
  originalFen: number;
  amountFen: number;
  receivedFen: number;
  outstandingFen: number;
  itemCount: number;
}

export interface ChargeKindCategorySummaryRow {
  category: string;
  quantity: number;
  originalFen: number;
  amountFen: number;
  receivedFen: number;
  outstandingFen: number;
  itemCount: number;
  projects: ChargeKindProjectSummaryRow[];
}

export interface ChargeKindSummaryRow {
  kind: ChargeItemKind | 'LEGACY';
  label: string;
  originalFen: number;
  amountFen: number;
  receivedFen: number;
  outstandingFen: number;
  quantity: number;
  itemCount: number;
  categories: ChargeKindCategorySummaryRow[];
}

export interface ChargeKindBillInput {
  items: ReceivableItem[];
  status?: string;
  deletedAt?: string | null;
  receivedFen?: number;
  totalFen?: number;
}

function emptyAmounts() {
  return { originalFen: 0, amountFen: 0, receivedFen: 0, outstandingFen: 0, quantity: 0, itemCount: 0 };
}

/** 旧账单全部缺少逐行核销时，按应收比例分摊账单级已收；部分存在时只使用明细自身值。 */
export function resolveBillItemReceivedFen(
  items: ReceivableItem[],
  receivedFen?: number,
  totalFen?: number,
): number[] {
  const allMissing = items.length > 0 && items.every((item) => item.receivedFen === undefined);
  if (allMissing) {
    return allocateIntegerAmounts(
      items.map((item) => item.amountFen),
      Math.min(receivedFen ?? 0, totalFen ?? Number.MAX_SAFE_INTEGER),
    ).map((value) => Math.max(0, value));
  }
  return items.map((item) => Math.max(0, Math.round(item.receivedFen ?? 0)));
}

/** 排除作废和已删除账单；金额为折后应收、已收与欠费，不是实收流水、采购成本或利润。 */
export function summarizeChargeKinds(bills: ChargeKindBillInput[]): ChargeKindSummaryRow[] {
  const map = new Map<ChargeItemKind | 'LEGACY', ChargeKindSummaryRow>();
  for (const bill of bills) {
    if (bill.status === 'VOID' || bill.deletedAt) continue;
    const legacyReceived = resolveBillItemReceivedFen(bill.items, bill.receivedFen, bill.totalFen);
    bill.items.forEach((item, itemIndex) => {
      const kind = item.kind ?? 'LEGACY';
      const row = map.get(kind) ?? {
        kind, label: CHARGE_KIND_LABELS[kind], ...emptyAmounts(), categories: [],
      };
      const originalFen = Math.max(0, Math.round((item.unitPriceFen ?? 0) * (item.quantity ?? 1)));
      const amountFen = Math.max(0, Math.round(item.amountFen ?? 0));
      const receivedFen = Math.max(0, Math.round(item.receivedFen ?? legacyReceived[itemIndex] ?? 0));
      const outstandingFen = Math.max(0, amountFen - receivedFen);
      const quantity = Math.max(0, item.quantity ?? 0);
      row.originalFen += originalFen;
      row.amountFen += amountFen;
      row.receivedFen += receivedFen;
      row.outstandingFen += outstandingFen;
      row.quantity += quantity;
      row.itemCount += 1;

      let category = row.categories.find((candidate) => candidate.category === item.category);
      if (!category) {
        category = { category: item.category || '未分类', ...emptyAmounts(), projects: [] };
        row.categories.push(category);
      }
      category.originalFen += originalFen;
      category.amountFen += amountFen;
      category.receivedFen += receivedFen;
      category.outstandingFen += outstandingFen;
      category.quantity += quantity;
      category.itemCount += 1;

      const projectKey = `${item.name}\u0000${item.code ?? ''}`;
      let project = category.projects.find((candidate) => `${candidate.name}\u0000${candidate.code ?? ''}` === projectKey);
      if (!project) {
        project = { name: item.name, code: item.code, category: category.category, ...emptyAmounts() };
        category.projects.push(project);
      }
      project.originalFen += originalFen;
      project.amountFen += amountFen;
      project.receivedFen += receivedFen;
      project.outstandingFen += outstandingFen;
      project.quantity += quantity;
      project.itemCount += 1;
      map.set(kind, row);
    });
  }
  const sortAmounts = <T extends { amountFen: number }>(left: T, right: T) => right.amountFen - left.amountFen;
  for (const row of map.values()) {
    row.categories.sort(sortAmounts);
    row.categories.forEach((category) => category.projects.sort(sortAmounts));
  }
  return [...map.values()].sort(sortAmounts);
}
