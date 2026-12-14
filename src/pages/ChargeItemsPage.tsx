import { useMemo, useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  Check, CircleHelp, Download, GripVertical, Pencil, Plus, Trash2, Upload, X,
} from 'lucide-react';
import { db } from '@/data/db';
import type { ChargeCategory, ChargeMethod, ChargePackage, TreatmentItem } from '@/domain/types';
import { downloadBlob, nowIso, todayLocal } from '@/services/id';
import {
  deleteChargeCategory, deleteChargeMethod, deleteChargePackage, reorderChargeCategories,
  reorderChargeMethods, saveChargeCategory, saveChargeMethod, saveChargePackage,
} from '@/services/chargeCatalogService';
import {
  deleteTreatmentItem, reorderTreatmentItems, saveTreatmentItem, setTreatmentItemDiscount,
} from '@/services/treatmentItemService';
import { useSession } from '@/services/session';
import { Button, ConfirmDialog, Field, Modal, Notice, PageHeader, useToast } from '@/components/ui';

type ChargeTab = 'items' | 'packages' | 'methods';

const TABS: Array<{ id: ChargeTab; label: string }> = [
  { id: 'items', label: '收费项目设置' },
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
}

const EMPTY_DRAFT: ChargeDraft = {
  category: '', code: '', name: '', price: '', unit: '次', active: true,
  allowItemDiscount: true, allowOrderDiscount: true,
};

