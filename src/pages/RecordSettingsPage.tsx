import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  FileCheck2, FileText, GripVertical, MessageSquareText, Pencil, Plus, Settings2, Trash2, ChevronDown,
} from 'lucide-react';
import { CLINIC_ID, db } from '@/data/db';
import type {
  RecordPhrase, RecordPhraseDirectory, RecordPhraseField,
  RecordTemplate, RecordTemplateCategory, RecordTemplateType, RecordTextField, VisitType,
} from '@/domain/types';
import { VISIT_TYPE_LABELS } from '@/domain/labels';
import { useSession } from '@/services/session';
import {
  RECORD_FIELD_KEYS, RECORD_FIELD_LABELS, RECORD_FIELD_VISIT_TYPES,
  RECORD_TEMPLATE_CATEGORIES, deleteRecordPhrase, deleteRecordPhraseDirectory, deleteRecordTemplate,
  deleteRecordTemplateType, getFieldRulesByVisitType, saveRecordFieldSettings,
  saveRecordPhrase, saveRecordPhraseDirectory, saveRecordTemplate, saveRecordTemplateType,
  syncPhraseDirectories, type FieldRulesByVisitType,
} from '@/services/recordSettingsService';
import { Badge, Button, Card, ConfirmDialog, EmptyState, Field, Modal, Notice, PageHeader, useToast } from '@/components/ui';
import { ConsentTemplatePanel } from '@/components/ConsentTemplatePanel';
import { RecordTemplateImportModal } from '@/components/RecordTemplateImportModal';

type Tab = 'templates' | 'fields' | 'phrases' | 'consents';

export function RecordSettingsPage() {
  const [tab, setTab] = useState<Tab>('templates');
  const tabs = [
    { id: 'templates' as const, label: '病历模板', icon: <FileText size={15} /> },
    { id: 'fields' as const, label: '病历字段', icon: <Settings2 size={15} /> },
    { id: 'phrases' as const, label: '词条配置', icon: <MessageSquareText size={15} /> },
    { id: 'consents' as const, label: '知情同意书', icon: <FileCheck2 size={15} /> },
  ];
  return <div className="record-settings-page">
    <PageHeader title="病历设置" description="维护病历模板、常用词条、字段录入规则和知情同意书文本。配置只影响后续录入，不改写已保存的病历内容。" />
    <div className="tabs record-settings-tabs" role="tablist" aria-label="病历设置分类">
      {tabs.map((item) => <button key={item.id} type="button" role="tab" aria-selected={tab === item.id} className={`tab ${tab === item.id ? 'active' : ''}`} onClick={() => setTab(item.id)}>{item.icon}{item.label}</button>)}
    </div>
    <div className="record-settings-content">
      {tab === 'templates' && <TemplatesTab />}
      {tab === 'fields' && <FieldsTab />}
      {tab === 'phrases' && <PhrasesTab />}
      {tab === 'consents' && <ConsentTemplatePanel />}
    </div>
  </div>;
}

function useAdmin() {
  const { currentUser, can } = useSession();
  const { toast } = useToast();
  return { currentUser, isAdmin: can('action.recordSettingsManage'), toast };
}

