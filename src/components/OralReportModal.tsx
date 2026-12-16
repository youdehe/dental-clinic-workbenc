import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Check, ClipboardCheck, FileText, GitCompareArrows, History, RotateCcw,
  ShieldCheck, Stethoscope,
} from 'lucide-react';
import { db } from '@/data/db';
import type {
  ClinicalAsset, Encounter, OralExam, OralToothFinding, Patient, PeriodontalExam,
  Receivable, Report, SiteRecord, ToothRecord,
} from '@/domain/types';
import type { ToothHistorySummary as ToothHistorySummaryType } from '@/domain/toothHistory';
import {
  ASSET_CATEGORY, ORAL_FINDING_COLORS, ORAL_FINDING_LABELS, TOOTH_NAMES,
} from '@/domain/labels';
import {
  comparePeriodontalExams, normalizeSiteCal, summarizePeriodontal,
  type ComparisonResult, type PeriodontalSummary, type PerioThresholds,
} from '@/domain/perio';
import {
  buildToothHistory, primaryObservedFinding, TOOTH_TREATMENT_META, type ToothTreatmentKind,
} from '@/domain/toothHistory';
import {
  generateOralReport, listClinicalEncounters, type GeneratedOralReport,
} from '@/domain/oralReport';
import { getClinicThresholds, getVersionSnapshot } from '@/services/perioService';
import { getAssetMediaKind } from '@/services/imagingGalleryService';
import { formatDate, todayLocal } from '@/services/id';
import { saveReportDraft } from '@/services/reportService';
import { useSession } from '@/services/session';
import { Badge, Button, Field, Modal, Notice, useToast } from '@/components/ui';
import { AssetThumb } from './AssetThumb';
import { OralToothChart } from './OralToothChart';
import { PerioChart, type PerioViewSide } from './PerioChart';

interface Props {
  open: boolean;
  onClose: () => void;
  patient: Patient;
  encounters: Encounter[];
  receivables: Receivable[];
  exams: PeriodontalExam[];
  oralExams: OralExam[];
  hasUnsavedOralDraft?: boolean;
}

interface ReportVisualData {
  thresholds: PerioThresholds;
  generated: GeneratedOralReport;
  latestOralExam?: OralExam;
  oralFindings: Record<string, OralToothFinding[]>;
  treatmentHistory: Map<string, ToothHistorySummaryType>;
  latestPerio?: {
    exam: PeriodontalExam;
    summary: PeriodontalSummary;
    teeth: ToothRecord[];
    sites: SiteRecord[];
  };
  baselinePerio?: {
    exam: PeriodontalExam;
    summary: PeriodontalSummary;
  };
  comparison?: ComparisonResult;
  baselineMap?: Map<string, SiteRecord>;
  assets: ClinicalAsset[];
  recentEncounters: Encounter[];
  initialToothCode: string;
}

interface ReportForm {
  title: string;
  findings: string;
  diagnosis: string;
  advice: string;
  patientSummary: string;
  examVersionIds: string[];
  assetIds: string[];
}

const METRIC_CARDS: Array<{ key: keyof ComparisonResult['metrics']; label: string; unit: string }> = [
  { key: 'meanPpd', label: '平均 PPD', unit: 'mm' },
  { key: 'meanCal', label: '平均 CAL', unit: 'mm' },
  { key: 'bopRate', label: 'BOP 阳性率', unit: '%' },
  { key: 'attentionSites', label: 'PPD ≥4 mm', unit: '点' },
  { key: 'deepSites', label: 'PPD ≥6 mm', unit: '点' },
];

function formatMetric(value: number | null | undefined, unit: string): string {
  if (value === null || value === undefined) return '—';
  return `${value}${unit === '%' ? '%' : unit ? ` ${unit}` : ''}`;
}

function deltaLabel(delta: number | null | undefined, unit: string): string {
  if (delta === null || delta === undefined) return '';
  if (Math.abs(delta) < 0.05) return '持平';
  return `${delta > 0 ? '↑' : '↓'} ${Math.abs(Math.round(delta * 10) / 10)}${unit === '%' ? ' 个百分点' : ` ${unit}`}`;
}

