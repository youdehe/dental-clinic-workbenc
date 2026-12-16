import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  ArrowDownRight, ArrowLeft, ArrowRight, ArrowUpRight, Check, CheckCheck, ChevronLeft, Download,
  GitCompareArrows, History, Minus, Save, Send, ShieldCheck,
} from 'lucide-react';
import { db } from '@/data/db';
import {
  EXAM_STATUS, EXAM_TYPE_LABELS, FOLLOW_UP_STATUS, MOBILITY_LABELS, SITE_CODES,
  SITE_LABELS, SITE_STATUS_LABELS, THRESHOLD_COPY, TOOTH_NAMES, TRI_STATE_LABELS,
} from '@/domain/labels';
import {
  comparePeriodontalExams, createEmptySites, getEffectiveCal, normalizeSiteCal,
  resolvePerioSitePosition, summarizePeriodontal, validatePpd, type ComparisonMetric, type ComparisonMetrics, type ComparisonResult, type SiteComparison,
} from '@/domain/perio';
import type {
  ExamStatus, FollowUp, Mobility, PeriodontalExam, SiteRecord, SiteStatus, ToothObjectType, ToothRecord, TriState,
} from '@/domain/types';
import {
  confirmExam, createRevision, getClinicThresholds, getExamSnapshot, listExamVersions,
  returnExamForRevision, saveExamDraft, submitForConfirmation, voidExam,
} from '@/services/perioService';
import { formatDate } from '@/services/id';
import { exportComparisonCsv, exportExamSitesCsv } from '@/services/exportService';
import { useSession } from '@/services/session';
import { Badge, Button, Card, ConfirmDialog, EmptyState, Field, Modal, Notice, Tabs, useToast } from '@/components/ui';
import { PerioChart, formatSigned } from '@/components/PerioChart';
import { PerioProbeEntry } from '@/components/PerioProbeEntry';
import { DateTimePicker } from '@/components/DateTimePicker';

type SaveState = 'idle' | 'saving' | 'saved' | 'error';
type DetailTab = 'chart' | 'compare' | 'versions';

