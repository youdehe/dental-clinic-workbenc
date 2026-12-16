import React, { useEffect, useMemo, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  AlertTriangle, ArrowUpRight, BookOpenCheck, Calculator, CheckCircle2, ChevronDown,
  CircleHelp, ClipboardCheck, ExternalLink, FileSearch, Info, Plus, RefreshCw,
  Settings2, ShieldAlert, Sparkles, XCircle,
} from 'lucide-react';
import { db } from '@/data/db';
import { useSession } from '@/services/session';
import {
  MEDICAL_EXEMPTION_LABELS, TAXPAYER_LABELS, TAX_ENTITY_LABELS, TAX_RULE_LABELS,
  type TaxPeriodInput, type TaxPolicy, type TaxProfile,
} from '@/domain/taxAnalysis';
import { formatMoneyFen, parseAmountToFen } from '@/services/financeService';
import {
  buildTaxEvidence, buildTaxRisks, buildTaxSuggestions, calculateIncomeTax, calculateVat,
  resolveTaxRules, type TaxCalculationResult, type TaxEvidence, type TaxRisk,
} from '@/services/taxAnalysisService';
import {
  addOfficialPolicyLink, adoptPolicyUpdate, checkPolicyUpdates, ensureTaxPolicies,
  policySearchUrl,
} from '@/services/taxPolicyService';
import {
  getTaxProfile, saveTaxPeriodInput, saveTaxProfile, taxPeriodInputId,
} from '@/services/taxSettingsService';
import { Badge, Button, Card, EmptyState, Field, Modal, Notice, Tabs, useToast } from './ui';

type TaxView = 'risks' | 'calculations' | 'policies';

interface FinanceTaxPanelProps {
  fromKey: string;
  toKey: string;
  previousFrom: string;
  previousTo: string;
  rangeValid: boolean;
}

const GROUPS = { FINANCE: '财务风险', TAX: '税务风险', DATA: '数据核对' } as const;
const SEVERITY = {
  HIGH: { label: '高优先级', tone: 'red' as const },
  MEDIUM: { label: '需核对', tone: 'orange' as const },
  INFO: { label: '提示', tone: 'blue' as const },
};
const POLICY_STATUS = {
  VERIFIED: { label: '已核对原文', tone: 'green' as const },
  UNVERIFIED: { label: '未在线核对', tone: 'gray' as const },
  UPDATE_AVAILABLE: { label: '更新待复核', tone: 'orange' as const },
  CHECK_FAILED: { label: '更新失败', tone: 'red' as const },
};

function yuan(fen: number | undefined) {
  return fen === undefined ? '—' : formatMoneyFen(fen);
}

function dateTime(value?: string) {
  if (!value) return '尚未核对';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString('zh-CN', { hour12: false });
}

function daysSince(value?: string) {
  if (!value) return Number.POSITIVE_INFINITY;
  return (Date.now() - new Date(value).getTime()) / 86_400_000;
}

