import { useMemo, useRef, useState } from 'react';
import {
  AlertTriangle, ArrowRight, CheckCircle2, Download, FileCheck2, FileText,
  GitCompareArrows, ScanText, Trash2, UploadCloud, XCircle,
} from 'lucide-react';
import type { ConsentCategory, ConsentTemplate } from '@/domain/types';
import { CONSENT_CATEGORIES } from '@/services/recordSettingsService';
import {
  compareConsentRows, downloadConsentImportSample, executeConsentImport,
  parseConsentImportFiles, summarizeConsentImport,
  type ConsentComparisonRow, type ConsentImportAction, type ParsedConsentRow,
} from '@/services/consentTemplateImportService';
import { useSession } from '@/services/session';
import { recognizeConsentPdf, groupOcrConsentPages, type ConsentOcrProgress } from '@/services/consentOcrService';
import { Modal } from './ui';

type Step = 'upload' | 'compare' | 'done';

const STATUS_LABELS: Record<ConsentComparisonRow['status'], string> = {
  new: '新模板', identical: '完全一致', different: '内容有差异', invalid: '待处理',
};

/** 知情同意书导入向导：本机解析、逐份校对、同版本对比，确认后才事务写入。 */
export function ConsentTemplateImportModal({
  open, onClose, existing,
}: {
  open: boolean;
  onClose: () => void;
  existing: ConsentTemplate[];
}) {
  const { currentUser } = useSession();
  const fileRef = useRef<HTMLInputElement>(null);
  const readingRef = useRef(false);
  const batchSequence = useRef(0);
  const [step, setStep] = useState<Step>('upload');
  const [fileName, setFileName] = useState('');
  const [rows, setRows] = useState<ConsentComparisonRow[]>([]);
  const [expandedKey, setExpandedKey] = useState('');
  const [filter, setFilter] = useState<'all' | 'different' | 'new' | 'invalid'>('all');
  const [loading, setLoading] = useState(false);
  const [ocrFile, setOcrFile] = useState<File | null>(null);
  const [ocrProgress, setOcrProgress] = useState<ConsentOcrProgress | null>(null);
  const [ocrRunning, setOcrRunning] = useState(false);
  const [importing, setImporting] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState<{ created: number; updated: number; skipped: number } | null>(null);

  const summary = useMemo(() => summarizeConsentImport(rows), [rows]);
  const visibleRows = rows.filter((row) => filter === 'all'
    || (filter === 'different' && row.status === 'different')
    || (filter === 'new' && row.status === 'new')
    || (filter === 'invalid' && row.status === 'invalid'));

  const reset = () => {
    setStep('upload'); setRows([]); setFileName(''); setError(''); setResult(null);
    setExpandedKey(''); setFilter('all'); setOcrFile(null); setOcrProgress(null); setOcrRunning(false);
  };

  const close = () => {
    if (importing || ocrRunning) return;
    reset();
    onClose();
  };

  const recompare = (parsed: ParsedConsentRow[], previous: ConsentComparisonRow[]) => {
    const next = compareConsentRows(parsed, existing);
    return next.map((row) => {
      const old = previous.find((item) => item.key === row.key);
      let action = old?.action ?? row.action;
      if (row.status === 'invalid') action = 'skip';
      else if (old?.status === 'invalid') action = row.status === 'new' ? 'create' : 'skip';
      else if (old && old.existingId !== row.existingId) {
        // 编辑名称/版本后命中了另一份模板，不能沿用“新增/覆盖”写向旧目标。
        action = row.status === 'new' ? 'create' : 'skip';
      } else if (row.status === 'new' && action === 'overwrite') action = 'create';
      return { ...row, action };
    });
  };

  const readFiles = async (files: FileList | File[] | null) => {
    if (!files?.length || readingRef.current) return;
    readingRef.current = true;
    setLoading(true); setError('');
    try {
      const parsed = await parseConsentImportFiles([...files]);
      const firstPdf = [...files].find((file) => /\.pdf$/i.test(file.name));
      if (firstPdf) setOcrFile(firstPdf);
      const batch = ++batchSequence.current;
      const added = parsed.rows.map((row) => ({ ...row, key: `batch-${batch}-${row.key}` }));
      setRows((before) => recompare([...before, ...added], before));
      setFileName((before) => before ? `${before} + ${parsed.fileName}` : parsed.fileName);
      setStep('compare');
      setExpandedKey((before) => before || parsed.rows.find((row) => row.errors.length)?.key || parsed.rows[0]?.key || '');
    } catch (parseError) {
      setError(parseError instanceof Error ? parseError.message : '文件解析失败');
    } finally {
      readingRef.current = false;
      setLoading(false);
      if (fileRef.current) fileRef.current.value = '';
    }
  };

  const runOcr = async () => {
    if (!ocrFile || ocrRunning) return;
    setOcrRunning(true); setError(''); setOcrProgress({ stage: 'render', page: 0, total: 0, percent: 0 });
    try {
      const pages = await recognizeConsentPdf(ocrFile, setOcrProgress);
      const documents = groupOcrConsentPages(pages);
      if (!documents.length) throw new Error('OCR 未识别到文字，请改用更清晰的扫描件或手工粘贴正文。');
      const batch = ++batchSequence.current;
      const added: ParsedConsentRow[] = documents.map((doc, index) => ({
        key: `batch-${batch}-ocr-${index + 1}`,
        sourceName: `${ocrFile.name} / OCR 第 ${doc.sourcePages.join('、')} 页`,
        rowNumber: doc.sourcePages[0],
        name: doc.name,
        category: doc.category,
        version: '1.0',
        content: doc.content,
        active: false,
        sourcePages: doc.sourcePages,
        recognitionMethod: 'OCR',
        reviewStatus: 'DRAFT',
        needsReview: true,
        brandCleaned: doc.brandNotes.length > 0,
        brandNotes: doc.brandNotes,
        errors: [],
        reviewed: false,
      }));
      setRows((before) => recompare([...before, ...added], before));
      setFileName((before) => before ? `${before} + ${ocrFile.name}（OCR）` : `${ocrFile.name}（OCR）`);
      setStep('compare');
      setFilter('invalid');
      setExpandedKey(added[0]?.key ?? '');
    } catch (ocrError) {
      setError(ocrError instanceof Error ? ocrError.message : 'OCR 识别失败');
    } finally {
      setOcrRunning(false);
      setOcrProgress(null);
    }
  };

  const updateRow = (key: string, patch: Partial<Pick<ConsentComparisonRow, 'name' | 'category' | 'version' | 'content' | 'active' | 'action' | 'reviewed'>>) => {
    setRows((before) => {
      if ('action' in patch && Object.keys(patch).length === 1) {
        return before.map((row) => row.key === key ? { ...row, ...patch } : row);
      }
      const parsed = before.map((row) => row.key === key ? {
        ...row,
        ...patch,
        // 无法解析的文件允许用户直接粘贴正文修复；名称等其他修改不掩盖原文件错误。
        sourceError: patch.content === undefined ? row.sourceError : undefined,
      } : row);
      return recompare(parsed, before);
    });
  };

  const removeRow = (key: string) => {
    setRows((before) => before.filter((row) => row.key !== key));
    if (expandedKey === key) setExpandedKey('');
  };

  const mergeWithPrevious = (key: string) => {
    setRows((before) => {
      const index = before.findIndex((row) => row.key === key);
      if (index <= 0) return before;
      const current = before[index];
      const previous = before[index - 1];
      const merged: ParsedConsentRow = {
        ...previous,
        name: previous.name,
        content: `${previous.content.trim()}\n\n${current.content.trim()}`,
        sourcePages: [...(previous.sourcePages ?? []), ...(current.sourcePages ?? [])],
        sourceName: `${previous.sourceName} + ${current.sourceName}`,
        needsReview: true,
        reviewed: false,
        brandNotes: [...new Set([...(previous.brandNotes ?? []), ...(current.brandNotes ?? [])])],
      };
      const parsed = before.filter((row) => row.key !== key).map((row) => row.key === previous.key ? merged : row);
      return recompare(parsed, before);
    });
  };

  const setAllAction = (status: ConsentComparisonRow['status'], action: ConsentImportAction) => {
    setRows((before) => before.map((row) => row.status === status ? { ...row, action } : row));
  };

  const confirmImport = async () => {
    if (!currentUser) return;
    if (summary.invalid > 0) {
      setError(`还有 ${summary.invalid} 行需要处理。请修正或移除错误行后再确认导入。`);
      return;
    }
    setImporting(true); setError('');
    try {
      const importResult = await executeConsentImport(rows, currentUser.id);
      setResult(importResult);
      setStep('done');
    } catch (importError) {
      setError(importError instanceof Error ? importError.message : '导入失败');
    } finally {
      setImporting(false);
    }
  };

  const selectedCount = summary.createCount + summary.overwriteCount;

  return <Modal
    open={open}
    onClose={close}
    title="导入知情同意书"
    width={1120}
    className="rti-modal cti-modal"
    bodyClassName="rti-body"
    footerClassName="rti-footer"
    footer={step === 'upload' ? <>
      <button type="button" className="rti-btn" onClick={close}>取消</button>
      <button type="button" className="rti-btn primary" onClick={() => fileRef.current?.click()} disabled={loading}>
        {loading ? '解析中…' : '选择文件'}
      </button>
    </> : step === 'compare' ? <>
      <span className="rti-footer-hint">
        {summary.invalid ? `仍有 ${summary.invalid} 行待处理，错误行不会写入；` : ''}
        已选择 {selectedCount} 份写入，历史签署记录与病历不受影响。
      </span>
      <button type="button" className="rti-btn" onClick={reset} disabled={importing}>重新选择</button>
      <button type="button" className="rti-btn primary" disabled={!selectedCount || importing || summary.invalid > 0} onClick={() => void confirmImport()}>
        {importing ? '导入中…' : `确认导入 ${selectedCount} 份`}
      </button>
    </> : <button type="button" className="rti-btn primary" onClick={close}>完成</button>}
  >
    <input
      ref={fileRef}
      type="file"
      multiple
      accept=".docx,.pdf,.txt,.md,.xlsx,.xls,.csv,.json"
      hidden
      onChange={(event) => void readFiles(event.target.files)}
    />

    {step === 'upload' && <div className="rti-upload-step">
      <div className="rti-steps"><span className="active">1 选择文件</span><ArrowRight size={13} /><span>2 校对与版本对比</span><ArrowRight size={13} /><span>3 确认导入</span></div>
      <button type="button" className="rti-dropzone" onClick={() => fileRef.current?.click()} disabled={loading}>
        <UploadCloud size={38} />
        <strong>{loading ? '正在本地解析文件…' : '点击选择同意书文件，可一次选择多份'}</strong>
        <span>Word（.docx）、可复制文字的 PDF、TXT/MD、Excel、CSV、JSON；文件不上传第三方服务器</span>
      </button>
      <div className="rti-format-grid">
        <section>
          <h4>单份文件与批量清单</h4>
          <p>单份 DOCX/PDF/TXT/MD 以文件名作为同意书名称，自动识别常见治疗分类与版本号，导入前均可修改。</p>
          <p>批量表格需包含<b>同意书名称</b>和<b>正文</b>，可选分类、版本号、状态。单批最多 200 行，每份文件不超过 20 MB。</p>
        </section>
        <section>
          <h4>版本与内容核对</h4>
          <p>仅“同分类 + 同名称 + 同版本”命中现有模板；同名不同版本会作为新模板保留，不覆盖旧版本。</p>
          <p>写入前可逐份修正提取文字、选择跳过或覆盖。扫描版 PDF、图片型 Word 和旧版 .doc 无法直接提取正文。</p>
        </section>
      </div>
      <div className="cti-upload-actions">
        <button type="button" className="rti-download" onClick={downloadConsentImportSample}><Download size={14} />下载标准 Excel 批量导入模板</button>
        <span>正式文本须经门诊负责人及法律顾问审核；此处只导入模板，不代表患者已签署。</span>
      </div>
      {error && <div className="rti-error"><XCircle size={14} />{error}</div>}
    </div>}

    {step === 'compare' && <>
      <div className="rti-steps cti-compare-steps"><span>1 选择文件</span><ArrowRight size={13} /><span className="active">2 校对与版本对比</span><ArrowRight size={13} /><span>3 确认导入</span></div>
      <div className="rti-file-line"><FileText size={15} /><span title={fileName}>{fileName}</span><em>共 {summary.total} 行</em><button type="button" onClick={() => fileRef.current?.click()} disabled={loading || ocrRunning}>{loading ? '解析中…' : '继续添加文件'}</button></div>
      {ocrFile && <div className="cti-ocr-bar">
        <div><ScanText size={15} /><span>扫描件缺字或整页为图片？使用本机中文 OCR 逐页识别并按标题拆分，不上传第三方。</span></div>
        <button type="button" className="rti-btn" disabled={ocrRunning || importing} onClick={() => void runOcr()}>{ocrRunning ? `识别中 ${ocrProgress?.page ?? 0}/${ocrProgress?.total || '…'} 页` : '识别 / 补充 OCR 草稿'}</button>
      </div>}
      {ocrRunning && <div className="cti-ocr-progress"><span style={{ width: `${ocrProgress?.percent ?? 3}%` }} /></div>}
      {rows.some((row) => row.needsReview) && <div className="cti-review-all"><label><input type="checkbox" checked={rows.filter((row) => row.needsReview).every((row) => row.reviewed)} onChange={(event) => setRows((before) => recompare(before.map((row) => row.needsReview ? { ...row, reviewed: event.target.checked } : row), before))} />我已逐份对照原件完成复核（可取消单份勾选）</label><span>未勾选的 OCR 行保持待处理，不会写入。</span></div>}
      <div className="rti-summary">
        <span className="new"><b>{summary.newCount}</b> 新模板</span>
        <span className="same"><b>{summary.identicalCount}</b> 完全一致</span>
        <span className="diff"><b>{summary.differentCount}</b> 有差异</span>
        <span className="invalid"><b>{summary.invalid}</b> 待处理</span>
        {summary.differentCount > 0 && <div className="rti-bulk-actions">
          <button type="button" onClick={() => setAllAction('different', 'overwrite')}>差异项全部覆盖</button>
          <button type="button" onClick={() => setAllAction('different', 'skip')}>差异项全部跳过</button>
        </div>}
      </div>
      <div className="rti-filter-tabs">
        {([['all', '全部'], ['different', '有差异'], ['new', '新模板'], ['invalid', '待处理']] as const).map(([key, label]) => <button
          key={key} type="button" className={filter === key ? 'active' : ''} onClick={() => setFilter(key)}
        >{label}</button>)}
      </div>
      {error && <div className="rti-error"><XCircle size={14} />{error}</div>}
      <div className="rti-compare-table-wrap cti-table-wrap">
        <table className="rti-compare-table cti-compare-table">
          <thead><tr><th>来源 / 名称</th><th>分类与版本</th><th>对比结果</th><th>导入处理</th><th>操作</th></tr></thead>
          <tbody>{visibleRows.map((row) => {
            const expanded = expandedKey === row.key;
            return <ConsentRowFragment
              key={row.key}
              row={row}
              expanded={expanded}
              onToggle={() => setExpandedKey(expanded ? '' : row.key)}
              onChange={(patch) => updateRow(row.key, patch)}
              onRemove={() => removeRow(row.key)}
              onMergePrevious={row.recognitionMethod === 'OCR' ? () => mergeWithPrevious(row.key) : undefined}
            />;
          })}</tbody>
        </table>
        {!visibleRows.length && <div className="rti-no-rows">{rows.length ? '该筛选下没有记录。' : '文件行已全部移除，可继续添加文件或重新选择。'}</div>}
      </div>
    </>}

    {step === 'done' && result && <div className="rti-done">
      <CheckCircle2 size={46} />
      <h3>知情同意书导入完成</h3>
      <div className="rti-done-stats">
        <span><b>{result.created}</b> 新增</span>
        <span><b>{result.updated}</b> 更新</span>
        <span><b>{result.skipped}</b> 跳过</span>
      </div>
      <p>模板已进入“设置 → 知情同意书”和病历设置的同意书页签。导入只维护文本模板，未生成患者签署、签名或时间戳存证。</p>
    </div>}
  </Modal>;
}

