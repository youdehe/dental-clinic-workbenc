import { useMemo, useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  Check, ChevronDown, ChevronRight, CircleHelp, Download, Folder, GripVertical, Pencil, Plus, Search, Sparkles, Trash2, Upload, X,
} from 'lucide-react';
import { db, TENANT_ID, CLINIC_ID } from '@/data/db';
import type { ChargeCategory, ChargeItemKind, ChargeMethod, ChargePackage, TreatmentItem } from '@/domain/types';
import { downloadBlob, nowIso, todayLocal } from '@/services/id';
import { parseCsv } from '@/services/importService';
import { CHARGE_PRICE_BOOK_VERSION } from '@/domain/chargePriceBook20261214';
import {
  deleteChargeCategory, deleteChargeMethod, deleteChargePackage, reorderChargeCategories,
  reorderChargeMethods, saveChargeCategory, saveChargeMethod, saveChargePackage,
} from '@/services/chargeCatalogService';
import {
  deleteTreatmentItem, reorderTreatmentItems, saveTreatmentItem, setTreatmentItemDiscount,
} from '@/services/treatmentItemService';
import { useSession } from '@/services/session';
import { Button, ConfirmDialog, EmptyState, Field, Modal, Notice, PageHeader, useToast } from '@/components/ui';
import { TechnicalPricesTab } from '@/components/TechnicalPricesTab';
import { applySystemChargeKindSuggestions, saveChargeKind, saveChargeKinds } from '@/services/chargeKindService';
import { CHARGE_KIND_LABELS, retainVisibleSelectedIds } from '@/domain/chargeKindRules';

type ChargeTab = 'items' | 'technical-prices' | 'packages' | 'methods';

const TABS: Array<{ id: ChargeTab; label: string }> = [
  { id: 'items', label: '收费项目设置' },
  { id: 'technical-prices', label: '技术价格管理' },
  { id: 'packages', label: '组合收费设置' },
  { id: 'methods', label: '收费方式设置' },
];

export function ChargeItemsPage() {
  const [tab, setTab] = useState<ChargeTab>('items');
  return (
    <div className="management-page charge-settings-page">
      <PageHeader
        title="收费项目"
        description="维护收费分类、收费项目、组合收费与收费方式；划价弹窗按此目录展示，停用项目不再出现在划价中。"
      />
      <div className="charge-tabs" role="tablist" aria-label="收费项目设置分类">
        {TABS.map((item) => (
          <button key={item.id} type="button" role="tab" aria-selected={tab === item.id} className={tab === item.id ? 'active' : ''} onClick={() => setTab(item.id)}>{item.label}</button>
        ))}
      </div>
      {tab === 'items' && <ItemsTab />}
      {tab === 'technical-prices' && <TechnicalPricesTab />}
      {tab === 'packages' && <PackagesTab />}
      {tab === 'methods' && <MethodsTab />}
    </div>
  );
}

interface ChargeDraft {
  category: string;
  code: string;
  name: string;
  price: string;
  unit: string;
  active: boolean;
  allowItemDiscount: boolean;
  allowOrderDiscount: boolean;
  allowMembershipDiscount: boolean;
  kind: ChargeItemKind;
  inventoryItemId: string;
  consumablePricingMode: 'PURCHASE_COST' | 'MANUAL';
  manualPriceReason: string;
  defaultQuantity: string;
}

const EMPTY_DRAFT: ChargeDraft = {
  category: '', code: '', name: '', price: '', unit: '次', active: true,
  allowItemDiscount: true, allowOrderDiscount: true, allowMembershipDiscount: true,
  kind: 'SERVICE', inventoryItemId: '', consumablePricingMode: 'PURCHASE_COST', manualPriceReason: '', defaultQuantity: '1',
};

const KIND_LABELS = CHARGE_KIND_LABELS;

const ROLE_LABELS = { BASE: '主项目', SURCHARGE: '加收项', REDUCTION: '减收变体', EXTENSION: '扩展项' } as const;
type CatalogFilter = 'ALL' | 'NEEDS_REVIEW' | 'PRICE_PENDING' | 'VARIANT' | 'KIND_SUGGESTED' | 'KIND_MANUAL' | ChargeItemKind;

