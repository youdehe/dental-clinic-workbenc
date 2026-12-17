import React, { useEffect, useMemo, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  Activity, Check, CheckCircle2, ChevronRight, CircleDot, FileCheck2,
  FileText, LayoutList, PencilLine, Plus, Search, ShieldCheck, Star, Upload,
} from 'lucide-react';
import { CLINIC_ID, db } from '@/data/db';
import type { ConsentCategory, ConsentTemplate } from '@/domain/types';
import {
  batchUpdateConsentStatus, CONSENT_CATEGORIES, saveConsentTemplate, setConsentCategoryDefault,
  type ConsentBatchStatusAction,
} from '@/services/recordSettingsService';
import { useSession } from '@/services/session';
import { Button, ConfirmDialog, EmptyState, Field, Modal, Notice, useToast } from '@/components/ui';
import { ConsentTemplateImportModal } from './ConsentTemplateImportModal';
import { ConsentDocumentPreview } from './ConsentDocumentPreview';

type StatusFilter = 'all' | 'draft' | 'active' | 'reviewed';

/** 知情同意书模板工作台：分类目录 + 正式文书预览 + 复核 / 对比导入。 */
export function ConsentTemplatePanel() {
  const { currentUser, can } = useSession();
  const isAdmin = can('action.recordSettingsManage');
  const { toast } = useToast();
  const items = useLiveQuery(() => db.consentTemplates.toArray(), [], []) ?? [];
  const clinic = useLiveQuery(() => db.clinics.get(CLINIC_ID), []);
  const [selectedId, setSelectedId] = useState('');
  const [keyword, setKeyword] = useState('');
  const [category, setCategory] = useState<'all' | ConsentCategory>('all');
  const [status, setStatus] = useState<StatusFilter>('all');
  const [previewMode, setPreviewMode] = useState<'formatted' | 'raw'>('formatted');
  const [editing, setEditing] = useState<ConsentTemplate | null>(null);
  const [creating, setCreating] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [reviewing, setReviewing] = useState<ConsentTemplate | null>(null);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [batchAction, setBatchAction] = useState<ConsentBatchStatusAction | null>(null);
  const [batchAcknowledged, setBatchAcknowledged] = useState(false);
  const [saving, setSaving] = useState(false);

  // 筛选变化后清空选择，避免把已隐藏的模板混入下一次批量操作。
  useEffect(() => { setSelectedIds(new Set()); }, [category, status, keyword]);

  const counts = useMemo(() => ({
    total: items.length,
    draft: items.filter((item) => item.reviewStatus === 'DRAFT').length,
    active: items.filter((item) => item.active).length,
    reviewed: items.filter((item) => item.reviewStatus === 'REVIEWED').length,
  }), [items]);

  const filtered = useMemo(() => items.filter((item) => {
    const matchCategory = category === 'all' || item.category === category;
    const matchKeyword = !keyword.trim() || item.name.toLowerCase().includes(keyword.trim().toLowerCase());
    const matchStatus = status === 'all'
      || (status === 'draft' && item.reviewStatus === 'DRAFT')
      || (status === 'active' && item.active)
      || (status === 'reviewed' && item.reviewStatus === 'REVIEWED');
    return matchCategory && matchKeyword && matchStatus;
  }).sort((a, b) => {
    if (!!a.categoryDefault !== !!b.categoryDefault) return a.categoryDefault ? -1 : 1;
    if ((a.reviewStatus === 'DRAFT') !== (b.reviewStatus === 'DRAFT')) return a.reviewStatus === 'DRAFT' ? -1 : 1;
    return a.name.localeCompare(b.name, 'zh-CN');
  }), [items, category, keyword, status]);

  const filtersActive = category !== 'all' || status !== 'all' || !!keyword.trim();
  const selected = filtered.find((item) => item.id === selectedId)
    ?? filtered[0]
    ?? (!filtersActive ? items.find((item) => item.id === selectedId) ?? items[0] : undefined);
  const clinicName = clinic?.shortName || clinic?.name || '本门诊';
  const selectedItems = items.filter((item) => selectedIds.has(item.id));
  const selectedHasDraft = selectedItems.some((item) => item.reviewStatus === 'DRAFT');
  const allFilteredSelected = filtered.length > 0 && filtered.every((item) => selectedIds.has(item.id));
  const categoryCounts = useMemo(() => new Map(CONSENT_CATEGORIES.map((name) => [name, items.filter((item) => item.category === name).length])), [items]);

  const toggle = async (item: ConsentTemplate) => {
    if (!currentUser) return;
    if (!item.active && item.reviewStatus === 'DRAFT') { setReviewing(item); return; }
    try {
      await saveConsentTemplate({ ...item, active: !item.active }, currentUser.id);
      toast(item.active ? '同意书已停用' : '同意书已启用');
    } catch (error) { toast(error instanceof Error ? error.message : '操作失败', 'error'); }
  };

  const confirmReview = async () => {
    if (!currentUser || !reviewing) return;
    setSaving(true);
    try {
      await saveConsentTemplate({ ...reviewing, reviewStatus: 'REVIEWED', active: true }, currentUser.id);
      toast('已完成门诊内部复核并启用；法律文本仍建议由法律顾问审核');
      setReviewing(null);
    } catch (error) { toast(error instanceof Error ? error.message : '复核失败', 'error'); }
    finally { setSaving(false); }
  };

  const setDefault = async (item: ConsentTemplate) => {
    if (!currentUser) return;
    try {
      await setConsentCategoryDefault(item.id, !item.categoryDefault, currentUser.id);
      toast(item.categoryDefault
        ? '已取消分类默认'
        : `已设为「${item.category}」默认同意书，该分类其他模板的默认标记已自动取消`);
    } catch (error) { toast(error instanceof Error ? error.message : '设置失败', 'error'); }
  };

  const toggleSelection = (id: string) => {
    setSelectedIds((before) => {
      const next = new Set(before);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  };

  const toggleAllFiltered = () => {
    setSelectedIds((before) => {
      const next = new Set(before);
      if (allFilteredSelected) filtered.forEach((item) => next.delete(item.id));
      else filtered.forEach((item) => next.add(item.id));
      return next;
    });
  };

  const openBatch = (action: ConsentBatchStatusAction) => {
    setBatchAcknowledged(false);
    setBatchAction(action);
  };

  const executeBatch = async () => {
    if (!currentUser || !batchAction || !selectedItems.length) return;
    if (batchAction === 'REVIEW_ENABLE' && !batchAcknowledged) return;
    setSaving(true);
    try {
      const result = await batchUpdateConsentStatus(selectedItems.map((item) => item.id), batchAction, currentUser.id);
      toast(`已完成 ${result.changed} 份同意书的${batchAction === 'REVIEW_ENABLE' ? '复核并启用' : batchAction === 'ENABLE' ? '启用' : '停用'}，并逐份记录审计日志`);
      setBatchAction(null);
      setSelectedIds(new Set());
    } catch (error) { toast(error instanceof Error ? error.message : '批量操作失败', 'error'); }
    finally { setSaving(false); }
  };

  const selectCategory = (value: 'all' | ConsentCategory) => {
    setCategory(value);
    setSelectedId('');
  };

  return <div className="consent-workbench">
    <section className="consent-overview" aria-label="同意书模板概览">
      <div className="consent-overview-intro">
        <span className="consent-overview-icon"><ShieldCheck size={21} /></span>
        <div><strong>知情同意书库</strong><span>统一维护项目告知文本、版本与复核状态</span></div>
      </div>
      <div className="consent-stats">
        <button className={status === 'all' ? 'active' : ''} onClick={() => setStatus('all')}><b>{counts.total}</b><span>全部模板</span></button>
        <button className={status === 'draft' ? 'active warning' : 'warning'} onClick={() => setStatus('draft')}><b>{counts.draft}</b><span>待复核</span></button>
        <button className={status === 'reviewed' ? 'active' : ''} onClick={() => setStatus('reviewed')}><b>{counts.reviewed}</b><span>已复核</span></button>
        <button className={status === 'active' ? 'active success' : 'success'} onClick={() => setStatus('active')}><b>{counts.active}</b><span>已启用</span></button>
      </div>
      <div className="consent-overview-actions">
        <Button variant="secondary" icon={<Upload size={14} />} disabled={!isAdmin} onClick={() => setImportOpen(true)}>导入 / 对比</Button>
        <Button variant="primary" icon={<Plus size={14} />} disabled={!isAdmin} onClick={() => setCreating(true)}>新建模板</Button>
      </div>
    </section>

    <div className="consent-safety-line"><ShieldCheck size={13} /><span>仅管理文本模板，不提供电子签名或时间戳存证；OCR 内容须对照原件复核，正式使用前请完成门诊及法律审核。</span></div>

    <div className="consent-category-strip" role="tablist" aria-label="同意书分类">
      <button className={category === 'all' ? 'active' : ''} onClick={() => selectCategory('all')}><LayoutList size={13} />全部 <em>{items.length}</em></button>
      {CONSENT_CATEGORIES.filter((name) => categoryCounts.get(name)).map((name) => <button key={name} className={category === name ? 'active' : ''} onClick={() => selectCategory(name)}>{name}<em>{categoryCounts.get(name)}</em></button>)}
    </div>

    <div className="consent-workspace-grid">
      <aside className="consent-library">
        <div className="consent-library-tools">
          <label className="consent-search"><Search size={14} /><input value={keyword} onChange={(event) => setKeyword(event.target.value)} placeholder="搜索项目或模板名称" aria-label="搜索同意书" />{keyword && <button onClick={() => setKeyword('')} aria-label="清空搜索">×</button>}</label>
          <select value={status} onChange={(event) => setStatus(event.target.value as StatusFilter)} aria-label="按状态筛选">
            <option value="all">全部状态</option><option value="draft">待复核</option><option value="reviewed">已复核</option><option value="active">已启用</option>
          </select>
        </div>
        <div className="consent-library-heading">
          {isAdmin ? <label><input type="checkbox" checked={allFilteredSelected} onChange={toggleAllFiltered} disabled={!filtered.length} />{category === 'all' ? '全部项目' : category}</label> : <span>{category === 'all' ? '全部项目' : category}</span>}
          <em>{filtered.length} 份</em>
        </div>
        {selectedItems.length > 0 && <div className="consent-batch-bar">
          <div><strong>已选 {selectedItems.length} 份</strong><button onClick={() => setSelectedIds(new Set())}>清空</button></div>
          <div>
            <Button size="sm" variant="primary" disabled={!isAdmin} onClick={() => openBatch('REVIEW_ENABLE')}>复核并启用</Button>
            <Button size="sm" variant="secondary" disabled={!isAdmin || selectedHasDraft} title={selectedHasDraft ? '包含待复核草稿，请使用“复核并启用”' : '仅启用已复核模板'} onClick={() => openBatch('ENABLE')}>启用</Button>
            <Button size="sm" variant="ghost" disabled={!isAdmin} onClick={() => openBatch('DISABLE')}>停用</Button>
          </div>
        </div>}
        <div className="consent-library-list">
          {filtered.map((item) => {
            const active = selected?.id === item.id;
            return <div key={item.id} className={`consent-template-item ${active ? 'active' : ''}`}>
              {isAdmin && <label className="consent-item-check" title={`选择${item.name}`}><input type="checkbox" checked={selectedIds.has(item.id)} onChange={() => toggleSelection(item.id)} aria-label={`选择${item.name}`} /></label>}
              <button type="button" className="consent-template-open" onClick={() => { setSelectedId(item.id); setPreviewMode('formatted'); }}>
                <span className={`consent-item-icon ${item.reviewStatus === 'DRAFT' ? 'draft' : ''}`}><FileText size={17} /></span>
                <span className="consent-item-main">
                  <span className="consent-item-title">{item.name}{item.categoryDefault && <Star size={11} fill="currentColor" />}</span>
                  <span className="consent-item-meta">{item.category}<i />v{item.version}{item.sourcePages?.length ? <><i />P{item.sourcePages.join(',')}</> : null}</span>
                  <span className={`consent-item-status ${item.reviewStatus === 'DRAFT' ? 'draft' : 'reviewed'}`}>{item.reviewStatus === 'DRAFT' ? <CircleDot size={10} /> : <Check size={10} />}{item.reviewStatus === 'DRAFT' ? '待复核' : '已复核'}</span>
                </span>
                <span className={`consent-item-state ${item.active ? 'on' : ''}`}>{item.active ? '启用' : '停用'}</span>
                <ChevronRight className="consent-item-chevron" size={14} />
              </button>
            </div>;
          })}
          {!filtered.length && <EmptyState compact title="没有匹配的模板" description="试试其他分类、关键词或状态。" />}
        </div>
        <div className="consent-library-foot"><FileCheck2 size={13} />模板修改只影响后续引用，不改写病历或已签署文件。</div>
      </aside>

      <section className="consent-document-workspace">
        {selected ? <>
          <header className="consent-document-toolbar">
            <div className="consent-document-heading">
              <div className="consent-document-kicker"><span>{selected.category}</span><span>{selected.categoryDefault ? '分类默认' : '项目模板'}</span></div>
              <h2>{selected.name}</h2>
              <div className="consent-document-subline"><span>v{selected.version}</span><span className={`consent-status-pill ${selected.reviewStatus === 'DRAFT' ? 'draft' : 'reviewed'}`}>{selected.reviewStatus === 'DRAFT' ? '待门诊复核' : '已内部复核'}</span><span className={`consent-status-pill ${selected.active ? 'active' : 'inactive'}`}>{selected.active ? '当前启用' : '已停用'}</span></div>
            </div>
            <div className="consent-document-actions">
              <Button size="sm" variant="secondary" icon={<PencilLine size={13} />} disabled={!isAdmin} onClick={() => setEditing(selected)}>编辑正文</Button>
              <Button size="sm" variant={selected.reviewStatus === 'DRAFT' ? 'primary' : 'ghost'} icon={<CheckCircle2 size={13} />} disabled={!isAdmin} onClick={() => setReviewing(selected)}>{selected.reviewStatus === 'DRAFT' ? '复核并启用' : '复核确认'}</Button>
              <button className={`consent-more-default ${selected.categoryDefault ? 'active' : ''}`} disabled={!isAdmin} title={selected.categoryDefault ? '取消分类默认' : '设为分类默认'} onClick={() => void setDefault(selected)}><Star size={15} fill={selected.categoryDefault ? 'currentColor' : 'none'} /></button>
              <Button size="sm" variant="link" disabled={!isAdmin} onClick={() => void toggle(selected)}>{selected.active ? '停用' : '启用'}</Button>
            </div>
          </header>

          <div className="consent-document-context">
            <div><span>来源文件</span><b title={selected.sourceFileName}>{selected.sourceFileName || '手工新建 / 外部导入'}</b>{selected.sourcePages?.length ? <em>第 {selected.sourcePages.join('、')} 页</em> : null}</div>
            <div className="consent-view-switch"><button className={previewMode === 'formatted' ? 'active' : ''} onClick={() => setPreviewMode('formatted')}>排版阅读</button><button className={previewMode === 'raw' ? 'active' : ''} onClick={() => setPreviewMode('raw')}>原文校对</button></div>
          </div>

          {selected.reviewStatus === 'DRAFT' && <div className="consent-draft-banner">
            <span className="consent-draft-icon"><FileCheck2 size={16} /></span>
            <div><strong>这是一份待核对的识别草稿</strong><p>请对照原 PDF 检查医学数字、费用、免责条款和签字栏；复核前不会作为启用模板使用。</p></div>
            {selected.sourcePages?.length ? <button onClick={() => setPreviewMode('raw')}>查看识别原文</button> : null}
          </div>}

          <div className="consent-paper-scroll">
            <ConsentDocumentPreview template={selected} clinicName={clinicName} mode={previewMode} />
          </div>
        </> : <EmptyState title="选择或新建一份同意书" description="从左侧选择模板后查看正式文书排版；也可导入外部 PDF、Word 或表格。" />}
      </section>
    </div>

    <ConsentModal open={creating || !!editing} consent={editing} clinicName={clinicName} onClose={() => { setCreating(false); setEditing(null); }} />
    <ConsentTemplateImportModal open={importOpen} onClose={() => setImportOpen(false)} existing={items} />
    <Modal
      open={!!batchAction}
      onClose={() => { if (!saving) setBatchAction(null); }}
      title={batchAction === 'REVIEW_ENABLE' ? '批量复核并启用' : batchAction === 'ENABLE' ? '批量启用同意书' : '批量停用同意书'}
      description={`已选择 ${selectedItems.length} 份模板，本操作不会修改任何正文。`}
      width={560}
      footer={<>
        <Button onClick={() => setBatchAction(null)} disabled={saving}>取消</Button>
        <Button variant={batchAction === 'DISABLE' ? 'danger' : 'primary'} loading={saving}
          disabled={batchAction === 'REVIEW_ENABLE' && !batchAcknowledged} onClick={() => void executeBatch()}>
          {batchAction === 'REVIEW_ENABLE' ? '确认复核并启用' : batchAction === 'ENABLE' ? '确认启用' : '确认停用'}
        </Button>
      </>}
    >
      <div className="consent-batch-dialog">
        <div className="consent-batch-names">{selectedItems.map((item) => <div key={item.id}><FileText size={13} /><span>{item.name}</span><em>{item.reviewStatus === 'DRAFT' ? '待复核' : '已复核'} · {item.active ? '启用' : '停用'}</em></div>)}</div>
        {batchAction === 'REVIEW_ENABLE' ? <>
          <Notice tone="orange">批量操作只确认门诊内部复核与启用状态，不代表法律审核，也不生成患者签名或时间戳存证。</Notice>
          <label className="consent-batch-ack"><input type="checkbox" checked={batchAcknowledged} onChange={(event) => setBatchAcknowledged(event.target.checked)} />我已逐份对照原件或最新修订内容，核对正文、医学数字、费用、替代方案及签字栏，确认可启用。</label>
        </> : batchAction === 'ENABLE' ? <Notice tone="blue">仅已复核模板可以批量启用；待复核草稿会被拦截。</Notice>
          : <Notice tone="orange">停用后，这些模板不再作为可用同意书引用；历史病历和已签署文件不受影响。</Notice>}
      </div>
    </Modal>
    <ConfirmDialog open={!!reviewing} title="确认已完成同意书内部复核？" confirmText="确认复核并启用" loading={saving}
      onClose={() => { if (!saving) setReviewing(null); }} onConfirm={confirmReview}>
      <p>请对照原始文件逐项核对正文、医学数字、费用与免责条款、替代方案及签字栏。OCR 可能存在错字或漏行。</p>
      <p>此操作仅表示门诊内部已完成文本核对，不代表法律顾问审核，也不生成患者签署或时间戳存证。</p>
    </ConfirmDialog>
  </div>;
}

function ConsentModal({ open, consent, clinicName, onClose }: { open: boolean; consent: ConsentTemplate | null; clinicName: string; onClose: () => void }) {
  const { currentUser } = useSession();
  const { toast } = useToast();
  const [name, setName] = useState('');
  const [category, setCategory] = useState<ConsentCategory>('治疗通用');
  const [version, setVersion] = useState('1.0');
  const [content, setContent] = useState('');
  const [active, setActive] = useState(true);
  const [categoryDefault, setCategoryDefault] = useState(false);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    if (!open) return;
    setName(consent?.name ?? ''); setCategory(consent?.category ?? '治疗通用');
    setVersion(consent?.version ?? '1.0'); setContent(consent?.content ?? '');
    setActive(consent?.active ?? true); setCategoryDefault(consent?.categoryDefault ?? false); setError('');
  }, [open, consent]);

  const applyDefault = async () => {
    const candidates = await db.consentTemplates.filter((item) => item.category === category).toArray();
    const fallback = candidates.find((item) => item.categoryDefault === true);
    if (!fallback) { toast('该分类暂无默认文本，请先在模板预览中设为分类默认'); return; }
    if (content.trim() && !window.confirm('引用分类默认正文会替换当前编辑内容，是否继续？')) return;
    setName((before) => before || fallback.name);
    setContent(fallback.content);
    toast('已引用分类默认正文，请按本次治疗项目核对修改');
  };

  const submit = async () => {
    if (!currentUser) return;
    setSaving(true); setError('');
    try {
      await saveConsentTemplate({
        id: consent?.id, name, category, version, content, active, categoryDefault,
        sourcePages: consent?.sourcePages, sourceFileName: consent?.sourceFileName,
        recognitionMethod: consent?.recognitionMethod ?? 'MANUAL',
        reviewStatus: consent?.reviewStatus ?? 'REVIEWED', brandCleaned: consent?.brandCleaned ?? false,
      }, currentUser.id);
      toast(consent ? '同意书模板已更新' : '同意书模板已新增'); onClose();
    } catch (saveError) { setError(saveError instanceof Error ? saveError.message : '保存失败'); }
    finally { setSaving(false); }
  };

  return <Modal open={open} onClose={onClose} title={consent ? '编辑同意书文本' : '新增同意书文本'} width={760}
    footer={<><Button onClick={onClose}>取消</Button><Button variant="primary" loading={saving} onClick={() => void submit()}>保存文本</Button></>}>
    <div className="consent-editor-clinic"><Activity size={16} /><span>{clinicName}</span><small>正文的 {'{{诊所名称}}'} 会自动替换为当前诊所名称。</small></div>
    <div className="form-grid">
      <Field label="同意书名称" required><input className="input" value={name} onChange={(event) => setName(event.target.value)} placeholder="如：根管治疗知情同意书" /></Field>
      <Field label="分类"><select className="select" value={category} onChange={(event) => setCategory(event.target.value as ConsentCategory)}>{CONSENT_CATEGORIES.map((item) => <option key={item}>{item}</option>)}</select></Field>
      <Field label="版本号" required><input className="input" value={version} onChange={(event) => setVersion(event.target.value)} placeholder="如：1.0 / 2026-12" /></Field>
      <Field label="状态"><label className="checkbox-line"><input type="checkbox" checked={active} onChange={(event) => setActive(event.target.checked)} />启用此文本模板</label></Field>
      <div className="span-2 consent-default-reference"><Button size="sm" variant="secondary" onClick={() => void applyDefault()}>引用当前分类默认正文</Button><label className="checkbox-line"><input type="checkbox" checked={categoryDefault} onChange={(event) => setCategoryDefault(event.target.checked)} />设为该分类的默认同意书</label></div>
      <Field label="正文" required className="span-2"><textarea className="textarea consent-content-input" rows={16} value={content} onChange={(event) => setContent(event.target.value)} placeholder="输入告知事项、风险、替代方案、术后注意事项及患者签字栏等文本。" /></Field>
    </div>
    {error && <div style={{ marginTop: 12 }}><Notice tone="red">{error}</Notice></div>}
  </Modal>;
}