function TemplatesTab() {
  const { currentUser, isAdmin, toast } = useAdmin();
  const items = useLiveQuery(() => db.recordTemplates.orderBy('sortOrder').toArray(), [], []) ?? [];
  const types = useLiveQuery(() => db.recordTemplateTypes.orderBy('sortOrder').toArray(), [], []) ?? [];
  const [selectedTypeId, setSelectedTypeId] = useState('');
  const [typeKeyword, setTypeKeyword] = useState('');
  const [keywordInput, setKeywordInput] = useState('');
  const [keyword, setKeyword] = useState('');
  const [editing, setEditing] = useState<RecordTemplate | null>(null);
  const [creating, setCreating] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [typeModalOpen, setTypeModalOpen] = useState(false);
  const [typeEditing, setTypeEditing] = useState<RecordTemplateType | null>(null);
  const [typeName, setTypeName] = useState('');
  const [typeSaving, setTypeSaving] = useState(false);
  const [typeDeleteTarget, setTypeDeleteTarget] = useState<RecordTemplateType | null>(null);
  const [templateDeleteTarget, setTemplateDeleteTarget] = useState<RecordTemplate | null>(null);
  const [deleting, setDeleting] = useState(false);

  const selectedType = types.find((item) => item.id === selectedTypeId) ?? types[0];
  const selectedName = selectedType?.name ?? '';
  const visibleTypes = types.filter((item) => !typeKeyword.trim() || item.name.includes(typeKeyword.trim()));
  const rows = items.filter((item) => (!selectedName || item.category === selectedName)
    && (!keyword.trim() || item.name.includes(keyword.trim())));

  const openNewType = () => { setTypeEditing(null); setTypeName(''); setTypeModalOpen(true); };
  const openEditType = (type: RecordTemplateType) => { setTypeEditing(type); setTypeName(type.name); setTypeModalOpen(true); };

  const submitType = async () => {
    if (!currentUser) return;
    if (!typeName.trim()) { toast('请填写模板类型名称', 'error'); return; }
    setTypeSaving(true);
    try {
      const saved = await saveRecordTemplateType({ id: typeEditing?.id, name: typeName }, currentUser.id);
      setSelectedTypeId(saved.id);
      toast(typeEditing ? '模板类型已更新' : '模板类型已新增');
      setTypeModalOpen(false);
    } catch (error) { toast(error instanceof Error ? error.message : '保存失败', 'error'); }
    finally { setTypeSaving(false); }
  };

  const confirmDeleteType = async () => {
    if (!currentUser || !typeDeleteTarget) return;
    setDeleting(true);
    try {
      await deleteRecordTemplateType(typeDeleteTarget.id, currentUser.id);
      toast(`已删除模板类型「${typeDeleteTarget.name}」`);
      setTypeDeleteTarget(null);
      setSelectedTypeId('');
    } catch (error) { toast(error instanceof Error ? error.message : '删除失败', 'error'); }
    finally { setDeleting(false); }
  };

  const confirmDeleteTemplate = async () => {
    if (!currentUser || !templateDeleteTarget) return;
    setDeleting(true);
    try {
      await deleteRecordTemplate(templateDeleteTarget.id, currentUser.id);
      toast(`已删除模板「${templateDeleteTarget.name}」`);
      setTemplateDeleteTarget(null);
    } catch (error) { toast(error instanceof Error ? error.message : '删除失败', 'error'); }
    finally { setDeleting(false); }
  };

  return <>
    {!isAdmin && <Notice tone="orange">当前角色仅可查看，修改病历模板请切换为门诊管理员。</Notice>}
    <div className="record-template-layout">
      <Card className="record-type-panel">
        <div className="card-header"><div className="card-title">模板类型</div><Badge tone="gray">{types.length}</Badge></div>
        <div className="card-body">
          <input className="input" value={typeKeyword} onChange={(event) => setTypeKeyword(event.target.value)} placeholder="输入搜索的模板类型" aria-label="搜索模板类型" />
          <Button variant="primary" size="sm" icon={<Plus size={13} />} disabled={!isAdmin} onClick={openNewType}>新增类型</Button>
          <div className="record-type-list">
            {visibleTypes.map((type) => <div key={type.id} className={`record-type-row ${selectedType?.id === type.id ? 'active' : ''}`}>
              <button type="button" className="record-type-name" onClick={() => setSelectedTypeId(type.id)}>
                <GripVertical size={13} />
                <span className="record-type-text">{type.name}</span>
                <span className="record-type-count">{items.filter((item) => item.category === type.name).length}</span>
              </button>
              <div className="record-type-actions">
                <button type="button" title="编辑类型" disabled={!isAdmin} onClick={() => openEditType(type)}><Pencil size={13} /></button>
                <button type="button" title="删除类型" disabled={!isAdmin} onClick={() => setTypeDeleteTarget(type)}><Trash2 size={13} /></button>
              </div>
            </div>)}
            {!visibleTypes.length && <p className="cell-secondary">没有匹配的模板类型。</p>}
          </div>
        </div>
      </Card>
      <Card className="record-template-panel">
        <div className="record-template-panel-head">
          <div className="record-template-head-actions">
            <Button size="sm" variant="secondary" className="rtm-add-btn" icon={<Plus size={13} />} disabled={!isAdmin} onClick={() => setCreating(true)}>新增模板</Button>
            <Button size="sm" variant="secondary" className="rti-open-btn" disabled={!isAdmin} onClick={() => setImportOpen(true)}>导入并对比</Button>
          </div>
          <div className="record-template-search">
            <input className="input" value={keywordInput} onChange={(event) => setKeywordInput(event.target.value)} onKeyDown={(event) => { if (event.key === 'Enter') setKeyword(keywordInput); }} placeholder="输入搜索的模板名称" aria-label="搜索模板名称" />
            <Button size="sm" variant="primary" onClick={() => setKeyword(keywordInput)}>查询</Button>
            <Button size="sm" variant="secondary" onClick={() => { setKeywordInput(''); setKeyword(''); }}>重置</Button>
          </div>
        </div>
        <div className="table-wrap"><table className="data-table record-template-table">
          <thead><tr><th className="rtm-col-drag" aria-label="排序" /><th>模板名称</th><th className="rtm-col-actions" style={{ textAlign: 'right' }}>操作</th></tr></thead>
          <tbody>{rows.map((item) => <tr key={item.id} className={item.active ? '' : 'row-inactive'}>
            <td className="rtm-col-drag"><GripVertical size={14} className="rtm-drag-icon" aria-hidden="true" /></td>
            <td className="record-template-name">{item.name}</td>
            <td><div className="record-template-actions">
              <button type="button" className="rtm-action-btn rtm-action-edit" disabled={!isAdmin} onClick={() => setEditing(item)}>编辑</button>
              <button type="button" className="rtm-action-btn rtm-action-delete" disabled={!isAdmin} onClick={() => setTemplateDeleteTarget(item)}>删除</button>
            </div></td>
          </tr>)}</tbody>
        </table></div>
        {!rows.length && <EmptyState compact title={types.length ? '该类型下暂无模板' : '暂无模板类型'} description="先在左侧选择或新增模板类型，再点击右上角“新增模板”录入常用病历文本。" action={isAdmin ? <Button size="sm" variant="primary" onClick={() => setCreating(true)}>新增模板</Button> : undefined} />}
        <div className="table-summary"><span>显示 {rows.length} / {items.length} 个模板</span><span>{selectedName ? `当前类型：${selectedName}` : '未选择类型'}</span></div>
      </Card>
    </div>

    <TemplateModal open={creating || !!editing} template={editing} types={types} onClose={() => { setCreating(false); setEditing(null); }} />
    <RecordTemplateImportModal
      open={importOpen}
      onClose={() => setImportOpen(false)}
      existing={items}
      types={types}
      onImported={() => toast('外部病历模板已按所选方案写入')}
    />
    <Modal open={typeModalOpen} onClose={() => !typeSaving && setTypeModalOpen(false)} title={typeEditing ? '编辑模板类型' : '新增模板类型'} width={420}
      footer={<><Button onClick={() => setTypeModalOpen(false)} disabled={typeSaving}>取消</Button><Button variant="primary" loading={typeSaving} onClick={() => void submitType()}>保存</Button></>}>
      <Field label="类型名称" required hint="如：口腔修复科、牙周病学；改名会同步更新该类型下的模板">
        <input className="input" value={typeName} onChange={(event) => setTypeName(event.target.value)} placeholder="如：口腔修复科" />
      </Field>
    </Modal>
    <ConfirmDialog open={!!typeDeleteTarget} title="删除模板类型" danger confirmText="删除" loading={deleting} onConfirm={confirmDeleteType} onClose={() => !deleting && setTypeDeleteTarget(null)}>
      {typeDeleteTarget ? <>确定删除模板类型「<strong>{typeDeleteTarget.name}</strong>」吗？该类型下仍有模板时无法删除。</> : null}
    </ConfirmDialog>
    <ConfirmDialog open={!!templateDeleteTarget} title="删除病历模板" danger confirmText="删除" loading={deleting} onConfirm={confirmDeleteTemplate} onClose={() => !deleting && setTemplateDeleteTarget(null)}>
      {templateDeleteTarget ? <>确定删除模板「<strong>{templateDeleteTarget.name}</strong>」吗？已保存的病历内容不受影响。</> : null}
    </ConfirmDialog>
  </>;
}