export function PerioDetailPage() {
  const { examId = '' } = useParams();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const { currentUser, users, canConfirmPerio, can } = useSession();
  const canVoidConfirmed = can('action.perioVoidConfirmed');
  const { toast } = useToast();
  const [exam, setExam] = useState<PeriodontalExam>();
  const [teeth, setTeeth] = useState<ToothRecord[]>([]);
  const [sites, setSites] = useState<SiteRecord[]>([]);
  const [reference, setReference] = useState<PeriodontalExam['reference']>('CEJ');
  const [advice, setAdvice] = useState('');
  const [followUpDate, setFollowUpDate] = useState('');
  const [selectedToothCode, setSelectedToothCode] = useState('16');
  const [selectedSiteId, setSelectedSiteId] = useState<string>();
  const [tab, setTab] = useState<DetailTab>(() => searchParams.get('tab') === 'compare' ? 'compare' : searchParams.get('tab') === 'versions' ? 'versions' : 'chart');
  const [saveState, setSaveState] = useState<SaveState>('idle');
  const [saveError, setSaveError] = useState('');
  const [loading, setLoading] = useState(true);
  const [dirty, setDirty] = useState(false);
  const [thresholds, setThresholds] = useState({ attentionPpd: 4, deepPpd: 6, stableChangeMm: 1 });
  const [baseline, setBaseline] = useState<{ exam: PeriodontalExam; teeth: ToothRecord[]; sites: SiteRecord[] }>();
  const [baselineExamId, setBaselineExamId] = useState('');
  const [baselineLoading, setBaselineLoading] = useState(false);
  const baselineRequestRef = useRef(0);
  const [comparison, setComparison] = useState<ComparisonResult>();
  const [versionsOpen, setVersionsOpen] = useState(false);
  const [revisionOpen, setRevisionOpen] = useState(false);
  const [returnOpen, setReturnOpen] = useState(false);
  const [voidOpen, setVoidOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [actionLoading, setActionLoading] = useState(false);
  const [showMoreSiteFields, setShowMoreSiteFields] = useState(false);
  const [showExamArchive, setShowExamArchive] = useState(false);
  const [compareScope, setCompareScope] = useState<'tooth' | 'changes'>('tooth');
  const [entryNotice, setEntryNotice] = useState('');
  const [chartSide, setChartSide] = useState<'BUCCAL' | 'LINGUAL'>('BUCCAL');
  const autoSaveTimer = useRef<number>();
  const latestRef = useRef({ teeth, sites, reference, advice, followUpDate });
  latestRef.current = { teeth, sites, reference, advice, followUpDate };

  const patient = useLiveQuery(() => exam ? db.patients.get(exam.patientId) : undefined, [exam?.patientId]);
  const encounter = useLiveQuery(() => exam?.encounterId ? db.encounters.get(exam.encounterId) : undefined, [exam?.encounterId]);
  const versions = useLiveQuery(() => exam ? listExamVersions(exam.id) : Promise.resolve([]), [exam?.id, exam?.currentVersionId]) ?? [];
  const followUp = useLiveQuery(() => exam ? db.followUps.where('examId').equals(exam.id).first() : undefined, [exam?.id]);
  const historyResult = useLiveQuery<{ patientId: string; items: PeriodontalExam[] } | undefined>(
    async () => {
      if (!exam) return undefined;
      const items = await db.exams.where('patientId').equals(exam.patientId).toArray();
      return {
        patientId: exam.patientId,
        items: items.sort((a, b) => b.examinedAt.localeCompare(a.examinedAt) || b.createdAt.localeCompare(a.createdAt)),
      };
    },
    [exam?.id, exam?.patientId],
  );
  const patientExams = historyResult && historyResult.patientId === exam?.patientId ? historyResult.items : undefined;
  const historyExams = patientExams?.filter((item) => item.id !== exam?.id && item.status !== 'VOID' && !!item.confirmedVersionId);
  const baselineInitializedRef = useRef('');

  const load = async () => {
    try {
      const snapshot = await getExamSnapshot(examId);
      setExam(snapshot.exam);
      setTeeth(snapshot.teeth);
      setSites(snapshot.sites.map((site) => normalizeSiteCal(site, snapshot.exam.reference)));
      setReference(snapshot.exam.reference ?? 'CEJ');
      setAdvice(snapshot.exam.advice ?? '');
      setFollowUpDate(snapshot.exam.followUpDate ?? '');
      const firstIncluded = snapshot.teeth.find((tooth) => tooth.included && tooth.objectType !== 'MISSING');
      setSelectedToothCode(firstIncluded?.toothCode ?? '16');
      const firstSite = snapshot.sites.find((site) => site.toothId === firstIncluded?.id);
      setSelectedSiteId(firstSite?.id);
      setThresholds(await getClinicThresholds());
      if (baselineInitializedRef.current && baselineInitializedRef.current !== snapshot.exam.id) {
        setBaseline(undefined);
        setBaselineExamId('');
        baselineRequestRef.current += 1;
        baselineInitializedRef.current = '';
      }
      setDirty(false);
      setSaveState('saved');
    } catch (error) { toast(error instanceof Error ? error.message : '检查加载失败', 'error'); }
    finally { setLoading(false); }
  };

  useEffect(() => { setLoading(true); void load(); /* 路由切换时重新加载 */ // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [examId]);

  const changeTab = (next: DetailTab) => {
    setTab(next);
    const nextParams = new URLSearchParams(searchParams);
    if (next === 'chart') nextParams.delete('tab');
    else nextParams.set('tab', next);
    setSearchParams(nextParams, { replace: true });
  };

  useEffect(() => {
    const beforeUnload = (event: BeforeUnloadEvent) => {
      if (!dirty) return;
      event.preventDefault(); event.returnValue = '';
    };
    window.addEventListener('beforeunload', beforeUnload);
    return () => window.removeEventListener('beforeunload', beforeUnload);
  }, [dirty]);

  const loadBaseline = async (nextExamId: string) => {
    const requestId = ++baselineRequestRef.current;
    if (!nextExamId) {
      setBaseline(undefined);
      setBaselineLoading(false);
      return;
    }
    setBaselineLoading(true);
    try {
      const baselineExam = await db.exams.get(nextExamId);
      if (!baselineExam?.confirmedVersionId || baselineExam.status === 'VOID') throw new Error('该历史检查没有可比较的已确认版本');
      const snapshot = await getExamSnapshot({ ...baselineExam, currentVersionId: baselineExam.confirmedVersionId } as PeriodontalExam);
      if (requestId !== baselineRequestRef.current) return;
      setBaseline({ exam: snapshot.exam, teeth: snapshot.teeth, sites: snapshot.sites });
    } catch (error) {
      if (requestId === baselineRequestRef.current) {
        setBaseline(undefined);
        toast(error instanceof Error ? error.message : '历史检查加载失败', 'error');
      }
    } finally {
      if (requestId === baselineRequestRef.current) setBaselineLoading(false);
    }
  };

  const changeBaseline = (nextExamId: string) => {
    setBaselineExamId(nextExamId);
    void loadBaseline(nextExamId);
  };

  useEffect(() => {
    if (!exam || historyExams === undefined || baselineInitializedRef.current === exam.id) return;
    baselineInitializedRef.current = exam.id;
    const associated = historyExams.find((item) => item.id === exam.baselineExamId);
    const previous = historyExams
      .filter((item) => item.examinedAt < exam.examinedAt || (item.examinedAt === exam.examinedAt && item.createdAt < exam.createdAt))
      .sort((a, b) => b.examinedAt.localeCompare(a.examinedAt))[0];
    const initial = associated ?? previous ?? historyExams[0];
    if (initial) {
      setBaselineExamId(initial.id);
      void loadBaseline(initial.id);
    }
    // 仅在本次检查或历史列表首次可用时自动选择，之后保留医生手动切换。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [exam?.id, historyResult?.patientId, historyExams === undefined]);

  const readOnly = exam?.status !== 'DRAFT';
  const selectedTooth = teeth.find((tooth) => tooth.toothCode === selectedToothCode);
  const toothSites = SITE_CODES.map((code) => sites.find((site) => site.toothId === selectedTooth?.id && site.siteCode === code)).filter((s): s is SiteRecord => !!s);
  const selectedSite = sites.find((site) => site.id === selectedSiteId) ?? toothSites[0];
  const sitePosition = resolvePerioSitePosition(teeth, sites, selectedToothCode, selectedSite?.id);
  const lastSiteInExam = sitePosition?.sequence === sitePosition?.total;
  const summary = useMemo(() => summarizePeriodontal({ teeth, sites }, thresholds, reference), [teeth, sites, thresholds, reference]);
  const baselineMap = useMemo(() => {
    if (!baseline) return undefined;
    const map = new Map<string, SiteRecord>();
    baseline.teeth.forEach((tooth) => baseline.sites.filter((site) => site.toothId === tooth.id).forEach((site) => map.set(`${tooth.toothCode}:${site.siteCode}`, site)));
    return map;
  }, [baseline]);

  useEffect(() => {
    if (!baseline || !exam) { setComparison(undefined); return; }
    setComparison(comparePeriodontalExams(baseline, { teeth, sites }, thresholds, reference, baseline.exam.reference));
  }, [baseline, teeth, sites, thresholds, reference, exam]);

  const currentOnlyRows = useMemo<SiteComparison[]>(() => {
    const rows: SiteComparison[] = [];
    teeth.filter((tooth) => tooth.included && tooth.objectType !== 'MISSING').forEach((tooth) => {
      SITE_CODES.forEach((siteCode) => {
        const site = sites.find((item) => item.toothId === tooth.id && item.siteCode === siteCode);
        if (!site) return;
        const assessable = site.status === 'EXAMINED';
        rows.push({
          toothCode: tooth.toothCode,
          siteCode,
          currentPpd: assessable ? site.ppd : undefined,
          currentCal: assessable ? getEffectiveCal(site, reference) : undefined,
          currentBop: site.bop,
          baseBop: 'NOT_ASSESSED',
          bopChange: 'NOT_COMPARABLE',
          category: 'NOT_COMPARABLE',
          reason: '未选择历史基线',
        });
      });
    });
    return rows;
  }, [teeth, sites, reference]);

  const tableSourceRows = baseline ? comparison?.rows ?? [] : currentOnlyRows;
  const comparisonRowsForView = useMemo(() => {
    const rows = compareScope === 'tooth'
      ? tableSourceRows.filter((row) => row.toothCode === selectedToothCode)
      : tableSourceRows.filter((row) => baseline
        ? row.category !== 'NOT_COMPARABLE' && (
          row.category !== 'STABLE'
          || row.bopChange === 'NEW'
          || row.bopChange === 'RESOLVED'
          || (row.calDiff !== undefined && Math.abs(row.calDiff) > thresholds.stableChangeMm)
        )
        : (row.currentPpd !== undefined && row.currentPpd >= thresholds.attentionPpd) || row.currentBop === 'YES');
    const order = new Map<string, number>(SITE_CODES.map((code, index) => [code, index]));
    return [...rows].sort((a, b) => a.toothCode.localeCompare(b.toothCode, 'en', { numeric: true }) || (order.get(a.siteCode) ?? 0) - (order.get(b.siteCode) ?? 0)).slice(0, compareScope === 'changes' ? 200 : 6);
  }, [compareScope, tableSourceRows, selectedToothCode, baseline, thresholds.attentionPpd, thresholds.stableChangeMm]);

  const overviewMetrics: ComparisonMetrics | undefined = comparison?.metrics ?? (baseline ? undefined : {
    meanPpd: { previous: null, current: summary.meanPpd, delta: null, comparable: summary.ppdCount },
    meanCal: { previous: null, current: summary.meanCal, delta: null, comparable: summary.calCount },
    bopRate: { previous: null, current: summary.bopRate, delta: null, comparable: summary.bopAssessable },
    attentionSites: { previous: null, current: summary.attentionSites, delta: null, comparable: summary.ppdCount },
    deepSites: { previous: null, current: summary.deepSites, delta: null, comparable: summary.ppdCount },
  });

  const markDirty = () => { setDirty(true); setSaveState('idle'); };

  const updateSite = (id: string, patch: Partial<SiteRecord>) => {
    if (readOnly) return;
    setSites((current) => current.map((site) => site.id === id ? normalizeSiteCal({ ...site, ...patch }, reference) : site));
    markDirty();
  };

  const updateTooth = (patch: Partial<ToothRecord>) => {
    if (!selectedTooth || readOnly) return;
    setTeeth((current) => current.map((tooth) => tooth.id === selectedTooth.id ? { ...tooth, ...patch } : tooth));
    if (patch.objectType === 'MISSING' || patch.included === false) {
      setSites((current) => current.filter((site) => site.toothId !== selectedTooth.id));
    } else if (!sites.some((site) => site.toothId === selectedTooth.id)) {
      setSites((current) => [...current, ...createEmptySites({ ...selectedTooth, ...patch })]);
    }
    markDirty();
  };

  const selectSite = (toothCode: string, site: SiteRecord) => {
    setSelectedToothCode(toothCode); setSelectedSiteId(site.id);
  };

  const updatePpdFromChart = (toothCode: string, site: SiteRecord, ppd: number | undefined) => {
    selectSite(toothCode, site);
    if (readOnly) return;
    setSites((current) => current.map((item) => item.id === site.id
      ? normalizeSiteCal({
        ...item,
        ppd,
        ...(ppd !== undefined ? { status: 'EXAMINED' as SiteStatus } : {}),
      }, reference)
      : item));
    markDirty();
  };

  const moveSite = (direction: 1 | -1) => {
    const next = resolvePerioSitePosition(teeth, sites, selectedToothCode, selectedSite?.id, direction);
    if (!next) {
      setEntryNotice(direction > 0 ? '已经到本次检查的最后一个位点。可保存草稿，或从步骤条选择需要补录的位点。' : '已经到第一个位点。');
      return;
    }
    setEntryNotice('');
    setSelectedToothCode(next.toothCode);
    setSelectedSiteId(next.siteId);
    setChartSide(['ML', 'L', 'DL'].includes(next.siteCode) ? 'LINGUAL' : 'BUCCAL');
    setTab('chart');
  };

  const selectTooth = (code: string) => {
    setSelectedToothCode(code);
    const tooth = teeth.find((item) => item.toothCode === code);
    const first = SITE_CODES.map((siteCode) => sites.find((site) => site.toothId === tooth?.id && site.siteCode === siteCode)).find(Boolean);
    setSelectedSiteId(first?.id);
  };

  const commitPpd = (ppd: number | undefined) => {
    if (!selectedSite || readOnly) return;
    updateSite(selectedSite.id, {
      ppd,
      ...(ppd !== undefined ? { status: 'EXAMINED' as SiteStatus } : {}),
    });
  };

  const save = async (silent = false): Promise<boolean> => {
    if (!exam || readOnly) return false;
    window.clearTimeout(autoSaveTimer.current);
    setSaveState('saving'); setSaveError('');
    try {
      const current = latestRef.current;
      const updated = await saveExamDraft({
        examId: exam.id, expectedUpdatedAt: exam.updatedAt,
        teeth: current.teeth, sites: current.sites, reference: current.reference,
        advice: current.advice, followUpDate: current.followUpDate,
      }, currentUser!.id);
      setExam(updated);
      setDirty(false); setSaveState('saved');
      if (!silent) toast('检查草稿已保存');
      return true;
    } catch (error) {
      setSaveState('error');
      setSaveError(error instanceof Error ? error.message : '保存失败');
      if (!silent) toast(error instanceof Error ? error.message : '保存失败', 'error');
      return false;
    }
  };

  useEffect(() => {
    if (!dirty || readOnly) return;
    window.clearTimeout(autoSaveTimer.current);
    autoSaveTimer.current = window.setTimeout(() => { void save(true); }, 1600);
    return () => window.clearTimeout(autoSaveTimer.current);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [teeth, sites, advice, followUpDate, reference, dirty, readOnly]);

  const withAction = async (action: () => Promise<void>, success: string) => {
    setActionLoading(true);
    try { await action(); toast(success); await load(); }
    catch (error) { toast(error instanceof Error ? error.message : '操作失败', 'error'); }
    finally { setActionLoading(false); }
  };

  const submit = async () => {
    if (dirty && !(await save(true))) return;
    await withAction(async () => { await submitForConfirmation(examId, currentUser!.id); }, '已提交医生确认');
  };
  const confirm = async () => {
    if (dirty && !(await save(true))) return;
    await withAction(async () => { await confirmExam(examId, currentUser!.id); }, '检查已确认，正式统计版本已锁定');
  };
  const createNewRevision = async () => {
    if (!reason.trim()) { toast('请填写修订原因', 'error'); return; }
    await withAction(async () => {
      const updated = await createRevision(examId, reason, currentUser!.id);
      setReason(''); setRevisionOpen(false);
      navigate(`/perio/${updated.id}?revision=${updated.currentVersionId}`);
      await load();
    }, '已基于原确认版本创建修订草稿');
  };

  if (loading || !exam || !patient) return <div style={{ padding: 40 }}><EmptyState title="正在加载检查记录…" /></div>;

  return <div className="perio-page">
    <div className="perio-topline">
      <Button variant="ghost" size="sm" icon={<ArrowLeft size={14} />} onClick={() => navigate(`/patients/${patient.id}?tab=oral-exam`)}>返回口腔检查</Button>
      <button className="patient-link" onClick={() => navigate(`/patients/${patient.id}`)}>{patient.name}</button>
      <span className="perio-topline-meta"><span>{patient.chartNo}</span><span>{patient.gender === 'FEMALE' ? '女' : patient.gender === 'MALE' ? '男' : '性别未记录'}</span><span>{exam.examNo}</span><span>{EXAM_TYPE_LABELS[exam.type]}</span><span>{formatDate(exam.examinedAt)}</span></span>
      <Badge tone={EXAM_STATUS[exam.status].tone as never}>{EXAM_STATUS[exam.status].label}</Badge>
      <span className={`save-state ${saveState}`}>
        {saveState === 'saving' ? <><span className="button-spinner" />保存中…</> : saveState === 'saved' ? <><CheckCheck size={13} />已保存</> : saveState === 'error' ? '保存失败' : dirty ? '有未保存修改' : '尚未修改'}
      </span>
      <div className="perio-toolbar">
        <Button size="sm" icon={<History size={14} />} onClick={() => setVersionsOpen(true)}>版本 {versions.length}</Button>
        <Button size="sm" icon={<Download size={14} />} onClick={() => exportExamSitesCsv({ exam, version: versions.find((v) => v.id === exam.currentVersionId) ?? versions[0], teeth, sites }, patient.name)}>位点 CSV</Button>
        {tab === 'compare' && comparison && <Button size="sm" icon={<Download size={14} />} onClick={() => exportComparisonCsv(comparison.rows, exam.examNo)}>对比 CSV</Button>}
        {exam.status === 'DRAFT' && <Button size="sm" icon={<Save size={14} />} loading={saveState === 'saving'} onClick={() => void save()}>保存草稿</Button>}
        {exam.status === 'DRAFT' && <Button size="sm" variant="primary" icon={<Send size={14} />} onClick={submit}>提交确认</Button>}
        {exam.status === 'PENDING_CONFIRM' && canConfirmPerio && <Button size="sm" onClick={() => setReturnOpen(true)}>退回修订</Button>}
        {exam.status === 'PENDING_CONFIRM' && canConfirmPerio && <Button size="sm" variant="primary" icon={<ShieldCheck size={14} />} loading={actionLoading} onClick={confirm}>确认检查</Button>}
        {exam.status === 'CONFIRMED' && <Button size="sm" variant="primary" icon={<GitCompareArrows size={14} />} onClick={() => setRevisionOpen(true)}>修订</Button>}
        {!['VOID'].includes(exam.status) && canConfirmPerio && (exam.status !== 'CONFIRMED' || canVoidConfirmed) && <Button size="sm" variant="ghost" onClick={() => setVoidOpen(true)}>作废</Button>}
      </div>
    </div>

    {saveError && <div className="revision-banner"><Notice tone="red">{saveError}。请复制当前内容或导出备份后刷新，避免丢失输入。</Notice></div>}
    {exam.revisionReason && <div className="revision-banner"><Notice tone="orange">最近修订原因：{exam.revisionReason}{exam.status === 'DRAFT' ? '；当前修订草稿尚未确认，不会进入正式统计。' : ''}</Notice></div>}
    {exam.status === 'CONFIRMED' && <div className="revision-banner"><Notice tone="green">该版本已由 {users.find((u) => u.id === exam.confirmerId)?.name ?? '医生'} 于 {formatDate(exam.confirmedAt, true)} 确认。修改需生成新版本，原版本继续保留。</Notice></div>}
    {followUp && <div className="revision-banner"><Notice tone="gray">复查计划：{followUp.dueDate} · {FOLLOW_UP_STATUS[followUp.status].label}{followUp.result ? ` · ${followUp.result}` : ''}。</Notice></div>}

    <div style={{ padding: '10px 16px 0' }}>
      <Tabs value={tab} onChange={changeTab} items={[
        { value: 'chart', label: '牙位图与位点录入' },
        { value: 'compare', label: '复查对比', count: comparison?.comparable },
        { value: 'versions', label: '版本与审计', count: versions.length },
      ]} />
    </div>

    {tab === 'chart' && <div className="perio-layout">
      <div className="perio-main-column">
        <Card className="perio-chart-card">
          <div className="perio-chart-scroll">
            <PerioChart teeth={teeth} sites={sites} selectedToothCode={selectedToothCode} selectedSiteId={selectedSiteId}
              baselineMap={baselineMap} compareMode={!!baseline}
              currentExamLabel={`本次 · ${formatDate(exam.examinedAt)}`}
              baselineExamLabel={baseline ? `上次 · ${formatDate(baseline.exam.examinedAt)}` : undefined}
              reference={reference}
              editable={!readOnly} onPpdChange={updatePpdFromChart}
              viewSide={chartSide} onViewSideChange={setChartSide}
              onRequestRevision={exam.status === 'CONFIRMED' ? () => setRevisionOpen(true) : undefined}
              onSelectSite={selectSite} onSelectTooth={selectTooth} />
          </div>
        </Card>

        <div className="perio-summary-grid">
          <SummaryItem label="纳入牙数" value={summary.toothCount} unit="颗" hint={`缺失 ${summary.missingTeeth.length} · 种植 ${summary.implantTeeth.length}`} />
          <SummaryItem label="已检查位点" value={summary.examinedSites} unit={`/ ${summary.expectedSites}`} hint={`未检查 ${summary.unexaminedSites} · 无法评估 ${summary.unableSites}`} />
          <SummaryItem label="BOP 比例" value={summary.bopRate ?? '不适用'} unit={summary.bopRate !== null ? '%' : ''} hint={<>{summary.bopPositive} / {summary.bopAssessable} 个可评估位点{comparison?.metrics.bopRate && <ComparisonDelta metric={comparison.metrics.bopRate} unit="个百分点" compact />}</>} />
          <SummaryItem label="平均 PPD" value={summary.meanPpd ?? '—'} unit={summary.meanPpd !== null ? 'mm' : ''} hint={<>中位数 {summary.medianPpd ?? '—'} · P90 {summary.p90Ppd ?? '—'}{comparison?.metrics.meanPpd && <ComparisonDelta metric={comparison.metrics.meanPpd} unit="mm" compact />}</>} />
          <SummaryItem label="PPD ≥4 mm" value={summary.attentionSites} unit="位点" hint={<>≥6 mm：{summary.deepSites} 个{comparison?.metrics.attentionSites && <ComparisonDelta metric={comparison.metrics.attentionSites} unit="点" compact />}</>} tone={summary.attentionSites ? 'orange' : undefined} />
          <SummaryItem label="CAL 均值 / 最大值" value={summary.meanCal ?? '—'} unit={summary.meanCal !== null ? 'mm' : ''} hint={<>最大 {summary.maxCal ?? '—'} · 有效 {summary.calCount} 点{comparison?.metrics.meanCal && <ComparisonDelta metric={comparison.metrics.meanCal} unit="mm" compact />}</>} />
        </div>

        <Card className="perio-bottom-card">
          <div className="card-header"><div className="card-title">分布、医嘱与复查</div><span className="card-extra">{THRESHOLD_COPY}</span></div>
          <div className="card-body">
            <div>
              <strong style={{ fontSize: 12 }}>PPD 分布（{summary.ppdCount} 个有效测量）</strong>
              <div className="distribution-bar">{summary.bins.map((bin) => <span key={bin.label} style={{ width: `${bin.percent ?? 0}%` }} />)}</div>
              <div className="distribution-legend">{summary.bins.map((bin) => <span key={bin.label}>{bin.label}：{bin.count}（{bin.percent ?? '—'}%）</span>)}</div>
              <div className="cell-secondary" style={{ marginTop: 10 }}>溢脓 {summary.suppurationPositive}/{summary.suppurationAssessable}；菌斑 {summary.plaquePositive}/{summary.plaqueAssessable}。未评估不进入对应分母。</div>
            </div>
            <Field label="治疗建议 / 医嘱"><textarea className="textarea" value={advice} readOnly={readOnly} onChange={(e) => { setAdvice(e.target.value); markDirty(); }} placeholder="记录医生建议；系统不自动生成治疗计划。" /></Field>
            <Field label="计划复查日期" hint="确认检查后自动生成随访任务"><DateTimePicker trigger="input" className="input" value={followUpDate} readOnly={readOnly} onChange={(next) => { setFollowUpDate(next); markDirty(); }} /></Field>
          </div>
        </Card>
      </div>

      <Card className="site-editor-card">
        <div className="site-editor-head">
          <div className="site-editor-tooth"><strong>{selectedToothCode || '—'}</strong><span>{TOOTH_NAMES[selectedToothCode] ?? '未选择牙位'}</span><Badge tone={selectedTooth?.objectType === 'IMPLANT' ? 'cyan' : 'gray'}>{selectedTooth?.objectType === 'IMPLANT' ? '种植体' : selectedTooth?.objectType === 'MISSING' ? '缺失位' : '天然牙'}</Badge></div>
          {sitePosition && <div className="perio-entry-progress"><span>本牙第 <strong>{sitePosition.siteIndex + 1} / 6</strong> 点</span><span>总进度 {sitePosition.sequence} / {sitePosition.total}</span></div>}
          <div className="site-tabs perio-site-sequence">{SITE_CODES.map((code, index) => {
            const site = toothSites.find((s) => s.siteCode === code);
            return <button key={code} className={`site-tab ${selectedSite?.siteCode === code ? 'active' : ''} ${site?.ppd !== undefined ? 'has-value' : ''}`} title={`${index + 1}. ${SITE_LABELS[code]}${site?.ppd !== undefined ? ` · PPD ${site.ppd} mm` : ' · 未记录'}`} onClick={() => {
              if (site) setSelectedSiteId(site.id);
            }}><span className="site-step-index">{index + 1}</span><strong>{code}</strong><small>{site?.ppd ?? '·'}</small></button>;
          })}</div>
          {selectedSite && <div className="perio-current-site-name">当前：<strong>{SITE_LABELS[selectedSite.siteCode]}</strong><span>第 {SITE_CODES.indexOf(selectedSite.siteCode) + 1} 步 / 共 6 步</span></div>}
        </div>
        {selectedTooth && selectedSite ? <div className="site-editor-body">
          <PerioProbeEntry
            key={selectedSite.id}
            site={selectedSite}
            toothCode={selectedToothCode}
            readOnly={readOnly}
            isLast={!!lastSiteInExam}
            onCommit={commitPpd}
            onAdvance={() => moveSite(1)}
          />
          {entryNotice && <div className="perio-entry-notice" role="status">{entryNotice}</div>}
          <div className="site-nav-buttons"><Button size="sm" icon={<ChevronLeft size={13} />} disabled={!sitePosition || sitePosition.sequence === 1} onClick={() => moveSite(-1)}>上一点</Button><Button size="sm" variant="ghost" onClick={() => moveSite(1)} disabled={!!lastSiteInExam}>跳过 / 下一点<ArrowRight size={13} /></Button></div>
          <TriStateEditor label="BOP 探诊出血（可选）" value={selectedSite.bop} readOnly={readOnly} onChange={(value) => updateSite(selectedSite.id, { bop: value, ...(selectedSite.ppd !== undefined ? { status: 'EXAMINED' as SiteStatus } : {}) })} />
          {selectedSite.status === 'UNABLE' && <Field label="无法评估原因" required><input className="input" value={selectedSite.unableReason ?? ''} readOnly={readOnly} onChange={(e) => updateSite(selectedSite.id, { unableReason: e.target.value })} placeholder="如张口受限、患者疼痛" /></Field>}
          <button type="button" className="perio-more-fields-toggle" aria-expanded={showMoreSiteFields} onClick={() => setShowMoreSiteFields((value) => !value)}>{showMoreSiteFields ? '收起更多检查项' : '更多检查项：状态、溢脓、菌斑、龈缘、CAL、备注'}<span>{showMoreSiteFields ? '−' : '+'}</span></button>
          {showMoreSiteFields && <div className="perio-more-site-fields">
            <Field label="检查状态">
              <div className="segmented">{(['NOT_EXAMINED', 'EXAMINED', 'UNABLE'] as SiteStatus[]).map((status) => <button type="button" key={status} className={selectedSite.status === status ? 'active' : ''} disabled={readOnly} onClick={() => updateSite(selectedSite.id, { status })}>{SITE_STATUS_LABELS[status]}</button>)}</div>
            </Field>
            <TriStateEditor label="探诊溢脓" value={selectedSite.suppuration} readOnly={readOnly} onChange={(value) => updateSite(selectedSite.id, { suppuration: value })} />
            <TriStateEditor label="菌斑" value={selectedSite.plaque} readOnly={readOnly} onChange={(value) => updateSite(selectedSite.id, { plaque: value })} />
            <div className="form-grid" style={{ gap: 9 }}>
              <Field label="龈缘位置 mm" hint="退缩为正，增生为负"><input className="input input-sm" type="number" step={0.5} value={selectedSite.gingivalMargin ?? ''} disabled={readOnly || reference !== 'CEJ'} onChange={(e) => updateSite(selectedSite.id, { gingivalMargin: e.target.value === '' ? undefined : Number(e.target.value) })} placeholder="如 2 / -2" /></Field>
              <Field label={reference === 'CEJ' ? 'CAL（自动）' : '相对 CAL'}><input className="input input-sm" type="number" step={0.5} value={getEffectiveCal(selectedSite, reference) ?? ''} disabled={readOnly || reference === 'CEJ' || reference === 'UNKNOWN'} onChange={(e) => updateSite(selectedSite.id, { directCal: e.target.value === '' ? undefined : Number(e.target.value), calSource: 'DIRECT' })} placeholder="直接测量" /></Field>
            </div>
            <div className="cal-result"><span>{reference === 'CEJ' ? 'CAL = PPD + 龈缘位置' : 'CAL 参照'}</span><strong>{getEffectiveCal(selectedSite, reference) !== undefined ? `${formatSigned(getEffectiveCal(selectedSite, reference)!)} mm` : '不可计算'}</strong></div>
            <Field label="位点备注"><input className="input input-sm" value={selectedSite.note ?? ''} readOnly={readOnly} onChange={(e) => updateSite(selectedSite.id, { note: e.target.value })} /></Field>
          </div>}
          {!readOnly && <div className="batch-fill">
            <div className="batch-fill-title">牙位属性与批量填充</div>
            <div className="tooth-props">
              <Field label="牙位对象"><select className="select" value={selectedTooth.objectType} onChange={(e) => updateTooth({ objectType: e.target.value as ToothObjectType })}><option value="NATURAL">天然牙</option><option value="IMPLANT">种植体</option><option value="MISSING">缺失位</option></select></Field>
              <Field label="是否纳入"><select className="select" value={selectedTooth.included ? 'YES' : 'NO'} onChange={(e) => updateTooth({ included: e.target.value === 'YES' })}><option value="YES">纳入检查</option><option value="NO">未纳入</option></select></Field>
              <Field label="松动度"><select className="select" value={selectedTooth.mobility ?? 'NONE'} onChange={(e) => updateTooth({ mobility: e.target.value as Mobility })}>{Object.entries(MOBILITY_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></Field>
              {selectedTooth.objectType === 'NATURAL' ? <Field label="根分叉"><select className="select" value={selectedTooth.furcation ?? 'NONE'} onChange={(e) => updateTooth({ furcation: e.target.value as ToothRecord['furcation'] })}><option value="NONE">无 / 未记录</option><option value="I">Ⅰ度</option><option value="II">Ⅱ度</option><option value="III">Ⅲ度</option></select></Field> : <Field label="根分叉"><input className="input input-sm" value="种植体不适用" disabled /></Field>}
            </div>
            <BatchGingivalFill sites={toothSites} disabled={readOnly} onFill={(value, side) => {
              const codes = side === 'B' ? ['MB', 'B', 'DB'] : ['ML', 'L', 'DL'];
              setSites((current) => current.map((site) => site.toothId === selectedTooth.id && codes.includes(site.siteCode) ? normalizeSiteCal({ ...site, gingivalMargin: value }, reference) : site));
              markDirty();
              toast(`已将 ${value} mm 填充到${side === 'B' ? '颊侧' : '舌/腭侧'}三个位点，可逐点修改`, 'info');
            }} />
          </div>}
        </div> : <EmptyState compact title="该牙位没有可录入位点" description="请将牙位改为纳入检查，或选择其他牙位。" />}
        <div className="site-editor-footer">
          {exam.status === 'DRAFT' ? <Button variant="primary" icon={<Check size={14} />} onClick={() => void save()}>保存本次录入</Button> : <Button onClick={() => navigate(`/reports?new=1&patientId=${patient.id}&encounterId=${encounter?.id ?? ''}`)}>生成报告</Button>}
        </div>
        <div className="keyboard-hint">Enter 保存并进入下一位点 · 空值表示未检查，不等于 0 或“否”</div>
      </Card>
    </div>}

    {tab === 'compare' && <div className="perio-compare-page">
      <Card className="perio-history-picker">
        <div className="card-body">
        <div className="perio-history-picker-main">
          <div><strong>历史对比基线</strong><span>仅使用已确认版本，可切换或关闭</span></div>
          <select className="select" aria-label="选择对比的历史牙周检查" value={baselineExamId} onChange={(event) => changeBaseline(event.target.value)}>
            <option value="">不显示历史对比</option>
            {historyExams?.map((item) => <option key={item.id} value={item.id}>{item.examNo} · {formatDate(item.examinedAt)} · {EXAM_TYPE_LABELS[item.type]}{item.id === exam.baselineExamId ? ' · 本次关联基线' : ''}</option>)}
          </select>
        </div>
        {baselineLoading && <div className="perio-baseline-loading">正在载入历史快照…</div>}
        </div>
      </Card>
      {!!patientExams?.length && <Card className="perio-exam-archive">
        <button type="button" className="perio-exam-archive-toggle" aria-expanded={showExamArchive} onClick={() => setShowExamArchive((visible) => !visible)}>
          <span><History size={15} /><strong>历次检查档案</strong><em>共 {patientExams.length} 次</em></span>
          <span>{showExamArchive ? '收起' : '展开查看'}<ChevronLeft size={14} className={showExamArchive ? 'expanded' : ''} /></span>
        </button>
        {showExamArchive && <div className="perio-exam-archive-list">
          {patientExams.map((item) => <div key={item.id} className={`perio-exam-archive-row ${item.id === exam.id ? 'current' : ''}`}>
            <div className="perio-exam-archive-date"><strong>{formatDate(item.examinedAt)}</strong><span>{item.examNo}</span></div>
            <Badge tone={EXAM_STATUS[item.status].tone as never}>{EXAM_STATUS[item.status].label}</Badge>
            <span className="perio-exam-archive-type">{EXAM_TYPE_LABELS[item.type]}</span>
            <span className="perio-exam-archive-version">{item.confirmedVersionId ? '有已确认版本' : item.status === 'DRAFT' ? '草稿尚未确认' : '暂无确认版本'}</span>
            {item.id === exam.id
              ? <span className="perio-exam-current-label">当前查看</span>
              : <div className="perio-exam-archive-actions">
                {item.confirmedVersionId && item.status !== 'VOID' && <Button size="sm" variant="link" onClick={() => changeBaseline(item.id)}>设为对比基线</Button>}
                <Button size="sm" variant="link" onClick={() => navigate(`/perio/${item.id}?tab=compare`)}>查看档案</Button>
              </div>}
          </div>)}
        </div>}
      </Card>}
      <div className="perio-compare-workspace">
        <Card className="perio-compare-chart-card">
          <div className="card-header">
            <div className="card-title">牙位探诊对比</div>
            <span className="card-extra">{baseline ? '实线：本次 · 虚线：既往' : '本次检查 · 选择历史后显示虚线'}</span>
          </div>
          <div className="perio-chart-scroll">
            <PerioChart
              teeth={teeth}
              sites={sites}
              selectedToothCode={selectedToothCode}
              selectedSiteId={selectedSiteId}
              baselineMap={baselineMap}
              compareMode
              comparisonFocus
              currentExamLabel={`本次 · ${formatDate(exam.examinedAt)}`}
              baselineExamLabel={baseline ? `既往 · ${formatDate(baseline.exam.examinedAt)}` : undefined}
              reference={reference}
              viewSide={chartSide}
              onViewSideChange={setChartSide}
              onSelectSite={selectSite}
              onSelectTooth={selectTooth}
            />
          </div>
          <div className="perio-compare-chart-foot">
            <span>点击牙位编号或袋深位点，右侧同步显示该牙六点。</span>
            <span>PPD 单位 mm · 未检查不等于 0</span>
          </div>
        </Card>
        <aside className="perio-compare-detail">
          <Card className="perio-compare-overview">
            <div className="card-header"><div className="card-title">整体变化</div><span className="card-extra">{baseline ? '共同有效位点' : '本次有效位点'}</span></div>
            <div className="perio-compare-overview-body">
              <ComparisonOverviewRow label="平均 PPD" metric={overviewMetrics?.meanPpd} unit="mm" goodDirection="down" compactCount={!baseline} />
              <ComparisonOverviewRow label="平均 CAL" metric={overviewMetrics?.meanCal} unit="mm" goodDirection="down" compactCount={!baseline} />
              <ComparisonOverviewRow label="BOP 阳性率" metric={overviewMetrics?.bopRate} unit="%" deltaUnit="个百分点" goodDirection="down" compactCount={!baseline} />
              <ComparisonOverviewRow label={`PPD ≥${thresholds.attentionPpd} mm`} metric={overviewMetrics?.attentionSites} unit="点" goodDirection="down" compactCount={!baseline} />
              <ComparisonOverviewRow label={`PPD ≥${thresholds.deepPpd} mm`} metric={overviewMetrics?.deepSites} unit="点" goodDirection="down" compactCount={!baseline} />
            </div>
            {comparison && <div className="perio-compare-counts">
              <span className="improved"><strong>{comparison.improved}</strong>改善</span>
              <span><strong>{comparison.stable}</strong>稳定</span>
              <span className="worsened"><strong>{comparison.worsened}</strong>加深</span>
              <span><strong>{comparison.newBleeding}</strong>新增出血</span>
            </div>}
          </Card>
          <Card className="perio-tooth-detail-table">
            <div className="perio-tooth-detail-head">
              <div><strong>{compareScope === 'tooth' ? `${selectedToothCode} 牙 · 六位点` : '全部变化位点'}</strong><span>{baseline ? '既往 → 本次' : '本次检查值'}</span></div>
              <div className="perio-compare-scope-switch">
                <button type="button" className={compareScope === 'tooth' ? 'active' : ''} onClick={() => setCompareScope('tooth')}>当前牙</button>
                <button type="button" className={compareScope === 'changes' ? 'active' : ''} onClick={() => setCompareScope('changes')}>{baseline ? '全部变化' : '异常位点'}</button>
              </div>
            </div>
            <div className="perio-tooth-table-scroll">
              <table className="data-table">
                <thead><tr><th>位点</th><th>PPD 既往→本次</th><th>差值</th><th>CAL 既往→本次</th><th>BOP</th></tr></thead>
                <tbody>
                  {comparisonRowsForView.map((row) => {
                    const bop = getBopDisplay(row, !!baseline);
                    return <tr key={`${row.toothCode}-${row.siteCode}`} className={`${row.toothCode === selectedToothCode ? 'selected-tooth-row' : ''} ${row.category === 'WORSENED' ? 'row-worsened' : row.category === 'IMPROVED' ? 'row-improved' : ''}`} onClick={() => selectTooth(row.toothCode)}>
                    <td><button type="button" className="perio-table-site-link" onClick={(event) => { event.stopPropagation(); selectTooth(row.toothCode); }}>{compareScope === 'changes' && <strong>{row.toothCode} · </strong>}{row.siteCode}</button><small>{SITE_LABELS[row.siteCode as keyof typeof SITE_LABELS]}</small></td>
                    <td className="perio-before-after"><span>{formatCompareNumber(row.basePpd)}</span><b>→</b><strong>{formatCompareNumber(row.currentPpd)}</strong></td>
                    <td className={compareDeltaClass(row.ppdDiff, thresholds.stableChangeMm)}>{formatDelta(row.ppdDiff)}</td>
                    <td className="perio-before-after cal"><span>{formatCompareNumber(row.baseCal)}</span><b>→</b><strong>{formatCompareNumber(row.currentCal)}</strong></td>
                    <td><span className={`perio-bop-change ${bop.tone}`}>{bop.label}</span></td>
                  </tr>;
                  })}
                  {!comparisonRowsForView.length && <tr><td colSpan={5}><EmptyState compact title={compareScope === 'changes' ? '没有异常变化位点' : '该牙暂无可比较记录'} description={compareScope === 'changes' ? '可切换“当前牙”查看六位点，或导出完整 CSV。' : '未检查、未纳入或缺少历史值的位点会显示“—”。'} /></td></tr>}
                </tbody>
              </table>
            </div>
            <div className="table-summary"><span>{compareScope === 'tooth' ? '点击左侧其他牙位可切换；差值超过稳定阈值仅作描述，需医生复核。' : '最多显示 200 条变化；完整数据请导出牙周 CSV。'}</span></div>
          </Card>
        </aside>
      </div>
      {!baseline && <Notice tone="gray">{historyExams?.length ? '尚未选择历史基线。右侧仍显示本次检查；从顶部下拉选择已确认历史记录后即可查看虚实线和升降。' : '该患者暂无可对比的已确认历史检查。以后完成并确认新的牙周检查，系统会自动把本次作为既往基线。'}</Notice>}
      {!!comparison?.toothStatusChanges.length && <Notice tone="orange">牙位存在缺失、种植体或纳入范围变化：{comparison.toothStatusChanges.join('、')}。这些变化单独列出，不能解释为探诊改善。</Notice>}
    </div>}

    {tab === 'versions' && <div style={{ padding: 16 }} className="detail-grid">
      <Card><div className="card-header"><div className="card-title">检查版本</div></div><div className="card-body perio-versions">
        {versions.map((version) => <div className="version-row" key={version.id}><Badge tone={version.id === exam.confirmedVersionId ? 'green' : version.id === exam.currentVersionId ? 'blue' : 'gray'}>v{version.version}</Badge><div style={{ flex: 1 }}><div>{version.reason || (version.confirmedAt ? '医生确认版本' : '初始录入 / 草稿')}</div><div className="cell-secondary">创建 {formatDate(version.createdAt, true)} · 摘要 {version.snapshotHash}</div></div><span>{version.confirmedAt ? `确认于 ${formatDate(version.confirmedAt, true)}` : version.submittedAt ? '已提交，待确认' : '草稿'}</span></div>)}
      </div></Card>
      <Card><div className="card-header"><div className="card-title">状态与操作</div></div><div className="card-body">
        <dl className="definition-list">
          <Definition line="检查状态" value={EXAM_STATUS[exam.status].label} />
          <Definition line="检查者" value={users.find((u) => u.id === exam.examinerId)?.name ?? exam.examinerId} />
          <Definition line="确认医生" value={users.find((u) => u.id === (exam.confirmerId ?? ''))?.name ?? '—'} />
          <Definition line="参照方式" value={exam.reference ?? '未记录'} />
          <Definition line="探针" value={exam.probeType || '未记录'} />
          <Definition line="关联就诊" value={encounter ? formatDate(encounter.scheduledAt, true) : '未关联'} />
        </dl>
        <Button style={{ marginTop: 12 }} onClick={() => navigate(`/patients/${patient.id}`)}>查看患者档案</Button>
      </div></Card>
    </div>}

    <Modal open={versionsOpen} onClose={() => setVersionsOpen(false)} title="检查版本与留痕" width={620}>
      <div className="perio-versions">{versions.map((version) => <div className="version-row" key={version.id}><Badge tone="blue">v{version.version}</Badge><div><strong>{version.reason || '初始版本'}</strong><div className="cell-secondary">{formatDate(version.createdAt, true)} · {version.snapshotHash}</div></div></div>)}</div>
    </Modal>

    <ReasonDialog open={revisionOpen} onClose={() => setRevisionOpen(false)} title="创建牙周修订版本" reason={reason} setReason={setReason} loading={actionLoading} confirmText="创建修订草稿" onConfirm={createNewRevision}>
      已确认数据不会被覆盖。系统将复制当前确认版本生成新草稿，原版本继续用于复查、报告和审计。
    </ReasonDialog>
    <ReasonDialog open={returnOpen} onClose={() => setReturnOpen(false)} title="退回修订" reason={reason} setReason={setReason} loading={actionLoading} confirmText="确认退回" onConfirm={() => withAction(async () => {
      if (!reason.trim()) throw new Error('请填写退回原因');
      await returnExamForRevision(examId, reason, currentUser!.id); setReturnOpen(false); setReason('');
    }, '已退回录入人修改')}>退回后检查恢复为草稿，修改原因和操作者将保留。</ReasonDialog>
    <ReasonDialog open={voidOpen} onClose={() => setVoidOpen(false)} title="作废牙周检查" reason={reason} setReason={setReason} loading={actionLoading} confirmText="确认作废" danger onConfirm={() => withAction(async () => {
      if (!reason.trim()) throw new Error('请填写作废原因');
      await voidExam(examId, reason, currentUser!.id); setVoidOpen(false); setReason('');
    }, '检查已作废，原记录仍保留可追溯')}>作废不等于删除。已被报告引用的检查作废后，相关报告需重新审核。</ReasonDialog>
  </div>;
}

function TriStateEditor({ label, value, readOnly, onChange }: { label: string; value: TriState; readOnly: boolean; onChange: (value: TriState) => void }) {
  return <Field label={label}><div className="segmented">{(['YES', 'NO', 'NOT_ASSESSED'] as TriState[]).map((state) => <button type="button" key={state} disabled={readOnly} className={`${value === state ? 'active' : ''} ${state === 'YES' ? 'yes' : state === 'NO' ? 'no' : ''}`} onClick={() => onChange(state)}>{TRI_STATE_LABELS[state]}</button>)}</div></Field>;
}

function BatchGingivalFill({ sites, disabled, onFill }: { sites: SiteRecord[]; disabled: boolean; onFill: (value: number, side: 'B' | 'L') => void }) {
  const [value, setValue] = useState('0');
  return <div className="batch-fill-row" style={{ marginTop: 9 }}>
    <input className="input input-sm" type="number" step={0.5} value={value} onChange={(e) => setValue(e.target.value)} aria-label="批量龈缘位置" />
    <select className="select select-sm" id="batch-side" defaultValue="B"><option value="B">颊侧 MB/B/DB</option><option value="L">舌侧 ML/L/DL</option></select>
    <Button size="sm" disabled={disabled || !sites.length} onClick={() => onFill(Number(value), (document.getElementById('batch-side') as HTMLSelectElement).value as 'B' | 'L')}>填充</Button>
  </div>;
}

function SummaryItem({ label, value, unit, hint, tone }: { label: string; value: React.ReactNode; unit?: string; hint?: React.ReactNode; tone?: string }) {
  return <div className="perio-summary-item"><span>{label}</span><strong className={tone ? `text-${tone}` : ''}>{value}{unit && <small>{unit}</small>}</strong><small>{hint}</small></div>;
}

function ComparisonDelta({ metric, unit = '', compact = false, goodDirection = 'down' }: {
  metric?: ComparisonMetric;
  unit?: string;
  compact?: boolean;
  goodDirection?: 'down' | 'up';
}) {
  if (!metric || metric.delta === null) return <span className={`perio-delta na ${compact ? 'compact' : ''}`}>暂无可比数据</span>;
  const delta = metric.delta;
  const direction = delta < 0 ? 'down' : delta > 0 ? 'up' : 'flat';
  const good = direction === 'flat' ? undefined : direction === goodDirection;
  const Icon = direction === 'down' ? ArrowDownRight : direction === 'up' ? ArrowUpRight : Minus;
  const label = direction === 'down' ? '下降' : direction === 'up' ? '上升' : '持平';
  const absolute = Math.abs(delta);
  return <span className={`perio-delta ${direction} ${good === undefined ? 'flat' : good ? 'good' : 'bad'} ${compact ? 'compact' : ''}`}>
    <Icon size={compact ? 11 : 14} />{label}{direction !== 'flat' && <><strong>{formatMetricNumber(absolute)}</strong> {unit}</>}
  </span>;
}

function ComparisonOverviewRow({ label, metric, unit, deltaUnit = unit, goodDirection, compactCount = false }: {
  label: string;
  metric?: ComparisonMetric;
  unit: string;
  deltaUnit?: string;
  goodDirection: 'down' | 'up';
  compactCount?: boolean;
}) {
  return <div className="perio-comparison-overview-row">
    <div className="perio-overview-label"><span>{label}</span><small>{metric?.comparable ?? 0} 个{compactCount ? '有效' : '共同'}位点</small></div>
    <div className="perio-overview-values">
      <span className="previous">{formatCompareNumber(metric?.previous)}{metric?.previous !== null && metric?.previous !== undefined ? unit : ''}</span>
      <b>→</b>
      <strong>{formatCompareNumber(metric?.current)}{metric?.current !== null && metric?.current !== undefined ? unit : ''}</strong>
    </div>
    {metric?.delta !== null && metric?.delta !== undefined
      ? <ComparisonDelta metric={metric} unit={deltaUnit} compact goodDirection={goodDirection} />
      : <span className="perio-overview-no-delta">{metric?.previous === null ? '本次' : '—'}</span>}
  </div>;
}

function formatMetricNumber(value: number): string {
  return Number.isInteger(value) ? String(value) : String(Math.round(value * 10) / 10);
}

function formatCompareNumber(value?: number | null): string {
  return value === undefined || value === null ? '—' : formatMetricNumber(value);
}

function formatDelta(value?: number): string {
  return value === undefined ? '—' : `${value > 0 ? '+' : ''}${formatMetricNumber(value)}`;
}

function compareDeltaClass(diff: number | undefined, threshold: number): string {
  if (diff === undefined) return 'diff-na';
  if (diff < -threshold) return 'diff-improved';
  if (diff > threshold) return 'diff-worsened';
  return 'diff-stable';
}

function Definition({ line, value }: { line: string; value: React.ReactNode }) {
  return <div className="definition-row"><dt>{line}</dt><dd>{value}</dd></div>;
}

function ReasonDialog({ open, onClose, title, children, reason, setReason, onConfirm, loading, confirmText, danger }: {
  open: boolean; onClose: () => void; title: string; children: React.ReactNode; reason: string; setReason: (v: string) => void; onConfirm: () => void; loading: boolean; confirmText: string; danger?: boolean;
}) {
  return <ConfirmDialog open={open} onClose={onClose} title={title} confirmText={confirmText} loading={loading} danger={danger} onConfirm={onConfirm}>
    <p style={{ marginBottom: 12 }}>{children}</p>
    <Field label="原因（必填）" required><textarea className="textarea" value={reason} onChange={(e) => setReason(e.target.value)} autoFocus placeholder="请说明原因，将写入审计记录" /></Field>
  </ConfirmDialog>;
}

function getBopDisplay(row: SiteComparison, hasBaseline: boolean): { label: string; tone: string } {
  if (!hasBaseline) {
    if (row.currentBop === 'YES') return { label: '出血', tone: 'persistent' };
    if (row.currentBop === 'NO') return { label: '无出血', tone: 'resolved' };
    return { label: '未记录', tone: 'not_comparable' };
  }
  return { label: BOP_CHANGE_LABEL[row.bopChange], tone: row.bopChange.toLowerCase() };
}

const BOP_CHANGE_LABEL: Record<string, string> = { NEW: '新增出血', PERSISTENT: '持续出血', RESOLVED: '出血消退', NONE: '无变化', NOT_COMPARABLE: '不可比较' };
