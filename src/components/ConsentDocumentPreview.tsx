import React, { useMemo } from 'react';
import { Activity, FileWarning, PenLine, UserRound } from 'lucide-react';
import type { ConsentTemplate } from '@/domain/types';
import { parseConsentDocument } from '@/services/consentDocumentPresentation';

/** 正式文书阅读视图：仅改变展示结构，原始 OCR 文本仍可切换核对。 */
export function ConsentDocumentPreview({
  template,
  clinicName,
  mode,
}: {
  template: ConsentTemplate;
  clinicName: string;
  mode: 'formatted' | 'raw';
}) {
  const content = template.content.replaceAll('{{诊所名称}}', clinicName);
  const model = useMemo(() => parseConsentDocument(content, {
    title: template.name,
    isOcr: template.recognitionMethod === 'OCR',
  }), [content, template.name, template.recognitionMethod]);

  return <article className="consent-paper">
    <header className="consent-paper-head">
      <div className="consent-paper-brand">
        <span className="consent-paper-logo"><Activity size={25} strokeWidth={1.8} /></span>
        <div><strong>{clinicName}</strong><small>CLINIC · CONSENT FORM</small></div>
      </div>
      <div className="consent-paper-meta"><span>模板编号</span><b>{template.defaultKey ? template.defaultKey.slice(-2).toUpperCase() : '—'}</b></div>
    </header>
    <div className="consent-paper-title-block">
      <span>知情同意书 / INFORMED CONSENT</span>
      <h1>{template.name.replace(/知情同意书$/, '')}<em>知情同意书</em></h1>
      <div className="consent-paper-rule"><i /></div>
    </div>

    {mode === 'raw' ? <pre className="consent-paper-raw">{content}</pre> : <>
      {model.fields.length > 0 && <section className="consent-paper-patient" aria-label="患者基本信息">
        <div className="consent-paper-section-label"><UserRound size={13} />患者信息</div>
        <div className="consent-paper-fields">
          {model.fields.map((field) => <div key={field.label} className={`consent-paper-field ${field.label === '诊断' ? 'wide' : ''}`}>
            <span>{field.label}</span><b>{field.value || '　'}</b><i />
          </div>)}
        </div>
      </section>}

      {template.reviewStatus === 'DRAFT' && <div className="consent-paper-watermark"><FileWarning size={15} />OCR 待复核草稿 · 不作为已审定签署文本</div>}

      <section className="consent-paper-body">
        {model.blocks.map((block, index) => {
          if (block.type === 'heading') return <h2 key={`${block.text}-${index}`}>{block.text}</h2>;
          if (block.type === 'clause') return <div className="consent-paper-clause" key={`${block.number}-${index}`}><span>{block.number}</span><p>{block.text}</p></div>;
          return <p className="consent-paper-paragraph" key={`paragraph-${index}`}>{block.text}</p>;
        })}
      </section>

      {model.signatures.length > 0 && <section className="consent-paper-signatures">
        <div className="consent-paper-section-label"><PenLine size={13} />签署确认</div>
        <div className="consent-signature-grid">
          {model.signatures.map((line, index) => <div key={`${line}-${index}`}>{line}</div>)}
        </div>
        <p className="consent-paper-note">本页仅为文本模板预览，不代表患者已签署，也不生成电子签名或时间戳存证。</p>
      </section>}
    </>}

    <footer className="consent-paper-footer">
      <span>{clinicName} · 知情同意书模板</span>
      <span>v{template.version}{template.sourcePages?.length ? ` · 来源 P${template.sourcePages.join('、')}` : ''}</span>
    </footer>
  </article>;
}