function TemplateModal({ open, template, types, onClose }: { open: boolean; template: RecordTemplate | null; types: RecordTemplateType[]; onClose: () => void }) {
  const { currentUser, toast } = useAdmin();
  const [name, setName] = useState('');
  const [category, setCategory] = useState<RecordTemplateCategory>(types[0]?.name ?? '初诊');
  const [active, setActive] = useState(true);
  const [values, setValues] = useState<Record<RecordTextField, string>>({
    chiefComplaint: '', presentIllness: '', pastHistory: '', allergies: '',
    oralExam: '', auxiliaryExam: '', diagnosis: '',
    treatmentPlan: '', treatment: '', orders: '', notes: '',
  });
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    setName(template?.name ?? '');
    setCategory(template?.category ?? types[0]?.name ?? '初诊');
    setActive(template?.active ?? true);
    setValues({
      chiefComplaint: template?.chiefComplaint ?? '',
      presentIllness: template?.presentIllness ?? '',
      pastHistory: template?.pastHistory ?? '',
      allergies: template?.allergies ?? '',
      oralExam: template?.oralExam ?? '',
      auxiliaryExam: template?.auxiliaryExam ?? '',
      diagnosis: template?.diagnosis ?? '',
      treatmentPlan: template?.treatmentPlan ?? '',
      treatment: template?.treatment ?? '',
      orders: template?.orders ?? '',
      notes: template?.notes ?? '',
    });
    setError('');
  }, [open, template]);

  const submit = async () => {
    if (!currentUser) return;
    setSaving(true); setError('');
    try {
      await saveRecordTemplate({ id: template?.id, name, category, active, ...values }, currentUser.id);
      toast(template ? '病历模板已更新' : '病历模板已新增');
      onClose();
    } catch (saveError) { setError(saveError instanceof Error ? saveError.message : '保存失败'); }
    finally { setSaving(false); }
  };

  // 字段顺序按参考图：模板类型 → 模板名称 → 主诉 → 现病史 → 既往史 → 过敏史 → 口腔检查 → 辅助检查 → 诊断 → 治疗方案 → 处置 → 医嘱 → 备注
  // 每行：左侧右对齐标签 + 冒号，右侧全宽输入区，下方右侧字数统计。
  const renderRow = (key: RecordTextField, maxLength = 500) => {
    const value = values[key];
    return <div className="rtm-row" key={key}>
      <label className="rtm-label" htmlFor={`rtm-${key}`}>{RECORD_FIELD_LABELS[key]}：</label>
      <div className="rtm-field">
        <textarea
          id={`rtm-${key}`}
          className="rtm-textarea"
          rows={1}
          maxLength={maxLength}
          value={value}
          placeholder={`请输入${RECORD_FIELD_LABELS[key]}`}
          onChange={(event) => setValues((before) => ({ ...before, [key]: event.target.value }))}
        />
        <div className="rtm-counter">{value.length} / {maxLength}</div>
      </div>
    </div>;
  };

  return <Modal
    open={open}
    onClose={onClose}
    title={template ? '编辑模板' : '新增模板'}
    width={820}
    className="rtm-modal"
    headerClassName="rtm-header"
    bodyClassName="rtm-body"
    footerClassName="rtm-footer"
    footer={<>
      <button type="button" className="rtm-btn rtm-btn-cancel" onClick={onClose}>取 消</button>
      <button type="button" className="rtm-btn rtm-btn-primary" disabled={saving} onClick={() => void submit()}>{saving ? '保存中…' : '确 定'}</button>
    </>}
  >
    <div className="rtm-form">
      {/* 模板类型 */}
      <div className="rtm-row">
        <label className="rtm-label" htmlFor="rtm-category"><i className="rtm-required">*</i>模板类型：</label>
        <div className="rtm-field">
          <select id="rtm-category" className="rtm-select" value={category} onChange={(event) => setCategory(event.target.value)}>
            {(types.length ? types.map((item) => item.name) : RECORD_TEMPLATE_CATEGORIES).map((item) => <option key={item}>{item}</option>)}
          </select>
        </div>
      </div>

      {/* 模板名称 */}
      <div className="rtm-row">
        <label className="rtm-label" htmlFor="rtm-name"><i className="rtm-required">*</i>模板名称：</label>
        <div className="rtm-field">
          <input id="rtm-name" className="rtm-input" value={name} maxLength={20} onChange={(event) => setName(event.target.value)} placeholder="请输入模板名称" />
          <div className="rtm-counter">{name.length} / 20</div>
        </div>
      </div>

      {/* 11 个病历字段 */}
      {RECORD_FIELD_KEYS.map((key) => renderRow(key))}

      {/* 启用状态 */}
      <div className="rtm-row">
        <label className="rtm-label">状态：</label>
        <div className="rtm-field">
          <label className="rtm-checkbox"><input type="checkbox" checked={active} onChange={(event) => setActive(event.target.checked)} />启用此模板，可在就诊录入中选择</label>
        </div>
      </div>
    </div>
    {error && <div className="rtm-error">{error}</div>}
  </Modal>;
}