function ItemsTab() {
  const { currentUser, can } = useSession();
  const isAdmin = can('action.chargeCatalogManage');
  const { toast } = useToast();
  const categories = useLiveQuery(() => db.chargeCategories.orderBy('sortOrder').toArray(), [], []) ?? [];
  const items = useLiveQuery(async () => (await db.treatmentItems.toArray())
    .sort((left, right) => left.sortOrder - right.sortOrder), [], []) ?? [];
  const [activeCategoryId, setActiveCategoryId] = useState('');
  const [categoryName, setCategoryName] = useState('');
  const [keywordInput, setKeywordInput] = useState('');
  const [keyword, setKeyword] = useState('');
  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<TreatmentItem | null>(null);
  const [draft, setDraft] = useState<ChargeDraft>(EMPTY_DRAFT);
  const [saving, setSaving] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<TreatmentItem | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [categoryModal, setCategoryModal] = useState<{ id?: string; name: string } | null>(null);
  const [categorySaving, setCategorySaving] = useState(false);
  const [categoryDeleteTarget, setCategoryDeleteTarget] = useState<ChargeCategory | null>(null);
  const [dragItemId, setDragItemId] = useState('');
  const [catalogFilter, setCatalogFilter] = useState<CatalogFilter>('ALL');
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [batchKind, setBatchKind] = useState<ChargeItemKind | ''>('');
  const [kindSavingId, setKindSavingId] = useState('');
  const [batchSaving, setBatchSaving] = useState(false);
  const [suggestionRunning, setSuggestionRunning] = useState(false);
  const [batchConfirmOpen, setBatchConfirmOpen] = useState(false);
  const [batchTargetIds, setBatchTargetIds] = useState<string[]>([]);
  const [rowKindTarget, setRowKindTarget] = useState<{ item: TreatmentItem; kind: ChargeItemKind } | null>(null);
  const inventoryItems = useLiveQuery(() => db.inventoryItems.orderBy('name').toArray(), [], []) ?? [];
  const importSummary = useLiveQuery(() => db.meta.get(`treatmentCatalog.${CHARGE_PRICE_BOOK_VERSION}`), []);
  const fileRef = useRef<HTMLInputElement>(null);

  const activeCategory = categories.find((item) => item.id === activeCategoryId) ?? categories[0];
  const globalReviewFilter = catalogFilter === 'NEEDS_REVIEW' || catalogFilter === 'PRICE_PENDING'
    || catalogFilter === 'KIND_SUGGESTED' || catalogFilter === 'KIND_MANUAL' || catalogFilter === 'UNCONFIRMED';
  const matchesCatalogFilter = (item: TreatmentItem): boolean => {
    if (catalogFilter === 'ALL') return true;
    if (catalogFilter === 'NEEDS_REVIEW') return item.reviewStatus === 'NEEDS_REVIEW';
    if (catalogFilter === 'PRICE_PENDING') return item.reviewStatus === 'PRICE_PENDING';
    if (catalogFilter === 'VARIANT') return item.pricingRole !== undefined && item.pricingRole !== 'BASE';
    if (catalogFilter === 'KIND_SUGGESTED') return item.kindConfirmedBy === 'SYSTEM_RULE';
    if (catalogFilter === 'KIND_MANUAL') return item.kindConfirmedBy === 'CLINIC_MANUAL';
    return (item.kind ?? 'UNCONFIRMED') === catalogFilter;
  };
  const rows = items.filter((item) => (globalReviewFilter || catalogFilter === 'VARIANT' || catalogFilter === 'ALL' || activeCategory)
    && (globalReviewFilter || catalogFilter === 'VARIANT' || catalogFilter === 'ALL' || !activeCategory || item.category === activeCategory.id)
    && matchesCatalogFilter(item)
    && (!keyword.trim() || item.name.toLowerCase().includes(keyword.trim().toLowerCase())
      || item.code.toLowerCase().includes(keyword.trim().toLowerCase())
      || item.officialCode?.toLowerCase().includes(keyword.trim().toLowerCase())));
  const visibleSelectedIds = retainVisibleSelectedIds(selectedIds, rows.map((item) => item.id));
  const categoryById = useMemo(() => new Map(categories.map((item) => [item.id, item])), [categories]);
  const summary = useMemo(() => {
    try { return importSummary?.value ? JSON.parse(importSummary.value) as { imported?: number; preserved?: number; pendingPrice?: number; needsReview?: number; at?: string } : null; }
    catch { return null; }
  }, [importSummary]);

  async function addCategory(): Promise<void> {
    if (!currentUser) return;
    try {
      const saved = await saveChargeCategory({ name: categoryName }, currentUser.id);
      setCategoryName('');
      setActiveCategoryId(saved.id);
      toast(`已新增分类「${saved.name}」`);
    } catch (error) {
      toast(error instanceof Error ? error.message : '新增分类失败', 'error');
    }
  }

  async function submitCategory(): Promise<void> {
    if (!currentUser || !categoryModal) return;
    setCategorySaving(true);
    try {
      await saveChargeCategory({ id: categoryModal.id, name: categoryModal.name }, currentUser.id);
      toast(categoryModal.id ? '已保存分类名称' : '已新增分类');
      setCategoryModal(null);
    } catch (error) {
      toast(error instanceof Error ? error.message : '保存分类失败', 'error');
    } finally {
      setCategorySaving(false);
    }
  }

  async function confirmCategoryDelete(): Promise<void> {
    if (!currentUser || !categoryDeleteTarget) return;
    try {
      await deleteChargeCategory(categoryDeleteTarget.id, currentUser.id);
      toast(`已删除分类「${categoryDeleteTarget.name}」`);
      setCategoryDeleteTarget(null);
      setActiveCategoryId('');
    } catch (error) {
      toast(error instanceof Error ? error.message : '删除分类失败', 'error');
    }
  }

  function openNew(): void {
    setEditing(null);
    setDraft({ ...EMPTY_DRAFT, category: activeCategory?.id ?? '' });
    setFormOpen(true);
  }

  function openEdit(item: TreatmentItem): void {
    setEditing(item);
    setDraft({
      category: item.category,
      code: item.code,
      name: item.name,
      price: String(item.price),
      unit: item.unit,
      active: item.active,
      allowItemDiscount: item.allowItemDiscount !== false,
      allowOrderDiscount: item.allowOrderDiscount !== false,
      allowMembershipDiscount: item.allowMembershipDiscount !== false,
      kind: item.kind ?? 'UNCONFIRMED',
      inventoryItemId: item.kind === 'CONSUMABLE' ? item.inventoryItemId ?? '' : '',
      consumablePricingMode: item.kind === 'CONSUMABLE' ? item.consumablePricingMode ?? 'PURCHASE_COST' : 'PURCHASE_COST',
      manualPriceReason: item.kind === 'CONSUMABLE' && typeof item.manualPriceReason === 'string' ? item.manualPriceReason : '',
      defaultQuantity: String(item.kind === 'CONSUMABLE' ? item.defaultQuantity ?? 1 : 1),
    });
    setFormOpen(true);
  }

  async function submit(): Promise<void> {
    if (!currentUser) return;
    const price = Number(draft.price);
    if (!draft.category) { toast('请选择收费分类', 'error'); return; }
    if (!draft.code.trim()) { toast('请填写项目编码', 'error'); return; }
    if (!draft.name.trim()) { toast('请填写项目名称', 'error'); return; }
    if (!Number.isFinite(price) || price < 0) { toast('单价需为不小于 0 的数字', 'error'); return; }
    const defaultQuantity = Number(draft.defaultQuantity);
    if (draft.kind === 'CONSUMABLE' && (!Number.isInteger(defaultQuantity) || defaultQuantity <= 0)) {
      toast('耗材默认数量必须为正整数', 'error'); return;
    }
    if (draft.kind === 'CONSUMABLE' && draft.consumablePricingMode === 'MANUAL' && !draft.manualPriceReason.trim()) {
      toast('耗材自主定价时请填写原因，便于审计', 'error'); return;
    }
    setSaving(true);
    try {
      await saveTreatmentItem({
        id: editing?.id,
        category: draft.category,
        code: draft.code,
        name: draft.name,
        price,
        unit: draft.unit,
        active: draft.active,
        allowItemDiscount: draft.allowItemDiscount,
        allowOrderDiscount: draft.allowOrderDiscount,
        allowMembershipDiscount: draft.allowMembershipDiscount,
        kind: draft.kind,
        inventoryItemId: draft.kind === 'CONSUMABLE' ? draft.inventoryItemId : undefined,
        consumablePricingMode: draft.kind === 'CONSUMABLE' ? draft.consumablePricingMode : undefined,
        manualPriceReason: draft.kind === 'CONSUMABLE' && draft.consumablePricingMode === 'MANUAL' ? draft.manualPriceReason : undefined,
        defaultQuantity: draft.kind === 'CONSUMABLE' ? defaultQuantity : undefined,
      }, currentUser.id);
      toast(editing ? '已保存收费项目' : '已新增收费项目');
      setFormOpen(false);
    } catch (error) {
      toast(error instanceof Error ? error.message : '保存失败，请重试', 'error');
    } finally {
      setSaving(false);
    }
  }

  function clearSelection(): void {
    setSelectedIds(new Set());
    setBatchTargetIds([]);
    setBatchKind('');
  }

  function changeCatalogFilter(next: CatalogFilter): void {
    clearSelection();
    setCatalogFilter(next);
  }

  function changeCategory(nextId: string): void {
    clearSelection();
    setActiveCategoryId(nextId);
  }

  function applyKeyword(nextKeyword: string): void {
    clearSelection();
    setKeyword(nextKeyword);
  }

  function toggleSelected(id: string): void {
    setSelectedIds((before) => {
      const next = new Set(before);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  }

  function toggleVisibleSelected(): void {
    setSelectedIds((before) => {
      const next = new Set(before);
      const allSelected = rows.length > 0 && rows.every((item) => next.has(item.id));
      for (const item of rows) {
        if (allSelected) next.delete(item.id); else next.add(item.id);
      }
      return next;
    });
  }

  function requestRowKindChange(item: TreatmentItem, kind: ChargeItemKind): void {
    if (!currentUser || kind === (item.kind ?? 'UNCONFIRMED')) return;
    if (item.kind === 'CONSUMABLE' && kind !== 'CONSUMABLE' && item.inventoryItemId) {
      setRowKindTarget({ item, kind });
      return;
    }
    void changeRowKind(item, kind);
  }

  async function changeRowKind(item: TreatmentItem, kind: ChargeItemKind): Promise<void> {
    if (!currentUser) return;
    const sameSuggestion = kind === item.kind && item.kindConfirmedBy === 'SYSTEM_RULE';
    if (kind === (item.kind ?? 'UNCONFIRMED') && !sameSuggestion) return;
    setKindSavingId(item.id);
    try {
      await saveChargeKind(item.id, kind, currentUser.id, item.syncVersion);
      toast(`已保存「${item.name}」的费用性质${kind === 'CONSUMABLE' ? '；三项折扣已关闭，请在编辑中核对库存关联' : ''}`);
    } catch (error) {
      toast(error instanceof Error ? error.message : '费用性质保存失败', 'error');
    } finally {
      setKindSavingId('');
    }
  }

  async function confirmBatchKind(): Promise<void> {
    if (!currentUser || !batchKind) return;
    const targets = batchTargetIds.map((id) => items.find((item) => item.id === id));
    if (!targets.length || targets.some((item) => !item)) {
      toast('所选项目已被删除或当前列表已变化，整批未保存；请刷新后重新勾选', 'error');
      setBatchConfirmOpen(false);
      clearSelection();
      return;
    }
    setBatchSaving(true);
    try {
      const result = await saveChargeKinds(targets.map((item) => ({
        id: item!.id, kind: batchKind, expectedSyncVersion: item!.syncVersion,
      })), currentUser.id);
      toast(`已确认 ${result.updated} 项费用性质${result.unchanged ? `，${result.unchanged} 项无需变更` : ''}`);
      clearSelection();
      setBatchConfirmOpen(false);
    } catch (error) {
      toast(error instanceof Error ? error.message : '批量保存失败，整批未修改', 'error');
    } finally {
      setBatchSaving(false);
    }
  }

  async function runSystemSuggestions(): Promise<void> {
    if (!currentUser) return;
    setSuggestionRunning(true);
    try {
      const result = await applySystemChargeKindSuggestions(currentUser.id);
      toast(`系统建议已更新 ${result.updated} 项；仍有 ${result.remaining} 项待确认，需人工判断`, result.updated ? 'success' : 'info');
    } catch (error) {
      toast(error instanceof Error ? error.message : '自动识别失败', 'error');
    } finally {
      setSuggestionRunning(false);
    }
  }

  async function toggleDiscount(item: TreatmentItem, field: 'allowItemDiscount' | 'allowOrderDiscount' | 'allowMembershipDiscount'): Promise<void> {
    if (!currentUser) return;
    try {
      await setTreatmentItemDiscount(item.id, field, !(item[field] !== false), currentUser.id);
    } catch (error) {
      toast(error instanceof Error ? error.message : '操作失败，请重试', 'error');
    }
  }

  async function confirmDelete(): Promise<void> {
    const target = deleteTarget;
    if (!currentUser || !target) return;
    setDeleting(true);
    try {
      await deleteTreatmentItem(target.id, currentUser.id);
      toast(`已删除 ${target.name}`);
      setDeleteTarget(null);
    } catch (error) {
      toast(error instanceof Error ? error.message : '删除失败，请重试', 'error');
    } finally {
      setDeleting(false);
    }
  }

  async function dropItem(targetId: string): Promise<void> {
    if (!currentUser || !dragItemId || dragItemId === targetId) return;
    const ids = rows.map((item) => item.id);
    const from = ids.indexOf(dragItemId);
    const to = ids.indexOf(targetId);
    if (from < 0 || to < 0) return;
    ids.splice(to, 0, ...ids.splice(from, 1));
    setDragItemId('');
    try {
      await reorderTreatmentItems(ids, currentUser.id);
    } catch (error) {
      toast(error instanceof Error ? error.message : '调整排序失败', 'error');
    }
  }

  async function dropCategory(targetId: string): Promise<void> {
    if (!currentUser || !dragItemId || dragItemId === targetId) return;
    const ids = categories.map((item) => item.id);
    const from = ids.indexOf(dragItemId);
    const to = ids.indexOf(targetId);
    if (from < 0 || to < 0) return;
    ids.splice(to, 0, ...ids.splice(from, 1));
    setDragItemId('');
    try {
      await reorderChargeCategories(ids, currentUser.id);
    } catch (error) {
      toast(error instanceof Error ? error.message : '调整排序失败', 'error');
    }
  }

  function exportCsv(): void {
    const escape = (value: unknown) => `"${String(value ?? '').replace(/"/g, '""')}"`;
    const header = ['项目名称', '项目编码', '单位', '当前售价', '分类', '费用性质', '复核状态', '允许单项折扣', '允许整单折扣', '允许会员折扣', '官方编码', '一级参考价', '二级参考价', '三级参考价', '计价角色', '计价说明', '除外内容'];
    const reviewLabels = { OFFICIAL: '已核对官方', CLINIC_CUSTOM: '门诊项目', NEEDS_REVIEW: '待规范', PRICE_PENDING: '待定价' } as const;
    const lines = rows.map((item) => [
      item.name, item.code, item.unit, item.reviewStatus === 'PRICE_PENDING' ? '' : item.price.toFixed(2),
      categoryById.get(item.category)?.name ?? '', KIND_LABELS[item.kind ?? 'UNCONFIRMED'], reviewLabels[item.reviewStatus ?? 'CLINIC_CUSTOM'],
      item.allowItemDiscount !== false ? '是' : '否', item.allowOrderDiscount !== false ? '是' : '否', item.allowMembershipDiscount !== false ? '是' : '否',
      item.officialCode, item.level1PriceFen !== undefined ? (item.level1PriceFen / 100).toFixed(2) : '',
      item.level2PriceFen !== undefined ? (item.level2PriceFen / 100).toFixed(2) : '', item.level3PriceFen !== undefined ? (item.level3PriceFen / 100).toFixed(2) : '',
      item.pricingRole ? ROLE_LABELS[item.pricingRole] : '', [item.pricingNote, item.addonText, item.extensionText].filter(Boolean).join('；'), item.exclusions,
    ].map(escape).join(','));
    const csv = `\uFEFF${[header.map(escape).join(','), ...lines].join('\r\n')}`;
    downloadBlob(new Blob([csv], { type: 'text/csv;charset=utf-8' }), `收费项目-${todayLocal()}.csv`);
  }

  async function importCsv(file: File): Promise<void> {
    if (!currentUser) return;
    const text = await file.text();
    const rows = parseCsv(text).map((cells) => cells.map((cell) => cell.trim()));
    if (!rows.length) { toast('文件中没有可导入的行', 'info'); return; }
    const start = rows[0][0] === '项目名称' ? 1 : 0;
    let created = 0;
    let skipped = 0;
    for (const cells of rows.slice(start)) {
      const [name, code, unit, price, categoryLabel] = cells;
      const priceValue = Number(price);
      if (!name || !code || !Number.isFinite(priceValue)) { skipped += 1; continue; }
      const category = categories.find((item) => item.name === categoryLabel) ?? activeCategory;
      if (!category) { skipped += 1; continue; }
      try {
        await saveTreatmentItem({
          category: category.id, code, name, price: priceValue, unit: unit || '次', active: true,
          allowItemDiscount: true, allowOrderDiscount: true,
        }, currentUser.id);
        created += 1;
      } catch {
        skipped += 1;
      }
    }
    toast(`导入完成：新增 ${created} 项${skipped ? `，跳过 ${skipped} 行（编码重复或格式不符）` : ''}`, skipped ? 'info' : 'success');
  }

  return <div className="charge-layout">
    <aside className="charge-side">
      <div className="charge-side-toolbar">
        <input className="charge-side-input" value={categoryName} placeholder="请输入分类名称" disabled={!isAdmin} onChange={(event) => setCategoryName(event.target.value)} />
        <Button size="sm" variant="primary" icon={<Plus size={13} />} disabled={!isAdmin || !categoryName.trim()} onClick={() => void addCategory()}>新增分类</Button>
      </div>
      <div className="charge-side-head">分类</div>
      <div className="charge-side-list">
        {categories.length === 0 && <div className="charge-side-empty">暂无分类</div>}
        {categories.map((category) => (
          <div
            key={category.id}
            className={`charge-cat-row${activeCategory?.id === category.id ? ' active' : ''}`}
            draggable={isAdmin}
            onDragStart={() => setDragItemId(category.id)}
            onDragOver={(event) => event.preventDefault()}
            onDrop={() => void dropCategory(category.id)}
          >
            <GripVertical size={13} className="charge-drag" />
            <button type="button" className="charge-cat-name" onClick={() => changeCategory(category.id)}>
              {category.name}
            </button>
            <span className="charge-cat-actions">
              <button type="button" disabled={!isAdmin} aria-label={`编辑分类 ${category.name}`} onClick={() => setCategoryModal({ id: category.id, name: category.name })}><Pencil size={12} /></button>
              <button type="button" disabled={!isAdmin} aria-label={`删除分类 ${category.name}`} onClick={() => setCategoryDeleteTarget(category)}><Trash2 size={12} /></button>
            </span>
          </div>
        ))}
      </div>
    </aside>

    <section className="charge-main">
      <div className="charge-toolbar">
        <div className="charge-toolbar-actions">
          <Button size="sm" variant="primary" icon={<Plus size={13} />} disabled={!isAdmin || !categories.length} onClick={openNew}>新增项目</Button>
          <Button size="sm" icon={<Upload size={13} />} disabled={!isAdmin} onClick={() => fileRef.current?.click()}>导入收费项</Button>
          <Button size="sm" icon={<Download size={13} />} onClick={exportCsv}>导出</Button>
          <Button size="sm" icon={<CircleHelp size={13} />} onClick={() => toast('左侧维护分类；右侧新增或编辑项目。导入为 CSV：项目名称,项目编码,单位,单价,分类；编码重复的行会被跳过。', 'info')}>帮助指导</Button>
          <input ref={fileRef} type="file" accept=".csv,text/csv" className="native-file-input" onChange={(event) => {
            const file = event.target.files?.[0];
            event.target.value = '';
            if (file) void importCsv(file);
          }} />
        </div>
        <div className="charge-toolbar-search">
          <input className="charge-search-input" value={keywordInput} placeholder="项目名称" onChange={(event) => setKeywordInput(event.target.value)} />
          <Button size="sm" variant="primary" onClick={() => applyKeyword(keywordInput)}>查询</Button>
          <Button size="sm" onClick={() => { setKeywordInput(''); applyKeyword(''); }}>重置</Button>
        </div>
      </div>
      <div className="charge-catalog-filters">
        <select className="select" aria-label="按收费性质或复核状态筛选" value={catalogFilter} onChange={(event) => changeCatalogFilter(event.target.value as CatalogFilter)}>
          <option value="ALL">当前分类：全部项目</option>
          <option value="NEEDS_REVIEW">全部待规范项目</option>
          <option value="PRICE_PENDING">全部待定价项目</option>
          <option value="UNCONFIRMED">全部待确认性质</option>
          <option value="KIND_SUGGESTED">系统建议待人工确认</option>
          <option value="KIND_MANUAL">已人工确认性质</option>
          <option value="VARIANT">全部计价子项</option>
          <option value="SERVICE">医疗服务</option>
          <option value="CONSUMABLE">可另收耗材</option>
          <option value="PRODUCT">个性化产品</option>
          <option value="MEMBERSHIP">会员费用</option>
          <option value="OTHER">其他收费</option>
        </select>
        <span className="charge-filter-count">{rows.length} 项</span>
        <Button size="sm" icon={<Sparkles size={13} />} disabled={!isAdmin || suggestionRunning} loading={suggestionRunning} onClick={() => void runSystemSuggestions()}>重新识别性质</Button>
        {visibleSelectedIds.size > 0 ? <div className="charge-kind-batchbar">
          <span>已选 {visibleSelectedIds.size} 项</span>
          <select className="select" aria-label="批量设置费用性质" value={batchKind} onChange={(event) => setBatchKind(event.target.value as ChargeItemKind)}>
            <option value="">选择性质…</option>
            {Object.entries(KIND_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
          <Button size="sm" variant="primary" disabled={!batchKind} onClick={() => { setBatchTargetIds([...visibleSelectedIds]); setBatchConfirmOpen(true); }}>批量保存</Button>
          <button type="button" className="charge-kind-clear" onClick={clearSelection}>取消选择</button>
        </div> : null}
        {summary ? <span className="charge-import-summary" title={summary.at ? `最近执行：${new Date(summary.at).toLocaleString()}` : undefined}>
          新价目：新增 {summary.imported ?? 0}，匹配保留 {summary.preserved ?? 0}，待定价 {summary.pendingPrice ?? 0}，旧项目待规范 {summary.needsReview ?? 0}
        </span> : null}
      </div>
      <div className="charge-policy-note">
        医疗服务价格通常已含基本物耗，不得把消杀、印模材、充填材料等再次拆分收费；只有价目表“除外内容”及当地政策允许的耗材，才可按实际采购价零差率销售。
      </div>
      <div className="charge-table-wrap">
        <table className="charge-table charge-catalog-table">
          <thead>
            <tr>
              <th className="charge-kind-check"><input type="checkbox" aria-label="全选当前列表项目" checked={rows.length > 0 && rows.every((item) => visibleSelectedIds.has(item.id))} onChange={toggleVisibleSelected} disabled={!isAdmin} /></th>
              <th className="charge-col-name">项目名称</th>
              <th>费用性质 / 确认依据</th>
              <th>项目编码</th>
              <th className="charge-col-center">单位</th>
              <th className="charge-col-center">当前售价（元）</th>
              <th className="charge-col-center">单项折扣</th>
              <th className="charge-col-center">整单折扣</th>
              <th className="charge-col-center">会员折扣</th>
              <th className="charge-col-actions">操作</th>
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 && <tr><td colSpan={10} className="charge-empty-cell">当前筛选下暂无收费项目</td></tr>}
            {rows.map((item) => (
              <tr
                key={item.id}
                draggable={isAdmin}
                onDragStart={() => setDragItemId(item.id)}
                onDragOver={(event) => event.preventDefault()}
                onDrop={() => void dropItem(item.id)}
                className={item.active ? undefined : 'row-inactive'}
              >
                <td className="charge-kind-check"><input type="checkbox" aria-label={`选择 ${item.name}`} checked={visibleSelectedIds.has(item.id)} onChange={() => toggleSelected(item.id)} disabled={!isAdmin} /></td>
                <td className="charge-col-name">
                  <span className="charge-row-name"><GripVertical size={12} className="charge-drag" />{item.name}</span>
                  <span className="charge-item-status-line">
                    {item.pricingRole && item.pricingRole !== 'BASE' ? <span>{ROLE_LABELS[item.pricingRole]}</span> : null}
                    {item.reviewStatus === 'NEEDS_REVIEW' ? <span className="charge-review-warn">待规范</span> : null}
                    {item.reviewStatus === 'PRICE_PENDING' ? <span className="charge-review-warn">待定价</span> : null}
                  </span>
                </td>
                <td className="charge-kind-cell">
                  <select
                    className={`charge-kind-select kind-${(item.kind ?? 'UNCONFIRMED').toLowerCase()}`}
                    aria-label={`${item.name}费用性质`}
                    value={item.kind ?? 'UNCONFIRMED'}
                    disabled={!isAdmin || !!kindSavingId}
                    onChange={(event) => requestRowKindChange(item, event.target.value as ChargeItemKind)}
                  >
                    {Object.entries(KIND_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                  </select>
                  <span className={`charge-kind-source ${item.kindConfirmedBy === 'CLINIC_MANUAL' ? 'manual' : item.kindConfirmedBy === 'SYSTEM_RULE' ? 'suggested' : ''}`}
                    title={item.kindRuleReason || (item.kindConfirmedAt ? `确认时间：${new Date(item.kindConfirmedAt).toLocaleString()}` : '尚未确认，请人工选择')}>
                    {kindSavingId === item.id ? '保存中…' : item.kindConfirmedBy === 'CLINIC_MANUAL'
                      ? `人工确认${item.kindConfirmedAt ? ` · ${item.kindConfirmedAt.slice(0, 10)}` : ''}`
                      : item.kindConfirmedBy === 'SYSTEM_RULE' ? '系统建议 · 待核对' : '未确认'}
                    {item.kind === 'CONSUMABLE' && !item.inventoryItemId ? ' · 未关联库存' : ''}
                  </span>
                  {item.kindRuleReason ? <small className="charge-kind-reason">{item.kindRuleReason}</small> : null}
                  {item.kindConfirmedBy === 'SYSTEM_RULE' && item.kind !== 'UNCONFIRMED' && isAdmin ? <button
                    type="button" className="charge-kind-confirm" disabled={kindSavingId === item.id}
                    onClick={() => void changeRowKind(item, item.kind!)}
                  >核对并确认</button> : null}
                </td>
                <td title={item.officialCode && item.officialCode !== item.code ? `价目表编码：${item.officialCode}` : undefined}>
                  {item.code}
                  {item.officialCode && item.officialCode !== item.code ? <span className="charge-official-code">官方 {item.officialCode}</span> : null}
                </td>
                <td className="charge-col-center">{item.unit}</td>
                <td className="charge-col-center">{item.reviewStatus === 'PRICE_PENDING'
                  ? <span className="charge-price-pending" title={`旧目录参考价 ¥${item.price}，确认并保存后才可收费`}>待定价{item.price > 0 ? `（旧价 ¥${item.price}）` : ''}</span>
                  : `¥${item.price}`}</td>
                <td className="charge-col-center">
                  <button type="button" className={`charge-flag${item.allowItemDiscount !== false ? ' on' : ''}`} disabled={!isAdmin} aria-label="允许单项折扣" onClick={() => void toggleDiscount(item, 'allowItemDiscount')}>
                    {item.allowItemDiscount !== false ? <Check size={13} /> : <X size={13} />}
                  </button>
                </td>
                <td className="charge-col-center">
                  <button type="button" className={`charge-flag${item.allowOrderDiscount !== false ? ' on' : ''}`} disabled={!isAdmin} aria-label="允许整单折扣" onClick={() => void toggleDiscount(item, 'allowOrderDiscount')}>
                    {item.allowOrderDiscount !== false ? <Check size={13} /> : <X size={13} />}
                  </button>
                </td>
                <td className="charge-col-center">
                  <button type="button" className={`charge-flag${item.allowMembershipDiscount !== false ? ' on' : ''}`} disabled={!isAdmin} aria-label="允许会员折扣" onClick={() => void toggleDiscount(item, 'allowMembershipDiscount')}>
                    {item.allowMembershipDiscount !== false ? <Check size={13} /> : <X size={13} />}
                  </button>
                </td>
                <td className="charge-col-actions">
                  <button type="button" className="charge-outline-btn" disabled={!isAdmin} onClick={() => openEdit(item)}>编辑</button>
                  <button type="button" className="charge-outline-btn" disabled={!isAdmin} onClick={() => setDeleteTarget(item)}>删除</button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>

    <Modal open={formOpen} onClose={() => !saving && setFormOpen(false)} title={editing ? '编辑收费项目' : '新增项目'} width={680}
      footer={<><Button onClick={() => setFormOpen(false)} disabled={saving}>取消</Button><Button variant="primary" onClick={submit} disabled={!isAdmin || saving} loading={saving}>保存</Button></>}>
      <div className="form-grid">
        <Field label="收费分类" required>
          <select className="select" value={draft.category} onChange={(event) => setDraft({ ...draft, category: event.target.value })} disabled={!isAdmin || saving}>
            {categories.map((category) => <option key={category.id} value={category.id}>{category.name}</option>)}
          </select>
        </Field>
        <Field label="项目编码" required hint="可使用医保或门诊编码；不同项目允许共用编码">
          <input className="input" value={draft.code} onChange={(event) => setDraft({ ...draft, code: event.target.value })} disabled={!isAdmin || saving} placeholder="如 EX001" />
        </Field>
        <Field label="项目名称" required className="form-span-2">
          <input className="input" value={draft.name} onChange={(event) => setDraft({ ...draft, name: event.target.value })} disabled={!isAdmin || saving} placeholder="如 口腔检查费" />
        </Field>
        <Field label="当前售价（元）" required hint={editing?.reviewStatus === 'PRICE_PENDING' ? '原表为市场调节价或未给数值；请填写门诊确认后的价格' : '后续可随时修改；不会覆盖历史账单'}>
          <input type="number" min={0} step="0.01" className="input" value={draft.price} onChange={(event) => setDraft({ ...draft, price: event.target.value })} disabled={!isAdmin || saving} />
        </Field>
        <Field label="单位" hint="如 次 / 颗 / 根管 / 件">
          <input className="input" value={draft.unit} onChange={(event) => setDraft({ ...draft, unit: event.target.value })} disabled={!isAdmin || saving} placeholder="次" />
        </Field>
        <Field label="费用性质" required hint="旧品牌材料/义齿请由门诊核对后选择，系统不自动认定可另收">
          <select className="select" value={draft.kind} onChange={(event) => {
            const kind = event.target.value as ChargeItemKind;
            setDraft({
              ...draft, kind,
              ...(kind === 'CONSUMABLE' && draft.kind !== 'CONSUMABLE' ? {
                allowItemDiscount: false, allowOrderDiscount: false, allowMembershipDiscount: false,
                inventoryItemId: '', consumablePricingMode: 'PURCHASE_COST', manualPriceReason: '', defaultQuantity: '1',
              } : {}),
            });
          }}>
            {Object.entries(KIND_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
        </Field>
        {draft.kind === 'CONSUMABLE' ? <>
          <Field label="关联库存物资" hint="收费生成应收时按数量出库；不关联则只收费、不扣库存">
            <select className="select" value={draft.inventoryItemId} onChange={(event) => setDraft({ ...draft, inventoryItemId: event.target.value })}>
              <option value="">不关联库存</option>
              {inventoryItems.filter((item) => item.tenantId === (editing?.tenantId ?? TENANT_ID) && item.clinicId === (editing?.clinicId ?? CLINIC_ID) && item.active && !item.deletedAt).map((item) => <option key={item.id} value={item.id}>{item.name}（{item.specification || item.sku}，库存 {item.stock} {item.unit}）</option>)}
            </select>
          </Field>
          <Field label="耗材定价方式">
            <select className="select" value={draft.consumablePricingMode} onChange={(event) => setDraft({ ...draft, consumablePricingMode: event.target.value as 'PURCHASE_COST' | 'MANUAL' })}>
              <option value="PURCHASE_COST">按实际采购价零差率</option>
              <option value="MANUAL">门诊自主定价（需原因）</option>
            </select>
          </Field>
          <Field label="默认数量" required hint="首次加入划价时使用，必须为正整数；仍可按本次实际用量修改">
            <input type="number" min={1} step={1} className="input" value={draft.defaultQuantity} onChange={(event) => setDraft({ ...draft, defaultQuantity: event.target.value })} disabled={!isAdmin || saving} />
          </Field>
          {draft.consumablePricingMode === 'MANUAL' ? <Field label="自主定价原因" required className="form-span-2">
            <input className="input" value={draft.manualPriceReason} onChange={(event) => setDraft({ ...draft, manualPriceReason: event.target.value })} placeholder="如：已核对除外内容及门诊定价授权" />
          </Field> : <div className="form-span-2 charge-inline-hint">零差率耗材在划价时以当时可用批次采购价为准；未登记采购价将阻止提交，不会按 0 元出库。</div>}
        </> : null}
        <Field label="折扣与启用" className="form-span-2">
          <div className="charge-flag-fields">
            <label><input type="checkbox" checked={draft.allowItemDiscount} onChange={(event) => setDraft({ ...draft, allowItemDiscount: event.target.checked })} disabled={!isAdmin || saving} />允许单项折扣</label>
            <label><input type="checkbox" checked={draft.allowOrderDiscount} onChange={(event) => setDraft({ ...draft, allowOrderDiscount: event.target.checked })} disabled={!isAdmin || saving} />允许整单折扣</label>
            <label><input type="checkbox" checked={draft.allowMembershipDiscount} onChange={(event) => setDraft({ ...draft, allowMembershipDiscount: event.target.checked })} disabled={!isAdmin || saving} />允许会员折扣</label>
            <label><input type="checkbox" checked={draft.active} onChange={(event) => setDraft({ ...draft, active: event.target.checked })} disabled={!isAdmin || saving} />启用（停用后划价不展示）</label>
          </div>
        </Field>
        {editing?.priceBookVersion ? <Field label="官方价格档案" className="form-span-2">
          <div className="charge-source-panel">
            <div>来源：{editing.sourceSection} · Excel 第 {editing.sourceRow} 行{editing.pricingRole && editing.pricingRole !== 'BASE' ? ` · ${ROLE_LABELS[editing.pricingRole]}` : ''}</div>
            <div>一级 {editing.level1PriceFen !== undefined ? `¥${(editing.level1PriceFen / 100).toFixed(2)}` : '未给数值'}；二级 {editing.level2PriceFen !== undefined ? `¥${(editing.level2PriceFen / 100).toFixed(2)}` : '—'}；三级 {editing.level3PriceFen !== undefined ? `¥${(editing.level3PriceFen / 100).toFixed(2)}` : '—'}</div>
            {editing.exclusions ? <div className="charge-exclusion-text">除外内容：{editing.exclusions}（是否可另收仍须按当地政策与门诊确认）</div> : null}
            {editing.priceComposition ? <div><strong>价格构成：</strong>{editing.priceComposition}</div> : null}
            {editing.pricingNote ? <div><strong>计价说明：</strong>{editing.pricingNote}</div> : null}
            {editing.addonText ? <div><strong>加收/减收：</strong>{editing.addonText}</div> : null}
            {editing.extensionText ? <div><strong>扩展项：</strong>{editing.extensionText}</div> : null}
            <div className="charge-source-disclaimer">以上为价目表参考信息，不替代当地医保、物价部门的正式解释。</div>
          </div>
        </Field> : null}
      </div>
    </Modal>

    <Modal open={!!categoryModal} onClose={() => !categorySaving && setCategoryModal(null)} title={categoryModal?.id ? '编辑分类' : '新增分类'} width={420}
      footer={<><Button onClick={() => setCategoryModal(null)} disabled={categorySaving}>取消</Button><Button variant="primary" loading={categorySaving} onClick={submitCategory}>保存</Button></>}>
      <Field label="分类名称" required>
        <input className="input" value={categoryModal?.name ?? ''} maxLength={40} onChange={(event) => setCategoryModal((before) => before ? { ...before, name: event.target.value } : before)} />
      </Field>
    </Modal>

    <ConfirmDialog open={!!deleteTarget} title="删除收费项目" danger confirmText="删除" loading={deleting} onConfirm={confirmDelete} onClose={() => !deleting && setDeleteTarget(null)}>
      {deleteTarget ? (<>确定删除「<strong>{deleteTarget.name}</strong>（{deleteTarget.code}）」吗？已产生的历史收费记录不受影响。</>) : null}
    </ConfirmDialog>

    <ConfirmDialog open={!!categoryDeleteTarget} title="删除收费分类" danger confirmText="删除" onConfirm={confirmCategoryDelete} onClose={() => setCategoryDeleteTarget(null)}>
      {categoryDeleteTarget ? (<>确定删除分类「<strong>{categoryDeleteTarget.name}</strong>」吗？分类下仍有收费项目时不允许删除。</>) : null}
    </ConfirmDialog>

    <ConfirmDialog
      open={!!rowKindTarget}
      title="修改耗材收费性质"
      confirmText="确认修改并解除库存关联"
      loading={!!rowKindTarget && kindSavingId === rowKindTarget.item.id}
      onClose={() => { if (!kindSavingId) setRowKindTarget(null); }}
      onConfirm={async () => {
        if (!rowKindTarget) return;
        const target = rowKindTarget;
        await changeRowKind(target.item, target.kind);
        setRowKindTarget(null);
      }}
    >
      {rowKindTarget ? <>
        <p>将「{rowKindTarget.item.name}」改为「{KIND_LABELS[rowKindTarget.kind]}」后，会清除其库存关联、零差率/自主定价配置和默认出库数量。</p>
        <p>之后收费不再扣减库存；已有账单、出库流水和历史成本不会被修改。</p>
      </> : null}
    </ConfirmDialog>

    <ConfirmDialog
      open={batchConfirmOpen}
      title="批量确认费用性质"
      confirmText={`确认保存 ${batchTargetIds.length} 项`}
      loading={batchSaving}
      onClose={() => !batchSaving && setBatchConfirmOpen(false)}
      onConfirm={confirmBatchKind}
    >
      <p>将已勾选的 <strong>{batchTargetIds.length}</strong> 项统一设为「<strong>{batchKind ? KIND_LABELS[batchKind] : ''}</strong>」，并记录操作人和审计日志。</p>
      {batchKind === 'CONSUMABLE' ? <p>新转为耗材的项目会默认关闭单项、整单和会员折扣；不会自动关联库存或生成采购价，保存后请逐项编辑核对。</p> : null}
      {batchKind && batchKind !== 'CONSUMABLE' ? <p>原耗材项目的库存关联和耗材定价配置会被清除，之后收费不再扣减库存；历史账单不受影响。</p> : null}
      <p>若任一项目刚被其他窗口修改或删除，整批不会保存。</p>
    </ConfirmDialog>
  </div>;
}

function PackagesTab() {
  const { currentUser, can } = useSession();
  const isAdmin = can('action.chargeCatalogManage');
  const { toast } = useToast();
  const packages = useLiveQuery(() => db.chargePackages.orderBy('sortOrder').toArray(), [], []) ?? [];
  const items = useLiveQuery(async () => (await db.treatmentItems.toArray())
    .sort((left, right) => left.sortOrder - right.sortOrder), [], []) ?? [];
  const categories = useLiveQuery(() => db.chargeCategories.orderBy('sortOrder').toArray(), [], []) ?? [];
  const selectableItems = items.filter((item) => !item.pricingRole || item.pricingRole === 'BASE');
  const [activeId, setActiveId] = useState('');
  const [editing, setEditing] = useState<ChargePackage | null>(null);
  const [formOpen, setFormOpen] = useState(false);
  const [draftName, setDraftName] = useState('');
  const [draftLines, setDraftLines] = useState<ChargePackage['lines']>([]);
  const [keyword, setKeyword] = useState('');
  const [expanded, setExpanded] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<ChargePackage | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [dragId, setDragId] = useState('');

  const activePackage = packages.find((item) => item.id === activeId) ?? packages[0];
  const itemById = useMemo(() => new Map(items.map((item) => [item.id, item])), [items]);
  const categoryById = useMemo(() => new Map(categories.map((item) => [item.id, item])), [categories]);
  const pickerGroups = useMemo(() => {
    const value = keyword.trim().toLowerCase();
    const matches = (item: TreatmentItem) => !value
      || item.name.toLowerCase().includes(value) || item.code.toLowerCase().includes(value);
    const knownIds = new Set(categories.map((cat) => cat.id));
    const groups = categories.map((cat) => ({
      key: cat.id,
      name: cat.name,
      items: selectableItems.filter((item) => item.category === cat.id && matches(item)),
    }));
    const uncategorized = selectableItems.filter((item) => (!item.category || !knownIds.has(item.category)) && matches(item));
    if (uncategorized.length) groups.push({ key: '__uncategorized__', name: '未分类', items: uncategorized });
    return groups.filter((group) => group.items.length > 0);
  }, [categories, selectableItems, keyword]);
  const draftTotal = draftLines.reduce((sum, line) => sum + (itemById.get(line.itemId)?.price ?? 0) * line.quantity, 0);

  function toggleGroup(key: string): void {
    setExpanded((before) => before.includes(key) ? before.filter((item) => item !== key) : [...before, key]);
  }

  function addLine(item: TreatmentItem): void {
    if (draftLines.some((line) => line.itemId === item.id)) {
      toast('该项目已在组合中，可在右侧调整数量', 'info');
      return;
    }
    setDraftLines((before) => [...before, { itemId: item.id, quantity: 1 }]);
  }

  function resetPicker(): void {
    setKeyword('');
    setExpanded([]);
  }
  const lines = activePackage?.lines ?? [];
  const total = lines.reduce((sum, line) => {
    const item = itemById.get(line.itemId);
    return sum + (item?.price ?? 0) * line.quantity;
  }, 0);

  function openNew(): void {
    setEditing(null);
    setDraftName('');
    setDraftLines([]);
    resetPicker();
    setFormOpen(true);
  }

  function openEdit(pack: ChargePackage): void {
    setEditing(pack);
    setDraftName(pack.name);
    setDraftLines(pack.lines.map((line) => ({ ...line })));
    resetPicker();
    setFormOpen(true);
  }

  async function submit(): Promise<void> {
    if (!currentUser) return;
    if (!draftName.trim()) {
      toast('请填写组合名称', 'info');
      return;
    }
    if (draftLines.length === 0) {
      toast('请至少添加一个收费项目', 'info');
      return;
    }
    setSaving(true);
    try {
      const saved = await saveChargePackage({ id: editing?.id, name: draftName, lines: draftLines }, currentUser.id);
      toast(editing ? '已保存组合收费' : '已新增组合收费');
      setActiveId(saved.id);
      setFormOpen(false);
    } catch (error) {
      toast(error instanceof Error ? error.message : '保存失败，请重试', 'error');
    } finally {
      setSaving(false);
    }
  }

  async function confirmDelete(): Promise<void> {
    if (!currentUser || !deleteTarget) return;
    setDeleting(true);
    try {
      await deleteChargePackage(deleteTarget.id, currentUser.id);
      toast(`已删除组合「${deleteTarget.name}」`);
      setDeleteTarget(null);
      setActiveId('');
    } catch (error) {
      toast(error instanceof Error ? error.message : '删除失败，请重试', 'error');
    } finally {
      setDeleting(false);
    }
  }

  async function dropPackage(targetId: string): Promise<void> {
    if (!currentUser || !dragId || dragId === targetId) return;
    const ids = packages.map((item) => item.id);
    const from = ids.indexOf(dragId);
    const to = ids.indexOf(targetId);
    if (from < 0 || to < 0) return;
    ids.splice(to, 0, ...ids.splice(from, 1));
    setDragId('');
    try {
      await db.transaction('rw', [db.chargePackages, db.outbox], async () => {
        for (let index = 0; index < ids.length; index += 1) {
          const pack = await db.chargePackages.get(ids[index]);
          if (!pack || pack.sortOrder === index) continue;
          await db.chargePackages.put({ ...pack, sortOrder: index, updatedAt: nowIso() });
        }
      });
    } catch (error) {
      toast(error instanceof Error ? error.message : '调整排序失败', 'error');
    }
  }

  return <div className="charge-layout">
    <aside className="charge-side">
      <div className="charge-side-toolbar charge-side-toolbar-block">
        <Button size="sm" variant="primary" icon={<Plus size={13} />} disabled={!isAdmin || !items.length} onClick={openNew}>新增组合收费</Button>
      </div>
      <div className="charge-side-head">名称</div>
      <div className="charge-side-list">
        {packages.length === 0 && <div className="charge-side-empty">暂无组合收费</div>}
        {packages.map((pack) => (
          <div
            key={pack.id}
            className={`charge-cat-row${activePackage?.id === pack.id ? ' active' : ''}`}
            draggable={isAdmin}
            onDragStart={() => setDragId(pack.id)}
            onDragOver={(event) => event.preventDefault()}
            onDrop={() => void dropPackage(pack.id)}
          >
            <GripVertical size={13} className="charge-drag" />
            <button type="button" className="charge-cat-name" title={pack.name} onClick={() => setActiveId(pack.id)}>{pack.name}</button>
            <span className="charge-cat-actions">
              <button type="button" disabled={!isAdmin} aria-label={`编辑 ${pack.name}`} onClick={() => openEdit(pack)}><Pencil size={12} /></button>
              <button type="button" disabled={!isAdmin} aria-label={`删除 ${pack.name}`} onClick={() => setDeleteTarget(pack)}><Trash2 size={12} /></button>
            </span>
          </div>
        ))}
      </div>
    </aside>
    <section className="charge-main">
      <div className="charge-table-wrap">
        <table className="charge-table charge-package-table">
          <thead>
            <tr>
              <th>收费分类</th>
              <th className="charge-col-name">项目名称</th>
              <th>项目编码</th>
              <th className="charge-col-center">单位</th>
              <th className="charge-col-center">单价</th>
              <th className="charge-col-center">数量</th>
              <th className="charge-col-center">合计</th>
            </tr>
          </thead>
          <tbody>
            {lines.length === 0 && <tr><td colSpan={7} className="charge-empty-cell">选择左侧组合查看明细，或点击「新增组合收费」创建。</td></tr>}
            {lines.map((line, index) => {
              const item = itemById.get(line.itemId);
              return (
                <tr key={`${line.itemId}-${index}`}>
                  <td>{item ? categoryById.get(item.category)?.name ?? '未分类' : '项目已删除'}</td>
                  <td className="charge-col-name">{item?.name ?? '—'}</td>
                  <td>{item?.code ?? '—'}</td>
                  <td className="charge-col-center">{item?.unit ?? '—'}</td>
                  <td className="charge-col-center">¥{item?.price ?? 0}</td>
                  <td className="charge-col-center">{line.quantity}</td>
                  <td className="charge-col-center">¥{(item?.price ?? 0) * line.quantity}</td>
                </tr>
              );
            })}
          </tbody>
          {lines.length > 0 && <tfoot>
            <tr>
              <td colSpan={6} className="charge-total-label">合计：</td>
              <td className="charge-col-center">¥{total}</td>
            </tr>
          </tfoot>}
        </table>
      </div>
    </section>

    <Modal open={formOpen} onClose={() => !saving && setFormOpen(false)} title={editing ? '编辑组合收费' : '新增组合收费'} width={800}
      footer={<><Button onClick={() => setFormOpen(false)} disabled={saving}>取消</Button><Button variant="primary" onClick={submit} loading={saving} disabled={!isAdmin}>确定</Button></>}>
      <div className="charge-package-form">
        <Field label="组合名称" required>
          <input className="input" value={draftName} maxLength={60} onChange={(event) => setDraftName(event.target.value)} placeholder="如 基础收费组合" />
        </Field>
        <div className="charge-package-picker">
          <aside className="charge-picker-side">
            <div className="charge-picker-search">
              <Search size={13} />
              <input value={keyword} onChange={(event) => setKeyword(event.target.value)} placeholder="搜索收费项目" aria-label="搜索收费项目" />
            </div>
            <div className="charge-picker-list">
              {pickerGroups.length === 0 && <div className="charge-picker-empty">暂无可用收费项目</div>}
              {pickerGroups.map((group, index) => {
                const open = expanded.includes(group.key) || !!keyword.trim() || (expanded.length === 0 && index === 0);
                return (
                  <div className="charge-picker-group" key={group.key}>
                    <button type="button" className={`charge-picker-group-head${open ? ' open' : ''}`} onClick={() => toggleGroup(group.key)}>
                      {open ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                      <span>{group.name}</span>
                      <em className="charge-picker-count">{group.items.length}</em>
                    </button>
                    {open && (group.items.length
                      ? group.items.map((item) => (
                        <button type="button" key={item.id} className="charge-picker-item" onClick={() => addLine(item)} title={`添加 ${item.name}`}>
                          <span className="charge-picker-item-text">
                            <b>{item.name}</b>
                            <small>{item.code}</small>
                          </span>
                          <em>¥{item.price}</em>
                        </button>
                      ))
                      : <div className="charge-picker-group-empty">该分类暂无项目</div>)}
                  </div>
                );
              })}
            </div>
          </aside>
          <section className="charge-picker-main">
            <div className="charge-table-wrap charge-picker-table-wrap">
              <table className="charge-table charge-package-table">
                <thead>
                  <tr>
                    <th>收费分类</th>
                    <th className="charge-col-name">项目名称</th>
                    <th>项目编码</th>
                    <th className="charge-col-center">单位</th>
                    <th className="charge-col-center">单价</th>
                    <th className="charge-col-center">数量</th>
                    <th className="charge-col-center">合计</th>
                    <th className="charge-col-center">操作</th>
                  </tr>
                </thead>
                <tbody>
                  {draftLines.length === 0 && (
                    <tr><td colSpan={8} className="charge-picker-empty-cell"><EmptyState compact icon={<Folder size={28} strokeWidth={1.5} />} title="暂无数据" /></td></tr>
                  )}
                  {draftLines.map((line, index) => {
                    const item = itemById.get(line.itemId);
                    return (
                      <tr key={`${line.itemId}-${index}`}>
                        <td>{item ? categoryById.get(item.category)?.name ?? '未分类' : '项目已删除'}</td>
                        <td className="charge-col-name">{item?.name ?? '—'}</td>
                        <td>{item?.code ?? '—'}</td>
                        <td className="charge-col-center">{item?.unit ?? '—'}</td>
                        <td className="charge-col-center">¥{item?.price ?? 0}</td>
                        <td className="charge-col-center">
                          <input className="input charge-package-qty" type="number" min={1} step={1} value={line.quantity}
                            onChange={(event) => setDraftLines((before) => before.map((row, rowIndex) => rowIndex === index ? { ...row, quantity: Math.max(1, Number(event.target.value) || 1) } : row))} />
                        </td>
                        <td className="charge-col-center">¥{(item?.price ?? 0) * line.quantity}</td>
                        <td className="charge-col-center">
                          <button type="button" className="charge-package-remove" onClick={() => setDraftLines((before) => before.filter((_, rowIndex) => rowIndex !== index))} aria-label="移除"><X size={14} /></button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
                {draftLines.length > 0 && (
                  <tfoot>
                    <tr>
                      <td colSpan={6} className="charge-total-label">合计：</td>
                      <td className="charge-col-center">¥{draftTotal}</td>
                      <td />
                    </tr>
                  </tfoot>
                )}
              </table>
            </div>
          </section>
        </div>
      </div>
    </Modal>

    <ConfirmDialog open={!!deleteTarget} title="删除组合收费" danger confirmText="删除" loading={deleting} onConfirm={confirmDelete} onClose={() => !deleting && setDeleteTarget(null)}>
      {deleteTarget ? (<>确定删除组合「<strong>{deleteTarget.name}</strong>」吗？已产生的收费记录不受影响。</>) : null}
    </ConfirmDialog>
  </div>;
}

function MethodsTab() {
  const { currentUser, can } = useSession();
  const isAdmin = can('action.chargeCatalogManage');
  const { toast } = useToast();
  const methods = useLiveQuery(() => db.chargeMethods.orderBy('sortOrder').toArray(), [], []) ?? [];
  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<ChargeMethod | null>(null);
  const [name, setName] = useState('');
  const [saving, setSaving] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<ChargeMethod | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [dragId, setDragId] = useState('');

  function openNew(): void {
    setEditing(null);
    setName('');
    setFormOpen(true);
  }

  function openEdit(method: ChargeMethod): void {
    setEditing(method);
    setName(method.name);
    setFormOpen(true);
  }

  async function submit(): Promise<void> {
    if (!currentUser) return;
    setSaving(true);
    try {
      await saveChargeMethod({ id: editing?.id, name }, currentUser.id);
      toast(editing ? '已保存收费方式' : '已新增收费方式');
      setFormOpen(false);
    } catch (error) {
      toast(error instanceof Error ? error.message : '保存失败，请重试', 'error');
    } finally {
      setSaving(false);
    }
  }

  async function confirmDelete(): Promise<void> {
    if (!currentUser || !deleteTarget) return;
    setDeleting(true);
    try {
      await deleteChargeMethod(deleteTarget.id, currentUser.id);
      toast(`已删除收费方式「${deleteTarget.name}」`);
      setDeleteTarget(null);
    } catch (error) {
      toast(error instanceof Error ? error.message : '删除失败，请重试', 'error');
    } finally {
      setDeleting(false);
    }
  }

  async function drop(targetId: string): Promise<void> {
    if (!currentUser || !dragId || dragId === targetId) return;
    const ids = methods.map((item) => item.id);
    const from = ids.indexOf(dragId);
    const to = ids.indexOf(targetId);
    if (from < 0 || to < 0) return;
    ids.splice(to, 0, ...ids.splice(from, 1));
    setDragId('');
    try {
      await reorderChargeMethods(ids, currentUser.id);
    } catch (error) {
      toast(error instanceof Error ? error.message : '调整排序失败', 'error');
    }
  }

  return <div className="charge-method-panel">
    <div className="charge-toolbar">
      <Button size="sm" variant="primary" icon={<Plus size={13} />} disabled={!isAdmin} onClick={openNew}>新增收费方式</Button>
      <span className="charge-toolbar-hint">拖拽行可调整收费方式在收费页的展示顺序</span>
    </div>
    <Notice tone="blue">收费方式清单用于收费页的展示与排序；财务记账的支付方式仍按系统内置类型入账，避免历史账目口径变化。</Notice>
    <div className="charge-table-wrap">
      <table className="charge-table charge-method-table">
        <thead>
          <tr>
            <th className="charge-col-drag" />
            <th className="charge-col-order">序号</th>
            <th>名称</th>
            <th className="charge-col-actions">操作</th>
          </tr>
        </thead>
        <tbody>
          {methods.length === 0 && <tr><td colSpan={4} className="charge-empty-cell">暂无收费方式</td></tr>}
          {methods.map((method, index) => (
            <tr
              key={method.id}
              draggable={isAdmin}
              onDragStart={() => setDragId(method.id)}
              onDragOver={(event) => event.preventDefault()}
              onDrop={() => void drop(method.id)}
            >
              <td className="charge-col-drag"><GripVertical size={13} className="charge-drag" /></td>
              <td className="charge-col-order">{index + 1}</td>
              <td>{method.name}</td>
              <td className="charge-col-actions">
                <button type="button" className="charge-outline-btn" disabled={!isAdmin} onClick={() => openEdit(method)}>编辑</button>
                <button type="button" className="charge-outline-btn" disabled={!isAdmin} onClick={() => setDeleteTarget(method)}>删除</button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>

    <Modal open={formOpen} onClose={() => !saving && setFormOpen(false)} title={editing ? '编辑收费方式' : '新增收费方式'} width={420}
      footer={<><Button onClick={() => setFormOpen(false)} disabled={saving}>取消</Button><Button variant="primary" onClick={submit} loading={saving} disabled={!isAdmin}>保存</Button></>}>
      <Field label="名称" required>
        <input className="input" value={name} maxLength={20} onChange={(event) => setName(event.target.value)} placeholder="如 银行卡 / 医保" />
      </Field>
    </Modal>

    <ConfirmDialog open={!!deleteTarget} title="删除收费方式" danger confirmText="删除" loading={deleting} onConfirm={confirmDelete} onClose={() => !deleting && setDeleteTarget(null)}>
      {deleteTarget ? (<>确定删除收费方式「<strong>{deleteTarget.name}</strong>」吗？</>) : null}
    </ConfirmDialog>
  </div>;
}