function ItemsTab() {
  const { currentUser, isAdmin } = useSession();
  const { toast } = useToast();
  const categories = useLiveQuery(() => db.chargeCategories.orderBy('sortOrder').toArray(), [], []) ?? [];
  const items = useLiveQuery(() => db.treatmentItems.orderBy('sortOrder').toArray(), [], []) ?? [];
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
  const fileRef = useRef<HTMLInputElement>(null);

  const activeCategory = categories.find((item) => item.id === activeCategoryId) ?? categories[0];
  const rows = items.filter((item) => (activeCategory ? item.category === activeCategory.id : true)
    && (!keyword.trim() || item.name.includes(keyword.trim()) || item.code.toLowerCase().includes(keyword.trim().toLowerCase())));
  const categoryById = useMemo(() => new Map(categories.map((item) => [item.id, item])), [categories]);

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
      }, currentUser.id);
      toast(editing ? '已保存收费项目' : '已新增收费项目');
      setFormOpen(false);
    } catch (error) {
      toast(error instanceof Error ? error.message : '保存失败，请重试', 'error');
    } finally {
      setSaving(false);
    }
  }

  async function toggleDiscount(item: TreatmentItem, field: 'allowItemDiscount' | 'allowOrderDiscount'): Promise<void> {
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
    const header = '项目名称,项目编码,单位,单价,分类,允许单项折扣,允许整单折扣';
    const lines = rows.map((item) => [
      item.name, item.code, item.unit, item.price.toFixed(2),
      categoryById.get(item.category)?.name ?? '', item.allowItemDiscount !== false ? '是' : '否',
      item.allowOrderDiscount !== false ? '是' : '否',
    ].join(','));
    const csv = `\uFEFF${[header, ...lines].join('\r\n')}`;
    downloadBlob(new Blob([csv], { type: 'text/csv;charset=utf-8' }), `收费项目-${todayLocal()}.csv`);
  }

  async function importCsv(file: File): Promise<void> {
    if (!currentUser) return;
    const text = await file.text();
    const lines = text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
    if (!lines.length) { toast('文件中没有可导入的行', 'info'); return; }
    const start = lines[0].includes('项目名称') ? 1 : 0;
    let created = 0;
    let skipped = 0;
    for (let index = start; index < lines.length; index += 1) {
      const cells = lines[index].split(',').map((cell) => cell.trim().replace(/^"|"$/g, ''));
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
            <button type="button" className="charge-cat-name" onClick={() => setActiveCategoryId(category.id)}>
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
          <Button size="sm" variant="primary" onClick={() => setKeyword(keywordInput)}>查询</Button>
          <Button size="sm" onClick={() => { setKeywordInput(''); setKeyword(''); }}>重置</Button>
        </div>
      </div>
      <div className="charge-table-wrap">
        <table className="charge-table">
          <thead>
            <tr>
              <th className="charge-col-name">项目名称</th>
              <th>项目编码</th>
              <th className="charge-col-center">单位</th>
              <th className="charge-col-center">单价（元）</th>
              <th className="charge-col-center">允许单项折扣</th>
              <th className="charge-col-center">允许整单折扣</th>
              <th className="charge-col-actions">操作</th>
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 && <tr><td colSpan={7} className="charge-empty-cell">该分类下暂无收费项目</td></tr>}
            {rows.map((item) => (
              <tr
                key={item.id}
                draggable={isAdmin}
                onDragStart={() => setDragItemId(item.id)}
                onDragOver={(event) => event.preventDefault()}
                onDrop={() => void dropItem(item.id)}
                className={item.active ? undefined : 'row-inactive'}
              >
                <td className="charge-col-name">
                  <span className="charge-row-name"><GripVertical size={12} className="charge-drag" />{item.name}</span>
                </td>
                <td>{item.code}</td>
                <td className="charge-col-center">{item.unit}</td>
                <td className="charge-col-center">¥{item.price}</td>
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

    <Modal open={formOpen} onClose={() => !saving && setFormOpen(false)} title={editing ? '编辑收费项目' : '新增项目'} width={520}
      footer={<><Button onClick={() => setFormOpen(false)} disabled={saving}>取消</Button><Button variant="primary" onClick={submit} disabled={!isAdmin || saving} loading={saving}>保存</Button></>}>
      <div className="form-grid">
        <Field label="收费分类" required>
          <select className="select" value={draft.category} onChange={(event) => setDraft({ ...draft, category: event.target.value })} disabled={!isAdmin || saving}>
            {categories.map((category) => <option key={category.id} value={category.id}>{category.name}</option>)}
          </select>
        </Field>
        <Field label="项目编码" required hint="门诊内唯一，如 EX001">
          <input className="input" value={draft.code} onChange={(event) => setDraft({ ...draft, code: event.target.value })} disabled={!isAdmin || saving} placeholder="如 EX001" />
        </Field>
        <Field label="项目名称" required className="form-span-2">
          <input className="input" value={draft.name} onChange={(event) => setDraft({ ...draft, name: event.target.value })} disabled={!isAdmin || saving} placeholder="如 口腔检查费" />
        </Field>
        <Field label="单价（元）" required>
          <input type="number" min={0} step="0.01" className="input" value={draft.price} onChange={(event) => setDraft({ ...draft, price: event.target.value })} disabled={!isAdmin || saving} />
        </Field>
        <Field label="单位" hint="如 次 / 颗 / 项">
          <input className="input" value={draft.unit} onChange={(event) => setDraft({ ...draft, unit: event.target.value })} disabled={!isAdmin || saving} placeholder="次" />
        </Field>
        <Field label="折扣规则" className="form-span-2">
          <div className="charge-flag-fields">
            <label><input type="checkbox" checked={draft.allowItemDiscount} onChange={(event) => setDraft({ ...draft, allowItemDiscount: event.target.checked })} disabled={!isAdmin || saving} />允许单项折扣</label>
            <label><input type="checkbox" checked={draft.allowOrderDiscount} onChange={(event) => setDraft({ ...draft, allowOrderDiscount: event.target.checked })} disabled={!isAdmin || saving} />允许整单折扣</label>
            <label><input type="checkbox" checked={draft.active} onChange={(event) => setDraft({ ...draft, active: event.target.checked })} disabled={!isAdmin || saving} />启用（停用后划价不展示）</label>
          </div>
        </Field>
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
  </div>;
}

function PackagesTab() {
  const { currentUser, isAdmin } = useSession();
  const { toast } = useToast();
  const packages = useLiveQuery(() => db.chargePackages.orderBy('sortOrder').toArray(), [], []) ?? [];
  const items = useLiveQuery(() => db.treatmentItems.orderBy('sortOrder').toArray(), [], []) ?? [];
  const categories = useLiveQuery(() => db.chargeCategories.orderBy('sortOrder').toArray(), [], []) ?? [];
  const [activeId, setActiveId] = useState('');
  const [editing, setEditing] = useState<ChargePackage | null>(null);
  const [formOpen, setFormOpen] = useState(false);
  const [draftName, setDraftName] = useState('');
  const [draftLines, setDraftLines] = useState<ChargePackage['lines']>([]);
  const [saving, setSaving] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<ChargePackage | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [dragId, setDragId] = useState('');

  const activePackage = packages.find((item) => item.id === activeId) ?? packages[0];
  const itemById = useMemo(() => new Map(items.map((item) => [item.id, item])), [items]);
  const categoryById = useMemo(() => new Map(categories.map((item) => [item.id, item])), [categories]);
  const lines = activePackage?.lines ?? [];
  const total = lines.reduce((sum, line) => {
    const item = itemById.get(line.itemId);
    return sum + (item?.price ?? 0) * line.quantity;
  }, 0);

  function openNew(): void {
    setEditing(null);
    setDraftName('');
    setDraftLines([{ itemId: items[0]?.id ?? '', quantity: 1 }]);
    setFormOpen(true);
  }

  function openEdit(pack: ChargePackage): void {
    setEditing(pack);
    setDraftName(pack.name);
    setDraftLines(pack.lines.map((line) => ({ ...line })));
    setFormOpen(true);
  }

  async function submit(): Promise<void> {
    if (!currentUser) return;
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

    <Modal open={formOpen} onClose={() => !saving && setFormOpen(false)} title={editing ? '编辑组合收费' : '新增组合收费'} width={620}
      footer={<><Button onClick={() => setFormOpen(false)} disabled={saving}>取消</Button><Button variant="primary" onClick={submit} loading={saving} disabled={!isAdmin}>保存</Button></>}>
      <div className="charge-package-form">
        <Field label="组合名称" required>
          <input className="input" value={draftName} maxLength={60} onChange={(event) => setDraftName(event.target.value)} placeholder="如 基础收费" />
        </Field>
        <div className="charge-package-lines">
          <div className="charge-package-lines-head"><span>收费项目</span><span>数量</span><span /></div>
          {draftLines.map((line, index) => (
            <div className="charge-package-line" key={`${line.itemId}-${index}`}>
              <select className="select" value={line.itemId} onChange={(event) => setDraftLines((before) => before.map((row, rowIndex) => rowIndex === index ? { ...row, itemId: event.target.value } : row))}>
                {items.map((item) => <option key={item.id} value={item.id}>{categoryById.get(item.category)?.name ?? '未分类'} / {item.name}</option>)}
              </select>
              <input className="input" type="number" min={1} step={1} value={line.quantity} onChange={(event) => setDraftLines((before) => before.map((row, rowIndex) => rowIndex === index ? { ...row, quantity: Math.max(1, Number(event.target.value) || 1) } : row))} />
              <button type="button" className="charge-package-remove" onClick={() => setDraftLines((before) => before.filter((_, rowIndex) => rowIndex !== index))}><X size={14} /></button>
            </div>
          ))}
          <Button size="sm" icon={<Plus size={13} />} onClick={() => setDraftLines((before) => [...before, { itemId: items[0]?.id ?? '', quantity: 1 }])}>添加一行</Button>
        </div>
      </div>
    </Modal>

    <ConfirmDialog open={!!deleteTarget} title="删除组合收费" danger confirmText="删除" loading={deleting} onConfirm={confirmDelete} onClose={() => !deleting && setDeleteTarget(null)}>
      {deleteTarget ? (<>确定删除组合「<strong>{deleteTarget.name}</strong>」吗？已产生的收费记录不受影响。</>) : null}
    </ConfirmDialog>
  </div>;
}

function MethodsTab() {
  const { currentUser, isAdmin } = useSession();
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
