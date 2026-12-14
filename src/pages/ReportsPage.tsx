import React, { useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  ArrowLeft, Check, Download, FilePlus2, Printer, Send, ShieldCheck, Undo2,
} from 'lucide-react';
import { db } from '@/data/db';
import { REPORT_STATUS } from '@/domain/labels';
import { summarizePeriodontal, type PeriodontalSummary } from '@/domain/perio';
import type { ClinicalAsset, Patient, PeriodontalExam, PeriodontalSnapshot, Report, ReportVersion } from '@/domain/types';
import {
  createReportRevision, getReportDetail, publishReport, reviewReport, revokeReport, saveReportDraft, submitReport,
} from '@/services/reportService';
import { formatDate, todayLocal } from '@/services/id';
import { useSession } from '@/services/session';
import { Badge, Button, Card, EmptyState, Field, Modal, Notice, PageHeader, Tabs, useToast } from '@/components/ui';
import { PatientSelect } from '@/components/PatientSelect';
import { DateTimePicker } from '@/components/DateTimePicker';

export function ReportsPage() {
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const [createOpen, setCreateOpen] = useState(false);
  const [patientId, setPatientId] = useState<string>();
  const [encounterId, setEncounterId] = useState<string>();
  const [status, setStatus] = useState('ALL');
  const reports = useLiveQuery(() => db.reports.reverse().sortBy('updatedAt'), [], []) ?? [];
  const patients = useLiveQuery(() => db.patients.toArray(), [], []) ?? [];
  const patientMap = new Map(patients.map((p) => [p.id, p]));

  useEffect(() => {
    if (params.get('new') === '1') {
      setCreateOpen(true);
      setPatientId(params.get('patientId') ?? undefined);
      setEncounterId(params.get('encounterId') ?? undefined);
      params.delete('new'); params.delete('patientId'); params.delete('encounterId');
      setParams(params, { replace: true });
    }
  }, [params, setParams]);

  const filtered = reports.filter((report) => status === 'ALL' || report.status === status);

  return <>
    <PageHeader title="报告与沟通" description="报告引用固定的检查版本；提交、审核、签署、发布与修订分别留痕。本地版不直接推送到患者微信。"
      actions={<Button variant="primary" icon={<FilePlus2 size={15} />} onClick={() => setCreateOpen(true)}>新建报告</Button>} />
    <Card>
      <div className="card-body" style={{ paddingBottom: 13 }}>
        <div className="toolbar">
          <select className="select filter-select" value={status} onChange={(e) => setStatus(e.target.value)}><option value="ALL">全部状态</option>{Object.entries(REPORT_STATUS).map(([key, item]) => <option key={key} value={key}>{item.label}</option>)}</select>
          <span className="cell-secondary">共 {filtered.length} 份；已发布报告不能覆盖，只能创建修订版本</span>
        </div>
      </div>
      <table className="data-table">
        <thead><tr><th>报告编号</th><th>患者</th><th>标题</th><th>状态</th><th>报告版本</th><th>更新时间</th><th>发布时间</th><th>操作</th></tr></thead>
        <tbody>{filtered.map((report) => {
          const patient = patientMap.get(report.patientId);
          return <tr key={report.id} className="clickable" onClick={() => navigate(`/reports/${report.id}`)}>
            <td>{report.reportNo}</td><td><button className="patient-link" onClick={(e) => { e.stopPropagation(); navigate(`/patients/${report.patientId}`); }}>{patient?.name ?? '未知'}</button><div className="cell-secondary">{patient?.chartNo}</div></td>
            <td>{report.title}</td><td><Badge tone={REPORT_STATUS[report.status].tone as never}>{REPORT_STATUS[report.status].label}</Badge></td>
            <td>{report.currentVersionId?.slice(-6) ?? '—'}</td><td>{formatDate(report.updatedAt, true)}</td><td>{report.publishedAt ? formatDate(report.publishedAt, true) : '—'}</td>
            <td className="cell-actions"><Button variant="link" size="sm" onClick={() => navigate(`/reports/${report.id}`)}>打开</Button></td>
          </tr>;
        })}{!filtered.length && <tr><td colSpan={8}><EmptyState compact title="暂无报告" description="可从已确认牙周检查生成报告，或先新建空白报告。" /></td></tr>}</tbody>
      </table>
    </Card>
    <Modal open={createOpen} onClose={() => setCreateOpen(false)} title="新建报告" width={580}
      footer={<><Button onClick={() => setCreateOpen(false)}>取消</Button><CreateReportButton patientId={patientId} encounterId={encounterId} onCreated={(id) => { setCreateOpen(false); navigate(`/reports/${id}`); }} /></>}>
      <Notice tone="blue">报告保存后可选择本患者已确认的牙周检查版本和资料；提交前必须完整填写检查所见、诊断与医嘱。</Notice>
      <div style={{ marginTop: 14 }}><Field label="所属患者" required><PatientSelect value={patientId} onChange={setPatientId} /></Field></div>
    </Modal>
  </>;
}

