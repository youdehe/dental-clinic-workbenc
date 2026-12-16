import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { Download, ExternalLink, FileSpreadsheet, FileText, RefreshCw, Upload } from 'lucide-react';
import { db } from '@/data/db';
import type { TreatmentItem } from '@/domain/types';
import { formatDate, todayLocal } from '@/services/id';
import { useSession } from '@/services/session';
import { Button, ConfirmDialog, Field, Modal, Notice, useToast } from '@/components/ui';
import {
  adoptTechnicalPrices, buildPriceImportPreview, commitPriceImport,
  type PriceImportPreview, type PriceLevel,
} from '@/services/technicalPriceService';
import {
  PRICE_REGIONS, TIANJIN_REGION_ID, LEGACY_REGION_ID, getRegionalPriceMap, priceRegionName, regionalExportSource,
} from '@/services/technicalPriceRegionService';
import {
  checkOfficialPriceNotices, getOrCreatePriceSyncState, isOfficialTianjinPriceUrl, loadOfficialNoticeDetail,
  markOfficialNoticeRead, setAutomaticPriceSyncEnabled,
  TIANJIN_OFFICIAL_PRICE_LIST_URL,
} from '@/services/officialPriceSyncService';
import type { OfficialPriceNotice, TechnicalPriceRegionId, TechnicalRegionalPrice } from '@/domain/types';

const LEVELS: Array<{ value: PriceLevel; label: string }> = [
  { value: 1, label: '一级医疗机构价' },
  { value: 2, label: '二级医疗机构价' },
  { value: 3, label: '三级医疗机构价' },
];

const LEVEL_KEY = { 1: 'level1PriceFen', 2: 'level2PriceFen', 3: 'level3PriceFen' } as const;
const LEVEL_LABEL = { 1: '一级', 2: '二级', 3: '三级' } as const;

function yuan(fen?: number): string {
  return fen === undefined ? '未提供' : `¥${(fen / 100).toFixed(2)}`;
}

function csvCell(value: unknown): string {
  let text = String(value ?? '');
  if (/^[=+\-@]/.test(text)) text = `'${text}`;
  return `"${text.replace(/"/g, '""')}"`;
}

function isTechnical(item: TreatmentItem): boolean {
  if (['CONSUMABLE', 'PRODUCT', 'MEMBERSHIP'].includes(item.kind ?? '')) return false;
  return item.kind === 'SERVICE' || !!item.priceBookVersion || !!item.referencePriceVersion || item.reviewStatus === 'PRICE_PENDING';
}

function OfficialLink({ url, children, className, compact = false }: { url: string; children: ReactNode; className?: string; compact?: boolean }) {
  if (!isOfficialTianjinPriceUrl(url)) return <span className={compact ? 'price-invalid-link' : undefined}>官方链接无效</span>;
  return <a className={className} href={url} target="_blank" rel="noreferrer">{children}</a>;
}

