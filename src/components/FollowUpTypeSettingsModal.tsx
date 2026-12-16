import { useEffect, useMemo, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  ChevronDown, ChevronUp, Pencil, Plus, Trash2,
} from 'lucide-react';
import type { FollowUpConfigNode, FollowUpTypeSettings } from '@/domain/types';
import type { FollowUpConfigLevel } from '@/services/followUpTypeService';
import {
  deleteFollowUpConfigNode, getFollowUpTypeSettings, moveFollowUpConfigNode, saveFollowUpConfigNode,
} from '@/services/followUpTypeService';
import { useSession } from '@/services/session';
import { Button, Modal, useToast } from '@/components/ui';

type EditingState = { level: FollowUpConfigLevel; id?: string; name: string } | null;
const COLUMNS: Array<{ level: FollowUpConfigLevel; title: string; addLabel: string }> = [
  { level: 'types', title: '回访类型', addLabel: '新增类型' },
  { level: 'projects', title: '回访项目', addLabel: '新增项目' },
  { level: 'contents', title: '回访内容', addLabel: '新增内容' },
];

function ordered(nodes: FollowUpConfigNode[]) {
  return [...nodes].sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name, 'zh-CN'));
}

export function FollowUpTypeSettingsModal({ initialTypeId, initialProjectId, onClose }: {
  initialTypeId?: string;
  initialProjectId?: string;
  onClose: () => void;
}) {
  const { currentUser } = useSession();
  const { toast } = useToast();
  const settings = useLiveQuery(() => getFollowUpTypeSettings(), [], {
    version: 1, types: [], projects: [], contents: [],
  } satisfies FollowUpTypeSettings) ?? { version: 1, types: [], projects: [], contents: [] };
  const [typeId, setTypeId] = useState(initialTypeId ?? '');
  const [projectId, setProjectId] = useState(initialProjectId ?? '');
  const [contentId, setContentId] = useState('');
  const [editing, setEditing] = useState<EditingState>(null);
  const [deleting, setDeleting] = useState<{ level: FollowUpConfigLevel; node: FollowUpConfigNode } | null>(null);
  const [saving, setSaving] = useState(false);

  const types = useMemo(() => ordered(settings.types), [settings.types]);
  const projects = useMemo(() => ordered(settings.projects.filter((item) => item.typeId === typeId)), [settings.projects, typeId]);
  const contents = useMemo(() => ordered(settings.contents.filter((item) => item.projectId === projectId)), [settings.contents, projectId]);

  useEffect(() => {
    if (!types.some((item) => item.id === typeId)) setTypeId(types[0]?.id ?? '');
  }, [types, typeId]);
  useEffect(() => {
    if (!projects.some((item) => item.id === projectId)) setProjectId(projects[0]?.id ?? '');
  }, [projects, projectId]);

  const startAdd = (level: FollowUpConfigLevel) => {
    if (level === 'projects' && !typeId) { toast('请先在左侧选择或新增回访类型。', 'error'); return; }
    if (level === 'contents' && !projectId) { toast('请先在中间选择或新增回访项目。', 'error'); return; }
    setDeleting(null);
    setEditing({ level, name: '' });
  };

  const startEdit = (level: FollowUpConfigLevel, node: FollowUpConfigNode) => {
    setDeleting(null);
    setEditing({ level, id: node.id, name: node.name });
  };

  const submitEdit = async () => {
    if (!editing || !currentUser) return;
    if (!editing.name.trim()) { toast('请填写名称。', 'error'); return; }
    setSaving(true);
    try {
      await saveFollowUpConfigNode(editing.level, {
        id: editing.id,
        name: editing.name,
        typeId: editing.level === 'projects' ? typeId : undefined,
        projectId: editing.level === 'contents' ? projectId : undefined,
      }, currentUser.id);
      toast(editing.id ? '名称已更新，历史随访快照不受影响。' : '已新增。');
      setEditing(null);
    } catch (error) {
      toast(error instanceof Error ? error.message : '保存失败', 'error');
    } finally { setSaving(false); }
  };

  const confirmDelete = async () => {
    if (!deleting || !currentUser) return;
    setSaving(true);
    try {
      await deleteFollowUpConfigNode(deleting.level, deleting.node.id, currentUser.id);
      toast('配置已删除；已有随访记录和名称快照仍保留。');
      setDeleting(null);
    } catch (error) {
      toast(error instanceof Error ? error.message : '删除失败', 'error');
    } finally { setSaving(false); }
  };

  const move = async (level: FollowUpConfigLevel, id: string, direction: -1 | 1) => {
    if (!currentUser) return;
    try { await moveFollowUpConfigNode(level, id, direction, currentUser.id); }
    catch (error) { toast(error instanceof Error ? error.message : '排序失败', 'error'); }
  };

  const renderColumn = (level: FollowUpConfigLevel, title: string, rows: FollowUpConfigNode[], selectedId: string, onSelect: (id: string) => void) => {
    const activeIndex = rows.findIndex((item) => item.id === selectedId);
    return <section className="followup-config-column" key={level}>
      <header><h3>{title}</h3><span>{rows.length}</span></header>
      <div className="followup-config-list">
        {rows.map((node, index) => {
          const selected = node.id === selectedId;
          return <div className={`followup-config-row ${selected ? 'selected' : ''}`} key={node.id}>
            <button type="button" className="followup-config-select" onClick={() => {
              onSelect(node.id);
              setEditing(null);
              setDeleting(null);
            }} title={node.name}>
              <span className="followup-config-grip" aria-hidden="true">☰</span>
              <span>{node.name}</span>
            </button>
            <span className="followup-config-row-actions">
              <button type="button" aria-label={`上移 ${node.name}`} disabled={index === 0} onClick={() => void move(level, node.id, -1)}><ChevronUp size={12} /></button>
              <button type="button" aria-label={`下移 ${node.name}`} disabled={index === rows.length - 1} onClick={() => void move(level, node.id, 1)}><ChevronDown size={12} /></button>
              <button type="button" aria-label={`编辑 ${node.name}`} onClick={() => startEdit(level, node)}><Pencil size={13} /></button>
              <button type="button" className="danger" aria-label={`删除 ${node.name}`} onClick={() => { setDeleting({ level, node }); setEditing(null); }}><Trash2 size={13} /></button>
            </span>
          </div>;
        })}
        {!rows.length && <div className="followup-config-empty">{level === 'types' ? '暂无回访类型' : level === 'projects' ? '该类型下暂无项目' : '该项目下暂无回访内容'}</div>}
        {editing?.level === level && <div className="followup-config-editor">
          <input
            className="input"
            autoFocus
            maxLength={30}
            value={editing.name}
            placeholder={`请输入${title}名称`}
            onChange={(event) => setEditing({ ...editing, name: event.target.value })}
            onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); void submitEdit(); } }}
          />
          <div><Button size="sm" onClick={() => setEditing(null)} disabled={saving}>取消</Button><Button size="sm" variant="primary" loading={saving} onClick={() => void submitEdit()}>保存</Button></div>
        </div>}
      </div>
      <button type="button" className="followup-config-add" onClick={() => startAdd(level)}><Plus size={14} />新增</button>
      {level === 'projects' && activeIndex < 0 && <span className="followup-config-column-hint">请先选择回访类型</span>}
      {level === 'contents' && activeIndex < 0 && <span className="followup-config-column-hint">请先选择回访项目</span>}
    </section>;
  };

  return <Modal open onClose={() => !saving && onClose()} title="回访类型设置" width={940}
    className="followup-type-settings-modal" headerClassName="followup-execution-header"
    bodyClassName="followup-type-settings-body"
    footer={<div className="followup-type-settings-footer">
      <span>删除类型会同时删除其项目与内容配置；已有随访记录不受影响。</span>
      <Button onClick={onClose} disabled={saving}>关闭</Button>
    </div>}>
    <div className="followup-config-columns">
      {renderColumn('types', '回访类型', types, typeId, (id) => { setTypeId(id); setProjectId(''); })}
      {renderColumn('projects', '回访项目', projects, projectId, setProjectId)}
      {renderColumn('contents', '回访内容', contents, contentId, setContentId)}
    </div>
    {deleting && <div className="followup-config-delete-confirm">
      <div><strong>确认删除“{deleting.node.name}”？</strong><span>{deleting.level === 'types' ? '其下的回访项目和内容配置也会删除。' : deleting.level === 'projects' ? '其下的回访内容配置也会删除。' : '仅删除该内容模板。'}历史随访仍保留原名称与结果。</span></div>
      <Button size="sm" onClick={() => setDeleting(null)} disabled={saving}>取消</Button>
      <Button size="sm" variant="danger" loading={saving} onClick={() => void confirmDelete()}>确认删除</Button>
    </div>}
  </Modal>;
}
