import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { Factory, FileSpreadsheet, ImagePlus, MapPin, Pencil, Phone, Plus, Power, ReceiptText, ScanText, Search, Trash2, UserRound } from 'lucide-react';
import { db } from '@/data/db';
import type { LabFactory, LabFactoryPrice } from '@/domain/types';
import { Badge, Button, Card, ConfirmDialog, EmptyState, Field, Modal, Notice, PageHeader, useToast } from '@/components/ui';
import { useSession } from '@/services/session';
import { saveLabFactory, setLabFactoryActive } from '@/services/labFactoryService';
import { deleteLabFactoryPrice, importLabFactoryPrices, saveLabFactoryPrice } from '@/services/labPriceService';
import {
  parseLabPriceText, priceRowsToParsed, readLabPriceWorkbook, validatePriceImportRows,
  type LabPriceImportRow,
} from '@/services/labPriceImportService';
import { recognizeLabPriceImage } from '@/services/labPriceVisionService';
import { createProjectMatcher, matchLabProject } from '@/domain/labProject';
import { formatMoneyFen, parseAmountToFen } from '@/services/financeService';
import { formatDate } from '@/services/id';
import { WechatPickButton } from '@/components/WechatPickButton';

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
                      <div className="cell-secondary lab-order-created"><time className="lab-date-text" dateTime={factory.createdAt} title={formatDate(factory.createdAt, true)}>{formatDate(factory.createdAt)}</time> 建档</div>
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
  const projects = useLiveQuery(() => db.labProjects.toArray(), [], []) ?? [];
  const projectMatcher = createProjectMatcher(projects);
  const [projectId, setProjectId] = useState('');
  const [itemName, setItemName] = useState('');
  const [priceYuan, setPriceYuan] = useState('');
  const [unit, setUnit] = useState('颗');
  const [note, setNote] = useState('');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [importText, setImportText] = useState('');
  const [importRows, setImportRows] = useState<LabPriceImportRow[]>([]);
  const [importSourceName, setImportSourceName] = useState('');
  const [importErrors, setImportErrors] = useState<string[]>([]);
  const [importing, setImporting] = useState(false);
  const [readingFile, setReadingFile] = useState(false);
  const [recognizingImage, setRecognizingImage] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const imageInputRef = useRef<HTMLInputElement>(null);
  const [deleteTarget, setDeleteTarget] = useState<LabFactoryPrice | null>(null);
  const [deleting, setDeleting] = useState(false);

  const resetForm = () => { setProjectId(''); setItemName(''); setPriceYuan(''); setUnit('颗'); setNote(''); setEditingId(null); setError(''); };

  useEffect(() => {
    resetForm();
    setImportText('');
    setImportRows([]);
    setImportSourceName('');
    setImportErrors([]);
    setReadingFile(false);
    setRecognizingImage(false);
  }, [factory?.id]);

  const startEdit = (price: LabFactoryPrice) => {
    setEditingId(price.id);
    setProjectId(price.projectId ?? '');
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
      await saveLabFactoryPrice({ id: editingId ?? undefined, factoryId: factory.id, projectId: projectId || null, itemName, unitPriceFen: amountFen, unit, note, active: true }, currentUser.id);
      toast(editingId ? '价目已更新' : '价目已添加');
      resetForm();
    } catch (submitError) {
      setError(submitError instanceof Error ? submitError.message : '保存失败');
    } finally { setSaving(false); }
  };

  const showImportRows = (rows: LabPriceImportRow[], sourceName: string) => {
    const matchedRows = rows.map((row) => ({ ...row, projectId: matchLabProject(projectMatcher, row.itemName)?.id }));
    setImportRows(validatePriceImportRows(matchedRows));
    setImportSourceName(sourceName);
    setImportErrors([]);
  };

  const readFile = async (file: File) => {
    setReadingFile(true);
    setImportErrors([]);
    try {
      const result = await readLabPriceWorkbook(file);
      showImportRows(result.rows, `${file.name} · ${result.sheetName}`);
      toast(`已读取 ${result.rows.length} 行，请核对后导入`);
    } catch (readError) {
      setImportRows([]);
      setImportSourceName('');
      setImportErrors([readError instanceof Error ? readError.message : '文件读取失败']);
    } finally { setReadingFile(false); }
  };

  const recognizeImage = async (file: File) => {
    if (!currentUser) return;
    setRecognizingImage(true);
    setImportErrors([]);
    try {
      const rows = await recognizeLabPriceImage(file, currentUser.id);
      showImportRows(rows, file.name);
      toast(`AI 识别出 ${rows.length} 行，请逐项核对后导入`);
    } catch (recognitionError) {
      setImportRows([]);
      setImportSourceName('');
      setImportErrors([recognitionError instanceof Error ? recognitionError.message : '图片识别失败']);
    } finally { setRecognizingImage(false); }
  };

  const previewText = () => {
    try {
      const rows = parseLabPriceText(importText);
      if (!rows.length) {
        setImportRows([]);
        setImportErrors(['没有识别到价格行。每行格式：产品名,单价(元),单位,备注（备注可省略）。']);
        return;
      }
      showImportRows(rows, '粘贴的价格文本');
    } catch (parseError) {
      setImportErrors([parseError instanceof Error ? parseError.message : '文本解析失败']);
    }
  };

  const updateImportRow = (key: string, field: keyof Pick<LabPriceImportRow, 'itemName' | 'priceYuan' | 'unit' | 'note' | 'projectId'>, value: string) => {
    setImportRows((rows) => validatePriceImportRows(rows.map((row) => row.key === key ? {
      ...row,
      [field]: value,
      // 改名后重新匹配，避免把旧项目 ID 带到另一个产品；用户仍可手动指定。
      ...(field === 'itemName' ? { projectId: matchLabProject(projectMatcher, value)?.id ?? '' } : {}),
      warning: undefined,
    } : row)));
  };

  const removeImportRow = (key: string) => {
    setImportRows((rows) => validatePriceImportRows(rows.filter((row) => row.key !== key)));
  };

  const runImport = async () => {
    if (!factory || !currentUser) return;
    const validated = validatePriceImportRows(importRows);
    setImportRows(validated);
    if (!validated.length) { setImportErrors(['清单为空，请先读取文件、识别图片或粘贴价格。']); return; }
    const invalidCount = validated.filter((row) => row.issue).length;
    if (invalidCount) {
      setImportErrors([`还有 ${invalidCount} 行需要核对。请修正或删除标红行后再导入，本次不会写入任何数据。`]);
      return;
    }
    setImporting(true);
    setImportErrors([]);
    try {
      const result = await importLabFactoryPrices(factory.id, priceRowsToParsed(validated), currentUser.id, {
        source: importSourceName || '价格表导入',
      });
      toast(`导入完成：新增 ${result.created} 条，更新 ${result.updated} 条${result.projectsCreated ? `，自动建档 ${result.projectsCreated} 个新项目` : ''}`);
      setImportText('');
      setImportRows([]);
      setImportSourceName('');
    } catch (importError) {
      setImportErrors([importError instanceof Error ? importError.message : '导入失败，整批未写入']);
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
      width={920}
      footer={<Button onClick={onClose}>关闭</Button>}
    >
      {factory && <div className="lab-price-panel">
        <section className="lab-price-form">
          <Field label="所属加工项目" hint="未选择时按产品名自动匹配">
            <select className="select" value={projectId} onChange={(event) => {
              const nextId = event.target.value;
              setProjectId(nextId);
              const project = projects.find((item) => item.id === nextId);
              if (project) {
                if (!itemName.trim()) setItemName(project.name);
                if (!editingId) setUnit(project.defaultUnit);
              }
            }}>
              <option value="">自动匹配 / 新项目</option>
              {projects.filter((project) => project.active || project.id === projectId).map((project) => <option key={project.id} value={project.id}>{project.name}{project.reviewStatus === 'PENDING' ? '（待完善）' : ''}</option>)}
            </select>
          </Field>
          <Field label="报价产品名称" required>
            <input className="input" value={itemName} onChange={(event) => {
              const value = event.target.value;
              setItemName(value);
              const matched = matchLabProject(projectMatcher, value);
              setProjectId(matched?.id ?? '');
            }} placeholder="工厂报价单上的名称，如：爱尔创" />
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
            <thead><tr><th>报价产品</th><th>所属项目</th><th>单价</th><th>单位</th><th>备注</th><th>操作</th></tr></thead>
            <tbody>{prices.map((price) => <tr key={price.id}>
              <td><strong>{price.itemName}</strong></td>
              <td className="cell-secondary">{projects.find((project) => project.id === price.projectId)?.name ?? '按名称匹配'}</td>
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
            <span>支持 Excel / CSV、价格表图片或粘贴文本；识别后先校对，确认才写入。同名产品更新单价，其余新增。</span>
          </div>
          <div className="lab-price-import-actions">
            <Button size="sm" icon={<FileSpreadsheet size={14} />} loading={readingFile} disabled={recognizingImage || importing} onClick={() => fileInputRef.current?.click()}>选择表格文件</Button>
            <Button size="sm" icon={<ImagePlus size={14} />} loading={recognizingImage} disabled={readingFile || importing} onClick={() => imageInputRef.current?.click()}>选择图片并 AI 识别</Button>
            <WechatPickButton variant="primary" disabled={readingFile || importing || recognizingImage} title="从微信文件传输助手选择价格表图片并 AI 识别" onPick={(picked) => { if (picked[0]) void recognizeImage(picked[0]); }} />
            <input ref={fileInputRef} type="file" accept=".xlsx,.xls,.csv" className="native-file-input" aria-label="选择工厂价格表文件" onChange={(event) => {
              const file = event.target.files?.[0];
              event.target.value = '';
              if (file) void readFile(file);
            }} />
            <input ref={imageInputRef} type="file" accept="image/jpeg,image/png,image/webp" className="native-file-input" aria-label="选择工厂价格表图片" onChange={(event) => {
              const file = event.target.files?.[0];
              event.target.value = '';
              if (file) void recognizeImage(file);
            }} />
            <span>表格 ≤20MB；图片 ≤15MB，需使用支持视觉的 AI 模型</span>
          </div>
          <div className="lab-price-ai-tip"><ScanText size={13} /><span>图片仅用于本次识别，不会保存为附件；请核对小数、单位和多规格价格。AI 未确认的价格会留空，不会猜测。</span></div>
          <div className="lab-price-paste-head"><span>或粘贴文本</span><Button size="sm" variant="link" disabled={!importText.trim() || readingFile || recognizingImage || importing} onClick={previewText}>生成导入预览</Button></div>
          <textarea
            className="input lab-price-textarea"
            rows={3}
            value={importText}
            onChange={(event) => { setImportText(event.target.value); if (importErrors.length) setImportErrors([]); }}
            placeholder={'烤瓷牙,300,颗\n氧化锆全瓷冠,800,颗,氧化锆\n隐形保持器,150,副'}
          />
          {importErrors.length > 0 && <ul className="lab-price-errors">{importErrors.map((item) => <li key={item}>{item}</li>)}</ul>}

          {importRows.length > 0 && <div className="lab-price-import-preview">
            <div className="lab-price-preview-head">
              <div><strong>导入预览 · {importRows.length} 行</strong><span title={importSourceName}>{importSourceName}</span></div>
              <Button size="sm" variant="link" onClick={() => { setImportRows([]); setImportSourceName(''); setImportErrors([]); }}>清空清单</Button>
            </div>
            <div className="table-wrap lab-price-import-table-wrap">
              <table className="data-table lab-price-import-table">
                <thead><tr><th>来源</th><th>报价产品名称</th><th>所属项目</th><th>单价（元）</th><th>单位</th><th>备注</th><th>操作</th></tr></thead>
                <tbody>{importRows.map((row, index) => <tr key={row.key} className={row.issue ? 'has-error' : row.warning ? 'has-warning' : undefined}>
                  <td className="lab-price-source-row">{row.sourceRow > 0 ? `第 ${row.sourceRow} 行` : `第 ${index + 1} 项`}</td>
                  <td><input className="input" value={row.itemName} aria-label={`第 ${index + 1} 行产品名称`} onChange={(event) => updateImportRow(row.key, 'itemName', event.target.value)} />{(row.issue || row.warning) && <span className={`lab-price-row-message${row.issue ? ' is-error' : ''}`}>{row.issue || row.warning}</span>}</td>
                  <td><select className="select" value={row.projectId ?? ''} aria-label={`第 ${index + 1} 行所属项目`} onChange={(event) => updateImportRow(row.key, 'projectId', event.target.value)}>
                    <option value="">自动建档</option>
                    {projects.filter((project) => project.active || project.id === row.projectId).map((project) => <option key={project.id} value={project.id}>{project.name}</option>)}
                  </select></td>
                  <td><input className="input" inputMode="decimal" value={row.priceYuan} aria-label={`第 ${index + 1} 行单价`} onChange={(event) => updateImportRow(row.key, 'priceYuan', event.target.value)} /></td>
                  <td><input className="input" value={row.unit} aria-label={`第 ${index + 1} 行单位`} onChange={(event) => updateImportRow(row.key, 'unit', event.target.value)} /></td>
                  <td><input className="input" value={row.note} aria-label={`第 ${index + 1} 行备注`} onChange={(event) => updateImportRow(row.key, 'note', event.target.value)} /></td>
                  <td><Button size="sm" variant="link" icon={<Trash2 size={13} />} aria-label={`删除第 ${index + 1} 行`} onClick={() => removeImportRow(row.key)}>移除</Button></td>
                </tr>)}</tbody>
              </table>
            </div>
            <div className="lab-price-preview-footer">
              <span>确认后整批写入；任一行未修正时不会导入。</span>
              <Button size="sm" variant="primary" loading={importing} onClick={() => void runImport()}>确认导入 {importRows.length} 行</Button>
            </div>
          </div>}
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
