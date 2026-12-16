import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { Check, ChevronDown, ChevronRight, Info, Trash2, X } from 'lucide-react';
import { db } from '@/data/db';
import type { ChargeItemKind, ChargePackage, Encounter, Patient, TreatmentDraft, TreatmentItem } from '@/domain/types';
import { calculateDiscounts, chargeDisplayGroup, mergeLoadedPurchaseCost, PricingSelectionError, resolvePricingSelection, summarizeChargeDisplayGroups, type PricingOption } from '@/domain/chargePricing';
import { allocateInventoryCost, createInventoryCostPool, resolveInventoryPurchasePrice } from '@/services/inventoryService';
import { VISIT_TYPE_LABELS } from '@/domain/labels';
import { ageFromBirthDate, createId } from '@/services/id';
import { saveEncounter } from '@/services/patientService';
import { createOrAppendReceivable } from '@/services/checkoutService';
import { currentMembership, effectiveMembershipDiscount, getMemberSettings } from '@/services/membershipService';
import type { Membership, MemberSettings } from '@/domain/types';
import { useSession } from '@/services/session';
import { useToast } from '@/components/ui';
import { DateTimePicker } from '@/components/DateTimePicker';
import { TOOTH_RANGES, ToothQuadrantChart, ToothQuadrantMap, toothRangeCodes } from '@/components/ToothQuadrant';

type CatalogItem = TreatmentItem;

interface CatalogGroup {
  key: string;
  name: string;
  items: CatalogItem[];
}

const KIND_LABELS: Record<ChargeItemKind, string> = {
  SERVICE: '技术费', CONSUMABLE: '耗材费', PRODUCT: '产品', MEMBERSHIP: '会员', OTHER: '其他', UNCONFIRMED: '待确认',
};
const OPTION_ROLE_LABELS = { BASE: '主项目', SURCHARGE: '加收', REDUCTION: '减收变体', EXTENSION: '扩展变体' } as const;

/** 处置项目目录：在「设置 → 收费项目」中维护，组件按分类读取启用项（见 catalogGroups）。 */

interface LineItem {
  key: string;
  catalogItemId?: string;
  code: string;
  name: string;
  price: number;
  unit: string;
  tooth: string;
  region: string;
  quantity: number;
  discount: number;
  nurseId: string;
  dentistId: string;
  optionIds: string[];
  unitPriceFen: number;
  resolvedName?: string;
  resolvedCode?: string;
  pricingRole?: TreatmentItem['pricingRole'];
  optionSourceRows?: number[];
  optionName?: string;
  purchasePriceFen?: number;
  purchasePriceLoading?: boolean;
  priceError?: string;
}

const REGION_OPTIONS = [
  { code: 'B', label: '颊' },
  { code: 'L', label: '舌' },
  { code: 'O', label: '牙合' },
  { code: 'M', label: '近中' },
  { code: 'D', label: '远中' },
];

function parseTooth(value: string) {
  return value.split(/[,，\s]+/).map((item) => item.trim()).filter(Boolean);
}

/** 牙位按 FDI 编号去重排序，存储格式仍为逗号分隔的编码串。 */
function normalizeTeeth(codes: string[]) {
  return Array.from(new Set(codes.filter(Boolean))).sort((a, b) => Number(a) - Number(b));
}

function money(value: number) {
  return value.toFixed(2);
}

