import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  ArrowUpRight, Blocks, BrainCircuit, Database, FileStack, FolderOpen, Plus,
  Settings2, ShieldCheck, Trash2, Workflow,
} from 'lucide-react';
import { db } from '@/data/db';
import type { FunctionalModule } from '@/domain/integration';
import { useSession } from '@/services/session';
import { saveFunctionalModule, deleteFunctionalModule } from '@/services/integrationSourceService';
import { Badge, Button, Card, ConfirmDialog, Field, Modal, Notice, PageHeader, useToast } from '@/components/ui';
import { formatDate } from '@/services/id';

const BUILT_IN_MODULES = [
  { name: '影像与临床资料', description: 'DICOM、CBCT、口扫模型、报告与患者资料统一归档', path: '/management/assets', icon: <FolderOpen size={19} />, tone: 'teal' },
  { name: 'AI 工作台助手', description: '经营待办分析、固定动作白名单与业务草稿确认', path: '/ai-theme', icon: <BrainCircuit size={19} />, tone: 'purple' },
  { name: '业务数据导入', description: 'Excel / CSV 预览、错误核对与旧门诊数据迁移', path: '/management/data?import=1', icon: <Database size={19} />, tone: 'blue' },
  { name: '消毒设备与监测', description: '设备绑定、批次监测、异常隔离与定期报告', path: '/disinfection/monitoring', icon: <ShieldCheck size={19} />, tone: 'green' },
  { name: '加工项目管理', description: '加工项目、别名与加工厂报价关联维护', path: '/lab/projects', icon: <Workflow size={19} />, tone: 'orange' },
  { name: '病历模板与词条', description: '专科模板、规范字段、导入对比与书写联想词', path: '/management/records', icon: <FileStack size={19} />, tone: 'gray' },
];

interface Draft {
  id?: string;
  name: string;
  description: string;
  entryUrl: string;
  enabled: boolean;
  sortOrder: number;
}

const emptyDraft = (sortOrder = 10): Draft => ({ name: '', description: '', entryUrl: '', enabled: true, sortOrder });