export function FinanceTaxPanel({ fromKey, toKey, previousFrom, previousTo, rangeValid }: FinanceTaxPanelProps) {
  const { currentUser, can } = useSession();
  const isAdmin = can('action.taxManage');
  const { toast } = useToast();
  const [view, setView] = useState<TaxView>('risks');
  const [profile, setProfile] = useState<TaxProfile | undefined>();
  const [profileOpen, setProfileOpen] = useState(false);
  const [dataEditor, setDataEditor] = useState<'VAT' | 'ANNUAL' | null>(null);
  const [year, setYear] = useState(() => String(new Date().getFullYear()));
  const [vatPeriod, setVatPeriod] = useState(() => {
    const now = new Date();
    return `${now.getFullYear()}-Q${Math.floor(now.getMonth() / 3) + 1}`;
  });
  const filingPeriod = profile?.filingPeriod ?? 'QUARTER';
  useEffect(() => {
    const now = new Date();
    const expected = filingPeriod === 'MONTH'
      ? `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`
      : `${now.getFullYear()}-Q${Math.floor(now.getMonth() / 3) + 1}`;
    setVatPeriod((current) => {
      const valid = filingPeriod === 'MONTH' ? /^\d{4}-\d{2}$/.test(current) : /^\d{4}-Q[1-4]$/.test(current);
      return valid ? current : expected;
    });
  }, [filingPeriod]);
  const [checking, setChecking] = useState(false);
  const [checkingId, setCheckingId] = useState('');
  const [adoptingId, setAdoptingId] = useState('');
  const [addOpen, setAddOpen] = useState(false);
  const [expandedRisk, setExpandedRisk] = useState<string | null>(null);
  const [policyDetail, setPolicyDetail] = useState<TaxPolicy | null>(null);

  const transactions = useLiveQuery(() => db.financeTransactions.toArray(), [], []) ?? [];
  const receivables = useLiveQuery(() => db.receivables.toArray(), [], []) ?? [];
  const settlements = useLiveQuery(() => db.memberSettlements.toArray(), [], []) ?? [];
  const policies = useLiveQuery(() => db.taxPolicies.toArray(), [], []) ?? [];
  const periodInputs = useLiveQuery(() => db.taxPeriodInputs.toArray(), [], []) ?? [];

  useEffect(() => {
    void ensureTaxPolicies().catch((error) => toast(error instanceof Error ? error.message : '政策基线初始化失败', 'error'));
    void getTaxProfile().then(setProfile).catch(() => setProfile(undefined));
  }, [toast]);

  const previousFromKey = rangeValid ? previousFrom : '';
  const previousToKey = rangeValid ? previousTo : '';
  const evidence = useMemo(() => buildTaxEvidence(
    transactions, receivables, settlements,
    rangeValid ? fromKey : '', rangeValid ? toKey : '', transactions, previousFromKey, previousToKey,
  ), [transactions, receivables, settlements, rangeValid, fromKey, toKey, previousFromKey, previousToKey]);

  const selectedVatKey = /^\d{4}-Q[1-4]$/.test(vatPeriod)
    ? vatPeriod : /^\d{4}-\d{2}$/.test(vatPeriod) ? vatPeriod : '';
  const vatInput = periodInputs.find((item) => item.id === taxPeriodInputId(Number(vatPeriod.slice(0, 4)), 'VAT', selectedVatKey));
  const annualInput = periodInputs.find((item) => item.id === taxPeriodInputId(Number(year), 'ANNUAL', year));
  const rules = useMemo(() => resolveTaxRules(policies), [policies]);
  const rollingSales = vatInput?.rolling12MonthSalesFen;
  const income = useMemo(() => calculateIncomeTax(profile ?? emptyProfile, annualInput, rules), [profile, annualInput, rules]);
  const annualTaxableIncome = income.available
    ? income.lines.find((line) => line.label === '参考应纳税所得额')?.valueFen
    : undefined;
  const risks = useMemo(() => buildTaxRisks(evidence, profile ?? {
    id: 'current', tenantId: '', clinicId: '', createdAt: '', updatedAt: '', syncVersion: 1,
    entityType: 'UNKNOWN', taxpayerType: 'UNKNOWN', filingPeriod: 'QUARTER',
    medicalVatExemption: 'UNKNOWN', collectionMethod: 'UNKNOWN', smallLowProfitConfirmed: false,
    sixTaxRelief: 'UNKNOWN',
  }, rollingSales, annualTaxableIncome, rules).filter((risk) => rangeValid || risk.id !== 'no-transactions'), [evidence, profile, rollingSales, annualTaxableIncome, rules, rangeValid]);
  const vat = useMemo(() => calculateVat(profile ?? emptyProfile, vatInput, rules), [profile, vatInput, rules]);
  const suggestions = useMemo(() => buildTaxSuggestions(profile ?? emptyProfile, risks, vat, income), [profile, risks, vat, income]);
  const pendingPolicies = policies.filter((policy) => policy.status === 'UPDATE_AVAILABLE').length;
  const highRisks = risks.filter((risk) => risk.severity === 'HIGH').length;

  const runPolicyUpdate = async () => {
    if (!currentUser || checking) return;
    setChecking(true);
    try {
      const results = await checkPolicyUpdates(currentUser.id);
      const failed = results.filter((item) => !item.ok).length;
      const changed = results.filter((item) => item.pendingAdoption).length;
      if (failed && !changed) toast(`更新未完成：${failed} 项失败。原有依据和测算规则未改变，请查看失败原因。`, 'error');
      else if (changed) toast(`检查完成：${changed} 项原文变化待复核${failed ? `，${failed} 项失败` : ''}。确认采用后才会改变测算。`, 'info');
      else toast(`已成功核对 ${results.filter((item) => item.ok).length} 项官方依据；未检测到正文变化。`);
    } catch (error) {
      toast(error instanceof Error ? error.message : '政策更新失败', 'error');
    } finally { setChecking(false); }
  };

  const checkOne = async (policy: TaxPolicy) => {
    if (!currentUser || checkingId) return;
    setCheckingId(policy.id);
    try {
      const result = (await checkPolicyUpdates(currentUser.id, [policy.id]))[0];
      if (result?.ok) toast(result.message, result.pendingAdoption ? 'info' : undefined);
      else toast(result?.message || '核对失败，原规则未改变', 'error');
    } catch (error) { toast(error instanceof Error ? error.message : '核对失败', 'error'); }
    finally { setCheckingId(''); }
  };

  const adopt = async (policy: TaxPolicy) => {
    if (!currentUser) return;
    setAdoptingId(policy.id);
    try {
      await adoptPolicyUpdate(currentUser.id, policy.id);
      toast('已采用该政策核对结果，后续测算已按新规则更新；历史流水未改动。');
      setPolicyDetail(null);
    } catch (error) { toast(error instanceof Error ? error.message : '采用失败', 'error'); }
    finally { setAdoptingId(''); }
  };

  const openPolicy = (id: string) => {
    const policy = policies.find((item) => item.id === id);
    if (policy) setPolicyDetail(policy);
    else window.open(policySearchUrl(id), '_blank', 'noopener,noreferrer');
  };

  return <div className="tax-analysis">
    <Notice tone="orange" icon={<ShieldAlert size={16} />}>
      本模块用于内部财务核对与税务资料准备，不是税务稽查结论、纳税申报表或鉴证意见。系统流水不等于会计收入；参考税额须经账簿、发票、合同及主管税务机关口径复核。
    </Notice>
    {!rangeValid && <Notice tone="red">顶部日期区间无效，本期资金与流水风险暂不判断；下方所属期税务测算和政策依据仍可独立使用。</Notice>}

    <div className="tax-overview-grid">
      <TaxMetric label="本期核对流水" value={rangeValid ? `${evidence.transactionCount}` : '—'} unit={rangeValid ? '笔' : ''} hint={`${fromKey || '日期无效'} 至 ${toKey || '—'}`} icon={<FileSearch size={17} />} />
      <TaxMetric label="高优先级事项" value={`${highRisks}`} unit="项" hint={`共 ${risks.length} 项风险与数据核对提示`} tone={highRisks ? 'red' : 'green'} icon={<AlertTriangle size={17} />} />
      <TaxMetric label="待复核政策" value={`${pendingPolicies}`} unit="项" hint={pendingPolicies ? '关键规则确认采用后才参与测算' : '政策更新不会自动改税率'} tone={pendingPolicies ? 'orange' : 'blue'} icon={<BookOpenCheck size={17} />} />
      <TaxMetric label="医疗免税条件" value={profile?.medicalVatExemption === 'ELIGIBLE' ? '已确认' : profile?.medicalVatExemption === 'PARTIAL' ? '部分符合' : profile?.medicalVatExemption === 'INELIGIBLE' ? '不符合' : '待确认'} hint="主体、价格、项目需逐项核对" tone={profile?.medicalVatExemption === 'UNKNOWN' ? 'orange' : 'green'} icon={<ClipboardCheck size={17} />} />
    </div>

    <Card className="tax-workspace-card">
      <div className="tax-toolbar">
        <Tabs<TaxView>
          value={view} onChange={setView}
          items={[
            { value: 'risks', label: '风险预警', count: risks.length },
            { value: 'calculations', label: '财税测算与建议' },
            { value: 'policies', label: '政策依据与更新', count: pendingPolicies || undefined },
          ]}
        />
        <div className="tax-toolbar-actions">
          <Button size="sm" icon={<Settings2 size={14} />} onClick={() => setProfileOpen(true)}>税务档案</Button>
          {isAdmin && <Button size="sm" variant="primary" icon={<RefreshCw size={14} />} loading={checking} onClick={() => void runPolicyUpdate()}>检查政策更新</Button>}
        </div>
      </div>

      {view === 'risks' && <RiskView
        evidence={evidence} risks={risks} expandedRisk={expandedRisk}
        onToggle={(id) => setExpandedRisk(expandedRisk === id ? null : id)} onPolicy={openPolicy}
        onSetup={() => setProfileOpen(true)} onCalculate={() => setView('calculations')}
      />}
      {view === 'calculations' && <CalculationView
        profile={profile} year={year} setYear={setYear} vatPeriod={vatPeriod} setVatPeriod={setVatPeriod}
        vatInput={vatInput} annualInput={annualInput} vat={vat} income={income}
        suggestions={suggestions} isAdmin={isAdmin}
        onEdit={(type) => setDataEditor(type)} onPolicy={openPolicy} onSetup={() => setProfileOpen(true)}
      />}
      {view === 'policies' && <PolicyView
        policies={policies} checking={checking} checkingId={checkingId} isAdmin={isAdmin} onCheck={() => void runPolicyUpdate()}
        onCheckOne={(policy) => void checkOne(policy)} onAdd={() => setAddOpen(true)} onDetail={setPolicyDetail} onAdopt={(policy) => void adopt(policy)} adoptingId={adoptingId}
      />}
    </Card>

    <TaxProfileModal open={profileOpen} profile={profile} readOnly={!isAdmin} onClose={() => setProfileOpen(false)} onSaved={(saved) => { setProfile(saved); setProfileOpen(false); toast('税务档案已保存，风险和测算路径已更新'); }} />
    {dataEditor && currentUser && <TaxDataModal
      type={dataEditor} year={Number(year)} periodKey={dataEditor === 'VAT' ? selectedVatKey : year}
      profile={profile} initial={dataEditor === 'VAT' ? vatInput : annualInput}
      onClose={() => setDataEditor(null)}
      onSaved={() => { setDataEditor(null); toast('所属期财税数据已保存，测算结果已更新'); }}
      actorId={currentUser.id}
    />}
    <AddPolicyModal open={addOpen} onClose={() => setAddOpen(false)} onSaved={() => { setAddOpen(false); toast('官方政策链接已收录；请随后执行核对'); }} />
    <Modal open={!!policyDetail} onClose={() => setPolicyDetail(null)} title={policyDetail?.title ?? '政策依据'} width={720}
      footer={<>
        <Button onClick={() => setPolicyDetail(null)}>关闭</Button>
        {policyDetail && <a className="btn btn-secondary btn-md" href={policyDetail.url} target="_blank" rel="noreferrer">打开官方原文<ExternalLink size={14} /></a>}
        {isAdmin && policyDetail?.status === 'UPDATE_AVAILABLE' && <Button variant="primary" loading={adoptingId === policyDetail.id} onClick={() => void adopt(policyDetail)}>确认采用更新</Button>}
      </>}>
      {policyDetail && <PolicyDetail policy={policyDetail} onAdopt={() => void adopt(policyDetail)} adopting={adoptingId === policyDetail.id} isAdmin={isAdmin} />}
    </Modal>
  </div>;
}

