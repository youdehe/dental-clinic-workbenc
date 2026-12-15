import { useMemo, useRef, useState } from 'react';
import {
  AlertTriangle, ArrowRight, CheckCircle2, Download, FileSpreadsheet, GitCompareArrows,
  UploadCloud, XCircle,
} from 'lucide-react';
import type { RecordTemplate, RecordTemplateType } from '@/domain/types';
import {
  compareTemplateRows, downloadTemplateImportSample, executeTemplateImport,
  parseTemplateImportFile, summarizeTemplateImport,
  type TemplateComparisonRow, type TemplateImportAction,
} from '@/services/recordTemplateImportService';
import { useSession } from '@/services/session';
import { Modal } from './ui';

type Step = 'upload' | 'compare' | 'done';

const STATUS_LABELS: Record<TemplateComparisonRow['status'], string> = {
  new: '新模板', identical: '完全一致', different: '内容有差异', invalid: '数据有误',
};

/** 外部模板导入向导：文件只在本机解析，确认前不写数据库。 */
export function RecordTemplateImportModal({
  open, onClose, existing, types, onImported,
}: {
  open: boolean;
  onClose: () => void;
  existing: RecordTemplate[];
  types: RecordTemplateType[];
  onImported?: () => void;
}) {
  const { currentUser } = useSession();
  const fileRef = useRef<HTMLInputElement>(null);
  const [step, setStep] = useState<Step>('upload');
  const [fileName, setFileName] = useState('');
  const [rows, setRows] = useState<TemplateComparisonRow[]>([]);
  const [expandedKey, setExpandedKey] = useState('');
  const [filter, setFilter] = useState<'all' | 'different' | 'new' | 'invalid'>('all');
  const [loading, setLoading] = useState(false);
  const [importing, setImporting] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState<{ created: number; updated: number; skipped: number; categoriesCreated: number } | null>(null);

  const summary = useMemo(() => summarizeTemplateImport(rows), [rows]);
  const visibleRows = rows.filter((row) => filter === 'all'
    || (filter === 'different' && row.status === 'different')
    || (filter === 'new' && row.status === 'new')
    || (filter === 'invalid' && row.status === 'invalid'));

  const reset = () => {
    setStep('upload'); setRows([]); setFileName(''); setError(''); setResult(null);
    setExpandedKey(''); setFilter('all');
  };

  const close = () => {
    if (importing) return;
    reset();
    onClose();
  };

  const readFile = async (file: File | undefined) => {
    if (!file) return;
    setLoading(true); setError('');
    try {
      const parsed = await parseTemplateImportFile(file);
      const compared = compareTemplateRows(parsed.rows, existing);
      setRows(compared);
      setFileName(parsed.fileName);
      setStep('compare');
      setExpandedKey(compared.find((row) => row.status === 'different')?.key ?? '');
    } catch (parseError) {
      setError(parseError instanceof Error ? parseError.message : '文件解析失败');
    } finally {
      setLoading(false);
      if (fileRef.current) fileRef.current.value = '';
    }
  };

  const updateRow = (key: string, patch: Partial<TemplateComparisonRow>) => {
    setRows((before) => before.map((row) => row.key === key ? { ...row, ...patch } : row));
  };

  const setAllAction = (status: TemplateComparisonRow['status'], action: TemplateImportAction) => {
    setRows((before) => before.map((row) => row.status === status ? { ...row, action } : row));
  };

  const confirmImport = async () => {
    if (!currentUser) return;
    setImporting(true); setError('');
    try {
      const importResult = await executeTemplateImport(rows, currentUser.id);
      setResult(importResult);
      setStep('done');
      onImported?.();
    } catch (importError) {
      setError(importError instanceof Error ? importError.message : '导入失败');
    } finally {
      setImporting(false);
    }
  };

  const selectedCount = summary.createCount + summary.overwriteCount + summary.fillEmptyCount;

  return <Modal
    open={open}
    onClose={close}
    title="导入外部病历模板"
    width={1120}
    className="rti-modal"
    bodyClassName="rti-body"
    footerClassName="rti-footer"
    footer={step === 'upload' ? <>
      <button type="button" className="rti-btn" onClick={close}>取消</button>
      <button type="button" className="rti-btn primary" onClick={() => fileRef.current?.click()} disabled={loading}>
        {loading ? '解析中…' : '选择文件'}
      </button>
    </> : step === 'compare' ? <>
      <span className="rti-footer-hint">已选择 {selectedCount} 条写入；导入只处理模板库，不修改已有病历。</span>
      <button type="button" className="rti-btn" onClick={reset} disabled={importing}>重新选择</button>
      <button type="button" className="rti-btn primary" disabled={!selectedCount || importing} onClick={() => void confirmImport()}>
        {importing ? '导入中…' : `确认导入 ${selectedCount} 条`}
      </button>
    </> : <button type="button" className="rti-btn primary" onClick={close}>完成</button>}
  >
    <input ref={fileRef} type="file" accept=".xlsx,.xls,.csv,.json" hidden onChange={(event) => void readFile(event.target.files?.[0])} />

    {step === 'upload' && <div className="rti-upload-step">
      <div className="rti-steps"><span className="active">1 上传文件</span><ArrowRight size={13} /><span>2 交叉对比</span><ArrowRight size={13} /><span>3 确认导入</span></div>
      <button type="button" className="rti-dropzone" onClick={() => fileRef.current?.click()} disabled={loading}>
        <UploadCloud size={38} />
        <strong>{loading ? '正在解析文件…' : '点击选择外部病历模板文件'}</strong>
        <span>支持 Excel（.xlsx/.xls）、CSV、JSON；文件仅在本机浏览器解析</span>
      </button>
      <div className="rti-format-grid">
        <section>
          <h4>推荐表格列</h4>
          <p><b>模板名称</b>、<b>模板类型</b>、状态，以及主诉、现病史、既往史、过敏史、口腔检查、辅助检查、诊断、治疗方案、处置、医嘱、备注。</p>
          <p>“模板名称”必填，至少填写一个病历字段；模板类型为空时归入“外部导入”。</p>
        </section>
        <section>
          <h4>交叉对比规则</h4>
          <p>同类型同名优先匹配；名称不同但全部病历字段完全一致时，也会识别为内容重复。</p>
          <p>差异精确到字段，可选择跳过、覆盖、仅补空字段，或作为新模板保留。文件未包含的字段列不参与更新，不会清空现有内容。</p>
        </section>
      </div>
      <button type="button" className="rti-download" onClick={downloadTemplateImportSample}><Download size={14} />下载标准 Excel 导入模板</button>
      {error && <div className="rti-error"><XCircle size={14} />{error}</div>}
    </div>}

    {step === 'compare' && <>
      <div className="rti-steps"><span>1 上传文件</span><ArrowRight size={13} /><span className="active">2 交叉对比</span><ArrowRight size={13} /><span>3 确认导入</span></div>
      <div className="rti-file-line"><FileSpreadsheet size={15} /><span>{fileName}</span><em>共 {summary.total} 行</em></div>
      <div className="rti-summary">
        <span className="new"><b>{summary.newCount}</b> 新模板</span>
        <span className="same"><b>{summary.identicalCount}</b> 完全一致</span>
        <span className="diff"><b>{summary.differentCount}</b> 内容有差异</span>
        <span className="invalid"><b>{summary.invalid}</b> 数据有误</span>
        {summary.differentCount > 0 && <div className="rti-bulk-actions">
          <button type="button" onClick={() => setAllAction('different', 'fill-empty')}>差异项仅补空字段</button>
          <button type="button" onClick={() => setAllAction('different', 'overwrite')}>差异项全部覆盖</button>
          <button type="button" onClick={() => setAllAction('different', 'skip')}>差异项全部跳过</button>
        </div>}
      </div>
      <div className="rti-filter-tabs">
        {([['all', '全部'], ['different', '有差异'], ['new', '新模板'], ['invalid', '错误']] as const).map(([key, label]) => <button
          key={key} type="button" className={filter === key ? 'active' : ''} onClick={() => setFilter(key)}
        >{label}</button>)}
      </div>
      {error && <div className="rti-error"><XCircle size={14} />{error}</div>}
      <div className="rti-compare-table-wrap">
        <table className="rti-compare-table">
          <thead><tr><th>行</th><th>模板名称 / 类型</th><th>对比结果</th><th>与现有模板的差异</th><th>导入处理</th></tr></thead>
          <tbody>{visibleRows.map((row) => {
            const changedFields = row.fieldDiffs.filter((item) => item.changed);
            const expanded = expandedKey === row.key;
            return <FragmentRow key={row.key} row={row} expanded={expanded} onToggle={() => setExpandedKey(expanded ? '' : row.key)} onChange={(patch) => updateRow(row.key, patch)} types={types} changedFields={changedFields} />;
          })}</tbody>
        </table>
        {!visibleRows.length && <div className="rti-no-rows">该筛选下没有记录。</div>}
      </div>
    </>}

    {step === 'done' && result && <div className="rti-done">
      <CheckCircle2 size={46} />
      <h3>模板导入完成</h3>
      <div className="rti-done-stats">
        <span><b>{result.created}</b> 新增</span>
        <span><b>{result.updated}</b> 更新</span>
        <span><b>{result.skipped}</b> 跳过</span>
        <span><b>{result.categoriesCreated}</b> 新建类型</span>
      </div>
      <p>模板已进入门诊模板库，并作为病历书写时的联想来源；已有病历内容未被修改。</p>
    </div>}
  </Modal>;
}

