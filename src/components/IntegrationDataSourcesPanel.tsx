import { useEffect, useMemo, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  Clock3, Cloud, HardDrive, FolderOpen, Play, Plus, RefreshCw,
  ShieldCheck, Trash2, Wifi, WifiOff,
} from 'lucide-react';
import { db } from '@/data/db';
import type { Encounter } from '@/domain/types';
import type { IntegrationDataSource, IntegrationIngestRun, IntegrationRunStatus } from '@/domain/integration';
import { useSession } from '@/services/session';
import { formatDate } from '@/services/id';
import {
  clearSourceCredential, deleteIntegrationSource, providerLabel, saveIntegrationSource,
  validateSourceLocation,
} from '@/services/integrationSourceService';
import {
  runVisitDataIngest, testIntegrationSourceLocation,
} from '@/services/visitDataIngestService';
import { getDesktopIntegrationBridge, isDesktopIntegrationAvailable } from '@/services/desktopIntegration';
import { Badge, Button, Card, ConfirmDialog, Field, Modal, Notice, useToast } from '@/components/ui';
import { PatientSelect } from '@/components/PatientSelect';

interface SourceDraft {
  id?: string;
  name: string;
  provider: string;
  kind: IntegrationDataSource['kind'];
  location: string;
  credential: string;
  enabled: boolean;
  autoReadOnLeave: boolean;
  recursive: boolean;
}

const emptyDraft = (): SourceDraft => ({
  name: '', provider: 'GENERIC', kind: 'LOCAL_PATH', location: '', credential: '',
  enabled: true, autoReadOnLeave: true, recursive: true,
});

const RUN_STATUS: Record<IntegrationRunStatus, { label: string; tone: 'gray' | 'blue' | 'green' | 'orange' | 'red' | 'purple' }> = {
  QUEUED: { label: '等待中', tone: 'gray' },
  RUNNING: { label: '读取中', tone: 'blue' },
  SUCCESS: { label: '已完成', tone: 'green' },
  PARTIAL: { label: '部分完成 / 待核对', tone: 'orange' },
  FAILED: { label: '读取失败', tone: 'red' },
  NO_DATA: { label: '未发现文件', tone: 'gray' },
};