function FieldsTab() {
  const { currentUser, isAdmin, toast } = useAdmin();
  const clinic = useLiveQuery(() => db.clinics.get(CLINIC_ID), []);
  const [rules, setRules] = useState<FieldRulesByVisitType>(() => getFieldRulesByVisitType());
  const [activeType, setActiveType] = useState<VisitType>('NEW');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => { if (clinic) setRules(getFieldRulesByVisitType(clinic)); }, [clinic]);

  const activeLabel = VISIT_TYPE_LABELS[activeType];
  const activeRules = rules[activeType];
  const update = (key: RecordTextField, patch: Partial<{ visible: boolean; requiredOnComplete: boolean }>) => {
    setRules((before) => ({
      ...before,
      [activeType]: { ...before[activeType], [key]: { ...before[activeType][key], ...patch } },
    }));
  };

  const save = async () => {
    if (!currentUser) return;
    setSaving(true); setError('');
    try {
      await saveRecordFieldSettings(rules, currentUser.id);
      toast('病历字段规则已保存');
    } catch (saveError) { setError(saveError instanceof Error ? saveError.message : '保存失败'); }
    finally { setSaving(false); }
  };

  return <div className="record-field-layout">
    <aside className="record-field-types">
      <div className="record-field-types-head">病历类型</div>
      {RECORD_FIELD_VISIT_TYPES.map((type) => <button
        key={type}
        type="button"
        className={`record-field-type${type === activeType ? ' active' : ''}`}
        onClick={() => setActiveType(type)}
      >{VISIT_TYPE_LABELS[type]}病历</button>)}
    </aside>
    <section className="record-field-main">
      <div className="record-field-toolbar">
        <span className="record-field-hint">“{activeLabel}·显示”控制该类型病历表单中出现的字段，“{activeLabel}·必选”在规范检查时阻断完成；配置只影响后续录入。</span>
        <Button size="sm" variant="primary" loading={saving} disabled={!isAdmin} onClick={() => void save()}>保存</Button>
      </div>
      <div className="record-field-table">
        <div className="record-field-table-head">
          <span>字段</span>
          <span>{activeLabel}·显示</span>
          <span>{activeLabel}·必选</span>
        </div>
        {RECORD_FIELD_KEYS.map((key) => <div className="record-field-table-row" key={key}>
          <span>{RECORD_FIELD_LABELS[key]}</span>
          <label>
            <input
              type="checkbox"
              checked={activeRules[key].visible}
              disabled={!isAdmin}
              aria-label={`${activeLabel}病历显示${RECORD_FIELD_LABELS[key]}`}
              onChange={(event) => update(key, { visible: event.target.checked, requiredOnComplete: event.target.checked ? activeRules[key].requiredOnComplete : false })}
            />
          </label>
          <label>
            <input
              type="checkbox"
              checked={activeRules[key].requiredOnComplete}
              disabled={!isAdmin || !activeRules[key].visible}
              aria-label={`${activeLabel}病历必选${RECORD_FIELD_LABELS[key]}`}
              onChange={(event) => update(key, { requiredOnComplete: event.target.checked })}
            />
          </label>
        </div>)}
      </div>
      <div className="record-field-foot">
        {!isAdmin && <p className="cell-secondary">当前为只读，修改请切换至门诊管理员。</p>}
        {error && <Notice tone="red">{error}</Notice>}
      </div>
    </section>
  </div>;
}

