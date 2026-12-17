import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  ArrowRight, Blocks, BrainCircuit, CheckCircle2, Clock3, Database, ExternalLink, FileSpreadsheet,
  FileUp, FolderOpen, KeyRound, Link2, Plug, RefreshCw, ScanLine, ShieldCheck, Trash2, Unplug, UserRound,
} from 'lucide-react';
import { db } from '@/data/db';
import type { AssetCategory, ClinicalAsset, Patient } from '@/domain/types';
import { ASSET_CATEGORY } from '@/domain/labels';
import { useSession } from '@/services/session';
import { formatBytes, formatDate } from '@/services/id';
import { importClinicalAsset } from '@/services/assetService';
import {
  getIntegrationSettings, parseIntegrationSettings, saveProviderConfig,
  validateProviderConfig, type IntegrationProviderId, type IntegrationProviderConfig,
} from '@/services/integrationSettingsService';
import { Badge, Button, Card, ConfirmDialog, Field, Notice, PageHeader, useToast } from '@/components/ui';
import { PatientSelect } from '@/components/PatientSelect';
import { WechatPickButton } from '@/components/WechatPickButton';
import { LocalImagingImportModal } from '@/components/LocalImagingImportModal';
import { DeviceImportModal } from '@/components/DisinfectionDeviceImportModal';
import { FunctionalModulesPanel } from '@/components/FunctionalModulesPanel';
import { IntegrationDataSourcesPanel } from '@/components/IntegrationDataSourcesPanel';

interface ProviderMeta {
  id: IntegrationProviderId;
  name: string;
  shortName: string;
  description: string;
  icon: React.ReactNode;
  docs?: string;
  docsLabel?: string;
  defaultCategory: AssetCategory;
  accept: string;
  formats: string;
  capabilities: string[];
  localImport?: boolean;
  disinfectionImport?: boolean;
}

const PROVIDERS: ProviderMeta[] = [
  {
    id: 'FUSSEN',
    name: '飞森牙片宝',
    shortName: '飞森',
    description: '接入牙片宝导出的 DICOM、JPG、BMP 等本地影像，按患者姓名或设备编号自动匹配。',
    icon: <ScanLine size={22} />,
    defaultCategory: 'PERIAPICAL',
    accept: '.dcm,.dicom,.jpg,.jpeg,.bmp,.png,.tif,.tiff',
    formats: 'DICOM / JPG / BMP / PNG / TIFF',
    capabilities: ['本地文件夹导入', '姓名 / 编号匹配', '按需建档建单'],
    localImport: true,
  },
  {
    id: 'LOCAL_IMAGING',
    name: '其他影像设备',
    shortName: '本地影像',
    description: '兼容其他品牌牙片机、内窥镜或影像软件导出的通用文件，支持目录批量按姓名归档。',
    icon: <FolderOpen size={22} />,
    defaultCategory: 'PERIAPICAL',
    accept: '.dcm,.dicom,.jpg,.jpeg,.bmp,.png,.tif,.tiff',
    formats: 'DICOM / JPG / BMP / PNG / TIFF',
    capabilities: ['多品牌本地导出', '人工核对同名患者', '待关联资料'],
    localImport: true,
  },
  {
    id: 'SHINING3D',
    name: '先临口扫',
    shortName: '先临',
    description: '对接先临三维开放平台与口扫病例，或直接导入导出的颌位模型。',
    icon: <ScanLine size={22} />,
    docs: 'https://open.shining3d.com/resourceCenter',
    docsLabel: '开放平台接入指南',
    defaultCategory: 'SCAN',
    accept: '.stl,.ply,.obj,.zip',
    formats: 'STL / PLY / OBJ / ZIP',
    capabilities: ['口扫模型归档', '病例号映射', '授权后同步'],
  },
  {
    id: 'DEEPCARE',
    name: 'DeepCare 羽医甘蓝',
    shortName: 'DeepCare',
    description: '对接口腔影像 AI 分析服务；当前可先归档影像、AI 报告和返回结果。',
    icon: <BrainCircuit size={22} />,
    defaultCategory: 'REPORT_ATTACHMENT',
    accept: '.pdf,image/*,.dcm,.zip,.json',
    formats: 'PDF / 影像 / DICOM / JSON',
    capabilities: ['影像与报告归档', '分析结果待复核', '授权后在线分析'],
  },
  {
    id: 'DISINFECTION_DEVICE',
    name: '消毒 / 灭菌设备',
    shortName: '消毒设备',
    description: '绑定灭菌器、清洗消毒机的外部编号，导入批次、物理/化学监测和生物监测结果。',
    icon: <ShieldCheck size={22} />,
    defaultCategory: 'REPORT_ATTACHMENT',
    accept: '.csv,.txt,.json',
    formats: 'CSV V1 / JSON V1',
    capabilities: ['设备编号绑定', '导入预览与幂等', '异常隔离与人工复核'],
    disinfectionImport: true,
  },
  {
    id: 'GENERIC',
    name: '其他第三方模块',
    shortName: '通用接口',
    description: '为其他设备或业务系统预留统一参数与资料入口，按厂商文档完成映射后联调。',
    icon: <Plug size={22} />,
    defaultCategory: 'OTHER',
    accept: '*/*',
    formats: '按模块导出格式选择',
    capabilities: ['接口参数留存', '原始资料归档', '后续适配器扩展'],
  },
];

