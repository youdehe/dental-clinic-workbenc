import { useEffect, useMemo, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  ArrowLeftRight, CalendarDays, Camera, Check, CheckCircle2, ChevronRight, ClipboardList,
  Download, Eye, FileText, FolderOpen, History, Images, Presentation, Printer, Search, ShieldCheck,
  Stethoscope, UserRound, XCircle,
} from 'lucide-react';
import { db } from '@/data/db';
import { ASSET_CATEGORY, ENCOUNTER_STATUS, VISIT_TYPE_LABELS } from '@/domain/labels';
import type { Tone } from '@/components/ui';
import type { ClinicalAsset } from '@/domain/types';
import { useSession } from '@/services/session';
import { ageFromBirthDate, downloadBlob, formatDate } from '@/services/id';
import { getAssetBlob } from '@/services/assetService';
import {
  buildCaseChecklist, caseSummaryText, filterCasePatients, isVisibleAsset,
  listCasePatients, loadCasePresentation, recordCaseExport,
  type CasePresentationData,
} from '@/services/casePresentationService';
import { Badge, Button, Card, EmptyState, Notice, PageHeader, useToast } from '@/components/ui';
import { AssetViewer } from '@/components/AssetViewer';
import { AssetPreviewModal } from '@/components/AssetPreviewModal';
import { CaseDeckModal } from '@/components/CaseDeckModal';

