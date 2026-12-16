import React, { useEffect, useMemo, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { Pencil, Plus, Search, Settings2, Trash2, UserRound, UsersRound } from 'lucide-react';
import { db } from '@/data/db';
import type { FamilyRelationType, Patient } from '@/domain/types';
import { useSession } from '@/services/session';
import { hasPermission } from '@/domain/permissions';
import { ageFromBirthDate } from '@/services/id';
import {
  deleteFamilyRelationType, ensureFamilyRelationTypes, listFamilyRelations,
  removeFamilyRelation, saveFamilyRelation, saveFamilyRelationType,
  type FamilyRelationView,
} from '@/services/familyRelationService';
import { PatientFormModal } from './PatientFormModal';
import { Button, ConfirmDialog, EmptyState, Field, Modal, Notice, useToast } from './ui';

function genderText(patient: Patient): string {
  return patient.gender === 'MALE' ? '男' : patient.gender === 'FEMALE' ? '女' : '未记录';
}

function ageText(patient: Patient): string {
  const age = ageFromBirthDate(patient.birthDate, patient.age);
  return age === null || age === undefined ? '年龄未记录' : `${age}岁`;
}

function patientSearchText(patient: Patient): string {
  return [patient.name, patient.chartNo, patient.phone, patient.secondaryPhone, patient.sourcePatientId]
    .filter(Boolean).join(' ').toLowerCase();
}

/** 添加亲友：搜索并选中一位已有患者，或直接新建患者后继续绑定。 */
export function AddFamilyRelationModal({
  open, onClose, patient, onSaved,
}: {
  open: boolean;
  onClose: () => void;
  patient: Patient;
  onSaved?: () => void;
}) {
  const { currentUser } = useSession();
  const { toast } = useToast();
  const [keyword, setKeyword] = useState('');
  const [selectedId, setSelectedId] = useState('');
  const [relationTypeId, setRelationTypeId] = useState('');
  const [note, setNote] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [createPatientOpen, setCreatePatientOpen] = useState(false);
  const [typeSettingsOpen, setTypeSettingsOpen] = useState(false);

  const patients = useLiveQuery(() => db.patients.filter((item) =>
    !item.deletedAt && item.status !== 'MERGED' && item.id !== patient.id).toArray(), [patient.id], []) ?? [];
  const relationTypes = useLiveQuery(() => db.familyRelationTypes.orderBy('sortOrder').filter((item) => !item.deletedAt).toArray(), [], []) ?? [];
  const existingRelations = useLiveQuery(() => listFamilyRelations(patient.id), [patient.id], []) ?? [];
  const linkedIds = useMemo(() => new Set(existingRelations.map((item) => item.relativePatientId)), [existingRelations]);

  useEffect(() => {
    if (!open) return;
    setKeyword('');
    setSelectedId('');
    setRelationTypeId('');
    setNote('');
    setError('');
    setSaving(false);
    void ensureFamilyRelationTypes().catch((err) => setError(err instanceof Error ? err.message : '关系称谓加载失败'));
  }, [open]);

  const query = keyword.trim().toLowerCase();
  const candidates = useMemo(() => {
    const matched = patients.filter((item) => !query || patientSearchText(item).includes(query));
    return matched.sort((a, b) => (b.lastVisitAt ?? b.createdAt).localeCompare(a.lastVisitAt ?? a.createdAt));
  }, [patients, query]);
  const displayed = query ? candidates.slice(0, 30) : candidates.slice(0, 8);
  const selected = patients.find((item) => item.id === selectedId);
  const availableTypes = relationTypes.filter((item) => item.active || item.id === relationTypeId);
  const canManageTypes = !!currentUser && hasPermission(currentUser, 'action.familyRelationManage');

  const submit = async () => {
    if (!currentUser) return;
    if (!selectedId) { setError('请先选择要添加的亲友患者。'); return; }
    if (!relationTypeId) { setError('请选择亲友关系。'); return; }
    const type = relationTypes.find((item) => item.id === relationTypeId);
    if (!type) { setError('亲友关系称谓不存在，请重新选择。'); return; }
    setSaving(true);
    setError('');
    try {
      await saveFamilyRelation({
        patientId: patient.id,
        relativePatientId: selectedId,
        relationTypeId: type.id,
        relationName: type.name,
        note,
      }, currentUser.id);
      toast('亲友关系已添加，双方患者资料中均可查看');
      onSaved?.();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : '添加亲友关系失败');
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <Modal
        open={open && !createPatientOpen && !typeSettingsOpen}
        onClose={onClose}
        title="添加亲友关系"
        width={900}
        className="family-relation-modal"
        footer={<>
          <Button onClick={onClose}>取消</Button>
          <Button variant="primary" loading={saving} onClick={() => void submit()}>确认</Button>
        </>}
      >
        <div className="family-add-form">
          <div className="family-search-row">
            <span className="family-required-label"><em>*</em>添加亲友：</span>
            <div className="family-search-input">
              <Search size={16} />
              <input
                className="input"
                value={keyword}
                onChange={(event) => { setKeyword(event.target.value); setSelectedId(''); setError(''); }}
                placeholder="患者姓名 / 病历号 / 手机号"
                aria-label="搜索亲友患者"
                autoComplete="off"
              />
            </div>
            <Button icon={<Plus size={15} />} onClick={() => setCreatePatientOpen(true)}>新建患者</Button>
          </div>

          <div className={`family-candidate-box${selected ? ' has-selection' : ''}`}>
            {selected ? (
              <div className="family-selected-patient">
                <span className="family-patient-avatar">{selected.name.slice(-1)}</span>
                <div>
                  <strong>{selected.name}</strong>
                  <span>病历号：{selected.chartNo}</span>
                  <span>{genderText(selected)} · {ageText(selected)} · {selected.phone || '无手机号'}</span>
                </div>
                <Button size="sm" variant="link" onClick={() => { setSelectedId(''); setKeyword(''); }}>重新选择</Button>
              </div>
            ) : displayed.length ? (
              <div className="family-candidate-list" role="listbox" aria-label="亲友患者候选">
                <div className="family-candidate-hint">
                  {query ? `匹配 ${candidates.length} 位患者${candidates.length > 30 ? '，仅显示前 30 位' : ''}` : '最近建档 / 就诊患者，可输入姓名、病历号或手机号精确查找'}
                </div>
                {displayed.map((item) => {
                  const linked = linkedIds.has(item.id);
                  return (
                    <button
                      type="button"
                      key={item.id}
                      role="option"
                      aria-selected={false}
                      disabled={linked}
                      className="family-candidate-row"
                      onClick={() => { setSelectedId(item.id); setKeyword(''); setError(''); }}
                    >
                      <span className="family-patient-avatar">{item.name.slice(-1)}</span>
                      <strong>{item.name}</strong>
                      <span>{item.chartNo}</span>
                      <span>{genderText(item)} · {ageText(item)}</span>
                      <span>{item.phone || '无手机号'}</span>
                      {linked && <em>已绑定</em>}
                    </button>
                  );
                })}
              </div>
            ) : (
              <EmptyState
                compact
                icon={<UserRound size={26} />}
                title={query ? '没有找到匹配患者' : '暂无其他可选患者'}
                description="请核对姓名、病历号或手机号；也可以直接新建患者档案。"
                action={<Button size="sm" onClick={() => setCreatePatientOpen(true)}>新建患者</Button>}
              />
            )}
          </div>

          <div className="family-form-line">
            <label className="family-form-label" htmlFor="family-relation-type"><em>*</em>亲友关系：</label>
            <select
              id="family-relation-type"
              className="form-control"
              value={relationTypeId}
              onChange={(event) => { setRelationTypeId(event.target.value); setError(''); }}
            >
              <option value="">请选择</option>
              {availableTypes.map((type) => (
                <option key={type.id} value={type.id} disabled={!type.active}>
                  {type.name}{!type.active ? '（已停用）' : ''}
                </option>
              ))}
            </select>
            {canManageTypes && (
              <Button
                className="family-settings-button"
                icon={<Settings2 size={16} />}
                aria-label="维护亲友关系称谓"
                title="维护亲友关系称谓"
                onClick={() => setTypeSettingsOpen(true)}
              />
            )}
          </div>

          <div className="family-form-line family-note-line">
            <label className="family-form-label" htmlFor="family-relation-note">备注：</label>
            <div className="family-note-input">
              <input
                id="family-relation-note"
                className="form-control"
                value={note}
                maxLength={200}
                onChange={(event) => setNote(event.target.value)}
                placeholder="请输入，例如：主要联系人、陪同就诊人"
              />
              <span>{note.length} / 200</span>
            </div>
          </div>
          <p className="family-direction-hint">关系按“{patient.name} 的亲友”选择；保存后，在对方档案中会自动显示反向称谓。</p>
          {error && <Notice tone="red">{error}</Notice>}
        </div>
      </Modal>

      <PatientFormModal
        open={createPatientOpen}
        onClose={() => setCreatePatientOpen(false)}
        showQuickActions={false}
        onSaved={(created) => {
          setSelectedId(created.id);
          setKeyword('');
          setCreatePatientOpen(false);
        }}
      />

      <FamilyRelationTypeModal
        open={typeSettingsOpen}
        onClose={() => setTypeSettingsOpen(false)}
      />
    </>
  );
}

/** 编辑亲友：表格展示当前患者的全部关系，可改称谓、备注或解除绑定。 */
export function EditFamilyRelationsModal({
  open, onClose, patient, onChanged, onOpenPatient,
}: {
  open: boolean;
  onClose: () => void;
  patient: Patient;
  onChanged?: () => void;
  onOpenPatient?: (patientId: string) => void;
}) {
  const { currentUser } = useSession();
  const { toast } = useToast();
  const relations = useLiveQuery(() => listFamilyRelations(patient.id), [patient.id], []) ?? [];
  const patients = useLiveQuery(() => db.patients.toArray(), [], []) ?? [];
  const relationTypes = useLiveQuery(() => db.familyRelationTypes.orderBy('sortOrder').filter((item) => !item.deletedAt).toArray(), [], []) ?? [];
  const patientMap = useMemo(() => new Map(patients.map((item) => [item.id, item])), [patients]);
  const [editing, setEditing] = useState<FamilyRelationView | null>(null);
  const [removing, setRemoving] = useState<FamilyRelationView | null>(null);
  const [typeSettingsOpen, setTypeSettingsOpen] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (open) void ensureFamilyRelationTypes();
    if (!open) { setEditing(null); setRemoving(null); }
  }, [open]);

  const remove = async () => {
    if (!currentUser || !removing) return;
    setBusy(true);
    try {
      await removeFamilyRelation(removing.id, currentUser.id);
      toast('亲友关系已解除，双方档案中的该关系均已移除');
      setRemoving(null);
      onChanged?.();
    } catch (err) {
      toast(err instanceof Error ? err.message : '解除亲友关系失败', 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <Modal
        open={open && !editing && !typeSettingsOpen}
        onClose={onClose}
        title="编辑亲友关系"
        width={980}
        className="family-relation-modal family-edit-modal"
        footer={<>
          <Button icon={<Settings2 size={15} />} onClick={() => setTypeSettingsOpen(true)}>关系称谓设置</Button>
          <span className="family-footer-spacer" />
          <Button onClick={onClose}>关闭</Button>
        </>}
      >
        <div className="family-table-wrap">
          <table className="family-relation-table">
            <thead>
              <tr>
                <th style={{ width: 100 }}>关系</th>
                <th style={{ width: 120 }}>亲友</th>
                <th style={{ width: 140 }}>病历号</th>
                <th style={{ width: 90 }}>性别</th>
                <th style={{ width: 150 }}>手机号</th>
                <th>备注</th>
                <th style={{ width: 126 }}>操作</th>
              </tr>
            </thead>
            <tbody>
              {relations.map((relation) => {
                const relative = patientMap.get(relation.relativePatientId);
                return (
                  <tr key={relation.id}>
                    <td><span className="family-relation-name">{relation.relationName}</span></td>
                    <td>
                      {relative ? (
                        <button type="button" className="family-patient-link" onClick={() => onOpenPatient?.(relative.id)}>
                          {relative.name}
                        </button>
                      ) : '档案缺失'}
                    </td>
                    <td className="family-mono">{relative?.chartNo || '—'}</td>
                    <td>{relative ? genderText(relative) : '—'}</td>
                    <td className="family-mono">{relative?.phone || '—'}</td>
                    <td className="family-note-cell" title={relation.note}>{relation.note || <span className="family-muted">—</span>}</td>
                    <td>
                      <div className="family-row-actions">
                        <button type="button" onClick={() => setEditing(relation)}><Pencil size={13} />编辑</button>
                        <button type="button" className="danger" onClick={() => setRemoving(relation)}><Trash2 size={13} />解除</button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {!relations.length && (
            <EmptyState compact icon={<UsersRound size={30} />} title="暂无亲友关系" description="关闭此窗口后，可在患者信息页点击“添加亲友关系”。" />
          )}
        </div>
        <p className="family-direction-hint">列表始终以当前患者“{patient.name}”的视角显示关系；解除后双方同时不再显示。</p>
      </Modal>

      {editing && (
        <FamilyRelationEditModal
          relation={editing}
          patient={patient}
          relationTypes={relationTypes}
          onClose={() => setEditing(null)}
          onSaved={() => { setEditing(null); onChanged?.(); }}
        />
      )}

      <ConfirmDialog
        open={!!removing}
        title="解除亲友关系"
        confirmText="确认解除"
        danger
        loading={busy}
        onClose={() => setRemoving(null)}
        onConfirm={remove}
      >
        确定解除 {patient.name} 与「{removing ? patientMap.get(removing.relativePatientId)?.name ?? '该患者' : ''}」的亲友关系吗？
        解除后双方患者资料中都不再显示此关系，操作会保留审计记录。
      </ConfirmDialog>

      <FamilyRelationTypeModal open={typeSettingsOpen} onClose={() => setTypeSettingsOpen(false)} />
    </>
  );
}

function FamilyRelationEditModal({
  relation, patient, relationTypes, onClose, onSaved,
}: {
  relation: FamilyRelationView;
  patient: Patient;
  relationTypes: FamilyRelationType[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const { currentUser } = useSession();
  const { toast } = useToast();
  const matchingType = relationTypes.find((item) => item.id === relation.relationTypeId && item.name === relation.relationName);
  const [relationValue, setRelationValue] = useState(matchingType?.id ?? `snapshot:${relation.relationName}`);
  const [note, setNote] = useState(relation.note ?? '');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const type = relationTypes.find((item) => item.id === relationValue);
  const legacyName = relationValue.startsWith('snapshot:') ? relation.relationName : '';

  const submit = async () => {
    if (!currentUser) return;
    if (!type && !legacyName) { setError('请选择亲友关系。'); return; }
    setSaving(true);
    setError('');
    try {
      await saveFamilyRelation({
        patientId: patient.id,
        relativePatientId: relation.relativePatientId,
        relationTypeId: type?.id ?? relation.relationTypeId,
        relationName: type?.name ?? legacyName,
        note,
      }, currentUser.id, relation.id);
      toast('亲友关系已更新');
      onSaved();
    } catch (err) {
      setError(err instanceof Error ? err.message : '保存亲友关系失败');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open
      onClose={onClose}
      title="修改亲友关系"
      width={560}
      footer={<><Button onClick={onClose}>取消</Button><Button variant="primary" loading={saving} onClick={() => void submit()}>保存</Button></>}
    >
      <div className="family-edit-form">
        <Field label="亲友关系" required>
          <select className="form-control" value={relationValue} onChange={(event) => setRelationValue(event.target.value)}>
            <option value={`snapshot:${relation.relationName}`}>{relation.relationName}（当前称谓）</option>
            {relationTypes.filter((item) => item.active && item.name !== relation.relationName).map((type) => (
              <option key={type.id} value={type.id}>{type.name}</option>
            ))}
          </select>
        </Field>
        <Field label="备注" hint={`${note.length}/200`}>
          <input className="form-control" value={note} maxLength={200} onChange={(event) => setNote(event.target.value)} placeholder="请输入备注" />
        </Field>
        {error && <Notice tone="red">{error}</Notice>}
      </div>
    </Modal>
  );
}

/** 称谓字典维护：关系名与反向称谓成对保存，避免对方档案显示错误。 */
export function FamilyRelationTypeModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { currentUser } = useSession();
  const { toast } = useToast();
  const canManage = !!currentUser && hasPermission(currentUser, 'action.familyRelationManage');
  const types = useLiveQuery(() => db.familyRelationTypes.orderBy('sortOrder').filter((item) => !item.deletedAt).toArray(), [], []) ?? [];
  const usedTypeIds = useLiveQuery(async () => {
    const rows = await db.familyRelations.filter((item) => !item.deletedAt).toArray();
    return new Set(rows.map((item) => item.relationTypeId));
  }, [], new Set<string>());
  const [editing, setEditing] = useState<FamilyRelationType | 'NEW' | null>(null);
  const [name, setName] = useState('');
  const [reverseName, setReverseName] = useState('');
  const [active, setActive] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!open) { setEditing(null); setError(''); }
  }, [open]);

  const startEdit = (type: FamilyRelationType) => {
    setEditing(type);
    setName(type.name);
    setReverseName(type.reverseName);
    setActive(type.active);
    setError('');
  };

  const submit = async () => {
    if (!currentUser) return;
    setSaving(true);
    setError('');
    try {
      await saveFamilyRelationType({
        id: editing === 'NEW' ? undefined : editing?.id,
        name,
        reverseName,
        active,
      }, currentUser.id);
      toast(editing === 'NEW' ? '亲友关系称谓已新增' : '亲友关系称谓已保存；已绑定关系保留原称谓快照');
      setEditing(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : '保存称谓失败');
    } finally {
      setSaving(false);
    }
  };

  const remove = async (type: FamilyRelationType) => {
    if (!currentUser) return;
    if (!window.confirm(`确定删除关系称谓「${type.name}」吗？正在使用的称谓不能删除，可改为停用。`)) return;
    try {
      await deleteFamilyRelationType(type.id, currentUser.id);
      toast('关系称谓已删除');
    } catch (err) {
      toast(err instanceof Error ? err.message : '删除称谓失败', 'error');
    }
  };

  return (
    <>
      <Modal
        open={open && !editing}
        onClose={onClose}
        title="亲友关系设置"
        width={680}
      footer={<><Button onClick={onClose}>关闭</Button>{canManage && <Button variant="primary" icon={<Plus size={15} />} onClick={() => { setEditing('NEW'); setName(''); setReverseName(''); setActive(true); setError(''); }}>新增关系</Button>}</>}
    >
      {!canManage && <Notice tone="blue">当前员工仅可查看关系称谓，新增、修改或停用需管理员授权。</Notice>}
      <div className="family-type-list">
        <div className="family-type-head"><span>我的亲友是</span><span>我是对方的</span><span>状态</span>{canManage && <span>操作</span>}</div>
        {types.map((type) => (
          <div className="family-type-row" key={type.id}>
            <strong>{type.name}</strong>
            <span>{type.reverseName}</span>
            <span className={type.active ? 'family-status-active' : 'family-status-inactive'}>{type.active ? '启用' : '停用'}</span>
            {canManage && (
              <div className="family-row-actions">
                <button type="button" onClick={() => startEdit(type)}><Pencil size={13} />编辑</button>
                {!usedTypeIds.has(type.id) && <button type="button" className="danger" onClick={() => void remove(type)}><Trash2 size={13} />删除</button>}
              </div>
            )}
          </div>
        ))}
      </div>
      {error && !editing && <Notice tone="red">{error}</Notice>}
      </Modal>

      {editing && (
        <Modal
          open
          onClose={() => setEditing(null)}
          title={editing === 'NEW' ? '新增亲友关系称谓' : '编辑亲友关系称谓'}
          width={500}
          footer={<><Button onClick={() => setEditing(null)}>取消</Button><Button variant="primary" loading={saving} onClick={() => void submit()}>保存</Button></>}
        >
          <div className="family-edit-form">
            <Field label="亲友是我的" required>
              <input className="form-control" value={name} maxLength={20} onChange={(event) => setName(event.target.value)} placeholder="如：父亲" />
            </Field>
            <Field label="我是亲友的" required>
              <input className="form-control" value={reverseName} maxLength={20} onChange={(event) => setReverseName(event.target.value)} placeholder="如：子女" />
            </Field>
            <label className="emr-check"><input type="checkbox" checked={active} onChange={(event) => setActive(event.target.checked)} />启用该关系称谓</label>
            <p className="family-direction-hint">修改称谓只影响之后新增或编辑的关系，已绑定记录保留原称谓快照。</p>
            {error && <Notice tone="red">{error}</Notice>}
          </div>
        </Modal>
      )}
    </>
  );
}
