import React, { useEffect, useMemo, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  CheckCheck, ChevronDown, Download, FilterX,
  Images, Search, UploadCloud, UserRoundPlus, X,
} from 'lucide-react';
import { db } from '@/data/db';
import { ASSET_CATEGORY, ASSET_FILTER_TABS } from '@/domain/labels';
import type { ClinicalAsset } from '@/domain/types';
import { getAssetBlob, matchAssetToPatient, removeAsset } from '@/services/assetService';
import { downloadBlob, formatBytes } from '@/services/id';
import { useSession } from '@/services/session';
import { Button, EmptyState, Field, Modal, Notice, useToast } from '@/components/ui';
import { PatientSelect } from '@/components/PatientSelect';
import { AssetUploadModal } from '@/components/AssetUploadModal';
import { AssetGalleryCard } from '@/components/AssetGalleryCard';
import { AssetPreviewModal } from '@/components/AssetPreviewModal';
import { DateTimePicker } from '@/components/DateTimePicker';
import {
  countImagingCategories, DEFAULT_IMAGING_FILTERS, filterImagingAssets,
  type ImagingSortKey,
} from '@/services/imagingGalleryService';
import { getAiPreferences } from '@/services/aiAssistantService';

const PAGE_SIZE = 60;

export function AssetsPage() {
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const { currentUser } = useSession();
  const { toast } = useToast();
  const aiDefaultsAppliedRef = React.useRef(false);
  const [uploadOpen, setUploadOpen] = useState(false);
  const [uploadPreset, setUploadPreset] = useState<{ patientId?: string; encounterId?: string }>({});
  const [category, setCategory] = useState(params.get('category') ?? 'ALL');
  const [patientFilter, setPatientFilter] = useState(params.get('patientId') ?? 'ALL');
  const [keyword, setKeyword] = useState('');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [sort, setSort] = useState<ImagingSortKey>(DEFAULT_IMAGING_FILTERS.sort);
  const [previewId, setPreviewId] = useState<string>();
  const [importedPreview, setImportedPreview] = useState<ClinicalAsset>();
  const [matchAsset, setMatchAsset] = useState<ClinicalAsset>();
  const [matchPatientId, setMatchPatientId] = useState<string>();
  const [deleteTargets, setDeleteTargets] = useState<ClinicalAsset[]>([]);
  const [deleteReason, setDeleteReason] = useState('');
  const [batchMode, setBatchMode] = useState<'download' | 'remove' | null>(null);
  const [batchIds, setBatchIds] = useState<Set<string>>(new Set());
  const [batchMenuOpen, setBatchMenuOpen] = useState(false);
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE);
  const [downloading, setDownloading] = useState(false);
  const [deleting, setDeleting] = useState(false);

  const assets = useLiveQuery(() => db.assets.filter((a) => !a.deletedAt).reverse().sortBy('createdAt'), [], []) ?? [];
  const patients = useLiveQuery(() => db.patients.toArray(), [], []) ?? [];
  const activePatients = patients.filter((item) => !item.deletedAt && item.status !== 'MERGED');
  const patientMap = useMemo(() => new Map(patients.map((p) => [p.id, p])), [patients]);

  useEffect(() => {
    const categoryParam = params.get('category');
    if (categoryParam) setCategory(categoryParam);
    const patientParam = params.get('patientId');
    if (patientParam && params.get('upload') !== '1') setPatientFilter(patientParam);
    if (params.get('upload') === '1') {
      setUploadPreset({ patientId: params.get('patientId') ?? undefined, encounterId: params.get('encounterId') ?? undefined });
      setUploadOpen(true);
      const next = new URLSearchParams(params);
      next.delete('upload'); next.delete('patientId'); next.delete('encounterId');
      setParams(next, { replace: true });
    }
  }, [params, setParams]);

  // 首次直接进入时应用个人默认分类；带 URL 条件的 AI 导航和业务下钻优先。
  useEffect(() => {
    if (!currentUser || aiDefaultsAppliedRef.current || params.toString()) return;
    aiDefaultsAppliedRef.current = true;
    void getAiPreferences(currentUser.id).then((preferences) => {
      const defaultCategory = preferences.defaultFilters.assets.category;
      if (defaultCategory && defaultCategory !== 'ALL') setCategory(defaultCategory);
    });
  }, [currentUser?.id, params]);

  const filtered = useMemo(() => filterImagingAssets(assets, {
    ...DEFAULT_IMAGING_FILTERS, category, patientId: patientFilter, keyword, dateFrom, dateTo, sort,
  }, patientMap), [assets, category, patientFilter, keyword, dateFrom, dateTo, sort, patientMap]);
  const categoryCounts = useMemo(() => countImagingCategories(assets), [assets]);
  const previewAsset = previewId ? assets.find((asset) => asset.id === previewId) ?? (importedPreview?.id === previewId ? importedPreview : undefined) : undefined;
  const unmatchedCount = assets.filter((asset) => asset.status === 'NEEDS_MATCH' || !asset.patientId).length;
  const totalBytes = assets.reduce((sum, asset) => sum + (asset.size || 0), 0);
  const hasFilters = category !== 'ALL' || patientFilter !== 'ALL' || !!keyword.trim() || !!dateFrom || !!dateTo;

  useEffect(() => {
    setVisibleCount(PAGE_SIZE);
  }, [category, patientFilter, keyword, dateFrom, dateTo, sort]);

  useEffect(() => {
    if (!previewId) return;
    if (assets.some((asset) => asset.id === previewId)) setImportedPreview(undefined);
    if (importedPreview?.id === previewId && !assets.some((asset) => asset.id === previewId)) return;
    if (!filtered.some((asset) => asset.id === previewId)) setPreviewId(undefined);
  }, [assets, filtered, importedPreview, previewId]);

  useEffect(() => {
    if (!batchIds.size) return;
    const available = new Set(filtered.map((asset) => asset.id));
    setBatchIds((previous) => {
      const next = new Set(Array.from(previous).filter((id) => available.has(id)));
      return next.size === previous.size ? previous : next;
    });
  }, [filtered, batchIds.size]);

  const openUpload = () => { setUploadPreset({}); setUploadOpen(true); };
  const resetFilters = () => {
    setCategory('ALL'); setPatientFilter('ALL'); setKeyword(''); setDateFrom(''); setDateTo('');
    setSort(DEFAULT_IMAGING_FILTERS.sort);
  };
  const exitBatch = () => { setBatchMode(null); setBatchIds(new Set()); setBatchMenuOpen(false); };
  const toggleBatch = (id: string) => setBatchIds((previous) => {
    const next = new Set(previous);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });
  const toggleSelectAll = () => {
    setBatchIds((previous) => previous.size === filtered.length
      ? new Set()
      : new Set(filtered.map((asset) => asset.id)));
  };

  const download = async (asset: ClinicalAsset) => {
    try {
      const blob = await getAssetBlob(asset);
      if (!blob) throw new Error('原始文件 Blob 不存在，请从备份恢复');
      downloadBlob(blob, asset.fileName);
    } catch (error) {
      toast(error instanceof Error ? error.message : '下载失败', 'error');
    }
  };

  const downloadSelected = async () => {
    const targets = assets.filter((asset) => batchIds.has(asset.id));
    if (!targets.length) { toast('请先勾选要下载的影像', 'info'); return; }
    setDownloading(true);
    let count = 0;
    for (const asset of targets) {
      const blob = await getAssetBlob(asset);
      if (blob) { downloadBlob(blob, asset.fileName); count += 1; }
    }
    setDownloading(false);
    toast(count === targets.length ? `已下载 ${count} 个文件` : `已下载 ${count} 个文件，${targets.length - count} 个原件缺失`, count === targets.length ? 'success' : 'info');
    exitBatch();
  };

  const confirmMatch = async () => {
    if (!matchAsset || !matchPatientId || !currentUser) return;
    try {
      await matchAssetToPatient(matchAsset.id, matchPatientId, undefined, currentUser.id);
      toast('资料已关联到患者');
      setMatchAsset(undefined); setMatchPatientId(undefined);
    } catch (error) {
      toast(error instanceof Error ? error.message : '关联失败', 'error');
    }
  };

  const openRemove = (targets: ClinicalAsset[]) => {
    if (!targets.length) return;
    setPreviewId(undefined);
    setDeleteTargets(targets);
    setDeleteReason('');
  };

  const confirmDelete = async () => {
    if (!deleteTargets.length || !deleteReason.trim() || !currentUser) {
      toast('请填写移除原因', 'error');
      return;
    }
    setDeleting(true);
    try {
      for (const asset of deleteTargets) await removeAsset(asset.id, deleteReason, currentUser.id);
      toast(`已标记移除 ${deleteTargets.length} 项资料，原件与审计记录保留`);
      setDeleteTargets([]); setDeleteReason(''); setPreviewId(undefined); exitBatch();
    } catch (error) {
      toast(error instanceof Error ? error.message : '移除失败', 'error');
    } finally {
      setDeleting(false);
    }
  };

  return <div className="imaging-page">
    <header className="imaging-page-head">
      <div>
        <h1>影像管理</h1>
        <p>集中查看全景片、小牙片、CBCT、口内照片与技加工模型，原始文件保存在本机。</p>
      </div>
      <div className="imaging-summary" aria-label="影像资料统计">
        <span><strong>{assets.length}</strong> 项资料</span>
        <span><strong>{categoryCounts.PANORAMIC + categoryCounts.PERIAPICAL + categoryCounts.CEPHALOGRAM}</strong> 张牙片</span>
        <span><strong>{unmatchedCount}</strong> 项待关联</span>
        <span><strong>{formatBytes(totalBytes)}</strong> 本地占用</span>
      </div>
    </header>

    <section className="imaging-toolbar" aria-label="影像筛选与批量操作">
      <div className="imaging-toolbar-row">
        <div className="imaging-actions">
          <Button size="sm" variant="primary" icon={<UploadCloud size={14} />} onClick={openUpload}>影像上传</Button>
          <button type="button" className="imaging-capture-btn" title="查看影像设备接入方式，或导入设备导出的文件" onClick={() => navigate('/management/integrations')}>影像采集 / 设备接入</button>
          <div className="imaging-batch-wrap">
            <button type="button" className="imaging-batch-btn" onClick={() => setBatchMenuOpen((open) => !open)} aria-expanded={batchMenuOpen}>
              批量操作 <ChevronDown size={13} />
            </button>
            {batchMenuOpen && <div className="imaging-batch-menu">
              <button type="button" onClick={() => { setBatchMode('download'); setBatchIds(new Set()); setBatchMenuOpen(false); }}>批量下载</button>
              <button type="button" onClick={() => { setBatchMode('remove'); setBatchIds(new Set()); setBatchMenuOpen(false); }}>批量移除</button>
            </div>}
          </div>
          {batchMode && <div className="imaging-batch-bar">
            <button type="button" className="imaging-select-all" onClick={toggleSelectAll}>
              <CheckCheck size={13} />{batchIds.size === filtered.length && filtered.length ? '取消全选' : '选择全部'}
            </button>
            <span>已选 {batchIds.size} 项</span>
            <button type="button" disabled={!batchIds.size || downloading} onClick={batchMode === 'download' ? downloadSelected : () => openRemove(assets.filter((asset) => batchIds.has(asset.id)))}>
              {batchMode === 'download' ? '下载所选' : '移除所选'}
            </button>
            <button type="button" onClick={exitBatch} aria-label="退出批量操作"><X size={13} /></button>
          </div>}
        </div>
        <div className="imaging-category-tabs" role="tablist" aria-label="影像分类筛选">
          {ASSET_FILTER_TABS.map((item) => <button
            key={item.id}
            type="button"
            role="tab"
            aria-selected={category === item.id}
            className={category === item.id ? 'active' : ''}
            onClick={() => setCategory(item.id)}
          >{item.label}<span>{categoryCounts[item.id] ?? 0}</span></button>)}
        </div>
      </div>

      <div className="imaging-query-row">
        <div className="search-box imaging-search">
          <Search size={15} />
          <input className="input" value={keyword} onChange={(event) => setKeyword(event.target.value)} placeholder="搜索患者 / 病历号 / 影像名称 / 牙位 / 备注" aria-label="搜索影像" />
          {keyword && <button type="button" onClick={() => setKeyword('')} aria-label="清空搜索"><X size={13} /></button>}
        </div>
        <select className="select imaging-patient-select" value={patientFilter} onChange={(event) => setPatientFilter(event.target.value)} aria-label="所属患者">
          <option value="ALL">全部患者</option>
          <option value="UNMATCHED">仅待关联</option>
          {activePatients.map((patient) => <option key={patient.id} value={patient.id}>{patient.name} · {patient.chartNo}</option>)}
        </select>
        <label className="imaging-date-field"><span>从</span><DateTimePicker trigger="input" className="input" value={dateFrom} max={dateTo || undefined} onChange={setDateFrom} aria-label="检查日期起" /></label>
        <label className="imaging-date-field"><span>至</span><DateTimePicker trigger="input" className="input" value={dateTo} min={dateFrom || undefined} onChange={setDateTo} aria-label="检查日期止" /></label>
        <select className="select imaging-sort-select" value={sort} onChange={(event) => setSort(event.target.value as ImagingSortKey)} aria-label="影像排序">
          <option value="examined-desc">检查日期：最新</option>
          <option value="examined-asc">检查日期：最早</option>
          <option value="created-desc">导入时间：最新</option>
          <option value="title">按影像名称</option>
        </select>
        {hasFilters && <button type="button" className="imaging-reset-btn" onClick={resetFilters}><FilterX size={14} />清除筛选</button>}
      </div>
    </section>

    <section className="imaging-library" aria-label="影像资料列表">
      <div className="imaging-library-head">
        <div>
          <strong>{category === 'ALL' ? '全部影像' : ASSET_FILTER_TABS.find((item) => item.id === category)?.label}</strong>
          <span>共 {filtered.length} 项{hasFilters ? `，已从 ${assets.length} 项中筛选` : ''}</span>
        </div>
        {unmatchedCount > 0 && <button type="button" className="imaging-unmatched-link" onClick={() => setPatientFilter('UNMATCHED')}>
          <UserRoundPlus size={14} />{unmatchedCount} 项资料待关联患者
        </button>}
      </div>

      {filtered.length ? <>
        <div className="imaging-grid">
          {filtered.slice(0, visibleCount).map((asset) => {
            const patient = asset.patientId ? patientMap.get(asset.patientId) : undefined;
            return <AssetGalleryCard
              key={asset.id}
              asset={asset}
              patient={patient}
              selectionMode={!!batchMode}
              selected={batchIds.has(asset.id)}
              onOpen={() => setPreviewId(asset.id)}
              onToggleSelect={() => toggleBatch(asset.id)}
              onDownload={() => download(asset)}
              onMatch={() => { setMatchAsset(asset); setMatchPatientId(undefined); }}
            />;
          })}
        </div>
        {filtered.length > visibleCount && <div className="imaging-load-more">
          <span>已显示 {Math.min(visibleCount, filtered.length)} / {filtered.length} 项</span>
          <Button size="sm" onClick={() => setVisibleCount((count) => count + PAGE_SIZE)}>加载更多</Button>
        </div>}
      </> : assets.length ? <EmptyState
        icon={<FilterX size={30} />}
        title="没有符合筛选条件的影像"
        description="可更换分类、患者或检查日期，也可以清除全部筛选后查看完整资料。"
        action={<Button size="sm" onClick={resetFilters}>清除筛选</Button>}
      /> : <EmptyState
        icon={<Images size={34} strokeWidth={1.4} />}
        title="暂无影像资料"
        description="点击「影像上传」导入全景片、小牙片、CBCT、口内照片、PDF 或三维模型。文件仅保存在本机，不会上传到外部服务器。"
        action={<Button size="sm" variant="primary" icon={<UploadCloud size={14} />} onClick={openUpload}>上传第一张影像</Button>}
      />}
    </section>

    <AssetUploadModal
      open={uploadOpen}
      onClose={() => setUploadOpen(false)}
      presetPatientId={uploadPreset.patientId}
      presetEncounterId={uploadPreset.encounterId}
      onImported={(asset) => {
        setCategory('ALL');
        setPatientFilter('ALL');
        setKeyword('');
        setDateFrom('');
        setDateTo('');
        setImportedPreview(asset);
        setPreviewId(asset.id);
      }}
    />

    <AssetPreviewModal
      onClose={() => { setPreviewId(undefined); setImportedPreview(undefined); }}
      asset={previewAsset}
      assets={filtered}
      patient={previewAsset?.patientId ? patientMap.get(previewAsset.patientId) : undefined}
      onNavigate={(target) => setPreviewId(target.id)}
      onDownload={download}
      onRemove={(asset) => openRemove([asset])}
      onMatch={(asset) => { setPreviewId(undefined); setMatchAsset(asset); setMatchPatientId(undefined); }}
      onOpenPatient={(patientId) => navigate(`/patients/${patientId}?tab=assets`)}
    />

    <Modal open={!!matchAsset} onClose={() => setMatchAsset(undefined)} title="关联到患者" width={580}
      description={matchAsset ? `${matchAsset.fileName}；关联前请核对患者姓名、门诊号与检查日期。` : ''}
      footer={<><Button onClick={() => setMatchAsset(undefined)}>取消</Button><Button variant="primary" disabled={!matchPatientId} onClick={confirmMatch}>确认关联</Button></>}>
      <PatientSelect value={matchPatientId} onChange={setMatchPatientId} />
    </Modal>

    <Modal open={deleteTargets.length > 0} onClose={() => !deleting && setDeleteTargets([])} title={deleteTargets.length > 1 ? `移除 ${deleteTargets.length} 项影像` : '移除影像'} width={500}
      footer={<><Button disabled={deleting} onClick={() => setDeleteTargets([])}>取消</Button><Button variant="danger" loading={deleting} onClick={confirmDelete}>确认移除</Button></>}>
      <Notice tone="red">仅将资料标记为移除并从常规列表隐藏，原始文件和审计记录保留。请填写原因，避免误删医疗资料。</Notice>
      {deleteTargets.length === 1 && <p className="imaging-delete-file">{deleteTargets[0].title} · {deleteTargets[0].fileName}</p>}
      <div style={{ marginTop: 14 }}><Field label="移除原因" required><textarea className="textarea" value={deleteReason} onChange={(event) => setDeleteReason(event.target.value)} placeholder="如：患者身份确认错误 / 重复导入" /></Field></div>
    </Modal>
  </div>;
}