const emptyProfile: TaxProfile = {
  id: 'current', tenantId: '', clinicId: '', createdAt: '', updatedAt: '', syncVersion: 1,
  entityType: 'UNKNOWN', taxpayerType: 'UNKNOWN', filingPeriod: 'QUARTER',
  medicalVatExemption: 'UNKNOWN', collectionMethod: 'UNKNOWN', smallLowProfitConfirmed: false,
  sixTaxRelief: 'UNKNOWN',
};

function TaxMetric({ label, value, unit, hint, icon, tone = 'blue' }: { label: string; value: string; unit?: string; hint: string; icon: React.ReactNode; tone?: string }) {
  return <div className="metric tax-metric">
    <div className="metric-label"><span>{label}</span><i className={`finance-kpi-icon tone-${tone}`}>{icon}</i></div>
    <div className="metric-value">{value}{unit && <small>{unit}</small>}</div>
    <div className="metric-hint" title={hint}>{hint}</div>
  </div>;
}

function RiskView({ evidence, risks, expandedRisk, onToggle, onPolicy, onSetup, onCalculate }: {
  evidence: TaxEvidence; risks: TaxRisk[]; expandedRisk: string | null;
  onToggle: (id: string) => void; onPolicy: (id: string) => void; onSetup: () => void; onCalculate: () => void;
}) {
  const bridge = [
    { label: '治疗 / 检查等现金收款', value: evidence.treatmentCashFen, note: '不含储值充值、卡费和非现金核销' },
    { label: '会员储值充值', value: evidence.rechargeCashFen, note: '资金流入，不直接等同当期治疗收入' },
    { label: '会员卡费', value: evidence.membershipFeeCashFen, note: '按合同、服务期间及财税口径另行判断' },
    { label: '现金患者退款', value: evidence.cashRefundFen, note: '在现金支出中单独列示，不与运营费用混合' },
    { label: '余额 / 积分等非现金治疗流水', value: evidence.nonCashTreatmentFen, note: '无当期现金流入，但可能对应已完成医疗服务' },
    { label: '优惠券核销', value: evidence.couponDiscountFen, note: '来自有效会员结算批次，不重复生成现金收入' },
  ];
  return <>
    <div className="tax-bridge-section">
      <div className="tax-section-heading"><div><strong>资金与收入核对桥</strong><span>所选区间 · 仅作为账簿核对线索，不直接生成计税收入</span></div><Badge tone="gray">{evidence.settlementCount} 个有效会员结算批次</Badge></div>
      <div className="tax-bridge-grid">
        {bridge.map((item) => <div key={item.label}><span>{item.label}</span><strong>{yuan(item.value)}<small> 元</small></strong><em>{item.note}</em></div>)}
      </div>
    </div>
    <div className="tax-risk-layout">
      <div className="tax-risk-list">
        <div className="tax-section-heading"><div><strong>风险与数据完整性清单</strong><span>按优先级排序；阈值是内部核对线，不是处罚或违法判断</span></div></div>
        {!risks.length && <EmptyState compact title="暂无触发事项" description="仍需按季度/年度核对账簿、发票和申报数据。" />}
        {risks.map((risk) => {
          const open = expandedRisk === risk.id;
          return <article className={`tax-risk-item severity-${risk.severity.toLowerCase()}`} key={risk.id}>
            <button type="button" className="tax-risk-main" onClick={() => onToggle(risk.id)} aria-expanded={open}>
              <i className="tax-risk-icon">{risk.severity === 'INFO' ? <Info size={17} /> : <AlertTriangle size={17} />}</i>
              <span className="tax-risk-copy"><span className="tax-risk-title"><strong>{risk.title}</strong><Badge tone={SEVERITY[risk.severity].tone}>{SEVERITY[risk.severity].label}</Badge><Badge tone="gray">{GROUPS[risk.group]}</Badge></span><span className="tax-risk-fact">{risk.fact}</span></span>
              <ChevronDown size={16} className={open ? 'is-open' : ''} />
            </button>
            {open && <div className="tax-risk-detail">
              <div><span>建议处理</span><p>{risk.action}</p></div>
              <div><span>触发规则</span><p>{risk.rule}</p></div>
              {!!risk.policyIds?.length && <div className="tax-policy-links"><span>依据：</span>{risk.policyIds.map((id) => <button key={id} type="button" onClick={() => onPolicy(id)}>{id === 'medical-vat-qa' ? '医疗服务免税问答' : id === 'vat-law' ? '增值税法' : id === 'eit-implementation' ? '企业所得税实施条例' : '查看政策'}<ExternalLink size={11} /></button>)}</div>}
            </div>}
          </article>;
        })}
      </div>
      <aside className="tax-risk-aside">
        <Card>
          <div className="card-title">先补齐三项基础信息</div>
          <ol className="tax-checklist">
            <li><span>1</span><div><strong>税务主体与纳税人身份</strong><p>公司、个体户、合伙或非营利；小规模/一般纳税人。</p></div></li>
            <li><span>2</span><div><strong>医疗免税适用条件</strong><p>执业资质、价格、项目及美容医疗排除项。</p></div></li>
            <li><span>3</span><div><strong>账簿与申报口径数据</strong><p>收入、利润、成本、工资、亏损及发票数据。</p></div></li>
          </ol>
          <Button variant="primary" size="sm" icon={<Settings2 size={14} />} onClick={onSetup}>填写税务档案</Button>
          <Button size="sm" icon={<Calculator size={14} />} onClick={onCalculate}>进入财税测算</Button>
        </Card>
        <Notice tone="gray" icon={<CircleHelp size={15} />}>应收余额取截至 {evidence.to || '—'} 的有效单据快照；无到期日的账单不判逾期。</Notice>
      </aside>
    </div>
  </>;
}

