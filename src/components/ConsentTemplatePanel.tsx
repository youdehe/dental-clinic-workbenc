import React, { useEffect, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { FileCheck2, Plus } from 'lucide-react';
import { db } from '@/data/db';
import type { ConsentCategory, ConsentTemplate } from '@/domain/types';
import { CONSENT_CATEGORIES, saveConsentTemplate } from '@/services/recordSettingsService';
import { useSession } from '@/services/session';
import { Badge, Button, Card, EmptyState, Field, Modal, Notice, useToast } from '@/components/ui';

/** 知情同意书模板面板：列表 + 预览 + 新增 / 编辑 / 启停；病历设置页与「设置 → 知情同意书」共用。 */
export function ConsentTemplatePanel() {
  const { currentUser, isAdmin } = useSession();
  const { toast } = useToast();
  const items = useLiveQuery(() => db.consentTemplates.toArray(), [], []) ?? [];
  const [selectedId, setSelectedId] = useState<string>('');
  const [editing, setEditing] = useState<ConsentTemplate | null>(null);
  const [creating, setCreating] = useState(false);
  const selected = items.find((item) => item.id === selectedId) ?? items[0];

  const toggle = async (item: ConsentTemplate) => {
    if (!currentUser) return;
    try { await saveConsentTemplate({ ...item, active: !item.active }, currentUser.id); toast(item.active ? '同意书已停用' : '同意书已启用'); }
    catch (error) { toast(error instanceof Error ? error.message : '操作失败', 'error'); }
  };

  return <>
    <Notice tone="orange">这里仅维护同意书文本模板，不提供患者电子签名、签署时间戳或法律存证。正式使用前应由门诊负责人及法律顾问审核；模板存在不代表患者已签署。</Notice>
    <div className="consent-layout">
      <Card className="consent-list-card">
        <div className="card-header"><div className="card-title">同意书模板</div><Button size="sm" variant="primary" icon={<Plus size={13} />} disabled={!isAdmin} onClick={() => setCreating(true)}>新增</Button></div>
        <div className="consent-list">{items.map((item) => <button key={item.id} className={selected?.id === item.id ? 'active' : ''} onClick={() => setSelectedId(item.id)}><FileCheck2 size={16} /><span><strong>{item.name}</strong><small>{item.category} · v{item.version}</small></span><Badge tone={item.active ? 'green' : 'gray'}>{item.active ? '启用' : '停用'}</Badge></button>)}</div>
        {!items.length && <EmptyState compact title="暂无同意书模板" description="可先建立通用治疗告知文本。" />}
      </Card>
      <Card className="consent-preview-card">
        {selected ? <>
          <div className="card-header"><div><div className="card-title">{selected.name}</div><span className="card-extra">{selected.category} · 版本 {selected.version} · {selected.active ? '启用' : '停用'}</span></div><div><Button size="sm" variant="ghost" disabled={!isAdmin} onClick={() => setEditing(selected)}>编辑</Button><Button size="sm" variant="link" disabled={!isAdmin} onClick={() => void toggle(selected)}>{selected.active ? '停用' : '启用'}</Button></div></div>
          <div className="consent-document"><pre>{selected.content}</pre></div>
        </> : <EmptyState title="选择或新增一份同意书" description="预览仅用于内部校对，不生成签署完成的法律文件。" />}
      </Card>
    </div>
    <ConsentModal open={creating || !!editing} consent={editing} onClose={() => { setCreating(false); setEditing(null); }} />
  </>;
}

function ConsentModal({ open, consent, onClose }: { open: boolean; consent: ConsentTemplate | null; onClose: () => void }) {
  const { currentUser } = useSession();
  const { toast } = useToast();
  const [name, setName] = useState('');
  const [category, setCategory] = useState<ConsentCategory>('治疗通用');
  const [version, setVersion] = useState('1.0');
  const [content, setContent] = useState('');
  const [active, setActive] = useState(true);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    if (!open) return;
    setName(consent?.name ?? ''); setCategory(consent?.category ?? '治疗通用');
    setVersion(consent?.version ?? '1.0'); setContent(consent?.content ?? '');
    setActive(consent?.active ?? true); setError('');
  }, [open, consent]);
  const submit = async () => {
    if (!currentUser) return;
    setSaving(true); setError('');
    try {
      await saveConsentTemplate({ id: consent?.id, name, category, version, content, active }, currentUser.id);
      toast(consent ? '同意书模板已更新' : '同意书模板已新增'); onClose();
    } catch (saveError) { setError(saveError instanceof Error ? saveError.message : '保存失败'); }
    finally { setSaving(false); }
  };
  return <Modal open={open} onClose={onClose} title={consent ? '编辑同意书文本' : '新增同意书文本'} width={760}
    footer={<><Button onClick={onClose}>取消</Button><Button variant="primary" loading={saving} onClick={() => void submit()}>保存文本</Button></>}>
    <div className="form-grid">
      <Field label="同意书名称" required><input className="input" value={name} onChange={(event) => setName(event.target.value)} placeholder="如：根管治疗知情同意书" /></Field>
      <Field label="分类"><select className="select" value={category} onChange={(event) => setCategory(event.target.value as ConsentCategory)}>{CONSENT_CATEGORIES.map((item) => <option key={item}>{item}</option>)}</select></Field>
      <Field label="版本号" required><input className="input" value={version} onChange={(event) => setVersion(event.target.value)} placeholder="如：1.0 / 2026-12" /></Field>
      <Field label="状态"><label className="checkbox-line"><input type="checkbox" checked={active} onChange={(event) => setActive(event.target.checked)} />启用此文本模板</label></Field>
      <Field label="正文" required className="span-2"><textarea className="textarea consent-content-input" rows={16} value={content} onChange={(event) => setContent(event.target.value)} placeholder="输入告知事项、风险、替代方案、术后注意事项及患者签字栏等文本。此处仅为模板，需门诊审核后使用。" /></Field>
    </div>
    {error && <div style={{ marginTop: 12 }}><Notice tone="red">{error}</Notice></div>}
  </Modal>;
}
