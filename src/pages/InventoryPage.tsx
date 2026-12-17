import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  AlertTriangle, ArrowDownToLine, ArrowRight, ArrowUpFromLine, Boxes, CalendarClock,
  CheckCircle2, ClipboardCheck, ImagePlus, Layers, PackageOpen, Pencil, Plus, RefreshCw, ScanLine, Search, ShieldAlert,
  Trash2, Warehouse, X,
} from 'lucide-react';
import { db } from '@/data/db';
import type {
  InventoryBatch, InventoryCategory, InventoryItem, InventoryMovement, InventoryMovementType,
} from '@/domain/types';
import type { ScanLookupResult } from '@/services/inventoryService';
import {
  confirmInventoryPhotoDrafts, matchPhotoDraftCandidates, MAX_PHOTO_COUNT,
  recognizeInventoryPhotos, type InventoryPhotoDraft, type InventoryPhotoDraftFields,
  type InventoryPhotoProgress,
} from '@/services/inventoryRecognitionService';
import { useSession } from '@/services/session';
import { formatDate } from '@/services/id';
import {
  batchStatusLabel, createInventoryMovement, daysToExpiry, DEFAULT_EXPIRY_WARN_DAYS,
  expirySummary, findInventoryByScanCode, isBatchUsable, movementTypeLabel, saveInventoryItem,
  scanInbound, searchScanMaterials, setInventoryItemActive,
} from '@/services/inventoryService';
import { PatientSelect } from '@/components/PatientSelect';
import { WechatPickButton } from '@/components/WechatPickButton';
import { DateTimePicker } from '@/components/DateTimePicker';
import {
  Badge, Button, EmptyState, Field, Metric, Modal, Notice, PageHeader, useToast,
} from '@/components/ui';

const CATEGORIES: Array<{ value: InventoryCategory; label: string }> = [
  { value: 'CONSUMABLE', label: '一次性耗材' },
  { value: 'MATERIAL', label: '口腔材料' },
  { value: 'MEDICINE', label: '药品' },
  { value: 'INSTRUMENT', label: '器械 / 工具' },
  { value: 'OFFICE', label: '办公用品' },
  { value: 'OTHER', label: '其他' },
];

const categoryLabel = (category: InventoryCategory) => CATEGORIES.find((item) => item.value === category)?.label ?? category;
const yuanToFen = (value: string): number | undefined => value.trim() === '' ? undefined : Math.round(Number(value) * 100);
const movementBadge = (type: InventoryMovementType, label: string) => {
  if (type === 'IN') return <Badge tone="green">{label}</Badge>;
  if (type === 'OUT') return <Badge tone="orange">{label}</Badge>;
  if (type === 'SCRAP') return <Badge tone="red">{label}</Badge>;
  return <Badge tone="blue">{label}</Badge>;
};

type StockExpiryFilter = 'ALL' | 'WARN' | 'EXPIRED';
type BatchFilter = 'ALL' | 'USABLE' | 'WARN' | 'EXPIRED' | 'CLOSED';
type InventoryView = 'overview' | 'stock' | 'batches' | 'movements';

interface ScanProfileForm {
  sku: string;
  barcode: string;
  name: string;
  category: InventoryCategory;
  specification: string;
  unit: string;
  brand: string;
  manufacturer: string;
  approvalNo: string;
  location: string;
  purchasePrice: string;
  lowStockThreshold: string;
  expiryWarnDays: string;
  trackBatch: boolean;
}

const emptyScanProfile = (): ScanProfileForm => ({
  sku: '', barcode: '', name: '', category: 'MATERIAL', specification: '', unit: '',
  brand: '', manufacturer: '', approvalNo: '', location: '', purchasePrice: '', lowStockThreshold: '0',
  expiryWarnDays: String(DEFAULT_EXPIRY_WARN_DAYS), trackBatch: false,
});

const INVENTORY_VIEWS: InventoryView[] = ['overview', 'stock', 'batches', 'movements'];

function parseInventoryView(value?: string): InventoryView {
  return INVENTORY_VIEWS.includes(value as InventoryView) ? value as InventoryView : 'overview';
}

interface ItemForm {
  id?: string;
  sku: string;
  barcode: string;
  name: string;
  category: InventoryCategory;
  specification: string;
  brand: string;
  unit: string;
  initialStock: string;
  lowStockThreshold: string;
  upperStockThreshold: string;
  expiryWarnDays: string;
  trackBatch: boolean;
  manufacturer: string;
  approvalNo: string;
  location: string;
  supplier: string;
  purchasePrice: string;
  note: string;
}

const emptyForm = (): ItemForm => ({
  sku: '', barcode: '', name: '', category: 'CONSUMABLE', specification: '', brand: '', unit: '件',
  initialStock: '0', lowStockThreshold: '0', upperStockThreshold: '0',
  expiryWarnDays: String(DEFAULT_EXPIRY_WARN_DAYS), trackBatch: false,
  manufacturer: '', approvalNo: '', location: '', supplier: '', purchasePrice: '', note: '',
});