export function CasePresentationPage() {
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const { currentUser, can } = useSession();
  const { toast } = useToast();
  const canViewPatients = can('module.patients');
  const canViewEncounters = can('module.encounters');
  const canViewAssets = can('module.imaging');
  const canViewFollowUps = can('module.followUps');
  const canViewLab = can('module.lab');
  const canExport = can('action.casePresentationExport');
  const [keyword, setKeyword] = useState('');
  const [onlyWithAssets, setOnlyWithAssets] = useState(false);
  const [selectedId, setSelectedId] = useState(params.get('patientId') ?? '');
  const [loading, setLoading] = useState(false);
  const [data, setData] = useState<CasePresentationData>();
  const [activeTab, setActiveTab] = useState<'timeline' | 'visits' | 'assets'>('timeline');
  const [leftAssetId, setLeftAssetId] = useState('');
  const [rightAssetId, setRightAssetId] = useState('');
  const [previewAsset, setPreviewAsset] = useState<ClinicalAsset>();
  const [exporting, setExporting] = useState(false);
  const [deckOpen, setDeckOpen] = useState(false);
  const patientsVersion = useLiveQuery(() => db.encounters.count(), [], 0);
  const assetsVersion = useLiveQuery(() => db.assets.count(), [], 0);
  const caseList = useLiveQuery(() => listCasePatients({ encounters: canViewEncounters, assets: canViewAssets }), [patientsVersion, assetsVersion, canViewEncounters, canViewAssets], []);
  const filtered = useMemo(() => filterCasePatients(caseList, keyword, onlyWithAssets), [caseList, keyword, onlyWithAssets]);
  const checklist = useMemo(() => data ? buildCaseChecklist(data) : [], [data]);

  useEffect(() => {
    const queryId = params.get('patientId');
    if (queryId && queryId !== selectedId) setSelectedId(queryId);
  }, [params, selectedId]);

  useEffect(() => {
    if (!selectedId) { setData(undefined); return; }
    let alive = true;
    setLoading(true);
    void loadCasePresentation(selectedId, {
      encounters: canViewEncounters, assets: canViewAssets,
      followUps: canViewFollowUps, labOrders: canViewLab,
    }).then((result) => {
      if (alive) setData(result);
    }).catch((error: unknown) => {
      if (alive) toast(error instanceof Error ? error.message : '读取病例失败', 'error');
    }).finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
    // can* 来自当前操作员权限，切换账号时需重新聚合。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedId, patientsVersion, assetsVersion, canViewEncounters, canViewAssets, canViewFollowUps, canViewLab, toast]);

  useEffect(() => {
    if (!data?.assets.length) { setLeftAssetId(''); setRightAssetId(''); return; }
    setLeftAssetId((before) => data.assets.some((asset) => asset.id === before) ? before : data.assets[data.assets.length - 1]?.id ?? '');
    setRightAssetId((before) => data.assets.some((asset) => asset.id === before) ? before : data.assets[0]?.id ?? '');
  }, [data?.patient.id, data?.assets]);

  const selectPatient = (patientId: string) => {
    setSelectedId(patientId);
    setParams(patientId ? { patientId } : {}, { replace: true });
  };

  const download = async (asset: ClinicalAsset) => {
    try {
      const blob = await getAssetBlob(asset);
      if (!blob) throw new Error('原始文件不存在，请从备份恢复');
      downloadBlob(blob, asset.fileName);
    } catch (error) { toast(error instanceof Error ? error.message : '下载失败', 'error'); }
  };

  const exportSummary = async (print: boolean) => {
    if (!data || !currentUser) return;
    setExporting(true);
    try {
      const text = caseSummaryText(data, checklist, currentUser.name);
      if (print) {
        const preview = window.open('', '_blank', 'width=980,height=760');
        if (!preview) throw new Error('浏览器阻止了打印窗口，请允许弹出窗口');
        preview.document.write(`<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>${data.patient.name} · 病例核对摘要</title><style>body{font:13px/1.8 "Microsoft YaHei",sans-serif;color:#263f36;max-width:900px;margin:30px auto;padding:0 24px;white-space:pre-wrap}h1{font-size:22px}@media print{body{margin:0}}</style></head><body>${text.replace(/[&<>]/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[char]!)}</body></html>`);
        preview.document.close();
        preview.focus();
        setTimeout(() => preview.print(), 300);
        await recordCaseExport(data.patient.id, currentUser.id, 'PRINT');
      } else {
        downloadBlob(new Blob([text], { type: 'text/plain;charset=utf-8' }), `${data.patient.chartNo}_病例核对摘要_${new Date().toISOString().slice(0, 10)}.txt`);
        await recordCaseExport(data.patient.id, currentUser.id, 'TEXT');
      }
      toast(print ? '打印摘要已打开，并记录导出审计' : '病例摘要已导出，并记录审计');
    } catch (error) { toast(error instanceof Error ? error.message : '导出失败', 'error'); }
    finally { setExporting(false); }
  };

  if (!canViewPatients) {
    return <div className="management-page"><Notice tone="orange">当前操作员没有患者档案查看权限，无法使用病例展示。请联系管理员在权限设置中开启“患者中心与患者详情”。</Notice></div>;
  }

  const leftAsset = data?.assets.find((asset) => asset.id === leftAssetId);
  const rightAsset = data?.assets.find((asset) => asset.id === rightAssetId);

  return <div className="management-page case-presentation-page">
    <PageHeader title="病例展示与核对" description="选择真实病例，集中核对治疗经过、每次就诊、病历记录与不同日期的影像资料；也可按诊疗主题生成可直接修改的演讲 PPT。空白项仅表示尚未登记或当前权限不可见，不作为疗效判断。"
      actions={<div className="page-header-actions">
        <Button icon={<Download size={15} />} loading={exporting} disabled={!data || !canExport} title={!canExport ? '当前角色没有病例摘要导出权限' : undefined} onClick={() => void exportSummary(false)}>导出摘要</Button>
        <Button icon={<Printer size={15} />} loading={exporting} disabled={!data || !canExport} onClick={() => void exportSummary(true)}>打印核对单</Button>
        <Button variant="primary" icon={<Presentation size={15} />} onClick={() => setDeckOpen(true)}>生成演讲 PPT</Button>
      </div>}
    />
    <CaseDeckModal open={deckOpen} onClose={() => setDeckOpen(false)} initialPatientId={selectedId} canExport={canExport} />
    {(!canViewEncounters || !canViewAssets) && <Notice tone="orange">
      当前权限将隐藏部分内容：{!canViewEncounters ? '就诊与治疗记录不可见；' : ''}{!canViewAssets ? '影像与照片不可见；' : ''}页面不会越权读取或展示这些模块的数据。
    </Notice>}
    {!canExport && <Notice tone="gray">当前角色可查看授权范围内的病例资料，但不能导出或打印病例摘要。</Notice>}

    <div className="case-workspace">
      <aside className="case-patient-list-card">
        <div className="case-list-search">
          <div className="case-search-input"><Search size={15} /><input value={keyword} onChange={(e) => setKeyword(e.target.value)} placeholder="姓名 / 病历号 / 手机号" aria-label="搜索病例" /></div>
          <label><input type="checkbox" checked={onlyWithAssets} onChange={(e) => setOnlyWithAssets(e.target.checked)} />仅看有影像</label>
        </div>
        <div className="case-list-count">{filtered.length} 位患者{selectedId ? ' · 点击切换病例' : ''}</div>
        <div className="case-patient-list">
          {filtered.map((item) => <button type="button" key={item.patient.id} className={selectedId === item.patient.id ? 'active' : ''} onClick={() => selectPatient(item.patient.id)}>
            <span className="case-patient-avatar">{item.patient.name.slice(-1)}</span>
            <span className="case-patient-main"><strong>{item.patient.name}<small>{item.patient.chartNo}</small></strong><em>{item.lastVisitAt ? `最近就诊 ${formatDate(item.lastVisitAt)}` : '暂无就诊记录'}</em><span><i>{canViewEncounters ? `${item.visitCount} 次就诊` : '就诊未授权'}</i><i>{canViewEncounters ? `${item.treatmentCount} 次治疗` : '治疗未授权'}</i><i>{canViewAssets ? `${item.assetCount} 份影像` : '影像未授权'}</i></span></span>
            <ChevronRight size={15} />
          </button>)}
          {!filtered.length && <div className="case-list-empty"><FolderOpen size={25} /><span>{keyword || onlyWithAssets ? '没有符合条件的病例' : '暂无患者病例'}</span></div>}
        </div>
      </aside>

      <main className="case-detail-column">
        {!selectedId && <Card><EmptyState icon={<Stethoscope size={38} />} title="请选择一个病例" description="从左侧按姓名、病历号或手机号搜索患者。选择后可核对治疗时间线、每次就诊与影像前后对比。" /></Card>}
        {selectedId && loading && !data && <Card><div className="case-loading">正在汇总病例资料…</div></Card>}
        {selectedId && !loading && !data && <Card><EmptyState title="病例不存在或不可用" description="该患者可能已删除、合并，或链接中的患者编号不正确。" action={<Button onClick={() => selectPatient('')}>清除选择</Button>} /></Card>}
        {data && <>
          <Card className="case-patient-header">
            <div className="case-patient-profile">
              <span className="case-patient-avatar large">{data.patient.name.slice(-1)}</span>
              <div><h2>{data.patient.name} <Badge tone={data.patient.status === 'ACTIVE' ? 'green' : 'gray'}>{data.patient.status === 'ACTIVE' ? '在册' : data.patient.status}</Badge></h2><p>{data.patient.chartNo} · {data.patient.gender === 'MALE' ? '男' : data.patient.gender === 'FEMALE' ? '女' : '性别未记录'} · {ageFromBirthDate(data.patient.birthDate, data.patient.age) ?? '年龄未记录'} 岁 · {data.patient.phone || '手机号未记录'}</p><div className="case-patient-tags">{(data.patient.tags ?? []).map((tag) => <span key={tag}>{tag}</span>)}{data.patient.allergies && <span className="allergy">过敏史：{data.patient.allergies}</span>}</div></div>
            </div>
            <div className="case-summary-stats">
              <div><strong>{canViewEncounters ? data.visits.length : '—'}</strong><span>{canViewEncounters ? '有效就诊' : '就诊未授权'}</span></div>
              <div><strong>{canViewEncounters ? data.visits.filter((v) => v.treatmentItems.length).length : '—'}</strong><span>{canViewEncounters ? '治疗记录' : '治疗未授权'}</span></div>
              <div><strong>{canViewAssets ? data.assets.length : '—'}</strong><span>{canViewAssets ? '影像资料' : '影像未授权'}</span></div>
              <div><strong>{canViewFollowUps ? data.followUps.length : '—'}</strong><span>{canViewFollowUps ? '随访记录' : '随访未授权'}</span></div>
            </div>
            <Button variant="ghost" size="sm" onClick={() => navigate(`/patients/${data.patient.id}?tab=visits`)}>打开患者档案<ChevronRight size={13} /></Button>
          </Card>

          <Card className="case-checklist-card">
            <div className="card-header"><div className="card-title"><ClipboardList size={16} />病例资料核对</div><span className="card-extra">只读汇总 · 不自动判断治疗效果</span></div>
            <div className="case-checklist-grid">{checklist.map((item) => <div key={item.key} className={item.done ? 'done' : 'missing'} title={item.detail}>{item.done ? <CheckCircle2 size={15} /> : <XCircle size={15} />}<span><strong>{item.label}</strong><small>{item.detail}</small></span></div>)}</div>
          </Card>

          <Card className="case-content-card">
            <div className="case-content-tabs tabs" role="tablist">
              <button type="button" role="tab" aria-selected={activeTab === 'timeline'} className={`tab ${activeTab === 'timeline' ? 'active' : ''}`} onClick={() => setActiveTab('timeline')}><History size={14} />治疗时间线</button>
              <button type="button" role="tab" aria-selected={activeTab === 'visits'} className={`tab ${activeTab === 'visits' ? 'active' : ''}`} onClick={() => setActiveTab('visits')}><CalendarDays size={14} />每次就诊</button>
              <button type="button" role="tab" aria-selected={activeTab === 'assets'} className={`tab ${activeTab === 'assets' ? 'active' : ''}`} onClick={() => setActiveTab('assets')}><Images size={14} />照片 / 影像比对 <span className="tab-count">{data.assets.length}</span></button>
            </div>

            {activeTab === 'timeline' && <div className="case-timeline-panel">
              {!canViewEncounters && <EmptyState title="就诊与治疗记录无查看权限" description="可联系管理员开启“就诊记录”模块权限。" />}
              {canViewEncounters && data.visits.map((visit, index) => {
                const e = visit.encounter;
                return <article key={e.id} className="case-visit-card">
                  <div className="case-visit-date"><strong>{formatDate(e.scheduledAt)}</strong><span>{new Date(e.scheduledAt).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })}</span><i className={index === 0 ? 'latest' : ''} /></div>
                  <div className="case-visit-body">
                    <div className="case-visit-head"><div><Badge tone="blue">{VISIT_TYPE_LABELS[e.visitType] ?? e.visitType}</Badge><Badge tone={(ENCOUNTER_STATUS[e.status]?.tone as Tone | undefined) ?? 'gray'}>{ENCOUNTER_STATUS[e.status]?.label ?? e.status}</Badge>{e.recordReviewedAt && <Badge tone="green">病历已审核</Badge>}</div><span>{visit.dentistName}{e.chair ? ` · ${e.chair}` : ''}</span></div>
                    <div className="case-treatment-tags">{visit.treatmentItems.slice(0, 10).map((item) => <span key={item}>{item}</span>)}</div>
                    <div className="case-record-grid">
                      <div><h4>主诉</h4><p>{e.chiefComplaint || '未记录'}</p></div>
                      <div><h4>诊断</h4><p>{e.diagnosis || '未记录'}</p></div>
                      <div><h4>治疗 / 处置经过</h4><p className="pre-wrap">{e.treatment || '未记录'}</p></div>
                      <div><h4>医嘱与随访</h4><p className="pre-wrap">{e.orders || '未记录'}</p></div>
                    </div>
                    <div className="case-visit-footer"><span>{visit.hasRecord ? <><FileText size={13} />有病历 / 检查内容</> : <><FileText size={13} />未填写病历内容</>}</span><span><Camera size={13} />{visit.assetCount} 份关联影像</span><button type="button" onClick={() => navigate(`/patients/${data.patient.id}?tab=records`)}>查看原始病历<ChevronRight size={12} /></button></div>
                  </div>
                </article>;
              })}
              {canViewEncounters && !data.visits.length && <EmptyState icon={<CalendarDays size={30} />} title="暂无有效就诊记录" description="已取消或删除的预约不进入治疗时间线。" />}
            </div>}

            {activeTab === 'visits' && <div className="table-wrap"><table className="data-table case-visit-table">
              <thead><tr><th>就诊时间</th><th>类型 / 状态</th><th>医生</th><th>主诉</th><th>诊断</th><th>治疗与处置</th><th>影像</th></tr></thead>
              <tbody>{data.visits.map(({ encounter: e, dentistName, assetCount, treatmentItems }) => <tr key={e.id}>
                <td>{formatDate(e.scheduledAt, true)}</td><td>{VISIT_TYPE_LABELS[e.visitType] ?? e.visitType}<div className="cell-secondary">{ENCOUNTER_STATUS[e.status]?.label ?? e.status}</div></td><td>{dentistName}</td><td>{e.chiefComplaint || '—'}</td><td>{e.diagnosis || '—'}</td><td className="case-table-treatment">{treatmentItems.join('、') || e.treatment || '—'}</td><td>{assetCount}</td>
              </tr>)}{!data.visits.length && <tr><td colSpan={7} className="empty-cell">暂无有效就诊记录</td></tr>}</tbody>
            </table></div>}

            {activeTab === 'assets' && <div className="case-compare-panel">
              {!canViewAssets ? <EmptyState title="影像查看权限未开启" description="可在权限设置中开启“影像管理”。" /> : data.assets.length ? <>
                <div className="case-compare-toolbar">
                  <label><span>A · 早期 / 对照</span><select className="select" value={leftAssetId} onChange={(e) => setLeftAssetId(e.target.value)}>{[...data.assets].reverse().map((asset) => <option key={asset.id} value={asset.id}>{formatDate(asset.examinedAt)} · {asset.title}</option>)}</select></label>
                  <button type="button" className="case-swap-button" title="交换 A / B 影像" onClick={() => { setLeftAssetId(rightAssetId); setRightAssetId(leftAssetId); }}><ArrowLeftRight size={17} /></button>
                  <label><span>B · 近期 / 治疗后</span><select className="select" value={rightAssetId} onChange={(e) => setRightAssetId(e.target.value)}>{data.assets.map((asset) => <option key={asset.id} value={asset.id}>{formatDate(asset.examinedAt)} · {asset.title}</option>)}</select></label>
                </div>
                <div className="case-compare-grid">
                  {[leftAsset, rightAsset].map((asset, index) => <section key={`${index}-${asset?.id ?? 'empty'}`} className="case-compare-viewer">
                    <div className="case-compare-label"><span>{index === 0 ? 'A' : 'B'}</span><strong>{asset ? formatDate(asset.examinedAt, true) : '未选择影像'}</strong>{asset && <Badge tone="gray">{ASSET_CATEGORY[asset.category]?.label ?? '其他'}</Badge>}</div>
                    {asset ? <><div className="case-compare-stage"><AssetViewer asset={asset} /></div><div className="case-compare-caption"><span title={asset.title}>{asset.title}</span><button type="button" onClick={() => setPreviewAsset(asset)}><Eye size={13} />放大 / 原件</button></div></> : <div className="case-compare-empty"><Images size={30} /><span>请选择影像</span></div>}
                  </section>)}
                </div>
                <Notice tone="blue">请核对患者、检查日期、牙位、投照角度与资料来源。不同角度或不同类型的照片不能直接作为疗效差异依据；页面不提供自动相似性、测量或诊断结论。</Notice>
                <div className="case-asset-strip">{data.assets.map((asset) => <button type="button" key={asset.id} className={asset.id === leftAssetId ? 'selected-left' : asset.id === rightAssetId ? 'selected-right' : ''} onClick={() => setRightAssetId(asset.id)} title={`${formatDate(asset.examinedAt)} · ${asset.title}；点击设为 B`}><span>{ASSET_CATEGORY[asset.category]?.label ?? '影像'}</span><strong>{formatDate(asset.examinedAt)}</strong><small>{asset.encounterId ? '已关联就诊' : '未关联就诊'}</small></button>)}</div>
              </> : <EmptyState icon={<Images size={32} />} title="该患者暂无可预览影像" description="可先在患者影像管理中上传或关联资料；仅有待处理、上传失败或已删除文件时不会进入比对。" action={<Button size="sm" onClick={() => navigate(`/patients/${data.patient.id}?tab=assets`)}>前往影像管理</Button>} />}
            </div>}
          </Card>

          <div className="case-related-grid">
            <Card><div className="card-header"><div className="card-title"><Stethoscope size={15} />检查与牙周记录</div></div><div className="card-body case-related-body"><p>口腔检查 <strong>{data.oralExams.length}</strong> 次；牙周检查 <strong>{data.perioExams.length}</strong> 次。</p><Button variant="link" size="sm" onClick={() => navigate(`/patients/${data.patient.id}?tab=oral-exam`)}>查看口腔检查</Button><Button variant="link" size="sm" onClick={() => navigate('/perio')}>进入牙周对比</Button></div></Card>
            <Card><div className="card-header"><div className="card-title"><ShieldCheck size={15} />随访与技加工</div></div><div className="card-body case-related-body"><p>随访 <strong>{data.followUps.length}</strong> 条；有效技加工单 <strong>{data.labOrders.length}</strong> 张。</p><Button variant="link" size="sm" onClick={() => navigate(`/patients/${data.patient.id}?tab=follow`)}>查看随访记录</Button><Button variant="link" size="sm" onClick={() => navigate(`/patients/${data.patient.id}?tab=lab`)}>查看技加工单</Button></div></Card>
          </div>
        </>}
      </main>
    </div>

    <AssetPreviewModal asset={previewAsset} assets={data?.assets} patient={data?.patient} onClose={() => setPreviewAsset(undefined)} onNavigate={setPreviewAsset} onDownload={(asset) => void download(asset)} onOpenPatient={(patientId) => navigate(`/patients/${patientId}?tab=assets`)} />
  </div>;
}