function FragmentRow({ row, expanded, onToggle, onChange, types, changedFields }: {
  row: TemplateComparisonRow;
  expanded: boolean;
  onToggle: () => void;
  onChange: (patch: Partial<TemplateComparisonRow>) => void;
  types: RecordTemplateType[];
  changedFields: TemplateComparisonRow['fieldDiffs'];
}) {
  const categoryOptions = [...new Set([...types.map((item) => item.name), row.selectedCategory, row.existingCategory].filter(Boolean))] as string[];
  return <>
    <tr className={`rti-row ${row.status}${expanded ? ' expanded' : ''}`}>
      <td className="rti-row-number">{row.rowNumber}</td>
      <td>
        <button type="button" className="rti-template-name" onClick={onToggle}>{row.name || '（未填写名称）'}</button>
        <div className="rti-template-category">
          <select value={row.selectedCategory} disabled={row.status === 'invalid'} onChange={(event) => onChange({ selectedCategory: event.target.value })} aria-label={`${row.name}的模板类型`}>
            {categoryOptions.map((name) => <option key={name}>{name}</option>)}
          </select>
        </div>
      </td>
      <td><span className={`rti-status ${row.status}`}>{STATUS_LABELS[row.status]}</span>
        {row.existingName && <div className="rti-existing-name" title={row.existingName}>现有：{row.existingName}</div>}
      </td>
      <td className="rti-diff-summary">
        {row.status === 'invalid' ? <span className="rti-row-errors">{row.errors.join('；')}</span>
          : row.status === 'new' ? <span className="rti-muted">门诊库中无同名/同内容模板</span>
            : changedFields.length ? <><b>{changedFields.length}</b> 个字段不同：{changedFields.slice(0, 4).map((item) => item.label).join('、')}{changedFields.length > 4 ? '…' : ''}</>
              : <span className="rti-muted">所有病历字段一致</span>}
        {changedFields.length > 0 && <button type="button" className="rti-view-diff" onClick={onToggle}><GitCompareArrows size={12} />{expanded ? '收起字段对比' : '查看字段对比'}</button>}
      </td>
      <td>
        {row.status === 'invalid' ? <span className="rti-muted">请修正原文件后重新导入</span>
          : <select className={`rti-action-select ${row.action}`} value={row.action} onChange={(event) => onChange({ action: event.target.value as TemplateImportAction })} aria-label={`${row.name}的导入方式`}>
            {row.status === 'new' ? <>
              <option value="create">作为新模板导入</option>
              <option value="skip">跳过</option>
            </> : <>
              <option value="skip">跳过，不修改</option>
              <option value="overwrite">覆盖现有模板</option>
              <option value="fill-empty">仅补现有空字段</option>
              <option value="create">另存为新模板</option>
            </>}
          </select>}
      </td>
    </tr>
    {expanded && <tr className="rti-diff-detail-row">
      <td colSpan={5}>
        {row.status === 'identical' ? <div className="rti-all-same"><CheckCircle2 size={14} />文件提供的字段与现有模板一致，无需重复导入。</div>
          : <div className="rti-field-diff-list">
            {row.fieldDiffs.filter((field) => field.provided && (field.changed || field.before || field.after)).map((field) => <section key={field.field} className={`rti-field-diff ${field.changed ? 'changed' : ''}`}>
              <h5>{field.label}{field.changed && <em>有差异</em>}</h5>
              <div className="rti-diff-columns">
                <div><span>现有模板</span><p>{field.before || <i>（空）</i>}</p></div>
                <ArrowRight size={13} />
                <div><span>外部文件</span><p>{field.after || <i>（空）</i>}</p></div>
              </div>
            </section>)}
          </div>}
        {row.errors.length > 0 && <div className="rti-detail-error"><AlertTriangle size={13} />{row.errors.join('；')}</div>}
      </td>
    </tr>}
  </>;
}