function CalculationView({ profile, year, setYear, vatPeriod, setVatPeriod, vatInput, annualInput, vat, income, suggestions, isAdmin, onEdit, onPolicy, onSetup }: {
  profile?: TaxProfile; year: string; setYear: (year: string) => void;
  vatPeriod: string; setVatPeriod: (period: string) => void;
  vatInput?: TaxPeriodInput; annualInput?: TaxPeriodInput;
  vat: TaxCalculationResult; income: TaxCalculationResult;
  suggestions: ReturnType<typeof buildTaxSuggestions>; isAdmin: boolean;
  onEdit: (type: 'VAT' | 'ANNUAL') => void; onPolicy: (id: string) => void; onSetup: () => void;
}) {
  const years = useMemo(() => {
    const current = new Date().getFullYear();
    return Array.from({ length: 7 }, (_, index) => String(current - index));
  }, []);
  return <div className="tax-calculation-view">
    <div className="tax-period-bar">
      <div><strong>所属期</strong><span>增值税按具体月/季，所得税按纳税年度；不会把顶部区间直接当作全年收入。</span></div>
      <div className="tax-period-controls">
        <label>年度<select className="select" value={year} onChange={(event) => setYear(event.target.value)}>{years.map((item) => <option key={item}>{item}</option>)}</select></label>
        <label>增值税期<select className="select" value={vatPeriod} onChange={(event) => setVatPeriod(event.target.value)}>
          {Array.from({ length: 8 }, (_, index) => {
            const date = new Date();
            const step = profile?.filingPeriod === 'MONTH' ? 1 : 3;
            date.setMonth(date.getMonth() - index * step);
            const value = profile?.filingPeriod === 'MONTH'
              ? `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`
              : `${date.getFullYear()}-Q${Math.floor(date.getMonth() / 3) + 1}`;
            return <option key={value} value={value}>{value}</option>;
          })}
        </select></label>
      </div>
    </div>
    <div className="tax-calc-grid">
      <CalculationCard title="增值税" subtitle="申报口径销售额，不是收银总额" result={vat} input={vatInput} onEdit={() => onEdit('VAT')} onSetup={onSetup} isAdmin={isAdmin} profile={profile} />
      <CalculationCard title={profile?.entityType === 'INDIVIDUAL' ? '个体工商户经营所得' : '企业所得税'} subtitle="年度账载数据与纳税调整参考" result={income} input={annualInput} onEdit={() => onEdit('ANNUAL')} onSetup={onSetup} isAdmin={isAdmin} profile={profile} />
    </div>
    <Card className="tax-suggestions-card">
      <div className="card-header"><div><div className="card-title">合理化与合规筹划建议</div><span className="card-extra">依据真实风险与已填数据生成；不含买票、隐匿收入或无实质拆分方案</span></div></div>
      <div className="tax-suggestion-grid">
        {suggestions.map((item) => <article key={item.id} className={`tax-suggestion priority-${item.priority.toLowerCase()}`}>
          <div><Badge tone={item.priority === 'HIGH' ? 'red' : item.priority === 'MEDIUM' ? 'orange' : 'gray'}>{item.priority === 'HIGH' ? '优先处理' : item.priority === 'MEDIUM' ? '定期复核' : '日常管理'}</Badge><strong>{item.title}</strong></div>
          <p>{item.description}</p><em>{item.action}</em>
          <div className="tax-policy-links">{item.policyIds.map((id) => <button type="button" key={id} onClick={() => onPolicy(id)}>查看政策依据<ArrowUpRight size={11} /></button>)}</div>
        </article>)}
      </div>
    </Card>
  </div>;
}

