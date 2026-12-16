import { useMemo, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { AlertCircle, Boxes, Link2, Pencil, Plus, Search } from 'lucide-react';
import { db } from '@/data/db';
import type { LabProject } from '@/domain/types';
import { LAB_PROJECT_CATEGORIES, LAB_PROJECT_UNITS } from '@/domain/labProject';
import { linkExistingLabPrices, saveLabProject, setLabProjectActive } from '@/services/labProjectService';
import { useSession } from '@/services/session';
import { Badge, Button, Card, Field, Modal, PageHeader, useToast } from '@/components/ui';

const EMPTY_FORM = {
  name: '', category: '固定修复', aliases: '', defaultUnit: '颗', defaultMaterial: '', description: '', active: true,
};

export function LabProjectsPage({ embedded = false }: { embedded?: boolean }) {
  const { currentUser } = useSession();
  const { toast } = useToast();
  const projects = useLiveQuery(() => db.labProjects.toArray(), [], []) ?? [];
  const prices = useLiveQuery(() => db.labFactoryPrices.toArray(), [], []) ?? [];
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState('ALL');
  const [status, setStatus] = useState<'ACTIVE' | 'INACTIVE' | 'PENDING' | 'ALL'>('ACTIVE');
  const [editing, setEditing] = useState<LabProject | null>(null);
  const [formOpen, setFormOpen] = useState(false);
  const [linking, setLinking] = useState(false);

  const priceCountByProject = useMemo(() => {
    const map = new Map<string, number>();
    for (const price of prices) {
      if (!price.projectId) continue;
      map.set(price.projectId, (map.get(price.projectId) ?? 0) + 1);
    }
    return map;
  }, [prices]);

  const filtered = useMemo(() => {
    const keyword = query.trim().toLowerCase();
    return projects.filter((project) => {
      if (category !== 'ALL' && project.category !== category) return false;
      if (status === 'ACTIVE' && !project.active) return false;
      if (status === 'INACTIVE' && project.active) return false;
      if (status === 'PENDING' && project.reviewStatus !== 'PENDING') return false;
      if (keyword && ![project.name, project.category, project.defaultMaterial, ...(project.aliases ?? [])]
        .some((value) => value?.toLowerCase().includes(keyword))) return false;
      return true;
    }).sort((a, b) => {
      const pending = Number(b.reviewStatus === 'PENDING') - Number(a.reviewStatus === 'PENDING');
      return pending || a.sortOrder - b.sortOrder || a.name.localeCompare(b.name, 'zh-CN');
    });
  }, [projects, query, category, status]);

  const pendingCount = projects.filter((project) => project.reviewStatus === 'PENDING').length;
  const unlinkedPrices = prices.filter((price) => !price.projectId).length;

  const openCreate = () => { setEditing(null); setFormOpen(true); };
  const openEdit = (project: LabProject) => { setEditing(project); setFormOpen(true); };
  const focusStatus = (next: typeof status) => { setCategory('ALL'); setStatus(next); };

  const toggleActive = async (project: LabProject) => {
    if (!currentUser) return;
    try {
      await setLabProjectActive(project.id, !project.active, currentUser.id);
      toast(project.active ? '项目已停用，历史单据和报价不受影响' : '项目已启用');
    } catch (error) {
      toast(error instanceof Error ? error.message : '操作失败', 'error');
    }
  };

  const linkPrices = async () => {
    if (!currentUser) return;
    setLinking(true);
    try {
      const result = await linkExistingLabPrices(currentUser.id);
      toast(`已关联 ${result.linked} 条旧报价，补建 ${result.created} 个新项目`);
    } catch (error) {
      toast(error instanceof Error ? error.message : '整理失败', 'error');
    } finally { setLinking(false); }
  };

  return <div className={`lab-projects-page${embedded ? ' is-embedded' : ' page'}`}>
    {!embedded && <PageHeader
      title="加工项目管理"
      description="统一维护全瓷、活动义齿、钢托支架、种植等加工项目；工厂价目和开单通过项目与别名对接。"
      actions={<Button variant="primary" icon={<Plus size={15} />} onClick={openCreate}>新增项目</Button>}
    />}

    <div className="lab-project-summary">
      <button type="button" className={`lab-project-stat${status === 'ALL' ? ' is-active' : ''}`} aria-pressed={status === 'ALL'} onClick={() => focusStatus('ALL')}><span>项目总数</span><strong>{projects.length}</strong><small>含停用项目 · 点击查看全部</small></button>
      <button type="button" className={`lab-project-stat${status === 'ACTIVE' ? ' is-active' : ''}`} aria-pressed={status === 'ACTIVE'} onClick={() => focusStatus('ACTIVE')}><span>启用项目</span><strong>{projects.filter((project) => project.active).length}</strong><small>开单和报价可选 · 点击筛选</small></button>
      <button type="button" className={`lab-project-stat${pendingCount ? ' has-pending' : ''}${status === 'PENDING' ? ' is-active' : ''}`} aria-pressed={status === 'PENDING'} onClick={() => focusStatus('PENDING')}><span>待完善</span><strong>{pendingCount}</strong><small>报价自动建档，需分类</small></button>
      <Card className="lab-project-stat"><span>未关联报价</span><strong>{unlinkedPrices}</strong><small>点击“整理现有报价”关联，不改价格</small></Card>
    </div>

    <Card>
      <div className="card-header lab-project-list-head">
        <div>
          <div className="card-title">项目目录</div>
          <span className="card-extra">改名保留旧名称为别名；停用不影响历史单据和报价</span>
        </div>
        <div className="lab-project-list-actions">
          <Button size="sm" variant="ghost" icon={<Link2 size={14} />} loading={linking} onClick={() => void linkPrices()}>整理现有报价</Button>
          <Button size="sm" variant="primary" icon={<Plus size={14} />} onClick={openCreate}>新增项目</Button>
        </div>
      </div>
      <div className="lab-project-filters">
        <div className="search-input"><Search size={15} /><input className="input" value={query} onChange={(event) => setQuery(event.target.value)} aria-label="搜索加工项目" placeholder="搜索项目、品牌、材料或别名" /></div>
        <select className="select" value={category} onChange={(event) => setCategory(event.target.value)} aria-label="项目分类筛选">
          <option value="ALL">全部分类</option>
          {LAB_PROJECT_CATEGORIES.map((value) => <option key={value}>{value}</option>)}
        </select>
        <select className="select" value={status} onChange={(event) => setStatus(event.target.value as typeof status)} aria-label="项目状态筛选">
          <option value="ACTIVE">已启用</option>
          <option value="PENDING">待完善</option>
          <option value="INACTIVE">已停用</option>
          <option value="ALL">全部状态</option>
        </select>
        <span>显示 {filtered.length} 项</span>
      </div>

      {pendingCount > 0 && status !== 'PENDING' && <button type="button" className="lab-project-pending-tip" onClick={() => focusStatus('PENDING')}>
        <AlertCircle size={15} /><span>有 {pendingCount} 个报价新项目尚未分类，点击筛选“待完善”进行整理。</span>
      </button>}

      <div className="table-wrap">
        <table className="data-table lab-project-table">
          <thead><tr><th>项目 / 别名</th><th>分类</th><th>默认单位</th><th>材料 / 工艺</th><th>工厂报价</th><th>状态</th><th>操作</th></tr></thead>
          <tbody>{filtered.map((project) => <tr key={project.id} className={!project.active ? 'is-inactive' : undefined}>
            <td>
              <div className="lab-project-name"><Boxes size={15} /><strong>{project.name}</strong>{project.reviewStatus === 'PENDING' && <Badge tone="orange">待完善</Badge>}</div>
              <div className="lab-project-aliases">{(project.aliases ?? []).length ? `别名：${project.aliases?.join('、')}` : project.description || '—'}</div>
            </td>
            <td>{project.category}</td>
            <td>{project.defaultUnit}</td>
            <td>{project.defaultMaterial || <span className="cell-secondary">—</span>}</td>
            <td>{priceCountByProject.get(project.id) ?? 0} 条</td>
            <td><Badge tone={project.active ? 'green' : 'gray'}>{project.active ? '启用' : '停用'}</Badge></td>
            <td><div className="table-actions">
              <Button size="sm" variant="ghost" icon={<Pencil size={13} />} onClick={() => openEdit(project)}>编辑</Button>
              <Button size="sm" variant="link" onClick={() => void toggleActive(project)}>{project.active ? '停用' : '启用'}</Button>
            </div></td>
          </tr>)}</tbody>
        </table>
      </div>
      {!filtered.length && <div className="lab-project-empty">没有符合条件的项目，可新增项目或调整筛选。</div>}
    </Card>

    <LabProjectFormModal
      open={formOpen}
      project={editing}
      onClose={() => setFormOpen(false)}
      onSaved={() => setFormOpen(false)}
    />
  </div>;
}

function LabProjectFormModal({ open, project, onClose, onSaved }: {
  open: boolean;
  project: LabProject | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { currentUser } = useSession();
  const { toast } = useToast();
  const [form, setForm] = useState(EMPTY_FORM);
  const [loadedId, setLoadedId] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  // 仅在打开或切换项目时初始化，避免输入过程中被实时查询结果重置。
  const formKey = open ? (project?.id ?? 'new') : null;
  if (formKey && formKey !== loadedId) {
    setLoadedId(formKey);
    setForm(project ? {
      name: project.name,
      category: project.category,
      aliases: (project.aliases ?? []).join('、'),
      defaultUnit: project.defaultUnit,
      defaultMaterial: project.defaultMaterial ?? '',
      description: project.description ?? '',
      active: project.active,
    } : EMPTY_FORM);
    setError('');
  }
  if (!open && loadedId !== null) setLoadedId(null);

  const patch = (values: Partial<typeof EMPTY_FORM>) => setForm((current) => ({ ...current, ...values }));

  const submit = async () => {
    if (!currentUser) return;
    setSaving(true);
    setError('');
    try {
      await saveLabProject({
        id: project?.id,
        name: form.name,
        category: form.category,
        aliases: form.aliases.split(/[,，、\n]/).map((alias) => alias.trim()).filter(Boolean),
        defaultUnit: form.defaultUnit,
        defaultMaterial: form.defaultMaterial,
        description: form.description,
        active: form.active,
        sortOrder: project?.sortOrder,
      }, currentUser.id);
      toast(project ? '项目已保存' : '项目已新增');
      onSaved();
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : '保存失败');
    } finally { setSaving(false); }
  };

  return <Modal
    open={open}
    onClose={onClose}
    title={project ? '编辑加工项目' : '新增加工项目'}
    description="名称用于成本归组；别名用于识别工厂报价中的不同叫法。改名后旧名称会自动保留为别名。"
    width={620}
    footer={<><Button onClick={onClose}>取消</Button><Button variant="primary" loading={saving} onClick={() => void submit()}>保存项目</Button></>}
  >
    <div className="lab-project-form">
      <Field label="项目名称" required><input className="input" value={form.name} onChange={(event) => patch({ name: event.target.value })} placeholder="如：爱尔创全瓷冠、钢托支架、种植基台" autoFocus /></Field>
      <div className="form-grid form-grid-2">
        <Field label="加工分类" required><select className="select" value={form.category} onChange={(event) => patch({ category: event.target.value })}>{LAB_PROJECT_CATEGORIES.map((value) => <option key={value}>{value}</option>)}</select></Field>
        <Field label="默认单位" required><select className="select" value={form.defaultUnit} onChange={(event) => patch({ defaultUnit: event.target.value })}>{LAB_PROJECT_UNITS.map((value) => <option key={value}>{value}</option>)}</select></Field>
      </div>
      <Field label="别名 / 报价叫法" hint="多个名称用顿号、逗号或换行分隔；匹配时忽略空格、括号和标点。">
        <textarea className="textarea" rows={3} value={form.aliases} onChange={(event) => patch({ aliases: event.target.value })} placeholder="如：爱尔创、爱尔创全瓷、爱尔创氧化锆" />
      </Field>
      <Field label="默认材料 / 工艺"><input className="input" value={form.defaultMaterial} onChange={(event) => patch({ defaultMaterial: event.target.value })} placeholder="如：氧化锆、钴铬合金、纯钛" /></Field>
      <Field label="项目说明"><textarea className="textarea" rows={2} value={form.description} onChange={(event) => patch({ description: event.target.value })} placeholder="适用范围、品牌系列或其他说明（选填）" /></Field>
      <label className="checkbox-row"><input type="checkbox" checked={form.active} onChange={(event) => patch({ active: event.target.checked })} /><span>启用该项目，可在开单和工厂报价中选择</span></label>
      {error && <div className="form-error">{error}</div>}
    </div>
  </Modal>;
}

export default LabProjectsPage;
