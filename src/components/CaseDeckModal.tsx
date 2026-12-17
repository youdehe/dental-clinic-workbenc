import { useEffect, useMemo, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  ArrowLeft, CheckCircle2, FileDown, Images, LoaderCircle, Presentation, Search, Sparkles, UsersRound,
} from 'lucide-react';
import { CLINIC_ID, db } from '@/data/db';
import { ASSET_CATEGORY } from '@/domain/labels';
import type { ClinicalAsset } from '@/domain/types';
import { AssetThumb } from '@/components/AssetThumb';
import { Badge, Button, Modal, Notice, useToast } from '@/components/ui';
import { useSession } from '@/services/session';
import { downloadBlob, formatDate, todayLocal } from '@/services/id';
import { loadCasePresentation, recordCaseExport, type CasePresentationData } from '@/services/casePresentationService';
import {
  CASE_DECK_TOPICS, buildCaseDeck, caseDeckFileName, findCaseDeckCandidates, findCaseDeckTopic, setDeckAnonymize,
  type CaseDeckCandidate, type CaseDeckModel, type CaseDeckSlide,
} from '@/services/caseDeckService';
import { exportCaseDeckPptx } from '@/services/caseDeckPptx';

interface CaseDeckModalProps {
  open: boolean;
  onClose: () => void;
  initialPatientId?: string;
  canExport: boolean;
  onExported?: () => void;
}

function imageAssets(assets: ClinicalAsset[]): ClinicalAsset[] {
  return assets.filter((asset) => !asset.deletedAt && asset.mimeType.startsWith('image/'))
    .sort((a, b) => a.examinedAt.localeCompare(b.examinedAt));
}

function DeckSlidePreview({ deck, slide, assets }: { deck: CaseDeckModel; slide: CaseDeckSlide; assets: ClinicalAsset[] }) {
  const assetById = useMemo(() => new Map(assets.map((asset) => [asset.id, asset])), [assets]);
  const images = slide.assetIds.map((id) => assetById.get(id)).filter((asset): asset is ClinicalAsset => !!asset);
  const blocks = slide.blocks.filter((block) => block.text.trim());
  return <div className="case-deck-preview">
    <div className="case-deck-preview-canvas">
      <span className="case-deck-preview-band" />
      <div className="case-deck-preview-head"><span>{deck.topicLabel}病例展示</span><span>{deck.organization}</span></div>
      <h4>{slide.kind === 'cover' ? deck.title : slide.title}</h4>
      <i className="case-deck-preview-rule" />
      {slide.kind === 'cover' ? <div className="case-deck-preview-cover">
        <strong>{slide.subtitle}</strong>
        <p>{slide.blocks[0]?.text}</p>
        <small>{deck.presenter}｜{deck.presentationDate}</small>
      </div> : <>
        {slide.subtitle && <p className="case-deck-preview-sub">{slide.subtitle}</p>}
        {!!slide.stats?.length && <div className="case-deck-preview-stats">
          {slide.stats.map((stat) => <div key={stat.label}><strong>{stat.value}<i>{stat.unit}</i></strong><span>{stat.label}</span></div>)}
        </div>}
        {slide.kind === 'comparison' ? <div className="case-deck-preview-compare">
          {[0, 1].map((index) => <div key={index}>
            <em>{index === 0 ? 'A · 术前 / 对照' : 'B · 术后 / 复查'}</em>
            {images[index] ? <AssetThumb asset={images[index]} /> : <span className="case-deck-preview-empty">暂无影像</span>}
            <small>{slide.blocks[index]?.text}</small>
          </div>)}
        </div> : slide.kind === 'images' ? <div className="case-deck-preview-grid">
          {images.length ? images.slice(0, 4).map((asset) => <div key={asset.id}><AssetThumb asset={asset} /><small>{formatDate(asset.examinedAt)}</small></div>)
            : <span className="case-deck-preview-empty">{slide.emptyHint || '暂无可嵌入影像'}</span>}
        </div> : slide.table ? <div className="case-deck-preview-table">
          <div className="head">{slide.table.headers.map((header) => <span key={header}>{header}</span>)}</div>
          {slide.table.rows.slice(0, 4).map((row, index) => <div key={index}>{row.map((cell, cellIndex) => <span key={cellIndex}>{cell}</span>)}</div>)}
          {slide.table.rows.length > 4 && <em>其余 {slide.table.rows.length - 4} 行在 PPT 中展示</em>}
        </div> : <div className="case-deck-preview-blocks">
          {blocks.length ? blocks.map((block) => <div key={block.label}>
            {block.label && <strong>{block.label}</strong>}
            <p>{block.text}</p>
          </div>) : <span className="case-deck-preview-empty">{slide.emptyHint || '本页暂无内容'}</span>}
        </div>}
      </>}
      <div className="case-deck-preview-foot">仅供临床病例讨论 · 空白表示尚未登记</div>
    </div>
    <p className="case-deck-preview-tip">预览为版式示意，导出的 PPT 可在 PowerPoint / WPS 中直接修改文字与图片。</p>
  </div>;
}