function CalculationCard({ title, subtitle, result, input, onEdit, onSetup, isAdmin, profile }: {
  title: string; subtitle: string; result: TaxCalculationResult; input?: TaxPeriodInput;
  onEdit: () => void; onSetup: () => void; isAdmin: boolean; profile?: TaxProfile;
}) {
  return <Card className="tax-calc-card">
    <div className="card-header">
      <div><div className="card-title">{title}</div><span className="card-extra">{subtitle}</span></div>
      <Button size="sm" variant={input ? 'secondary' : 'primary'} disabled={!isAdmin} onClick={onEdit}>{input ? '修改录入' : '录入数据'}</Button>
    </div>
    <div className="tax-calc-body">
      <div className={`tax-calc-result ${result.available ? 'is-ready' : 'is-incomplete'}`}>
        <span>{result.available ? `${title === '增值税' ? '参考增值税' : '参考所得税'}（非申报金额）` : '暂不能生成最终税额'}</span>
        <strong>{result.payableFen === undefined ? '—' : `${yuan(result.payableFen)}`}{result.payableFen !== undefined && <small> 元</small>}</strong>
        <em>{result.available ? '未覆盖事项及地方税费见下方提示' : '补齐以下资料后再计算；未知项不会自动按 0 处理'}</em>
      </div>
      {(profile?.entityType === 'UNKNOWN' || profile?.taxpayerType === 'UNKNOWN') && <Button size="sm" variant="link" onClick={onSetup}>先完善税务主体档案 →</Button>}
      {!!result.missing.length && <div className="tax-missing-list"><strong>待补充 / 待确认</strong><ul>{result.missing.map((item) => <li key={item}>{item}</li>)}</ul></div>}
      {!!result.lines.length && <div className="table-wrap"><table className="tax-calc-table"><thead><tr><th>计算项目</th><th className="numeric">金额（元）</th></tr></thead><tbody>
        {result.lines.map((line) => <React.Fragment key={line.label}>
          <tr><td>{line.label}<small>{line.formula}</small>{line.warning && <em className="tax-line-warning">{line.warning}</em>}</td><td className="numeric">{line.valueFen === undefined ? '—' : formatMoneyFen(line.valueFen)}</td></tr>
        </React.Fragment>)}
      </tbody></table></div>}
      {!!result.warnings.length && <div className="tax-calc-warnings">{result.warnings.map((item) => <p key={item}><Info size={13} />{item}</p>)}</div>}
    </div>
  </Card>;
}

function PolicyView({ policies, checking, checkingId, isAdmin, onCheck, onCheckOne, onAdd, onDetail, onAdopt, adoptingId }: {
  policies: TaxPolicy[]; checking: boolean; checkingId: string; isAdmin: boolean; onCheck: () => void; onCheckOne: (policy: TaxPolicy) => void; onAdd: () => void;
  onDetail: (policy: TaxPolicy) => void; onAdopt: (policy: TaxPolicy) => void; adoptingId: string;
}) {
  const sorted = [...policies].sort((a, b) => {
    const rank = (status: TaxPolicy['status']) => ({ UPDATE_AVAILABLE: 0, CHECK_FAILED: 1, UNVERIFIED: 2, VERIFIED: 3 })[status];
    return rank(a.status) - rank(b.status) || a.title.localeCompare(b.title);
  });
  return <div className="tax-policy-view">
    <div className="tax-policy-notice">
      <div><strong>独立更新官方税务标准</strong><p>仅访问已收录的公开政策原文，不上传患者、账单、财务流水或 API 密钥。更新后需人工确认采用，不会自动改税率。</p></div>
      <div className="tax-policy-actions">
        <Button size="sm" icon={<Plus size={14} />} disabled={!isAdmin} onClick={onAdd}>收录官方链接</Button>
        <a className="btn btn-secondary btn-sm" href={policySearchUrl()} target="_blank" rel="noreferrer">查找最新政策<ExternalLink size={13} /></a>
        {isAdmin && <Button size="sm" variant="primary" icon={<RefreshCw size={14} />} loading={checking} onClick={onCheck}>检查全部更新</Button>}
      </div>
    </div>
    {policies.some((item) => daysSince(item.lastSuccessfulAt) > 30) && <Notice tone="orange" icon={<CircleHelp size={15} />}>部分依据超过 30 天未成功在线核对，建议复核。此状态不代表政策已失效；未发现变化也不等于已完成全量新法规扫描。</Notice>}
    <div className="tax-policy-list">
      {sorted.map((policy) => {
        const status = POLICY_STATUS[policy.status];
        return <article key={policy.id} className="tax-policy-item">
          <div className="tax-policy-main">
            <div className="tax-policy-title"><button type="button" onClick={() => onDetail(policy)}>{policy.title}</button><Badge tone={status.tone}>{status.label}</Badge>{policy.category === 'MEDICAL' && <Badge tone="cyan">口腔医疗相关</Badge>}</div>
            <div className="tax-policy-meta"><span>{policy.documentNo}</span><span>{policy.issuer}</span>{policy.effectiveTo && <span>有效期至 {policy.effectiveTo}</span>}</div>
            <p>{policy.summary}</p>
            {policy.lastError && <div className="tax-policy-error"><XCircle size={13} />{policy.lastError}</div>}
            <div className="tax-policy-foot"><span>最近成功：{dateTime(policy.lastSuccessfulAt)}</span><span>最近检查：{dateTime(policy.lastCheckedAt)}</span></div>
          </div>
          <div className="tax-policy-side">
            {isAdmin && <Button size="sm" variant="ghost" loading={checkingId === policy.id} disabled={checking} onClick={() => onCheckOne(policy)}>核对更新</Button>}
            <Button size="sm" variant="ghost" onClick={() => onDetail(policy)}>查看依据</Button>
            <a href={policy.url} target="_blank" rel="noreferrer" title="打开官方原文"><ExternalLink size={15} /></a>
            {policy.status === 'UPDATE_AVAILABLE' && isAdmin && <Button size="sm" variant="primary" loading={adoptingId === policy.id} onClick={() => onAdopt(policy)}>复核并采用</Button>}
          </div>
        </article>;
      })}
      {!policies.length && <EmptyState title="政策库尚未初始化" description="重新进入页面或刷新后会写入内置官方依据。" />}
    </div>
    <div className="tax-policy-disclaimer">更新范围仅限已收录依据和用户主动收录的官方链接。官方网站改版、网络或跨域限制可能导致核对失败；失败时保留上次有效规则，并提供原文入口。地方执行口径请咨询主管税务机关或专业税务人员。</div>
  </div>;
}