function toInputDateTime(value?: string) {
  const date = value ? new Date(value) : new Date();
  const pad = (input: number) => String(input).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function TreatmentPricingModal({ open, patient, encounter, mode = 'TREAT', onClose, onCharged }: {
  open: boolean;
  patient?: Patient;
  encounter?: Encounter | null;
  /** TREAT：从「处置」进入，仅保存处置；CHARGE：划价生成应收单后进入项目收款页。 */
  mode?: 'TREAT' | 'CHARGE';
  onClose: () => void;
  onCharged: (receivableId: string) => void;
}) {
  const { currentUser } = useSession();
  const { toast } = useToast();
  const [staff, setStaff] = useState<Array<{ id: string; name: string; role: string }>>([]);
  const [incomeType, setIncomeType] = useState<'TREATMENT' | 'GOODS'>('TREATMENT');
  const [catalogTab, setCatalogTab] = useState<'items' | 'combo'>('items');
  const [visitType, setVisitType] = useState<Encounter['visitType']>('FOLLOW_UP');
  const [visitedAt, setVisitedAt] = useState(toInputDateTime());
  const [keyword, setKeyword] = useState('');
  const [expanded, setExpanded] = useState<string[]>(['exam']);
  const [items, setItemsState] = useState<LineItem[]>([]);
  const itemsRef = useRef<LineItem[]>([]);
  const setItems = (update: LineItem[] | ((before: LineItem[]) => LineItem[])) => {
    const next = typeof update === 'function' ? update(itemsRef.current) : update;
    itemsRef.current = next;
    setItemsState(next);
  };
  const [wholeDiscount, setWholeDiscount] = useState(100);
  const [note, setNote] = useState('');
  const [saving, setSaving] = useState(false);
  const submitLockRef = useRef(false);
  const pricingEditRevisionRef = useRef(0);
  const chargeIdempotencyKeyRef = useRef<string | null>(null);
  const [submitError, setSubmitError] = useState('');
  const [picker, setPicker] = useState<{ key: string; x: number; y: number } | null>(null);
  const hydratedDraftRef = useRef<string | null>(null);
  const [membership, setMembership] = useState<Membership>();
  const [memberSettings, setMemberSettings] = useState<MemberSettings>();
  const [useMemberDiscount, setUseMemberDiscount] = useState(true);
  const [manualDrafts, setManualDrafts] = useState<Record<string, { enabled?: boolean; price: string; reason?: string }>>({});
  const manualDraftsRef = useRef(manualDrafts);
  const noteRef = useRef(note);
  const updateManualDrafts = (update: Record<string, { enabled?: boolean; price: string; reason?: string }> | ((before: Record<string, { enabled?: boolean; price: string; reason?: string }>) => Record<string, { enabled?: boolean; price: string; reason?: string }>)) => {
    const next = typeof update === 'function' ? update(manualDraftsRef.current) : update;
    manualDraftsRef.current = next;
    setManualDrafts(next);
  };

  useEffect(() => {
    if (!open) return;
    setIncomeType('TREATMENT');
    setCatalogTab('items');
    setVisitType(encounter?.visitType ?? 'NEW');
    setVisitedAt(toInputDateTime(encounter?.scheduledAt));
    setKeyword('');
    setExpanded([]);
    setItems([]);
    setWholeDiscount(100);
    setNote('');
    setSubmitError('');
    setPicker(null);
    setUseMemberDiscount(true);
    manualDraftsRef.current = {};
    updateManualDrafts({});
    noteRef.current = '';
    pricingEditRevisionRef.current += 1;
    if (patient?.id) {
      void Promise.all([
        db.memberships.where('patientId').equals(patient.id).toArray(), getMemberSettings(),
      ]).then(([rows, settings]) => {
        setMembership(currentMembership(rows)); setMemberSettings(settings);
      }).catch(() => { setMembership(undefined); });
    } else { setMembership(undefined); setMemberSettings(undefined); }
  }, [open, encounter?.id, encounter?.visitType, encounter?.scheduledAt, patient?.id]);

  useEffect(() => {
    let alive = true;
    db.users.toArray().then((list) => {
      if (alive) setStaff(list.map((user) => ({ id: user.id, name: user.name, role: user.role })));
    });
    return () => { alive = false; };
  }, []);

  const nurses = staff.filter((user) => user.role === 'ASSISTANT');
  const dentists = staff.filter((user) => ['DENTIST', 'ADMIN'].includes(user.role));
  const defaultDentistId = encounter?.dentistId ?? dentists[0]?.id ?? '';
  const defaultNurseId = nurses[0]?.id ?? '';

  const catalogItems = useLiveQuery(async () => (await db.treatmentItems.filter((item) => item.active).toArray())
    .sort((left, right) => left.sortOrder - right.sortOrder), [], []) ?? [];
  const inventoryItems = useLiveQuery(() => db.inventoryItems.toArray(), [], []) ?? [];
  const catalogCategories = useLiveQuery(() => db.chargeCategories.orderBy('sortOrder').toArray(), [], []) ?? [];
  const catalogPackages = useLiveQuery(() => db.chargePackages.orderBy('sortOrder').toArray(), [], []) ?? [];
  const itemById = useMemo(() => new Map(catalogItems.map((item) => [item.id, item])), [catalogItems]);
  const optionsByParent = useMemo(() => {
    const map = new Map<number, TreatmentItem[]>();
    for (const item of catalogItems) {
      if (!item.parentSourceRow || !item.pricingRole || item.pricingRole === 'BASE') continue;
      map.set(item.parentSourceRow, [...(map.get(item.parentSourceRow) ?? []), item]
        .sort((a, b) => (a.sourceRow ?? 0) - (b.sourceRow ?? 0)));
    }
    return map;
  }, [catalogItems]);
  const catalogGroups = useMemo<CatalogGroup[]>(() => catalogCategories.map((cat) => ({
    key: cat.id,
    name: cat.name,
    items: catalogItems.filter((item) => item.category === cat.id
      && (!item.pricingRole || item.pricingRole === 'BASE')),
  })), [catalogCategories, catalogItems]);
  const filteredGroups = useMemo(() => {
    const value = keyword.trim().toLowerCase();
    if (!value) return catalogGroups;
    return catalogGroups
      .map((group) => ({
        ...group,
        items: group.items.filter((item) => item.name.toLowerCase().includes(value)
          || item.code.toLowerCase().includes(value)
          || (item.sourceRow ? optionsByParent.get(item.sourceRow)?.some((option) => option.name.toLowerCase().includes(value)) : false)),
      }))
      .filter((group) => group.items.length > 0);
  }, [catalogGroups, keyword, optionsByParent]);

  const pricingOptions = (item: CatalogItem): PricingOption[] => (item.sourceRow ? optionsByParent.get(item.sourceRow) ?? [] : [])
    .map((option) => ({
      sourceRow: option.sourceRow!, parentSourceRow: option.parentSourceRow,
      id: option.id, role: option.pricingRole ?? 'BASE', name: option.name, code: option.code,
      priceFen: Math.round(option.price * 100), pricingNote: option.pricingNote,
      addonText: option.addonText ?? option.pricingNote,
      reviewStatus: option.reviewStatus, active: option.active,
    }));

  function refreshLinePricing(line: LineItem, optionIds = line.optionIds): LineItem {
    const base = itemById.get(line.catalogItemId ?? '');
    if (!base) return { ...line, optionIds, priceError: '收费项目已不存在，请移除后重新添加。' };
    try {
      const selected = optionIds.map((id) => itemById.get(id)).filter((item): item is TreatmentItem => !!item);
      const resolved = resolvePricingSelection(base, selected.map((option) => ({
        sourceRow: option.sourceRow!, parentSourceRow: option.parentSourceRow,
        id: option.id, role: option.pricingRole ?? 'BASE', name: option.name, code: option.code,
        priceFen: Math.round(option.price * 100), reviewStatus: option.reviewStatus, active: option.active,
      })));
      return {
        ...line, optionIds, unitPriceFen: resolved.unitPriceFen, price: resolved.unitPriceFen / 100,
        resolvedName: resolved.name, resolvedCode: resolved.code, pricingRole: resolved.pricingRole,
        optionSourceRows: resolved.pricingOptionSourceRows, optionName: resolved.pricingOptionName,
        priceError: undefined,
      };
    } catch (error) {
      return { ...line, optionIds, priceError: error instanceof Error ? error.message : '计价选项无效' };
    }
  }

  async function loadPurchasePrice(line: LineItem, inventoryItemId?: string, preserveSalePrice = false): Promise<LineItem> {
    if (!inventoryItemId) return { ...line, purchasePriceFen: undefined, purchasePriceLoading: false };
    const inventory = await db.inventoryItems.get(inventoryItemId);
    if (!inventory) return { ...line, purchasePriceFen: undefined, purchasePriceLoading: false, priceError: '关联库存物资不存在，请在设置中重新关联。' };
    const cost = await resolveInventoryPurchasePrice(inventory.id, line.quantity);
    const base = itemById.get(line.catalogItemId ?? '');
    const useCostPrice = base?.consumablePricingMode !== 'MANUAL' && !preserveSalePrice;
    return {
      ...line, purchasePriceFen: cost, purchasePriceLoading: false,
      ...(useCostPrice && cost !== undefined ? { unitPriceFen: cost, price: cost / 100 } : {}),
    };
  }

  /** 手工价是本次实际收费单价；所有展示、分摊和提交必须使用同一结果。 */
  const effectiveLinePricing = (line: LineItem, drafts = manualDraftsRef.current) => {
    const base = itemById.get(line.catalogItemId ?? '');
    const draft = drafts[line.key];
    const manual = base?.kind === 'CONSUMABLE'
      && (base.consumablePricingMode === 'MANUAL' || !!draft?.enabled);
    const rawPrice = draft?.price ?? String(line.unitPriceFen / 100);
    const numericPrice = Number(rawPrice);
    const catalogFen = line.unitPriceFen || Math.round(line.price * 100);
    const valid = manual
      ? rawPrice.trim() !== '' && Number.isFinite(numericPrice) && numericPrice >= 0
      : Number.isFinite(catalogFen) && catalogFen >= 0;
    return {
      base,
      manual,
      valid,
      unitPriceFen: valid ? (manual ? Math.round(numericPrice * 100) : catalogFen) : undefined,
      reason: draft?.reason === undefined
        ? typeof base?.manualPriceReason === 'string' ? base.manualPriceReason.trim() : ''
        : typeof draft.reason === 'string' ? draft.reason.trim() : '',
    };
  };

  /** 优先按收费项目 ID 找分类，避免不同项目共用编码时串到其他分类。 */
  const itemCategoryId = (item: LineItem) => catalogItems.find((catalogItem) => catalogItem.id === item.catalogItemId)?.category
    ?? catalogItems.find((catalogItem) => catalogItem.code === item.code && catalogItem.name === item.name)?.category
    ?? '';

  const totals = useMemo(() => {
    const memberDiscountPercent = membership && useMemberDiscount
      ? effectiveMembershipDiscount(membership, memberSettings)
      : 100;
    const hasPackageDiscount = useMemberDiscount && membership?.packageDiscountPercent !== undefined;
    const packageDiscount = hasPackageDiscount && membership
      ? { percent: memberDiscountPercent, scope: membership.packageScope, thresholdFen: membership.packageThresholdFen ?? 0 }
      : undefined;
    const result = calculateDiscounts(items.map((line) => {
      const { base, unitPriceFen } = effectiveLinePricing(line);
      return {
        quantity: line.quantity,
        unitPriceFen: unitPriceFen ?? 0,
        discountPercent: line.discount,
        allowItemDiscount: base?.allowItemDiscount !== false,
        allowOrderDiscount: base?.allowOrderDiscount !== false,
        allowMembershipDiscount: base?.allowMembershipDiscount !== false,
        treatmentItemId: line.catalogItemId,
        code: line.resolvedCode ?? line.code,
        category: catalogCategories.find((category) => category.id === itemCategoryId(line))?.name,
        categoryId: itemCategoryId(line) || undefined,
      };
    }), wholeDiscount, hasPackageDiscount ? 100 : memberDiscountPercent, packageDiscount);
    return {
      original: result.originalFen / 100,
      single: result.afterItemFen / 100,
      wholeDiscountValue: result.orderDiscountFen / 100,
      memberDiscountValue: result.membershipDiscountFen / 100,
      discountValue: (result.originalFen - result.totalFen) / 100,
      receivable: result.totalFen / 100,
      itemAmountsFen: result.itemAmountsFen,
      memberDiscountPercent,
      packageDiscountFen: result.packageDiscountFen ?? 0,
      packageThresholdMet: result.packageThresholdMet,
      packageEligibleBaseFen: result.packageEligibleBaseFen ?? 0,
    };
  }, [items, itemById, manualDrafts, wholeDiscount, membership, memberSettings, useMemberDiscount, catalogCategories]);

  const kindSummaries = summarizeChargeDisplayGroups(items.map((line, index) => {
    const base = itemById.get(line.catalogItemId ?? '');
    const { unitPriceFen } = effectiveLinePricing(line);
    return {
      kind: base?.kind ?? 'UNCONFIRMED',
      originalFen: (unitPriceFen ?? 0) * line.quantity,
      amountFen: totals.itemAmountsFen[index] ?? 0,
      quantity: line.quantity,
    };
  }));
  const groupedItems = kindSummaries.map((summary) => ({
    ...summary,
    rows: items.map((item, index) => ({ item, index })).filter(({ item }) => (
      chargeDisplayGroup(itemById.get(item.catalogItemId ?? '')?.kind ?? 'UNCONFIRMED') === summary.group
    )),
  })).filter((group) => group.rows.length > 0);

  // 先保存处置再点收费时，用已保存的处置草稿回填明细，避免重开空表。
  useEffect(() => {
    if (!open || !encounter?.id) { hydratedDraftRef.current = null; return; }
    const draft = encounter.treatmentDraft;
    if (!draft?.items?.length) return;
    const draftToken = `${encounter.id}:${draft.savedAt}`;
    if (hydratedDraftRef.current === draftToken) return;
    if (!catalogItems.length) return;
    hydratedDraftRef.current = draftToken;
    const lines: LineItem[] = draft.items.map((item, index) => {
      const base = item.catalogItemId ? itemById.get(item.catalogItemId) : undefined;
      const line: LineItem = {
        key: `${item.catalogItemId ?? item.code}-${Date.now()}-${index}`,
        catalogItemId: item.catalogItemId,
        code: item.code,
        name: item.name,
        price: (item.unitPriceFen ?? 0) / 100,
        unit: item.unit,
        tooth: item.tooth ?? '',
        region: item.region ?? '',
        quantity: item.quantity > 0 ? item.quantity : 1,
        discount: typeof item.discount === 'number' ? item.discount : 100,
        nurseId: item.nurseId || defaultNurseId,
        dentistId: item.dentistId || defaultDentistId,
        optionIds: Array.isArray(item.optionIds) ? [...item.optionIds] : [],
        unitPriceFen: item.unitPriceFen ?? 0,
        resolvedName: item.resolvedName,
        resolvedCode: item.resolvedCode,
        pricingRole: item.pricingRole,
        optionSourceRows: item.optionSourceRows,
        optionName: item.optionName,
        purchasePriceLoading: base?.kind === 'CONSUMABLE' && !!base.inventoryItemId,
      };
      return refreshLinePricing(line);
    });
    setItems(lines);
    setWholeDiscount(typeof draft.wholeDiscount === 'number' ? draft.wholeDiscount : 100);
    if (draft.note) { noteRef.current = draft.note; setNote(draft.note); }
    for (const line of lines) {
      const base = itemById.get(line.catalogItemId ?? '');
      if (base?.kind === 'CONSUMABLE' && base.inventoryItemId) {
        void loadPurchasePrice(line, base.inventoryItemId).then((loaded) => {
          setItems((before) => before.map((entry) => {
            if (entry.key !== line.key) return entry;
            const entryBase = itemById.get(entry.catalogItemId ?? '');
            const manual = entryBase?.consumablePricingMode === 'MANUAL' || !!manualDraftsRef.current[entry.key]?.enabled;
            return mergeLoadedPurchaseCost(entry, line.quantity, loaded, manual);
          }));
        });
      }
    }
  }, [open, encounter?.id, encounter?.treatmentDraft, catalogItems.length]);

  useEffect(() => {
    if (!picker) return;
    const closeOnOutside = (event: MouseEvent) => {
      const target = event.target as HTMLElement;
      if (!target.closest('.txp-tooth-pop') && !target.closest('.txp-tooth-cell')) setPicker(null);
    };
    document.addEventListener('mousedown', closeOnOutside);
    return () => document.removeEventListener('mousedown', closeOnOutside);
  }, [picker]);

  if (!open) return null;

  const toggleGroup = (key: string) => {
    setExpanded((before) => before.includes(key) ? before.filter((item) => item !== key) : [...before, key]);
  };

  const addItem = (item: CatalogItem) => {
    invalidateChargeSubmission();
    setSubmitError('');
    if (item.reviewStatus === 'PRICE_PENDING') {
      setSubmitError(`「${item.name}」尚未定价，请先在设置 → 收费项目中补价。`);
      return;
    }
    const key = `${item.id}-${Date.now()}`;
    const line: LineItem = {
      key, catalogItemId: item.id, code: item.code, name: item.name,
      price: item.price, unit: item.unit, tooth: '', region: '',
      quantity: item.defaultQuantity && item.defaultQuantity > 0 ? item.defaultQuantity : 1,
      discount: 100, nurseId: defaultNurseId, dentistId: defaultDentistId,
      optionIds: [], unitPriceFen: Math.round(item.price * 100),
      pricingRole: item.pricingRole ?? 'BASE',
      purchasePriceLoading: item.kind === 'CONSUMABLE' && !!item.inventoryItemId,
    };
    const existing = itemsRef.current.find((entry) => entry.catalogItemId === item.id && entry.optionIds.length === 0);
    if (existing) {
      const nextQuantity = existing.quantity + 1;
      setItems((before) => before.map((entry) => entry.key === existing.key ? { ...entry, quantity: nextQuantity } : entry));
      refreshQuantityCost(existing.key, nextQuantity);
      return;
    }
    setItems((before) => [...before, line]);
    if (line.purchasePriceLoading) {
      void loadPurchasePrice(line, item.inventoryItemId).then((loaded) => mergeLoadedCost(key, line.quantity, loaded));
    }
  };

  const mergeLoadedCost = (key: string, requestQuantity: number, loaded: LineItem) => {
    setItems((before) => before.map((entry) => {
      if (entry.key !== key) return entry;
      const base = itemById.get(entry.catalogItemId ?? '');
      // 请求期间可能已退出自主价；必须按回包到达时的状态恢复成本售价。
      const manual = base?.consumablePricingMode === 'MANUAL' || !!manualDraftsRef.current[key]?.enabled;
      return mergeLoadedPurchaseCost(entry, requestQuantity, loaded, manual);
    }));
  };

  /** 所有加入路径共用：按旧行的新数量刷新，而不是使用不会落到旧行的临时key。 */
  const refreshQuantityCost = (key: string, nextQuantity: number) => {
    const current = itemsRef.current.find((entry) => entry.key === key);
    const base = current ? itemById.get(current.catalogItemId ?? '') : undefined;
    if (!current || base?.kind !== 'CONSUMABLE' || !base.inventoryItemId) return;
    const manualPrice = base.consumablePricingMode === 'MANUAL' || !!manualDraftsRef.current[key]?.enabled;
    void loadPurchasePrice({ ...current, quantity: nextQuantity }, base.inventoryItemId, manualPrice)
      .then((loaded) => mergeLoadedCost(key, nextQuantity, loaded));
  };

  const invalidateChargeSubmission = () => {
    pricingEditRevisionRef.current += 1;
    chargeIdempotencyKeyRef.current = null;
  };

  const patchItem = (key: string, patch: Partial<LineItem>) => {
    invalidateChargeSubmission();
    setItems((before) => before.map((line) => line.key === key ? { ...line, ...patch } : line));
    if (patch.quantity !== undefined) refreshQuantityCost(key, patch.quantity);
  };

  /** 按组合收费清单一次性加入项目，数量按组合内设定累加。 */
  const addPackage = (pack: ChargePackage) => {
    invalidateChargeSubmission();
    setSubmitError('');
    const next = [...itemsRef.current];
    const costChecks: LineItem[] = [];
    pack.lines.forEach((line, index) => {
      const source = catalogItems.find((item) => item.id === line.itemId);
      if (!source || source.reviewStatus === 'PRICE_PENDING' || (source.pricingRole && source.pricingRole !== 'BASE')) return;
      const existing = next.findIndex((item) => item.catalogItemId === source.id && item.optionIds.length === 0);
      if (existing >= 0) {
        const nextQuantity = next[existing].quantity + line.quantity;
        next[existing] = { ...next[existing], quantity: nextQuantity };
        if (source.kind === 'CONSUMABLE' && source.inventoryItemId) {
          refreshQuantityCost(next[existing].key, nextQuantity);
        }
        return;
      }
      const added: LineItem = {
        key: `${source.id}-${Date.now()}-${index}`,
        catalogItemId: source.id,
        code: source.code, name: source.name, price: source.price, unit: source.unit,
        tooth: '', region: '', quantity: line.quantity, discount: 100,
        nurseId: defaultNurseId, dentistId: defaultDentistId,
        optionIds: [], unitPriceFen: Math.round(source.price * 100), pricingRole: source.pricingRole ?? 'BASE',
        purchasePriceLoading: source.kind === 'CONSUMABLE' && !!source.inventoryItemId,
      };
      next.push(added);
      if (added.purchasePriceLoading) costChecks.push(added);
    });
    setItems(next);
    for (const line of costChecks) {
      const source = itemById.get(line.catalogItemId ?? '');
      if (!source?.inventoryItemId) continue;
      void loadPurchasePrice(line, source.inventoryItemId).then((loaded) => mergeLoadedCost(line.key, line.quantity, loaded));
    }
  };
  const packageTotal = (pack: ChargePackage) => pack.lines.reduce((sum, line) => {
    const item = catalogItems.find((entry) => entry.id === line.itemId);
    return sum + (item?.reviewStatus === 'PRICE_PENDING' ? 0 : (item?.price ?? 0) * line.quantity);
  }, 0);
  const packageComposition = (pack: ChargePackage) => {
    const labels: Array<[ReturnType<typeof chargeDisplayGroup>, string]> = [
      ['TECH', '技术'], ['CONSUMABLE', '耗材'], ['OTHER', '其他'], ['UNCONFIRMED', '待确认'],
    ];
    return labels.map(([group, label]) => {
      const count = pack.lines.filter((line) => chargeDisplayGroup(itemById.get(line.itemId)?.kind) === group).length;
      return count ? `${label} ${count} 项` : '';
    }).filter(Boolean).join(' · ');
  };

  const removeItem = (key: string) => {
    invalidateChargeSubmission();
    setItems((before) => before.filter((line) => line.key !== key));
  };

  const applyTooth = (key: string, tooth: string, region: string) => {
    invalidateChargeSubmission();
    setItems((before) => before.map((line) => line.key === key ? { ...line, tooth, region } : line));
  };

  const syncTooth = (tooth: string, region: string) => {
    invalidateChargeSubmission();
    setItems((before) => before.map((line) => ({ ...line, tooth, region })));
  };

  const summaryText = (lines: LineItem[] = itemsRef.current) => lines.map((item) => `${item.name}×${item.quantity}`).join('；');

  const buildTreatmentDraft = (
    lines: LineItem[],
    drafts: typeof manualDraftsRef.current,
    wholeDiscountPercent: number,
    noteText: string,
  ): TreatmentDraft => ({
    items: lines.map((line) => {
      const { unitPriceFen } = effectiveLinePricing(line, drafts);
      return {
        catalogItemId: line.catalogItemId,
        code: line.resolvedCode ?? line.code,
        name: line.name,
        unit: line.unit,
        tooth: line.tooth,
        region: line.region,
        quantity: line.quantity,
        discount: line.discount,
        nurseId: line.nurseId,
        dentistId: line.dentistId,
        optionIds: [...line.optionIds],
        unitPriceFen: unitPriceFen ?? line.unitPriceFen,
        resolvedName: line.resolvedName,
        resolvedCode: line.resolvedCode,
        pricingRole: line.pricingRole,
        optionSourceRows: line.optionSourceRows,
        optionName: line.optionName,
      };
    }),
    wholeDiscount: wholeDiscountPercent,
    note: noteText.trim() || undefined,
    savedAt: new Date().toISOString(),
  });

  /** 提交前按全单顺序共享FEFO余量，避免同物资多行或快速重复点击造成陈旧单价。 */
  const reconcileSharedInventoryCosts = async (): Promise<'ready' | 'changed' | 'unavailable'> => {
    const pools = new Map<string, Awaited<ReturnType<typeof createInventoryCostPool>>>();
    const updates = new Map<string, { cost?: number; error?: string }>();
    for (const line of itemsRef.current) {
      const base = itemById.get(line.catalogItemId ?? '');
      if (base?.kind !== 'CONSUMABLE' || !base.inventoryItemId) continue;
      let pool = pools.get(base.inventoryItemId);
      if (!pool) {
        pool = await createInventoryCostPool(base.inventoryItemId);
        pools.set(base.inventoryItemId, pool);
      }
      if (!pool) return 'unavailable';
      const allocated = allocateInventoryCost(pool, line.quantity);
      if (!allocated) return 'unavailable';
      updates.set(line.key, { cost: allocated.unitCostFen, error: allocated.unitCostFen === undefined ? '采购成本未登记' : undefined });
    }
    let changed = false;
    for (const line of itemsRef.current) {
      const update = updates.get(line.key);
      if (update && update.cost !== line.purchasePriceFen) changed = true;
    }
    if (changed) {
      setItems((before) => before.map((line) => {
        const update = updates.get(line.key);
        if (!update) return line;
        const base = itemById.get(line.catalogItemId ?? '');
        const manual = base?.consumablePricingMode === 'MANUAL' || !!manualDraftsRef.current[line.key]?.enabled;
        return {
          ...line,
          purchasePriceFen: update.cost,
          purchasePriceLoading: false,
          priceError: update.error,
          ...(!manual && update.cost !== undefined ? { unitPriceFen: update.cost, price: update.cost / 100 } : {}),
        };
      }));
    }
    return changed ? 'changed' : 'ready';
  };

  const submit = async (charge: boolean) => {
    if (submitLockRef.current) return;
    submitLockRef.current = true;
    const startRevision = pricingEditRevisionRef.current;
    let submissionItems = itemsRef.current;
    const submissionManualDrafts = Object.fromEntries(Object.entries(manualDraftsRef.current)
      .map(([key, draft]) => [key, { ...draft }]));
    const submissionNote = noteRef.current;
    const submissionWholeDiscount = wholeDiscount;
    const submissionMembership = membership;
    const submissionMemberDiscountPercent = membership && useMemberDiscount
      ? effectiveMembershipDiscount(membership, memberSettings) : 100;
    const submissionPackageDiscount = useMemberDiscount && membership?.packageDiscountPercent !== undefined && membership
      ? { percent: submissionMemberDiscountPercent, scope: membership.packageScope, thresholdFen: membership.packageThresholdFen ?? 0 }
      : undefined;
    setSaving(true);
    try {
    if (!currentUser) {
      setSubmitError('未识别当前操作人，请刷新页面后重试。');
      return;
    }
    if (!encounter) {
      setSubmitError('当前就诊信息缺失，请关闭弹窗后从患者行的处置 / 收费重新进入。');
      return;
    }
    if (!itemsRef.current.length) {
      setSubmitError(charge ? '请先从左侧选择处置项目，再点击划价并收费。' : '请先选择要保存的处置项目。');
      return;
    }
    if (charge) {
      const invalidPrice = submissionItems.find((item) => item.priceError);
      if (invalidPrice) { setSubmitError(invalidPrice.priceError!); return; }
      const pendingCost = submissionItems.find((item) => item.purchasePriceLoading);
      if (pendingCost) { setSubmitError(`正在读取「${pendingCost.name}」的采购价，请稍候。`); return; }
      const costState = await reconcileSharedInventoryCosts();
      if (pricingEditRevisionRef.current !== startRevision && costState === 'ready') {
        setSubmitError('划价明细或自主定价在成本核对期间发生变化，请确认最新数量、金额和原因后再次提交。');
        return;
      }
      if (costState === 'changed') {
        setSubmitError('耗材采购成本已按本次全单数量重新计算，请核对最新单价和金额后再次点击收费。');
        return;
      }
      if (costState === 'unavailable') {
        setSubmitError('耗材库存不足或关联物资不存在，请核对后再提交；本次未生成应收。');
        return;
      }
      submissionItems = itemsRef.current;
      for (const line of submissionItems) {
        const { base, manual, valid, unitPriceFen, reason } = effectiveLinePricing(line, submissionManualDrafts);
        if (!valid || unitPriceFen === undefined) {
          setSubmitError(`「${line.name}」的本次收费单价无效，请填写不小于 0 的有效金额。`);
          return;
        }
        if (base?.kind !== 'CONSUMABLE') continue;
        if (base.inventoryItemId && !manual && line.purchasePriceFen === undefined) {
          setSubmitError(`耗材「${base.name}」尚未登记采购价。请先入库补录，或在该行改为自主定价并填写原因。`);
          return;
        }
        if (manual && !reason) {
          setSubmitError(`耗材「${base.name}」采用自主定价，请在该行填写定价原因。`);
          return;
        }
      }
    }
    setSubmitError('');
    try {
      const summary = summaryText(submissionItems);
      const treatment = encounter.treatment?.includes(summary)
        ? encounter.treatment
        : [encounter.treatment?.trim(), summary].filter(Boolean).join('\n');
      const savedEncounter = await saveEncounter({
        ...encounter,
        visitType,
        treatment,
        ...(charge ? {} : {
          treatmentDraft: buildTreatmentDraft(submissionItems, submissionManualDrafts, submissionWholeDiscount, submissionNote),
        }),
      }, currentUser.id);
      if (pricingEditRevisionRef.current !== startRevision) {
        setSubmitError('提交过程中划价内容已变化，本次未完成保存或收费；请核对最新内容后重新提交。');
        return;
      }

      if (charge) {
        chargeIdempotencyKeyRef.current ??= createId('charge-submit');
        const result = await createOrAppendReceivable({
          idempotencyKey: chargeIdempotencyKeyRef.current,
          patientId: encounter.patientId,
          encounterId: encounter.id,
          dentistId: encounter.dentistId || defaultDentistId,
          note: submissionNote.trim() || undefined,
          wholeDiscountPercent: submissionWholeDiscount,
          membershipLevel: submissionMembership && submissionMemberDiscountPercent < 100 ? submissionMembership.level : undefined,
          membershipDiscountPercent: submissionMemberDiscountPercent < 100 ? submissionMemberDiscountPercent : undefined,
          packageDiscount: submissionPackageDiscount,
          lines: submissionItems.map((item) => {
            const { base, manual, unitPriceFen, reason } = effectiveLinePricing(item, submissionManualDrafts);
            return {
              key: item.key,
              treatmentItemId: item.catalogItemId,
              code: item.resolvedCode ?? item.code,
              name: item.resolvedName ?? item.name,
              category: catalogCategories.find((category) => category.id === itemCategoryId(item))?.name ?? '其他',
              tooth: item.tooth,
              region: item.region,
              dentistId: item.dentistId,
              nurseId: item.nurseId,
              unit: item.unit,
              quantity: item.quantity,
              unitPriceFen: unitPriceFen!,
              discountPercent: item.discount,
              kind: base?.kind,
              pricingRole: item.pricingRole,
              pricingOptionSourceRows: item.optionSourceRows,
              pricingOptionName: item.optionName,
              pricingOptionItemIds: item.optionIds,
              allowItemDiscount: base?.allowItemDiscount,
              allowOrderDiscount: base?.allowOrderDiscount,
              allowMembershipDiscount: base?.allowMembershipDiscount,
              inventoryItemId: base?.inventoryItemId,
              consumablePricingMode: base?.kind === 'CONSUMABLE'
                ? (manual ? 'MANUAL' : 'PURCHASE_COST') : undefined,
              manualPriceReason: base?.kind === 'CONSUMABLE' ? reason : undefined,
            };
          }),
        }, currentUser.id);
        if (encounter.treatmentDraft) {
          try {
            await saveEncounter({ ...savedEncounter, treatmentDraft: null }, currentUser.id);
          } catch {
            // 应收单已生成；草稿清理失败不阻断进入收款页。
          }
        }
        toast(result.appended ? '已追加到当前应收单，请选择项目收款' : '划价完成，请选择要收款的项目');
        onClose();
        onCharged(result.bill.id);
      } else {
        toast('处置项目已保存到本次就诊');
        onClose();
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : '保存失败';
      setSubmitError(message);
      toast(message, 'error');
    } finally {
      setSaving(false);
    }
    } finally {
      setSaving(false);
      submitLockRef.current = false;
    }
  };

  return (
    <div className="txp-overlay" role="dialog" aria-modal="true" aria-label="处置划价">
      <div className="txp-panel">
        <header className="txp-head">
          <strong>处置划价</strong>
          <button type="button" className="txp-close" aria-label="关闭" onClick={onClose}><X size={18} /></button>
        </header>

        <div className="txp-patient">
          <span className="txp-field"><label>患者姓名</label><b>{patient?.name ?? '—'}</b></span>
          <span className="txp-field"><label>性别</label><b>{patient?.gender === 'FEMALE' ? '女' : patient?.gender === 'MALE' ? '男' : '—'}</b></span>
          <span className="txp-field"><label>年龄</label><b>{(() => { const value = patient ? ageFromBirthDate(patient.birthDate, patient.age) : null; return value === null ? '—' : value; })()}</b></span>
          <span className="txp-field"><label>手机号</label><b>{patient?.phone || '—'}</b></span>
          <span className="txp-field txp-field-select">
            <label><i>*</i>就诊类型</label>
            <select value={visitType} disabled={saving} onChange={(event) => { invalidateChargeSubmission(); setVisitType(event.target.value as Encounter['visitType']); }}>
              {Object.entries(VISIT_TYPE_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>
          </span>
          <span className="txp-field txp-field-select">
            <label><i>*</i>就诊日期</label>
            <DateTimePicker trigger="input" value={visitedAt} showTime onChange={(next) => setVisitedAt(next)} />
          </span>
        </div>

        <div className="txp-toolbar">
          <div className="txp-income-tabs">
            <button type="button" className={incomeType === 'TREATMENT' ? 'active' : ''} onClick={() => setIncomeType('TREATMENT')}>诊疗收入</button>
            <button type="button" className={incomeType === 'GOODS' ? 'active' : ''} onClick={() => setIncomeType('GOODS')}>商品售卖</button>
          </div>
          <div className="txp-search">
            <input value={keyword} onChange={(event) => setKeyword(event.target.value)} placeholder="输入处置名称或项目编码" aria-label="搜索处置项目" />
            <ChevronDown size={13} />
          </div>
          <button type="button" className="txp-help" onClick={() => toast('选择左侧项目后可在右侧调整数量与折扣，再划价收费。', 'info')}>帮助指导 <Info size={12} /></button>
        </div>

        <div className="txp-body">
          <aside className="txp-catalog">
            <div className="txp-catalog-tabs">
              <button type="button" className={catalogTab === 'items' ? 'active' : ''} onClick={() => setCatalogTab('items')}>处置项目</button>
              <button type="button" className={catalogTab === 'combo' ? 'active' : ''} onClick={() => setCatalogTab('combo')}>组合处置</button>
            </div>
            <div className="txp-catalog-list">
              {catalogTab === 'combo'
                ? (catalogPackages.length
                  ? catalogPackages.map((pack) => (
                    <button type="button" key={pack.id} className="txp-item" onClick={() => addPackage(pack)} title={`加入「${pack.name}」全部项目，加入后请按本次实际诊疗调整`}>
                      <span>{pack.name}<small className="txp-package-composition">{packageComposition(pack)} · 点击带入，可改量/删除</small></span>
                      <em>¥{packageTotal(pack)}</em>
                    </button>
                  ))
                  : <div className="txp-catalog-empty">暂无组合收费，可在「设置 → 收费项目 → 组合收费设置」中添加</div>)
                : filteredGroups.map((group, groupIndex) => {
                  const openGroup = expanded.includes(group.key) || !!keyword.trim() || (expanded.length === 0 && groupIndex === 0);
                  return (
                    <div className="txp-group" key={group.key}>
                      <button type="button" className={`txp-group-head ${openGroup ? 'open' : ''}`} onClick={() => toggleGroup(group.key)}>
                        {openGroup ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                        <span>{group.name}</span>
                      </button>
                      {openGroup && (
                        group.items.length
                          ? group.items.map((item) => (
                            <button type="button" key={item.id} className="txp-item" onClick={() => addItem(item)}
                              disabled={item.reviewStatus === 'PRICE_PENDING'}
                              title={item.reviewStatus === 'PRICE_PENDING' ? '原表未给价格，请先在收费项目设置中补价' : `添加 ${item.name}`}>
                              <span>{item.name}<small className={`txp-kind-tag kind-${(item.kind ?? 'UNCONFIRMED').toLowerCase()}`}>
                                {KIND_LABELS[item.kind ?? 'UNCONFIRMED']}{item.pricingRole && item.pricingRole !== 'BASE' ? ` · ${OPTION_ROLE_LABELS[item.pricingRole]}` : ''}
                              </small></span>
                              <em>{item.reviewStatus === 'PRICE_PENDING' ? '待定价' : `¥${item.price}`}</em>
                            </button>
                          ))
                          : <div className="txp-group-empty">该分组暂无项目</div>
                      )}
                    </div>
                  );
                })}
            </div>
          </aside>

          <section className="txp-main">
            <div className="txp-table-scroll">
              <table className="txp-table">
                <thead>
                  <tr>
                    <th>牙位</th><th>处置名称</th><th>单价</th><th>数量</th><th>单位</th>
                    <th>单项折扣（%）</th><th>单项金额</th><th>单项应收</th><th>护士</th><th><i>*</i>医生</th><th>操作</th>
                  </tr>
                </thead>
                <tbody>
                  {groupedItems.map((group) => (
                    <React.Fragment key={group.group}>
                      <tr className={`txp-kind-group-row kind-${group.group.toLowerCase()}`}>
                        <td colSpan={11}>
                          <span><b>{group.label}</b><em>{group.rows.length} 项 · 数量 {group.quantity}</em></span>
                          <span>原价 ¥{money(group.originalFen / 100)}<b>折后应收 ¥{money(group.amountFen / 100)}</b></span>
                        </td>
                      </tr>
                      {group.rows.map(({ item, index }) => {
                    const pricing = effectiveLinePricing(item);
                    return (
                    <tr key={item.key} data-charge-kind={group.group}>
                      <td className={`txp-tooth-cell${picker?.key === item.key ? ' active' : ''}`}>
                        <ToothQuadrantMap
                          teeth={parseTooth(item.tooth)}
                          title={item.tooth ? `已选牙位：${item.tooth}${item.region ? ` · ${item.region}` : ''}` : '点击选择牙位'}
                          onClick={(event) => {
                            const rect = event.currentTarget.getBoundingClientRect();
                            setPicker((before) => before?.key === item.key ? null : {
                              key: item.key,
                              x: Math.max(8, Math.min(rect.left, window.innerWidth - 428)),
                              y: Math.min(rect.bottom + 6, Math.max(8, window.innerHeight - 380)),
                            });
                          }}
                        />
                        {item.region && <em className="txp-tooth-region">{item.region}</em>}
                      </td>
                      <td className="txp-name">
                        <span>{item.name}</span>
                        {(() => {
                          const base = itemById.get(item.catalogItemId ?? '');
                          const options = base ? pricingOptions(base) : [];
                          const surchargeIds = item.optionIds.filter((id) => itemById.get(id)?.pricingRole === 'SURCHARGE');
                          const replacementId = item.optionIds.find((id) => {
                            const role = itemById.get(id)?.pricingRole;
                            return role === 'REDUCTION' || role === 'EXTENSION';
                          });
                          const manual = pricing.manual;
                          return <div className="txp-line-meta">
                            {base ? <span className={`txp-kind-tag kind-${(base.kind ?? 'UNCONFIRMED').toLowerCase()}`}>{KIND_LABELS[base.kind ?? 'UNCONFIRMED']}</span> : null}
                            {options.some((option) => option.role === 'SURCHARGE') ? <select aria-label={`${item.name}加收项，可多选`} multiple size={Math.min(3, options.filter((option) => option.role === 'SURCHARGE').length + 1)}
                              value={surchargeIds} disabled={!!replacementId}
                              onChange={(event) => {
                                invalidateChargeSubmission();
                                const values = Array.from(event.target.selectedOptions).map((option) => option.value);
                                setItems((before) => before.map((line) => line.key === item.key ? refreshLinePricing(line, values) : line));
                              }}>
                              {options.filter((option) => option.role === 'SURCHARGE').map((option) => {
                                const source = itemById.get(option.id ?? '');
                                return source ? <option key={source.id} value={source.id} disabled={!source.active || source.reviewStatus === 'PRICE_PENDING'}>
                                  {source.name.replace(`${base?.name}-`, '').replace(/（加收）$/, '')} +¥{source.price}
                                </option> : null;
                              })}
                            </select> : null}
                            {options.some((option) => option.role !== 'SURCHARGE') ? <select aria-label={`${item.name}替代计价变体`} value={replacementId ?? ''}
                              onChange={(event) => {
                                invalidateChargeSubmission();
                                const nextIds = event.target.value ? [event.target.value] : [];
                                setItems((before) => before.map((line) => line.key === item.key ? refreshLinePricing(line, nextIds) : line));
                              }}>
                              <option value="">使用主项目价格{replacementId ? '（清除当前变体）' : ''}</option>
                              {options.filter((option) => option.role !== 'SURCHARGE').map((option) => {
                                const source = itemById.get(option.id ?? '');
                                return source ? <option key={source.id} value={source.id} disabled={!source.active || source.reviewStatus === 'PRICE_PENDING'}>
                                  {OPTION_ROLE_LABELS[option.role]}：{source.name} ¥{source.price}
                                </option> : null;
                              })}
                            </select> : null}
                            {base?.kind === 'CONSUMABLE' ? <span className={`txp-stock-hint${base.inventoryItemId ? '' : ' warning'}`}>
                              {base.inventoryItemId
                                ? `关联库存 · 可用 ${inventoryItems.find((stock) => stock.id === base.inventoryItemId)?.stock ?? 0} ${base.unit}`
                                : '未关联库存，收费不扣库存'}
                            </span> : null}
                            {base?.kind === 'CONSUMABLE' ? <>
                              {base.inventoryItemId && !manual && item.purchasePriceLoading ? <span>读取采购价…</span> : null}
                              {base.inventoryItemId && !manual && !item.purchasePriceLoading && item.purchasePriceFen === undefined ? <span className="warning">采购价未登记，不能按零差率提交</span> : null}
                              {base.inventoryItemId && !manual && item.purchasePriceFen !== undefined ? <span>采购成本 ¥{money(item.purchasePriceFen / 100)}</span> : null}
                              {!base.inventoryItemId && manual ? <span className="charge-inline-hint">未关联库存；本次自主定价仍须填写原因，不会扣减库存。</span> : null}
                              {base.consumablePricingMode !== 'MANUAL' ? <label className="txp-manual-toggle"><input type="checkbox" checked={!!manualDrafts[item.key]?.enabled} onChange={(event) => {
                                const enabled = event.target.checked;
                                invalidateChargeSubmission();
                                if (!enabled && item.purchasePriceFen !== undefined) {
                                  setItems((before) => before.map((line) => line.key === item.key
                                    ? { ...line, unitPriceFen: item.purchasePriceFen!, price: item.purchasePriceFen! / 100, priceError: undefined }
                                    : line));
                                }
                                updateManualDrafts((before) => ({ ...before, [item.key]: { enabled, price: enabled ? String(item.unitPriceFen / 100) : '', reason: before[item.key]?.reason ?? '' } }));
                              }} />本次自主定价</label> : null}
                              {manual ? <span className="txp-manual-fields">
                                <input aria-label={`${item.name}本次自主单价`} type="number" min="0" step="0.01" value={manualDrafts[item.key]?.price ?? String(item.price)} disabled={saving} onChange={(event) => { invalidateChargeSubmission(); updateManualDrafts((before) => ({ ...before, [item.key]: { ...before[item.key], enabled: true, price: event.target.value, reason: before[item.key]?.reason ?? '' } })); }} />
                                <input aria-label={`${item.name}自主定价原因`} value={pricing.reason} placeholder="定价原因（必填）" disabled={saving} onChange={(event) => { invalidateChargeSubmission(); updateManualDrafts((before) => ({ ...before, [item.key]: { ...before[item.key], enabled: true, price: before[item.key]?.price ?? String(item.unitPriceFen / 100), reason: event.target.value } })); }} />
                              </span> : null}
                              {manual && pricing.valid && pricing.unitPriceFen !== undefined && item.purchasePriceFen !== undefined
                                && pricing.unitPriceFen !== item.purchasePriceFen ? <span className="warning txp-cost-variance">
                                本次自主价 ¥{money(pricing.unitPriceFen / 100)}，采购成本 ¥{money(item.purchasePriceFen / 100)}，
                                {pricing.unitPriceFen > item.purchasePriceFen ? '高于' : '低于'}成本 ¥{money(Math.abs(pricing.unitPriceFen - item.purchasePriceFen) / 100)}；请确认定价原因，耗材不得重复收费。
                              </span> : null}
                            </> : null}
                            {item.priceError ? <span className="warning">{item.priceError}</span> : null}
                          </div>;
                        })()}
                      </td>
                      <td className="txp-num">¥{pricing.valid && pricing.unitPriceFen !== undefined ? money(pricing.unitPriceFen / 100) : '待输入'}</td>
                      <td><input type="number" min={1} className="txp-input txp-input-num" value={item.quantity} onChange={(event) => patchItem(item.key, { quantity: Math.max(1, Number(event.target.value) || 1) })} /></td>
                      <td>{item.unit}</td>
                      <td><input type="number" min={0} max={100} className="txp-input txp-input-num" value={item.discount} disabled={itemById.get(item.catalogItemId ?? '')?.allowItemDiscount === false} title={itemById.get(item.catalogItemId ?? '')?.allowItemDiscount === false ? '该项目已设置为不允许单项折扣' : undefined} onChange={(event) => patchItem(item.key, { discount: Math.min(100, Math.max(0, Number(event.target.value) || 0)) })} /></td>
                      <td className="txp-num">{pricing.valid && pricing.unitPriceFen !== undefined ? `¥${money(pricing.unitPriceFen * item.quantity / 100)}` : '—'}</td>
                      <td className="txp-num txp-num-strong">¥{money((totals.itemAmountsFen[index] ?? 0) / 100)}</td>
                      <td>
                        <select className="txp-input txp-input-select" value={item.nurseId} onChange={(event) => patchItem(item.key, { nurseId: event.target.value })}>
                          <option value="">—</option>
                          {nurses.map((user) => <option key={user.id} value={user.id}>{user.name}</option>)}
                        </select>
                      </td>
                      <td>
                        <select className="txp-input txp-input-select" value={item.dentistId} onChange={(event) => patchItem(item.key, { dentistId: event.target.value })}>
                          <option value="">—</option>
                          {dentists.map((user) => <option key={user.id} value={user.id}>{user.name}</option>)}
                        </select>
                      </td>
                      <td><button type="button" className="txp-remove" aria-label={`移除 ${item.name}`} onClick={() => removeItem(item.key)}><Trash2 size={13} /></button></td>
                    </tr>
                    );
                      })}
                    </React.Fragment>
                  ))}
                  {!items.length && (
                    <tr><td colSpan={11}>
                      <div className="txp-empty">
                        <span className="txp-empty-icon">&gt;_</span>
                        <p>暂无数据</p>
                      </div>
                    </td></tr>
                  )}
                </tbody>
              </table>
            </div>

            <div className="txp-coupons" aria-label="优惠券使用说明">
              <button type="button" className="active" onClick={() => toast('项目折扣在上方“单顶折扣”和“整单折扣”中填写；生成应收单后可在收款页使用优惠券。', 'info')}>项目抵扣</button>
              <button type="button" onClick={() => toast('现金券/代金券不在划价阶段核销。点击“划价并收费”生成应收单后，在收款页的“优惠券”下拉框选择；每批收款限一张。', 'info')}>现金券</button>
              <button type="button" onClick={() => toast('折扣券需在应收单生成后的收款页选择，并由系统核对适用项目、门槛和折扣；划价阶段请使用项目或整单折扣。', 'info')}>折扣券</button>
              <span className="txp-coupon-stage-hint">优惠券在“划价并收费”后的收款页选择与核销</span>
            </div>

            <div className="txp-kind-summary" aria-label="技耗分类应收汇总">
              {kindSummaries.filter((group) => group.itemCount > 0).map((group) => (
                <span key={group.group} className={`kind-${group.group.toLowerCase()}`}>
                  <b>{group.label}</b>
                  <em>{group.itemCount} 项</em>
                  <strong>¥ {money(group.amountFen / 100)}</strong>
                </span>
              ))}
              <small>同一账单统一收费，分类金额为折扣分摊后的应收；合计以“应收金额”为准。</small>
            </div>

            <div className="txp-summary">
              <span className="txp-sum"><label><i>*</i>合计原价：</label><b>¥ {money(totals.original)}</b></span>
              <span className="txp-sum"><label><i>*</i>总计：</label><b>¥ {money(totals.single)}</b></span>
              <span className="txp-sum"><label><i>*</i>整单折扣(%)：</label><input type="number" min={0} max={100} value={wholeDiscount} disabled={saving} onChange={(event) => { invalidateChargeSubmission(); setWholeDiscount(Math.min(100, Math.max(0, Number(event.target.value) || 0))); }} /></span>
              <span className="txp-sum"><label><i>*</i>优惠金额：</label><b>¥ {money(totals.discountValue)}</b></span>
              {membership && totals.memberDiscountPercent < 100 && <span className="txp-sum txp-member-discount"><label>会员权益：</label><label className="member-discount-toggle"><input type="checkbox" checked={useMemberDiscount} disabled={saving} onChange={(event) => { invalidateChargeSubmission(); setUseMemberDiscount(event.target.checked); }} />{membership.planName} {totals.memberDiscountPercent}%</label>{(totals.memberDiscountValue + totals.packageDiscountFen) > 0 && <b>- ¥ {money(totals.memberDiscountValue + totals.packageDiscountFen)}</b>}</span>}
              {membership?.packageDiscountPercent !== undefined && useMemberDiscount && (membership.packageThresholdFen ?? 0) > 0 && totals.packageThresholdMet === false && <span className="txp-package-threshold-tip">套餐门槛未满：适用项目 ¥ {money(totals.packageEligibleBaseFen)}，还差 ¥ {money(Math.max(0, (membership.packageThresholdFen ?? 0) - totals.packageEligibleBaseFen) / 100)} 方可享受套餐折扣。</span>}
              <span className="txp-sum"><label><i>*</i>应收金额：</label><b className="txp-total">¥ {money(totals.receivable)}</b></span>
            </div>
          </section>
        </div>

        <footer className="txp-foot">
          <input className="txp-note" value={note} maxLength={200} disabled={saving} onChange={(event) => { invalidateChargeSubmission(); noteRef.current = event.target.value; setNote(event.target.value); }} placeholder="备注  请输入备注，不超过200字" />
          {submitError && <span className="txp-submit-error" role="alert">{submitError}</span>}
          <div className="txp-foot-actions">
            <button type="button" className="txp-btn" onClick={onClose}>取消</button>
            {mode === 'TREAT' && <button type="button" className="txp-btn txp-btn-ghost" disabled={saving} title="只保存处置内容，不生成应收单；如需收费请关闭后点击“收费”" onClick={() => submit(false)}><Check size={13} />保存处置（不生成账单）</button>}
            {mode === 'CHARGE' && <button type="button" className="txp-btn txp-btn-primary" disabled={saving} title="先生成或追加应收单，再进入收款页选择优惠券和支付方式" onClick={() => submit(true)}>生成应收并去收款</button>}
          </div>
        </footer>
      </div>

      {picker && (() => {
        const line = items.find((item) => item.key === picker.key);
        if (!line) return null;
        return <ToothPicker
          item={line}
          x={picker.x}
          y={picker.y}
          onApply={(tooth, region) => applyTooth(picker.key, tooth, region)}
          onSync={(tooth, region) => { syncTooth(tooth, region); toast('已把牙位同步到全部处置项目'); }}
        />;
      })()}
    </div>
  );
}

function ToothPicker({ item, x, y, onApply, onSync }: {
  item: LineItem;
  x: number;
  y: number;
  onApply: (tooth: string, region: string) => void;
  onSync: (tooth: string, region: string) => void;
}) {
  const [teeth, setTeeth] = useState<string[]>(() => parseTooth(item.tooth));
  const [region, setRegion] = useState(item.region);

  const update = (nextTeeth: string[], nextRegion: string) => {
    setTeeth(normalizeTeeth(nextTeeth));
    setRegion(nextRegion);
    onApply(normalizeTeeth(nextTeeth).join(','), nextRegion);
  };

  const toggleTooth = (code: string) => {
    update(teeth.includes(code) ? teeth.filter((item) => item !== code) : [...teeth, code], region);
  };

  const toggleRegion = (code: string) => {
    update(teeth, region.includes(code) ? region.replace(code, '') : `${region}${code}`);
  };

  return (
    <div className="txp-tooth-pop" style={{ left: x, top: y }}>
      <div className="txp-tooth-head">
        <span className="txp-tooth-mark" />
        <strong>{item.name}</strong>
        <em>¥ {item.price}</em>
      </div>
      <div className="txp-tooth-presets">
        {TOOTH_RANGES.map((range) => (
          <button type="button" key={range.label} onClick={() => update(toothRangeCodes(range), region)}>{range.label}</button>
        ))}
      </div>
      <div className="txp-tooth-chart">
        <ToothQuadrantChart value={teeth} onToggle={toggleTooth} />
      </div>
      <div className="txp-tooth-region-row">
        <span>区域：</span>
        {REGION_OPTIONS.map((option) => (
          <button key={option.code} type="button" className={region.includes(option.code) ? 'active' : ''} title={option.label} onClick={() => toggleRegion(option.code)}>{option.code}</button>
        ))}
      </div>
      <div className="txp-tooth-foot">
        <button type="button" onClick={() => update([], '')}>清除</button>
        <button type="button" onClick={() => onSync(normalizeTeeth(teeth).join(','), region)}>同步牙位</button>
      </div>
    </div>
  );
}