export default function InventoryPage() {
  const { currentUser } = useSession();
  const { toast } = useToast();
  const navigate = useNavigate();
  const { view } = useParams();
  const tab = parseInventoryView(view);
  const goToView = (next: InventoryView) => {
    if (next !== tab) navigate(`/inventory/${next}`);
  };
  const [keyword, setKeyword] = useState('');
  const [category, setCategory] = useState('ALL');
  const [lowOnly, setLowOnly] = useState(false);
  const [expiryFilter, setExpiryFilter] = useState<StockExpiryFilter>('ALL');
  const [includeInactive, setIncludeInactive] = useState(false);
  const [itemModal, setItemModal] = useState(false);
  const [itemForm, setItemForm] = useState<ItemForm>(emptyForm());
  const [saving, setSaving] = useState(false);
  const [itemError, setItemError] = useState<string | null>(null);
  const [movementItem, setMovementItem] = useState<InventoryItem | null>(null);
  const [movementType, setMovementType] = useState<InventoryMovementType>('IN');
  const [quantity, setQuantity] = useState('1');
  const [reason, setReason] = useState('');
  const [note, setNote] = useState('');
  const [batchNo, setBatchNo] = useState('');
  const [producedAt, setProducedAt] = useState('');
  const [expiryDate, setExpiryDate] = useState('');
  const [batchSupplier, setBatchSupplier] = useState('');
  const [unitCost, setUnitCost] = useState('');
  const [documentNo, setDocumentNo] = useState('');
  const [selectedBatchId, setSelectedBatchId] = useState('');
  const [patientId, setPatientId] = useState<string | undefined>(undefined);
  const [movementError, setMovementError] = useState<string | null>(null);
  const [movementSaving, setMovementSaving] = useState(false);
  const [movementConfirm, setMovementConfirm] = useState(false);
  const [movementKeyword, setMovementKeyword] = useState('');
  const [batchFilter, setBatchFilter] = useState<BatchFilter>('ALL');
  const [batchKeyword, setBatchKeyword] = useState('');
  const [scanOpen, setScanOpen] = useState(false);
  const [scanCode, setScanCode] = useState('');
  const [scanQuantity, setScanQuantity] = useState('1');
  const [scanBatchNo, setScanBatchNo] = useState('');
  const [scanProducedAt, setScanProducedAt] = useState('');
  const [scanExpiry, setScanExpiry] = useState('');
  const [scanSupplier, setScanSupplier] = useState('');
  const [scanUnitCost, setScanUnitCost] = useState('');
  const [scanDocumentNo, setScanDocumentNo] = useState('');
  const [scanNote, setScanNote] = useState('');
  const [scanMatch, setScanMatch] = useState<ScanLookupResult | null>(null);
  const [scanProfile, setScanProfile] = useState<ScanProfileForm>(emptyScanProfile());
  const [scanCandidates, setScanCandidates] = useState<ScanLookupResult[]>([]);
  const [scanSearching, setScanSearching] = useState(false);
  const [scanError, setScanError] = useState<string | null>(null);
  const [scanSaving, setScanSaving] = useState(false);
  const [scanTab, setScanTab] = useState<'code' | 'photo'>('code');
  const [photoDrafts, setPhotoDrafts] = useState<InventoryPhotoDraft[]>([]);
  const [photoRecognizing, setPhotoRecognizing] = useState(false);
  const [photoProgress, setPhotoProgress] = useState<InventoryPhotoProgress | null>(null);
  const [photoError, setPhotoError] = useState<string | null>(null);
  const [photoConfirming, setPhotoConfirming] = useState(false);
  const [photoMatchFor, setPhotoMatchFor] = useState<string | null>(null);
  const [photoMatchKeyword, setPhotoMatchKeyword] = useState('');
  const [photoMatchResults, setPhotoMatchResults] = useState<ScanLookupResult[]>([]);
  const [photoMatching, setPhotoMatching] = useState(false);
  const photoInputRef = useRef<HTMLInputElement | null>(null);

  const items = useLiveQuery(async () => db.inventoryItems.toArray(), []) ?? [];
  const movements = useLiveQuery(async () => db.inventoryMovements.orderBy('occurredAt').reverse().toArray(), []) ?? [];
  const batches = useLiveQuery(async () => db.inventoryBatches.toArray(), []) ?? [];
  const users = useLiveQuery(async () => db.users.toArray(), []) ?? [];
  const patients = useLiveQuery(async () => db.patients.toArray(), []) ?? [];

  const itemById = useMemo(() => new Map(items.map((item) => [item.id, item])), [items]);
  const userById = useMemo(() => new Map(users.map((user) => [user.id, user])), [users]);
  const patientById = useMemo(() => new Map(patients.map((patient) => [patient.id, patient])), [patients]);
  const batchesByItem = useMemo(() => {
    const map = new Map<string, InventoryBatch[]>();
    for (const batch of batches) {
      const list = map.get(batch.itemId) ?? [];
      list.push(batch);
      map.set(batch.itemId, list);
    }
    return map;
  }, [batches]);
  const summaryByItem = useMemo(
    () => new Map(items.map((item) => [item.id, expirySummary(item, batches)])),
    [items, batches],
  );

  const lowStockItems = items.filter((item) => item.active && item.stock <= item.lowStockThreshold);
  const warnItems = items.filter((item) => item.active && (summaryByItem.get(item.id)?.warnCount ?? 0) > 0);
  const usableBatches = batches.filter((batch) => isBatchUsable(batch));
  const expiredBatches = usableBatches.filter((batch) => (daysToExpiry(batch.expiryDate) ?? 0) < 0);
  const nearExpiryBatches = usableBatches.filter((batch) => {
    const item = itemById.get(batch.itemId);
    const days = daysToExpiry(batch.expiryDate);
    const warnDays = item?.expiryWarnDays && item.expiryWarnDays > 0 ? item.expiryWarnDays : DEFAULT_EXPIRY_WARN_DAYS;
    return days !== undefined && days >= 0 && days <= warnDays;
  });

  // 可视化总览：库存健康、效期分布、分类构成与预警清单。
  const activeItems = items.filter((item) => item.active);
  const overStockItems = activeItems.filter((item) => (item.upperStockThreshold ?? 0) > 0 && item.stock > (item.upperStockThreshold ?? 0));
  const normalItemCount = Math.max(0, activeItems.length - lowStockItems.length - overStockItems.length);
  const categoryStats = useMemo(() => CATEGORIES
    .map((entry) => {
      const scoped = activeItems.filter((item) => item.category === entry.value);
      return { ...entry, count: scoped.length, low: scoped.filter((item) => item.stock <= item.lowStockThreshold).length };
    })
    .filter((entry) => entry.count > 0), [activeItems]);
  const categoryMax = Math.max(1, ...categoryStats.map((entry) => entry.count));
  const batchExpiryStats = useMemo(() => {
    const stats = { expired: 0, soon: 0, warn: 0, safe: 0, unknown: 0 };
    usableBatches.forEach((batch) => {
      const item = itemById.get(batch.itemId);
      const days = daysToExpiry(batch.expiryDate);
      if (days === undefined) { stats.unknown += 1; return; }
      if (days < 0) stats.expired += 1;
      else if (days <= 30) stats.soon += 1;
      else if (days <= (item?.expiryWarnDays || DEFAULT_EXPIRY_WARN_DAYS)) stats.warn += 1;
      else stats.safe += 1;
    });
    return stats;
  }, [usableBatches, itemById]);
  const expiryAlerts = useMemo(() => usableBatches
    .filter((batch) => {
      const item = itemById.get(batch.itemId);
      const days = daysToExpiry(batch.expiryDate);
      const warnDays = item?.expiryWarnDays && item.expiryWarnDays > 0 ? item.expiryWarnDays : DEFAULT_EXPIRY_WARN_DAYS;
      return days !== undefined && days <= warnDays;
    })
    .sort((left, right) => (left.expiryDate ?? '9999-12-31').localeCompare(right.expiryDate ?? '9999-12-31'))
    .slice(0, 6), [usableBatches, itemById]);
  const lowStockRanked = useMemo(() => [...lowStockItems]
    .sort((left, right) => (left.stock / Math.max(left.lowStockThreshold, 1)) - (right.stock / Math.max(right.lowStockThreshold, 1)))
    .slice(0, 6), [lowStockItems]);
  const matchedScanItem = scanMatch?.item;
  const matchedScanMaterial = scanMatch?.material;
  const scanTrackBatch = scanProfile.trackBatch;

  const batchTotal = Math.max(1, usableBatches.length);
  const expirySlices = [
    { label: '已过期', count: batchExpiryStats.expired, color: '#e5484d' },
    { label: '30 天内', count: batchExpiryStats.soon, color: '#f0a020' },
    { label: '预警期内', count: batchExpiryStats.warn, color: '#f4c95d' },
    { label: '安全', count: batchExpiryStats.safe, color: '#14b8a6' },
    { label: '未登记效期', count: batchExpiryStats.unknown, color: '#c3ccd3' },
  ].filter((entry) => entry.count > 0);
  const donutTotal = Math.max(1, activeItems.length);
  const lowPercent = Math.round(lowStockItems.length / donutTotal * 100);
  const overPercent = Math.round(overStockItems.length / donutTotal * 100);
  const donutStyle = activeItems.length
    ? { background: `conic-gradient(#f0a020 0 ${lowPercent}%, #8b5cf6 ${lowPercent}% ${lowPercent + overPercent}%, #14b8a6 ${lowPercent + overPercent}% 100%)` }
    : undefined;

  const filteredItems = useMemo(() => {
    const query = keyword.trim().toLowerCase();
    return items.filter((item) => {
      if (!includeInactive && !item.active) return false;
      if (category !== 'ALL' && item.category !== category) return false;
      if (lowOnly && !(item.active && item.stock <= item.lowStockThreshold)) return false;
      if (expiryFilter !== 'ALL') {
        const summary = summaryByItem.get(item.id);
        if (!summary) return false;
        if (expiryFilter === 'WARN' && summary.warnCount === 0) return false;
        if (expiryFilter === 'EXPIRED' && summary.expiredCount === 0) return false;
      }
      if (query && ![item.name, item.sku, item.barcode, item.specification, item.location, item.supplier, item.manufacturer]
        .some((value) => value?.toLowerCase().includes(query))) return false;
      return true;
    }).sort((a, b) => Number(b.active) - Number(a.active) || a.name.localeCompare(b.name, 'zh-CN'));
  }, [items, keyword, category, lowOnly, expiryFilter, includeInactive, summaryByItem]);

  const filteredMovements = useMemo(() => {
    const query = movementKeyword.trim().toLowerCase();
    if (!query) return movements;
    return movements.filter((movement) => {
      const item = itemById.get(movement.itemId);
      return [item?.name, item?.sku, movement.reason, movement.note, movement.batchNo,
        movement.documentNo, movement.supplier, userById.get(movement.operatorId)?.name]
        .some((value) => value?.toLowerCase().includes(query));
    });
  }, [movements, movementKeyword, itemById, userById]);

  const filteredBatches = useMemo(() => {
    const query = batchKeyword.trim().toLowerCase();
    return usableBatches.concat(batches.filter((batch) => !isBatchUsable(batch)))
      .filter((batch) => {
        const item = itemById.get(batch.itemId);
        const days = daysToExpiry(batch.expiryDate);
        const warnDays = item?.expiryWarnDays && item.expiryWarnDays > 0 ? item.expiryWarnDays : DEFAULT_EXPIRY_WARN_DAYS;
        if (batchFilter === 'USABLE' && !isBatchUsable(batch)) return false;
        if (batchFilter === 'WARN' && !(isBatchUsable(batch) && days !== undefined && days >= 0 && days <= warnDays)) return false;
        if (batchFilter === 'EXPIRED' && !(isBatchUsable(batch) && days !== undefined && days < 0)) return false;
        if (batchFilter === 'CLOSED' && isBatchUsable(batch)) return false;
        if (query && ![item?.name, item?.sku, batch.batchNo, batch.supplier]
          .some((value) => value?.toLowerCase().includes(query))) return false;
        return true;
      })
      .sort((a, b) => (a.expiryDate ?? '9999-12-31').localeCompare(b.expiryDate ?? '9999-12-31'));
  }, [usableBatches, batches, itemById, batchKeyword, batchFilter]);

  function openCreate() {
    setItemForm(emptyForm());
    setItemError(null);
    setItemModal(true);
  }

  function openEdit(item: InventoryItem) {
    setItemForm({
      id: item.id,
      sku: item.sku,
      barcode: item.barcode ?? '',
      name: item.name,
      category: item.category,
      specification: item.specification ?? '',
      brand: item.brand ?? '',
      unit: item.unit,
      initialStock: String(item.stock),
      lowStockThreshold: String(item.lowStockThreshold),
      upperStockThreshold: String(item.upperStockThreshold ?? 0),
      expiryWarnDays: String(item.expiryWarnDays ?? DEFAULT_EXPIRY_WARN_DAYS),
      trackBatch: item.trackBatch ?? false,
      manufacturer: item.manufacturer ?? '',
      approvalNo: item.approvalNo ?? '',
      location: item.location ?? '',
      supplier: item.supplier ?? '',
      purchasePrice: item.purchasePriceFen !== undefined ? String(item.purchasePriceFen / 100) : '',
      note: item.note ?? '',
    });
    setItemError(null);
    setItemModal(true);
  }

  async function submitItem() {
    if (!currentUser) return;
    const purchasePriceFen = yuanToFen(itemForm.purchasePrice);
    if (purchasePriceFen !== undefined && (!Number.isFinite(purchasePriceFen) || purchasePriceFen < 0)) {
      setItemError('采购参考价需为不小于 0 的数字；不清楚时可留空。');
      return;
    }
    setSaving(true);
    setItemError(null);
    try {
      await saveInventoryItem({
        id: itemForm.id,
        sku: itemForm.sku,
        barcode: itemForm.barcode,
        name: itemForm.name,
        category: itemForm.category,
        specification: itemForm.specification,
        brand: itemForm.brand,
        unit: itemForm.unit,
        lowStockThreshold: Number(itemForm.lowStockThreshold || 0),
        upperStockThreshold: Number(itemForm.upperStockThreshold || 0),
        expiryWarnDays: Number(itemForm.expiryWarnDays || DEFAULT_EXPIRY_WARN_DAYS),
        trackBatch: itemForm.trackBatch,
        manufacturer: itemForm.manufacturer,
        approvalNo: itemForm.approvalNo,
        location: itemForm.location,
        supplier: itemForm.supplier,
        purchasePriceFen: purchasePriceFen ?? null,
        note: itemForm.note,
        initialStock: itemForm.id ? undefined : Number(itemForm.initialStock || 0),
      }, currentUser.id);
      toast(itemForm.id ? '物资档案已保存；库存数量请通过入库、出库、报损或盘点调整' : '物资档案已建立');
      setItemModal(false);
    } catch (error) {
      setItemError(error instanceof Error ? error.message : '保存失败');
    } finally {
      setSaving(false);
    }
  }

  function openMovement(item: InventoryItem, type: InventoryMovementType, batch?: InventoryBatch) {
    setMovementItem(item);
    setMovementType(type);
    setQuantity(type === 'ADJUST' ? String(item.stock) : batch ? String(batch.quantity) : '1');
    setReason(type === 'SCRAP' ? '过期报损' : '');
    setNote('');
    setBatchNo('');
    setProducedAt('');
    setExpiryDate('');
    setBatchSupplier(item.supplier ?? '');
    setUnitCost(type === 'IN' && item.purchasePriceFen !== undefined ? String(item.purchasePriceFen / 100) : '');
    setDocumentNo('');
    setSelectedBatchId(batch?.id ?? '');
    setPatientId(undefined);
    setMovementError(null);
    setMovementConfirm(false);
  }

  async function submitMovement() {
    if (!currentUser || !movementItem) return;
    const target = Number(quantity || 0);
    const variance = target - movementItem.stock;
    if (movementType === 'ADJUST' && !movementConfirm && Math.abs(variance) >= 10 && Math.abs(variance) >= movementItem.stock * 0.5) {
      setMovementConfirm(true);
      setMovementError(`本次盘点将把库存从 ${movementItem.stock} 调整为 ${target}（差异 ${variance > 0 ? '+' : ''}${variance}），请确认无误后再次点击「登记」。`);
      return;
    }
    const inputUnitCost = yuanToFen(unitCost);
    if (inputUnitCost !== undefined && (!Number.isFinite(inputUnitCost) || inputUnitCost < 0)) {
      setMovementError('采购单价或出库成本需为不小于 0 的数字；不清楚时可留空。');
      return;
    }
    if (movementType === 'IN' && movementItem.trackBatch && (!batchNo.trim() || !expiryDate)) {
      setMovementError('该物资按批号管理，请填写批号和有效期。');
      return;
    }
    setMovementSaving(true);
    setMovementError(null);
    try {
      await createInventoryMovement({
        itemId: movementItem.id,
        type: movementType,
        quantity: target,
        reason,
        note,
        batchNo: movementType === 'IN' ? batchNo : undefined,
        producedAt: movementType === 'IN' ? producedAt : undefined,
        expiryDate: movementType === 'IN' ? expiryDate : undefined,
        supplier: movementType === 'IN' ? batchSupplier : undefined,
        unitCostFen: movementType === 'IN' ? inputUnitCost : undefined,
        documentNo,
        patientId: movementType === 'OUT' ? patientId : undefined,
        batchId: movementType === 'OUT' || movementType === 'SCRAP' ? (selectedBatchId || undefined) : undefined,
      }, currentUser.id);
      toast(`${movementTypeLabel(movementType)}已登记，库存已更新`);
      setMovementItem(null);
    } catch (error) {
      setMovementError(error instanceof Error ? error.message : '登记失败');
    } finally {
      setMovementSaving(false);
    }
  }

  async function toggleActive(item: InventoryItem) {
    if (!currentUser) return;
    try {
      await setInventoryItemActive(item.id, !item.active, currentUser.id);
      toast(item.active ? '物资已停用，历史流水继续保留' : '物资已启用');
    } catch (error) {
      toast(error instanceof Error ? error.message : '操作失败', 'error');
    }
  }

  function openScan() {
    setScanCode('');
    setScanQuantity('1');
    setScanBatchNo('');
    setScanProducedAt('');
    setScanExpiry('');
    setScanSupplier('');
    setScanUnitCost('');
    setScanDocumentNo('');
    setScanNote('');
    setScanMatch(null);
    setScanProfile(emptyScanProfile());
    setScanCandidates([]);
    setScanError(null);
    setScanSearching(false);
    setScanTab('code');
    setPhotoDrafts([]);
    setPhotoRecognizing(false);
    setPhotoProgress(null);
    setPhotoError(null);
    setPhotoConfirming(false);
    setPhotoMatchFor(null);
    setPhotoMatchKeyword('');
    setPhotoMatchResults([]);
    setScanOpen(true);
  }

  function applyScanMatch(match: ScanLookupResult) {
    const item = match.item;
    const material = match.material;
    // 门诊已核对的库存档案优先；为空时用库房材料目录补齐。
    const firstText = (...values: Array<string | undefined>) => values.find((value) => Boolean(value?.trim()))?.trim() ?? '';
    setScanMatch(match);
    setScanProfile({
      sku: item?.sku ?? '',
      barcode: firstText(item?.barcode, material?.barcode, match.matchedBy === 'BARCODE' ? scanCode.trim() : ''),
      name: firstText(item?.name, material?.name),
      category: item?.category ?? material?.category ?? 'MATERIAL',
      specification: firstText(item?.specification, material?.specification),
      unit: firstText(item?.unit, material?.unit),
      brand: firstText(item?.brand, material?.brand),
      manufacturer: firstText(item?.manufacturer, material?.manufacturer, material?.brand),
      approvalNo: firstText(item?.approvalNo, material?.approvalNo),
      location: item?.location ?? '',
      purchasePrice: item?.purchasePriceFen !== undefined ? String(item.purchasePriceFen / 100) : '',
      lowStockThreshold: String(item?.lowStockThreshold ?? 0),
      expiryWarnDays: String(item?.expiryWarnDays ?? DEFAULT_EXPIRY_WARN_DAYS),
      trackBatch: item?.trackBatch ?? material?.category === 'MEDICINE',
    });
    setScanBatchNo(match.batch?.batchNo ?? '');
    setScanExpiry(match.batch?.expiryDate ?? '');
    setScanSupplier(firstText(item?.supplier, material?.supplier, match.batch?.supplier));
    setScanUnitCost(match.batch?.purchasePriceFen !== undefined
      ? String(match.batch.purchasePriceFen / 100)
      : item?.purchasePriceFen !== undefined ? String(item.purchasePriceFen / 100) : '');
    setScanCandidates([]);
    setScanError(null);
  }

  async function lookupScanCode() {
    const code = scanCode.trim();
    if (!code) return;
    setScanSearching(true);
    setScanError(null);
    try {
      const matched = await findInventoryByScanCode(code);
      if (matched) {
        applyScanMatch(matched);
        return;
      }
      const candidates = await searchScanMaterials(code);
      setScanMatch(null);
      setScanProfile(emptyScanProfile());
      setScanCandidates(candidates);
      if (!candidates.length) {
        setScanError(`未找到「${code}」对应的库房材料或库存物资。请检查条码，或到「库房材料」新增基础资料。`);
      }
    } finally {
      setScanSearching(false);
    }
  }

  // 无条码或只记得名称时，输入停顿后模糊检索；扫码枪回车仍走精确识别。
  useEffect(() => {
    if (!scanOpen || scanMatch || !scanCode.trim()) {
      setScanCandidates([]);
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(() => {
      setScanSearching(true);
      void searchScanMaterials(scanCode.trim())
        .then((results) => { if (!cancelled) setScanCandidates(results); })
        .finally(() => { if (!cancelled) setScanSearching(false); });
    }, 320);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [scanCode, scanOpen, scanMatch]);

  function updateScanProfile<K extends keyof ScanProfileForm>(key: K, value: ScanProfileForm[K]) {
    setScanProfile((profile) => ({ ...profile, [key]: value }));
  }

  async function submitScanInbound() {
    if (!currentUser) return;
    if (!scanMatch && !scanProfile.name.trim()) {
      setScanError('请先识别或从候选列表选择库房材料。');
      return;
    }
    if (!scanProfile.name.trim() || !scanProfile.unit.trim()) {
      setScanError('请核对物资名称和单位。');
      return;
    }
    if (!(Number(scanQuantity) > 0)) {
      setScanError('入库数量必须大于 0。');
      return;
    }
    const purchasePriceFen = yuanToFen(scanUnitCost || scanProfile.purchasePrice);
    if (purchasePriceFen !== undefined && (!Number.isFinite(purchasePriceFen) || purchasePriceFen < 0)) {
      setScanError('采购单价需为不小于 0 的数字；不清楚可留空。');
      return;
    }
    if (scanTrackBatch && (!scanBatchNo.trim() || !scanExpiry)) {
      setScanError('该物资按批号管理，请填写本次批号和有效期。');
      return;
    }
    setScanSaving(true);
    setScanError(null);
    try {
      const result = await scanInbound({
        code: scanCode,
        quantity: Number(scanQuantity),
        actorId: currentUser.id,
        materialId: scanMatch?.material?.id,
        itemId: scanMatch?.item?.id,
        sku: scanProfile.sku,
        barcode: scanProfile.barcode,
        name: scanProfile.name,
        category: scanProfile.category,
        specification: scanProfile.specification,
        unit: scanProfile.unit,
        brand: scanProfile.brand,
        manufacturer: scanProfile.manufacturer,
        approvalNo: scanProfile.approvalNo,
        location: scanProfile.location,
        purchasePriceFen,
        lowStockThreshold: Number(scanProfile.lowStockThreshold || 0),
        expiryWarnDays: Number(scanProfile.expiryWarnDays || DEFAULT_EXPIRY_WARN_DAYS),
        trackBatch: scanProfile.trackBatch,
        batchNo: scanBatchNo,
        producedAt: scanProducedAt,
        expiryDate: scanExpiry,
        documentNo: scanDocumentNo,
        supplier: scanSupplier,
        note: scanNote,
      });
      toast(`${result.createdItem ? '已自动建立物资档案并入库' : '已扫码入库'}：${result.item.name} +${Number(scanQuantity || 0)} ${result.item.unit}`);
      setScanOpen(false);
    } catch (error) {
      setScanError(error instanceof Error ? error.message : '扫码入库失败');
    } finally {
      setScanSaving(false);
    }
  }

  function updatePhotoDraft(id: string, patch: Partial<InventoryPhotoDraft>) {
    setPhotoDrafts((list) => list.map((draft) => draft.id === id ? { ...draft, ...patch, error: undefined } : draft));
  }

  function updatePhotoField(id: string, key: keyof InventoryPhotoDraftFields, value: string) {
    setPhotoDrafts((list) => list.map((draft) => draft.id === id ? { ...draft, [key]: value } as InventoryPhotoDraft : draft));
  }

  function unlinkPhotoDraft(id: string) {
    updatePhotoDraft(id, {
      itemId: undefined, materialId: undefined, matchSource: 'NONE', matchedLabel: undefined, currentStock: undefined,
    });
    setPhotoMatchFor(null);
  }

  async function handlePhotoFiles(files: FileList | File[] | null) {
    if (!files?.length || !currentUser) return;
    const images = Array.from(files).filter((file) => file.type.startsWith('image/'));
    if (!images.length) {
      setPhotoError('请选择图片文件（JPG、PNG、WebP 或 HEIC）。');
      return;
    }
    if (images.length > MAX_PHOTO_COUNT) {
      setPhotoError(`一次最多识别 ${MAX_PHOTO_COUNT} 张照片，已取前 ${MAX_PHOTO_COUNT} 张。`);
    }
    setPhotoRecognizing(true);
    setPhotoError(null);
    setPhotoProgress(null);
    try {
      const drafts = await recognizeInventoryPhotos(images.slice(0, MAX_PHOTO_COUNT), currentUser.id, setPhotoProgress);
      setPhotoDrafts((list) => [...list, ...drafts].slice(0, 50));
    } catch (error) {
      setPhotoError(error instanceof Error ? error.message : '照片识别失败，请稍后再试。');
    } finally {
      setPhotoRecognizing(false);
      setPhotoProgress(null);
      if (photoInputRef.current) photoInputRef.current.value = '';
    }
  }

  async function searchPhotoMatch(draft: InventoryPhotoDraft) {
    const keyword = photoMatchKeyword.trim() || draft.name.trim();
    if (!keyword) {
      setPhotoError('请先填写材料名称，或输入关键词搜索库房材料。');
      return;
    }
    setPhotoMatching(true);
    try {
      setPhotoMatchResults(await matchPhotoDraftCandidates(keyword));
    } finally {
      setPhotoMatching(false);
    }
  }

  function applyPhotoMatch(draftId: string, match: ScanLookupResult) {
    const item = match.item;
    const material = match.material;
    setPhotoDrafts((list) => list.map((draft) => {
      if (draft.id !== draftId) return draft;
      return {
        ...draft,
        itemId: item?.id,
        materialId: material?.id,
        matchSource: item ? 'INVENTORY' : 'MATERIAL',
        matchedLabel: item
          ? `${item.name}${item.specification ? ` · ${item.specification}` : ''}`
          : material?.name,
        currentStock: item?.stock,
        trackBatch: item?.trackBatch ?? material?.category === 'MEDICINE',
        name: draft.name || item?.name || material?.name || '',
        specification: draft.specification || item?.specification || material?.specification || '',
        unit: draft.unit || item?.unit || material?.unit || '',
        brand: draft.brand || item?.brand || material?.brand || '',
        manufacturer: draft.manufacturer || item?.manufacturer || material?.manufacturer || '',
        approvalNo: draft.approvalNo || item?.approvalNo || material?.approvalNo || '',
        barcode: draft.barcode || item?.barcode || material?.barcode || '',
        category: item?.category ?? material?.category ?? draft.category,
        error: undefined,
      };
    }));
    setPhotoMatchFor(null);
    setPhotoMatchResults([]);
    setPhotoMatchKeyword('');
  }

  async function submitPhotoInbound() {
    if (!currentUser) return;
    const selected = photoDrafts.filter((draft) => draft.selected);
    if (!selected.length) {
      setPhotoError('请至少勾选一项要入库的材料。');
      return;
    }
    setPhotoConfirming(true);
    setPhotoError(null);
    try {
      const result = await confirmInventoryPhotoDrafts(photoDrafts, currentUser.id);
      const failedIds = new Set(result.failures.map((failure) => failure.draftId));
      setPhotoDrafts((list) => list
        .filter((draft) => !draft.selected || failedIds.has(draft.id))
        .map((draft) => {
          if (!failedIds.has(draft.id)) return draft;
          const failure = result.failures.find((entry) => entry.draftId === draft.id);
          return { ...draft, selected: false, error: failure?.message ?? '入库失败' };
        }));
      if (result.succeeded) toast(`照片识别入库完成：${result.succeeded} 项已写入库存`);
      if (result.failures.length) {
        setPhotoError(`${result.failures.length} 项未入库，请按提示修改后重新确认。`);
      } else {
        setScanOpen(false);
      }
    } catch (error) {
      setPhotoError(error instanceof Error ? error.message : '照片入库失败');
    } finally {
      setPhotoConfirming(false);
    }
  }

  const expiryCell = (item: InventoryItem) => {    const summary = summaryByItem.get(item.id);
    if (!summary?.nearest) return <span className="cell-secondary">未登记</span>;
    const days = daysToExpiry(summary.nearest);
    const tone = days === undefined ? 'gray' : days < 0 ? 'red' : days <= (item.expiryWarnDays || DEFAULT_EXPIRY_WARN_DAYS) ? 'orange' : 'green';
    return (
      <div className="expiry-cell">
        <span className="nowrap">{formatDate(summary.nearest)}</span>
        <div><Badge tone={tone}>{days === undefined ? '—' : days < 0 ? `已过期 ${Math.abs(days)} 天` : `剩 ${days} 天`}</Badge></div>
      </div>
    );
  };

  const movementBatchOptions = (item: InventoryItem, type: InventoryMovementType) => {
    const list = (batchesByItem.get(item.id) ?? []).filter((batch) => isBatchUsable(batch));
    return list
      .filter((batch) => type === 'SCRAP' || (daysToExpiry(batch.expiryDate) ?? 0) >= 0)
      .sort((a, b) => (a.expiryDate ?? '9999-12-31').localeCompare(b.expiryDate ?? '9999-12-31'));
  };

  return (
    <div className="page inventory-page">
      <PageHeader
        title="库房管理"
        description="本机物资库存台账，按批号与有效期追溯出入库；入库、出库、报损与盘点均保留流水。不含采购订单、应付金额与召回管理。"
        actions={<>
          <Button icon={<ScanLine size={15} />} onClick={openScan}>扫码入库</Button>
          <Button variant="primary" icon={<Plus size={15} />} onClick={openCreate}>新建物资</Button>
        </>}
      />

      <div className="metric-grid metric-grid-4">
        <Metric label="启用物资" value={items.filter((item) => item.active).length} unit="种" hint={`全部档案 ${items.length} 种`} />
        <Metric label="库存预警" value={lowStockItems.length} unit="种" tone={lowStockItems.length ? 'orange' : 'green'} hint="库存 ≤ 低库存阈值" />
        <Metric
          label="近效期批次"
          value={nearExpiryBatches.length}
          unit="批"
          tone={nearExpiryBatches.length ? 'orange' : 'green'}
          hint={`按物资预警天数（默认 ${DEFAULT_EXPIRY_WARN_DAYS} 天）`}
        />
        <Metric
          label="已过期批次"
          value={expiredBatches.length}
          unit="批"
          tone={expiredBatches.length ? 'red' : 'green'}
          hint="过期批次禁止出库，请报损"
        />
      </div>

      {tab !== 'overview' && lowStockItems.length > 0 && (
        <Notice tone="orange" icon={<AlertTriangle size={16} />}>
          <strong>{lowStockItems.length} 种物资达到补货提醒：</strong>
          {lowStockItems.slice(0, 5).map((item) => `${item.name} ${item.stock}${item.unit}`).join('；')}
          {lowStockItems.length > 5 ? ` 等 ${lowStockItems.length} 种。` : '。'}
          <button className="notice-link" onClick={() => { setLowOnly(true); setExpiryFilter('ALL'); goToView('stock'); }}>只看预警</button>
        </Notice>
      )}

      {tab !== 'overview' && expiredBatches.length > 0 && (
        <Notice tone="red" icon={<ShieldAlert size={16} />}>
          <strong>{expiredBatches.length} 个批次已超过有效期：</strong>
          {expiredBatches.slice(0, 4).map((batch) => `${itemById.get(batch.itemId)?.name ?? '未知物资'}（${batch.batchNo}，${formatDate(batch.expiryDate)}）`).join('；')}
          {expiredBatches.length > 4 ? ` 等 ${expiredBatches.length} 批。` : '。'}
          过期产品不得出库，请移入不合格区并登记报损。
          <button className="notice-link" onClick={() => { setBatchFilter('EXPIRED'); goToView('batches'); }}>去报损</button>
        </Notice>
      )}

      {tab !== 'overview' && expiredBatches.length === 0 && warnItems.length > 0 && (
        <Notice tone="orange" icon={<CalendarClock size={16} />}>
          <strong>{warnItems.length} 种物资存在近效期批次：</strong>
          {warnItems.slice(0, 5).map((item) => `${item.name}（最近 ${formatDate(summaryByItem.get(item.id)?.nearest)}）`).join('；')}
          {warnItems.length > 5 ? ` 等 ${warnItems.length} 种。` : '。'}
          建议优先使用或联系供货者退换。
          <button className="notice-link" onClick={() => { setExpiryFilter('WARN'); goToView('stock'); }}>查看近效期</button>
        </Notice>
      )}

      {tab === 'overview' && (
        <>
          {!items.length ? (
            <EmptyState
              icon={<PackageOpen size={30} />}
              title="库房还没有物资档案"
              description="先建立物资档案和实际库存，这里会自动生成库存健康、效期分布与预警视图；已有条码时也可以直接用「扫码入库」识别。"
              action={<Button variant="primary" icon={<Plus size={15} />} onClick={openCreate}>新建第一种物资</Button>}
            />
          ) : (
            <>
              <div className="inventory-visual-row">
                <section className="card inventory-visual-card">
                  <div className="card-header">
                    <div><div className="card-title">库存健康</div><span className="card-extra">按低库存阈值与库存上限判断</span></div>
                    <Badge tone="gray">{activeItems.length} 种</Badge>
                  </div>
                  <div className="inventory-health-body">
                    <div className="inventory-donut" style={donutStyle}>
                      <div className="inventory-donut-hole"><strong>{normalItemCount}</strong><span>库存正常</span></div>
                    </div>
                    <ul className="inventory-legend">
                      <li><i style={{ background: '#14b8a6' }} /><span>正常</span><strong>{normalItemCount}</strong></li>
                      <li><i style={{ background: '#f0a020' }} /><span>低库存</span><strong>{lowStockItems.length}</strong></li>
                      <li><i style={{ background: '#8b5cf6' }} /><span>超上限</span><strong>{overStockItems.length}</strong></li>
                    </ul>
                  </div>
                </section>

                <section className="card inventory-visual-card">
                  <div className="card-header">
                    <div><div className="card-title">效期分布</div><span className="card-extra">按在库批次剩余天数统计</span></div>
                    <Badge tone={batchExpiryStats.expired ? 'red' : 'green'}>{usableBatches.length} 批</Badge>
                  </div>
                  <div className="inventory-stack-bar">
                    {usableBatches.length === 0
                      ? <i className="is-empty" style={{ width: '100%' }} />
                      : expirySlices.map((entry) => (
                        <i
                          key={entry.label}
                          title={`${entry.label} ${entry.count} 批`}
                          style={{ width: `${entry.count / batchTotal * 100}%`, background: entry.color }}
                        />
                      ))}
                  </div>
                  <ul className="inventory-legend inventory-legend-grid">
                    {expirySlices.map((entry) => (
                      <li key={entry.label}><i style={{ background: entry.color }} /><span>{entry.label}</span><strong>{entry.count}</strong></li>
                    ))}
                    {!expirySlices.length && <li className="cell-secondary">暂无批次效期数据，入库时登记批号与有效期即可追踪。</li>}
                  </ul>
                </section>
              </div>

              <div className="inventory-visual-row">
                <section className="card inventory-visual-card">
                  <div className="card-header">
                    <div><div className="card-title">低库存物资</div><span className="card-extra">库存 ≤ 下限，建议尽快补货</span></div>
                    <Button size="sm" variant="ghost" onClick={() => goToView('stock')}>查看台账 <ArrowRight size={13} /></Button>
                  </div>
                  {lowStockRanked.length ? (
                    <div className="inventory-alert-list">
                      {lowStockRanked.map((item) => {
                        const threshold = Math.max(item.lowStockThreshold, 1);
                        const percent = Math.min(100, Math.round(item.stock / threshold * 100));
                        return (
                          <div key={item.id} className="inventory-alert-item">
                            <div className="inventory-alert-main">
                              <strong>{item.name}</strong>
                              <span>{item.stock} / {item.lowStockThreshold} {item.unit}</span>
                            </div>
                            <div className="inventory-stock-track"><i style={{ width: `${percent}%` }} /></div>
                            <Badge tone="orange">缺 {Math.max(0, item.lowStockThreshold - item.stock)} {item.unit}</Badge>
                          </div>
                        );
                      })}
                    </div>
                  ) : <p className="inventory-empty-line">当前没有低于下限的物资。</p>}
                </section>

                <section className="card inventory-visual-card">
                  <div className="card-header">
                    <div><div className="card-title">效期预警</div><span className="card-extra">已过期批次禁止出库，请及时报损</span></div>
                    <Button size="sm" variant="ghost" onClick={() => goToView('batches')}>查看批次 <ArrowRight size={13} /></Button>
                  </div>
                  {expiryAlerts.length ? (
                    <div className="inventory-alert-list">
                      {expiryAlerts.map((batch) => {
                        const item = itemById.get(batch.itemId);
                        const days = daysToExpiry(batch.expiryDate);
                        const expired = (days ?? 0) < 0;
                        return (
                          <div key={batch.id} className={`inventory-expiry-item${expired ? ' is-expired' : ''}`}>
                            <div className="inventory-expiry-main">
                              <strong>{item?.name ?? '已删除物资'}</strong>
                              <span>批号 {batch.batchNo} · {batch.expiryDate ? formatDate(batch.expiryDate) : '未填写效期'} · 余 {batch.quantity} {item?.unit}</span>
                            </div>
                            <Badge tone={expired ? 'red' : 'orange'}>
                              {days === undefined ? '—' : expired ? `已过期 ${Math.abs(days)} 天` : `剩 ${days} 天`}
                            </Badge>
                          </div>
                        );
                      })}
                    </div>
                  ) : <p className="inventory-empty-line">当前没有近效期或过期批次。</p>}
                </section>
              </div>

              <div className="inventory-visual-row">
                <section className="card inventory-visual-card">
                  <div className="card-header">
                    <div><div className="card-title">分类构成</div><span className="card-extra">按启用物资数量统计，橙色为其中低库存</span></div>
                  </div>
                  <div className="inventory-cat-chart">
                    {categoryStats.map((entry) => (
                      <div key={entry.value} className="inventory-cat-row">
                        <span className="inventory-cat-name">{entry.label}</span>
                        <div className="inventory-cat-track">
                          <i style={{ width: `${entry.count / categoryMax * 100}%` }} />
                          {!!entry.low && <b style={{ width: `${entry.low / categoryMax * 100}%` }} />}
                        </div>
                        <strong>{entry.count}</strong>
                      </div>
                    ))}
                  </div>
                </section>

                <section className="card inventory-visual-card">
                  <div className="card-header">
                    <div><div className="card-title">最近出入库</div><span className="card-extra">按发生时间倒序</span></div>
                    <Button size="sm" variant="ghost" onClick={() => goToView('movements')}>全部流水 <ArrowRight size={13} /></Button>
                  </div>
                  {movements.length ? (
                    <div className="inventory-flow-list">
                      {movements.slice(0, 6).map((movement) => {
                        const item = itemById.get(movement.itemId);
                        return (
                          <div key={movement.id} className="inventory-flow-item">
                            <span className={`inventory-flow-icon ${movement.type.toLowerCase()}`}>
                              {movement.type === 'IN' ? <ArrowDownToLine size={13} />
                                : movement.type === 'OUT' ? <ArrowUpFromLine size={13} />
                                  : movement.type === 'SCRAP' ? <Trash2 size={13} /> : <ClipboardCheck size={13} />}
                            </span>
                            <div className="inventory-flow-main">
                              <strong>{item?.name ?? '已删除物资'}</strong>
                              <span>{formatDate(movement.occurredAt, true)} · {movement.reason}</span>
                            </div>
                            <strong className={movement.quantity < 0 ? 'text-orange' : movement.quantity > 0 ? 'text-green' : ''}>
                              {movement.quantity > 0 ? '+' : ''}{movement.quantity} {item?.unit}
                            </strong>
                          </div>
                        );
                      })}
                    </div>
                  ) : <p className="inventory-empty-line">暂无出入库流水。</p>}
                </section>
              </div>
            </>
          )}
        </>
      )}

      {tab === 'stock' && (
        <section className="card table-card">
          <div className="filter-bar">
            <div className="search-input">
              <Search size={15} />
              <input value={keyword} onChange={(e) => setKeyword(e.target.value)} placeholder="物资名称 / 条码 / 编号 / 规格 / 库位 / 厂家" aria-label="搜索库存物资" />
            </div>
            <select className="select" value={category} onChange={(e) => setCategory(e.target.value)} aria-label="物资分类">
              <option value="ALL">全部分类</option>
              {CATEGORIES.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}
            </select>
            <select className="select" value={expiryFilter} onChange={(e) => setExpiryFilter(e.target.value as StockExpiryFilter)} aria-label="有效期筛选">
              <option value="ALL">全部效期</option>
              <option value="WARN">仅近效期</option>
              <option value="EXPIRED">仅已过期</option>
            </select>
            <label className="checkbox-line"><input type="checkbox" checked={lowOnly} onChange={(e) => setLowOnly(e.target.checked)} />仅低库存</label>
            <label className="checkbox-line"><input type="checkbox" checked={includeInactive} onChange={(e) => setIncludeInactive(e.target.checked)} />含已停用</label>
            <Button variant="ghost" size="sm" onClick={() => { setKeyword(''); setCategory('ALL'); setLowOnly(false); setExpiryFilter('ALL'); setIncludeInactive(false); }}>重置</Button>
          </div>

          {filteredItems.length === 0 ? (
            <EmptyState
              icon={<PackageOpen size={30} />}
              title={items.length ? '没有符合条件的物资' : '库房还没有物资档案'}
              description={items.length ? '请调整搜索词或筛选条件。' : '先建立物资档案和实际库存，再登记入库、出库或盘点。这里不会自动生成虚构商品。'}
              action={!items.length ? <Button variant="primary" icon={<Plus size={15} />} onClick={openCreate}>新建第一种物资</Button> : undefined}
            />
          ) : (
            <div className="table-wrap">
              <table className="data-table inventory-table">
                <thead><tr>
                  <th>物资编号</th><th>名称 / 规格</th><th>分类</th><th>库位 / 供货者</th>
                  <th className="number-cell">当前库存</th><th>最近效期</th><th>状态</th><th>操作</th>
                </tr></thead>
                <tbody>
                  {filteredItems.map((item) => {
                    const low = item.active && item.stock <= item.lowStockThreshold;
                    const over = item.active && (item.upperStockThreshold ?? 0) > 0 && item.stock > (item.upperStockThreshold ?? 0);
                    return (
                      <tr key={item.id} className={!item.active ? 'row-inactive' : undefined}>
                        <td className="mono">{item.sku}</td>
                        <td>
                          <button className="table-primary-link" onClick={() => openEdit(item)}>{item.name}</button>
                          <div className="cell-secondary">{item.specification || '未填写规格'}{item.trackBatch ? ' · 批号管理' : ''}</div>
                        </td>
                        <td>{categoryLabel(item.category)}</td>
                        <td>{item.location || '—'}<div className="cell-secondary">{item.supplier || item.manufacturer || ''}</div></td>
                        <td className={`number-cell stock-number ${low ? 'stock-low' : ''}`}>
                          {item.stock}<span className="stock-unit"> {item.unit}</span>
                          <div>
                            {low && <Badge tone="orange">需补货</Badge>}
                            {over && <Badge tone="purple">超上限</Badge>}
                          </div>
                          <div className="cell-secondary">下限 {item.lowStockThreshold}{(item.upperStockThreshold ?? 0) > 0 ? ` / 上限 ${item.upperStockThreshold}` : ''} {item.unit}</div>
                        </td>
                        <td>{expiryCell(item)}</td>
                        <td><Badge tone={item.active ? 'green' : 'gray'}>{item.active ? '启用' : '已停用'}</Badge></td>
                        <td><div className="table-actions">
                          <Button size="sm" icon={<ArrowDownToLine size={13} />} disabled={!item.active} onClick={() => openMovement(item, 'IN')}>入库</Button>
                          <Button size="sm" icon={<ArrowUpFromLine size={13} />} disabled={!item.active} onClick={() => openMovement(item, 'OUT')}>出库</Button>
                          <Button size="sm" icon={<ClipboardCheck size={13} />} disabled={!item.active} onClick={() => openMovement(item, 'ADJUST')}>盘点</Button>
                          <Button size="sm" variant="ghost" icon={<Pencil size={13} />} onClick={() => openEdit(item)}>编辑</Button>
                          <Button size="sm" variant="link" onClick={() => void toggleActive(item)}>{item.active ? '停用' : '启用'}</Button>
                        </div></td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}

      {tab === 'batches' && (
        <section className="card table-card">
          <div className="filter-bar">
            <div className="search-input">
              <Search size={15} />
              <input value={batchKeyword} onChange={(e) => setBatchKeyword(e.target.value)} placeholder="物资 / 批号 / 供货者" aria-label="搜索批次" />
            </div>
            <select className="select" value={batchFilter} onChange={(e) => setBatchFilter(e.target.value as BatchFilter)} aria-label="批次筛选">
              <option value="ALL">全部批次</option>
              <option value="USABLE">仅可用</option>
              <option value="WARN">仅近效期</option>
              <option value="EXPIRED">仅已过期</option>
              <option value="CLOSED">已用完 / 已报损</option>
            </select>
            <Button variant="ghost" size="sm" onClick={() => { setBatchKeyword(''); setBatchFilter('ALL'); }}>重置</Button>
          </div>
          {filteredBatches.length === 0 ? (
            <EmptyState
              icon={<Layers size={30} />}
              title={batches.length ? '没有符合条件的批次' : '还没有登记批次'}
              description={batches.length ? '请调整搜索词或筛选条件。' : '在库存台账点击「入库」时可填写批号、生产日期与有效期；按批号管理的物资必须登记批次。'}
            />
          ) : (
            <div className="table-wrap">
              <table className="data-table">
                <thead><tr>
                  <th>物资</th><th>批号</th><th>生产日期</th><th>有效期</th>
                  <th className="number-cell">剩余数量</th><th className="number-cell">入库数量</th>
                  <th>供货者</th><th>入库时间</th><th>状态</th><th>操作</th>
                </tr></thead>
                <tbody>
                  {filteredBatches.map((batch) => {
                    const item = itemById.get(batch.itemId);
                    const days = daysToExpiry(batch.expiryDate);
                    const usable = isBatchUsable(batch);
                    const tone = !usable ? 'gray' : days !== undefined && days < 0 ? 'red'
                      : days !== undefined && days <= (item?.expiryWarnDays || DEFAULT_EXPIRY_WARN_DAYS) ? 'orange' : 'green';
                    return (
                      <tr key={batch.id} className={batch.status !== 'ACTIVE' ? 'row-inactive' : undefined}>
                        <td>{item?.name ?? '已删除物资'}<div className="cell-secondary mono">{item?.sku ?? batch.itemId}</div></td>
                        <td className="mono">{batch.batchNo}</td>
                        <td className="nowrap">{batch.producedAt ? formatDate(batch.producedAt) : '—'}</td>
                        <td className="nowrap">
                          {batch.expiryDate ? formatDate(batch.expiryDate) : '未填写'}
                          {days !== undefined && <div className="cell-secondary">{days < 0 ? `已过期 ${Math.abs(days)} 天` : `剩 ${days} 天`}</div>}
                        </td>
                        <td className="number-cell strong">{batch.quantity} {item?.unit}</td>
                        <td className="number-cell">{batch.receivedQuantity}</td>
                        <td>{batch.supplier || '—'}</td>
                        <td className="nowrap">{formatDate(batch.receivedAt)}</td>
                        <td><Badge tone={tone}>{batchStatusLabel(batch)}</Badge></td>
                        <td>
                          <Button
                            size="sm"
                            variant="ghost"
                            icon={<Trash2 size={13} />}
                            disabled={!usable || !item?.active}
                            onClick={() => item && openMovement(item, 'SCRAP', batch)}
                          >报损</Button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}

      {tab === 'movements' && (
        <section className="card table-card">
          <div className="filter-bar">
            <div className="search-input"><Search size={15} /><input value={movementKeyword} onChange={(e) => setMovementKeyword(e.target.value)} placeholder="物资 / 批号 / 单号 / 原因 / 操作人" aria-label="搜索库存流水" /></div>
            <Button variant="ghost" size="sm" onClick={() => setMovementKeyword('')}>重置</Button>
          </div>
          {filteredMovements.length === 0 ? (
            <EmptyState icon={<Warehouse size={30} />} title={movements.length ? '没有符合条件的流水' : '暂无出入库流水'} description="新建物资时的期初库存，以及后续入库、出库、报损和盘点都会显示在这里。" />
          ) : (
            <div className="table-wrap">
              <table className="data-table">
                <thead><tr><th>发生时间</th><th>物资</th><th>类型</th><th className="number-cell">变动数量</th><th className="number-cell">变动前</th><th className="number-cell">变动后</th><th>批号 / 效期</th><th>原因 / 备注</th><th>操作人</th></tr></thead>
                <tbody>
                  {filteredMovements.map((movement: InventoryMovement) => {
                    const item = itemById.get(movement.itemId);
                    const patient = movement.patientId ? patientById.get(movement.patientId) : undefined;
                    return <tr key={movement.id}>
                      <td className="nowrap">{formatDate(movement.occurredAt, true)}</td>
                      <td>{item?.name ?? '已删除物资'}<div className="cell-secondary mono">{item?.sku ?? movement.itemId}</div></td>
                      <td>{movementBadge(movement.type, movementTypeLabel(movement.type))}</td>
                      <td className={`number-cell ${movement.quantity < 0 ? 'text-orange' : movement.quantity > 0 ? 'text-green' : ''}`}>{movement.quantity > 0 ? '+' : ''}{movement.quantity} {item?.unit}</td>
                      <td className="number-cell">{movement.stockBefore}</td>
                      <td className="number-cell strong">{movement.stockAfter}</td>
                      <td>{movement.batchNo || '—'}{movement.expiryDate && <div className="cell-secondary">效期 {formatDate(movement.expiryDate)}</div>}</td>
                      <td>
                        {movement.reason}
                        {movement.documentNo && <div className="cell-secondary">单据：{movement.documentNo}</div>}
                        {movement.supplier && <div className="cell-secondary">供货：{movement.supplier}</div>}
                        {patient && <div className="cell-secondary">患者：{patient.name}（{patient.chartNo}）</div>}
                        {movement.note && <div className="cell-secondary">{movement.note}</div>}
                      </td>
                      <td>{userById.get(movement.operatorId)?.name ?? '未知员工'}</td>
                    </tr>;
                  })}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}

      <Modal
        open={itemModal}
        onClose={() => setItemModal(false)}
        title={itemForm.id ? '编辑物资档案' : '新建物资档案'}
        width={720}
        description={itemForm.id ? '档案编辑不会直接改变库存；数量变动请使用入库、出库、报损或盘点。' : '期初库存只在新建时录入，并自动生成一条盘点流水；批号请通过入库登记。'}
        footer={<><Button onClick={() => setItemModal(false)}>取消</Button><Button variant="primary" loading={saving} onClick={() => void submitItem()}>保存物资</Button></>}
      >
        {itemError && <Notice tone="red">{itemError}</Notice>}
        <div className="form-grid form-grid-2">
          <Field label="物资编号" required><input className="input" value={itemForm.sku} onChange={(e) => setItemForm({ ...itemForm, sku: e.target.value })} placeholder="如 CONS-GLOVE-M" /></Field>
          <Field label="商品条码 / UDI-DI" hint="扫码入库时优先识别；与内部物资编号分开保存。"><input className="input" value={itemForm.barcode} onChange={(e) => setItemForm({ ...itemForm, barcode: e.target.value })} placeholder="扫描商品包装条码或输入编号" /></Field>
          <Field label="物资名称" required><input className="input" value={itemForm.name} onChange={(e) => setItemForm({ ...itemForm, name: e.target.value })} placeholder="如 一次性检查手套" /></Field>
          <Field label="品牌"><input className="input" value={itemForm.brand} onChange={(e) => setItemForm({ ...itemForm, brand: e.target.value })} placeholder="如 3M ESPE" /></Field>
          <Field label="分类" required><select className="select" value={itemForm.category} onChange={(e) => setItemForm({ ...itemForm, category: e.target.value as InventoryCategory })}>{CATEGORIES.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}</select></Field>
          <Field label="规格 / 型号"><input className="input" value={itemForm.specification} onChange={(e) => setItemForm({ ...itemForm, specification: e.target.value })} placeholder="如 M 码 / 100 只盒" /></Field>
          <Field label="单位" required><input className="input" value={itemForm.unit} onChange={(e) => setItemForm({ ...itemForm, unit: e.target.value })} placeholder="件 / 盒 / 瓶 / 包" /></Field>
          <Field label="生产企业" hint="进货查验记录需可追溯到生产企业。"><input className="input" value={itemForm.manufacturer} onChange={(e) => setItemForm({ ...itemForm, manufacturer: e.target.value })} placeholder="如 某某医疗器械有限公司" /></Field>
          <Field label="注册证 / 备案编号"><input className="input" value={itemForm.approvalNo} onChange={(e) => setItemForm({ ...itemForm, approvalNo: e.target.value })} placeholder="如 苏械注准2024xxxxxx" /></Field>
          <Field label="低库存阈值" hint="库存小于或等于该值时提醒；0 表示仅零库存提醒。"><input className="input" type="number" min="0" step="0.001" value={itemForm.lowStockThreshold} onChange={(e) => setItemForm({ ...itemForm, lowStockThreshold: e.target.value })} /></Field>
          <Field label="库存上限" hint="超过时提示积压；0 表示不限制。"><input className="input" type="number" min="0" step="0.001" value={itemForm.upperStockThreshold} onChange={(e) => setItemForm({ ...itemForm, upperStockThreshold: e.target.value })} /></Field>
          <Field label="有效期预警天数" hint="默认 90 天，剩余天数小于该值时提示近效期。"><input className="input" type="number" min="0" step="1" value={itemForm.expiryWarnDays} onChange={(e) => setItemForm({ ...itemForm, expiryWarnDays: e.target.value })} /></Field>
          {!itemForm.id && <Field label="期初库存"><input className="input" type="number" min="0" step="0.001" value={itemForm.initialStock} onChange={(e) => setItemForm({ ...itemForm, initialStock: e.target.value })} /></Field>}
          <Field label="存放库位"><input className="input" value={itemForm.location} onChange={(e) => setItemForm({ ...itemForm, location: e.target.value })} placeholder="如 一楼耗材柜 A02" /></Field>
          <Field label="默认供货者"><input className="input" value={itemForm.supplier} onChange={(e) => setItemForm({ ...itemForm, supplier: e.target.value })} /></Field>
          <Field label="采购参考价（元 / 基本单位）" hint="仅作未知批次成本时的回退参考；实际成本以每次入库单价为准，不向患者公开。">
            <input className="input" type="number" min="0" step="0.0001" value={itemForm.purchasePrice} onChange={(e) => setItemForm({ ...itemForm, purchasePrice: e.target.value })} placeholder="未知可留空" />
          </Field>
          <Field label="批号管理" className="form-span-2" hint="开启后入库必须登记批号与有效期，出库按近效期先出自动扣减批次。">
            <label className="checkbox-line">
              <input type="checkbox" checked={itemForm.trackBatch} onChange={(e) => setItemForm({ ...itemForm, trackBatch: e.target.checked })} />
              按批号和有效期管理该物资
            </label>
          </Field>
          <Field label="备注" className="form-span-2"><textarea className="textarea" rows={2} value={itemForm.note} onChange={(e) => setItemForm({ ...itemForm, note: e.target.value })} placeholder="可选；不记录敏感采购价格" /></Field>
        </div>
      </Modal>

      <Modal
        open={!!movementItem}
        onClose={() => setMovementItem(null)}
        title={`${movementTypeLabel(movementType)} · ${movementItem?.name ?? ''}`}
        width={620}
        description={movementItem
          ? `当前库存 ${movementItem.stock} ${movementItem.unit}；操作人：${currentUser?.name ?? ''}。${movementItem.trackBatch ? '该物资按批号管理。' : ''}`
          : undefined}
        footer={<><Button onClick={() => setMovementItem(null)}>取消</Button><Button variant="primary" loading={movementSaving} onClick={() => void submitMovement()}>确认登记</Button></>}
      >
        {movementError && <Notice tone="red">{movementError}</Notice>}
        <div className="form-grid form-grid-2">
          <Field label={movementType === 'ADJUST' ? '盘点后的实际库存' : `${movementTypeLabel(movementType)}数量`} required>
            <input className="input" type="number" min="0" step="0.001" autoFocus value={quantity} onChange={(e) => setQuantity(e.target.value)} />
          </Field>
          <Field label="原因" required>
            <input className="input" value={reason} onChange={(e) => setReason(e.target.value)} placeholder={
              movementType === 'IN' ? '如 采购到货 / 退回入库'
                : movementType === 'OUT' ? '如 临床领用 / 损耗'
                  : movementType === 'SCRAP' ? '如 过期报损 / 破损报废'
                    : '如 月末盘点，账实核对'
            } />
          </Field>

          {movementType === 'IN' && (
            <>
              <Field label={`批号${movementItem?.trackBatch ? '' : '（可选）'}`} required={movementItem?.trackBatch}>
                <input className="input" value={batchNo} onChange={(e) => setBatchNo(e.target.value)} placeholder="如 20250301" />
              </Field>
              <Field label="有效期" required={movementItem?.trackBatch}>
                <DateTimePicker className="input" trigger="input" value={expiryDate} onChange={(next) => setExpiryDate(next)} />
              </Field>
              <Field label="生产日期"><DateTimePicker className="input" trigger="input" value={producedAt} onChange={(next) => setProducedAt(next)} /></Field>
              <Field label="供货者"><input className="input" value={batchSupplier} onChange={(e) => setBatchSupplier(e.target.value)} placeholder="随货同行单上的供货企业" /></Field>
              <Field label="本次采购单价（元 / 基本单位）" hint="写入本次批次成本；不清楚可留空，不会按 0 元处理。">
                <input className="input" type="number" min="0" step="0.0001" value={unitCost} onChange={(e) => setUnitCost(e.target.value)} placeholder="如 12.50" />
              </Field>
            </>
          )}

          {(movementType === 'OUT' || movementType === 'SCRAP') && movementItem && (
            <Field
              label={movementType === 'SCRAP' ? '报损批次' : '指定批次'}
              className="form-span-2"
              hint={movementType === 'OUT' ? '选择「自动分配」时按近效期先出；已过期批次不会用于出库。' : '报损会扣减该批次数量并标记为已报损。'}
            >
              <select className="select" value={selectedBatchId} onChange={(e) => setSelectedBatchId(e.target.value)}>
                <option value="">{movementType === 'OUT' ? '按近效期自动分配' : '自动选择（含过期批次）'}</option>
                {movementBatchOptions(movementItem, movementType).map((batch) => (
                  <option key={batch.id} value={batch.id}>
                    {batch.batchNo} · 余 {batch.quantity} · 效期 {batch.expiryDate ? formatDate(batch.expiryDate) : '未填写'}
                  </option>
                ))}
              </select>
            </Field>
          )}

          {movementType === 'OUT' && (
            <Field label="领用患者" className="form-span-2" hint="用于临床使用追溯，非患者领用可留空。">
              <PatientSelect value={patientId} onChange={setPatientId} allowEmpty placeholder="可选：输入姓名或门诊编号关联患者" />
            </Field>
          )}

          {movementType !== 'ADJUST' && (
            <Field label="单据号" className="form-span-2" hint="采购单、随货同行单或领用单编号，便于追溯。">
              <input className="input" value={documentNo} onChange={(e) => setDocumentNo(e.target.value)} placeholder="可选" />
            </Field>
          )}

          <Field label="备注" className="form-span-2">
            <textarea className="textarea" rows={2} value={note} onChange={(e) => setNote(e.target.value)} placeholder="可选" />
          </Field>
          {movementType === 'ADJUST' && movementItem?.trackBatch && (
            <Notice tone="blue">盘点只调整总量，不改变批次剩余数量；批号库存请通过入库、出库或报损维护。</Notice>
          )}
        </div>
      </Modal>

      <Modal
        open={scanOpen}
        onClose={() => !scanSaving && setScanOpen(false)}
        title="扫码入库"
        width={820}
        description="扫码或输入名称快速入库；也可以上传多张照片识别后逐项确认。优先调取「库房材料」基础资料；目录只提供档案信息，不代表现有库存。"
        footer={scanTab === 'code' ? <>
          <span className="inventory-scan-footer-hint">确认后写入入库流水并更新库存，基础档案不会重复增加库存。</span>
          <Button onClick={() => setScanOpen(false)} disabled={scanSaving}>取消</Button>
          <Button variant="primary" loading={scanSaving} disabled={!scanMatch} onClick={() => void submitScanInbound()}>确认入库</Button>
        </> : <>
          <span className="inventory-scan-footer-hint">识别结果仅为待确认草稿；勾选并确认后才写入库存与流水。</span>
          <Button onClick={() => setScanOpen(false)} disabled={photoConfirming}>取消</Button>
          <Button
            variant="primary"
            loading={photoConfirming}
            disabled={!photoDrafts.some((draft) => draft.selected)}
            onClick={() => void submitPhotoInbound()}
          >
            确认入库（{photoDrafts.filter((draft) => draft.selected).length}）
          </Button>
        </>}
      >
        <div className="inventory-scan-mode" role="tablist" aria-label="入库方式">
          <button type="button" role="tab" aria-selected={scanTab === 'code'} className={scanTab === 'code' ? 'active' : ''} onClick={() => setScanTab('code')}>
            <ScanLine size={15} /> 扫码 / 搜索入库
          </button>
          <button type="button" role="tab" aria-selected={scanTab === 'photo'} className={scanTab === 'photo' ? 'active' : ''} onClick={() => setScanTab('photo')}>
            <ImagePlus size={15} /> 照片识别入库{photoDrafts.length ? `（${photoDrafts.length}）` : ''}
          </button>
        </div>

        {scanTab === 'code' && (<>
        <div className="inventory-scan-step-title">
          <span>1</span>
          <div><strong>识别材料</strong><small>扫码枪扫描后回车；无条码时可搜索并从候选列表选择。</small></div>
        </div>
        <Field label="商品条码 / 物资编号 / 材料名称" required>
          <div className="inventory-scan-search">
            <ScanLine size={18} />
            <input
              className="input"
              autoFocus
              value={scanCode}
              onChange={(event) => {
                const value = event.target.value;
                setScanCode(value);
                if (scanMatch) {
                  setScanMatch(null);
                  setScanProfile(emptyScanProfile());
                }
                setScanError(null);
              }}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                  event.preventDefault();
                  void lookupScanCode();
                }
              }}
              placeholder="扫码，或输入「3M粘接剂」「Single Bond」「A2 4g」"
              aria-label="扫码或搜索库房材料"
            />
            <Button size="sm" loading={scanSearching} onClick={() => void lookupScanCode()}>识别</Button>
          </div>
        </Field>

        {scanError && <div className="inventory-scan-error"><Notice tone="red">{scanError}</Notice></div>}

        {!scanMatch && scanCandidates.length > 0 && (
          <div className="inventory-scan-candidates" role="listbox" aria-label="匹配的库房材料">
            <div className="inventory-scan-candidates-head">
              匹配到 {scanCandidates.length} 项{scanCandidates.length >= 30 ? '（仅显示前 30 项，可补充品牌或规格缩小范围）' : ''}，请选择实际到货材料
            </div>
            {scanCandidates.map((candidate, index) => {
              const material = candidate.material;
              const item = candidate.item;
              const title = material?.name ?? item?.name ?? '';
              const specification = material?.specification ?? item?.specification;
              const brand = material?.brand ?? item?.brand;
              const manufacturer = material?.manufacturer ?? item?.manufacturer;
              return (
                <button
                  type="button"
                  key={`${material?.id ?? 'item'}-${item?.id ?? index}`}
                  role="option"
                  aria-selected="false"
                  onClick={() => applyScanMatch(candidate)}
                >
                  {material?.imageUrl
                    ? <img className="inventory-scan-candidate-thumb" src={material.imageUrl} alt="" loading="lazy" />
                    : <span className="inventory-scan-candidate-thumb is-empty"><Boxes size={19} /></span>}
                  <span className="inventory-scan-candidate-main">
                    <strong>{title}{specification && <em>{specification}</em>}</strong>
                    <small>{[brand, manufacturer].filter(Boolean).join(' / ') || categoryLabel(material?.category ?? item?.category ?? 'MATERIAL')}</small>
                  </span>
                  <span className={`inventory-scan-candidate-state ${item ? 'is-linked' : ''}`}>
                    {item ? <><CheckCircle2 size={13} /> 已建档 · 库存 {item.stock} {item.unit}</> : '仅材料目录 · 未建库存档案'}
                  </span>
                  <ArrowRight size={15} />
                </button>
              );
            })}
          </div>
        )}

        {scanMatch && (
          <>
            <div className="inventory-scan-selected">
              {matchedScanMaterial?.imageUrl
                ? <img src={matchedScanMaterial.imageUrl} alt="" />
                : <span className="is-empty"><Boxes size={23} /></span>}
              <div>
                <div className="inventory-scan-selected-title">
                  <strong>{scanProfile.name}</strong>
                  {matchedScanMaterial && <Badge tone="blue">库房材料</Badge>}
                  {matchedScanItem ? <Badge tone="green">已关联库存物资</Badge> : <Badge tone="orange">首次入库自动建档</Badge>}
                  {scanMatch.batch && <Badge tone="gray">带出批次 {scanMatch.batch.batchNo}</Badge>}
                </div>
                <span>{[scanProfile.specification, scanProfile.brand, scanProfile.manufacturer].filter(Boolean).join(' · ') || '未填写规格 / 厂家'}</span>
              </div>
              <Button size="sm" variant="ghost" onClick={() => { setScanMatch(null); setScanCandidates([]); }}>重新选择</Button>
            </div>

            <div className="inventory-scan-stock-strip">
              <div><span>当前库存</span><strong>{matchedScanItem ? `${matchedScanItem.stock} ${matchedScanItem.unit}` : '尚未建立档案'}</strong></div>
              <div><span>本次入库数量</span><strong className="is-brand">+{Number(scanQuantity) > 0 ? scanQuantity : 0} {scanProfile.unit}</strong></div>
              <div><span>入库后预计库存</span><strong>{matchedScanItem ? matchedScanItem.stock + (Number(scanQuantity) || 0) : (Number(scanQuantity) || 0)} {scanProfile.unit}</strong></div>
            </div>

            <section className="inventory-scan-section">
              <div className="inventory-scan-section-title"><span>2</span><div><strong>本次到货信息</strong><small>按本次实际到货填写，将写入入库流水与批次。</small></div></div>
              <div className="form-grid form-grid-2">
                <Field label="入库数量" required>
                  <div className="inventory-scan-quantity">
                    <input className="input" type="number" min="0.001" step="0.001" value={scanQuantity} onChange={(event) => setScanQuantity(event.target.value)} />
                    <span>{scanProfile.unit || '单位'}</span>
                  </div>
                </Field>
                <Field label="随货单号 / 采购单号" hint="采购单、随货同行单或送货单号，可选。">
                  <input className="input" value={scanDocumentNo} onChange={(event) => setScanDocumentNo(event.target.value)} placeholder="如 SH-20261214-001" />
                </Field>
                <Field label={`批号${scanTrackBatch ? '' : '（可选）'}`} required={scanTrackBatch}>
                  <input className="input" value={scanBatchNo} onChange={(event) => setScanBatchNo(event.target.value)} placeholder="按商品包装填写" />
                </Field>
                <Field label="有效期" required={scanTrackBatch}>
                  <DateTimePicker className="input" trigger="input" value={scanExpiry} onChange={(next) => setScanExpiry(next)} />
                </Field>
                <Field label="生产日期">
                  <DateTimePicker className="input" trigger="input" value={scanProducedAt} onChange={(next) => setScanProducedAt(next)} />
                </Field>
                <Field label="本次供货者" hint="默认带出档案供货者，可按本次随货同行单修改。">
                  <input className="input" value={scanSupplier} onChange={(event) => setScanSupplier(event.target.value)} placeholder="供货企业名称" />
                </Field>
                <Field label="本次采购单价（元 / 基本单位）" hint="写入本次入库批次；未知可留空，不按 0 元计成本。">
                  <input className="input" type="number" min="0" step="0.0001" value={scanUnitCost} onChange={(event) => setScanUnitCost(event.target.value)} placeholder="如 12.50" />
                </Field>
                <Field label="入库备注" className="form-span-2">
                  <textarea className="textarea" rows={2} value={scanNote} onChange={(event) => setScanNote(event.target.value)} placeholder="可选，如采购退货、调拨入库、验收情况等" />
                </Field>
              </div>
            </section>

            <section className="inventory-scan-section">
              <div className="inventory-scan-section-title"><span>3</span><div><strong>核对物资档案</strong><small>已读取库房材料；可补充库位、预警阈值和条码，新材料编号留空会自动生成。</small></div></div>
              <div className="form-grid form-grid-2">
                <Field label="商品条码 / UDI-DI" hint="保存后可直接扫码识别；同一条码不能绑定多个物资。">
                  <input className="input" value={scanProfile.barcode} onChange={(event) => updateScanProfile('barcode', event.target.value)} placeholder="扫描或输入商品条码" />
                </Field>
                <Field label="物资编号（SKU）" hint="门诊内部编号；新材料留空自动生成。">
                  <input className="input" value={scanProfile.sku} onChange={(event) => updateScanProfile('sku', event.target.value)} placeholder="自动生成或输入唯一编号" />
                </Field>
                <Field label="物资名称" required>
                  <input className="input" value={scanProfile.name} onChange={(event) => updateScanProfile('name', event.target.value)} />
                </Field>
                <Field label="分类" required>
                  <select className="select" value={scanProfile.category} onChange={(event) => updateScanProfile('category', event.target.value as InventoryCategory)}>{CATEGORIES.map((entry) => <option key={entry.value} value={entry.value}>{entry.label}</option>)}</select>
                </Field>
                <Field label="规格 / 型号">
                  <input className="input" value={scanProfile.specification} onChange={(event) => updateScanProfile('specification', event.target.value)} placeholder="如 A2 4g/支、M 码 100 只/盒" />
                </Field>
                <Field label="单位" required>
                  <input className="input" value={scanProfile.unit} onChange={(event) => updateScanProfile('unit', event.target.value)} placeholder="支 / 盒 / 瓶 / 包" />
                </Field>
                <Field label="品牌">
                  <input className="input" value={scanProfile.brand} onChange={(event) => updateScanProfile('brand', event.target.value)} />
                </Field>
                <Field label="生产企业">
                  <input className="input" value={scanProfile.manufacturer} onChange={(event) => updateScanProfile('manufacturer', event.target.value)} />
                </Field>
                <Field label="注册证 / 备案编号">
                  <input className="input" value={scanProfile.approvalNo} onChange={(event) => updateScanProfile('approvalNo', event.target.value)} />
                </Field>
                <Field label="存放库位">
                  <input className="input" value={scanProfile.location} onChange={(event) => updateScanProfile('location', event.target.value)} placeholder="如 耗材柜 A02" />
                </Field>
                <Field label="低库存阈值" hint="库存小于或等于该值时提醒补货。">
                  <input className="input" type="number" min="0" step="0.001" value={scanProfile.lowStockThreshold} onChange={(event) => updateScanProfile('lowStockThreshold', event.target.value)} />
                </Field>
                <Field label="效期预警天数" hint="留空或 0 时按默认 90 天。">
                  <input className="input" type="number" min="0" step="1" value={scanProfile.expiryWarnDays} onChange={(event) => updateScanProfile('expiryWarnDays', event.target.value)} />
                </Field>
                <Field label="批次管理" className="form-span-2">
                  <label className="checkbox-line">
                    <input type="checkbox" checked={scanProfile.trackBatch} onChange={(event) => updateScanProfile('trackBatch', event.target.checked)} />
                    按批号和有效期管理；开启后每次入库必须填写批号与有效期
                  </label>
                </Field>
              </div>
            </section>
          </>
        )}

        {!scanMatch && (
          <Notice tone="gray">
            请先从库房材料目录或库存档案中选择一项。若目录中没有该材料，请先到「库房材料」新增名称、规格和单位；目录条目不展示库存数量，也不会自动增加库存。
          </Notice>
        )}
        </>)}

        {scanTab === 'photo' && (
          <div className="inventory-photo-panel">
            <input
              ref={photoInputRef}
              type="file"
              accept="image/*"
              multiple
              className="inventory-photo-input"
              onChange={(event) => void handlePhotoFiles(event.target.files)}
            />
            <button type="button" className="inventory-photo-drop" disabled={photoRecognizing} onClick={() => photoInputRef.current?.click()}>
              <ImagePlus size={22} />
              <strong>{photoRecognizing ? '正在识别照片…' : '选择或追加多张照片'}</strong>
              <small>包装盒、瓶身、随货单、送货单均可；一次最多 {MAX_PHOTO_COUNT} 张，单张不超过 15MB。</small>
            </button>
            <div className="inventory-photo-wechat">
              <WechatPickButton variant="primary" disabled={photoRecognizing} onPick={handlePhotoFiles} title="从微信文件传输助手选择包装、随货单等照片并识别入库" />
            </div>
            {photoProgress && (
              <div className="inventory-photo-progress">
                <div><span style={{ width: `${photoProgress.percent}%` }} /></div>
                <small>{photoProgress.percent}%</small>
              </div>
            )}
            {photoError && <div className="inventory-scan-error"><Notice tone="red">{photoError}</Notice></div>}
            {!photoDrafts.length && !photoRecognizing && (
              <Notice tone="gray">
                识别后会先生成待确认清单，可修改名称、规格、数量、批号和有效期；只有确认后才写入库存。你修正过的信息会记住，下次同类材料自动套用。照片只用于本次识别，不会保存到库存。
              </Notice>
            )}
            <div className="inventory-photo-list">
              {photoDrafts.map((draft) => {
                const matchText = draft.matchSource === 'INVENTORY'
                  ? `已关联库存物资${draft.matchedLabel ? `：${draft.matchedLabel}` : ''}`
                  : draft.matchSource === 'MATERIAL'
                    ? `已匹配库房材料${draft.matchedLabel ? `：${draft.matchedLabel}` : ''}`
                    : '未匹配库房材料，确认后按新物资建档';
                return (
                  <article key={draft.id} className={`inventory-photo-card${draft.selected ? ' is-selected' : ''}${draft.error ? ' has-error' : ''}`}>
                    <header className="inventory-photo-card-head">
                      <label className="inventory-photo-check">
                        <input type="checkbox" checked={draft.selected} onChange={(event) => updatePhotoDraft(draft.id, { selected: event.target.checked })} />
                        <img src={draft.thumbnail} alt="" />
                      </label>
                      <div className="inventory-photo-card-title">
                        <strong>{draft.name || '未识别到材料名称'}</strong>
                        <div className="inventory-photo-badges">
                          <Badge tone={draft.recognizedBy === 'VISION' ? 'blue' : 'gray'}>{draft.recognizedBy === 'VISION' ? '视觉模型' : '本地 OCR'}</Badge>
                          <Badge tone={draft.confidence >= 90 ? 'green' : draft.confidence >= 70 ? 'orange' : 'red'}>置信度 {draft.confidence}%</Badge>
                          <Badge tone={draft.matchSource === 'INVENTORY' ? 'green' : draft.matchSource === 'MATERIAL' ? 'blue' : 'orange'}>{matchText}</Badge>
                          {draft.appliedRule && <Badge tone="blue">已套用历史修正</Badge>}
                          {draft.trackBatch && <Badge tone="gray">按批号管理</Badge>}
                        </div>
                        <small>{draft.fileName}{draft.currentStock !== undefined ? ` · 当前库存 ${draft.currentStock} ${draft.unit}` : ''}</small>
                      </div>
                      <button type="button" className="inventory-photo-remove" aria-label="移除该项" onClick={() => setPhotoDrafts((list) => list.filter((entry) => entry.id !== draft.id))}>
                        <X size={15} />
                      </button>
                    </header>

                    {draft.error && <Notice tone="red">{draft.error}</Notice>}
                    {draft.warnings.length > 0 && (
                      <div className="inventory-photo-warnings">
                        {draft.warnings.map((warning) => <span key={warning}>{warning}</span>)}
                      </div>
                    )}

                    <div className="form-grid form-grid-2 inventory-photo-fields">
                      <Field label="材料名称" required className="form-span-2">
                        <input className="input" value={draft.name} onChange={(event) => updatePhotoField(draft.id, 'name', event.target.value)} />
                      </Field>
                      <Field label="分类">
                        <select className="select" value={draft.category} onChange={(event) => updatePhotoDraft(draft.id, { category: event.target.value as InventoryCategory })}>
                          {CATEGORIES.map((entry) => <option key={entry.value} value={entry.value}>{entry.label}</option>)}
                        </select>
                      </Field>
                      <Field label="规格 / 型号">
                        <input className="input" value={draft.specification} onChange={(event) => updatePhotoField(draft.id, 'specification', event.target.value)} />
                      </Field>
                      <Field label="单位" required>
                        <input className="input" value={draft.unit} onChange={(event) => updatePhotoField(draft.id, 'unit', event.target.value)} />
                      </Field>
                      <Field label="入库数量" required>
                        <input className="input" type="number" min="0.001" step="0.001" value={draft.quantity} onChange={(event) => updatePhotoField(draft.id, 'quantity', event.target.value)} />
                      </Field>
                      <Field label={`批号${draft.trackBatch ? '' : '（可选）'}`} required={draft.trackBatch}>
                        <input className="input" value={draft.batchNo} onChange={(event) => updatePhotoField(draft.id, 'batchNo', event.target.value)} />
                      </Field>
                      <Field label="有效期" required={draft.trackBatch}>
                        <DateTimePicker className="input" trigger="input" value={draft.expiryDate} onChange={(next) => updatePhotoField(draft.id, 'expiryDate', next)} />
                      </Field>
                      <Field label="生产日期">
                        <DateTimePicker className="input" trigger="input" value={draft.producedAt} onChange={(next) => updatePhotoField(draft.id, 'producedAt', next)} />
                      </Field>
                      <Field label="商品条码 / UDI-DI">
                        <input className="input" value={draft.barcode} onChange={(event) => updatePhotoField(draft.id, 'barcode', event.target.value)} />
                      </Field>
                      <Field label="品牌">
                        <input className="input" value={draft.brand} onChange={(event) => updatePhotoField(draft.id, 'brand', event.target.value)} />
                      </Field>
                      <Field label="生产企业">
                        <input className="input" value={draft.manufacturer} onChange={(event) => updatePhotoField(draft.id, 'manufacturer', event.target.value)} />
                      </Field>
                      <Field label="注册证 / 备案编号">
                        <input className="input" value={draft.approvalNo} onChange={(event) => updatePhotoField(draft.id, 'approvalNo', event.target.value)} />
                      </Field>
                      <Field label="采购单价（元 / 基本单位）" hint="未知可留空，不按 0 元计成本。">
                        <input className="input" type="number" min="0" step="0.0001" value={draft.unitCost} onChange={(event) => updatePhotoField(draft.id, 'unitCost', event.target.value)} />
                      </Field>
                      <Field label="供货者">
                        <input className="input" value={draft.supplier} onChange={(event) => updatePhotoField(draft.id, 'supplier', event.target.value)} />
                      </Field>
                    </div>

                    <div className="inventory-photo-match-row">
                      <span>{matchText}</span>
                      <Button
                        size="sm"
                        variant="ghost"
                        icon={<RefreshCw size={13} />}
                        onClick={() => {
                          setPhotoMatchFor(photoMatchFor === draft.id ? null : draft.id);
                          setPhotoMatchKeyword(draft.name);
                          setPhotoMatchResults([]);
                        }}
                      >
                        重新匹配
                      </Button>
                    </div>

                    {photoMatchFor === draft.id && (
                      <div className="inventory-photo-match-panel">
                        <div className="inventory-scan-search">
                          <Search size={17} />
                          <input
                            className="input"
                            value={photoMatchKeyword}
                            onChange={(event) => setPhotoMatchKeyword(event.target.value)}
                            onKeyDown={(event) => {
                              if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                                event.preventDefault();
                                void searchPhotoMatch(draft);
                              }
                            }}
                            placeholder="输入材料名称、品牌或条码"
                          />
                          <Button size="sm" loading={photoMatching} onClick={() => void searchPhotoMatch(draft)}>搜索</Button>
                        </div>
                        {photoMatchResults.length > 0 && (
                          <div className="inventory-photo-match-results">
                            {photoMatchResults.map((candidate, index) => (
                              <button type="button" key={`${candidate.item?.id ?? candidate.material?.id ?? index}`} onClick={() => applyPhotoMatch(draft.id, candidate)}>
                                <strong>{candidate.item?.name ?? candidate.material?.name}</strong>
                                <span>{
                                  [
                                    candidate.item?.specification ?? candidate.material?.specification,
                                    candidate.item ? `库存 ${candidate.item.stock} ${candidate.item.unit}` : '仅材料目录',
                                  ].filter(Boolean).join(' · ')
                                }</span>
                              </button>
                            ))}
                          </div>
                        )}
                        <button type="button" className="inventory-photo-unlink" onClick={() => unlinkPhotoDraft(draft.id)}>不关联，按新物资建档</button>
                      </div>
                    )}

                    <details className="inventory-photo-raw">
                      <summary>查看原始识别文字</summary>
                      <pre>{draft.rawText || '视觉模型未返回原始文字。'}</pre>
                    </details>
                  </article>
                );
              })}
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}