export function IntegrationDataSourcesPanel() {
  const { currentUser, can } = useSession();
  const isAdmin = can('action.integrationManage');
  const { toast } = useToast();
  const desktop = isDesktopIntegrationAvailable();
  const bridge = getDesktopIntegrationBridge();
  const sources = useLiveQuery(() => db.integrationDataSources.filter((item) => !item.deletedAt).toArray(), [], []) ?? [];
  const runs = useLiveQuery(() => db.integrationIngestRuns.orderBy('startedAt').reverse().limit(20).toArray(), [], []) ?? [];
  const patients = useLiveQuery(() => db.patients.filter((item) => !item.deletedAt && item.status !== 'MERGED').toArray(), [], []) ?? [];
  const [draft, setDraft] = useState<SourceDraft>();
  const [deleting, setDeleting] = useState<IntegrationDataSource>();
  const [clearing, setClearing] = useState<IntegrationDataSource>();
  const [saving, setSaving] = useState(false);
  const [busyId, setBusyId] = useState('');
  const [patientId, setPatientId] = useState<string>();
  const [encounterId, setEncounterId] = useState<string>();
  const [testMessage, setTestMessage] = useState<{ ok: boolean; text: string }>();

  const encounters = useLiveQuery(async () => {
    if (!patientId) return [];
    return (await db.encounters.where('patientId').equals(patientId).toArray())
      .filter((item) => !item.deletedAt && item.status !== 'CANCELLED')
      .sort((a, b) => b.scheduledAt.localeCompare(a.scheduledAt))
      .slice(0, 60);
  }, [patientId], []);
  const selectedEncounter = encounters?.find((item) => item.id === encounterId);
  const selectedPatient = patients.find((item) => item.id === patientId);

  useEffect(() => {
    if (!encounters?.length) { setEncounterId(undefined); return; }
    if (!encounters.some((item) => item.id === encounterId)) {
      const preferred = encounters.find((item) => item.leftAt) ?? encounters[0];
      setEncounterId(preferred.id);
    }
  }, [encounters, encounterId]);

  const patientName = useMemo(() => selectedPatient?.name ?? '', [selectedPatient]);

  const update = <K extends keyof SourceDraft>(key: K, value: SourceDraft[K]) => {
    setDraft((current) => current ? { ...current, [key]: value } : current);
  };

  const browse = async () => {
    const result = await bridge?.pickLocalDirectory?.();
    if (result?.canceled || !result?.path) return;
    update('location', result.path);
  };

  const save = async () => {
    if (!currentUser || !draft) return;
    const error = validateSourceLocation(draft.kind, draft.location);
    if (error) { toast(error, 'error'); return; }

    setSaving(true);
    try {
      await saveIntegrationSource(draft, currentUser.id);
      toast(draft.id ? '数据源配置已保存' : '数据源已添加');
      setDraft(undefined);
    } catch (error) {
      toast(error instanceof Error ? error.message : '保存数据源失败', 'error');
    } finally {
      setSaving(false);
    }
  };

  const testSource = async (source: IntegrationDataSource) => {
    if (!selectedPatient || !selectedEncounter) { toast('请先在下方选择用于测试的患者和就诊', 'info'); return; }
    setBusyId(source.id);
    setTestMessage(undefined);
    const result = await testIntegrationSourceLocation(source, selectedPatient, selectedEncounter);
    setTestMessage({ ok: result.ok, text: `${source.name}：${result.message}` });
    toast(result.message, result.ok ? 'success' : 'error', 6000);
    setBusyId('');
  };

  const readNow = async (source: IntegrationDataSource) => {
    if (!currentUser) return;
    if (!selectedPatient || !selectedEncounter) { toast('请先选择患者和本次就诊，资料将关联到该就诊', 'info'); return; }
    setBusyId(source.id);
    try {
      const run = await runVisitDataIngest(source.id, selectedEncounter.id, 'MANUAL', currentUser.id);
      toast(run.message || (run.status === 'FAILED' ? '读取失败' : '读取结束'), run.status === 'FAILED' ? 'error' : run.status === 'PARTIAL' ? 'info' : 'success', 6500);
    } catch (error) {
      toast(error instanceof Error ? error.message : '立即读取失败', 'error');
    } finally {
      setBusyId('');
    }
  };

  const remove = async () => {
    if (!currentUser || !deleting) return;
    setSaving(true);
    try {
      await deleteIntegrationSource(deleting.id, currentUser.id);
      toast('数据源已删除，历史资料和读取记录保留');
      setDeleting(undefined);
    } catch (error) {
      toast(error instanceof Error ? error.message : '删除失败', 'error');
    } finally {
      setSaving(false);
    }
  };

  const clearSecret = async () => {
    if (!currentUser || !clearing) return;
    setSaving(true);
    try {
      await clearSourceCredential(clearing.id, currentUser.id);
      toast('网络访问密钥已清除');
      setClearing(undefined);
    } catch (error) {
      toast(error instanceof Error ? error.message : '清除密钥失败', 'error');
    } finally {
      setSaving(false);
    }
  };

  return <div className="integration-source-view">
    <div className="integration-section-heading source-heading">
      <div>
        <h2>自动读取数据源</h2>
        <p>患者首次登记离店后，按当前患者身份读取设备目录或网络清单；完成就诊本身不会触发。</p>
      </div>
      {isAdmin && <Button variant="primary" size="sm" icon={<Plus size={14} />} onClick={() => setDraft(emptyDraft())}>添加数据源</Button>}
    </div>

    {!desktop && <Notice tone="orange">当前是网页浏览器：受安全沙箱限制，不能直接填写盘符或 UNC 路径并自动读取。请使用桌面安装版；网页端仍可使用下方“手动选择影像 / 文件夹”。网络数据源的自动下载同样需由桌面版执行。</Notice>}
    {desktop && <Notice tone="blue">本地目录只读取所选文件夹内部，不跟随快捷方式或符号链接。网络清单仅接受 HTTP(S) JSON；密钥只发送到同源清单/文件地址，跨源重定向不携带。密钥不写入审计和同步队列，但会随完整备份保存，请加密并妥善保管备份文件。</Notice>}

    <Card className="integration-source-card">
      {sources.length ? <div className="table-wrap">
        <table className="data-table integration-source-table">
          <thead><tr><th>数据源</th><th>读取位置 / 规则</th><th>离店自动读取</th><th>最近读取</th><th style={{ width: 245 }}>操作</th></tr></thead>
          <tbody>{sources.map((source) => <tr key={source.id}>
            <td><div className="integration-source-name"><span className={source.kind === 'LOCAL_PATH' ? 'local' : 'network'}>{source.kind === 'LOCAL_PATH' ? <HardDrive size={17} /> : <Cloud size={17} />}</span><div><strong>{source.name}</strong><small>{providerLabel(source.provider)} · {source.kind === 'LOCAL_PATH' ? (source.recursive ? '含子目录' : '仅当前目录') : 'JSON 清单'}</small></div></div></td>
            <td><div className="integration-source-location" title={source.location}>{source.location}</div><div className="integration-source-state">{source.enabled ? <><Wifi size={11} />已启用</> : <><WifiOff size={11} />已停用</>}{source.credential ? <span>已保存访问密钥</span> : null}</div></td>
            <td><Badge tone={source.autoReadOnLeave && source.enabled ? 'green' : 'gray'} dot>{source.autoReadOnLeave && source.enabled ? '离店后读取' : '未开启'}</Badge></td>
            <td>{source.lastRunAt ? <><Badge tone={RUN_STATUS[source.lastRunStatus ?? 'FAILED'].tone}>{RUN_STATUS[source.lastRunStatus ?? 'FAILED'].label}</Badge><small className="integration-run-time">{formatDate(source.lastRunAt, true)}</small></> : <span className="cell-secondary">尚未读取</span>}</td>
            <td><div className="table-actions">
              <Button size="sm" variant="link" loading={busyId === source.id} onClick={() => void readNow(source)}>立即读取</Button>
              <Button size="sm" variant="link" disabled={busyId === source.id} onClick={() => void testSource(source)}>测试</Button>
              {isAdmin && <Button size="sm" variant="link" onClick={() => setDraft({ ...source, credential: '' })}>编辑</Button>}
              {isAdmin && <Button size="sm" variant="link" className="danger-link" onClick={() => setDeleting(source)}>删除</Button>}
            </div></td>
          </tr>)}</tbody>
        </table>
      </div> : <div className="integration-source-empty">
        <span><FolderOpen size={25} /></span>
        <div><strong>尚未配置自动读取位置</strong><p>可添加设备导出目录、诊所共享文件夹或网络 JSON 清单。未配置时，现有手动导入不受影响。</p></div>
        {isAdmin && <Button variant="primary" icon={<Plus size={14} />} onClick={() => setDraft(emptyDraft())}>添加第一个数据源</Button>}
      </div>}
    </Card>

    <Card className="integration-run-context-card">
      <div className="card-header"><div><div className="card-title"><Play size={15} />手动补读 / 连接测试上下文</div><span className="card-extra">自动离店读取使用实际离店患者与就诊；此处仅用于管理员或员工主动补读。</span></div></div>
      <div className="card-body">
        <div className="integration-run-context-grid">
          <Field label="患者"><PatientSelect value={patientId} allowEmpty onChange={(value) => { setPatientId(value); setEncounterId(undefined); setTestMessage(undefined); }} /></Field>
          <Field label="关联就诊"><select className="select" value={encounterId ?? ''} disabled={!patientId} onChange={(event) => setEncounterId(event.target.value || undefined)}><option value="">请选择就诊</option>{(encounters ?? []).map((item: Encounter) => <option key={item.id} value={item.id}>{item.scheduledAt.slice(0, 16).replace('T', ' ')} · {item.status}{item.leftAt ? ' · 已离店' : ''}</option>)}</select></Field>
          <div className="integration-run-context-hint"><ShieldCheck size={15} /><span>{patientName && selectedEncounter ? `将资料归档到 ${patientName} 的本次就诊；身份不明确的文件不会自动归入。` : '选择患者和就诊后，再点击数据源上的“测试”或“立即读取”。'}</span></div>
        </div>
        {testMessage && <Notice tone={testMessage.ok ? 'green' : 'red'}>{testMessage.text}</Notice>}
      </div>
    </Card>

    <section className="integration-run-section">
      <div className="integration-section-heading compact">
        <div><h2>最近读取记录</h2><p>每次离店、每次手动补读分别留痕；相同离店时间与数据源不会重复执行。</p></div>
        <Clock3 size={17} />
      </div>
      <Card>
        {runs.length ? <div className="table-wrap">
          <table className="data-table integration-run-table">
            <thead><tr><th>开始时间</th><th>数据源</th><th>触发方式</th><th>结果</th><th>文件处理</th><th>说明 / 错误</th></tr></thead>
            <tbody>{runs.map((run) => <tr key={run.id}>
              <td><span className="integration-run-time">{run.startedAt ? formatDate(run.startedAt, true) : '—'}</span></td>
              <td><strong>{run.sourceName}</strong><small className="integration-run-id">{run.patientId === patientId ? '当前所选患者' : `患者记录 ${run.patientId.slice(-6)}`}</small></td>
              <td><Badge tone={run.trigger === 'LEAVE' ? 'blue' : 'gray'}>{run.trigger === 'LEAVE' ? '离店自动' : '手动补读'}</Badge></td>
              <td><Badge tone={RUN_STATUS[run.status].tone} dot>{RUN_STATUS[run.status].label}</Badge></td>
              <td><span className="integration-run-counts">发现 {run.discovered} · 归档 {run.imported} · 跳过 {run.skipped} · 待核对 {run.unmatched} · 失败 {run.failed}</span></td>
              <td><div className="integration-run-message">{run.message || '等待执行'}{run.errors?.length ? <details><summary>查看 {run.errors.length} 条明细</summary>{run.errors.map((error, index) => <div key={`${error}-${index}`}>{error}</div>)}</details> : null}</div></td>
            </tr>)}</tbody>
          </table>
        </div> : <div className="integration-runs-empty"><RefreshCw size={18} /><span>暂无读取记录。添加数据源并在患者离店后，执行结果会显示在这里。</span></div>}
      </Card>
    </section>

    <details className="integration-manual-contract">
      <summary>网络 JSON 清单格式与患者匹配规则</summary>
      <div>
        <p>地址支持 <code>{'{chartNo}'}</code>、<code>{'{patientId}'}</code>、<code>{'{externalPatientId}'}</code>、<code>{'{encounterId}'}</code> 和 <code>{'{date}'}</code>，系统会进行 URL 编码。推荐让第三方按病历号只返回当前患者的文件。</p>
        <pre>{`{
  "files": [
    {
      "fileName": "20261215-panoramic.dcm",
      "url": "https://pacs.example.com/files/abc.dcm",
      "chartNo": "A0001",
      "examinedAt": "2026-12-15",
      "category": "PANORAMIC"
    }
  ]
}`}</pre>
        <p><code>category</code> 可使用 CBCT、PANORAMIC、PERIAPICAL、SCAN、REPORT_ATTACHMENT 等现有资料分类。清单也可直接是文件 URL 字符串数组；但此时必须在清单地址中使用患者占位符，否则会因归属不明而不自动归档。明确返回其他患者编号或姓名的条目会被跳过。</p>
      </div>
    </details>

    <Modal
      open={Boolean(draft)}
      onClose={() => !saving && setDraft(undefined)}
      title={draft?.id ? '编辑数据源' : '添加第三方数据源'}
      description="一个数据源对应一个设备目录、共享位置或网络清单服务。"
      width={650}
      footer={<><Button onClick={() => setDraft(undefined)} disabled={saving}>取消</Button><Button variant="primary" loading={saving} onClick={() => void save()}>保存数据源</Button></>}
    >
      {draft && <div className="form-grid integration-source-form">
        <Field label="数据源名称" required><input className="input" maxLength={60} value={draft.name} onChange={(event) => update('name', event.target.value)} placeholder="例如：全景机导出目录" /></Field>
        <Field label="所属厂商 / 类型"><select className="select" value={draft.provider} onChange={(event) => update('provider', event.target.value)}>{['GENERIC', 'FUSSEN', 'LOCAL_IMAGING', 'SHINING3D', 'DEEPCARE', 'DISINFECTION_DEVICE'].map((provider) => <option key={provider} value={provider}>{providerLabel(provider)}</option>)}</select></Field>
        <Field label="接入方式" required>
          <select className="select" value={draft.kind} onChange={(event) => update('kind', event.target.value as SourceDraft['kind'])}>
            <option value="LOCAL_PATH">本机目录 / 局域网共享文件夹</option>
            <option value="NETWORK_URL">网络地址（HTTP / HTTPS JSON 清单）</option>
          </select>
        </Field>
        <Field label={draft.kind === 'LOCAL_PATH' ? '目录或 UNC 路径' : '网络清单地址'} required className="span-2" hint={draft.kind === 'LOCAL_PATH' ? '推荐用 {chartNo} 精确到患者目录，例如 D:\\设备导出\\{chartNo} 或 \\\\服务器\\影像共享\\{chartNo}。共用目录会优先匹配姓名/编号，但仍需核对身份；路径必须为绝对路径。' : '推荐在地址中使用 {chartNo}，例如 https://pacs.example.com/api/patients/{chartNo}/files。返回 JSON 文件清单，不支持直接填写一个文件下载页。'}>
          <div className="integration-location-input"><input className="input" value={draft.location} onChange={(event) => update('location', event.target.value)} placeholder={draft.kind === 'LOCAL_PATH' ? 'D:\\设备导出\\患者资料' : 'https://open.example.com/files?chartNo={chartNo}'} autoComplete="off" />{draft.kind === 'LOCAL_PATH' && <Button icon={<FolderOpen size={14} />} disabled={!bridge?.pickLocalDirectory} onClick={() => void browse()}>浏览</Button>}</div>
        </Field>
        {draft.kind === 'NETWORK_URL' && <Field label="Bearer 访问密钥" className="span-2" hint={draft.id ? (draft.credential ? '本次将替换原密钥；留空保存则保留原值。' : '留空表示继续使用已保存密钥；如原无密钥则按公开清单读取。') : '如接口需要鉴权，请填写 Token；不要把密码直接拼在 URL 中。'}>
          <div className="integration-secret-field"><input type="password" className="input" value={draft.credential} onChange={(event) => update('credential', event.target.value)} placeholder={draft.id ? '已保存密钥，留空保持不变' : '需要时填写访问 Token'} autoComplete="new-password" />{draft.id && sources.find((item) => item.id === draft.id)?.credential && <Button size="sm" icon={<Trash2 size={13} />} onClick={() => { const existing = sources.find((item) => item.id === draft.id); if (existing) setClearing(existing); }}>清除已保存密钥</Button>}</div>
        </Field>}
        <div className="integration-switch-grid span-2">
          <label className="integration-enable-row"><input type="checkbox" checked={draft.enabled} disabled={!isAdmin} onChange={(event) => update('enabled', event.target.checked)} /><span><strong>启用数据源</strong><small>停用后不再执行手动或自动读取，配置保留。</small></span></label>
          <label className="integration-enable-row"><input type="checkbox" checked={draft.autoReadOnLeave} disabled={!isAdmin} onChange={(event) => update('autoReadOnLeave', event.target.checked)} /><span><strong>患者离店后自动读取</strong><small>仅首次登记离店触发；完成就诊、保存病历和收费不触发。停用期间不执行，重新启用后恢复此偏好。</small></span></label>
          {draft.kind === 'LOCAL_PATH' && <label className="integration-enable-row"><input type="checkbox" checked={draft.recursive} disabled={!isAdmin} onChange={(event) => update('recursive', event.target.checked)} /><span><strong>包含子文件夹</strong><small>最多扫描 5000 个文件，单次就诊最多处理 200 个候选。</small></span></label>}
        </div>
        {!isAdmin && <div className="span-2 cell-secondary">仅门诊管理员可修改数据源；当前为只读查看。</div>}
      </div>}
    </Modal>

    <ConfirmDialog open={Boolean(deleting)} title="删除数据源？" confirmText="确认删除" danger loading={saving} onConfirm={remove} onClose={() => !saving && setDeleting(undefined)}>
      <p>删除后不再自动读取该位置。已归档的患者资料、原始文件哈希和历史读取记录不会删除；如需停止读取，也可以只停用。</p>
    </ConfirmDialog>
    <ConfirmDialog open={Boolean(clearing)} title="清除访问密钥？" confirmText="确认清除" danger loading={saving} onConfirm={clearSecret} onClose={() => !saving && setClearing(undefined)}>
      <p>将删除「{clearing?.name}」保存的 Bearer Token。网络地址和其他配置保留，之后可能因未授权而无法读取。</p>
    </ConfirmDialog>
  </div>;
}
