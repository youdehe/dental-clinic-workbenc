import React, { useEffect, useMemo, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { Factory, MapPin, Pencil, Phone, Plus, Power, ReceiptText, Search, UserRound } from 'lucide-react';
import { db } from '@/data/db';
import type { LabFactory, LabFactoryPrice } from '@/domain/types';
import { Badge, Button, Card, ConfirmDialog, EmptyState, Field, Modal, Notice, PageHeader, useToast } from '@/components/ui';
import { useSession } from '@/services/session';
import { saveLabFactory, setLabFactoryActive } from '@/services/labFactoryService';
import { deleteLabFactoryPrice, importLabFactoryPrices, parsePriceImport, saveLabFactoryPrice } from '@/services/labPriceService';
import { formatMoneyFen, parseAmountToFen } from '@/services/financeService';
import { formatDate } from '@/services/id';

type StatusFilter = 'ALL' | 'ACTIVE' | 'INACTIVE';

export function LabFactoriesPage() {
  const { currentUser } = useSession();
  const { toast } = useToast();
  const factories = useLiveQuery(() => db.labFactories.reverse().sortBy('createdAt'), [], []) ?? [];
  const orders = useLiveQuery(() => db.labOrders.toArray(), [], []) ?? [];
  const [keyword, setKeyword] = useState('');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('ALL');
  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<LabFactory | null>(null);
  const [priceFactory, setPriceFactory] = useState<LabFactory | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const orderCounts = useMemo(() => {
    const map = new Map<string, number>();
    for (const order of orders) map.set(order.labName, (map.get(order.labName) ?? 0) + 1);
    return map;
  }, [orders]);

  const filtered = useMemo(() => {
    const query = keyword.trim().toLowerCase();
    return factories.filter((factory) => {
      if (statusFilter === 'ACTIVE' && !factory.active) return false;
      if (statusFilter === 'INACTIVE' && factory.active) return false;
      if (!query) return true;
      return [factory.name, factory.contactName, factory.phone, factory.address, factory.note]
        .filter(Boolean).join(' ').toLowerCase().includes(query);
    });
  }, [factories, keyword, statusFilter]);

  const activeCount = factories.filter((factory) => factory.active).length;
  const unregisteredLabs = useMemo(() => {
    const names = new Set(factories.map((factory) => factory.name.trim()));
    return [...new Set(orders.map((order) => order.labName.trim()))].filter((name) => name && !names.has(name));
  }, [factories, orders]);

  const openCreate = () => { setEditing(null); setFormOpen(true); };
  const openEdit = (factory: LabFactory) => { setEditing(factory); setFormOpen(true); };

  const toggleActive = async (factory: LabFactory) => {
    if (!currentUser) return;
    setBusyId(factory.id);
    try {
      await setLabFactoryActive(factory.id, !factory.active, currentUser.id);
      toast(`${factory.name} 已${factory.active ? '停用' : '启用'}`);
    } catch (error) {
      toast(error instanceof Error ? error.message : '状态更新失败', 'error');
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="page lab-factory-page">
      <PageHeader
        title="加工厂档案"
        description="登记合作加工厂的联系人与默认周期，新建技加工单时可直接选用；已停用的档案保留历史加工单关联。"
        actions={<Button variant="primary" icon={<Plus size={15} />} onClick={openCreate}>新建加工厂</Button>}
      />

      {unregisteredLabs.length > 0 && (
        <Notice tone="orange">
          <strong>{unregisteredLabs.length} 个加工所尚未建档：</strong>
          {unregisteredLabs.slice(0, 4).join('、')}{unregisteredLabs.length > 4 ? ' 等' : ''}（来自已保存的加工单，补录后可在此统一维护联系方式）
        </Notice>
      )}

      <Card className="lab-toolbar-card">
        <div className="lab-toolbar">
          <div className="search-input lab-search">
            <Search size={15} />
            <input value={keyword} onChange={(event) => setKeyword(event.target.value)} placeholder="加工厂 / 联系人 / 电话 / 地址" aria-label="搜索加工厂" />
          </div>
          <select className="select" value={statusFilter} onChange={(event) => setStatusFilter(event.target.value as StatusFilter)} aria-label="合作状态筛选">
            <option value="ALL">全部状态</option>
            <option value="ACTIVE">合作中</option>
            <option value="INACTIVE">已停用</option>
          </select>
          <span className="lab-factory-summary">合作中 {activeCount} 家 · 档案共 {factories.length} 家</span>
        </div>
      </Card>

      {filtered.length === 0 ? (
        <Card>
          <EmptyState
            icon={<Factory size={30} />}
            title={factories.length ? '没有符合条件的加工厂' : '还没有加工厂档案'}
            description={factories.length ? '请调整状态筛选或关键词。' : '登记合作加工厂的名称、联系人和默认加工周期，新建技加工单时即可直接选择。'}
            action={!factories.length ? <Button variant="primary" icon={<Plus size={14} />} onClick={openCreate}>新建加工厂</Button> : undefined}
          />
        </Card>
      ) : (
        <Card className="lab-table-card">
          <div className="table-wrap">
            <table className="data-table lab-factory-table">
              <thead><tr><th>加工厂</th><th>联系人</th><th>联系方式</th><th>地址</th><th>默认周期</th><th>技加工单</th><th>状态</th><th>操作</th></tr></thead>
              <tbody>
                {filtered.map((factory) => (
                  <tr key={factory.id} className={factory.active ? '' : 'row-inactive'}>
                    <td>
                      <strong className="lab-factory-name">{factory.name}</strong>
                      <div className="cell-secondary">建档 {formatDate(factory.createdAt)}</div>
                    </td>
                    <td>{factory.contactName || '未填写'}</td>
                    <td>{factory.phone || '未填写'}</td>
                    <td className="lab-factory-address">{factory.address || '未填写'}</td>
                    <td>{factory.defaultLeadDays ? `${factory.defaultLeadDays} 天` : '未填写'}</td>
                    <td>{orderCounts.get(factory.name) ?? 0} 单</td>
                    <td>{factory.active ? <Badge tone="green">合作中</Badge> : <Badge tone="gray">已停用</Badge>}</td>
                    <td><div className="table-actions">
                      <Button size="sm" variant="ghost" icon={<ReceiptText size={13} />} onClick={() => setPriceFactory(factory)}>价目</Button>
                      <Button size="sm" variant="ghost" icon={<Pencil size={13} />} onClick={() => openEdit(factory)}>编辑</Button>
                      <Button size="sm" variant="link" loading={busyId === factory.id} onClick={() => void toggleActive(factory)}>{factory.active ? '停用' : '启用'}</Button>
                    </div></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="table-summary"><span>显示 {filtered.length} 家 · 共 {factories.length} 家</span><span>档案仅保存在本机，停用不会删除历史加工单</span></div>
        </Card>
      )}

      <LabFactoryFormModal
        open={formOpen}
        factory={editing}
        onClose={() => setFormOpen(false)}
        onSaved={() => setFormOpen(false)}
      />
      <LabPriceModal factory={priceFactory} onClose={() => setPriceFactory(null)} />
    </div>
  );
}

const PRICE_UNITS = ['颗', '件', '副', '个', '套'];

function LabPriceModal({ factory, onClose }: { factory: LabFactory | null; onClose: () => void }) {
  const { currentUser } = useSession();
  const { toast } = useToast();
  const prices = useLiveQuery(
    () => factory ? db.labFactoryPrices.where('factoryId').equals(factory.id).toArray() : [],
    [factory?.id], [],
  ) ?? [];
  const [itemName, setItemName] = useState('');
  const [priceYuan, setPriceYuan] = useState('');
  const [unit, setUnit] = useState('颗');
  const [note, setNote] = useState('');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [importText, setImportText] = useState('');
  const [importErrors, setImportErrors] = useState<string[]>([]);
  const [importing, setImporting] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<LabFactoryPrice | null>(null);
  const [deleting, setDeleting] = useState(false);

  const resetForm = () => { setItemName(''); setPriceYuan(''); setUnit('颗'); setNote(''); setEditingId(null); setError(''); };

  useEffect(() => { resetForm(); setImportText(''); setImportErrors([]); }, [factory?.id]);

  const startEdit = (price: LabFactoryPrice) => {
    setEditingId(price.id);
    setItemName(price.itemName);
    setPriceYuan((price.unitPriceFen / 100).toFixed(2));
    setUnit(price.unit);
    setNote(price.note ?? '');
    setError('');
  };

  const submit = async () => {
    if (!factory || !currentUser) return;
    const amountFen = parseAmountToFen(priceYuan);
    if (!itemName.trim()) { setError('请填写产品名称，如：烤瓷牙、氧化锆全瓷冠。'); return; }
    if (amountFen === null) { setError('单价需为大于 0、最多两位小数的金额（元）。'); return; }
    setSaving(true); setError('');
    try {
      await saveLabFactoryPrice({ id: editingId ?? undefined, factoryId: factory.id, itemName, unitPriceFen: amountFen, unit, note, active: true }, currentUser.id);
      toast(editingId ? '价目已更新' : '价目已添加');
      resetForm();
    } catch (submitError) {
      setError(submitError instanceof Error ? submitError.message : '保存失败');
    } finally { setSaving(false); }
  };

  const runImport = async () => {
    if (!factory || !currentUser) return;
    const parsed = parsePriceImport(importText);
    setImportErrors(parsed.errors);
    if (!parsed.rows.length) { if (!parsed.errors.length) setImportErrors(['没有识别到有效价格行。']); return; }
    setImporting(true);
    try {
      const result = await importLabFactoryPrices(factory.id, parsed.rows, currentUser.id);
      toast(`导入完成：新增 ${result.created} 条，更新 ${result.updated} 条`);
      setImportText('');
    } catch (importError) {
      setImportErrors([importError instanceof Error ? importError.message : '导入失败']);
    } finally { setImporting(false); }
  };

  const confirmDelete = async () => {
    if (!deleteTarget || !currentUser) return;
    setDeleting(true);
    try {
      await deleteLabFactoryPrice(deleteTarget.id, currentUser.id);
      toast('价目已删除');
      setDeleteTarget(null);
    } catch (deleteError) {
      toast(deleteError instanceof Error ? deleteError.message : '删除失败', 'error');
    } finally { setDeleting(false); }
  };

  return <>
    <Modal
      open={!!factory}
      onClose={onClose}
      title={factory ? `${factory.name} · 价目表` : '加工厂价目'}
      description="价目用于按月估算加工成本：加工单发出后，按「产品名称 + 数量 × 单价」计入成本。同一产品重复导入时更新单价。"
      width={760}
      footer={<Button onClick={onClose}>关闭</Button>}
    >
      {factory && <div className="lab-price-panel">
        <section className="lab-price-form">
          <Field label="产品名称" required>
            <input className="input" value={itemName} onChange={(event) => setItemName(event.target.value)} placeholder="如：烤瓷牙" />
          </Field>
          <Field label="单价（元）" required>
            <input className="input" inputMode="decimal" value={priceYuan} onChange={(event) => setPriceYuan(event.target.value)} placeholder="如：300" />
          </Field>
          <Field label="单位">
            <select className="select" value={unit} onChange={(event) => setUnit(event.target.value)}>
              {PRICE_UNITS.map((item) => <option key={item} value={item}>{item}</option>)}
            </select>
          </Field>
          <Field label="备注">
            <input className="input" value={note} onChange={(event) => setNote(event.target.value)} placeholder="材料、工艺等（选填）" />
          </Field>
          <div className="lab-price-form-actions">
            <Button size="sm" variant="primary" loading={saving} onClick={() => void submit()}>{editingId ? '保存价目' : '添加价目'}</Button>
            {editingId && <Button size="sm" onClick={resetForm}>取消编辑</Button>}
          </div>
        </section>
        {error && <Notice tone="red">{error}</Notice>}

        <div className="table-wrap">
          <table className="data-table lab-price-table">
            <thead><tr><th>产品</th><th>单价</th><th>单位</th><th>备注</th><th>操作</th></tr></thead>
            <tbody>{prices.map((price) => <tr key={price.id}>
              <td><strong>{price.itemName}</strong></td>
              <td>{formatMoneyFen(price.unitPriceFen)} 元</td>
              <td>{price.unit}</td>
              <td className="cell-secondary">{price.note || '—'}</td>
              <td><div className="table-actions">
                <Button size="sm" variant="ghost" onClick={() => startEdit(price)}>编辑</Button>
                <Button size="sm" variant="link" onClick={() => setDeleteTarget(price)}>删除</Button>
              </div></td>
            </tr>)}</tbody>
          </table>
        </div>
        {!prices.length && <p className="lab-price-empty">还没有价目，先添加一条，或在下方批量粘贴价格表。</p>}

        <section className="lab-price-import">
          <div className="lab-price-import-head">
            <strong>批量导入价格</strong>
            <span>每行一条：产品名,单价(元),单位。示例：烤瓷牙,300,颗</span>
          </div>
          <textarea
            className="input lab-price-textarea"
            rows={4}
            value={importText}
            onChange={(event) => { setImportText(event.target.value); if (importErrors.length) setImportErrors([]); }}
            placeholder={'烤瓷牙,300,颗\n氧化锆全瓷冠,800,颗\n隐形保持器,150,副'}
          />
          {importErrors.length > 0 && <ul className="lab-price-errors">{importErrors.map((item) => <li key={item}>{item}</li>)}</ul>}
          <Button size="sm" loading={importing} onClick={() => void runImport()} disabled={!importText.trim()}>导入价目</Button>
        </section>
      </div>}
    </Modal>
    <ConfirmDialog
      open={!!deleteTarget}
      title="删除价目"
      danger
      confirmText="删除"
      loading={deleting}
      onConfirm={confirmDelete}
      onClose={() => !deleting && setDeleteTarget(null)}
    >
      {deleteTarget ? <>确定删除「<strong>{deleteTarget.itemName}</strong>」的价目吗？历史加工单的成本会按删除后的价目重新计算。</> : null}
    </ConfirmDialog>
  </>;
}

function LabFactoryFormModal({ open, factory, onClose, onSaved }: {
  open: boolean;
  factory: LabFactory | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { currentUser } = useSession();
  const { toast } = useToast();
  const [name, setName] = useState('');
  const [contactName, setContactName] = useState('');
  const [phone, setPhone] = useState('');
  const [address, setAddress] = useState('');
  const [leadDays, setLeadDays] = useState('');
  const [active, setActive] = useState(true);
  const [note, setNote] = useState('');
  const [nameError, setNameError] = useState<string | null>(null);
  const [leadError, setLeadError] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    setName(factory?.name ?? '');
    setContactName(factory?.contactName ?? '');
    setPhone(factory?.phone ?? '');
    setAddress(factory?.address ?? '');
    setLeadDays(factory?.defaultLeadDays ? String(factory.defaultLeadDays) : '');
    setActive(factory?.active ?? true);
    setNote(factory?.note ?? '');
    setNameError(null);
    setLeadError(null);
    setError('');
  }, [open, factory]);

  const submit = async () => {
    if (saving) return;
    if (!name.trim()) { setNameError('请填写加工厂名称'); return; }
    const days = leadDays.trim() ? Number(leadDays) : undefined;
    if (days !== undefined && (!Number.isInteger(days) || days < 1 || days > 365)) { setLeadError('需为 1–365 的整数天'); return; }
    setSaving(true); setError('');
    try {
      await saveLabFactory({
        id: factory?.id, name, contactName, phone, address, defaultLeadDays: days, note, active,
      }, currentUser!.id);
      toast(factory ? '加工厂档案已更新' : '加工厂档案已建立');
      onSaved();
    } catch (submitError) {
      setError(submitError instanceof Error ? submitError.message : '保存失败');
    } finally {
      setSaving(false);
    }
  };

  return <Modal
    open={open}
    onClose={onClose}
    title={factory ? `编辑 ${factory.name}` : '新建加工厂'}
    description="名称必填；联系人和地址用于日常沟通，默认周期仅在新建加工单时提示，不自动改写交期。"
    width={640}
    footer={<><span className="lab-form-footer-hint"><em>*</em> 为必填项</span><Button onClick={onClose}>取消</Button><Button variant="primary" loading={saving} onClick={() => void submit()}>{factory ? '保存修改' : '建立档案'}</Button></>}
  >
    <div className="lab-order-form">
      {error && <Notice tone="red">{error}</Notice>}
      <section className="lab-form-section">
        <header className="lab-form-section-head">
          <Factory size={14} /><strong>加工厂信息</strong><span>停用后不再出现在新建加工单建议中</span>
        </header>
        <div className="form-grid">
          <Field label="加工厂名称" required className="span-2" error={nameError}>
            <input
              className="input"
              value={name}
              onChange={(event) => { setName(event.target.value); if (nameError) setNameError(null); }}
              onBlur={() => setNameError(name.trim() ? null : '请填写加工厂名称')}
              placeholder="如：康泰义齿制作中心"
              autoFocus
            />
          </Field>
          <Field label="联系人">
            <input className="input" value={contactName} onChange={(event) => setContactName(event.target.value)} placeholder="对接人姓名（选填）" />
          </Field>
          <Field label="联系电话">
            <input className="input" value={phone} onChange={(event) => setPhone(event.target.value)} placeholder="手机 / 座机 / 微信（选填）" />
          </Field>
          <Field label="地址" className="span-2">
            <input className="input" value={address} onChange={(event) => setAddress(event.target.value)} placeholder="加工厂地址或收件地址（选填）" />
          </Field>
          <Field label="默认加工周期" hint="单位：天，仅作新建加工单时的参考" error={leadError}>
            <input
              className="input"
              type="number"
              min={1}
              max={365}
              value={leadDays}
              onChange={(event) => { setLeadDays(event.target.value); if (leadError) setLeadError(null); }}
              placeholder="如：7"
            />
          </Field>
          <Field label="合作状态">
            <select className="select" value={active ? 'ACTIVE' : 'INACTIVE'} onChange={(event) => setActive(event.target.value === 'ACTIVE')}>
              <option value="ACTIVE">合作中</option>
              <option value="INACTIVE">已停用</option>
            </select>
          </Field>
          <Field label="备注" className="span-2">
            <input className="input" value={note} onChange={(event) => setNote(event.target.value)} placeholder="擅长项目、结算方式、返工约定等（选填）" />
          </Field>
        </div>
      </section>
      <div className="lab-factory-tips">
        <span><UserRound size={12} />联系人用于电话沟通</span>
        <span><Phone size={12} />号码仅保存在本机</span>
        <span><MapPin size={12} />地址用于寄件与收货</span>
        <span><Power size={12} />停用不影响历史加工单</span>
      </div>
    </div>
  </Modal>;
}

export default LabFactoriesPage;
