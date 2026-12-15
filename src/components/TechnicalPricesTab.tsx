import { useMemo, useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { Download, Upload } from 'lucide-react';
import { db } from '@/data/db';
import type { TreatmentItem } from '@/domain/types';
import { todayLocal } from '@/services/id';
import { useSession } from '@/services/session';
import { Button, ConfirmDialog, Field, Modal, Notice, useToast } from '@/components/ui';
import {
  adoptTechnicalPrices, buildPriceImportPreview, commitPriceImport,
  type PriceImportPreview, type PriceLevel,
} from '@/services/technicalPriceService';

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

export function TechnicalPricesTab() {
  const { currentUser, isAdmin } = useSession();
  const { toast } = useToast();
  const items = useLiveQuery(() => db.treatmentItems.toArray(), [], []) ?? [];
  const categories = useLiveQuery(() => db.chargeCategories.toArray(), [], []) ?? [];
  const [level, setLevel] = useState<PriceLevel>(1);
  const [keyword, setKeyword] = useState('');
  const [filter, setFilter] = useState<'ALL' | 'DIFF' | 'PENDING' | 'UPLOADED'>('ALL');
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [saving, setSaving] = useState(false);
  const [adoptTarget, setAdoptTarget] = useState<{ ids: string[]; level: PriceLevel; title: string } | null>(null);
  const [importing, setImporting] = useState(false);
  const [preview, setPreview] = useState<PriceImportPreview | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const categoryName = useMemo(() => new Map(categories.map((category) => [category.id, category.name])), [categories]);
  const technicalItems = useMemo(() => items.filter(isTechnical), [items]);
  const rows = useMemo(() => technicalItems.filter((item) => {
    const reference = item[LEVEL_KEY[level]];
    if (keyword.trim()) {
      const query = keyword.trim().toLowerCase();
      if (!item.name.toLowerCase().includes(query) && !item.code.toLowerCase().includes(query)
        && !item.officialCode?.toLowerCase().includes(query)) return false;
    }
    if (filter === 'DIFF') return reference !== undefined && Math.round(item.price * 100) !== reference;
    if (filter === 'PENDING') return item.reviewStatus === 'PRICE_PENDING' || reference === undefined;
    if (filter === 'UPLOADED') return !!item.referencePriceVersion;
    return true;
  }).sort((left, right) => left.sortOrder - right.sortOrder), [technicalItems, level, keyword, filter]);

  const eligible = (item: TreatmentItem) => {
    const priceFen = item[LEVEL_KEY[level]];
    return Number.isInteger(priceFen) && (priceFen ?? 0) > 0;
  };
  const changedRows = rows.filter((item) => eligible(item) && Math.round(item.price * 100) !== item[LEVEL_KEY[level]]);
  const selectedEligible = rows.filter((item) => selected.has(item.id) && eligible(item));
  const allVisibleSelected = changedRows.length > 0 && changedRows.every((item) => selected.has(item.id));
  const pendingCount = technicalItems.filter((item) => item.reviewStatus === 'PRICE_PENDING').length;
  const diffCount = technicalItems.filter((item) => {
    const reference = item[LEVEL_KEY[level]];
    return reference !== undefined && reference > 0 && Math.round(item.price * 100) !== reference;
  }).length;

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
    if (!currentUser || !adoptTarget) return;
    setSaving(true);
    try {
      const byId = new Map(items.map((item) => [item.id, item]));
      const selections = adoptTarget.ids.map((id) => {
        const item = byId.get(id);
        const priceFen = item?.[LEVEL_KEY[adoptTarget.level]];
        if (!item || priceFen === undefined) throw new Error('项目或参考价已变化，请关闭窗口并刷新后重试。');
        return { id, expectedPrice: item.price, priceFen };
      });
      const count = await adoptTechnicalPrices(selections, adoptTarget.level, currentUser.id);
      toast(`已采用${LEVEL_LABEL[adoptTarget.level]}价格 ${count} 项；历史账单未改动。`);
      setSelected(new Set());
      setAdoptTarget(null);
    } catch (error) {
      toast(error instanceof Error ? error.message : '采用价格失败，整批未修改', 'error');
    } finally {
      setSaving(false);
    }
  }

  async function handleFile(file: File): Promise<void> {
    setImporting(true);
    try {
      if (!currentUser) throw new Error('登录状态已失效，请重新登录。');
      const result = await buildPriceImportPreview(file, currentUser.id);
      setPreview(result);
    } catch (error) {
      toast(error instanceof Error ? error.message : '读取价格表失败', 'error');
    } finally {
      setImporting(false);
    }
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
    const headers = ['官方编码', '项目名称', '单位', '一级价格', '二级价格', '三级价格', '来源行', '分类', '计价说明', '除外内容'];
    const data = rows.map((item) => [
      item.officialCode || item.code, item.name, item.unit,
      ...([1, 2, 3] as PriceLevel[]).map((value) => item[LEVEL_KEY[value]] === undefined ? '' : ((item[LEVEL_KEY[value]] ?? 0) / 100).toFixed(2)),
      item.sourceRow ?? '', categoryName.get(item.category) ?? '', item.pricingNote ?? '', item.exclusions ?? '',
    ]);
    downloadBlobCsv(headers, data, `技术价格参考表-${LEVEL_LABEL[level]}-${todayLocal()}.csv`);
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
        <strong>技术价格库</strong>
        <span>内置版本 2026-12-14-v5；上传新表只更新参考价，需确认后才采用为本院售价。</span>
      </div>
      <div className="technical-price-actions">
        <Button size="sm" icon={<Download size={13} />} onClick={downloadTemplate}>下载导入模板</Button>
        <Button size="sm" icon={<Download size={13} />} onClick={exportCurrent}>导出当前表</Button>
        <Button size="sm" variant="primary" icon={<Upload size={13} />} loading={importing} disabled={!isAdmin} onClick={() => fileRef.current?.click()}>上传新价格表</Button>
        <input ref={fileRef} type="file" accept=".xlsx,.xls,.csv" className="native-file-input" onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = '';
          if (file) void handleFile(file);
        }} />
      </div>
    </div>

    <div className="technical-price-stats">
      <div><span>技术及官方项目</span><b>{technicalItems.length}</b></div>
      <div><span>与{LEVEL_LABEL[level]}参考价不一致</span><b>{diffCount}</b></div>
      <div><span>当前仍为“待定价”的项目</span><b className={pendingCount ? 'price-warn' : ''}>{pendingCount}</b></div>
      <div><span>已选择可采用</span><b>{selectedEligible.length}</b></div>
    </div>

    <div className="technical-price-toolbar">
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
        <Button size="sm" variant="primary" disabled={!isAdmin || !selectedEligible.length} onClick={() => setAdoptTarget({ ids: selectedEligible.map((item) => item.id), level, title: `批量采用${LEVEL_LABEL[level]}价格` })}>
          采用选中项目（{selectedEligible.length}）
        </Button>
      </div>
    </div>

    <div className="charge-policy-note">
      “参考价”用于查看和核对；“当前售价”才用于划价。采用价格不会修改历史账单，也不会自动启用已停用项目。官方未给数字的项目须人工补正数，不能按 0 元正式收费。
    </div>

    <div className="charge-table-wrap technical-price-table-wrap">
      <table className="charge-table technical-price-table">
        <thead>
          <tr>
            <th className="price-check-col"><input type="checkbox" aria-label="选择本页全部差异价" checked={allVisibleSelected} onChange={toggleAllVisible} disabled={!changedRows.length} /></th>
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
            const reference = item[LEVEL_KEY[level]];
            const currentFen = Math.round(item.price * 100);
            const changed = reference !== undefined && reference !== currentFen;
            return <tr key={item.id} className={!item.active ? 'row-inactive' : undefined}>
              <td><input type="checkbox" aria-label={`选择 ${item.name}`} checked={selected.has(item.id)} disabled={!eligible(item)} onChange={() => toggle(item.id)} /></td>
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
              {([1, 2, 3] as PriceLevel[]).map((value) => <td key={value} className={`price-reference ${value === level ? 'selected-level' : ''}`}>{yuan(item[LEVEL_KEY[value]])}</td>)}
              <td>{reference === undefined ? <span className="price-status pending">待补价</span> : changed ? <span className="price-status diff">{currentFen > reference ? '当前较高' : '当前较低'}</span> : <span className="price-status same">一致</span>}</td>
              <td className="price-source">
                <span>{item.referencePriceVersion ? `上传 ${item.referencePriceVersion.slice(-12)}` : item.priceBookVersion ?? '门诊维护'}</span>
                <small>{item.clinicPriceLevel ? `已采用${LEVEL_LABEL[item.clinicPriceLevel]}价${item.priceAdoptedAt ? ` · ${new Date(item.priceAdoptedAt).toLocaleDateString()}` : ''}` : '手工价/未记录级别'}</small>
              </td>
              <td><button type="button" className="charge-outline-btn" disabled={!isAdmin || !eligible(item)} onClick={() => setAdoptTarget({ ids: [item.id], level, title: `采用${LEVEL_LABEL[level]}价格` })}>采用</button></td>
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
      open={!!preview}
      onClose={() => !saving && setPreview(null)}
      title="新价格表预检"
      width={900}
      description={preview ? `${preview.fileName}｜识别 ${preview.rows.length} 行；更新参考价 ${preview.updateCount}，新增 ${preview.createCount}，错误 ${preview.errorCount}。` : ''}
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