const SOURCE_PREFIX = '第三方模块';

function localToday(): string {
  const now = new Date();
  return new Date(now.getTime() - now.getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
}

function emptyDraft(config?: IntegrationProviderConfig): IntegrationProviderConfig {
  return { ...(config ?? { endpoint: '', appKey: '', appSecret: '', organizationId: '', enabled: false }), appSecret: '' };
}

function providerStatus(config: IntegrationProviderConfig) {
  if (config.enabled && config.endpoint) return { label: '参数已保存 · 待联调', tone: 'blue' as const };
  if (config.endpoint || config.appKey || config.organizationId || config.appSecret) return { label: '未启用', tone: 'gray' as const };
  return { label: '未配置', tone: 'gray' as const };
}

export function IntegrationsPage() {
  const location = useLocation();
  const navigate = useNavigate();
  const imagingAiMode = location.pathname === '/management/imaging-ai';
  const { currentUser, can } = useSession();
  const isAdmin = can('action.integrationManage');
  const { toast } = useToast();
  const fileRef = useRef<HTMLInputElement>(null);
  const [section, setSection] = useState<'sources' | 'manual' | 'modules' | 'recent'>(() => imagingAiMode ? 'manual' : 'sources');
  const [selectedId, setSelectedId] = useState<IntegrationProviderId>(imagingAiMode ? 'DEEPCARE' : 'SHINING3D');
  const settings = useLiveQuery(() => getIntegrationSettings(), [], parseIntegrationSettings(undefined));
  const provider = PROVIDERS.find((item) => item.id === selectedId) ?? PROVIDERS[0];
  const [draft, setDraft] = useState<IntegrationProviderConfig>(() => emptyDraft());
  const [savingConfig, setSavingConfig] = useState(false);
  const [clearSecretOpen, setClearSecretOpen] = useState(false);
  const [localImportOpen, setLocalImportOpen] = useState(false);
  const [disinfectionImportOpen, setDisinfectionImportOpen] = useState(false);
  const disinfectionDevices = useLiveQuery(() => db.disinfectionDevices.toArray(), [], []) ?? [];
  const [patientId, setPatientId] = useState<string | undefined>(() => new URLSearchParams(location.search).get('patientId') ?? undefined);
  const [encounterId, setEncounterId] = useState<string>();
  const [examinedAt, setExaminedAt] = useState(localToday);
  const [category, setCategory] = useState<AssetCategory>(provider.defaultCategory);
  const [note, setNote] = useState('');
  const [files, setFiles] = useState<File[]>([]);
  const [importing, setImporting] = useState(false);
  const [importResult, setImportResult] = useState<{ success: number; errors: string[] }>();

  const encounters = useLiveQuery(async () => {
    if (!patientId) return [];
    return (await db.encounters.where('patientId').equals(patientId).toArray())
      .filter((item) => !item.deletedAt)
      .sort((a, b) => b.scheduledAt.localeCompare(a.scheduledAt))
      .slice(0, 80);
  }, [patientId], []);

  const integrationAssets = useLiveQuery(async () => {
    const rows = await db.assets.filter((asset) => !asset.deletedAt && asset.source?.startsWith(SOURCE_PREFIX) === true).toArray();
    return rows.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }, [], []);
  const patients = useLiveQuery(() => db.patients.toArray(), [], []);
  const patientMap = useMemo(() => new Map<string, Patient>((patients ?? []).map((item) => [item.id, item])), [patients]);
  const recentAssets = (integrationAssets ?? []).slice(0, 7);

  useEffect(() => {
    setSelectedId(imagingAiMode ? 'DEEPCARE' : 'SHINING3D');
    if (imagingAiMode) setSection('manual');
  }, [imagingAiMode]);

  useEffect(() => {
    setDraft(emptyDraft(settings[selectedId]));
    setCategory(provider.defaultCategory);
    setImportResult(undefined);
    setFiles([]);
    if (fileRef.current) fileRef.current.value = '';
    // 切换模块时重置表单；同一模块保存后由下方单独同步，避免覆盖正在输入的密钥。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedId]);

  useEffect(() => {
    setDraft((current) => ({
      ...current,
      endpoint: settings[selectedId].endpoint,
      appKey: settings[selectedId].appKey,
      organizationId: settings[selectedId].organizationId,
      enabled: settings[selectedId].enabled,
    }));
  }, [settings, selectedId]);

  const updateDraft = <K extends keyof IntegrationProviderConfig>(key: K, value: IntegrationProviderConfig[K]) => {
    setDraft((current) => ({ ...current, [key]: value }));
  };

  const saveConfig = async () => {
    if (!currentUser) { toast('当前操作员尚未就绪，请稍后重试', 'error'); return; }
    const validationError = validateProviderConfig(draft);
    if (validationError) { toast(validationError, 'error'); return; }
    setSavingConfig(true);
    try {
      const saved = await saveProviderConfig(selectedId, draft, currentUser.id);
      setDraft((current) => ({ ...current, appSecret: '' }));
      toast(saved.enabled ? '接入参数已保存；实际连通仍需厂商联调' : '模块配置已保存，当前为未启用状态');
    } catch (error) {
      toast(error instanceof Error ? error.message : '保存配置失败', 'error');
    } finally {
      setSavingConfig(false);
    }
  };

  const clearSecret = async () => {
    if (!currentUser) return;
    setSavingConfig(true);
    try {
      await saveProviderConfig(selectedId, draft, currentUser.id, { clearSecret: true });
      setDraft((current) => ({ ...current, appSecret: '' }));
      setClearSecretOpen(false);
      toast('已清除本机保存的访问密钥，其他接入参数保持不变');
    } catch (error) {
      toast(error instanceof Error ? error.message : '清除密钥失败', 'error');
    } finally {
      setSavingConfig(false);
    }
  };

  const addFiles = (selected: FileList | File[] | null) => {
    if (!selected?.length) return;
    const incoming = Array.from(selected);
    setFiles((current) => {
      const known = new Set(current.map((file) => `${file.name}:${file.size}:${file.lastModified}`));
      return [...current, ...incoming.filter((file) => !known.has(`${file.name}:${file.size}:${file.lastModified}`))];
    });
    setImportResult(undefined);
    if (fileRef.current) fileRef.current.value = '';
  };

  const importFiles = async () => {
    if (!currentUser) { toast('当前操作员尚未就绪，请稍后重试', 'error'); return; }
    if (!files.length) { toast('请先选择要导入的文件', 'error'); return; }
    if (!examinedAt) { toast('请选择资料日期', 'error'); return; }
    setImporting(true);
    const errors: string[] = [];
    let success = 0;
    for (const file of files) {
      try {
        await importClinicalAsset({
          file,
          patientId,
          encounterId,
          category,
          examinedAt,
          source: `${SOURCE_PREFIX} · ${provider.shortName}`,
          note: [note.trim(), '通过模块与集成页面归档；AI 分析或设备同步结果需由医生复核。'].filter(Boolean).join('\n'),
        }, currentUser.id);
        success += 1;
      } catch (error) {
        errors.push(`${file.name}：${error instanceof Error ? error.message : '导入失败'}`);
      }
    }
    setImporting(false);
    setImportResult({ success, errors });
    if (success) {
      toast(`已归档 ${success} 个文件${errors.length ? `，${errors.length} 个失败` : ''}`, errors.length ? 'error' : 'success');
      setFiles([]);
      if (fileRef.current) fileRef.current.value = '';
    } else {
      toast('文件未导入，请查看下方失败原因', 'error');
    }
  };

  const savedSecret = Boolean(settings[selectedId].appSecret);
  const status = providerStatus(settings[selectedId]);

  return <div className="management-page integrations-page">
    <PageHeader
      title={imagingAiMode ? '影像 AI 分析' : '模块与集成'}
      description={imagingAiMode
        ? '集中管理 DeepCare 影像 AI 接入，导入原始影像、分析报告与返回结果；所有结果均作为待复核资料归档，不自动写入诊断。'
        : '按“功能模块”和“第三方数据接入”分类管理扩展入口、设备目录、网络清单、厂商参数与资料归档。'}
      actions={<div className="page-header-actions">
        {(imagingAiMode || section === 'manual') && <>
          {provider.localImport && <Button variant="primary" icon={<FolderOpen size={14} />} onClick={() => setLocalImportOpen(true)}>批量识别本地文件夹</Button>}
          {provider.disinfectionImport && <Button variant="primary" icon={<FileUp size={14} />} onClick={() => setDisinfectionImportOpen(true)}>导入批次 / 监测文件</Button>}
          {imagingAiMode && <Button icon={<BrainCircuit size={14} />} onClick={() => fileRef.current?.click()}>选择影像 / AI 报告</Button>}
        </>}
        <Button icon={<FileSpreadsheet size={14} />} onClick={() => navigate('/management/data?import=1')}>业务数据导入</Button>
        <Button variant="primary" icon={<FolderOpen size={14} />} onClick={() => navigate('/management/assets')}>全部临床资料</Button>
      </div>}
    />

    {!imagingAiMode && <div className="integration-category-tabs primary" role="tablist" aria-label="模块与集成分类">
      <button type="button" role="tab" aria-selected={section !== 'modules'} className={section !== 'modules' ? 'active' : ''} onClick={() => setSection('sources')}><Database size={18} /><span><strong>第三方数据接入</strong><small>本地 / 网络存储、厂商接口、设备文件与离店自动读取</small></span></button>
      <button type="button" role="tab" aria-selected={section === 'modules'} className={section === 'modules' ? 'active' : ''} onClick={() => setSection('modules')}><Blocks size={18} /><span><strong>功能模块</strong><small>已有功能直达，以及门诊后续扩展的业务系统入口</small></span></button>
    </div>}
    {!imagingAiMode && section !== 'modules' && <div className="integration-subnav" role="tablist" aria-label="第三方数据接入功能">
      <button type="button" role="tab" aria-selected={section === 'sources'} className={section === 'sources' ? 'active' : ''} onClick={() => setSection('sources')}><RefreshCw size={13} />数据源与离店读取</button>
      <button type="button" role="tab" aria-selected={section === 'manual'} className={section === 'manual' ? 'active' : ''} onClick={() => setSection('manual')}><Plug size={13} />厂商参数与手动导入</button>
      <button type="button" role="tab" aria-selected={section === 'recent'} className={section === 'recent' ? 'active' : ''} onClick={() => setSection('recent')}><Clock3 size={13} />最近归档</button>
    </div>}

    {!imagingAiMode && section === 'modules' && <FunctionalModulesPanel embedded />}
    {!imagingAiMode && section === 'sources' && <IntegrationDataSourcesPanel />}
    {(!imagingAiMode ? section === 'manual' : true) && <>
    <Notice tone="blue">
      {provider.localImport
        ? '本地接入支持选择设备导出的影像文件或文件夹，按 DICOM 信息、患者目录或文件名匹配。当前不直接读取牙片宝私有数据库、不后台监听；在线自动同步需厂商提供公开接口或本机数据协议。'
        : provider.disinfectionImport
          ? '当前可使用标准 CSV / JSON 导入并绑定设备外部编号；接口地址与密钥仅作为厂商联调配置保存，不代表已连接。任何外部结果都需人工核对，不会自动放行批次。'
          : '当前版本提供本机参数管理与文件归档。开放平台在线同步、直接发起 AI 分析需取得厂商授权、接口文档及服务端签名代理；页面不会把“参数已保存”显示为“连接成功”。'}
    </Notice>

    <div className="integration-module-grid">
      {PROVIDERS.map((item) => {
        const itemStatus = providerStatus(settings[item.id]);
        const active = item.id === selectedId;
        return <button
          type="button"
          key={item.id}
          className={`integration-module-card ${active ? 'active' : ''}`}
          onClick={() => setSelectedId(item.id)}
          aria-pressed={active}
        >
          <div className={`integration-module-icon ${item.id.toLowerCase()}`}>{item.icon}</div>
          <div className="integration-module-title"><strong>{item.name}</strong><Badge tone={itemStatus.tone}>{itemStatus.label}</Badge></div>
          <p>{item.description}</p>
          <div className="integration-module-capabilities">{item.capabilities.map((capability) => <span key={capability}>{capability}</span>)}</div>
          <div className="integration-module-footer">{active ? '正在配置与导入' : '配置与导入'}<ArrowRight size={15} /></div>
        </button>;
      })}
    </div>

    <div className="integration-workspace-grid">
      <Card className="integration-config-card">
        <div className="card-header">
          <div><div className="card-title"><Link2 size={16} />接口参数 · {provider.name}</div><span className="card-extra">仅保存在本机浏览器数据库，完整备份会包含这些配置</span></div>
          <Badge tone={status.tone} dot>{status.label}</Badge>
        </div>
        <div className="card-body">
          {provider.docs && <a className="integration-doc-link" href={provider.docs} target="_blank" rel="noreferrer">
            <ExternalLink size={13} />{provider.docsLabel}<span>需使用机构账号查看授权范围与接口约定</span>
          </a>}
          {!provider.docs && <div className="integration-doc-link static"><KeyRound size={13} /><span>请向模块厂商获取接口文档、AppKey、密钥及机构编号</span></div>}

          <div className="form-grid integration-config-form">
            <Field label="接口地址" className="span-2" hint="填写厂商提供的服务根地址，不要把 AppSecret 或登录密码拼接到 URL。">
              <input className="input" value={draft.endpoint} disabled={!isAdmin || savingConfig} onChange={(event) => updateDraft('endpoint', event.target.value)} placeholder="https://open.example.com/api" autoComplete="off" />
            </Field>
            <Field label="AppKey / 应用标识">
              <input className="input" value={draft.appKey} disabled={!isAdmin || savingConfig} onChange={(event) => updateDraft('appKey', event.target.value)} placeholder="厂商分配的应用标识" autoComplete="off" />
            </Field>
            <Field label="机构 / 诊所编号" hint="用于映射厂商机构，不等同于患者编号。">
              <input className="input" value={draft.organizationId} disabled={!isAdmin || savingConfig} onChange={(event) => updateDraft('organizationId', event.target.value)} placeholder="organizationId / clinicId" autoComplete="off" />
            </Field>
            <Field label="AppSecret / 访问密钥" className="span-2" hint={savedSecret ? '已保存密钥；留空并保存表示继续使用原密钥。' : '密钥仅用于本机配置记录。浏览器不能安全保管密钥，正式联网应改用服务端保管。'}>
              <div className="integration-secret-field">
                <input type="password" className="input" value={draft.appSecret} disabled={!isAdmin || savingConfig} onChange={(event) => updateDraft('appSecret', event.target.value)} placeholder={savedSecret ? '已保存，留空保持不变' : '输入厂商分配的密钥'} autoComplete="new-password" />
                {savedSecret && <Button size="sm" icon={<Trash2 size={13} />} disabled={!isAdmin || savingConfig} onClick={() => setClearSecretOpen(true)}>清除密钥</Button>}
              </div>
            </Field>
          </div>

          <label className="integration-enable-row">
            <input type="checkbox" checked={draft.enabled} disabled={!isAdmin || savingConfig} onChange={(event) => updateDraft('enabled', event.target.checked)} />
            <span><strong>保存为启用状态</strong><small>仅表示允许后续适配器读取该配置，不会自动发起网络请求。</small></span>
          </label>

          <div className="form-actions integration-config-actions">
            <Button variant="primary" icon={<KeyRound size={14} />} loading={savingConfig} disabled={!isAdmin} onClick={() => void saveConfig()}>保存接入参数</Button>
            {settings[selectedId].updatedAt && <span className="integration-updated"><Clock3 size={12} />更新于 {formatDate(settings[selectedId].updatedAt!, true)}</span>}
          </div>
          {!isAdmin && <div className="cell-secondary">仅门诊管理员可修改接入参数；当前仍可导入临床资料。</div>}
          <Notice tone="orange">请勿在公共电脑保存真实密钥，也不要把含患者数据或密钥的备份发送到不受控渠道。在线联调前需完成患者授权、最小权限和传输加密确认。</Notice>
        </div>
      </Card>

      {provider.disinfectionImport ? <Card className="integration-import-card">
        <div className="card-header">
          <div><div className="card-title"><ShieldCheck size={16} />设备记录导入与绑定</div><span className="card-extra">写入消毒批次和监测记录，不进入患者影像，不自动放行</span></div>
        </div>
        <div className="card-body">
          <Notice tone="gray">CSV 必填：external_record_id、entity、result、device_code（或 external_device_id）。批次还需 started_at，监测还需 sampled_at；异常批次必须填写异常说明。完整字段请下载模板。</Notice>
          <div className="disinfection-binding-list">
            {disinfectionDevices.map((item) => <div key={item.id}><ShieldCheck size={14} /><span><strong>{item.code} · {item.name}</strong><small>{item.externalDeviceId ? `外部编号 ${item.externalDeviceId}` : '尚未填写第三方设备编号'} · {item.lastImportAt ? `最近导入 ${formatDate(item.lastImportAt, true)}` : '暂无导入'}</small></span><Badge tone={item.connectionMode === 'FILE_IMPORT' ? 'blue' : 'gray'}>{item.connectionMode === 'API' ? '接口待联调' : item.connectionMode === 'FILE_IMPORT' ? '文件导入' : '人工登记'}</Badge></div>)}
            {!disinfectionDevices.length && <div className="cell-secondary">请先到消毒供应 → 监测与设备中新增设备档案。</div>}
          </div>
          <div className="form-actions">
            <Button variant="primary" icon={<FileUp size={14} />} onClick={() => setDisinfectionImportOpen(true)}>选择 CSV / JSON 并预览</Button>
            <Button onClick={() => navigate('/disinfection/monitoring')}>前往设备与监测</Button>
          </div>
        </div>
      </Card> : <Card className="integration-import-card">
        <div className="card-header">
          <div><div className="card-title"><FileUp size={16} />导入{provider.shortName}资料</div><span className="card-extra">原始文件进入患者影像 / 资料档案，不直接生成诊断或收费</span></div>
        </div>
        <div className="card-body">
          <div className="form-grid">
            <Field label="关联患者" hint="可不选；未关联文件将进入待匹配资料。">
              <PatientSelect value={patientId} allowEmpty onChange={(value) => { setPatientId(value); setEncounterId(undefined); }} disabled={importing} />
            </Field>
            <Field label="关联就诊（可选）">
              <select className="select" value={encounterId} disabled={!patientId || importing} onChange={(event) => setEncounterId(event.target.value)}>
                <option value="">不指定就诊</option>
                {(encounters ?? []).map((item) => <option key={item.id} value={item.id}>{dateTimeLabel(item.scheduledAt)} · {item.visitType || '就诊'} · {item.id.slice(-6)}</option>)}
              </select>
            </Field>
            <Field label="资料日期" required>
              <input type="date" className="input" value={examinedAt} disabled={importing} onChange={(event) => setExaminedAt(event.target.value)} />
            </Field>
            <Field label="资料分类">
              <select className="select" value={category} disabled={importing} onChange={(event) => setCategory(event.target.value as AssetCategory)}>
                {(['SCAN', 'REPORT_ATTACHMENT', 'PANORAMIC', 'CBCT', 'INTRAORAL_CAMERA', 'OTHER'] as AssetCategory[]).map((key) => <option key={key} value={key}>{ASSET_CATEGORY[key].label}</option>)}
              </select>
            </Field>
            <Field label="备注" className="span-2">
              <textarea className="textarea integration-import-note" value={note} disabled={importing} onChange={(event) => setNote(event.target.value)} placeholder="如：2026-12-14 全颌扫描 / DeepCare 全景分析报告，待医生复核" rows={2} />
            </Field>
          </div>

          <button
            type="button"
            className={`integration-file-drop ${files.length ? 'has-files' : ''}`}
            onClick={() => fileRef.current?.click()}
            disabled={importing}
            onDragOver={(event) => { event.preventDefault(); }}
            onDrop={(event) => { event.preventDefault(); addFiles(event.dataTransfer.files); }}
          >
            <FolderOpen size={24} />
            <span><strong>{files.length ? `已选择 ${files.length} 个文件` : '选择或拖入设备导出文件'}</strong><small>{provider.formats} · 单文件最大 2 GB</small></span>
            <span className="integration-file-choose">{files.length ? '继续添加' : '选择文件'}</span>
          </button>
          <input
            ref={fileRef}
            type="file"
            multiple
            accept={provider.accept}
            className="native-file-input"
            aria-label={`选择${provider.name}资料文件`}
            onChange={(event) => addFiles(event.target.files)}
          />
          <div className="integration-wechat-row">
            <WechatPickButton disabled={importing} title="从微信文件传输助手选择需要归档的影像或资料照片" onPick={addFiles} />
            <span>也可从微信文件传输助手接收手机拍的照片后归档。</span>
          </div>

          {files.length > 0 && <div className="integration-file-list">
            {files.map((file, index) => <div key={`${file.name}:${file.size}:${index}`}>
              <FileUp size={14} />
              <span title={file.name}>{file.name}</span>
              <small>{formatBytes(file.size)}</small>
              <button type="button" disabled={importing} aria-label={`移除 ${file.name}`} onClick={() => setFiles((current) => current.filter((_, fileIndex) => fileIndex !== index))}>移除</button>
            </div>)}
          </div>}

          {importResult && <div className={`integration-import-result ${importResult.errors.length ? 'has-errors' : ''}`}>
            {importResult.success > 0 && <div><CheckCircle2 size={14} />成功归档 {importResult.success} 个文件，可在患者影像管理中查看。</div>}
            {importResult.errors.map((error) => <div key={error}>{error}</div>)}
          </div>}

          <div className="form-actions">
            <Button variant="primary" icon={<FileUp size={14} />} loading={importing} disabled={!files.length} onClick={() => void importFiles()}>
              {importing ? '正在校验并归档…' : `导入${files.length ? ` ${files.length} ` : ''}个文件`}
            </Button>
            {files.length > 0 && <Button disabled={importing} onClick={() => { setFiles([]); if (fileRef.current) fileRef.current.value = ''; }}>清空选择</Button>}
          </div>
        </div>
      </Card>}
    </div>
    </>}

    {(!imagingAiMode ? section === 'recent' : true) && <>
    <Card className="integration-recent-card">
      <div className="card-header">
        <div><div className="card-title"><Clock3 size={16} />最近第三方资料</div><span className="card-extra">共 {(integrationAssets ?? []).length} 个由本页归档的文件，实时来自临床资料表</span></div>
        <Button variant="link" size="sm" onClick={() => navigate('/management/assets')}>查看全部<ArrowRight size={13} /></Button>
      </div>
      <div className="card-body">
        {recentAssets.length ? <div className="table-wrap">
          <table className="data-table integration-recent-table">
            <thead><tr><th>资料</th><th>患者</th><th>来源</th><th>资料日期</th><th>大小</th><th /></tr></thead>
            <tbody>
              {recentAssets.map((asset) => {
                const patient = asset.patientId ? patientMap.get(asset.patientId) : undefined;
                return <RecentRow key={asset.id} asset={asset} patientName={patient?.name} onOpen={() => navigate(asset.patientId ? `/patients/${asset.patientId}?tab=assets` : '/assets?patientId=UNMATCHED')} />;
              })}
            </tbody>
          </table>
        </div> : <div className="integration-empty-recent"><Unplug size={22} /><div><strong>还没有第三方资料</strong><span>选择患者和设备文件后，扫描模型或分析报告会显示在这里。</span></div></div>}
      </div>
    </Card>

    <div className="integration-data-banner">
      <div className="integration-data-icon"><Database size={21} /></div>
      <div><strong>需要迁移患者、就诊或收费数据？</strong><span>使用原有批量导入，先识别 Excel / CSV、预览错误，再决定是否写入；不会与本次资料归档混用。</span></div>
      <Button icon={<FileSpreadsheet size={14} />} onClick={() => navigate('/management/data?import=1')}>前往业务数据导入</Button>
    </div>
    </>}

    <LocalImagingImportModal
      open={localImportOpen}
      provider={selectedId === 'FUSSEN' ? 'FUSSEN' : 'LOCAL_IMAGING'}
      onClose={() => setLocalImportOpen(false)}
    />
    <DeviceImportModal
      open={disinfectionImportOpen}
      devices={disinfectionDevices}
      onClose={() => setDisinfectionImportOpen(false)}
    />

    <ConfirmDialog
      open={clearSecretOpen}
      title="清除已保存的访问密钥？"
      confirmText="确认清除密钥"
      danger
      loading={savingConfig}
      onConfirm={clearSecret}
      onClose={() => !savingConfig && setClearSecretOpen(false)}
    >
      <p>将删除{provider.name}在本机保存的 AppSecret，接口地址、AppKey、机构编号和启用状态保持不变。后续联调需要重新填写密钥。</p>
    </ConfirmDialog>
  </div>;
}

function dateTimeLabel(value: string): string {
  return value ? value.slice(0, 16).replace('T', ' ') : '时间未记录';
}

function RecentRow({ asset, patientName, onOpen }: { asset: ClinicalAsset; patientName?: string; onOpen: () => void }) {
  return <tr>
    <td><div className="integration-file-name"><FileUp size={15} /><span><strong>{asset.title}</strong><small>{asset.fileName}</small></span></div></td>
    <td>{patientName ? <span className="integration-patient"><UserRound size={13} />{patientName}</span> : <Badge tone="orange">待关联</Badge>}</td>
    <td><span className="cell-secondary">{asset.source}</span></td>
    <td><span className="cell-secondary">{asset.examinedAt?.slice(0, 10) || '—'}</span></td>
    <td><span className="cell-secondary">{formatBytes(asset.size)}</span></td>
    <td><Button variant="link" size="sm" onClick={onOpen}>{patientName ? '患者资料' : '去匹配'}<ArrowRight size={13} /></Button></td>
  </tr>;
}
