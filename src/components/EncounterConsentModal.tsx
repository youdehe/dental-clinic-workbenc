import React, { useEffect, useMemo, useRef, useState } from 'react';
import { FileText, ImagePlus, Printer, Search, X } from 'lucide-react';
import type { ClinicalAsset, ConsentCategory, ConsentTemplate, EncounterConsent, Patient } from '@/domain/types';
import { addConsentAssets, recordConsentPrint, removeConsentAsset } from '@/services/encounterConsentService';
import { formatDate } from '@/services/id';
import { Modal, Button, useToast } from '@/components/ui';
import { WechatPickButton } from '@/components/WechatPickButton';
import { ConsentDocumentPreview } from './ConsentDocumentPreview';
import { useLiveQuery } from 'dexie-react-hooks';
import { db } from '@/data/db';
import { useSession } from '@/services/session';
import { importClinicalAsset, getAssetObjectUrl } from '@/services/assetService';

/** 用同一套正式文书模板生成独立打印页，不携带病历抽屉或按钮。 */
function printConsentTemplate(template: ConsentTemplate, clinicName: string, patient?: Patient) {
  const content = template.content.replaceAll('{{诊所名称}}', clinicName);
  const escape = (value: string) => value.replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char] ?? char));
  const paragraphs = content.split(/\r?\n/).map((line) => line.trim()).filter(Boolean)
    .map((line) => `<p>${escape(line)}</p>`).join('');
  const frame = document.createElement('iframe');
  frame.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0;';
  document.body.appendChild(frame);
  const doc = frame.contentDocument;
  if (!doc) { frame.remove(); return; }
  doc.open();
  doc.write(`<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>${escape(template.name)}</title>
  <style>
    @page { size: A4; margin: 18mm 16mm; }
    body{font-family:"Songti SC","SimSun","Microsoft YaHei",serif;color:#263b44;font-size:12pt;line-height:1.9;}
    h1{text-align:center;font-family:"Microsoft YaHei",sans-serif;font-size:20pt;margin:0 0 10px;}
    .meta{font-family:"Microsoft YaHei",sans-serif;font-size:10pt;color:#5d7079;border-bottom:1px solid #bcd8d2;padding-bottom:10px;margin-bottom:16px;}
    p{margin:7px 0;text-align:justify;white-space:pre-wrap;word-break:break-word;}
    .sign{display:flex;justify-content:space-between;gap:24px;margin-top:34px;font-family:"Microsoft YaHei",sans-serif;font-size:10.5pt;}
    .foot{margin-top:26px;color:#8a9aa0;font-size:9pt;text-align:center;font-family:"Microsoft YaHei",sans-serif;}
  </style></head><body>
  <h1>${escape(template.name)}</h1>
  <div class="meta">患者：${escape(patient?.name ?? '')}　病历号：${escape(patient?.chartNo ?? '')}　打印时间：${escape(formatDate(new Date().toISOString(), true))}</div>
  ${paragraphs}
  <div class="sign"><span>患者/监护人签名：________________</span><span>医师签名：________________</span></div>
  <div class="foot">${escape(clinicName)} · ${escape(template.name)} · v${escape(template.version)}</div>
  </body></html>`);
  doc.close();
  frame.contentWindow?.focus();
  frame.contentWindow?.print();
  window.setTimeout(() => frame.remove(), 1500);
}