function CreateReportButton({ patientId, encounterId, onCreated }: { patientId?: string; encounterId?: string; onCreated: (id: string) => void }) {
  const { currentUser } = useSession();
  const { toast } = useToast();
  const [loading, setLoading] = useState(false);
  const create = async () => {
    if (!patientId) { toast('请先选择患者', 'error'); return; }
    setLoading(true);
    try {
      const report = await saveReportDraft({ patientId, encounterId, title: '牙周检查与治疗建议报告', examVersionIds: [], assetIds: [], findings: '', diagnosis: '', advice: '', patientSummary: '' }, currentUser!.id);
      onCreated(report.id);
    } catch (error) { toast(error instanceof Error ? error.message : '创建失败', 'error'); }
    finally { setLoading(false); }
  };
  return <Button variant="primary" loading={loading} disabled={!patientId} onClick={create}>创建草稿</Button>;
}

interface ReportDetailData {
  report: Report;
  version: ReportVersion;
  versions: ReportVersion[];
  examSnapshots: PeriodontalSnapshot[];
  assets: ClinicalAsset[];
}

export function ReportDetailPage() {
  const { reportId = '' } = useParams();
  const navigate = useNavigate();
  const { currentUser, users, canSignReport } = useSession();
  const { toast } = useToast();
  const [data, setData] = useState<ReportDetailData>();
  const [patient, setPatient] = useState<Patient>();
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [tab, setTab] = useState('content');
  const [actionReason, setActionReason] = useState('');
  const [actionModal, setActionModal] = useState<'revoke' | 'revision' | 'reject'>();
  const [form, setForm] = useState({ title: '', findings: '', diagnosis: '', advice: '', patientSummary: '', followUpDate: '', examVersionIds: [] as string[], assetIds: [] as string[] });

  const load = async () => {
    try {
      const detail = await getReportDetail(reportId);
      setData(detail);
      setForm({
        title: detail.report.title, findings: detail.version.findings, diagnosis: detail.version.diagnosis,
        advice: detail.version.advice, patientSummary: detail.version.patientSummary,
        followUpDate: detail.report.followUpDate ?? '', examVersionIds: detail.version.examVersionIds,
        assetIds: detail.version.assetIds,
      });
      setPatient(await db.patients.get(detail.report.patientId));
    } catch (error) { toast(error instanceof Error ? error.message : '报告加载失败', 'error'); }
  };
  useEffect(() => { void load(); /* 路由加载 */ // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reportId]);

  const confirmedExams = useLiveQuery<PeriodontalExam[]>(async () => data ? db.exams.where('patientId').equals(data.report.patientId).and((e) => !!e.confirmedVersionId && e.status !== 'VOID').toArray() : [], [data?.report.patientId]) ?? [];
  const patientAssets = useLiveQuery<ClinicalAsset[]>(async () => data ? db.assets.where('patientId').equals(data.report.patientId).and((a) => !a.deletedAt && a.status === 'READY').toArray() : [], [data?.report.patientId]) ?? [];
  const thresholds = { attentionPpd: 4, deepPpd: 6, stableChangeMm: 1 };
  const summaries = useMemo(() => data?.examSnapshots.map((snapshot) => summarizePeriodontal(snapshot, thresholds, snapshot.exam.reference)), [data]);

  if (!data || !patient) return <EmptyState title="报告不存在或版本缺失" action={<Button onClick={() => navigate('/reports')}>返回报告列表</Button>} />;
  const { report, version, versions } = data;
  const editable = report.status === 'DRAFT';
  const update = (key: keyof typeof form, value: string | string[]) => setForm((current) => ({ ...current, [key]: value }));

  const save = async () => {
    setSaving(true);
    try {
      await saveReportDraft({
        reportId, expectedUpdatedAt: report.updatedAt, patientId: report.patientId,
        encounterId: report.encounterId, ...form,
      }, currentUser!.id);
      toast('报告草稿已保存'); setEditing(false); await load();
    } catch (error) { toast(error instanceof Error ? error.message : '保存失败', 'error'); }
    finally { setSaving(false); }
  };

  const action = async (kind: 'submit' | 'approve' | 'publish') => {
    try {
      if (kind === 'submit') await submitReport(reportId, currentUser!.id);
      if (kind === 'approve') await reviewReport(reportId, true, '', currentUser!.id);
      if (kind === 'publish') await publishReport(reportId, currentUser!.id);
      toast(kind === 'submit' ? '已提交审核' : kind === 'approve' ? '报告已签署' : '报告已发布'); await load();
    } catch (error) { toast(error instanceof Error ? error.message : '操作失败', 'error'); }
  };

  const reasonAction = async () => {
    if (!actionReason.trim()) { toast('请填写原因', 'error'); return; }
    try {
      if (actionModal === 'revoke') await revokeReport(reportId, actionReason, currentUser!.id);
      if (actionModal === 'revision') await createReportRevision(reportId, actionReason, currentUser!.id);
      if (actionModal === 'reject') await reviewReport(reportId, false, actionReason, currentUser!.id);
      toast('操作已完成并留痕'); setActionModal(undefined); setActionReason(''); await load();
    } catch (error) { toast(error instanceof Error ? error.message : '操作失败', 'error'); }
  };

  const print = () => window.print();
  const exportHtml = () => {
    const content = document.getElementById('report-print-area')?.innerHTML;
    if (!content) return;
    const html = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>${report.reportNo}_${patient.name}</title><style>${reportPrintStyles}</style></head><body>${content}</body></html>`;
    const blob = new Blob([html], { type: 'text/html;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a'); anchor.href = url; anchor.download = `${report.reportNo}_${patient.name}.html`; anchor.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  return <div className="report-detail-page">
    <PageHeader breadcrumb={<><button className="breadcrumb-link" onClick={() => navigate('/reports')}>报告与沟通</button><span>/</span><span>{report.reportNo}</span></>}
      title={<span style={{ display: 'flex', alignItems: 'center', gap: 10 }}>{report.title}<Badge tone={REPORT_STATUS[report.status].tone as never}>{REPORT_STATUS[report.status].label}</Badge></span>}
      description={`${patient.name} · ${patient.chartNo} · 当前版本 v${version.version} · 引用 ${version.examVersionIds.length} 份已确认检查`}
      actions={<>
        <Button icon={<ArrowLeft size={14} />} onClick={() => navigate('/reports')}>返回</Button>
        <Button icon={<Download size={14} />} disabled={editing} title={editing ? '请先保存草稿再导出' : undefined} onClick={exportHtml}>导出 HTML</Button>
        <Button icon={<Printer size={14} />} disabled={editing} title={editing ? '请先保存草稿再打印' : undefined} onClick={print}>打印 / 另存 PDF</Button>
        {editable && !editing && <Button variant="primary" onClick={() => setEditing(true)}>编辑报告</Button>}
        {editable && editing && <Button variant="primary" loading={saving} onClick={save}>保存草稿</Button>}
        {report.status === 'DRAFT' && !editing && <Button variant="primary" icon={<Send size={14} />} onClick={() => action('submit')}>提交审核</Button>}
        {report.status === 'IN_REVIEW' && canSignReport && <><Button onClick={() => setActionModal('reject')}>驳回</Button><Button variant="primary" icon={<ShieldCheck size={14} />} onClick={() => action('approve')}>审核并签署</Button></>}
        {report.status === 'SIGNED' && canSignReport && <Button variant="primary" icon={<Check size={14} />} onClick={() => action('publish')}>发布</Button>}
        {report.status === 'PUBLISHED' && canSignReport && <><Button onClick={() => setActionModal('revoke')}>撤回</Button><Button variant="primary" icon={<Undo2 size={14} />} onClick={() => setActionModal('revision')}>创建修订</Button></>}
        {['REVOKED'].includes(report.status) && <Button variant="primary" onClick={() => setActionModal('revision')}>修订并重新发布</Button>}
      </>} />

    {version.rejectionReason && <Notice tone="red">审核驳回意见：{version.rejectionReason}</Notice>}
    {version.revisionReason && <Notice tone="orange">版本修订原因：{version.revisionReason}</Notice>}
    {report.status === 'PUBLISHED' && <Notice tone="green">已于 {formatDate(report.publishedAt, true)} 发布。当前内容为发布版本；修改请创建新修订。</Notice>}

    <div style={{ marginTop: 12 }}><Tabs value={tab} onChange={setTab} items={[{ value: 'content', label: '报告内容' }, { value: 'evidence', label: '引用检查与资料', count: editing ? form.examVersionIds.length + form.assetIds.length : data.examSnapshots.length + data.assets.length }, { value: 'versions', label: '版本记录', count: versions.length }]} /></div>

    {tab === 'content' && <div className="report-layout">
      <Card className="report-paper-card">
        <div id="report-print-area" className="report-paper">
          <div className="report-paper-head">
            <div className="report-clinic-name">本门诊 · 口腔临床检查报告</div>
            <div className="report-no">{report.reportNo} / v{version.version}</div>
          </div>
          <h1>{report.title}</h1>
          <div className="report-patient-line"><span>姓名：<strong>{patient.name}</strong></span><span>门诊号：{patient.chartNo}</span><span>性别：{patient.gender === 'FEMALE' ? '女' : patient.gender === 'MALE' ? '男' : '未记录'}</span><span>报告日期：{formatDate(report.createdAt)}</span></div>
          {editing ? <ReportEditor form={form} update={update} confirmedExams={confirmedExams} assets={patientAssets} /> : <ReportContentView version={version} summaries={summaries ?? []} snapshots={data.examSnapshots} />}
          <div className="report-signature">
            <span>报告医生：{users.find((u) => u.id === version.createdBy)?.name ?? '—'}</span>
            <span>审核 / 签署：{users.find((u) => u.id === report.signedById)?.name ?? '—'}</span>
            <span>发布时间：{report.publishedAt ? formatDate(report.publishedAt, true) : '未发布'}</span>
          </div>
          <div className="report-disclaimer">本报告基于本次已确认检查与所引用资料生成，仅供口腔临床诊疗参考。PPD ≥4 mm 为复查提示，不等同于牙周炎诊断；最终诊断与治疗计划由接诊医生结合病史、影像和临床检查确定。</div>
        </div>
      </Card>
      <div className="report-side">
        <Card><div className="card-header"><div className="card-title">发布与随访</div></div><div className="card-body">
          <dl className="definition-list">
            <Definition label="状态" value={<Badge tone={REPORT_STATUS[report.status].tone as never}>{REPORT_STATUS[report.status].label}</Badge>} />
            <Definition label="创建人" value={users.find((u) => u.id === version.createdBy)?.name ?? '—'} />
            <Definition label="提交审核" value={version.submittedAt ? formatDate(version.submittedAt, true) : '—'} />
            <Definition label="签署时间" value={version.signedAt ? formatDate(version.signedAt, true) : '—'} />
            <Definition label="随访日期" value={report.followUpDate || '未设置'} />
          </dl>
          {editing && <Field label="计划复查日期" className="span-2" style={{ marginTop: 10 }}><DateTimePicker trigger="input" className="input" value={form.followUpDate} onChange={(next) => update('followUpDate', next)} /></Field>}
        </div></Card>
        <Card><div className="card-header"><div className="card-title">患者沟通摘要</div></div><div className="card-body">
          {editing ? <textarea className="textarea" value={form.patientSummary} onChange={(e) => update('patientSummary', e.target.value)} placeholder="用通俗语言说明当前情况、需要注意事项和复诊计划；不写未经确认的疗效承诺。" /> : <div className="patient-summary-text">{version.patientSummary || '尚未填写患者沟通摘要。'}</div>}
          <Notice tone="gray" >本地版仅生成可打印 / 可导出的报告，不会自动作为患者端已读或已签收凭证。</Notice>
        </div></Card>
      </div>
    </div>}

    {tab === 'evidence' && <div className="report-evidence-grid">
      <Card><div className="card-header"><div className="card-title">已确认牙周检查版本</div></div><div className="card-body">
        {data.examSnapshots.length ? data.examSnapshots.map((snapshot, index) => {
          const summary = summaries?.[index];
          return <div key={snapshot.version.id} className="evidence-item"><strong>{snapshot.exam.examNo} · v{snapshot.version.version}</strong><span>{formatDate(snapshot.exam.examinedAt)} · {snapshot.exam.status}</span>{summary && <p>{summary.toothCount} 颗牙 / {summary.examinedSites} 个已检查位点；BOP {summary.bopRate ?? '不适用'}%；平均 PPD {summary.meanPpd ?? '—'} mm；≥4 mm {summary.attentionSites} 点。</p>}<Button variant="link" size="sm" onClick={() => navigate(`/perio/${snapshot.exam.id}`)}>打开检查</Button></div>;
        }) : <EmptyState compact title="尚未引用检查版本" />}
      </div></Card>
      <Card><div className="card-header"><div className="card-title">引用资料</div></div><div className="card-body">{data.assets.length ? data.assets.map((asset) => <div className="evidence-item" key={asset.id}><strong>{asset.title}</strong><span>{asset.fileName} · {formatDate(asset.examinedAt)}</span></div>) : <EmptyState compact title="尚未引用影像或资料" />}</div></Card>
    </div>}

    {tab === 'versions' && <Card><div className="card-body perio-versions">{versions.map((item) => <div className="version-row" key={item.id}><Badge tone={item.id === version.id ? 'blue' : 'gray'}>v{item.version}</Badge><div style={{ flex: 1 }}><strong>{item.reason || (item.version === 1 ? '初始版本' : '修订版本')}</strong><div className="cell-secondary">{item.id.slice(-8)} · 创建于 {formatDate(item.createdAt, true)}{item.reason ? ` · 原因：${item.reason}` : ''}</div></div><span>{item.publishedAt ? `发布 ${formatDate(item.publishedAt, true)}` : item.signedAt ? '已签署' : item.submittedAt ? '待审核' : '草稿'}</span></div>)}</div></Card>}

    <Modal open={!!actionModal} onClose={() => setActionModal(undefined)} title={actionModal === 'revoke' ? '撤回已发布报告' : actionModal === 'revision' ? '创建报告修订版本' : '驳回报告'} width={500}
      footer={<><Button onClick={() => setActionModal(undefined)}>取消</Button><Button variant={actionModal === 'revoke' ? 'danger' : 'primary'} onClick={reasonAction}>确认</Button></>}>
      <Field label="原因 / 审核意见（必填）" required><textarea className="textarea" value={actionReason} onChange={(e) => setActionReason(e.target.value)} placeholder="将写入版本与审计记录" autoFocus /></Field>
    </Modal>
  </div>;
}

function Definition({ label, value }: { label: string; value: React.ReactNode }) {
  return <div className="definition-row"><dt>{label}</dt><dd>{value}</dd></div>;
}

function ReportEditor({ form, update, confirmedExams, assets }: {
  form: { title: string; findings: string; diagnosis: string; advice: string; examVersionIds: string[]; assetIds: string[] };
  update: (key: keyof typeof form, value: string | string[]) => void;
  confirmedExams: PeriodontalExam[];
  assets: ClinicalAsset[];
}) {
  return <div className="report-editor">
    <Field label="报告标题"><input className="input" value={form.title} onChange={(e) => update('title', e.target.value)} /></Field>
    <Field label="引用已确认检查版本" hint="修订草稿生成期间，原确认版本仍可引用；确认新版本后，新提交或签署的报告需更新到新确认版本。">
      <div className="reference-list">{confirmedExams.map((exam) => {
        const confirmedVersionId = exam.confirmedVersionId!;
        return <label key={exam.id} className="checkbox-line"><input type="checkbox" checked={form.examVersionIds.includes(confirmedVersionId)} onChange={(e) => {
          update('examVersionIds', e.target.checked ? [...form.examVersionIds, confirmedVersionId] : form.examVersionIds.filter((item) => item !== confirmedVersionId));
        }} />{exam.examNo} · {formatDate(exam.examinedAt)} · 确认版本 {confirmedVersionId.slice(-4)}{confirmedVersionId !== exam.currentVersionId ? '（另有修订草稿）' : ''}</label>;
      })}</div>
    </Field>
    <Field label="检查所见" required><textarea className="textarea report-textarea" value={form.findings} onChange={(e) => update('findings', e.target.value)} placeholder="描述牙位、位点、出血、牙周袋、影像及其他发现；不要把提示阈值直接写成诊断。" /></Field>
    <Field label="诊断 / 评估" required><textarea className="textarea report-textarea" value={form.diagnosis} onChange={(e) => update('diagnosis', e.target.value)} /></Field>
    <Field label="治疗建议与医嘱" required><textarea className="textarea report-textarea" value={form.advice} onChange={(e) => update('advice', e.target.value)} /></Field>
    <Field label="引用资料"><div className="reference-list">{assets.map((asset) => <label key={asset.id} className="checkbox-line"><input type="checkbox" checked={form.assetIds.includes(asset.id)} onChange={(e) => update('assetIds', e.target.checked ? [...form.assetIds, asset.id] : form.assetIds.filter((id) => id !== asset.id))} />{asset.title} · {asset.fileName}</label>)}{!assets.length && <span className="cell-secondary">本患者暂无可用资料</span>}</div></Field>
  </div>;
}

function ReportContentView({ version, summaries, snapshots }: { version: ReportVersion; summaries: PeriodontalSummary[]; snapshots: PeriodontalSnapshot[] }) {
  return <div className="report-content-view">
    {version.examVersionIds.length > 0 && <section><h2>牙周检查摘要</h2><table className="report-summary-table"><thead><tr><th>检查 / 版本</th><th>牙数</th><th>已检位点</th><th>BOP</th><th>平均 PPD</th><th>≥4 mm</th><th>≥6 mm</th><th>CAL 均值</th></tr></thead><tbody>{summaries.map((summary, index) => <tr key={version.examVersionIds[index]}><td>{snapshots[index]?.exam.examNo} · v{snapshots[index]?.version.version}</td><td>{summary.toothCount}</td><td>{summary.examinedSites}/{summary.expectedSites}</td><td>{summary.bopRate ?? '—'}%</td><td>{summary.meanPpd ?? '—'} mm</td><td>{summary.attentionSites}</td><td>{summary.deepSites}</td><td>{summary.meanCal ?? '—'} mm</td></tr>)}</tbody></table></section>}
    <section><h2>检查所见</h2><p>{version.findings || '（尚未填写）'}</p></section>
    <section><h2>诊断 / 评估</h2><p>{version.diagnosis || '（尚未填写）'}</p></section>
    <section><h2>治疗建议与医嘱</h2><p>{version.advice || '（尚未填写）'}</p></section>
  </div>;
}

const reportPrintStyles = `
body{font-family:-apple-system,BlinkMacSystemFont,'Microsoft YaHei',sans-serif;color:#222;padding:32px;max-width:900px;margin:auto;font-size:12px;line-height:1.8}
.report-paper-head{display:flex;justify-content:space-between;border-bottom:2px solid #1677ff;padding-bottom:10px;color:#555}.report-clinic-name{font-weight:600;color:#1677ff}.report-paper h1{font-size:22px;text-align:center;margin:24px 0 16px}.report-patient-line{display:flex;gap:24px;flex-wrap:wrap;border-bottom:1px solid #ddd;padding:10px 0}.report-content-view h2{font-size:14px;margin:20px 0 6px;border-left:3px solid #1677ff;padding-left:8px}.report-content-view p{white-space:pre-wrap}.report-summary-table{width:100%;border-collapse:collapse;font-size:10px}.report-summary-table th,.report-summary-table td{border:1px solid #ccc;padding:6px;text-align:center}.report-signature{display:flex;gap:30px;margin-top:40px}.report-disclaimer{margin-top:28px;border-top:1px solid #ddd;padding-top:10px;color:#777;font-size:10px}.report-editor,.report-side{display:none}
`;