export function TechnicalPricesTab() {
  const { currentUser, can } = useSession();
  const isAdmin = can('action.labPriceManage');
  const { toast } = useToast();
  const items = useLiveQuery(() => db.treatmentItems.toArray(), [], []) ?? [];
  const categories = useLiveQuery(() => db.chargeCategories.toArray(), [], []) ?? [];
  const notices = useLiveQuery(() => db.officialPriceNotices.where('regionId').equals(TIANJIN_REGION_ID).toArray(), [], []) ?? [];
  const batches = useLiveQuery(() => db.technicalPriceBatches.where('regionId').equals(TIANJIN_REGION_ID).toArray(), [], []) ?? [];
  const syncState = useLiveQuery(() => db.technicalPriceSyncStates.where('regionId').equals(TIANJIN_REGION_ID).first(), [], undefined);
  // 默认展示门诊最初上传的价目；天津作为独立地区由用户手动切换。
  const [regionId, setRegionId] = useState<TechnicalPriceRegionId>(LEGACY_REGION_ID);
  const [level, setLevel] = useState<PriceLevel>(1);
  const [keyword, setKeyword] = useState('');
  const [filter, setFilter] = useState<'ALL' | 'DIFF' | 'PENDING' | 'UPLOADED'>('ALL');
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [saving, setSaving] = useState(false);
  const [adoptTarget, setAdoptTarget] = useState<{ ids: string[]; level: PriceLevel; title: string } | null>(null);
  const [importing, setImporting] = useState(false);
  const [preview, setPreview] = useState<PriceImportPreview | null>(null);
  const [checkingNotices, setCheckingNotices] = useState(false);
  const [noticeError, setNoticeError] = useState('');
  const [togglingAutoCheck, setTogglingAutoCheck] = useState(false);
  const [activeNotice, setActiveNotice] = useState<OfficialPriceNotice | null>(null);
  const [loadingDetailId, setLoadingDetailId] = useState<string>();
  const [noticeFileTarget, setNoticeFileTarget] = useState<string>();
  const fileRef = useRef<HTMLInputElement>(null);
  const noticeFileRef = useRef<HTMLInputElement>(null);
  const noticeIdRef = useRef<string | undefined>(undefined);

  const regionalQuery = useLiveQuery(async () => {
    const map = await getRegionalPriceMap(regionId);
    return { regionId, rows: [...map.entries()] as Array<[string, TechnicalRegionalPrice]> };
  }, [regionId]);
  const regionReady = regionalQuery?.regionId === regionId;
  const priceByItem = useMemo(() => new Map(regionReady ? regionalQuery.rows : []), [regionReady, regionalQuery]);
  const batchById = useMemo(() => new Map(batches.map((batch) => [batch.id, batch])), [batches]);
  const sortedNotices = useMemo(() => [...notices].sort((left, right) =>
    (right.publishedAt ?? right.firstSeenAt).localeCompare(left.publishedAt ?? left.firstSeenAt)), [notices]);
  const unreadCount = notices.filter((notice) => !notice.readAt).length;
  const categoryName = useMemo(() => new Map(categories.map((category) => [category.id, category.name])), [categories]);
  const technicalItems = useMemo(() => items.filter(isTechnical), [items]);
  const referenceOf = (item: TreatmentItem, targetLevel: PriceLevel = level) => priceByItem.get(item.id)?.[LEVEL_KEY[targetLevel]];
  const rows = useMemo(() => technicalItems.filter((item) => {
    const reference = referenceOf(item);
    if (keyword.trim()) {
      const query = keyword.trim().toLowerCase();
      if (!item.name.toLowerCase().includes(query) && !item.code.toLowerCase().includes(query)
        && !item.officialCode?.toLowerCase().includes(query)) return false;
    }
    if (filter === 'DIFF') return reference !== undefined && Math.round(item.price * 100) !== reference;
    if (filter === 'PENDING') return item.reviewStatus === 'PRICE_PENDING' || reference === undefined;
    if (filter === 'UPLOADED') return !!priceByItem.get(item.id)?.referencePriceVersion;
    return true;
  }).sort((left, right) => left.sortOrder - right.sortOrder), [technicalItems, level, keyword, filter, priceByItem]);

  const eligible = (item: TreatmentItem) => {
    const priceFen = referenceOf(item);
    return Number.isInteger(priceFen) && (priceFen ?? 0) > 0;
  };
  const changedRows = rows.filter((item) => eligible(item) && Math.round(item.price * 100) !== referenceOf(item));
  const selectedEligible = rows.filter((item) => selected.has(item.id) && eligible(item));
  const allVisibleSelected = changedRows.length > 0 && changedRows.every((item) => selected.has(item.id));
  const pendingCount = technicalItems.filter((item) => item.reviewStatus === 'PRICE_PENDING').length;
  const diffCount = technicalItems.filter((item) => {
    const reference = referenceOf(item);
    return reference !== undefined && reference > 0 && Math.round(item.price * 100) !== reference;
  }).length;

  useEffect(() => {
    void getOrCreatePriceSyncState().catch(() => undefined);
  }, []);

  useEffect(() => {
    if (regionId !== TIANJIN_REGION_ID || syncState?.autoCheckEnabled === false) return;
    const timer = window.setTimeout(() => {
      void runNoticeCheck(false, true);
    }, 1200);
    return () => window.clearTimeout(timer);
    // 进入页面时按服务端限频检查；手动按钮使用独立函数，避免 StrictMode 重复请求。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [regionId, syncState?.autoCheckEnabled]);

  function toggle(id: string): void {
    setSelected((before) => {
      const next = new Set(before);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  }

  function toggleAllVisible(): void {
    setSelected((before) => {
      const next = new Set(before);
      if (allVisibleSelected) changedRows.forEach((item) => next.delete(item.id));
      else changedRows.forEach((item) => next.add(item.id));
      return next;
    });
  }

  async function runAdopt(): Promise<void> {
    if (!currentUser || !adoptTarget || !regionReady) return;
    setSaving(true);
    try {
      const byId = new Map(items.map((item) => [item.id, item]));
      const selections = adoptTarget.ids.map((id) => {
        const item = byId.get(id);
        const priceFen = item ? priceByItem.get(item.id)?.[LEVEL_KEY[adoptTarget.level]] : undefined;
        if (!item || priceFen === undefined) throw new Error('项目或参考价已变化，请关闭窗口并刷新后重试。');
        return { id, expectedPrice: item.price, priceFen };
      });
      const count = await adoptTechnicalPrices(selections, adoptTarget.level, currentUser.id, regionId);
      toast(`已采用${LEVEL_LABEL[adoptTarget.level]}价格 ${count} 项；历史账单未改动。`);
      setSelected(new Set());
      setAdoptTarget(null);
    } catch (error) {
      toast(error instanceof Error ? error.message : '采用价格失败，整批未修改', 'error');
    } finally {
      setSaving(false);
    }
  }

  async function handleFile(file: File, linkedNoticeId?: string): Promise<void> {
    setImporting(true);
    try {
      if (!currentUser) throw new Error('登录状态已失效，请重新登录。');
      const result = await buildPriceImportPreview(file, currentUser.id, regionId, linkedNoticeId);
      setPreview(result);
      setActiveNotice(null);
    } catch (error) {
      toast(error instanceof Error ? error.message : '读取价格表失败', 'error');
    } finally {
      setImporting(false);
      noticeIdRef.current = undefined;
    }
  }

  async function runNoticeCheck(force = true, automatic = false): Promise<void> {
    if (checkingNotices) return;
    setCheckingNotices(true);
    setNoticeError('');
    try {
      const result = await checkOfficialPriceNotices({ force, actorId: currentUser?.id });
      if (result.skipped) return;
      if (!result.ok) {
        setNoticeError(result.error ?? '官方通知检查失败，请打开官方原文核对。');
        if (!automatic) toast(result.error ?? '检查失败，已有通知和价格未改变。', 'error');
      } else if (!automatic || result.newCount > 0) {
        toast(`检查完成：本次发现 ${result.newCount} 条价格相关通知；已读/已导入不代表已采用为本院售价。`, result.newCount ? 'info' : 'success');
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : '官方通知检查失败';
      setNoticeError(message);
      if (!automatic) toast(message, 'error');
    } finally {
      setCheckingNotices(false);
    }
  }

  async function toggleAutoCheck(enabled: boolean): Promise<void> {
    if (!isAdmin) return;
    setTogglingAutoCheck(true);
    try {
      if (!currentUser) throw new Error('登录状态已失效，请重新登录。');
      await setAutomaticPriceSyncEnabled(enabled, currentUser.id);
      toast(enabled ? '已开启打开应用/进入页面后的限频检查（每12小时最多一次）。' : '已关闭自动检查；仍可手动检查和导入。');
    } catch (error) {
      toast(error instanceof Error ? error.message : '保存自动检查设置失败', 'error');
    } finally {
      setTogglingAutoCheck(false);
    }
  }

  async function openNotice(notice: OfficialPriceNotice): Promise<void> {
    setActiveNotice(notice);
    if (!notice.readAt) {
      try { await markOfficialNoticeRead(notice.id, true); } catch { /* 已读失败不阻断查看原文。 */ }
    }
    if (!notice.attachments.length && !loadingDetailId) {
      setLoadingDetailId(notice.id);
      try {
        const detailed = await loadOfficialNoticeDetail(notice.id);
        setActiveNotice((current) => current?.id === detailed.id ? detailed : current);
      } catch (error) {
        toast(error instanceof Error ? error.message : '附件读取失败，请打开官方原文。', 'error');
      } finally {
        setLoadingDetailId((current) => current === notice.id ? undefined : current);
      }
    }
  }

  function chooseNoticeSpreadsheet(notice: OfficialPriceNotice): void {
    if (!isAdmin) return;
    noticeIdRef.current = notice.id;
    setNoticeFileTarget(notice.id);
    noticeFileRef.current?.click();
  }

  async function confirmImport(): Promise<void> {
    if (!currentUser || !preview) return;
    setSaving(true);
    try {
      const result = await commitPriceImport(preview, currentUser.id);
      toast(`价格档案已更新：${result.updated} 项参考价，新增 ${result.created} 项待定价/待启用项目；本院售价未自动改变。`);
      setPreview(null);
    } catch (error) {
      toast(error instanceof Error ? error.message : '导入失败，整批已回滚', 'error');
    } finally {
      setSaving(false);
    }
  }

  function downloadTemplate(): void {
    const headers = ['官方编码', '项目名称', '单位', '一级价格', '二级价格', '三级价格', '来源行', '分类', '计价说明', '除外内容'];
    downloadBlobCsv(headers, [], `技术价格维护模板-${todayLocal()}.csv`);
  }

  function exportCurrent(): void {
    const headers = ['价格地区', '参考价版本', '参考价更新时间', '官方编码', '项目名称', '单位', '一级价格', '二级价格', '三级价格', '来源行', '分类', '计价说明', '除外内容'];
    const data = rows.map((item) => {
      const regional = priceByItem.get(item.id);
      const source = regionalExportSource(regionId, item, regional);
      return [
        priceRegionName(regionId), regional?.referencePriceVersion ?? '', regional?.referencePriceUpdatedAt ?? '',
        item.officialCode || item.code, item.name, item.unit,
        ...([1, 2, 3] as PriceLevel[]).map((value) => regional?.[LEVEL_KEY[value]] === undefined ? '' : ((regional[LEVEL_KEY[value]] ?? 0) / 100).toFixed(2)),
        source.sourceRow, categoryName.get(item.category) ?? '', source.pricingNote, source.exclusions,
      ];
    });
    downloadBlobCsv(headers, data, `技术价格参考表-${regionId}-${LEVEL_LABEL[level]}-${todayLocal()}.csv`);
  }

  function downloadBlobCsv(headers: string[], data: unknown[][], fileName: string): void {
    const csv = `\uFEFF${[headers, ...data].map((row) => row.map(csvCell).join(',')).join('\r\n')}`;
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = fileName;
    anchor.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  return <div className="technical-price-page">
    <div className="technical-price-head">
      <div>
        <strong>技术价格库 · {priceRegionName(regionId)}</strong>
        <span>{PRICE_REGIONS.find((region) => region.id === regionId)?.description} 上传只更新当前地区参考价，需确认后才采用为本院售价。</span>
      </div>
      <div className="technical-price-actions">
        <Button size="sm" icon={<Download size={13} />} onClick={downloadTemplate}>下载导入模板</Button>
        <Button size="sm" icon={<Download size={13} />} disabled={!regionReady} onClick={exportCurrent}>导出当前表</Button>
        <Button size="sm" variant="primary" icon={<Upload size={13} />} loading={importing} disabled={!isAdmin} onClick={() => fileRef.current?.click()}>上传新价格表</Button>
      </div>
    </div>

    {regionId === TIANJIN_REGION_ID ? <section className="price-notice-center" aria-label="天津官方价格通知">
      <div className="price-notice-toolbar">
        <div>
          <strong>天津官方价格通知 {unreadCount ? <em className="price-notice-unread">{unreadCount} 条未读</em> : null}</strong>
          <span>
            最近成功：{syncState?.lastSuccessAt ? formatDate(syncState.lastSuccessAt, true) : '尚未成功检查'}
            {syncState?.lastFailureAt ? `；最近失败：${formatDate(syncState.lastFailureAt, true)}` : ''}
          </span>
        </div>
        <div className="price-notice-actions">
          <label className="price-auto-check">
            <input type="checkbox" checked={syncState?.autoCheckEnabled ?? true} disabled={!isAdmin || togglingAutoCheck || syncState === undefined}
              onChange={(event) => void toggleAutoCheck(event.target.checked)} />
            自动检查（约12小时一次）
          </label>
          <a className="btn btn-secondary btn-sm" href={TIANJIN_OFFICIAL_PRICE_LIST_URL} target="_blank" rel="noreferrer">
            官方列表<ExternalLink size={13} />
          </a>
          <Button size="sm" variant="primary" icon={<RefreshCw size={13} />} loading={checkingNotices} onClick={() => void runNoticeCheck(true)}>检查官方更新</Button>
        </div>
      </div>
      {noticeError || syncState?.lastError ? <Notice tone="orange">
        {noticeError || syncState?.lastError} 已有通知、参考价和本院售价均未因此改变；可打开官方原文人工核对。
      </Notice> : null}
      {sortedNotices.length ? <div className="price-notice-list">
        {sortedNotices.slice(0, 6).map((notice) => {
          const batch = notice.importedBatchId ? batchById.get(notice.importedBatchId) : undefined;
          return <article key={notice.id} className={notice.readAt ? 'price-notice-item is-read' : 'price-notice-item'}>
            <div className="price-notice-main">
              <button type="button" className="price-notice-title" onClick={() => void openNotice(notice)}>
                {!notice.readAt ? <i aria-label="未读通知" /> : null}{notice.title}
              </button>
              <span>
                发布 {notice.publishedAt || '日期待打开原文核对'}
                {notice.executionDate ? `｜正文载明执行日期 ${notice.executionDate}` : ''}
                {notice.readAt ? '｜已读' : '｜未读'}
                {batch ? `｜已导入批次 ${batch.version.slice(-12)}（${formatDate(batch.importedAt, true)}）` : '｜尚未导入价格'}
              </span>
            </div>
            <div className="price-notice-item-actions">
              <Button size="sm" variant="ghost" loading={loadingDetailId === notice.id && activeNotice?.id === notice.id} onClick={() => void openNotice(notice)}>查看附件</Button>
              <OfficialLink url={notice.url} compact>原文<ExternalLink size={12} /></OfficialLink>
            </div>
          </article>;
        })}
      </div> : <div className="price-notice-empty">
        尚未保存官方通知。点击“检查官方更新”读取公开列表；网页版受跨域限制时，请通过“官方列表”人工查看、下载并整理 Excel/CSV。
      </div>}
      <input ref={noticeFileRef} type="file" accept=".xlsx,.xls,.csv" className="native-file-input" onChange={(event) => {
        const file = event.target.files?.[0];
        const noticeId = noticeIdRef.current ?? noticeFileTarget;
        event.target.value = '';
        if (file) void handleFile(file, noticeId);
      }} />
    </section> : null}

    <div className="technical-price-stats">
      <div><span>技术及官方项目</span><b>{technicalItems.length}</b></div>
      <div><span>与{LEVEL_LABEL[level]}参考价不一致</span><b>{diffCount}</b></div>
      <div><span>当前仍为“待定价”的项目</span><b className={pendingCount ? 'price-warn' : ''}>{pendingCount}</b></div>
      <div><span>已选择可采用</span><b>{selectedEligible.length}</b></div>
    </div>

    <div className="technical-price-toolbar">
      <Field label="价格地区">
        <select className="select" aria-label="技术价格地区" value={regionId} onChange={(event) => {
          setRegionId(event.target.value as TechnicalPriceRegionId);
          setSelected(new Set());
          setPreview(null);
        }}>
          {PRICE_REGIONS.map((region) => <option key={region.id} value={region.id}>{region.name}</option>)}
        </select>
      </Field>
      <Field label="采用级别">
        <select className="select" value={level} onChange={(event) => { setLevel(Number(event.target.value) as PriceLevel); setSelected(new Set()); }}>
          {LEVELS.map((entry) => <option key={entry.value} value={entry.value}>{entry.label}</option>)}
        </select>
      </Field>
      <Field label="核对范围">
        <select className="select" value={filter} onChange={(event) => setFilter(event.target.value as typeof filter)}>
          <option value="ALL">全部技术项目</option>
          <option value="DIFF">仅当前售价与所选级别不一致</option>
          <option value="PENDING">待定价或所选级别未提供</option>
          <option value="UPLOADED">仅后续上传维护的项目</option>
        </select>
      </Field>
      <input className="input technical-price-search" value={keyword} onChange={(event) => setKeyword(event.target.value)} placeholder="项目名称 / 官方编码 / 门诊编码" />
      <Button size="sm" onClick={() => { setKeyword(''); setFilter('ALL'); }}>重置</Button>
      <div className="technical-price-batch">
        <Button size="sm" disabled={!changedRows.length} onClick={toggleAllVisible}>{allVisibleSelected ? '取消本页差异选择' : '选择本页全部差异价'}</Button>
        <Button size="sm" variant="primary" disabled={!isAdmin || !regionReady || !selectedEligible.length} onClick={() => setAdoptTarget({ ids: selectedEligible.map((item) => item.id), level, title: `批量采用${LEVEL_LABEL[level]}价格` })}>
          采用选中项目（{selectedEligible.length}）
        </Button>
      </div>
    </div>

    {priceByItem.size === 0 ? <Notice tone={regionId === TIANJIN_REGION_ID ? 'blue' : 'orange'}>
      {regionId === TIANJIN_REGION_ID
        ? '天津地区尚未导入已核验价格。请先查看下方官方通知并下载适用价目；当前不会把“原导入价目”当成天津参考价。'
        : '原导入地区暂无三档参考价；可上传现有 Excel/CSV 补充。'}
    </Notice> : null}

    <div className="charge-policy-note">
      “参考价”用于查看和核对；“当前售价”才用于划价。采用价格不会修改历史账单，也不会自动启用已停用项目。官方未给数字的项目须人工补正数，不能按 0 元正式收费。
    </div>

    <div className="charge-table-wrap technical-price-table-wrap">
      <table className="charge-table technical-price-table">
        <thead>
          <tr>
            <th className="price-check-col"><input type="checkbox" aria-label="选择本页全部差异价" checked={allVisibleSelected} onChange={toggleAllVisible} disabled={!regionReady || !changedRows.length} /></th>
            <th>项目名称 / 状态</th>
            <th>编码</th>
            <th>分类 / 单位</th>
            <th>当前售价</th>
            {([1, 2, 3] as PriceLevel[]).map((value) => <th key={value} className={value === level ? 'selected-level' : ''}>{LEVEL_LABEL[value]}参考价</th>)}
            <th>核对</th>
            <th>价格来源 / 采用记录</th>
            <th>操作</th>
          </tr>
        </thead>
        <tbody>
          {rows.length === 0 && <tr><td colSpan={11} className="charge-empty-cell">当前筛选下没有技术价格项目</td></tr>}
          {rows.map((item) => {
            const regional = priceByItem.get(item.id);
            const reference = regional?.[LEVEL_KEY[level]];
            const currentFen = Math.round(item.price * 100);
            const changed = reference !== undefined && reference !== currentFen;
            return <tr key={item.id} className={!item.active ? 'row-inactive' : undefined}>
              <td><input type="checkbox" aria-label={`选择 ${item.name}`} checked={selected.has(item.id)} disabled={!regionReady || !eligible(item)} onChange={() => toggle(item.id)} /></td>
              <td className="price-name-cell">
                <b>{item.name}</b>
                <span>
                  {item.reviewStatus === 'PRICE_PENDING' ? <em className="price-status pending">待定价</em> : null}
                  {!item.active ? <em className="price-status">已停用</em> : null}
                  {item.pricingRole && item.pricingRole !== 'BASE' ? <em className="price-status">计价子项</em> : null}
                </span>
              </td>
              <td>{item.officialCode || item.code}{item.officialCode && item.officialCode !== item.code ? <small>门诊码 {item.code}</small> : null}</td>
              <td>{categoryName.get(item.category) ?? '未分类'}<small>{item.unit}</small></td>
              <td className="price-current">{item.reviewStatus === 'PRICE_PENDING' ? <span className="charge-price-pending">待定价{item.price > 0 ? `（旧价 ¥${item.price}）` : ''}</span> : `¥${item.price.toFixed(2)}`}</td>
              {([1, 2, 3] as PriceLevel[]).map((value) => <td key={value} className={`price-reference ${value === level ? 'selected-level' : ''}`}>{yuan(regional?.[LEVEL_KEY[value]])}</td>)}
              <td>{reference === undefined ? <span className="price-status pending">待补价</span> : changed ? <span className="price-status diff">{currentFen > reference ? '当前较高' : '当前较低'}</span> : <span className="price-status same">一致</span>}</td>
              <td className="price-source">
                <span>{regional?.referencePriceVersion ? `上传 ${regional.referencePriceVersion.slice(-12)}` : regionId === LEGACY_REGION_ID ? item.priceBookVersion ?? '门诊维护' : '尚未导入来源'}</span>
                <small>{item.clinicPriceLevel ? `已采用${LEVEL_LABEL[item.clinicPriceLevel]}价${item.priceAdoptedAt ? ` · ${new Date(item.priceAdoptedAt).toLocaleDateString()}` : ''}` : '手工价/未记录级别'}</small>
              </td>
              <td><button type="button" className="charge-outline-btn" disabled={!isAdmin || !regionReady || !eligible(item)} onClick={() => setAdoptTarget({ ids: [item.id], level, title: `采用${LEVEL_LABEL[level]}价格` })}>采用</button></td>
            </tr>;
          })}
        </tbody>
      </table>
    </div>

    <ConfirmDialog
      open={!!adoptTarget}
      title={adoptTarget?.title ?? '采用价格'}
      confirmText="确认采用为本院售价"
      loading={saving}
      onClose={() => !saving && setAdoptTarget(null)}
      onConfirm={runAdopt}
    >
      <p>本次将把 <b>{adoptTarget?.ids.length ?? 0}</b> 个项目的当前售价改为所选的{LEVEL_LABEL[adoptTarget?.level ?? 1]}参考价。</p>
      <p>请确认机构级别、执行日期和当地医保政策。操作会逐项目记录审计；若任一项目价格已被他人修改，整批不写入。</p>
      <p>历史账单不变，项目启用状态和折扣配置不变。</p>
    </ConfirmDialog>

    <Modal
      open={!!activeNotice}
      onClose={() => setActiveNotice(null)}
      title={activeNotice?.title ?? '官方价格通知'}
      width={720}
      description={activeNotice ? `发布日期：${activeNotice.publishedAt || '待核对'}${activeNotice.executionDate ? `；正文执行日期：${activeNotice.executionDate}` : ''}` : ''}
      footer={<>
        <Button onClick={() => setActiveNotice(null)}>关闭</Button>
        {activeNotice && !activeNotice.readAt ? <Button onClick={() => void markOfficialNoticeRead(activeNotice.id).then(setActiveNotice)}>标为已读</Button> : null}
        {activeNotice ? <OfficialLink className="btn btn-secondary btn-md" url={activeNotice.url}>打开官方原文<ExternalLink size={14} /></OfficialLink> : null}
      </>}
    >
      {activeNotice ? <div className="price-notice-detail">
        <Notice tone="blue">
          这里只保存官方通知索引和附件入口。“已读”不代表已核对或采用；“已导入”只表示参考价进入当前地区价格库，仍需人工选择级别并确认采用为本院售价。
        </Notice>
        <div className="price-attachment-list">
          {activeNotice.attachments.length ? activeNotice.attachments.map((attachment) => <article key={attachment.url}>
            <span className="price-attachment-icon">{attachment.fileType === 'PDF' ? <FileText size={20} /> : <FileSpreadsheet size={20} />}</span>
            <div>
              <b>{attachment.name}</b>
              <span>{attachment.fileType ?? '附件'}｜仅允许打开天津医保局官方 HTTPS 地址</span>
              {attachment.fileType === 'PDF' ? <small>PDF 不自动识别表格。请下载后用正式阅读/表格工具核对，整理为标准 Excel/CSV 再导入。</small> : null}
              {['XLSX', 'XLS', 'CSV'].includes(attachment.fileType ?? '') ? <small>下载后请核对适用项目类别、机构级别、执行日期和除外内容；导入仍会逐行预检。</small> : null}
            </div>
            <div className="price-attachment-actions">
              <OfficialLink className="btn btn-secondary btn-sm" url={attachment.url}>打开/下载<ExternalLink size={12} /></OfficialLink>
              {['XLSX', 'XLS', 'CSV'].includes(attachment.fileType ?? '') && isAdmin
                ? <Button size="sm" variant="primary" onClick={() => chooseNoticeSpreadsheet(activeNotice)}>选择已下载表格预检</Button>
                : null}
            </div>
          </article>) : <div className="price-notice-empty">
            {loadingDetailId === activeNotice.id ? '正在读取官方附件目录…' : '未读取到附件。请打开官方原文下载；网页版跨域受限时，附件读取可能失败。'}
          </div>}
        </div>
        {activeNotice.importedBatchId && batchById.get(activeNotice.importedBatchId) ? <Notice tone="green">
          已关联导入批次：{batchById.get(activeNotice.importedBatchId)?.fileName}，导入时间 {formatDate(batchById.get(activeNotice.importedBatchId)?.importedAt, true)}。这不是“已采用为本院售价”。
        </Notice> : null}
      </div> : null}
    </Modal>

    <Modal
      open={!!preview}
      onClose={() => !saving && setPreview(null)}
      title={`新价格表预检 · ${preview ? priceRegionName(preview.regionId) : ''}`}
      width={900}
      description={preview ? `${priceRegionName(preview.regionId)}｜${preview.noticeId ? '关联官方通知｜' : ''}${preview.fileName}｜识别 ${preview.rows.length} 行；更新参考价 ${preview.updateCount}，新增 ${preview.createCount}，错误 ${preview.errorCount}。` : ''}
      footer={<>
        <Button onClick={() => setPreview(null)} disabled={saving}>取消</Button>
        <Button variant="primary" loading={saving} disabled={!preview || preview.errorCount > 0 || (!preview.updateCount && !preview.createCount)} onClick={() => void confirmImport()}>
          确认写入价格档案
        </Button>
      </>}
    >
      {preview && <div className="price-import-preview">
        {preview.errorCount > 0 ? <Notice tone="orange">有 {preview.errorCount} 行存在错误或歧义。为避免误改，当前整批不能导入；请按下方原因修正文件后重新上传。</Notice> : <Notice tone="green">预检通过。确认后只写入三档参考价、来源和说明；已有项目的当前售价、编码、启用状态、折扣均不改变。</Notice>}
        <div className="price-import-rows">
          <table className="charge-table">
            <thead><tr><th>行号</th><th>项目</th><th>匹配</th><th>一级</th><th>二级</th><th>三级</th><th>结果 / 原因</th></tr></thead>
            <tbody>{preview.rows.map((row) => <tr key={row.rowNumber} className={row.action === 'ERROR' ? 'price-import-error' : undefined}>
              <td>{row.rowNumber}</td><td>{row.name}<small>{row.officialCode}</small></td><td>{row.matchedName ?? (row.action === 'CREATE' ? '新增待定价项目' : '—')}</td>
              <td>{yuan(row.level1Fen)}</td><td>{yuan(row.level2Fen)}</td><td>{yuan(row.level3Fen)}</td>
              <td>{row.action === 'UPDATE' ? '更新参考价' : row.action === 'CREATE' ? '新增，不自动启用' : row.action === 'SKIP' ? `跳过：${row.message}` : row.message}</td>
            </tr>)}</tbody>
          </table>
        </div>
      </div>}
    </Modal>
  </div>;
}
