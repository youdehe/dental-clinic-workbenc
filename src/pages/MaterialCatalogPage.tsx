import React, { useEffect, useMemo, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { Boxes, Link2, Pencil, Plus, RotateCcw, Upload } from 'lucide-react';
import { db } from '@/data/db';
import type { InventoryCategory, MaterialCatalogItem } from '@/domain/types';
import {
  MATERIAL_CATEGORIES, deleteMaterial, importMaterials, parseMaterialImport, restoreDefaultMaterials, saveMaterial, syncMaterialToInventory,
} from '@/services/materialCatalogService';
import { formatMoneyFen, parseAmountToFen } from '@/services/financeService';
import { useSession } from '@/services/session';
import {
  Badge, Button, Card, ConfirmDialog, EmptyState, Field, Modal, Notice, PageHeader, useToast,
} from '@/components/ui';

const categoryLabel = (category: InventoryCategory) => MATERIAL_CATEGORIES.find((item) => item.value === category)?.label ?? category;

export function MaterialCatalogPage() {
  const { currentUser, can } = useSession();
  const isAdmin = can('action.materialManage');
  const canSync = can('action.materialSync');
  const { toast } = useToast();
  const materials = useLiveQuery(() => db.materialCatalog.toArray(), [], []) ?? [];

  const [keyword, setKeyword] = useState('');
  const [categoryFilter, setCategoryFilter] = useState<'ALL' | InventoryCategory>('ALL');
  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<MaterialCatalogItem | null>(null);
  const [importOpen, setImportOpen] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<MaterialCatalogItem | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [syncingId, setSyncingId] = useState('');
  const [restoring, setRestoring] = useState(false);

  const filtered = useMemo(() => materials
    .filter((item) => categoryFilter === 'ALL' || item.category === categoryFilter)
    .filter((item) => !keyword || [item.name, item.barcode, item.specification, item.brand, item.manufacturer, item.supplier, item.approvalNo]
      .some((value) => value?.toLowerCase().includes(keyword.toLowerCase())))
    .sort((a, b) => a.name.localeCompare(b.name, 'zh-CN')), [materials, categoryFilter, keyword]);

  const syncedCount = materials.filter((item) => item.syncedItemId).length;

  const sync = async (item: MaterialCatalogItem) => {
    if (!currentUser) return;
    setSyncingId(item.id);
    try {
      const result = await syncMaterialToInventory(item.id, currentUser.id);
      toast(result.created ? `已同步为物资档案「${item.name}」，库存为 0，请通过入库登记数量` : `已关联已有物资档案「${item.name}」`);
    } catch (error) { toast(error instanceof Error ? error.message : '同步失败', 'error'); }
    finally { setSyncingId(''); }
  };

  const toggle = async (item: MaterialCatalogItem) => {
    if (!currentUser) return;
    try {
      await saveMaterial({ ...item, active: !item.active }, currentUser.id);
      toast(item.active ? '材料已停用' : '材料已启用');
    } catch (error) { toast(error instanceof Error ? error.message : '操作失败', 'error'); }
  };

  const restoreDefaults = async () => {
    if (!currentUser) return;
    setRestoring(true);
    try {
      const result = await restoreDefaultMaterials(currentUser.id);
      toast(result.created ? `已补充 ${result.created} 条默认材料` : '默认目录已完整，无需补充');
    } catch (error) { toast(error instanceof Error ? error.message : '补充失败', 'error'); }
    finally { setRestoring(false); }
  };

  const confirmDelete = async () => {
    if (!currentUser || !deleteTarget) return;
    setDeleting(true);
    try {
      await deleteMaterial(deleteTarget.id, currentUser.id);
      toast(`已删除「${deleteTarget.name}」`);
      setDeleteTarget(null);
    } catch (error) { toast(error instanceof Error ? error.message : '删除失败', 'error'); }
    finally { setDeleting(false); }
  };

  return <div className="management-page material-catalog-page">
    <PageHeader
      title="库房材料"
      description="维护材料、器材的基础数据（图片、名称、分类、规格、单位、品牌与生产企业），作为物资建档的标准目录，可一键同步为库房物资。"
      actions={<div className="material-actions">
        <Button icon={<RotateCcw size={15} />} loading={restoring} disabled={!isAdmin} onClick={() => void restoreDefaults()}>补充默认目录</Button>
        <Button icon={<Upload size={15} />} disabled={!isAdmin} onClick={() => setImportOpen(true)}>批量导入</Button>
        <Button variant="primary" icon={<Plus size={15} />} disabled={!isAdmin} onClick={() => { setEditing(null); setFormOpen(true); }}>新增材料</Button>
      </div>}
    />
    {!isAdmin && <Notice tone="orange">当前角色仅可查看。维护材料目录请切换为门诊管理员。</Notice>}
    <Notice tone="gray">参考价只用于建档时参考，不参与库存金额、财务流水或成本核算；同步生成的物资初始库存为 0，实际数量需通过入库登记。带「默认」标记的条目采集自梅苗苗、励齿、e看牙商城公开商品页（采集日期 2026-12-14），可直接编辑、停用或删除；删除后可用「补充默认目录」手动恢复，不会覆盖已修改的内容。</Notice>

    <Card>
      <div className="card-header">
        <div className="card-title">材料 / 器材目录 <Badge tone="gray">{materials.length}</Badge></div>
        <div className="material-filters">
          <input className="input" value={keyword} onChange={(event) => setKeyword(event.target.value)} placeholder="搜索名称 / 规格 / 品牌 / 供应商" />
          <select className="select" value={categoryFilter} onChange={(event) => setCategoryFilter(event.target.value as 'ALL' | InventoryCategory)}>
            <option value="ALL">全部分类</option>
            {MATERIAL_CATEGORIES.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}
          </select>
        </div>
      </div>
      {!filtered.length
        ? <EmptyState compact icon={<Boxes size={26} />} title={materials.length ? '没有匹配的材料' : '还没有材料数据'} description={materials.length ? '调整搜索词或分类筛选。' : '可新增一条，或批量粘贴导入材料 / 器材清单。'} />
        : <div className="table-wrap"><table className="data-table material-table">
          <thead><tr><th>名称</th><th>分类</th><th>单位</th><th>参考价</th><th>品牌 / 生产企业</th><th>状态</th><th>库房</th><th style={{ textAlign: 'right' }}>操作</th></tr></thead>
          <tbody>{filtered.map((item) => <tr key={item.id} className={item.active ? '' : 'row-inactive'}>
            <td>
              <div className="material-name-cell">
                {item.imageUrl
                  ? <img className="material-thumb" src={item.imageUrl} alt={item.name} loading="lazy" />
                  : <span className="material-thumb material-thumb-empty"><Boxes size={16} /></span>}
                <div>
                  <div className="material-title-line">
                    <strong>{item.name}</strong>
                    {item.isDefault && <span className="material-default-tag">默认</span>}
                  </div>
                  <div className="cell-secondary">
                    {[item.specification, item.barcode ? `条码 ${item.barcode}` : ''].filter(Boolean).join(' · ') || '—'}
                  </div>
                </div>
              </div>
            </td>
            <td>{categoryLabel(item.category)}</td>
            <td>{item.unit}</td>
            <td>{item.referencePriceFen ? `${formatMoneyFen(item.referencePriceFen)} 元` : '—'}</td>
            <td className="cell-secondary">
              <div>{[item.brand, item.manufacturer].filter(Boolean).join(' / ') || '—'}</div>
              <div className="material-source">
                {item.supplier || item.sourcePlatform || ''}
                {item.sourceUrl && <a href={item.sourceUrl} target="_blank" rel="noreferrer">来源</a>}
                {item.approvalNo && <span>{item.approvalNo}</span>}
              </div>
            </td>
            <td>{item.active ? <Badge tone="green">启用</Badge> : <Badge tone="gray">停用</Badge>}</td>
            <td>{item.syncedItemId ? <Badge tone="blue">已同步</Badge> : <span className="cell-secondary">未同步</span>}</td>
            <td><div className="table-actions">
              {!item.syncedItemId && <Button size="sm" variant="ghost" icon={<Link2 size={13} />} loading={syncingId === item.id} disabled={!canSync} onClick={() => void sync(item)}>同步到库房</Button>}
              <Button size="sm" variant="ghost" icon={<Pencil size={13} />} disabled={!isAdmin} onClick={() => { setEditing(item); setFormOpen(true); }}>编辑</Button>
              <Button size="sm" variant="ghost" disabled={!isAdmin} onClick={() => void toggle(item)}>{item.active ? '停用' : '启用'}</Button>
              <Button size="sm" variant="link" disabled={!isAdmin || !!item.syncedItemId} onClick={() => setDeleteTarget(item)}>删除</Button>
            </div></td>
          </tr>)}</tbody>
        </table></div>}
      <div className="table-summary"><span>共 {materials.length} 条，启用 {materials.filter((item) => item.active).length} 条</span><span>已同步到库房 {syncedCount} 条；已同步条目请用停用代替删除</span></div>
    </Card>

    <MaterialFormModal open={formOpen} material={editing} onClose={() => setFormOpen(false)} />
    <MaterialImportModal open={importOpen} onClose={() => setImportOpen(false)} />
    <ConfirmDialog open={!!deleteTarget} title="删除材料" danger confirmText="删除" loading={deleting} onConfirm={confirmDelete} onClose={() => !deleting && setDeleteTarget(null)}>
      {deleteTarget ? <>确定从目录中删除「<strong>{deleteTarget.name}</strong>」吗？该操作不影响已建立的物资档案。</> : null}
    </ConfirmDialog>
  </div>;
}

function MaterialFormModal({ open, material, onClose }: { open: boolean; material: MaterialCatalogItem | null; onClose: () => void }) {
  const { currentUser } = useSession();
  const { toast } = useToast();
  const [name, setName] = useState('');
  const [barcode, setBarcode] = useState('');
  const [category, setCategory] = useState<InventoryCategory>('MATERIAL');
  const [specification, setSpecification] = useState('');
  const [unit, setUnit] = useState('个');
  const [brand, setBrand] = useState('');
  const [manufacturer, setManufacturer] = useState('');
  const [approvalNo, setApprovalNo] = useState('');
  const [imageUrl, setImageUrl] = useState('');
  const [sourcePlatform, setSourcePlatform] = useState('');
  const [sourceUrl, setSourceUrl] = useState('');
  const [supplier, setSupplier] = useState('');
  const [priceYuan, setPriceYuan] = useState('');
  const [note, setNote] = useState('');
  const [active, setActive] = useState(true);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    setName(material?.name ?? '');
    setBarcode(material?.barcode ?? '');
    setCategory(material?.category ?? 'MATERIAL');
    setSpecification(material?.specification ?? '');
    setUnit(material?.unit ?? '个');
    setBrand(material?.brand ?? '');
    setManufacturer(material?.manufacturer ?? '');
    setApprovalNo(material?.approvalNo ?? '');
    setImageUrl(material?.imageUrl ?? '');
    setSourcePlatform(material?.sourcePlatform ?? '');
    setSourceUrl(material?.sourceUrl ?? '');
    setSupplier(material?.supplier ?? '');
    setPriceYuan(material?.referencePriceFen ? (material.referencePriceFen / 100).toFixed(2) : '');
    setNote(material?.note ?? '');
    setActive(material?.active ?? true);
    setError('');
  }, [open, material]);

  const submit = async () => {
    if (!currentUser) return;
    let referencePriceFen: number | undefined;
    if (priceYuan.trim()) {
      const parsed = parseAmountToFen(priceYuan);
      if (parsed === null) { setError('参考价需为大于 0、最多两位小数的金额（元），留空表示不填。'); return; }
      referencePriceFen = parsed;
    }
    setSaving(true); setError('');
    try {
      await saveMaterial({
        id: material?.id, name, barcode, category, specification, unit, brand, manufacturer, approvalNo,
        imageUrl, sourcePlatform, sourceUrl, supplier, referencePriceFen, note, active,
      }, currentUser.id);
      toast(material ? '材料已更新' : '材料已新增');
      onClose();
    } catch (saveError) { setError(saveError instanceof Error ? saveError.message : '保存失败'); }
    finally { setSaving(false); }
  };

  return <Modal open={open} onClose={onClose} title={material ? '编辑材料' : '新增材料'} width={620}
    footer={<><Button onClick={onClose}>取消</Button><Button variant="primary" loading={saving} onClick={() => void submit()}>保存材料</Button></>}>
    <div className="form-grid">
      <Field label="名称" required><input className="input" value={name} onChange={(event) => setName(event.target.value)} placeholder="如：光固化复合树脂" /></Field>
      <Field label="商品条码 / UDI-DI" hint="用于扫码入库时直接调取本材料；可在首次入库时补录。"><input className="input" value={barcode} onChange={(event) => setBarcode(event.target.value)} placeholder="扫描或输入包装条码" /></Field>
      <Field label="分类"><select className="select" value={category} onChange={(event) => setCategory(event.target.value as InventoryCategory)}>{MATERIAL_CATEGORIES.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}</select></Field>
      <Field label="规格 / 型号"><input className="input" value={specification} onChange={(event) => setSpecification(event.target.value)} placeholder="如：A2 4g/支" /></Field>
      <Field label="单位" required><input className="input" value={unit} onChange={(event) => setUnit(event.target.value)} placeholder="如：支、盒、个、套" /></Field>
      <Field label="品牌"><input className="input" value={brand} onChange={(event) => setBrand(event.target.value)} placeholder="如：3M ESPE、登士柏" /></Field>
      <Field label="生产企业"><input className="input" value={manufacturer} onChange={(event) => setManufacturer(event.target.value)} placeholder="生产企业全称，用于进货查验" /></Field>
      <Field label="注册证 / 备案号"><input className="input" value={approvalNo} onChange={(event) => setApprovalNo(event.target.value)} placeholder="如：国械注进20153170830" /></Field>
      <Field label="参考价（元）" hint="仅作建档参考，不参与金额计算"><input className="input" inputMode="decimal" value={priceYuan} onChange={(event) => setPriceYuan(event.target.value)} placeholder="如：128.00" /></Field>
      <Field label="供应商"><input className="input" value={supplier} onChange={(event) => setSupplier(event.target.value)} placeholder="如：梅苗苗商城" /></Field>
      <Field label="来源平台"><input className="input" value={sourcePlatform} onChange={(event) => setSourcePlatform(event.target.value)} placeholder="如：梅苗苗、励齿、e看牙商城" /></Field>
      <Field label="图片地址" className="span-2" hint="可填站内相对路径（/materials/xxx.jpg）或图片外链">
        <div className="material-image-field">
          <input className="input" value={imageUrl} onChange={(event) => setImageUrl(event.target.value)} placeholder="/materials/xxx.jpg" />
          {imageUrl && <img className="material-image-preview" src={imageUrl} alt="材料图片预览" />}
        </div>
      </Field>
      <Field label="来源链接" className="span-2"><input className="input" value={sourceUrl} onChange={(event) => setSourceUrl(event.target.value)} placeholder="选填，商品页地址，便于复核价格与资质" /></Field>
      <Field label="状态"><label className="checkbox-line"><input type="checkbox" checked={active} onChange={(event) => setActive(event.target.checked)} />启用，可在物资建档时引用</label></Field>
      <Field label="备注" className="span-2"><input className="input" value={note} onChange={(event) => setNote(event.target.value)} placeholder="选填，如适用项目或存放要求" /></Field>
    </div>
    {error && <div style={{ marginTop: 12 }}><Notice tone="red">{error}</Notice></div>}
  </Modal>;
}

function MaterialImportModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { currentUser } = useSession();
  const { toast } = useToast();
  const [text, setText] = useState('');
  const [errors, setErrors] = useState<string[]>([]);
  const [importing, setImporting] = useState(false);

  useEffect(() => { if (open) { setText(''); setErrors([]); } }, [open]);

  const run = async () => {
    if (!currentUser) return;
    const parsed = parseMaterialImport(text);
    setErrors(parsed.errors);
    if (!parsed.rows.length) { if (!parsed.errors.length) setErrors(['没有识别到有效数据行。']); return; }
    setImporting(true);
    try {
      const result = await importMaterials(parsed.rows, currentUser.id);
      toast(`导入完成：新增 ${result.created} 条，更新 ${result.updated} 条`);
      onClose();
    } catch (error) { setErrors([error instanceof Error ? error.message : '导入失败']); }
    finally { setImporting(false); }
  };

  return <Modal open={open} onClose={onClose} title="批量导入材料 / 器材" width={680}
    description="每行一条：名称,分类,规格,单位,参考价。分类可省略（默认口腔材料）；支持逗号或制表符分隔。"
    footer={<><Button onClick={onClose}>取消</Button><Button variant="primary" loading={importing} disabled={!text.trim()} onClick={() => void run()}>开始导入</Button></>}>
    <textarea
      className="input material-import-textarea"
      rows={10}
      value={text}
      onChange={(event) => { setText(event.target.value); if (errors.length) setErrors([]); }}
      placeholder={'光固化复合树脂,口腔材料,A2 4g/支,支,128\n一次性口腔器械盒,一次性耗材,标准装,套,3.5\n高速涡轮手机,器械 / 工具,四孔,把,680'}
    />
    {errors.length > 0 && <ul className="material-import-errors">{errors.map((item) => <li key={item}>{item}</li>)}</ul>}
  </Modal>;
}