function PolicyDetail({ policy, onAdopt, adopting, isAdmin }: { policy: TaxPolicy; onAdopt: () => void; adopting: boolean; isAdmin: boolean }) {
  const changedKeys = Object.keys({ ...policy.rules, ...policy.proposedRules }).filter((key) => policy.rules[key] !== policy.proposedRules?.[key]);
  return <div className="tax-policy-detail">
    <div className="tax-policy-detail-meta"><Badge tone={POLICY_STATUS[policy.status].tone}>{POLICY_STATUS[policy.status].label}</Badge><span>{policy.documentNo}</span></div>
    <p className="tax-policy-summary">{policy.summary}</p>
    <dl className="tax-policy-definitions">
      <div><dt>发布机关</dt><dd>{policy.issuer}</dd></div>
      <div><dt>发布日期</dt><dd>{policy.publishedAt || '—'}</dd></div>
      <div><dt>执行期间</dt><dd>{policy.effectiveFrom || '未注明'} 至 {policy.effectiveTo || '按文件规定'}</dd></div>
      <div><dt>最近成功核对</dt><dd>{dateTime(policy.lastSuccessfulAt)}</dd></div>
    </dl>
    {!!Object.keys(policy.rules).length && <div className="table-wrap"><table className="tax-calc-table"><thead><tr><th>当前采用的结构化规则</th><th className="numeric">数值</th></tr></thead><tbody>
      {Object.entries(policy.rules).map(([key, value]) => <tr key={key}><td>{TAX_RULE_LABELS[key] ?? key}</td><td className="numeric">{value === undefined ? '—' : key.endsWith('Fen') ? `${formatMoneyFen(value)} 元` : value}</td></tr>)}
    </tbody></table></div>}
    {policy.status === 'UPDATE_AVAILABLE' && <Notice tone="orange" icon={<AlertTriangle size={15} />}>
      <strong>原文检测到变化，请人工核对官方原文和适用期间。</strong>
      {!!changedKeys.length && <ul className="tax-rule-diff">{changedKeys.map((key) => <li key={key}>{TAX_RULE_LABELS[key] ?? key}：{String(policy.rules[key] ?? '未设置')} → {String(policy.proposedRules?.[key] ?? '未设置')}</li>)}</ul>}
      <p>采用前不会改变现有测算。若只是正文文字变化、关键值未变，也请打开原文确认。</p>
      {isAdmin && <Button size="sm" variant="primary" loading={adopting} onClick={onAdopt}>确认核对无误并采用</Button>}
    </Notice>}
    {policy.lastError && <Notice tone="red">{policy.lastError}</Notice>}
    <Notice tone="gray">本页保存的是政策索引、摘要和核对状态，不替代完整原文。请以官方发布的完整文件及后续注释为准。</Notice>
  </div>;
}

