import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  ArrowUpRight, CheckCheck, GitCompareArrows, Plus, Save, Stethoscope,
} from 'lucide-react';
import type { Patient, PeriodontalExam, SiteRecord, ToothRecord, TriState } from '@/domain/types';
import {
  EXAM_STATUS, EXAM_TYPE_LABELS, MOBILITY_LABELS, SITE_CODES, SITE_LABELS, TOOTH_NAMES, TRI_STATE_LABELS,
} from '@/domain/labels';
import { comparePeriodontalExams, normalizeSiteCal, resolvePerioSitePosition, summarizePeriodontal, type ComparisonResult } from '@/domain/perio';
import { getClinicThresholds, getExamSnapshot, getVersionSnapshot, saveExamDraft } from '@/services/perioService';
import { formatDate } from '@/services/id';
import { useSession } from '@/services/session';
import { Badge, Button, EmptyState, Field, useToast } from '@/components/ui';
import { PerioChart } from './PerioChart';
import { PerioProbeEntry } from './PerioProbeEntry';
import { PeriodontalCreateModal } from './PeriodontalCreateModal';

interface Props {
  patient: Patient;
  exams: PeriodontalExam[];
}

/** 患者详情内的牙周快捷视图；完整确认、修订、基线对比仍保留在 /perio/:id。 */
export function PerioQuickPanel({ patient, exams }: Props) {
  const navigate = useNavigate();
  const { currentUser } = useSession();
  const { toast } = useToast();
  const [selectedId, setSelectedId] = useState('');
  const [exam, setExam] = useState<PeriodontalExam>();
  const [teeth, setTeeth] = useState<ToothRecord[]>([]);
  const [sites, setSites] = useState<SiteRecord[]>([]);
  const [selectedToothCode, setSelectedToothCode] = useState('');
  const [selectedSiteId, setSelectedSiteId] = useState('');
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [loading, setLoading] = useState(false);
  const [createOpen, setCreateOpen] = useState(false);
  const [chartSide, setChartSide] = useState<'BUCCAL' | 'LINGUAL'>('BUCCAL');
  const [showMoreSiteFields, setShowMoreSiteFields] = useState(false);
  const [thresholds, setThresholds] = useState({ attentionPpd: 4, deepPpd: 6, stableChangeMm: 1 });
  const [baselineExamId, setBaselineExamId] = useState('');
  const [baseline, setBaseline] = useState<{ exam: PeriodontalExam; teeth: ToothRecord[]; sites: SiteRecord[] }>();
  const [comparison, setComparison] = useState<ComparisonResult>();
  const loadSequence = useRef(0);
  const baselineRequest = useRef(0);
  const baselineInitializedFor = useRef('');
  const editRevision = useRef(0);
  const latestSnapshot = useRef({ teeth, sites, exam });
  latestSnapshot.current = { teeth, sites, exam };
  const mounted = useRef(true);

  const visibleExams = useMemo(
    () => exams.filter((item) => item.status !== 'VOID' || selectedId === item.id),
    [exams, selectedId],
  );

  const load = async (examId: string, preserveSelection = false) => {
    const sequence = ++loadSequence.current;
    if (!examId) {
      setExam(undefined); setTeeth([]); setSites([]);
      return;
    }
    setLoading(true);
    if (!preserveSelection) {
      setExam(undefined);
      setTeeth([]);
      setSites([]);
      setBaseline(undefined);
      setBaselineExamId('');
      baselineRequest.current += 1;
      baselineInitializedFor.current = '';
    }
    try {
      const snapshot = await getExamSnapshot(examId);
      if (!mounted.current || sequence !== loadSequence.current) return;
      setExam(snapshot.exam);
      setTeeth(snapshot.teeth);
      setSites(snapshot.sites.map((site) => normalizeSiteCal(site, snapshot.exam.reference)));
      const firstTooth = snapshot.teeth.find((tooth) => tooth.included && tooth.objectType !== 'MISSING')
        ?? snapshot.teeth.find((tooth) => tooth.included);
      setSelectedToothCode((code) => preserveSelection && snapshot.teeth.some((tooth) => tooth.toothCode === code)
        ? code
        : snapshot.teeth.some((tooth) => tooth.toothCode === code) ? code : firstTooth?.toothCode ?? '16');
      const firstSite = snapshot.sites.find((site) => site.toothId === firstTooth?.id);
      setSelectedSiteId((id) => preserveSelection && snapshot.sites.some((site) => site.id === id)
        ? id
        : snapshot.sites.some((site) => site.id === id) ? id : firstSite?.id ?? '');
      setDirty(false);
    } catch (error) {
      if (sequence === loadSequence.current) toast(error instanceof Error ? error.message : '牙周检查加载失败', 'error');
    } finally {
      if (sequence === loadSequence.current) setLoading(false);
    }
  };

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; loadSequence.current += 1; };
  }, []);

  useEffect(() => {
    void getClinicThresholds().then(setThresholds);
  }, []);

  useEffect(() => {
    if (!visibleExams.length) {
      setSelectedId('');
      return;
    }
    if (!selectedId || !visibleExams.some((item) => item.id === selectedId)) {
      setSelectedId(visibleExams[0].id);
    }
  }, [visibleExams, selectedId]);

  useEffect(() => {
    if (selectedId) void load(selectedId);
    // 仅切换检查单时重新载入；保存后由 save 自己刷新，避免覆盖正在输入的内容。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedId]);

  useEffect(() => {
    if (!dirty) return;
    const beforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', beforeUnload);
    return () => window.removeEventListener('beforeunload', beforeUnload);
  }, [dirty]);

  const comparisonExams = useMemo(() => exams
    .filter((item) => item.id !== exam?.id && item.status !== 'VOID' && !!item.confirmedVersionId)
    .sort((a, b) => b.examinedAt.localeCompare(a.examinedAt)), [exams, exam?.id]);

  const loadBaseline = async (nextId: string) => {
    const requestId = ++baselineRequest.current;
    setBaselineExamId(nextId);
    if (!nextId || !exam) { setBaseline(undefined); return; }
    try {
      const historical = await getExamSnapshot(nextId);
      if (!mounted.current || requestId !== baselineRequest.current) return;
      if (!historical.exam.confirmedVersionId) throw new Error('该记录没有已确认版本');
      const confirmed = await getVersionSnapshot(historical.exam.confirmedVersionId);
      if (!mounted.current || requestId !== baselineRequest.current) return;
      setBaseline(confirmed);
    } catch (error) {
      if (requestId === baselineRequest.current) {
        setBaseline(undefined);
        toast(error instanceof Error ? error.message : '历史检查加载失败', 'error');
      }
    }
  };

  useEffect(() => {
    if (!exam || baselineInitializedFor.current === exam.id) return;
    baselineInitializedFor.current = exam.id;
    const associated = comparisonExams.find((item) => item.id === exam.baselineExamId);
    const previous = comparisonExams
      .filter((item) => item.examinedAt < exam.examinedAt || (item.examinedAt === exam.examinedAt && item.createdAt < exam.createdAt))[0];
    void loadBaseline((associated ?? previous ?? comparisonExams[0])?.id ?? '');
    // 仅在切换当前检查单时自动选择，之后保留医生手动选择。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [exam?.id, comparisonExams.length]);

  useEffect(() => {
    if (!baseline || !exam) { setComparison(undefined); return; }
    setComparison(comparePeriodontalExams(baseline, { teeth, sites }, thresholds, exam.reference, baseline.exam.reference));
  }, [baseline, teeth, sites, thresholds, exam]);

  const baselineMap = useMemo(() => {
    if (!baseline) return undefined;
    const toothCodes = new Map(baseline.teeth.map((tooth) => [tooth.id, tooth.toothCode]));
    const map = new Map<string, SiteRecord>();
    baseline.sites.forEach((site) => {
      const code = toothCodes.get(site.toothId);
      if (code) map.set(`${code}:${site.siteCode}`, site);
    });
    return map;
  }, [baseline]);

  const readOnly = exam?.status !== 'DRAFT';
  const selectedTooth = teeth.find((tooth) => tooth.toothCode === selectedToothCode);
  const selectedToothExcluded = !selectedTooth?.included || selectedTooth?.objectType === 'MISSING';
  const toothSites = SITE_CODES
    .map((code) => sites.find((site) => site.toothId === selectedTooth?.id && site.siteCode === code))
    .filter((site): site is SiteRecord => !!site);
  const selectedSite = sites.find((site) => site.id === selectedSiteId) ?? toothSites[0];
  const sitePosition = resolvePerioSitePosition(teeth, sites, selectedToothCode, selectedSite?.id);
  const lastSiteInExam = sitePosition?.sequence === sitePosition?.total;
  const summary = useMemo(
    () => summarizePeriodontal({ teeth, sites }, thresholds, exam?.reference),
    [teeth, sites, thresholds, exam?.reference],
  );

  const selectTooth = (code: string) => {
    setSelectedToothCode(code);
    const tooth = teeth.find((item) => item.toothCode === code);
    const first = SITE_CODES.map((siteCode) => sites.find((site) => site.toothId === tooth?.id && site.siteCode === siteCode)).find(Boolean);
    setSelectedSiteId(first?.id ?? '');
  };

  const moveSite = (direction: 1 | -1) => {
    const next = resolvePerioSitePosition(teeth, sites, selectedToothCode, selectedSite?.id, direction);
    if (!next) return;
    setSelectedToothCode(next.toothCode);
    setSelectedSiteId(next.siteId);
    setChartSide(['ML', 'L', 'DL'].includes(next.siteCode) ? 'LINGUAL' : 'BUCCAL');
  };

  const commitPpd = (ppd: number | undefined) => {
    if (!selectedSite) return;
    updateSite({ ppd, ...(ppd !== undefined ? { status: 'EXAMINED' as const } : {}) });
  };

  const updateSite = (patch: Partial<SiteRecord>) => {
    if (!selectedSite || readOnly || selectedToothExcluded) return;
    editRevision.current += 1;
    setSites((current) => current.map((site) => {
      if (site.id !== selectedSite.id) return site;
      const next = { ...site, ...patch };
      // 清空 PPD 且没有其他已记录检查项时，不能继续计入“已检查位点”。
      const hasFindingData = next.ppd !== undefined
        || next.gingivalMargin !== undefined
        || next.directCal !== undefined
        || next.bop !== 'NOT_ASSESSED'
        || next.suppuration !== 'NOT_ASSESSED'
        || next.plaque !== 'NOT_ASSESSED';
      next.status = hasFindingData ? 'EXAMINED' : next.status === 'UNABLE' ? 'UNABLE' : 'NOT_EXAMINED';
      return normalizeSiteCal(next, exam?.reference);
    }));
    setDirty(true);
  };

  const updatePpdFromChart = (code: string, site: SiteRecord, ppd: number | undefined) => {
    setSelectedToothCode(code);
    setSelectedSiteId(site.id);
    const targetTooth = teeth.find((tooth) => tooth.toothCode === code);
    if (readOnly || !targetTooth?.included || targetTooth.objectType === 'MISSING') return;
    editRevision.current += 1;
    setSites((current) => current.map((item) => {
      if (item.id !== site.id) return item;
      const next = {
        ...item,
        ppd,
        ...(ppd !== undefined ? { status: 'EXAMINED' as const } : {}),
      };
      const hasFindingData = next.ppd !== undefined
        || next.gingivalMargin !== undefined
        || next.directCal !== undefined
        || next.bop !== 'NOT_ASSESSED'
        || next.suppuration !== 'NOT_ASSESSED'
        || next.plaque !== 'NOT_ASSESSED';
      next.status = hasFindingData ? 'EXAMINED' : next.status === 'UNABLE' ? 'UNABLE' : 'NOT_EXAMINED';
      return normalizeSiteCal(next, exam?.reference);
    }));
    setDirty(true);
  };

  const updateTooth = (patch: Partial<ToothRecord>) => {
    if (!selectedTooth || readOnly) return;
    editRevision.current += 1;
    setTeeth((current) => current.map((tooth) => tooth.id === selectedTooth.id ? { ...tooth, ...patch } : tooth));
    // 位点是版本快照的一部分；缺失/未纳入只在统计中排除，不删除原始记录。
    setDirty(true);
  };

  const save = async () => {
    const current = latestSnapshot.current;
    const activeExam = current.exam;
    if (!activeExam || !currentUser || activeExam.status !== 'DRAFT' || saving) return;
    const revisionAtSave = editRevision.current;
    setSaving(true);
    try {
      const updated = await saveExamDraft({
        examId: activeExam.id,
        expectedUpdatedAt: activeExam.updatedAt,
        teeth: current.teeth,
        sites: current.sites,
        reference: activeExam.reference ?? 'CEJ',
        probeType: activeExam.probeType,
        referenceNote: activeExam.referenceNote,
        note: activeExam.note,
        advice: activeExam.advice,
        followUpDate: activeExam.followUpDate,
      }, currentUser.id);
      setExam(updated);
      if (editRevision.current === revisionAtSave) {
        setDirty(false);
        toast('牙周检查草稿已保存');
        await load(activeExam.id, true);
      } else {
        setDirty(true);
        toast('已保存本轮修改；保存期间又有新输入，请再次保存', 'info');
      }
    } catch (error) {
      toast(error instanceof Error ? error.message : '牙周检查保存失败', 'error');
    } finally {
      setSaving(false);
    }
  };

  const changeExam = (id: string) => {
    if (id === selectedId) return;
    if (dirty && !window.confirm('当前牙周草稿尚未保存，确定放弃修改并切换检查吗？')) return;
    setSelectedId(id);
  };

  const confirmLeaveDraft = () => !dirty
    || window.confirm('当前牙周草稿尚未保存，确定放弃修改并继续吗？');

  const openCreate = () => {
    if (!confirmLeaveDraft()) return;
    setCreateOpen(true);
  };

  const openFullExam = (tab?: 'compare') => {
    if (!exam || !confirmLeaveDraft()) return;
    navigate(tab ? `/perio/${exam.id}?tab=${tab}` : `/perio/${exam.id}`);
  };

  return (
    <section className="oral-perio-card">
      <header className="oral-section-head perio-inline-head">
        <div>
          <h2><Stethoscope size={17} />牙周检查</h2>
          <p>FDI 牙位 · 每牙六位点 · 数值与颜色共同提示，阈值不构成诊断</p>
        </div>
        <div className="oral-perio-actions">
          {visibleExams.length > 0 && <select
            className="select input-sm"
            aria-label="选择牙周检查记录"
            value={selectedId}
            onChange={(event) => changeExam(event.target.value)}
          >
            {visibleExams.map((item) => <option key={item.id} value={item.id}>
              {item.examNo} · {formatDate(item.examinedAt)} · {EXAM_STATUS[item.status].label}
            </option>)}
          </select>}
          <Button size="sm" icon={<Plus size={13} />} disabled={saving} onClick={openCreate}>新建牙周检查</Button>
          {exam && <Button size="sm" icon={<GitCompareArrows size={13} />} onClick={() => openFullExam('compare')}>历史对比</Button>}
          {exam && <Button size="sm" icon={<ArrowUpRight size={13} />} onClick={() => openFullExam()}>完整牙周页</Button>}
        </div>
      </header>

      {!visibleExams.length ? (
        <EmptyState
          compact
          icon={<Stethoscope size={28} strokeWidth={1.4} />}
          title="暂无牙周检查"
          description="可新建全口、局部或复查检查；本次不会生成任何示例牙周数值。"
          action={<Button size="sm" variant="primary" icon={<Plus size={13} />} onClick={openCreate}>新建牙周检查</Button>}
        />
      ) : loading && !exam ? (
        <div className="oral-perio-loading">正在载入牙周检查…</div>
      ) : exam ? (
        <>
          <div className="oral-perio-status-line">
            <Badge tone={EXAM_STATUS[exam.status].tone as never}>{EXAM_STATUS[exam.status].label}</Badge>
            <span>{EXAM_TYPE_LABELS[exam.type]} · {formatDate(exam.examinedAt, true)}</span>
            <span>{exam.examNo}</span>
            {dirty ? <strong className="oral-dirty">有未保存修改</strong> : <span className="oral-saved"><CheckCheck size={12} />已载入</span>}
            {readOnly && <span className="oral-readonly-hint">{exam.status === 'CONFIRMED' ? '已确认版本不可覆盖，如需修改请在完整牙周页创建修订。' : '当前状态仅可查看。'}</span>}
          </div>
          <div className="oral-perio-summary">
            <span><small>纳入牙数</small><strong>{summary.toothCount}</strong></span>
            <span><small>已检查位点</small><strong>{summary.examinedSites}<em> / {summary.expectedSites}</em></strong></span>
            <span><small>BOP 阳性</small><strong>{summary.bopPositive}<em>{summary.bopRate !== null ? ` / ${summary.bopRate}%` : ''}</em></strong><QuickDelta metric={comparison?.metrics.bopRate} unit="个百分点" /></span>
            <span><small>平均 PPD</small><strong>{summary.meanPpd ?? '—'}<em>{summary.meanPpd !== null ? ' mm' : ''}</em></strong><QuickDelta metric={comparison?.metrics.meanPpd} unit="mm" /></span>
            <span className={summary.attentionSites ? 'warning' : ''}><small>PPD ≥{thresholds.attentionPpd} mm</small><strong>{summary.attentionSites}<em> 点</em></strong><QuickDelta metric={comparison?.metrics.attentionSites} unit="点" /></span>
            <span className={summary.deepSites ? 'danger' : ''}><small>PPD ≥{thresholds.deepPpd} mm</small><strong>{summary.deepSites}<em> 点</em></strong><QuickDelta metric={comparison?.metrics.deepSites} unit="点" /></span>
          </div>
          <div className="oral-history-compare-bar">
            <div className="oral-history-compare-title"><GitCompareArrows size={14} /><strong>历史对比图</strong><span>本次实线{baseline ? ' · 历史虚线' : ' · 暂无历史虚线'}</span></div>
            {comparisonExams.length ? <select className="select input-sm" aria-label="患者面板历史对比基线" value={baselineExamId} onChange={(event) => void loadBaseline(event.target.value)}>
              <option value="">不对比历史</option>
              {comparisonExams.map((item) => <option key={item.id} value={item.id}>{item.examNo} · {formatDate(item.examinedAt)}</option>)}
            </select> : <span className="oral-history-empty">保存并确认下一次检查后，可与本次对比</span>}
          </div>

          <div className="oral-perio-workspace">
            <div className="oral-perio-chart-wrap">
              <PerioChart
                teeth={teeth}
                sites={sites}
                selectedToothCode={selectedToothCode}
                selectedSiteId={selectedSite?.id}
                baselineMap={baselineMap}
                compareMode
                currentExamLabel={`本次 · ${formatDate(exam.examinedAt)}`}
                baselineExamLabel={baseline ? `上次 · ${formatDate(baseline.exam.examinedAt)}` : undefined}
                reference={exam?.reference}
                editable={!readOnly}
                viewSide={chartSide}
                onViewSideChange={setChartSide}
                onPpdChange={updatePpdFromChart}
                onSelectSite={(code, site) => { setSelectedToothCode(code); setSelectedSiteId(site.id); setChartSide(['ML', 'L', 'DL'].includes(site.siteCode) ? 'LINGUAL' : 'BUCCAL'); }}
                onSelectTooth={selectTooth}
              />
            </div>
            <aside className={`oral-site-editor ${readOnly ? 'readonly' : ''}`}>
              <div className="oral-site-head">
                <strong>{selectedToothCode || '—'}</strong>
                <span>{TOOTH_NAMES[selectedToothCode] ?? '选择牙位'}</span>
              </div>
              {sitePosition && <div className="perio-entry-progress"><span>本牙第 <strong>{sitePosition.siteIndex + 1} / 6</strong> 点</span><span>总进度 {sitePosition.sequence} / {sitePosition.total}</span></div>}
              <div className="oral-site-tabs perio-site-sequence">
                {SITE_CODES.map((code, index) => {
                  const site = toothSites.find((item) => item.siteCode === code);
                  return <button
                    type="button"
                    key={code}
                    className={`${selectedSite?.siteCode === code ? 'active' : ''} ${site?.ppd !== undefined ? 'has-value' : ''}`}
                    title={`${index + 1}. ${SITE_LABELS[code]}`}
                    onClick={() => site && setSelectedSiteId(site.id)}
                  ><span className="site-step-index">{index + 1}</span><strong>{code}</strong><small>{site?.ppd ?? '·'}</small></button>;
                })}
              </div>
              {selectedSite ? <>
                <div className="perio-current-site-name"><strong>{SITE_LABELS[selectedSite.siteCode]}</strong><span>{SITE_CODES.indexOf(selectedSite.siteCode) + 1} / 6</span></div>
                <PerioProbeEntry
                  key={selectedSite.id}
                  site={selectedSite}
                  toothCode={selectedToothCode}
                  disabled={selectedToothExcluded}
                  readOnly={readOnly}
                  isLast={!!lastSiteInExam}
                  onCommit={commitPpd}
                  onAdvance={() => moveSite(1)}
                />
                <div className="site-nav-buttons">
                  <Button size="sm" disabled={!sitePosition || sitePosition.sequence === 1} onClick={() => moveSite(-1)}>上一点</Button>
                  <Button size="sm" variant="ghost" disabled={!sitePosition || !!lastSiteInExam} onClick={() => moveSite(1)}>跳过 / 下一点</Button>
                </div>
                <Field label="BOP 探诊出血（可选）">
                  <div className="oral-tri-state">
                    {(['YES', 'NO', 'NOT_ASSESSED'] as TriState[]).map((state) => <button
                      type="button"
                      key={state}
                      disabled={readOnly || selectedToothExcluded}
                      className={`${selectedSite.bop === state ? 'active' : ''} ${state === 'YES' ? 'yes' : ''}`}
                      onClick={() => updateSite({ bop: state })}
                    >{TRI_STATE_LABELS[state]}</button>)}
                  </div>
                </Field>
                <button type="button" className="perio-more-fields-toggle" aria-expanded={showMoreSiteFields} onClick={() => setShowMoreSiteFields((value) => !value)}>
                  {showMoreSiteFields ? '收起更多检查项' : '龈缘、溢脓、松动度等'}<span>{showMoreSiteFields ? '−' : '+'}</span>
                </button>
                {showMoreSiteFields && <div className="perio-more-site-fields">
                  <div className="oral-site-two-col">
                    <Field label="龈缘 mm">
                      <input
                        className="input input-sm"
                        type="number"
                        step={0.5}
                        value={selectedSite.gingivalMargin ?? ''}
                        disabled={readOnly || selectedToothExcluded || exam.reference !== 'CEJ'}
                        placeholder="退缩为正"
                        onChange={(event) => updateSite({ gingivalMargin: event.target.value === '' ? undefined : Number(event.target.value) })}
                      />
                    </Field>
                    <Field label="溢脓">
                      <select
                        className="select input-sm"
                        value={selectedSite.suppuration}
                        disabled={readOnly || selectedToothExcluded}
                        onChange={(event) => updateSite({ suppuration: event.target.value as TriState })}
                      >
                        {(['YES', 'NO', 'NOT_ASSESSED'] as TriState[]).map((state) => <option key={state} value={state}>{TRI_STATE_LABELS[state]}</option>)}
                      </select>
                    </Field>
                  </div>
                  <Field label="牙位松动度">
                    <select
                      className="select input-sm"
                      value={selectedTooth?.mobility ?? 'NONE'}
                      disabled={readOnly}
                      onChange={(event) => updateTooth({ mobility: event.target.value as ToothRecord['mobility'] })}
                    >
                      {Object.entries(MOBILITY_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                    </select>
                  </Field>
                </div>}
                {!readOnly && <Button variant="primary" size="sm" icon={<Save size={13} />} loading={saving} onClick={() => void save()}>保存牙周草稿</Button>}
              </> : <div className="oral-site-empty">该牙位未纳入检查或已标记缺失。可在完整牙周页调整牙位对象与纳入范围。</div>}
              <button type="button" className="oral-full-link" onClick={() => openFullExam()}>
                六位点完整录入、CAL、根分叉与复查对比 <ArrowUpRight size={12} />
              </button>
            </aside>
          </div>
        </>
      ) : null}

      <PeriodontalCreateModal
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        patientId={patient.id}
        onCreated={(created) => { setDirty(false); setSelectedId(created.id); }}
      />
    </section>
  );
}

function QuickDelta({ metric, unit }: { metric?: ComparisonResult['metrics']['meanPpd']; unit: string }) {
  if (!metric || metric.delta === null) return null;
  const delta = metric.delta;
  if (delta === 0) return <small className="oral-quick-delta flat">较上次持平</small>;
  const improved = delta < 0;
  return <small className={`oral-quick-delta ${improved ? 'good' : 'bad'}`}>
    较上次{delta < 0 ? '下降' : '上升'} {Math.abs(delta)}{unit}
  </small>;
}