function ConsentRowFragment({ row, expanded, onToggle, onChange, onRemove, onMergePrevious }: {
  row: ConsentComparisonRow;
  expanded: boolean;
  onToggle: () => void;
  onChange: (patch: Partial<ConsentComparisonRow>) => void;
  onRemove: () => void;
  onMergePrevious?: () => void;
}) {
  return <>
    <tr className={`rti-row ${row.status}${expanded ? ' expanded' : ''}`}>
      <td>
        <button type="button" className="rti-template-name" onClick={onToggle}>{row.name || '（未填写名称）'}</button>
        <div className="cti-source-name" title={row.sourceName}>{row.sourceName}</div>
      </td>
      <td><span className="cti-version-line">{row.category || '未选择分类'} · v{row.version || '—'}</span></td>
      <td>
        <span className={`rti-status ${row.status}`}>{STATUS_LABELS[row.status]}</span>
        {row.existingName && <div className="rti-existing-name">现有同版本：{row.existingName}</div>}
        {row.sourcePages?.length ? <div className="cti-related-versions">来源页：{row.sourcePages.join('、')}</div> : null}
        {row.needsReview && <div className={`cti-review-state ${row.reviewed ? 'checked' : ''}`}>{row.reviewed ? '已内部复核' : 'OCR 待复核'}</div>}
        {row.brandCleaned && <div className="cti-brand-cleaned" title={row.brandNotes?.join('、')}>已清除原机构标识 · 匹配系统品牌</div>}
        {row.relatedVersions.length > 0 && <div className="cti-related-versions" title={row.relatedVersions.join('、')}>另有版本：{row.relatedVersions.join('、')}</div>}
      </td>
      <td>
        {row.status === 'invalid' ? <span className="rti-muted">修正后可导入</span>
          : <select className={`rti-action-select ${row.action}`} value={row.action} onChange={(event) => onChange({ action: event.target.value as ConsentImportAction })} aria-label={`${row.name}的导入方式`}>
            {row.status === 'new' ? <>
              <option value="create">作为新模板导入</option>
              <option value="skip">跳过</option>
            </> : <>
              <option value="skip">跳过，不修改</option>
              <option value="overwrite">覆盖同版本模板</option>
            </>}
          </select>}
      </td>
      <td className="cti-row-actions">
        <button type="button" className={`cti-proofread ${expanded ? 'active' : ''}`} onClick={onToggle}><FileCheck2 size={13} />{expanded ? '收起校对' : '校对正文'}</button>
        {onMergePrevious && <button type="button" className="cti-merge-row" onClick={onMergePrevious} title="并入上一份（适用于连续签字/方案页）">并入上一份</button>}
        <button type="button" className="cti-remove-row" onClick={onRemove} title="从本批移除" aria-label={`移除${row.name || row.sourceName}`}><Trash2 size={13} /></button>
      </td>
    </tr>
    {expanded && <tr className="rti-diff-detail-row cti-edit-detail">
      <td colSpan={5}>
        {row.errors.length > 0 && <div className="cti-errors"><AlertTriangle size={14} /><div>{row.errors.map((message) => <p key={message}>{message}</p>)}</div></div>}
        <div className="cti-edit-grid">
          <label><span>同意书名称 <em>*</em></span><input className="input" value={row.name} maxLength={80} onChange={(event) => onChange({ name: event.target.value })} /></label>
          <label><span>分类 <em>*</em></span><select className="select" value={row.category} onChange={(event) => onChange({ category: event.target.value as ConsentCategory })}><option value="">请选择分类</option>{CONSENT_CATEGORIES.map((category) => <option key={category}>{category}</option>)}</select></label>
          <label><span>版本号 <em>*</em></span><input className="input" value={row.version} maxLength={20} onChange={(event) => onChange({ version: event.target.value })} /></label>
          <label className="cti-active-check"><span>模板状态</span><span><input type="checkbox" checked={row.active} onChange={(event) => onChange({ active: event.target.checked })} />导入后启用</span></label>
        </div>
        {row.existingId && row.contentChanged && <section className="cti-content-compare">
          <h5><GitCompareArrows size={13} />同版本正文对比</h5>
          <div className="cti-compare-columns">
            <div><span>现有模板正文</span><pre>{row.existingContent || '（空）'}</pre></div>
            <ArrowRight size={14} />
            <div><span>本次文件正文（下方可修正）</span><pre>{row.content || '（空）'}</pre></div>
          </div>
        </section>}
        {row.needsReview && <label className="cti-row-review-check"><input type="checkbox" checked={!!row.reviewed} onChange={(event) => onChange({ reviewed: event.target.checked })} />我已对照来源第 {row.sourcePages?.join('、') || '—'} 页完成该份正文、数字、费用与签字栏复核</label>}
        <label className="cti-content-editor">
          <span>导入正文 <em>*</em><small>保留原段落与签字栏；请核对识别结果，正式使用前完成门诊及法律审核。</small></span>
          <textarea value={row.content} rows={12} maxLength={30000} onChange={(event) => onChange({ content: event.target.value })} placeholder="未提取到正文时，可在此直接粘贴可复制的同意书文本。" />
          <em>{row.content.length.toLocaleString()} / 30,000 字</em>
        </label>
      </td>
    </tr>}
  </>;
}