function TaxProfileModal({ open, profile, readOnly, onClose, onSaved }: { open: boolean; profile?: TaxProfile; readOnly: boolean; onClose: () => void; onSaved: (profile: TaxProfile) => void }) {
  const { currentUser } = useSession();
  const [draft, setDraft] = useState<TaxProfile | undefined>(profile);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => { if (open) { setDraft(profile); setError(''); } }, [open, profile]);
  if (!draft) return null;
  const update = <K extends keyof TaxProfile>(key: K, value: TaxProfile[K]) => setDraft({ ...draft, [key]: value });
  const submit = async () => {
    if (!currentUser || readOnly) return;
    setSaving(true); setError('');
    try {
      const saved = await saveTaxProfile({
        entityType: draft.entityType, taxpayerType: draft.taxpayerType, filingPeriod: draft.filingPeriod,
        medicalVatExemption: draft.medicalVatExemption, collectionMethod: draft.collectionMethod,
        smallLowProfitConfirmed: draft.smallLowProfitConfirmed, sixTaxRelief: draft.sixTaxRelief,
        cityConstructionRatePercent: draft.cityConstructionRatePercent, region: draft.region,
      }, currentUser.id);
      onSaved(saved);
    } catch (reason) { setError(reason instanceof Error ? reason.message : '保存失败'); }
    finally { setSaving(false); }
  };
  return <Modal open={open} onClose={onClose} title="税务档案与适用条件" width={720}
    description="仅保存内部测算假设，不会修改税务登记；所有确认项请以真实证照、账簿和政策适用判断为准。"
    footer={<><Button onClick={onClose}>关闭</Button>{!readOnly && <Button variant="primary" loading={saving} onClick={() => void submit()}>保存档案</Button>}</>}>
    {readOnly && <Notice tone="orange">仅管理员可修改税务档案；当前账号可查看风险、测算口径和政策依据。</Notice>}
    <fieldset disabled={readOnly} className="tax-fieldset">
      <div className="form-grid">
        <Field label="诊所主体类型" required><select className="select" value={draft.entityType} onChange={(event) => update('entityType', event.target.value as TaxProfile['entityType'])}>{Object.entries(TAX_ENTITY_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></Field>
        <Field label="增值税纳税人身份" required><select className="select" value={draft.taxpayerType} onChange={(event) => update('taxpayerType', event.target.value as TaxProfile['taxpayerType'])}>{Object.entries(TAXPAYER_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></Field>
        <Field label="增值税申报期间"><select className="select" value={draft.filingPeriod} onChange={(event) => update('filingPeriod', event.target.value as TaxProfile['filingPeriod'])}><option value="MONTH">按月</option><option value="QUARTER">按季</option></select></Field>
        <Field label="所得税征收方式"><select className="select" value={draft.collectionMethod} onChange={(event) => update('collectionMethod', event.target.value as TaxProfile['collectionMethod'])}><option value="UNKNOWN">请选择</option><option value="AUDIT">查账征收</option><option value="DEEMED">核定征收（仅适用于明确适用的主体）</option></select></Field>
        <Field label="医疗服务增值税免税条件" required className="span-2" hint="依据医疗机构资质、医疗服务价格和全国医疗服务价格项目逐项判断；部分符合时须分别核算。"><select className="select" value={draft.medicalVatExemption} onChange={(event) => update('medicalVatExemption', event.target.value as TaxProfile['medicalVatExemption'])}>{Object.entries(MEDICAL_EXEMPTION_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></Field>
        <Field label="所在地区"><input className="input" value={draft.region ?? ''} onChange={(event) => update('region', event.target.value)} placeholder="如：四川省成都市（用于提示地方口径，不自动计算）" /></Field>
        <Field label="城建税所在地税率"><select className="select" value={draft.cityConstructionRatePercent ?? ''} onChange={(event) => update('cityConstructionRatePercent', event.target.value ? Number(event.target.value) as 7 | 5 | 1 : undefined)}><option value="">未确认，不计算附加税费</option><option value="7">市区 7%</option><option value="5">县城、镇 5%</option><option value="1">其他地区 1%</option></select></Field>
        <Field label="“六税两费”优惠资格" className="span-2"><select className="select" value={draft.sixTaxRelief} onChange={(event) => update('sixTaxRelief', event.target.value as TaxProfile['sixTaxRelief'])}><option value="UNKNOWN">未确认，不计算优惠</option><option value="YES">已确认符合</option><option value="NO">不符合 / 不适用</option></select></Field>
        {draft.entityType === 'COMPANY' && <Notice tone="gray">小型微利企业的行业、所得、从业人数和资产总额条件改在每个年度的所得税录入中单独确认，避免跨年度误用。</Notice>}
      </div>
    </fieldset>
    {error && <Notice tone="red">{error}</Notice>}
  </Modal>;
}

interface AmountFieldDefinition { key: keyof TaxPeriodInput; label: string; hint?: string; percent?: boolean }

function TaxDataModal({ type, year, periodKey, profile, initial, actorId, onClose, onSaved }: {
  type: 'VAT' | 'ANNUAL'; year: number; periodKey: string; profile?: TaxProfile;
  initial?: TaxPeriodInput; actorId: string; onClose: () => void; onSaved: () => void;
}) {
  const definitions: AmountFieldDefinition[] = type === 'VAT' ? [
    { key: 'vatTotalSalesFen', label: '起征点判断销售额（不含税）', hint: '2026年起：未达到起征点免征，达到月10万/季30万则全额计税。此处填用于起征点判断的销售额，不等于500万元登记标准销售额。' },
    { key: 'vatTaxableSalesFen', label: '应税销售额（不含税）', hint: '不包含符合条件的免税销售额；需与分项核算和申报表一致。' },
    { key: 'vatExemptSalesFen', label: '免税销售额（不含税）' },
    { key: 'specialInvoiceSalesFen', label: '其中：专用发票销售额（不含税）' },
    { key: 'specialInvoiceRatePercent', label: '专票征收率/税率（%）', percent: true },
    ...(profile?.taxpayerType === 'GENERAL' ? [
      { key: 'vatRatePercent' as const, label: '一般计税适用税率（%）', percent: true },
      { key: 'vatInputTaxFen' as const, label: '已确认可抵扣进项税额（元）' },
    ] : []),
    { key: 'rolling12MonthSalesFen', label: '连续12个月应征增值税销售额（元）', hint: '用于500万元标准预警；按连续不超过12个月或4个季度口径填写。' },
  ] : profile?.entityType === 'INDIVIDUAL' && profile.collectionMethod === 'DEEMED' ? [
    { key: 'deemedRevenueFen', label: '核定征收收入总额（元）' },
    { key: 'deemedProfitRatePercent', label: '税务机关核定应税所得率（%）', percent: true },
  ] : [
    { key: 'accountingRevenueFen', label: profile?.entityType === 'INDIVIDUAL' ? '营业收入（元，用于扣除限额基数）' : '账载营业收入（元）' },
    ...(profile?.entityType === 'INDIVIDUAL' ? [
      { key: 'operatingRevenueFen' as const, label: '经营收入总额（元）' },
      { key: 'operatingCostFen' as const, label: '成本、费用及损失（元）' },
      { key: 'investorDeductionFen' as const, label: '投资者减除费用等（元）' },
    ] : [{ key: 'accountingProfitFen' as const, label: '账载利润总额（元）', hint: '亏损可填写负数；“以前年度可弥补亏损”在下方单独填写，二者不要重复。' }]),
    { key: 'entertainmentFen', label: '业务招待费发生额（元）' },
    { key: 'advertisingFen', label: '广告费和业务宣传费（元）' },
    { key: 'employeeWagesFen', label: '工资薪金总额（元）' },
    { key: 'employeeWelfareFen', label: '职工福利费发生额（元）' },
    { key: 'otherAdjustmentIncreaseFen', label: '其他纳税调增（元）' },
    { key: 'otherAdjustmentDecreaseFen', label: '其他纳税调减（元）' },
    { key: 'priorLossFen', label: '可弥补以前年度亏损（元）' },
  ];
  const [values, setValues] = useState<Record<string, string>>({});
  const [confirmed, setConfirmed] = useState(false);
  const [smallProfitConfirmed, setSmallProfitConfirmed] = useState(false);
  const [note, setNote] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    const next: Record<string, string> = {};
    definitions.forEach((field) => {
      const value = initial?.[field.key] as number | undefined;
      next[field.key] = value === undefined ? '' : field.percent ? String(value) : (value / 100).toFixed(2);
    });
    setValues(next); setConfirmed(initial?.[type === 'VAT' ? 'vatDataConfirmed' : 'annualDataConfirmed'] ?? false);
    setSmallProfitConfirmed(initial?.smallLowProfitConfirmed ?? false);
    setNote(initial?.note ?? ''); setError('');
    // 弹窗每次打开由 initial/type 重建表单。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openKey(type, periodKey, initial?.id)]);
  const setValue = (key: string, value: string) => setValues((current) => ({ ...current, [key]: value }));
  const submit = async () => {
    setSaving(true); setError('');
    try {
      const draft: Record<string, unknown> = { note: note.trim() || undefined };
      for (const field of definitions) {
        const raw = values[field.key]?.trim() ?? '';
        if (!raw) { draft[field.key] = undefined; continue; }
        if (field.percent) {
          const number = Number(raw);
          if (!Number.isFinite(number) || number < 0 || number > 100) throw new Error(`${field.label}需为 0—100 的数字。`);
          draft[field.key] = number;
        } else if (field.key === 'accountingProfitFen' && /^-?\d+(?:\.\d{1,2})?$/.test(raw)) {
          const [integer, decimal = ''] = raw.replace('-', '').split('.');
          const absolute = Number(integer) * 100 + Number(decimal.padEnd(2, '0') || 0);
          if (!Number.isSafeInteger(absolute) || absolute > 1_000_000_000_000) throw new Error(`${field.label}金额超出可处理范围。`);
          draft[field.key] = raw.startsWith('-') ? -absolute : absolute;
        } else {
          const fen = parseAmountToFen(raw) ?? (/^0(?:\.0{1,2})?$/.test(raw) ? 0 : null);
          if (fen === null) throw new Error(`${field.label}需为不小于 0、最多两位小数的金额。`);
          draft[field.key] = fen;
        }
      }
      if (confirmed) {
        const requiredKeys = type === 'VAT'
          ? ['vatTaxableSalesFen', 'vatExemptSalesFen', 'specialInvoiceSalesFen', ...(profile?.taxpayerType === 'SMALL_SCALE' ? ['vatTotalSalesFen'] : ['vatRatePercent', 'vatInputTaxFen'])]
          : profile?.entityType === 'INDIVIDUAL' && profile.collectionMethod === 'DEEMED'
            ? ['deemedRevenueFen', 'deemedProfitRatePercent']
            : profile?.entityType === 'INDIVIDUAL'
              ? ['accountingRevenueFen', 'operatingRevenueFen', 'operatingCostFen', 'investorDeductionFen', 'entertainmentFen', 'advertisingFen', 'employeeWagesFen', 'employeeWelfareFen', 'priorLossFen', 'otherAdjustmentIncreaseFen', 'otherAdjustmentDecreaseFen']
              : ['accountingRevenueFen', 'accountingProfitFen', 'entertainmentFen', 'advertisingFen', 'employeeWagesFen', 'employeeWelfareFen', 'priorLossFen', 'otherAdjustmentIncreaseFen', 'otherAdjustmentDecreaseFen'];
        const missing = definitions.filter((field) => requiredKeys.includes(field.key) && (draft[field.key] === undefined || draft[field.key] === ''));
        if (missing.length) throw new Error(`请先填齐：${missing.map((field) => field.label).join('、')}；如仅暂存草稿，请取消“已核对完整”确认。`);
        if (type === 'VAT' && profile?.medicalVatExemption === 'UNKNOWN') throw new Error('请先在税务档案中确认医疗免税适用条件；未确认前不能生成完整增值税参考测算。');
      }
      if (type === 'VAT') draft.vatDataConfirmed = confirmed;
      else {
        draft.annualDataConfirmed = confirmed;
        if (profile?.entityType === 'COMPANY') draft.smallLowProfitConfirmed = smallProfitConfirmed;
      }
      await saveTaxPeriodInput(year, type, periodKey, draft as never, actorId);
      onSaved();
    } catch (reason) { setError(reason instanceof Error ? reason.message : '保存失败'); }
    finally { setSaving(false); }
  };
  return <Modal open onClose={onClose} title={type === 'VAT' ? `录入 ${periodKey} 增值税口径数据` : `录入 ${year} 年度所得税数据`} width={780}
    description="留空表示未填写，不会自动按 0 参与计算；明确输入 0 才表示确认该项为 0。金额单位为元。"
    footer={<><Button onClick={onClose}>取消</Button><Button variant="primary" loading={saving} onClick={() => void submit()}>保存并重新测算</Button></>}>
    <div className="form-grid tax-data-grid">
      {definitions.map((field) => <Field key={field.key} label={field.label} hint={field.hint} className={field.hint ? 'tax-field-with-hint' : undefined}>
        <input className="input" inputMode="decimal" value={values[field.key] ?? ''} onChange={(event) => setValue(field.key, event.target.value)} placeholder={field.percent ? '如 1' : '留空 = 未填写'} aria-label={field.label} />
      </Field>)}
      <Field label="备注 / 凭证索引" className="span-2"><textarea className="textarea" rows={2} value={note} onChange={(event) => setNote(event.target.value)} placeholder="如：2026年四季度增值税申报表、账簿凭证、纳税调整底稿索引" /></Field>
      {type === 'ANNUAL' && profile?.entityType === 'COMPANY' && <label className="checkbox-line span-2 tax-confirm-box"><input type="checkbox" checked={smallProfitConfirmed} onChange={(event) => setSmallProfitConfirmed(event.target.checked)} /><span>仅就 {year} 纳税年度：我已复核非限制/禁止行业、应纳税所得额、从业人数及资产总额，确认符合小型微利企业条件。不勾选则按 25% 法定税率试算。</span></label>}
      <label className="checkbox-line span-2 tax-confirm-box"><input type="checkbox" checked={confirmed} onChange={(event) => setConfirmed(event.target.checked)} /><span>{type === 'VAT' ? '我确认销售额、纳税义务时点、免税/应税项目、发票及视同销售等口径已与账簿和申报资料核对。' : '我确认账载收入、成本费用、纳税调整、以前年度亏损及特殊事项已完整核对；理解本结果仍需财务复核。'}</span></label>
    </div>
    {error && <Notice tone="red">{error}</Notice>}
  </Modal>;
}

function openKey(type: string, period: string, id?: string) { return `${type}-${period}-${id ?? 'new'}`; }

function AddPolicyModal({ open, onClose, onSaved }: { open: boolean; onClose: () => void; onSaved: () => void }) {
  const { currentUser } = useSession();
  const [url, setUrl] = useState(''); const [title, setTitle] = useState(''); const [saving, setSaving] = useState(false); const [error, setError] = useState('');
  useEffect(() => { if (open) { setUrl(''); setTitle(''); setError(''); } }, [open]);
  const submit = async () => {
    if (!currentUser) return;
    setSaving(true); setError('');
    try { await addOfficialPolicyLink(currentUser.id, url, title); onSaved(); }
    catch (reason) { setError(reason instanceof Error ? reason.message : '收录失败'); }
    finally { setSaving(false); }
  };
  return <Modal open={open} onClose={onClose} title="收录官方政策原文" width={620}
    description="仅允许税务总局、财政部、中国政府网、全国人大和司法部的 HTTPS 页面；新链接不自动提取税率。"
    footer={<><Button onClick={onClose}>取消</Button><Button variant="primary" loading={saving} onClick={() => void submit()}>确认收录</Button></>}>
    <div className="form-grid"><Field label="政策标题" required className="span-2"><input className="input" value={title} onChange={(event) => setTitle(event.target.value)} placeholder="如：关于……的公告" /></Field><Field label="官方原文链接" required className="span-2"><input className="input" value={url} onChange={(event) => setUrl(event.target.value)} placeholder="https://www.chinatax.gov.cn/..." /></Field></div>
    {error && <Notice tone="red">{error}</Notice>}
  </Modal>;
}