function buildBaselineMap(snapshot: { teeth: ToothRecord[]; sites: SiteRecord[] }): Map<string, SiteRecord> {
  const toothCodes = new Map(snapshot.teeth.map((tooth) => [tooth.id, tooth.toothCode]));
  const map = new Map<string, SiteRecord>();
  snapshot.sites.forEach((site) => {
    const code = toothCodes.get(site.toothId);
    if (code) map.set(`${code}:${site.siteCode}`, site);
  });
  return map;
}

/** 口腔综合报告：可视化当前口腔情况 + 牙周前后对比 + 病历/照片引用，医生审核后生成报告草稿。 */
export function OralReportModal({
  open, onClose, patient, encounters, receivables, exams, oralExams, hasUnsavedOralDraft,
}: Props) {
  const navigate = useNavigate();
  const { currentUser } = useSession();
  const { toast } = useToast();
  const [preparing, setPreparing] = useState(false);
  const [prepError, setPrepError] = useState('');
  const [data, setData] = useState<ReportVisualData>();
  const [form, setForm] = useState<ReportForm>({
    title: '口腔综合检查报告', findings: '', diagnosis: '', advice: '', patientSummary: '',
    examVersionIds: [], assetIds: [],
  });
  const [selectedToothCode, setSelectedToothCode] = useState('16');
  const [selectedPerioTooth, setSelectedPerioTooth] = useState('16');
  const [perioSide, setPerioSide] = useState<PerioViewSide>('BUCCAL');
  const [reviewed, setReviewed] = useState(false);
  const [saving, setSaving] = useState(false);
  const [savedReport, setSavedReport] = useState<Report>();
  const requestId = useRef(0);

  const loadReportData = async () => {
    const seq = ++requestId.current;
    setPreparing(true);
    setPrepError('');
    setSavedReport(undefined);
    setReviewed(false);
    try {
      const thresholds = await getClinicThresholds();
      const confirmed = [...exams]
        .filter((item) => item.status !== 'VOID' && !!item.confirmedVersionId)
        .sort((a, b) => b.examinedAt.localeCompare(a.examinedAt));
      const latestExam = confirmed[0];
      const baselineExam = latestExam
        ? (latestExam.baselineExamId
          ? confirmed.find((item) => item.id === latestExam.baselineExamId && item.id !== latestExam.id)
          : undefined)
          ?? confirmed.find((item) => item.id !== latestExam.id && item.examinedAt < latestExam.examinedAt)
          ?? confirmed.find((item) => item.id !== latestExam.id)
        : undefined;

      let latestSnapshot: Awaited<ReturnType<typeof getVersionSnapshot>> | undefined;
      let baselineSnapshot: Awaited<ReturnType<typeof getVersionSnapshot>> | undefined;
      if (latestExam?.confirmedVersionId) {
        try { latestSnapshot = await getVersionSnapshot(latestExam.confirmedVersionId); } catch { latestSnapshot = undefined; }
      }
      if (baselineExam?.confirmedVersionId) {
        try { baselineSnapshot = await getVersionSnapshot(baselineExam.confirmedVersionId); } catch { baselineSnapshot = undefined; }
      }

      const latestSites = latestSnapshot
        ? latestSnapshot.sites.map((site) => normalizeSiteCal(site, latestSnapshot!.exam.reference))
        : [];
      const latestSummary = latestSnapshot
        ? summarizePeriodontal({ teeth: latestSnapshot.teeth, sites: latestSites }, thresholds, latestSnapshot.exam.reference)
        : undefined;
      const baselineSummary = baselineSnapshot
        ? summarizePeriodontal(baselineSnapshot, thresholds, baselineSnapshot.exam.reference)
        : undefined;
      const comparison = latestSnapshot && baselineSnapshot
        ? comparePeriodontalExams(
          baselineSnapshot,
          { teeth: latestSnapshot.teeth, sites: latestSites },
          thresholds,
          latestSnapshot.exam.reference,
          baselineSnapshot.exam.reference,
        )
        : undefined;

      const allAssets = await db.assets.where('patientId').equals(patient.id).toArray();
      const readyAssets = allAssets
        .filter((asset) => !asset.deletedAt && asset.status === 'READY')
        .sort((a, b) => b.examinedAt.localeCompare(a.examinedAt));
      const sortedOral = [...oralExams].sort((a, b) => b.examinedAt.localeCompare(a.examinedAt));
      const latestOralExam = sortedOral[0];
      const treatmentHistory = buildToothHistory({
        encounters, receivables, oralExams: sortedOral,
      }, todayLocal());

      const generated = generateOralReport({
        patientName: patient.name,
        generatedOn: todayLocal(),
        encounters,
        receivables,
        oralExams: sortedOral,
        periodontal: latestExam && latestSnapshot && latestSummary ? {
          latest: { exam: latestExam, summary: latestSummary },
          baseline: baselineExam && baselineSnapshot && baselineSummary
            ? { exam: baselineExam, summary: baselineSummary }
            : undefined,
          comparison,
        } : undefined,
        assets: readyAssets,
        thresholds,
      });

      if (seq !== requestId.current) return;
      const initialTooth = latestOralExam
        ? Object.keys(latestOralExam.findings ?? {})[0] ?? latestSnapshot?.teeth.find((t) => t.included)?.toothCode ?? '16'
        : latestSnapshot?.teeth.find((t) => t.included)?.toothCode ?? '16';
      setData({
        thresholds,
        generated,
        latestOralExam,
        oralFindings: latestOralExam?.findings ?? {},
        treatmentHistory,
        latestPerio: latestExam && latestSnapshot && latestSummary
          ? {
            exam: latestExam,
            summary: latestSummary,
            teeth: latestSnapshot.teeth,
            sites: latestSites,
          }
          : undefined,
        baselinePerio: baselineExam && baselineSnapshot && baselineSummary
          ? { exam: baselineExam, summary: baselineSummary }
          : undefined,
        comparison,
        baselineMap: baselineSnapshot ? buildBaselineMap(baselineSnapshot) : undefined,
        assets: readyAssets,
        recentEncounters: listClinicalEncounters(encounters).slice(0, 4),
        initialToothCode: initialTooth,
      });
      setForm({
        title: generated.title,
        findings: generated.findings,
        diagnosis: generated.diagnosis,
        advice: generated.advice,
        patientSummary: generated.patientSummary,
        examVersionIds: generated.referencedExamVersionIds,
        assetIds: generated.referencedAssetIds,
      });
      setSelectedToothCode(initialTooth);
      setSelectedPerioTooth(latestSnapshot?.teeth.find((tooth) => tooth.included)?.toothCode ?? '16');
      setPerioSide('BUCCAL');
    } catch (error) {
      if (seq === requestId.current) {
        setPrepError(error instanceof Error ? error.message : '报告资料汇总失败');
      }
    } finally {
      if (seq === requestId.current) setPreparing(false);
    }
  };

  useEffect(() => {
    if (!open) {
      requestId.current += 1;
      return;
    }
    void loadReportData();
    return () => { requestId.current += 1; };
    // 打开时读取一次完整资料，避免页面实时查询刷新覆盖医生正在审核的文本。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, patient.id]);

  const generated = data?.generated;
  const selectedFindings = data?.oralFindings[selectedToothCode] ?? [];
  const selectedHistory = data?.treatmentHistory.get(selectedToothCode);
  const selectedExplicit = primaryObservedFinding(selectedFindings);
  const selectedCurrentKind = selectedExplicit?.kind ?? selectedHistory?.current?.kind;
  const selectedCurrentLabel = selectedCurrentKind
    ? TOOTH_TREATMENT_META[selectedCurrentKind as ToothTreatmentKind]?.label
      ?? ORAL_FINDING_LABELS[selectedCurrentKind as keyof typeof ORAL_FINDING_LABELS]
    : undefined;
  const selectedCurrentColor = selectedCurrentKind
    ? TOOTH_TREATMENT_META[selectedCurrentKind as ToothTreatmentKind]?.color
      ?? ORAL_FINDING_COLORS[selectedCurrentKind as keyof typeof ORAL_FINDING_COLORS]
    : undefined;

  const oralStats = useMemo(() => {
    if (!data) return { findingTeeth: 0, findingItems: 0, treatmentTeeth: 0, normal: false };
    const entries = Object.entries(data.oralFindings).filter(([, items]) => items.length > 0);
    const treatmentTeeth = [...data.treatmentHistory.values()].filter((item) => !!item.current).length;
    return {
      findingTeeth: entries.length,
      findingItems: entries.reduce((sum, [, items]) => sum + items.length, 0),
      treatmentTeeth,
      normal: !!data.latestOralExam?.allNormal && !entries.length,
    };
  }, [data]);

  const updateForm = (key: keyof ReportForm, value: string) => {
    setForm((current) => ({ ...current, [key]: value }));
  };

  const regenerate = () => {
    if (!generated) return;
    if (JSON.stringify(form) !== JSON.stringify({
      title: generated.title, findings: generated.findings, diagnosis: generated.diagnosis,
      advice: generated.advice, patientSummary: generated.patientSummary,
      examVersionIds: generated.referencedExamVersionIds, assetIds: generated.referencedAssetIds,
    })
      && !window.confirm('将用最新数据重新生成报告文本，当前手动修改的内容会被覆盖，确定继续吗？')) return;
    void loadReportData();
  };

  const confirmGenerate = async () => {
    if (!currentUser) { toast('登录状态已失效，请重新登录', 'error'); return; }
    if (!data || !reviewed || saving) return;
    if (!form.title.trim() || !form.findings.trim() || !form.diagnosis.trim() || !form.advice.trim()) {
      toast('请完整填写报告标题、检查所见、评估提示和治疗建议', 'error');
      return;
    }
    setSaving(true);
    try {
      const report = await saveReportDraft({
        patientId: patient.id,
        encounterId: data.latestOralExam?.encounterId,
        title: form.title.trim(),
        examVersionIds: form.examVersionIds,
        assetIds: form.assetIds,
        findings: form.findings,
        diagnosis: form.diagnosis,
        advice: form.advice,
        patientSummary: form.patientSummary,
      }, currentUser.id);
      setSavedReport(report);
      toast(`报告 ${report.reportNo} 草稿已生成`);
    } catch (error) {
      toast(error instanceof Error ? error.message : '生成报告失败', 'error');
    } finally {
      setSaving(false);
    }
  };

  const close = () => {
    if (saving) return;
    onClose();
  };

  const footer = savedReport ? (
    <>
      <Button onClick={close}>关闭</Button>
      <Button variant="primary" icon={<FileText size={13} />} onClick={() => { onClose(); navigate(`/reports/${savedReport.id}`); }}>
        打开报告详情
      </Button>
    </>
  ) : (
    <>
      <Button onClick={close}>取消</Button>
      <Button icon={<RotateCcw size={13} />} disabled={preparing || saving || !data} onClick={regenerate}>重新生成</Button>
      <Button
        variant="primary"
        icon={<ShieldCheck size={13} />}
        loading={saving}
        disabled={preparing || !data || !reviewed}
        onClick={() => void confirmGenerate()}
      >
        审核通过并生成报告
      </Button>
    </>
  );

  return (
    <Modal
      open={open}
      onClose={close}
      title={<span className="oral-report-modal-title"><ClipboardCheck size={17} />口腔综合报告</span>}
      description={`${patient.name} · ${patient.chartNo || '未填写门诊号'} · 汇总口腔检查、牙周对比、既往病历与影像照片，经医生审核后生成报告草稿`}
      width={1180}
      className="oral-report-modal"
      footer={footer}
    >
      {preparing ? (
        <div className="oral-report-loading">正在汇总患者口腔检查、牙周对比、病历与照片资料…</div>
      ) : prepError ? (
        <Notice tone="red">
          报告资料加载失败：{prepError}
          <div style={{ marginTop: 8 }}><Button size="sm" icon={<RotateCcw size={12} />} onClick={() => void loadReportData()}>重新加载</Button></div>
        </Notice>
      ) : !data ? (
        <Notice tone="orange">尚未载入可用的报告资料。</Notice>
      ) : (
        <div className="oral-report-sheet">
          <div className="oral-report-meta">
            <span><Badge tone="orange">待医生审核</Badge></span>
            <span>≤ 生成日期：{todayLocal()}</span>
            <span>最近口腔检查：{data.latestOralExam ? formatDate(data.latestOralExam.examinedAt) : '暂无'}</span>
            <span>牙周对比：{data.latestPerio ? `${data.latestPerio.exam.examNo}${data.baselinePerio ? ` vs ${data.baselinePerio.exam.examNo}` : '（暂无既往）'}` : '暂无已确认检查'}</span>
            <span>照片/资料：{data.assets.length} 项</span>
          </div>
          {data.generated.keyPoints.length > 0 && (
            <div className="oral-report-keypoints">
              {data.generated.keyPoints.map((point) => <span key={point}><Check size={11} />{point}</span>)}
            </div>
          )}
          {hasUnsavedOralDraft && (
            <Notice tone="orange">当前口腔检查有未保存的修改，本报告仅引用已保存的检查记录；如需纳入本次修改，请先关闭报告并保存检查。</Notice>
          )}

          <section className="oral-report-section">
            <div className="oral-report-section-head">
              <h3><Stethoscope size={15} />口腔情况可视化</h3>
              <span>{data.latestOralExam ? `${data.latestOralExam.allNormal && !oralStats.findingItems ? '本次牙体未见异常' : `已保存检查 · ${oralStats.findingTeeth} 颗牙 / ${oralStats.findingItems} 项标记`}` : '暂无已保存口腔检查'}</span>
            </div>
            <div className="oral-report-section-body">
              <div className="oral-report-oral-grid">
                <div className="oral-report-oral-chart">
                  <OralToothChart
                    findings={data.oralFindings}
                    selectedCode={selectedToothCode}
                    onSelect={setSelectedToothCode}
                    history={data.treatmentHistory}
                  />
                  <div className="oral-chart-caption">
                    <span>颜色与文字同时显示最近治疗状态及检查标记；点击牙位查看该牙信息。</span>
                    <span>当前选择：<strong>{selectedToothCode}</strong> {TOOTH_NAMES[selectedToothCode]}</span>
                  </div>
                </div>
                <aside className="oral-report-oral-side">
                  <div className="oral-report-stat-grid">
                    <div><small>异常标记牙</small><strong>{oralStats.findingTeeth}</strong></div>
                    <div><small>所见项目</small><strong>{oralStats.findingItems}</strong></div>
                    <div><small>治疗/修复牙</small><strong>{oralStats.treatmentTeeth}</strong></div>
                  </div>
                  <div className="oral-report-tooth-summary">
                    <div className="oral-report-tooth-head">
                      <strong>{selectedToothCode}</strong>
                      <span>{TOOTH_NAMES[selectedToothCode] ?? '牙位'}</span>
                      {selectedCurrentLabel && <em style={{ '--tooth-color': selectedCurrentColor } as React.CSSProperties}>{selectedCurrentLabel}</em>}
                    </div>
                    {selectedFindings.length ? <ul>
                      {selectedFindings.map((finding) => <li key={finding.kind}>
                        <i style={{ background: ORAL_FINDING_COLORS[finding.kind] }} />
                        <span>{ORAL_FINDING_LABELS[finding.kind]}{finding.surface ? ` · ${finding.surface}` : ''}{finding.note ? ` · ${finding.note}` : ''}</span>
                      </li>)}
                    </ul> : <p>本次已保存检查中未标记该牙位。</p>}
                    {selectedHistory?.events.length ? (
                      <div className="oral-report-tooth-history">
                        <small><History size={11} />治疗历程（最近 3 条）</small>
                        {[...selectedHistory.events].reverse().slice(0, 3).map((event) => (
                          <span key={event.id}>{formatDate(event.occurredAt)} · {TOOTH_TREATMENT_META[event.kind as ToothTreatmentKind]?.label ?? event.label}</span>
                        ))}
                      </div>
                    ) : <p className="oral-report-tooth-history-empty">暂无该牙位的治疗记录。</p>}
                  </div>
                  {data.latestOralExam?.note && <p className="oral-report-exam-note">整体备注：{data.latestOralExam.note}</p>}
                </aside>
              </div>
            </div>
          </section>

          <section className="oral-report-section">
            <div className="oral-report-section-head">
              <h3><GitCompareArrows size={15} />牙周检查图对比</h3>
              <span>{data.latestPerio ? (
                data.baselinePerio
                  ? `本次实线 ${formatDate(data.latestPerio.exam.examinedAt)} · 既往虚线 ${formatDate(data.baselinePerio.exam.examinedAt)}`
                  : `当前检查 ${formatDate(data.latestPerio.exam.examinedAt)} · 暂无既往确认检查`
              ) : '暂无已确认牙周检查'}</span>
            </div>
            <div className="oral-report-section-body">
              {data.latestPerio ? <>
                <div className="oral-report-perio-metrics">
                  {METRIC_CARDS.map((card) => {
                    const latestValue = card.key === 'meanPpd' ? data.latestPerio!.summary.meanPpd
                      : card.key === 'meanCal' ? data.latestPerio!.summary.meanCal
                        : card.key === 'bopRate' ? data.latestPerio!.summary.bopRate
                          : card.key === 'attentionSites' ? data.latestPerio!.summary.attentionSites
                            : data.latestPerio!.summary.deepSites;
                    const metric = data.comparison?.metrics[card.key];
                    const previous = data.comparison ? metric?.previous : null;
                    const current = data.comparison ? metric?.current : latestValue;
                    const delta = data.comparison ? metric?.delta : null;
                    const goodDirection = 'down';
                    const deltaTone = delta === null || delta === undefined || Math.abs(delta) < 0.05
                      ? 'flat'
                      : (goodDirection === 'down' ? delta < 0 : delta > 0) ? 'good' : 'bad';
                    return <div className="oral-report-metric" key={card.key}>
                      <small>{card.label}</small>
                      <strong>
                        {data.comparison && previous !== null && previous !== undefined && <em>{formatMetric(previous, card.unit)} → </em>}
                        {formatMetric(current, card.unit)}
                      </strong>
                      {data.comparison && delta !== null && delta !== undefined
                        ? <span className={deltaTone}>{deltaLabel(delta, card.unit)}</span>
                        : <span className="flat">{data.comparison ? '无法比较' : '当前值'}</span>}
                    </div>;
                  })}
                </div>
                {data.comparison && (
                  <div className="oral-report-compare-strip">
                    <span>可比位点 <strong>{data.comparison.comparable}</strong></span>
                    <span className="good">改善 <strong>{data.comparison.improved}</strong></span>
                    <span>稳定 <strong>{data.comparison.stable}</strong></span>
                    <span className={data.comparison.worsened ? 'bad' : ''}>加重 <strong>{data.comparison.worsened}</strong></span>
                    <span>新增出血 <strong>{data.comparison.newBleeding}</strong></span>
                    <span>持续出血 <strong>{data.comparison.persistentBleeding}</strong></span>
                    <span>出血消退 <strong>{data.comparison.resolvedBleeding}</strong></span>
                  </div>
                )}
                <div className="oral-report-perio-wrap">
                  <PerioChart
                    teeth={data.latestPerio.teeth}
                    sites={data.latestPerio.sites}
                    selectedToothCode={selectedPerioTooth}
                    baselineMap={data.baselineMap}
                    compareMode={!!data.baselineMap}
                    currentExamLabel={`本次 · ${formatDate(data.latestPerio.exam.examinedAt)}`}
                    baselineExamLabel={data.baselinePerio ? `既往 · ${formatDate(data.baselinePerio.exam.examinedAt)}` : undefined}
                    reference={data.latestPerio.exam.reference}
                    editable={false}
                    viewSide={perioSide}
                    onViewSideChange={setPerioSide}
                    onSelectSite={(code) => setSelectedPerioTooth(code)}
                    onSelectTooth={setSelectedPerioTooth}
                  />
                </div>
                {!data.baselinePerio && <p className="oral-report-perio-hint">当前只有一份已确认牙周检查，未生成既往虚线对比；完成下一次检查并确认后即可进行前后对比。</p>}
              </> : (
                <div className="oral-report-empty">
                  <GitCompareArrows size={24} strokeWidth={1.4} />
                  <strong>暂无已确认的牙周检查</strong>
                  <span>请先在页面下方“牙周检查”中保存并确认检查，系统即可生成牙周检查图与既往对比。</span>
                </div>
              )}
            </div>
          </section>

          <section className="oral-report-section">
            <div className="oral-report-section-head">
              <h3><FileText size={15} />既往病历与影像照片参考</h3>
              <span>病历 {data.recentEncounters.length} 份 · 资料 {data.assets.length} 项</span>
            </div>
            <div className="oral-report-section-body">
              <div className="oral-report-evidence-grid">
                <div className="oral-report-records">
                  <h4>近期病历</h4>
                  {data.recentEncounters.length ? data.recentEncounters.map((encounter) => {
                    const when = encounter.completedAt || encounter.recordWrittenAt || encounter.scheduledAt;
                    const parts = [
                      encounter.diagnosis ? `诊断：${encounter.diagnosis}` : '',
                      encounter.treatment ? `处置：${encounter.treatment}` : '',
                      encounter.treatmentPlan ? `方案：${encounter.treatmentPlan}` : '',
                      encounter.orders ? `医嘱：${encounter.orders}` : '',
                    ].filter(Boolean);
                    return <div className="oral-report-record" key={encounter.id}>
                      <div><strong>{formatDate(when)}</strong><span>{encounter.visitType === 'FOLLOW_UP' ? '复诊' : encounter.visitType === 'NEW' ? '初诊' : encounter.visitType === 'HYGIENE' ? '牙周复查' : '急诊'}</span></div>
                      <p>{parts.join('；') || encounter.chiefComplaint || encounter.oralExam || '已保存病历（无结构化摘要字段）'}</p>
                    </div>;
                  }) : <p className="oral-report-inline-empty">暂无已书写内容的既往病历。</p>}
                </div>
                <div className="oral-report-photos">
                  <h4>患者照片 / 影像资料</h4>
                  {data.assets.length ? <div className="oral-report-photo-grid">
                    {data.assets.slice(0, 8).map((asset) => {
                      const isImage = getAssetMediaKind(asset) === 'image';
                      return <figure className="oral-report-photo" key={asset.id}>
                        <div className="oral-report-photo-thumb">
                          {isImage ? <AssetThumb asset={asset} /> : <span className="oral-report-file-badge"><FileText size={20} />{ASSET_CATEGORY[asset.category]?.short ?? '资料'}</span>}
                        </div>
                        <figcaption>
                          <strong title={asset.title}>{asset.title || asset.fileName}</strong>
                          <span>{formatDate(asset.examinedAt)} · {ASSET_CATEGORY[asset.category]?.label ?? asset.category}</span>
                        </figcaption>
                      </figure>;
                    })}
                    {data.assets.length > 8 && <span className="oral-report-more-assets">另有 {data.assets.length - 8} 项资料已引用</span>}
                  </div> : <p className="oral-report-inline-empty">患者暂无已就绪的影像或照片资料；可先在“影像”页签上传后再生成报告。</p>}
                </div>
              </div>
            </div>
          </section>

          <section className="oral-report-section">
            <div className="oral-report-section-head">
              <h3><ClipboardCheck size={15} />报告内容与医生审核</h3>
              <span>可直接修改后审核确认</span>
            </div>
            <div className="oral-report-section-body">
              <div className="oral-report-form">
                <Field label="报告标题" required>
                  <input className="input input-sm" value={form.title} onChange={(event) => updateForm('title', event.target.value)} />
                </Field>
                <div className="oral-report-reference-line">
                  <span>引用牙周检查版本：{form.examVersionIds.length ? `${form.examVersionIds.length} 份已确认版本` : '无'}</span>
                  <span>引用影像/照片：{form.assetIds.length} 项</span>
                </div>
                <Field label="检查所见" required>
                  <textarea className="textarea oral-report-textarea" rows={9} value={form.findings} onChange={(event) => updateForm('findings', event.target.value)} />
                </Field>
                <Field label="评估提示 / 诊断（需医生审核）" required>
                  <textarea className="textarea oral-report-textarea" rows={6} value={form.diagnosis} onChange={(event) => updateForm('diagnosis', event.target.value)} />
                </Field>
                <Field label="治疗建议与医嘱" required>
                  <textarea className="textarea oral-report-textarea" rows={8} value={form.advice} onChange={(event) => updateForm('advice', event.target.value)} />
                </Field>
                <Field label="患者沟通摘要">
                  <textarea className="textarea oral-report-textarea" rows={3} value={form.patientSummary} onChange={(event) => updateForm('patientSummary', event.target.value)} />
                </Field>
              </div>
              <Notice tone="blue">本报告内容由系统依据患者现有病历、口腔检查、牙周检查与影像照片自动汇总生成，不替代医生诊断；请逐项核对后完成审核确认。</Notice>
              <label className={`oral-report-review ${reviewed ? 'checked' : ''}`}>
                <input type="checkbox" checked={reviewed} onChange={(event) => setReviewed(event.target.checked)} />
                <span>
                  <strong>我已审核确认</strong>
                  <small>已核对牙位图、牙周对比图、引用病历与照片，并确认以上检查所见、评估提示和治疗建议。确认后将生成正式报告草稿，可在报告中心继续提交审核、签署和发布。</small>
                </span>
              </label>
              {savedReport && (
                <Notice tone="green">报告草稿 <strong>{savedReport.reportNo}</strong> 已生成（状态：草稿）。可在报告详情中继续查看引用资料、提交审核或导出打印。</Notice>
              )}
            </div>
          </section>
        </div>
      )}
    </Modal>
  );
}