function PhrasesTab() {
  const { currentUser, isAdmin, toast } = useAdmin();
  const directories = useLiveQuery(() => db.recordPhraseDirectories.orderBy('sortOrder').toArray(), [], []) ?? [];
  const phrases = useLiveQuery(() => db.recordPhrases.orderBy('sortOrder').toArray(), [], []) ?? [];
  const [selectedDirId, setSelectedDirId] = useState('');
  const [collapsedFields, setCollapsedFields] = useState<RecordPhraseField[]>([]);
  const [dirModalOpen, setDirModalOpen] = useState(false);
  const [dirEditing, setDirEditing] = useState<RecordPhraseDirectory | null>(null);
  const [dirField, setDirField] = useState<RecordPhraseField>('chiefComplaint');
  const [dirName, setDirName] = useState('');
  const [dirSaving, setDirSaving] = useState(false);
  const [dirDeleteTarget, setDirDeleteTarget] = useState<RecordPhraseDirectory | null>(null);
  const [phraseDeleteTarget, setPhraseDeleteTarget] = useState<RecordPhrase | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [editing, setEditing] = useState<RecordPhrase | null>(null);
  const [creating, setCreating] = useState(false);
  // 新建目录到 live query 更新之间有一个渲染间隙，用 pending 标记避免选中项被回落覆盖。
  const pendingDirRef = useRef('');

  // 历史词条可能没有对应目录记录，进入页面时补齐目录，保证左侧树完整。
  useEffect(() => { void syncPhraseDirectories(); }, []);

  const groups = useMemo(() => (['all', ...RECORD_FIELD_KEYS] as RecordPhraseField[])
    .map((field) => ({
      field,
      label: field === 'all' ? '通用词条' : RECORD_FIELD_LABELS[field],
      items: directories.filter((item) => item.field === field),
    }))
    .filter((group) => group.items.length > 0), [directories]);

  const selectedDir = directories.find((item) => item.id === selectedDirId) ?? directories[0];

  useEffect(() => {
    if (!directories.length) { if (selectedDirId) setSelectedDirId(''); return; }
    if (directories.some((item) => item.id === selectedDirId)) { pendingDirRef.current = ''; return; }
    if (selectedDirId && pendingDirRef.current === selectedDirId) return;
    setSelectedDirId(directories[0].id);
  }, [directories, selectedDirId]);

  const rows = selectedDir
    ? phrases.filter((item) => item.field === selectedDir.field && item.category === selectedDir.name)
    : [];

  const toggleGroup = (field: RecordPhraseField) => {
    setCollapsedFields((before) => before.includes(field) ? before.filter((item) => item !== field) : [...before, field]);
  };

  const openNewDir = () => { setDirEditing(null); setDirField(selectedDir?.field ?? 'chiefComplaint'); setDirName(''); setDirModalOpen(true); };
  const openEditDir = (dir: RecordPhraseDirectory) => { setDirEditing(dir); setDirField(dir.field); setDirName(dir.name); setDirModalOpen(true); };

  const submitDir = async () => {
    if (!currentUser) return;
    if (!dirName.trim()) { toast('请填写目录名称', 'error'); return; }
    setDirSaving(true);
    try {
      const saved = await saveRecordPhraseDirectory({ id: dirEditing?.id, field: dirField, name: dirName }, currentUser.id);
      pendingDirRef.current = saved.id;
      setSelectedDirId(saved.id);
      toast(dirEditing ? '词条目录已更新' : '词条目录已新增');
      setDirModalOpen(false);
    } catch (error) { toast(error instanceof Error ? error.message : '保存失败', 'error'); }
    finally { setDirSaving(false); }
  };

  const confirmDeleteDir = async () => {
    if (!currentUser || !dirDeleteTarget) return;
    setDeleting(true);
    try {
      await deleteRecordPhraseDirectory(dirDeleteTarget.id, currentUser.id);
      toast(`已删除目录「${dirDeleteTarget.name}」`);
      setDirDeleteTarget(null);
      setSelectedDirId('');
    } catch (error) { toast(error instanceof Error ? error.message : '删除失败', 'error'); }
    finally { setDeleting(false); }
  };

  const confirmDeletePhrase = async () => {
    if (!currentUser || !phraseDeleteTarget) return;
    setDeleting(true);
    try {
      await deleteRecordPhrase(phraseDeleteTarget.id, currentUser.id);
      toast('词条已删除');
      setPhraseDeleteTarget(null);
    } catch (error) { toast(error instanceof Error ? error.message : '删除失败', 'error'); }
    finally { setDeleting(false); }
  };

  const toggle = async (item: RecordPhrase) => {
    if (!currentUser) return;
    try { await saveRecordPhrase({ ...item, active: !item.active }, currentUser.id); toast(item.active ? '词条已停用' : '词条已启用'); }
    catch (error) { toast(error instanceof Error ? error.message : '操作失败', 'error'); }
  };

  return <>
    {!isAdmin && <Notice tone="orange">当前角色仅可查看，修改词条与目录请切换为门诊管理员。</Notice>}
    <div className="record-phrase-layout">
      <Card className="record-dir-panel">
        <div className="record-dir-head">
          <Button size="sm" className="record-dir-add" icon={<Plus size={13} />} disabled={!isAdmin} onClick={openNewDir}>新增目录</Button>
        </div>
        <div className="record-dir-body">
          {groups.map((group) => <section key={group.field} className={`record-dir-group${collapsedFields.includes(group.field) ? ' collapsed' : ''}`}>
            <button type="button" className="record-dir-group-head" aria-expanded={!collapsedFields.includes(group.field)} onClick={() => toggleGroup(group.field)}>
              <ChevronDown size={13} className="record-dir-chev" />
              <span>{group.label}</span>
              <span className="record-dir-group-count">{group.items.length}</span>
            </button>
            {!collapsedFields.includes(group.field) && <div className="record-dir-list">
              {group.items.map((dir) => <div key={dir.id} className={`record-dir-row${selectedDir?.id === dir.id ? ' active' : ''}`}>
                <button type="button" className="record-dir-name" onClick={() => setSelectedDirId(dir.id)}>
                  <span className="record-cross-box" aria-hidden="true" />
                  <span className="record-dir-text">{dir.name}</span>
                </button>
                <div className="record-dir-actions">
                  <button type="button" title="编辑目录" disabled={!isAdmin} onClick={() => openEditDir(dir)}><Pencil size={12} /></button>
                  <button type="button" title="删除目录" disabled={!isAdmin} onClick={() => setDirDeleteTarget(dir)}><Trash2 size={12} /></button>
                </div>
              </div>)}
            </div>}
          </section>)}
          {!groups.length && <p className="record-dir-empty">还没有词条目录，点击上方“新增目录”创建。</p>}
        </div>
      </Card>
      <Card className="record-phrase-panel">
        <div className="record-phrase-panel-head">
          <Button size="sm" variant="primary" icon={<Plus size={13} />} disabled={!isAdmin || !selectedDir} onClick={() => setCreating(true)}>新增词条</Button>
        </div>
        <div className="record-phrase-body">
          {rows.map((item) => <div key={item.id} className={`record-phrase-item${item.active ? '' : ' off'}`}>
            <div className="record-phrase-main">
              <div className="record-phrase-inputrow">
                <span className="record-cross-box" aria-hidden="true" />
                <button type="button" className="record-phrase-text" disabled={!isAdmin} title="点击编辑词条" onClick={() => setEditing(item)}>{item.content}</button>
                <button type="button" className="record-phrase-plus" title="新增词条" disabled={!isAdmin} onClick={() => setCreating(true)}><Plus size={14} /></button>
              </div>
              <span className="record-phrase-count">{item.content.length} / 500</span>
            </div>
            <div className="record-phrase-side">
              <button type="button" className={`record-phrase-state${item.active ? '' : ' off'}`} disabled={!isAdmin} title={item.active ? '点击停用' : '点击启用'} onClick={() => void toggle(item)}>{item.active ? '启用' : '停用'}</button>
              <span className="record-phrase-divider" aria-hidden="true" />
              <button type="button" className="record-phrase-sbtn" disabled={!isAdmin} onClick={() => setEditing(item)}>编辑</button>
              <button type="button" className="record-phrase-sbtn" disabled={!isAdmin} onClick={() => setPhraseDeleteTarget(item)}>删除</button>
            </div>
          </div>)}
          {!rows.length && <p className="record-phrase-empty">{selectedDir ? '该目录下暂无词条，点击上方“新增词条”添加。' : '请先在左侧新建词条目录。'}</p>}
        </div>
      </Card>
    </div>

    <Modal open={dirModalOpen} onClose={() => !dirSaving && setDirModalOpen(false)} title={dirEditing ? '编辑词条目录' : '新增词条目录'} width={420}
      footer={<><Button onClick={() => setDirModalOpen(false)} disabled={dirSaving}>取消</Button><Button variant="primary" loading={dirSaving} onClick={() => void submitDir()}>保存</Button></>}>
      <div className="form-grid">
        <Field label="所属字段" required hint={dirEditing ? '目录所属字段创建后不可修改' : '决定该目录出现在哪个病历字段下'}>
          <select className="select" value={dirField} disabled={!!dirEditing} onChange={(event) => setDirField(event.target.value as RecordPhraseField)}>
            {RECORD_FIELD_KEYS.map((key) => <option key={key} value={key}>{RECORD_FIELD_LABELS[key]}</option>)}
            <option value="all">通用词条</option>
          </select>
        </Field>
        <Field label="目录名称" required hint="如：部位、症状、时间；与词条的“词条分类”一致">
          <input className="input" value={dirName} onChange={(event) => setDirName(event.target.value)} placeholder="如：部位" />
        </Field>
      </div>
    </Modal>
    <ConfirmDialog open={!!dirDeleteTarget} title="删除词条目录" danger confirmText="删除" loading={deleting} onConfirm={confirmDeleteDir} onClose={() => !deleting && setDirDeleteTarget(null)}>
      {dirDeleteTarget ? <>确定删除目录「<strong>{dirDeleteTarget.name}</strong>」吗？该目录下仍有词条时无法删除。</> : null}
    </ConfirmDialog>
    <ConfirmDialog open={!!phraseDeleteTarget} title="删除词条" danger confirmText="删除" loading={deleting} onConfirm={confirmDeletePhrase} onClose={() => !deleting && setPhraseDeleteTarget(null)}>
      {phraseDeleteTarget ? <>确定删除词条「<strong>{phraseDeleteTarget.content.slice(0, 20)}</strong>」吗？已写入的病历内容不受影响。</> : null}
    </ConfirmDialog>
    <PhraseModal open={creating || !!editing} phrase={editing} directory={selectedDir} onClose={() => { setCreating(false); setEditing(null); }} />
  </>;
}