export function CaseDeckModal({ open, onClose, initialPatientId, canExport, onExported }: CaseDeckModalProps) {
  const { currentUser, can } = useSession();
  const { toast } = useToast();
  const clinic = useLiveQuery(() => db.clinics.get(CLINIC_ID), []);
  const access = useMemo(() => ({
    encounters: can('module.encounters'),
    assets: can('module.imaging'),
    followUps: can('module.followUps'),
    labOrders: can('module.lab'),
  }), [can]);
  const [step, setStep] = useState<'pick' | 'compose'>('pick');
  const [topicId, setTopicId] = useState('general');
  const [keyword, setKeyword] = useState('');
  const [candidates, setCandidates] = useState<CaseDeckCandidate[]>([]);
  const [candidateLoading, setCandidateLoading] = useState(false);
  const [pickedId, setPickedId] = useState('');
  const [data, setData] = useState<CasePresentationData>();
  const [deck, setDeck] = useState<CaseDeckModel>();
  const [activeSlideId, setActiveSlideId] = useState('cover');
  const [loadingCase, setLoadingCase] = useState(false);
  const [exporting, setExporting] = useState(false);

  useEffect(() => {
    if (!open) return;
    setStep('pick');
    setKeyword('');
    setPickedId(initialPatientId ?? '');
    setData(undefined);
    setDeck(undefined);
    setActiveSlideId('cover');
  }, [open, initialPatientId]);

  useEffect(() => {
    if (!open || step !== 'pick') return;
    let alive = true;
    setCandidateLoading(true);
    void findCaseDeckCandidates({ topicId, keyword, access })
      .then((rows) => { if (alive) setCandidates(rows); })
      .catch((error: unknown) => { if (alive) toast(error instanceof Error ? error.message : '检索病例失败', 'error'); })
      .finally(() => { if (alive) setCandidateLoading(false); });
    return () => { alive = false; };
  }, [open, step, topicId, keyword, access, toast]);

  const startCompose = async (patientId: string) => {
    if (!patientId) return;
    setLoadingCase(true);
    try {
      const result = await loadCasePresentation(patientId, access);
      if (!result) throw new Error('病例不存在、已合并或不可用');
      const topic = findCaseDeckTopic(topicId);
      const model = buildCaseDeck(result, {
        topicId,
        title: `${topic.label}病例展示`,
        presenter: currentUser?.name,
        organization: clinic?.shortName || clinic?.name || '本门诊',
        anonymize: true,
      });
      setData(result);
      setDeck(model);
      setActiveSlideId(model.slides[0]?.id ?? 'cover');
      setStep('compose');
    } catch (error) {
      toast(error instanceof Error ? error.message : '读取病例失败', 'error');
    } finally {
      setLoadingCase(false);
    }
  };

  const renameDeck = (title: string) => setDeck((previous) => previous ? {
    ...previous,
    title,
    slides: previous.slides.map((slide) => slide.kind === 'cover' ? { ...slide, title } : slide),
  } : previous);

  const updateDeck = (patch: Partial<CaseDeckModel>) => setDeck((previous) => previous ? { ...previous, ...patch } : previous);

  const updateSlide = (id: string, patch: Partial<CaseDeckSlide>) => setDeck((previous) => previous ? {
    ...previous,
    slides: previous.slides.map((slide) => slide.id === id ? { ...slide, ...patch } : slide),
  } : previous);

  const updateBlock = (id: string, index: number, text: string) => setDeck((previous) => previous ? {
    ...previous,
    slides: previous.slides.map((slide) => slide.id === id
      ? { ...slide, blocks: slide.blocks.map((block, blockIndex) => blockIndex === index ? { ...block, text } : block) }
      : slide),
  } : previous);

  const changeCompareAsset = (side: 0 | 1, assetId: string) => setDeck((previous) => {
    if (!previous || !data) return previous;
    const images = imageAssets(data.assets);
    const asset = images.find((item) => item.id === assetId);
    return {
      ...previous,
      slides: previous.slides.map((slide) => {
        if (slide.kind !== 'comparison') return slide;
        const ids = [slide.assetIds[0] ?? '', slide.assetIds[1] ?? ''];
        ids[side] = assetId;
        const ready = !!ids[0] && !!ids[1] && ids[0] !== ids[1];
        return {
          ...slide,
          assetIds: ids.filter(Boolean),
          blocks: slide.blocks.map((block, index) => index === side
            ? { ...block, text: asset ? `${formatDate(asset.examinedAt)}｜${asset.title}` : '未选择影像' }
            : block),
          enabled: ready,
        };
      }),
    };
  });

  const toggleAnonymize = (anonymize: boolean) => {
    if (!deck || !data) return;
    setDeck(setDeckAnonymize(deck, data.patient, anonymize));
  };

  const handleExport = async () => {
    if (!deck || !data || !currentUser || !canExport) return;
    setExporting(true);
    try {
      const { blob, fileName } = await exportCaseDeckPptx({
        deck,
        assets: data.assets,
        fileName: caseDeckFileName(deck, data.patient),
      });
      downloadBlob(blob, fileName);
      await recordCaseExport(data.patient.id, currentUser.id, 'PPT');
      toast('演讲 PPT 已导出，可在 PowerPoint / WPS 中继续调整内容', 'success', 5000);
      onExported?.();
      onClose();
    } catch (error) {
      toast(error instanceof Error ? error.message : '导出 PPT 失败', 'error', 8000);
    } finally {
      setExporting(false);
    }
  };

  const activeSlide = deck?.slides.find((slide) => slide.id === activeSlideId) ?? deck?.slides[0];
  const images = data ? imageAssets(data.assets) : [];
  const enabledCount = deck?.slides.filter((slide) => slide.enabled).length ?? 0;

  const footer = step === 'pick'
    ? <>
      <Button onClick={onClose}>取消</Button>
      <Button variant="primary" icon={<Sparkles size={15} />} loading={loadingCase} disabled={!pickedId} onClick={() => void startCompose(pickedId)}>生成演示大纲</Button>
    </>
    : <>
      <Button icon={<ArrowLeft size={15} />} onClick={() => setStep('pick')}>返回选题</Button>
      <Button variant="primary" icon={<FileDown size={15} />} loading={exporting} disabled={!canExport || !enabledCount} onClick={() => void handleExport()}>
        导出 PPT（{enabledCount} 页）
      </Button>
    </>;

  return <Modal
    open={open}
    onClose={onClose}
    width={1180}
    className="case-deck-modal"
    title={<span className="case-deck-title"><Presentation size={18} />病例演讲 PPT</span>}
    description={step === 'pick'
      ? '先按诊疗主题找出可展示的病例，再生成可直接修改的演讲 PPT。'
      : '调整封面信息与每页文字，勾选需要保留的页面后导出。'}
    footer={footer}
  >
    {step === 'pick' ? <div className="case-deck-pick">
      <div className="case-deck-topics">
        {CASE_DECK_TOPICS.map((topic) => <button
          key={topic.id}
          type="button"
          className={topicId === topic.id ? 'active' : ''}
          onClick={() => setTopicId(topic.id)}
        >
          <strong>{topic.label}</strong>
          <em>{topic.description}</em>
        </button>)}
      </div>
      <div className="case-deck-pick-toolbar">
        <div className="case-deck-search"><Search size={15} /><input value={keyword} onChange={(event) => setKeyword(event.target.value)} placeholder="按姓名 / 病历号 / 手机号 / 标签筛选" aria-label="筛选候选病例" /></div>
        <span>{candidateLoading ? '正在检索…' : `${candidates.length} 位候选患者`}</span>
      </div>
      {!access.encounters && <Notice tone="orange">当前权限不包含就诊记录，主题匹配只能依据患者标签，建议先在权限设置中开启“就诊记录”。</Notice>}
      <div className="case-deck-candidates">
        {candidateLoading && !candidates.length && <div className="case-deck-candidate-empty"><LoaderCircle size={20} className="spin" />正在匹配病历中的诊治记录…</div>}
        {!candidateLoading && !candidates.length && <div className="case-deck-candidate-empty"><UsersRound size={22} />没有匹配该主题的病例，可换一个主题或清空筛选词。</div>}
        {candidates.map((row) => <button
          key={row.patient.id}
          type="button"
          className={`case-deck-candidate${pickedId === row.patient.id ? ' active' : ''}`}
          onClick={() => setPickedId(row.patient.id)}
        >
          <span className="case-deck-candidate-avatar">{row.patient.name.slice(-1)}</span>
          <span className="case-deck-candidate-main">
            <strong>{row.patient.name}<small>{row.patient.chartNo}</small></strong>
            <em>{row.lastVisitAt ? `最近就诊 ${formatDate(row.lastVisitAt)}` : '暂无就诊记录'}｜就诊 {row.visitCount} 次｜病历 {row.recordCount} 次｜影像 {row.assetCount} 份</em>
            {!!row.matchKeywords.length && <span>{row.matchKeywords.slice(0, 4).map((item) => <i key={item}>{item}</i>)}</span>}
            {!row.matchKeywords.length && !!row.samples.length && <span>{row.samples.map((item) => <i key={item}>{item}</i>)}</span>}
          </span>
          {row.matchScore > 0 && <Badge tone="green">命中 {row.matchScore}</Badge>}
          {pickedId === row.patient.id && <CheckCircle2 size={16} className="case-deck-candidate-check" />}
        </button>)}
      </div>
      <Notice tone="gray">只匹配本机已登记的诊断、处置、病历正文与影像分类；主题词未登记时不会凭空生成病例内容。</Notice>
    </div> : deck && data && activeSlide ? <div className="case-deck-compose">
      <div className="case-deck-meta">
        <label><span>讲者</span><input value={deck.presenter} onChange={(event) => updateDeck({ presenter: event.target.value })} /></label>
        <label><span>机构</span><input value={deck.organization} onChange={(event) => updateDeck({ organization: event.target.value })} /></label>
        <label><span>日期</span><input type="date" value={deck.presentationDate} onChange={(event) => updateDeck({ presentationDate: event.target.value || todayLocal() })} /></label>
        <label className="case-deck-check"><input type="checkbox" checked={deck.anonymize} onChange={(event) => toggleAnonymize(event.target.checked)} />隐去患者姓名</label>
      </div>
      {!canExport && <Notice tone="orange">当前角色没有病例导出权限，可先编辑大纲，授权后再导出。</Notice>}
      {!!deck.warnings.length && <Notice tone="orange">{deck.warnings.join(' ')}</Notice>}
      <div className="case-deck-layout">
        <aside className="case-deck-slide-list">
          {deck.slides.map((slide, index) => <div
            key={slide.id}
            role="button"
            tabIndex={0}
            className={`case-deck-slide-item${slide.id === activeSlide.id ? ' active' : ''}${slide.enabled ? '' : ' disabled'}`}
            onClick={() => setActiveSlideId(slide.id)}
            onKeyDown={(event) => {
              if (event.key !== 'Enter' && event.key !== ' ') return;
              event.preventDefault();
              setActiveSlideId(slide.id);
            }}
          >
            <input
              type="checkbox"
              checked={slide.enabled}
              aria-label={`是否导出${slide.title}`}
              onChange={(event) => { event.stopPropagation(); updateSlide(slide.id, { enabled: event.target.checked }); }}
              onClick={(event) => event.stopPropagation()}
            />
            <span className="case-deck-slide-index">{index + 1}</span>
            <span className="case-deck-slide-name">{slide.kind === 'cover' ? deck.title : slide.title}</span>
          </div>)}
        </aside>
        <section className="case-deck-editor">
          <DeckSlidePreview deck={deck} slide={activeSlide} assets={data.assets} />
          <div className="case-deck-fields">
            {activeSlide.kind === 'cover'
              ? <label><span>封面标题</span><input value={deck.title} onChange={(event) => renameDeck(event.target.value)} /></label>
              : <label><span>页面标题</span><input value={activeSlide.title} onChange={(event) => updateSlide(activeSlide.id, { title: event.target.value })} /></label>}
            {activeSlide.kind === 'comparison' && <div className="case-deck-compare-selects">
              <label><span>A · 术前 / 对照</span><select value={activeSlide.assetIds[0] ?? ''} onChange={(event) => changeCompareAsset(0, event.target.value)}>
                <option value="">未选择</option>
                {images.map((asset) => <option key={asset.id} value={asset.id}>{formatDate(asset.examinedAt)} · {ASSET_CATEGORY[asset.category]?.label ?? '影像'} · {asset.title}</option>)}
              </select></label>
              <label><span>B · 术后 / 复查</span><select value={activeSlide.assetIds[1] ?? ''} onChange={(event) => changeCompareAsset(1, event.target.value)}>
                <option value="">未选择</option>
                {images.map((asset) => <option key={asset.id} value={asset.id}>{formatDate(asset.examinedAt)} · {ASSET_CATEGORY[asset.category]?.label ?? '影像'} · {asset.title}</option>)}
              </select></label>
            </div>}
            {activeSlide.blocks.map((block, index) => <label key={`${activeSlide.id}-${index}`}>
              <span>{block.label || `正文 ${index + 1}`}</span>
              <textarea rows={block.text.length > 120 ? 5 : 3} value={block.text} onChange={(event) => updateBlock(activeSlide.id, index, event.target.value)} />
            </label>)}
            {activeSlide.kind === 'timeline' && <Notice tone="gray">表格内容按就诊记录自动生成，可在导出的 PPT 中直接增删行与调整措辞。</Notice>}
            {activeSlide.kind === 'images' && <Notice tone="gray">影像页自动选用最近的 {Math.min(4, images.length)} 张图片影像；CBCT、口扫等文件请保留在门诊系统内查看。</Notice>}
            {activeSlide.emptyHint && <Notice tone="gray">{activeSlide.emptyHint}</Notice>}
          </div>
        </section>
      </div>
    </div> : <div className="case-deck-candidate-empty"><Images size={22} />正在准备病例资料…</div>}
  </Modal>;
}