export function EncounterConsentModal({
  open, onClose, encounterId, patient, clinicName, clinicalContext = '', consent,
}: {
  open: boolean;
  onClose: () => void;
  encounterId?: string;
  patient?: Patient;
  clinicName: string;
  /** 病历中的诊断/治疗文本，用于把本次最可能需要的同意书排在前面。 */
  clinicalContext?: string;
  /** 从病历底部打开已有记录时传入；新建时为空。 */
  consent?: EncounterConsent | null;
}) {
  const { currentUser } = useSession();
  const { toast } = useToast();
  const fileRef = useRef<HTMLInputElement>(null);
  const [templateId, setTemplateId] = useState('');
  const [keyword, setKeyword] = useState('');
  const [category, setCategory] = useState<'全部' | ConsentCategory>('全部');
  const [printing, setPrinting] = useState(false);
  const [uploading, setUploading] = useState(false);
  const templates = useLiveQuery(() => db.consentTemplates.filter((item) => item.active).toArray(), [], []) ?? [];
  useEffect(() => {
    if (!open) return;
    setKeyword('');
    setCategory('全部');
    setTemplateId('');
  }, [open, encounterId]);
  const orderedTemplates = useMemo(() => {
    const context = clinicalContext.toLowerCase();
    // 治疗关键词 → 同意书分类；只做排序推荐，不自动选中打印，最终由医生确认。
    const categoryKeywords: Record<string, string[]> = {
      根管: ['根管', '牙髓'], 拔牙: ['拔牙', '拔除', '阻生'], 种植: ['种植', '植入'],
      正畸: ['正畸', '矫治', '托槽'], 牙周: ['牙周', '洁治', '刮治'],
      修复: ['冠', '桥', '义齿', '贴面', '嵌体', '修复'], 美白: ['美白'],
      儿童治疗: ['乳牙', '儿童'], 口腔手术: ['手术', '囊肿', '切开'], 麻醉: ['麻醉', '局麻'],
    };
    const score = (item: ConsentTemplate) => {
      let value = Number(!!item.categoryDefault) * 6;
      const keywords = categoryKeywords[item.category] ?? [];
      if (keywords.some((word) => context.includes(word))) value += 30;
      const nameWords = item.name.replace(/知情同意书|治疗|术/g, '');
      if (nameWords.length >= 2 && context.includes(nameWords.toLowerCase())) value += 18;
      return value;
    };
    return [...templates].sort((a, b) => (
      (score(b) - score(a))
      || a.category.localeCompare(b.category, 'zh-Hans-CN')
      || a.name.localeCompare(b.name, 'zh-Hans-CN')
    ));
  }, [templates, clinicalContext]);
  const recommendedCategories = useMemo(() => {
    const context = clinicalContext.toLowerCase();
    const map: Record<string, string[]> = {
      根管: ['根管', '牙髓'], 拔牙: ['拔牙', '拔除', '阻生'], 种植: ['种植', '植入'],
      正畸: ['正畸', '矫治', '托槽'], 牙周: ['牙周', '洁治', '刮治'],
      修复: ['义齿', '贴面', '嵌体', '修复', '全冠', '固定桥'], 美白: ['美白'],
      儿童治疗: ['乳牙', '儿童'], 口腔手术: ['手术', '囊肿', '切开'], 麻醉: ['麻醉', '局麻'],
    };
    return new Set(Object.entries(map).filter(([, words]) => words.some((word) => context.includes(word))).map(([name]) => name));
  }, [clinicalContext]);
  const activeConsents = useLiveQuery(
    () => encounterId ? db.encounterConsents.where('encounterId').equals(encounterId).reverse().sortBy('printedAt') : [],
    [encounterId], [],
  ) ?? [];
  const selected = orderedTemplates.find((item) => item.id === templateId)
    ?? orderedTemplates.find((item) => item.categoryDefault)
    ?? orderedTemplates[0];
  const categories = useMemo(
    () => [...new Set(orderedTemplates.map((item) => item.category))],
    [orderedTemplates],
  );
  const filteredTemplates = useMemo(() => {
    const query = keyword.trim().toLowerCase();
    return orderedTemplates.filter((item) => {
      if (category !== '全部' && item.category !== category) return false;
      if (!query) return true;
      return `${item.name} ${item.category} ${item.content}`.toLowerCase().includes(query);
    });
  }, [orderedTemplates, keyword, category]);

  // 切换分类/搜索后若当前选中项已不在结果中，自动选中筛选结果的第一份。
  useEffect(() => {
    if (consent || !filteredTemplates.length) return;
    if (!filteredTemplates.some((item) => item.id === selected?.id)) {
      setTemplateId(filteredTemplates[0].id);
    }
  }, [filteredTemplates, selected?.id, consent]);

  const currentAssets = useLiveQuery(async () => {
    const ids = consent?.assetIds ?? [];
    if (!ids.length) return [];
    const assets = await Promise.all(ids.map((id) => db.assets.get(id)));
    return assets.filter((item): item is ClinicalAsset => !!item && !item.deletedAt);
  }, [consent?.id, consent?.assetIds.join('|')], []) ?? [];
  const assetUrls = useMemo(() => new Map<string, string>(), []);
  const [, setUrlVersion] = useState(0);
  React.useEffect(() => {
    let alive = true;
    void Promise.all(currentAssets.map(async (asset) => {
      const url = await getAssetObjectUrl(asset);
      if (url) assetUrls.set(asset.id, url);
    })).then(() => { if (alive) setUrlVersion((v) => v + 1); });
    return () => { alive = false; };
  }, [currentAssets, assetUrls]);

  const printSelected = async () => {
    if (!selected || !encounterId || !currentUser) return;
    setPrinting(true);
    try {
      // 先留存本次打印的模板快照，再调起系统打印；打印后关闭窗口回到病历。
      await recordConsentPrint({ encounterId, templateId: selected.id, actorId: currentUser.id });
      printConsentTemplate(selected, clinicName, patient);
      toast(`已打印 ${selected.name}，可继续上传签署后的照片`);
      onClose();
    } catch (error) {
      toast(error instanceof Error ? error.message : '知情同意书打印失败', 'error');
    } finally {
      setPrinting(false);
    }
  };

  /** 双击列表直接打印该份文书，省去再点“确认打印”。 */
  const printTemplate = async (template: ConsentTemplate) => {
    if (!encounterId || !currentUser) return;
    setTemplateId(template.id);
    setPrinting(true);
    try {
      await recordConsentPrint({ encounterId, templateId: template.id, actorId: currentUser.id });
      printConsentTemplate(template, clinicName, patient);
      toast(`已打印 ${template.name}，可继续上传签署后的照片`);
      onClose();
    } catch (error) {
      toast(error instanceof Error ? error.message : '知情同意书打印失败', 'error');
    } finally {
      setPrinting(false);
    }
  };

  const uploadSignedPhotos = async (files: FileList | File[] | null) => {
    if (!files?.length || !consent || !encounterId || !patient || !currentUser) return;
    setUploading(true);
    try {
      const ids: string[] = [];
      for (const file of Array.from(files)) {
        const asset = await importClinicalAsset({
          file, patientId: patient.id, encounterId,
          category: 'CONSENT_SIGNED',
          title: `${consent.templateName}-签署照片`,
          recordField: `encounterConsent#${consent.id}`,
          examinedAt: new Date().toISOString().slice(0, 10),
        }, currentUser.id);
        ids.push(asset.id);
        // 每张导入成功后立即关联，避免批量中途失败时前面的照片未挂到同意书。
        await addConsentAssets(consent.id, [asset.id], currentUser.id);
      }
      toast(`已上传并关联 ${ids.length} 张签署同意书照片`);
      if (fileRef.current) fileRef.current.value = '';
    } catch (error) {
      toast(error instanceof Error ? error.message : '签署照片上传失败', 'error');
    } finally {
      setUploading(false);
    }
  };

  const removePhoto = async (assetId: string) => {
    if (!consent || !currentUser) return;
    await removeConsentAsset(consent.id, assetId, currentUser.id);
    toast('已解除照片关联，影像资料仍保留在患者档案中');
  };

  return <Modal
    open={open}
    onClose={onClose}
    width={1080}
    title={consent ? consent.templateName : '添加知情同意书'}
    description={consent
      ? `打印于 ${formatDate(consent.printedAt, true)}；可上传患者签署后的纸质同意书照片。`
      : `当前患者：${patient?.name ?? '未选择'}${patient?.chartNo ? ` · ${patient.chartNo}` : ''}。可按名称、治疗项目或正文关键词搜索。`}
    className="encounter-consent-modal"
    footer={<>
      <Button onClick={onClose}>关闭</Button>
      {!consent && <Button
        variant="primary"
        icon={<Printer size={14} />}
        loading={printing}
        disabled={!selected || !encounterId || !filteredTemplates.some((item) => item.id === selected.id)}
        onClick={() => selected && void printSelected()}
      >确认打印{selected && !filteredTemplates.some((item) => item.id === selected.id) ? '（请先选择筛选结果）' : ''}</Button>}
    </>}
  >
    {consent ? <div className="encounter-consent-signed">
      <div className="encounter-consent-upload-head">
        <strong>签署照片</strong>
        <Button size="sm" variant="secondary" icon={<ImagePlus size={13} />} loading={uploading} onClick={() => fileRef.current?.click()}>
          {uploading ? '上传中…' : '拍照 / 上传照片'}
        </Button>
        <WechatPickButton disabled={uploading} onPick={uploadSignedPhotos} />
        <input ref={fileRef} type="file" accept="image/*" multiple hidden onChange={(event) => void uploadSignedPhotos(event.target.files)} />
      </div>
      {currentAssets.length ? <div className="encounter-consent-photos">
        {currentAssets.map((asset) => <figure key={asset.id}>
          {assetUrls.get(asset.id) ? <img src={assetUrls.get(asset.id)} alt={asset.fileName} /> : <div className="encounter-consent-photo-placeholder"><FileText size={24} /></div>}
          <button type="button" aria-label="解除关联" title="解除关联（不删除影像）" onClick={() => void removePhoto(asset.id)}><X size={12} /></button>
        </figure>)}
      </div> : <button type="button" className="encounter-consent-upload-empty" onClick={() => fileRef.current?.click()}>
        <ImagePlus size={26} /><span>暂无签署照片，点击拍照或上传</span>
      </button>}
      <details className="encounter-consent-snapshot">
        <summary>查看本次打印的模板正文快照（v{consent.templateVersion}）</summary>
        <pre>{consent.contentSnapshot.replaceAll('{{诊所名称}}', clinicName)}</pre>
      </details>
    </div> : <>
      <div className="encounter-consent-finder">
        <div className="encounter-consent-search">
          <Search size={15} />
          <input
            className="input"
            value={keyword}
            autoFocus
            placeholder="搜索同意书名称、治疗项目或正文，如：拔牙、根管、种植"
            onChange={(event) => setKeyword(event.target.value)}
          />
          {keyword && <button type="button" aria-label="清空搜索" onClick={() => setKeyword('')}><X size={13} /></button>}
        </div>
        <div className="encounter-consent-categories">
          <button type="button" className={category === '全部' ? 'active' : ''} onClick={() => setCategory('全部')}>全部</button>
          {categories.map((item) => <button
            type="button"
            key={item}
            className={category === item ? 'active' : ''}
            onClick={() => setCategory(item)}
          >{item}</button>)}
        </div>
      </div>
      {activeConsents.length > 0 && <div className="encounter-consent-history">
        <span>本次病历已打印：</span>
        {activeConsents.map((item) => <em key={item.id}>{item.templateName} · {formatDate(item.printedAt)}</em>)}
      </div>}
      {orderedTemplates.length ? <div className="encounter-consent-browser">
        <div className="encounter-consent-list" role="listbox" aria-label="知情同意书模板">
          <div className="encounter-consent-list-head">
            <span>{category === '全部' ? '全部同意书' : category}</span>
            <em>{filteredTemplates.length} 份</em>
          </div>
          {filteredTemplates.length ? filteredTemplates.map((template) => <button
            type="button"
            role="option"
            aria-selected={selected?.id === template.id}
            key={template.id}
            className={`encounter-consent-option${selected?.id === template.id ? ' active' : ''}`}
            onClick={() => setTemplateId(template.id)}
            onDoubleClick={() => void printTemplate(template)}
          >
            <span className="encounter-consent-option-category">{template.category}</span>
            <strong>{template.name}</strong>
            <small>v{template.version}{recommendedCategories.has(template.category) ? ' · 本次相关推荐' : template.categoryDefault ? ' · 分类默认' : ''}{template.reviewStatus === 'DRAFT' ? ' · OCR待复核' : ''}</small>
          </button>) : <div className="encounter-consent-no-result">没有匹配的同意书，可换个关键词或分类。</div>}
        </div>
        <div className="encounter-consent-preview">
          {selected ? <ConsentDocumentPreview template={selected} clinicName={clinicName} mode="formatted" />
            : <div className="empty-state"><div className="empty-title">请选择左侧同意书</div></div>}
        </div>
      </div> : <div className="empty-state"><div className="empty-title">暂无已启用的知情同意书模板</div><div className="empty-description">请先在“设置 → 知情同意书”中启用或导入模板。</div></div>}
    </>}
  </Modal>;
}