function PhraseModal({ open, phrase, directory, onClose }: {
  open: boolean; phrase: RecordPhrase | null; directory?: RecordPhraseDirectory; onClose: () => void;
}) {
  const { currentUser, toast } = useAdmin();
  const [field, setField] = useState<RecordPhraseField>('all');
  const [category, setCategory] = useState('常用');
  const [content, setContent] = useState('');
  const [active, setActive] = useState(true);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    if (!open) return;
    setField(phrase?.field ?? directory?.field ?? 'chiefComplaint');
    setCategory(phrase?.category ?? directory?.name ?? '常用');
    setContent(phrase?.content ?? ''); setActive(phrase?.active ?? true); setError('');
  }, [open, phrase, directory]);
  const submit = async () => {
    if (!currentUser) return;
    setSaving(true); setError('');
    try {
      await saveRecordPhrase({ id: phrase?.id, field, category, content, active }, currentUser.id);
      toast(phrase ? '词条已更新' : '词条已新增'); onClose();
    } catch (saveError) { setError(saveError instanceof Error ? saveError.message : '保存失败'); }
    finally { setSaving(false); }
  };
  return <Modal open={open} onClose={onClose} title={phrase ? '编辑病历词条' : '新增病历词条'} width={580}
    footer={<><Button onClick={onClose}>取消</Button><Button variant="primary" loading={saving} onClick={() => void submit()}>保存词条</Button></>}>
    <div className="form-grid">
      <Field label="适用字段"><select className="select" value={field} onChange={(event) => setField(event.target.value as RecordPhraseField)}><option value="all">通用 / 全部字段</option>{RECORD_FIELD_KEYS.map((key) => <option key={key} value={key}>{RECORD_FIELD_LABELS[key]}</option>)}</select></Field>
      <Field label="词条分类" required hint="填写新目录名称时会自动创建该目录"><input className="input" value={category} onChange={(event) => setCategory(event.target.value)} placeholder="如：主诉、根管、术后叮嘱" /></Field>
      <Field label="词条内容" required className="span-2"><textarea className="textarea" rows={5} value={content} onChange={(event) => setContent(event.target.value)} placeholder="输入可重复使用的病历文本" /></Field>
      <Field label="状态"><label className="checkbox-line"><input type="checkbox" checked={active} onChange={(event) => setActive(event.target.checked)} />启用，可在就诊录入中选择</label></Field>
    </div>
    {error && <div style={{ marginTop: 12 }}><Notice tone="red">{error}</Notice></div>}
  </Modal>;
}