export function FunctionalModulesPanel({ embedded = false }: { embedded?: boolean }) {
  const navigate = useNavigate();
  const { currentUser, can } = useSession();
  const isAdmin = can('action.integrationManage');
  const { toast } = useToast();
  const modules = useLiveQuery(() => db.functionalModules.filter((item) => !item.deletedAt).toArray(), [], []) ?? [];
  const [editing, setEditing] = useState<Draft>();
  const [deleting, setDeleting] = useState<FunctionalModule>();
  const [saving, setSaving] = useState(false);

  const openModule = (url: string) => {
    window.open(url, '_blank', 'noopener,noreferrer');
  };

  const save = async () => {
    if (!currentUser || !editing) return;
    setSaving(true);
    try {
      await saveFunctionalModule(editing, currentUser.id);
      toast(editing.id ? '功能入口已更新' : '功能模块已登记');
      setEditing(undefined);
    } catch (error) {
      toast(error instanceof Error ? error.message : '保存功能模块失败', 'error');
    } finally {
      setSaving(false);
    }
  };

  const remove = async () => {
    if (!currentUser || !deleting) return;
    setSaving(true);
    try {
      await deleteFunctionalModule(deleting.id, currentUser.id);
      toast('功能入口已移除，原系统数据不受影响');
      setDeleting(undefined);
    } catch (error) {
      toast(error instanceof Error ? error.message : '移除失败', 'error');
    } finally {
      setSaving(false);
    }
  };

  return <div className="functional-module-view">
    {!embedded && <PageHeader
      title="功能模块"
      description="把门诊已经使用的其他业务系统登记到工作台，形成统一入口；已有功能可直接打开。"
      actions={isAdmin ? <Button variant="primary" icon={<Plus size={14} />} onClick={() => setEditing(emptyDraft((modules.length + 1) * 10))}>登记功能模块</Button> : undefined}
    />}
    <Notice tone="blue">扩展入口仅保存名称、说明、排序和可信的 HTTP(S) 网址，不会加载未知脚本，也不会把外部系统账号写入工作台。需要深度数据打通时，再通过「第三方数据接入」配置文件或网络清单。</Notice>

    <section className="integration-section-block">
      <div className="integration-section-heading">
        <div><h2>工作台已有功能</h2><p>以下入口使用当前登录权限，不需要重复登记。</p></div>
        <Badge tone="green">{BUILT_IN_MODULES.length} 个可用入口</Badge>
      </div>
      <div className="functional-builtin-grid">
        {BUILT_IN_MODULES.map((item) => <button type="button" key={item.name} onClick={() => navigate(item.path)} className="functional-builtin-card">
          <span className={`functional-module-icon ${item.tone}`}>{item.icon}</span>
          <span className="functional-card-copy"><strong>{item.name}</strong><small>{item.description}</small></span>
          <ArrowUpRight size={16} className="functional-open-icon" />
        </button>)}
      </div>
    </section>

    <section className="integration-section-block">
      <div className="integration-section-heading">
        <div><h2>门诊扩展入口</h2><p>例如本地 PACS、加工所订单平台、门诊 OA 或已有的内部网页系统。</p></div>
        {isAdmin && <Button size="sm" icon={<Plus size={13} />} onClick={() => setEditing(emptyDraft((modules.length + 1) * 10))}>登记入口</Button>}
      </div>
      <Card>
        {modules.length ? <div className="table-wrap">
          <table className="data-table functional-module-table">
            <thead><tr><th style={{ width: 70 }}>排序</th><th>模块</th><th>访问地址</th><th>状态</th><th>更新时间</th><th style={{ width: 170 }}>操作</th></tr></thead>
            <tbody>{[...modules].sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name)).map((item) => <tr key={item.id}>
              <td><span className="functional-sort">{item.sortOrder}</span></td>
              <td><div className="functional-name-cell"><span><Blocks size={16} /></span><div><strong>{item.name}</strong><small>{item.description || '未填写功能说明'}</small></div></div></td>
              <td><span className="functional-url" title={item.entryUrl}>{item.entryUrl}</span></td>
              <td><Badge tone={item.enabled ? 'green' : 'gray'} dot>{item.enabled ? '已启用' : '已停用'}</Badge></td>
              <td><span className="cell-secondary">{formatDate(item.updatedAt)}</span></td>
              <td><div className="table-actions">
                <Button size="sm" variant="link" icon={<ArrowUpRight size={13} />} disabled={!item.enabled} onClick={() => openModule(item.entryUrl)}>打开</Button>
                {isAdmin && <Button size="sm" variant="link" icon={<Settings2 size={13} />} onClick={() => setEditing({ ...item, description: item.description ?? '' })}>编辑</Button>}
                {isAdmin && <Button size="sm" variant="link" className="danger-link" icon={<Trash2 size={13} />} onClick={() => setDeleting(item)}>移除</Button>}
              </div></td>
            </tr>)}</tbody>
          </table>
        </div> : <div className="functional-empty">
          <span><Blocks size={25} /></span>
          <div><strong>还没有登记外部功能</strong><p>把门诊常用的 PACS、OA 或加工所平台网址添加到这里，之后可从设置页一键打开。</p></div>
          {isAdmin && <Button variant="primary" icon={<Plus size={14} />} onClick={() => setEditing(emptyDraft())}>登记第一个入口</Button>}
        </div>}
      </Card>
    </section>

    <Modal
      open={Boolean(editing)}
      onClose={() => !saving && setEditing(undefined)}
      title={editing?.id ? '编辑功能模块' : '登记功能模块'}
      description="仅支持可信的 HTTP(S) 网页地址；不会上传或安装外部代码。"
      width={560}
      footer={<><Button onClick={() => setEditing(undefined)} disabled={saving}>取消</Button><Button variant="primary" loading={saving} onClick={() => void save()}>保存入口</Button></>}
    >
      {editing && <div className="form-grid">
        <Field label="模块名称" required className="span-2"><input className="input" maxLength={60} value={editing.name} onChange={(event) => setEditing({ ...editing, name: event.target.value })} placeholder="例如：本院 PACS 影像系统" /></Field>
        <Field label="功能说明" className="span-2"><textarea className="textarea" rows={2} maxLength={200} value={editing.description} onChange={(event) => setEditing({ ...editing, description: event.target.value })} placeholder="说明这个入口的用途，方便其他员工识别" /></Field>
        <Field label="访问地址" required className="span-2" hint="完整地址需包含 https:// 或 http://；如系统要求 VPN，请先确认门诊网络可访问。"><input className="input" value={editing.entryUrl} onChange={(event) => setEditing({ ...editing, entryUrl: event.target.value })} placeholder="https://pacs.example.com/clinic" autoComplete="off" /></Field>
        <Field label="显示排序"><input type="number" min={0} step={10} className="input" value={editing.sortOrder} onChange={(event) => setEditing({ ...editing, sortOrder: Number(event.target.value) })} /></Field>
        <Field label="启用状态"><label className="integration-enable-row"><input type="checkbox" checked={editing.enabled} onChange={(event) => setEditing({ ...editing, enabled: event.target.checked })} /><span><strong>允许员工看到并打开</strong><small>停用后保留配置，但不显示打开按钮。</small></span></label></Field>
      </div>}
    </Modal>

    <ConfirmDialog open={Boolean(deleting)} title="移除功能入口？" confirmText="确认移除" danger loading={saving} onConfirm={remove} onClose={() => !saving && setDeleting(undefined)}>
      <p>将移除「{deleting?.name}」在工作台中的入口。外部系统及其中的数据不会被删除，历史审计记录仍保留。</p>
    </ConfirmDialog>
  </div>;
}
