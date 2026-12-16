import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  AlertTriangle, ArrowLeft, ArrowRight, CheckCircle2, ClipboardCheck, FileCheck2,
  Plus, RefreshCw, Save, Search, Unlock,
} from 'lucide-react';
import { db } from '@/data/db';
import type { LabReconciliation, LabReconciliationLine, LabReconciliationResult } from '@/domain/types';
import { PageHeader, Button, Card, Notice, Badge, useToast } from '@/components/ui';
import { useSession } from '@/services/session';
import { createId, formatDate } from '@/services/id';
import { formatMoneyFen } from '@/services/financeService';
import { buildLabCostSummary } from '@/services/labCostService';
import {
  LAB_RECONCILIATION_RESULT_LABELS,
  buildLocalReconciliationLines,
  confirmLabReconciliation,
  confirmationIssues,
  mergeNewLocalLines,
  reopenLabReconciliation,
  saveLabReconciliation,
  summarizeLabReconciliation,
} from '@/services/labReconciliationService';

type ResultFilter = 'ALL' | 'UNCHECKED' | 'ATTENTION' | 'MATCHED';

/** 空白表示未取得金额；null 表示输入格式不正确；0 元允许用于返修或赠送项目。 */
function parseMoneyInput(value: string): number | undefined | null {
  const text = value.trim();
  if (!text) return undefined;
  if (!/^\d+(?:\.\d{1,2})?$/.test(text)) return null;
  const [yuan, decimal = ''] = text.split('.');
  const fen = Number(yuan) * 100 + Number(decimal.padEnd(2, '0') || 0);
  return Number.isSafeInteger(fen) && fen <= 10_000_000_000 ? fen : null;
}

function moneyInput(fen?: number) {
  return fen === undefined ? '' : (fen / 100).toFixed(2);
}

function currentMonth() {
  const date = new Date();
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;
}

function shiftMonth(period: string, offset: number) {
  const [year, month] = period.split('-').map(Number);
  const date = new Date(year, month - 1 + offset, 1);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;
}

