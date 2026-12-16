import React, { useMemo, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { Plus } from 'lucide-react';
import { db } from '@/data/db';
import type { PatientTag } from '@/domain/types';
import { PATIENT_TAG_COLORS, deletePatientTag, savePatientTag } from '@/services/patientTagService';
import { MEMBERSHIP_TAG_NAME, patientEffectiveTags } from '@/services/membershipTagService';
import { useSession } from '@/services/session';
import {
  Badge, Button, Card, ConfirmDialog, EmptyState, Field, Modal, Notice, PageHeader, useToast,
} from '@/components/ui';

export function PatientTagsPage() {
  const { currentUser, can } = useSession();
  const isAdmin = can('action.tagManage');
  const { toast } = useToast();
  const tags = useLiveQuery(() => db.patientTags.orderBy('sortOrder').toArray(), [], []) ?? [];
  const patients = useLiveQuery(() => db.patients.filter((patient) => !patient.deletedAt).toArray(), [], []) ?? [];
  const memberships = useLiveQuery(() => db.memberships.toArray(), [], []) ?? [];

  // 标签是患者档案上的名称数组，这里统计每个标签当前被多少位患者使用。
  const usage = useMemo(() => {
    const map = new Map<string, number>();
    for (const patient of patients) {
      const cards = memberships.filter((card) => card.patientId === patient.id);
      for (const tag of patientEffectiveTags(patient, cards)) map.set(tag, (map.get(tag) ?? 0) + 1);
    }
    return map;
  }, [patients, memberships]);

  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<PatientTag | null>(null);
  const [name, setName] = useState('');
  const [color, setColor] = useState(PATIENT_TAG_COLORS[0]);
  const [note, setNote] = useState('');
  const [active, setActive] = useState(true);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<PatientTag | null>(null);
  const [deleting, setDeleting] = useState(false);

  const openNew = () => {
    setEditing(null); setName(''); setColor(PATIENT_TAG_COLORS[0]); setNote(''); setActive(true); setError(''); setModalOpen(true);
  };
  const openEdit = (tag: PatientTag) => {
    setEditing(tag); setName(tag.name); setColor(tag.color || PATIENT_TAG_COLORS[0]); setNote(tag.note ?? ''); setActive(tag.active); setError(''); setModalOpen(true);
  };

  const submit = async () => {
    if (!currentUser) return;
    setSaving(true); setError('');
    try {
      await savePatientTag({ id: editing?.id, name, color, note, active }, currentUser.id);
      toast(editing ? '标签已更新' : '标签已新增');
      setModalOpen(false);
    } catch (saveError) { setError(saveError instanceof Error ? saveError.message : '保存失败'); }
    finally { setSaving(false); }
  };

  const toggle = async (tag: PatientTag) => {
    if (!currentUser) return;
    try {
      await savePatientTag({ id: tag.id, name: tag.name, color: tag.color, note: tag.note, active: !tag.active }, currentUser.id);
      toast(tag.active ? '标签已停用' : '标签已启用');
    } catch (toggleError) { toast(toggleError instanceof Error ? toggleError.message : '操作失败', 'error'); }
  };

  const confirmDelete = async () => {
    if (!currentUser || !deleteTarget) return;
    setDeleting(true);
    try {
      await deletePatientTag(deleteTarget.id, currentUser.id);
      toast(`已删除标签「${deleteTarget.name}」`);
      setDeleteTarget(null);
    } catch (deleteError) { toast(deleteError instanceof Error ? deleteError.message : '删除失败', 'error'); }
    finally { setDeleting(false); }
  };

  return <div className="management-page">
    <PageHeader
      title="标签管理"
      description="维护患者标签字典，患者档案的“患者标签”下拉与姓名旁标签入口会读取这里启用的标签；患者档案中新增的自定义标签也会自动登记到这里。标签以名称保存在患者档案上，可用于患者列表分组筛选。"
      actions={<Button variant="primary" icon={<Plus size={15} />} disabled={!isAdmin} onClick={openNew}>新增标签</Button>}
    />
    {!isAdmin && <Notice tone="orange">当前角色仅可查看，修改标签请切换为门诊管理员。</Notice>}
    <Card>
      <div className="card-header">
        <div><div className="card-title">患者标签</div><span className="card-extra">改名会同步更新使用该标签的患者档案；停用只影响后续选择，不影响已打标签的患者</span></div>
        <Badge tone="gray">{tags.length}</Badge>
      </div>
      <div className="table-wrap"><table className="data-table management-staff-table">
        <thead><tr><th>标签</th><th>说明</th><th>使用患者</th><th>状态</th><th style={{ textAlign: 'right' }}>操作</th></tr></thead>
        <tbody>{tags.map((tag) => <tr key={tag.id} className={tag.active ? '' : 'row-inactive'}>
          <td><span className="patient-tag-cell"><i className="patient-tag-dot" style={{ background: tag.color }} />{tag.name}</span>{tag.name === MEMBERSHIP_TAG_NAME && <Badge tone="blue">系统自动</Badge>}</td>
          <td className="cell-secondary">{tag.name === MEMBERSHIP_TAG_NAME ? '当前有效会员卡自动添加；到期、待生效或取消后自动移除，不可改名或删除' : tag.note || '—'}</td>
          <td>{usage.get(tag.name) ?? 0} 位</td>
          <td>{tag.name === MEMBERSHIP_TAG_NAME ? <Badge tone="blue">按会员卡自动生效</Badge> : tag.active ? <Badge tone="green">启用</Badge> : <Badge tone="gray">停用</Badge>}</td>
          <td><div className="table-actions">
            <Button size="sm" disabled={!isAdmin} onClick={() => openEdit(tag)}>{tag.name === MEMBERSHIP_TAG_NAME ? '颜色 / 说明' : '编辑'}</Button>
            <Button size="sm" variant="ghost" disabled={!isAdmin || tag.name === MEMBERSHIP_TAG_NAME} title={tag.name === MEMBERSHIP_TAG_NAME ? '系统会员标记始终按有效卡显示，不能停用' : undefined} onClick={() => void toggle(tag)}>{tag.active ? '停用' : '启用'}</Button>
            <Button size="sm" variant="link" disabled={!isAdmin || tag.name === MEMBERSHIP_TAG_NAME} title={tag.name === MEMBERSHIP_TAG_NAME ? '系统标签不能删除' : undefined} onClick={() => setDeleteTarget(tag)}>删除</Button>
          </div></td>
        </tr>)}</tbody>
      </table></div>
      {!tags.length && <EmptyState compact title="还没有患者标签" description="新增标签后，患者档案的“患者标签”下拉中即可选择。" action={isAdmin ? <Button size="sm" variant="primary" icon={<Plus size={13} />} onClick={openNew}>新增标签</Button> : undefined} />}
      <div className="table-summary"><span>共 {tags.length} 个标签，启用 {tags.filter((tag) => tag.active).length} 个</span><span>有患者使用的标签需先在患者档案中移除后才能删除</span></div>
    </Card>

    <Modal open={modalOpen} onClose={() => !saving && setModalOpen(false)} title={editing ? '编辑患者标签' : '新增患者标签'} width={480}
      footer={<><Button onClick={() => setModalOpen(false)} disabled={saving}>取消</Button><Button variant="primary" loading={saving} onClick={() => void submit()}>保存标签</Button></>}>
      <div className="form-grid">
        <Field label="标签名称" required hint={editing?.name === MEMBERSHIP_TAG_NAME ? '“会员”为系统保留名称，不可修改' : '最多 20 个字符，如：牙周维护、种植'}>
          <input className="input" value={name} disabled={editing?.name === MEMBERSHIP_TAG_NAME} onChange={(event) => setName(event.target.value)} placeholder="如：牙周维护" />
        </Field>
        <Field label="标签颜色" hint="用于患者列表中的标签标识">
          <div className="patient-tag-swatches">
            {PATIENT_TAG_COLORS.map((item) => <button key={item} type="button" className={`patient-tag-swatch${color === item ? ' active' : ''}`} style={{ background: item }} title={item} aria-label={`选择颜色 ${item}`} onClick={() => setColor(item)} />)}
          </div>
        </Field>
        <Field label="说明" hint="仅内部查看，不显示给患者" className="span-2">
          <input className="input" value={note} onChange={(event) => setNote(event.target.value)} placeholder="如：需每 3 个月复查的牙周维护患者" />
        </Field>
        <Field label="状态">
          <label className="checkbox-line"><input type="checkbox" checked={active} onChange={(event) => setActive(event.target.checked)} />启用，可在患者档案中选择</label>
        </Field>
      </div>
      {error && <div style={{ marginTop: 12 }}><Notice tone="red">{error}</Notice></div>}
    </Modal>
    <ConfirmDialog open={!!deleteTarget} title="删除患者标签" danger confirmText="删除" loading={deleting} onConfirm={confirmDelete} onClose={() => !deleting && setDeleteTarget(null)}>
      {deleteTarget ? <>确定删除标签「<strong>{deleteTarget.name}</strong>」吗？仍有患者使用时无法删除。</> : null}
    </ConfirmDialog>
  </div>;
}