export function LabReconciliationPage() {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const { currentUser } = useSession();
  const { toast } = useToast();

  const orders = useLiveQuery(() => db.labOrders.toArray(), [], undefined);
  const factories = useLiveQuery(() => db.labFactories.toArray(), [], []);
  const patients = useLiveQuery(() => db.patients.toArray(), [], []);
  const prices = useLiveQuery(() => db.labFactoryPrices.toArray(), [], []);
  const projects = useLiveQuery(() => db.labProjects.toArray(), [], []);
  const records = useLiveQuery(() => db.labReconciliations.toArray(), [], undefined);

  const requestedPeriod = searchParams.get('period');
  const [period, setPeriod] = useState(requestedPeriod && /^\d{4}-(0[1-9]|1[0-2])$/.test(requestedPeriod) ? requestedPeriod : currentMonth());
  const [factoryName, setFactoryName] = useState(searchParams.get('factory') ?? '');
  const [lines, setLines] = useState<LabReconciliationLine[]>([]);
  const [amountTexts, setAmountTexts] = useState<Record<string, string>>({});
  const [statementNo, setStatementNo] = useState('');
  const [statementTotalText, setStatementTotalText] = useState('');
  const [differenceNote, setDifferenceNote] = useState('');
  const [resultFilter, setResultFilter] = useState<ResultFilter>('ALL');
  const [keyword, setKeyword] = useState('');
  const [saving, setSaving] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [dirty, setDirty] = useState(false);
  const loadedKeyRef = useRef('');
  const dirtyRef = useRef(false);

  const factoryOptions = useMemo(() => [...new Set([
    ...factories.map((factory) => factory.name),
    ...(orders ?? []).map((order) => order.labName),
  ].map((name) => name.trim()).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'zh-CN')), [factories, orders]);

  useEffect(() => {
    if (!factoryOptions.length) return;
    if (!factoryName || !factoryOptions.includes(factoryName)) setFactoryName(factoryOptions[0]);
  }, [factoryName, factoryOptions]);

  useEffect(() => {
    if (!factoryName) return;
    const next = new URLSearchParams(searchParams);
    next.set('period', period);
    next.set('factory', factoryName);
    if (next.toString() !== searchParams.toString()) setSearchParams(next, { replace: true });
  }, [factoryName, period, searchParams, setSearchParams]);

  const selectedFactory = factories.find((factory) => factory.name === factoryName);
  const existing = records?.find((record) => record.period === period && record.factoryName === factoryName);
  const confirmed = existing?.status === 'CONFIRMED';
  const factoryOrders = useMemo(
    () => (orders ?? []).filter((order) => order.labName === factoryName),
    [orders, factoryName],
  );
  const costSummary = useMemo(
    () => buildLabCostSummary(factoryOrders, factories, prices, period, projects),
    [factoryOrders, factories, prices, period, projects],
  );
  const localLines = useMemo(
    () => buildLocalReconciliationLines(factoryOrders, patients, period, costSummary.lines),
    [factoryOrders, patients, period, costSummary.lines],
  );

  const dataReady = orders !== undefined && records !== undefined;
  const loadKey = `${period}|${factoryName}|${existing?.id ?? 'new'}|${existing?.updatedAt ?? 'empty'}|${dataReady}`;
  useEffect(() => {
    if (!factoryName || !dataReady || loadedKeyRef.current === loadKey) return;
    loadedKeyRef.current = loadKey;
    const source = existing?.lines ?? localLines;
    setLines(source);
    setAmountTexts(Object.fromEntries(source.map((line) => [line.id, moneyInput(line.factoryAmountFen)])));
    setStatementNo(existing?.factoryStatementNo ?? '');
    setStatementTotalText(moneyInput(existing?.factoryStatementTotalFen));
    setDifferenceNote(existing?.differenceNote ?? '');
    setResultFilter('ALL');
    setKeyword('');
    setDirty(false);
    dirtyRef.current = false;
  }, [dataReady, existing, factoryName, loadKey, localLines]);

  useEffect(() => {
    const beforeUnload = (event: BeforeUnloadEvent) => {
      if (!dirtyRef.current) return;
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', beforeUnload);
    return () => window.removeEventListener('beforeunload', beforeUnload);
  }, []);

  const changePeriod = (next: string) => {
    if (next === period) return;
    if (dirty && !window.confirm('当前核对内容尚未保存，确定切换月份吗？')) return;
    setPeriod(next);
  };

  const changeFactory = (next: string) => {
    if (next === factoryName) return;
    if (dirty && !window.confirm('当前核对内容尚未保存，确定切换加工厂吗？')) return;
    setFactoryName(next);
  };

  const openOrder = (orderId: string) => {
    if (dirty && !window.confirm('当前核对内容尚未保存，确定离开并查看加工单吗？')) return;
    navigate(`/lab?orderId=${encodeURIComponent(orderId)}`);
  };

  const newLocalLines = useMemo(
    () => localLines.filter((local) => !lines.some((line) => line.orderId === local.orderId)),
    [localLines, lines],
  );
  const summary = useMemo(
    () => summarizeLabReconciliation(lines, parseMoneyInput(statementTotalText) ?? undefined),
    [lines, statementTotalText],
  );
  const visibleLines = useMemo(() => {
    const query = keyword.trim().toLowerCase();
    return lines.filter((line) => {
      if (resultFilter === 'UNCHECKED' && line.result !== 'UNCHECKED') return false;
      if (resultFilter === 'ATTENTION' && !['DIFFERENCE', 'FOLLOW_UP'].includes(line.result)) return false;
      if (resultFilter === 'MATCHED' && line.result !== 'MATCHED') return false;
      if (query && ![line.orderNo, line.factoryOrderNo, line.patientName, line.itemName, line.differenceReason]
        .some((value) => value?.toLowerCase().includes(query))) return false;
      return true;
    });
  }, [lines, resultFilter, keyword]);

  const markDirty = () => { setDirty(true); dirtyRef.current = true; };

  const updateLine = (id: string, patch: Partial<LabReconciliationLine>) => {
    markDirty();
    setLines((current) => current.map((line) => line.id === id ? { ...line, ...patch } : line));
  };

  const updateAmount = (id: string, text: string) => {
    markDirty();
    setAmountTexts((current) => ({ ...current, [id]: text }));
    const parsed = parseMoneyInput(text);
    updateLine(id, { factoryAmountFen: parsed === null ? undefined : parsed });
  };

  const syncNewOrders = () => {
    markDirty();
    setLines((current) => mergeNewLocalLines(current, localLines));
    const additions = mergeNewLocalLines(lines, localLines).filter((line) => !lines.some((old) => old.id === line.id));
    setAmountTexts((current) => ({ ...current, ...Object.fromEntries(additions.map((line) => [line.id, ''])) }));
    toast(`已同步 ${newLocalLines.length} 张本月新发出的加工单，工厂填写内容未覆盖`);
  };

  const addExternalLine = () => {
    markDirty();
    const id = `external-${createId()}`;
    const newLine: LabReconciliationLine = {
      id,
      orderNo: '',
      itemName: '工厂账单额外项',
      localQuantity: 0,
      result: 'UNCHECKED',
    };
    setLines((current) => [...current, newLine]);
    setAmountTexts((current) => ({ ...current, [id]: '' }));
  };

  const validateAndBuildPayload = () => {
    const statementTotal = parseMoneyInput(statementTotalText);
    if (statementTotal === null) {
      toast('工厂账单总额格式不正确，最多保留两位小数。', 'error');
      return null;
    }
    for (const line of lines) {
      if (parseMoneyInput(amountTexts[line.id] ?? '') === null) {
        toast(`${line.orderNo || '工厂额外项'} 的金额格式不正确，最多保留两位小数。`, 'error');
        return null;
      }
    }
    return {
      id: existing?.id,
      period,
      factoryName,
      factoryId: selectedFactory?.id,
      factoryStatementNo: statementNo,
      factoryStatementTotalFen: statementTotal,
      differenceNote,
      lines: lines.map((line) => ({
        ...line,
        factoryAmountFen: parseMoneyInput(amountTexts[line.id] ?? '') ?? undefined,
      })),
    };
  };

  const persist = async (silent = false): Promise<LabReconciliation | null> => {
    if (!currentUser || confirmed) return null;
    const payload = validateAndBuildPayload();
    if (!payload) return null;
    setSaving(true);
    try {
      const saved = await saveLabReconciliation(payload, currentUser.id);
      loadedKeyRef.current = `${saved.period}|${saved.factoryName}|${saved.id}|${saved.updatedAt}|true`;
      setDirty(false);
      dirtyRef.current = false;
      if (!silent) toast('核对进度已保存，可稍后继续');
      return saved;
    } catch (error) {
      toast(error instanceof Error ? error.message : '保存核对记录失败', 'error');
      return null;
    } finally {
      setSaving(false);
    }
  };

  const handleConfirm = async () => {
    if (!currentUser) return;
    setConfirming(true);
    try {
      const saved = await persist(true);
      if (!saved) return;
      const issues = confirmationIssues(saved);
      if (issues.length) {
        toast(`还不能确认：${issues.join('；')}`, 'error');
        return;
      }
      await confirmLabReconciliation(saved.id, currentUser.id);
      toast(`${period} ${factoryName} 已完成月度核对确认`);
    } catch (error) {
      toast(error instanceof Error ? error.message : '确认失败', 'error');
    } finally {
      setConfirming(false);
    }
  };

  const handleReopen = async () => {
    if (!currentUser || !existing) return;
    try {
      await reopenLabReconciliation(existing.id, currentUser.id);
      toast('已重新打开，可继续补录或修正核对内容');
    } catch (error) {
      toast(error instanceof Error ? error.message : '重新打开失败', 'error');
    }
  };

  const monthIssues = confirmationIssues({ lines, factoryStatementTotalFen: parseMoneyInput(statementTotalText) ?? undefined, differenceNote });
  const progress = summary.lineCount ? Math.round(summary.checkedCount / summary.lineCount * 100) : 0;

  return <div className="page lab-reconciliation-page">
    <PageHeader
      title="月度加工厂核对"
      description="按发出月份对照本店加工单与工厂月度账单（未登记发出时间的完成单按完成月份），逐单登记数量、金额和差异。这里只保存核对结果，不改变加工进度、成本报价或付款流水。"
      actions={<Button variant="primary" icon={<Plus size={15} />} onClick={addExternalLine} disabled={confirmed || !factoryName}>登记工厂额外项</Button>}
    />

    <Card className="lab-recon-toolbar">
      <div className="lab-recon-period">
        <button type="button" aria-label="上一个月" onClick={() => changePeriod(shiftMonth(period, -1))}><ArrowLeft size={15} /></button>
        <input type="month" className="input" value={period} onChange={(event) => { if (event.target.value) changePeriod(event.target.value); }} aria-label="核对月份" />
        <button type="button" aria-label="下一个月" onClick={() => changePeriod(shiftMonth(period, 1))}><ArrowRight size={15} /></button>
      </div>
      <label className="lab-recon-factory"><span>加工厂</span><select className="select" value={factoryName} onChange={(event) => changeFactory(event.target.value)} aria-label="核对加工厂">
        {!factoryOptions.length && <option value="">暂无加工厂</option>}
        {factoryOptions.map((name) => <option key={name} value={name}>{name}</option>)}
      </select></label>
      <label><span>工厂账单号</span><input className="input" value={statementNo} onChange={(event) => { markDirty(); setStatementNo(event.target.value); }} disabled={confirmed} placeholder="选填" /></label>
      <label><span>账单总额（元）</span><input className="input" type="number" min="0" step="0.01" value={statementTotalText} onChange={(event) => { markDirty(); setStatementTotalText(event.target.value); }} disabled={confirmed} placeholder="选填" /></label>
      <div className="lab-recon-save">
        {existing && <Badge tone={confirmed ? 'green' : 'orange'}>{confirmed ? '已确认' : '草稿核对中'}</Badge>}
        {!confirmed && <Button icon={<Save size={14} />} loading={saving} onClick={() => void persist()} disabled={!factoryName || !lines.length}>保存进度</Button>}
        {confirmed
          ? <Button variant="ghost" icon={<Unlock size={14} />} onClick={() => void handleReopen()}>重新打开</Button>
          : <Button variant="primary" icon={<CheckCircle2 size={14} />} loading={confirming} onClick={() => void handleConfirm()} disabled={!existing && !lines.length}>确认本月核对</Button>}
      </div>
    </Card>

    {!factoryName ? <Card><div className="lab-recon-empty"><ClipboardCheck size={30} /><strong>请先选择加工厂</strong><span>也可先在“加工厂档案”中维护工厂名称和联系电话。</span></div></Card> : <>
      <div className="lab-recon-metrics">
        <Card><span>本店加工单</span><strong>{summary.localOrderCount}<small>单 / {summary.localQuantity} 件</small></strong><em>本月发出 / 完成，不含已取消和草稿</em></Card>
        <Card><span>本店已定价估价</span><strong>{formatMoneyFen(summary.estimatedFen)}<small>元</small></strong><em>{summary.estimatedIncompleteCount ? `${summary.estimatedIncompleteCount} 单存在未定价项目，仅供参考` : '按当前工厂价目估算，非实际应付款'}</em></Card>
        <Card><span>工厂明细金额</span><strong>{formatMoneyFen(summary.factoryAmountFen)}<small>元</small></strong><em>{summary.factoryAmountMissingCount ? `${summary.factoryAmountMissingCount} 行未填金额` : '已填写金额的合计'}</em></Card>
        <Card className={summary.differenceCount ? 'has-difference' : undefined}><span>核对进度</span><strong>{summary.checkedCount}<small>/ {summary.lineCount} 行</small></strong><em>{summary.uncheckedCount ? `未核对 ${summary.uncheckedCount} 行 · 差异/跟进 ${summary.differenceCount} 行` : summary.differenceCount ? `差异/跟进 ${summary.differenceCount} 行，需写明处理安排` : '全部行已完成核对'}</em></Card>
      </div>

      <Card className="lab-recon-progress-card">
        <div className="lab-recon-progress-head"><div><FileCheck2 size={15} /><strong>{period} · {factoryName}</strong>{existing?.confirmedAt && <span>确认于 {formatDate(existing.confirmedAt, true)}</span>}</div><span>{progress}%</span></div>
        <div className="lab-recon-progress-track"><i style={{ width: `${progress}%` }} /></div>
      </Card>

      {newLocalLines.length > 0 && <Notice tone="orange" icon={<RefreshCw size={16} />}>
        <span>本月有 <strong>{newLocalLines.length}</strong> 张新发出的加工单尚未加入清单。{confirmed ? '当前记录已确认，重新打开后可同步。' : '可同步加入，已填写的工厂信息不会被覆盖。'}</span>
        {!confirmed && <button type="button" className="notice-link" onClick={syncNewOrders}>同步新加工单</button>}
      </Notice>}

      {parseMoneyInput(statementTotalText) !== null && summary.statementLineDifferenceFen !== undefined && summary.statementLineDifferenceFen !== 0 && <Notice tone="orange" icon={<AlertTriangle size={16} />}>
        工厂账单总额与已填写明细合计相差 <strong>{formatMoneyFen(Math.abs(summary.statementLineDifferenceFen))} 元</strong>
        （{summary.statementLineDifferenceFen > 0 ? '账单总额高于明细' : '账单总额低于明细'}）。请检查是否有漏录、合并账单或优惠，并在下方月度差异说明中记录。
      </Notice>}

      <Card className="lab-recon-list-card">
        <div className="lab-recon-list-head">
          <div><strong>逐单核对</strong><span>工厂金额按账单实际金额填写；空白表示尚未取得，不按 0 元处理。</span></div>
          <div className="lab-recon-filters">
            <div className="search-input"><Search size={14} /><input className="input" value={keyword} onChange={(event) => setKeyword(event.target.value)} aria-label="搜索核对单" placeholder="单号 / 患者 / 项目" /></div>
            <select className="select" value={resultFilter} onChange={(event) => setResultFilter(event.target.value as ResultFilter)} aria-label="核对结果筛选">
              <option value="ALL">全部结果</option>
              <option value="UNCHECKED">未核对</option>
              <option value="ATTENTION">差异 / 待跟进</option>
              <option value="MATCHED">一致</option>
            </select>
          </div>
        </div>

        <div className="table-wrap lab-recon-table-wrap">
          <table className="data-table lab-recon-table">
            <thead><tr>
              <th>本店加工单 / 患者项目</th><th>发出日期</th><th>本店数量</th><th>本店估价</th>
              <th>工厂单号</th><th>工厂数量</th><th>工厂金额（元）</th><th>核对结果</th><th>差异原因 / 跟进记录</th><th />
            </tr></thead>
            <tbody>{visibleLines.map((line) => {
              const amountInvalid = parseMoneyInput(amountTexts[line.id] ?? '') === null;
              return <tr key={line.id} className={['DIFFERENCE', 'FOLLOW_UP'].includes(line.result) ? 'has-difference' : line.result === 'MATCHED' ? 'is-matched' : undefined}>
                <td className="lab-recon-order-cell">
                  {line.orderId ? <button type="button" className="table-primary-link mono" onClick={() => openOrder(line.orderId!)}>{line.orderNo}</button> : <input className="input" value={line.orderNo} onChange={(event) => updateLine(line.id, { orderNo: event.target.value })} disabled={confirmed} placeholder="工厂账单项目 / 单号" aria-label="工厂额外项名称" />}
                  <div>{line.patientName || (line.orderId ? '未关联患者' : '工厂额外项')} · {line.itemName}</div>
                </td>
                <td className="lab-recon-date">{line.sentAt ? formatDate(line.sentAt) : '—'}</td>
                <td className="lab-recon-qty">{line.localQuantity}</td>
                <td className="lab-recon-estimate">{line.localEstimatedFen === undefined ? <span title="该单暂无已定价项目">待估价</span> : formatMoneyFen(line.localEstimatedFen)}{!!line.localUnpricedItemCount && <small>{line.localUnpricedItemCount} 项未定价</small>}</td>
                <td><input className="input lab-recon-input" value={line.factoryOrderNo ?? ''} onChange={(event) => updateLine(line.id, { factoryOrderNo: event.target.value })} disabled={confirmed} placeholder="选填" aria-label={`${line.orderNo} 工厂单号`} /></td>
                <td><input className="input lab-recon-qty-input" type="number" min="0" step="1" value={line.factoryQuantity ?? ''} onChange={(event) => updateLine(line.id, { factoryQuantity: event.target.value === '' ? undefined : Number(event.target.value) })} disabled={confirmed} aria-label={`${line.orderNo} 工厂数量`} /></td>
                <td><input className={`input lab-recon-amount-input${amountInvalid ? ' is-invalid' : ''}`} type="number" min="0" step="0.01" value={amountTexts[line.id] ?? ''} onChange={(event) => updateAmount(line.id, event.target.value)} disabled={confirmed} placeholder="未取得" aria-label={`${line.orderNo} 工厂金额`} /></td>
                <td><select className={`select lab-recon-result result-${line.result.toLowerCase()}`} value={line.result} onChange={(event) => updateLine(line.id, { result: event.target.value as LabReconciliationResult })} disabled={confirmed} aria-label={`${line.orderNo} 核对结果`}>
                  {Object.entries(LAB_RECONCILIATION_RESULT_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                </select></td>
                <td><input className="input lab-recon-note-input" value={line.differenceReason ?? ''} onChange={(event) => updateLine(line.id, { differenceReason: event.target.value })} disabled={confirmed} placeholder={line.result === 'DIFFERENCE' || line.result === 'FOLLOW_UP' ? '必填：差额、漏项或处理安排' : '选填'} aria-label={`${line.orderNo} 差异说明`} /></td>
                <td>{!line.orderId && !confirmed && <button type="button" className="lab-recon-remove" onClick={() => { markDirty(); setLines((current) => current.filter((item) => item.id !== line.id)); }}>移除</button>}</td>
              </tr>;
            })}</tbody>
          </table>
          {!visibleLines.length && <div className="lab-recon-table-empty">{lines.length ? '没有符合当前筛选条件的记录。' : '本月该工厂暂无可核对的已发出加工单；如工厂账单有额外项目，可点击右上角“登记工厂额外项”。'}</div>}
        </div>
        <div className="table-summary"><span>显示 {visibleLines.length} / {lines.length} 行</span><span>估价不等于最终结算价，差异处理以双方确认的账单为准</span></div>
      </Card>

      <Card className="lab-recon-month-note">
        <div><strong>月度差异说明 / 后续安排</strong><span>有差异或待跟进事项时必填；可记录优惠、返工、漏单、下月补开等处理结果。</span></div>
        <textarea className="textarea" rows={3} value={differenceNote} onChange={(event) => { markDirty(); setDifferenceNote(event.target.value); }} disabled={confirmed} placeholder="如：3 单工厂数量与本店不一致，已联系康泰核对；差额 200 元待下月账单调整……" />
      </Card>

      {!confirmed && monthIssues.length > 0 && <div className="lab-recon-confirm-hint"><AlertTriangle size={14} /><span>确认前还需处理：{monthIssues.join('；')}</span></div>}
      {confirmed && <Notice tone="green" icon={<CheckCircle2 size={16} />}>本月核对已确认并锁定。确认不代表已付款；如工厂后续补单或调整账单，可点击“重新打开”继续补录。</Notice>}
    </>}
  </div>;
}

export default LabReconciliationPage;
