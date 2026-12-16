import React, { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  CheckCircle2, Code2, History, KeyRound, Paintbrush, Play, RotateCcw, ShieldCheck,
  Sparkles, Trash2, WandSparkles,
} from 'lucide-react';
import { useSession } from '@/services/session';
import { useAiThemePreview } from '@/services/aiThemeRuntime';
import {
  getAiThemeOverview, saveAiProviderSettings, testAiProviderConnection, generateAiTheme,
  publishAiTheme, rollbackAiTheme, resetAiTheme, type AiThemeOverview,
} from '@/services/aiThemeService';
import {
  AI_THEME_KEYS, AI_THEME_PRESETS, AI_THEME_TOKEN_LABELS, DEFAULT_AI_THEME,
  parseAiTheme, themeToCssVars, validateThemeReadability, type AiTheme, type AiDensity,
} from '@/domain/aiTheme';
import { formatDate } from '@/services/id';
import { Badge, Button, Card, ConfirmDialog, Field, Notice, PageHeader, useToast } from '@/components/ui';
import { AiPreferenceSettings } from '@/components/AiPreferenceSettings';

const SOURCE_LABELS = { AI: 'AI 生成', MANUAL: '手动调整', PRESET: '预设 / 恢复', ROLLBACK: '历史回滚' } as const;
const DENSITY_LABELS: Record<AiDensity, string> = { COMPACT: '紧凑', COMFORTABLE: '标准', SPACIOUS: '宽松' };
const STYLE_IDEAS = ['清爽青绿，适合长时间门诊', '温暖米白与墨绿，减少冷色疲劳', '高对比、信息密集，适合收费工作台'];

export function AiSettingsPage() {
  const navigate = useNavigate();
  const { currentUser, can } = useSession();
  const isAdmin = can('action.aiAdmin');
  const { toast } = useToast();
  const { previewTheme, setPreviewTheme } = useAiThemePreview();
  const overview = useLiveQuery<AiThemeOverview | null>(async () => {
    if (!isAdmin || !currentUser) return null;
    return getAiThemeOverview(currentUser.id);
  }, [isAdmin, currentUser?.id]);
  const [draft, setDraft] = useState<AiTheme>(DEFAULT_AI_THEME);
  const [prompt, setPrompt] = useState('');
  const [draftSource, setDraftSource] = useState<'AI' | 'MANUAL' | 'PRESET'>('MANUAL');
  const [endpoint, setEndpoint] = useState('https://api.deepseek.com/v1');
  const [model, setModel] = useState('deepseek-chat');
  const [apiKey, setApiKey] = useState('');
  const [providerInitialized, setProviderInitialized] = useState(false);
  const [syncedRevision, setSyncedRevision] = useState<number>();
  const [busy, setBusy] = useState<'save-provider' | 'test' | 'generate' | 'publish' | 'reset' | 'rollback' | null>(null);
  const [clearKeyOpen, setClearKeyOpen] = useState(false);
  const [resetOpen, setResetOpen] = useState(false);
  const [rollbackId, setRollbackId] = useState<string>();

  useEffect(() => {
    if (!overview) return;
    // 保存模型参数也会更新 meta；仅主题版本变化时替换草稿，避免覆盖未发布调整。
    if (syncedRevision !== overview.revision) {
      setDraft(overview.active);
      setSyncedRevision(overview.revision);
    }
    if (!providerInitialized) {
      setEndpoint(overview.provider.endpoint);
      setModel(overview.provider.model);
      setProviderInitialized(true);
    }
  }, [overview, providerInitialized, syncedRevision]);

  useEffect(() => {
    if (!isAdmin) setPreviewTheme(null);
  }, [isAdmin, setPreviewTheme]);

  const validation = useMemo(() => parseAiTheme(draft), [draft]);
  const readabilityErrors = useMemo(() => validateThemeReadability(draft), [draft]);
  const canPublish = validation.ok && readabilityErrors.length === 0 && !busy;
  const hasApiKey = overview?.provider.hasApiKey ?? false;

  if (!currentUser) {
    return <div className="management-page"><Notice tone="blue">正在读取当前操作员与权限…</Notice></div>;
  }
  if (!isAdmin) {
    return <div className="management-page ai-access-denied">
      <PageHeader title="AI 工作台偏好" description="管理本人的首页卡片、快捷入口和列表默认筛选。" />
      <Notice tone="orange"><ShieldCheck size={16} />模型密钥、AI 生成主题和全站样式仅对管理员开放；你仍可使用已接入的 AI 助手，并管理本人的工作台偏好。</Notice>
      <AiPreferenceSettings actorId={currentUser.id} />
    </div>;
  }

  const updateDraft = (next: AiTheme, source: 'AI' | 'MANUAL' | 'PRESET' = 'MANUAL') => {
    setDraft(next);
    setDraftSource(source);
    if (previewTheme) setPreviewTheme(next);
  };

  const saveProvider = async (): Promise<void> => {
    await saveAiProviderSettings(currentUser.id, { endpoint, model, apiKey });
    setApiKey('');
  };

  const handleSaveProvider = async () => {
    setBusy('save-provider');
    try {
      await saveProvider();
      toast('AI 接口配置已保存；尚未验证连通性');
    } catch (error) {
      toast(error instanceof Error ? error.message : '保存配置失败', 'error');
    } finally { setBusy(null); }
  };

  const handleTest = async () => {
    setBusy('test');
    try {
      await saveProvider();
      await testAiProviderConnection(currentUser.id);
      toast('连接测试成功，AI 服务已正常响应');
    } catch (error) {
      toast(error instanceof Error ? error.message : '连接测试失败', 'error', 7000);
    } finally { setBusy(null); }
  };

  const handleGenerate = async () => {
    if (!prompt.trim()) { toast('请先描述希望调整的工作台风格', 'error'); return; }
    setBusy('generate');
    try {
      await saveProvider();
      const theme = await generateAiTheme(currentUser.id, prompt);
      updateDraft(theme, 'AI');
      toast('AI 候选主题已生成，请检查对比度并预览；尚未发布');
    } catch (error) {
      toast(error instanceof Error ? error.message : '生成主题失败', 'error', 8000);
    } finally { setBusy(null); }
  };

  const handlePublish = async () => {
    if (!canPublish) return;
    setBusy('publish');
    try {
      await publishAiTheme(currentUser.id, draft, draftSource);
      setPreviewTheme(null);
      toast('主题已发布并对本机所有操作员生效，可在历史版本中回滚');
    } catch (error) {
      toast(error instanceof Error ? error.message : '发布失败', 'error');
    } finally { setBusy(null); }
  };

  const handleReset = async () => {
    setBusy('reset');
    try {
      await resetAiTheme(currentUser.id);
      setDraft(DEFAULT_AI_THEME);
      setPreviewTheme(null);
      setResetOpen(false);
      toast('已恢复默认主题，原主题保留在历史版本中');
    } catch (error) {
      toast(error instanceof Error ? error.message : '恢复失败', 'error');
    } finally { setBusy(null); }
  };

  const handleRollback = async () => {
    if (!rollbackId) return;
    setBusy('rollback');
    try {
      await rollbackAiTheme(currentUser.id, rollbackId);
      setPreviewTheme(null);
      setRollbackId(undefined);
      toast('已恢复所选历史主题');
    } catch (error) {
      toast(error instanceof Error ? error.message : '回滚失败', 'error');
    } finally { setBusy(null); }
  };

  const clearKey = async () => {
    setBusy('save-provider');
    try {
      await saveAiProviderSettings(currentUser.id, { endpoint, model, clearApiKey: true });
      setApiKey('');
      setClearKeyOpen(false);
      toast('已清除本机保存的 AI API Key');
    } catch (error) {
      toast(error instanceof Error ? error.message : '清除密钥失败', 'error');
    } finally { setBusy(null); }
  };

  const previewStyle = themeToCssVars(draft).vars as React.CSSProperties;

  return <div className="management-page ai-settings-page">
    <PageHeader
      title="AI 配置"
      description="管理 AI 模型接入、全局工作台助手、个人首页与筛选偏好。主题仍由管理员审核、预览并发布后生效。"
      actions={<div className="page-header-actions">
        <Button icon={<Paintbrush size={14} />} onClick={() => navigate('/today')}>查看工作台</Button>
        <Button variant="primary" icon={<CheckCircle2 size={14} />} loading={busy === 'publish'} disabled={!canPublish} onClick={() => void handlePublish()}>发布主题</Button>
      </div>}
    />

    <Notice tone="blue">
      <ShieldCheck size={15} />模型密钥、全站主题和发布属于最高管理员权限。所有操作员均可使用已接入的 AI 助手并管理本人偏好；AI 不能直接修改收费、病历、源代码或任意数据表，业务写入必须由本人确认并记录审计。
    </Notice>

    <AiPreferenceSettings actorId={currentUser.id} />

    <div className="ai-settings-layout">
      <div className="ai-settings-main">
        <Card className="ai-composer-card">
          <div className="card-header">
            <div><div className="card-title"><WandSparkles size={16} />用一句话调整风格</div><span className="card-extra">不主动读取患者、病历或财务数据；请勿在风格描述中输入这些信息</span></div>
            <Badge tone="purple">AI 草稿</Badge>
          </div>
          <div className="card-body">
            <textarea
              className="textarea ai-prompt-input"
              value={prompt}
              maxLength={1000}
              onChange={(event) => setPrompt(event.target.value)}
              placeholder="例如：希望工作台更温暖、专业，使用墨绿主色和米白背景，保持清晰的信息层级，适合长时间使用。"
            />
            <div className="ai-style-ideas">
              {STYLE_IDEAS.map((idea) => <button key={idea} type="button" onClick={() => setPrompt(idea)}>{idea}</button>)}
            </div>
            <div className="ai-composer-actions">
              <Button variant="primary" icon={<Sparkles size={14} />} loading={busy === 'generate'} disabled={!!busy} onClick={() => void handleGenerate()}>生成候选主题</Button>
              <Button icon={<Play size={14} />} disabled={!!busy} onClick={() => previewTheme ? setPreviewTheme(null) : setPreviewTheme(draft)}>
                {previewTheme ? '退出临时全站预览' : '临时全站预览'}
              </Button>
              {previewTheme && <span className="ai-preview-state"><span />正在预览，尚未发布</span>}
              <span className="ai-prompt-count">{prompt.length}/1000</span>
            </div>
          </div>
        </Card>

        <Card className="ai-appearance-card">
          <div className="card-header">
            <div><div className="card-title"><Paintbrush size={16} />主题令牌与手动微调</div><span className="card-extra">所有修改先进入草稿；原生颜色选择器只能产生合法六位颜色</span></div>
            <Button variant="link" size="sm" icon={<RotateCcw size={13} />} onClick={() => setResetOpen(true)}>恢复默认</Button>
          </div>
          <div className="card-body">
            <div className="ai-preset-row">
              {AI_THEME_PRESETS.map((preset) => <button
                key={preset.id}
                type="button"
                className="ai-preset-card"
                onClick={() => updateDraft({ ...preset.theme, name: `${preset.theme.name}（调整）` }, 'PRESET')}
              >
                <span className="ai-preset-colors">{[preset.theme.colors.brand, preset.theme.colors.nav, preset.theme.colors.background, preset.theme.colors.surface].map((color) => <i key={color} style={{ background: color }} />)}</span>
                <strong>{preset.theme.name}</strong>
                <small>{preset.description}</small>
              </button>)}
            </div>

            <div className="form-grid ai-theme-basic">
              <Field label="主题名称" required>
                <input className="input" value={draft.name} maxLength={30} onChange={(event) => updateDraft({ ...draft, name: event.target.value })} />
              </Field>
              <Field label={`圆角：${draft.radius}px`}>
                <input type="range" min={0} max={16} step={1} value={draft.radius} onChange={(event) => updateDraft({ ...draft, radius: Number(event.target.value) })} />
              </Field>
              <Field label="信息密度">
                <select className="select" value={draft.density} onChange={(event) => updateDraft({ ...draft, density: event.target.value as AiDensity })}>
                  {(Object.keys(DENSITY_LABELS) as AiDensity[]).map((density) => <option key={density} value={density}>{DENSITY_LABELS[density]}</option>)}
                </select>
              </Field>
            </div>

            <div className="ai-color-grid">
              {AI_THEME_KEYS.map((key) => <label key={key} className="ai-color-field">
                <span>{AI_THEME_TOKEN_LABELS[key]}</span>
                <span className="ai-color-control"><input
                  type="color"
                  value={draft.colors[key]}
                  aria-label={AI_THEME_TOKEN_LABELS[key]}
                  onChange={(event) => updateDraft({ ...draft, colors: { ...draft.colors, [key]: event.target.value.toUpperCase() } })}
                /><code>{draft.colors[key]}</code></span>
              </label>)}
            </div>

            {(readabilityErrors.length > 0 || !validation.ok) && <Notice tone="red" className="ai-validation">
              {Array.from(new Set([...validation.errors, ...readabilityErrors])).slice(0, 5).map((error) => <div key={error}>{error}</div>)}
            </Notice>}
          </div>
        </Card>

        <Card className="ai-preview-card">
          <div className="card-header">
            <div><div className="card-title"><EyeIcon />工作台样式预览</div><span className="card-extra">仅预览统计卡、导航、按钮和表格的视觉令牌，不加载真实患者数据</span></div>
            <Badge tone={readabilityErrors.length ? 'red' : 'green'}>{readabilityErrors.length ? '需调整对比度' : '可读性校验通过'}</Badge>
          </div>
          <div className="card-body">
            <div className="ai-theme-preview-scope" data-ai-density={draft.density} style={previewStyle}>
              <aside className="ai-preview-nav">
                <strong>CLINIC OS</strong>
                <span className="active">工作台</span><span>预约</span><span>患者</span><span>收费</span>
              </aside>
              <div className="ai-preview-content">
                <div className="ai-preview-heading"><div><strong>今日工作台</strong><small>2026-12-14 · 仅样式示例</small></div><button type="button">新建预约</button></div>
                <div className="ai-preview-metrics">
                  {[['今日预约', '18', '较昨日 +2'], ['已到院', '12', '就诊中 3'], ['待收费', '4', '合计 ¥1,280'], ['今日收费', '8,640.00', '已核对流水']].map(([label, value, hint], index) => <div key={label} className={index === 2 ? 'warning' : ''}>
                    <span>{label}</span><strong>{value}</strong><small>{hint}</small>
                  </div>)}
                </div>
                <div className="ai-preview-table">
                  <div className="ai-preview-table-head"><strong>最近就诊</strong><span>查看全部</span></div>
                  {[['张**', '复诊 · 牙周检查', '已收费'], ['李**', '初诊 · 方案沟通', '待收费'], ['王**', '牙体治疗', '病历已完成']].map((row) => <div key={row[0]}><strong>{row[0]}</strong><span>{row[1]}</span><em>{row[2]}</em></div>)}
                </div>
              </div>
            </div>
          </div>
        </Card>
      </div>

      <aside className="ai-settings-side">
        <Card>
          <div className="card-header"><div className="card-title"><KeyRound size={15} />模型接口</div></div>
          <div className="card-body ai-provider-form">
            <Field label="服务地址" hint="可填写 /v1 根地址或完整 /chat/completions；远程必须 HTTPS，仅本机允许 HTTP。">
              <input className="input" value={endpoint} disabled={!!busy} onChange={(event) => setEndpoint(event.target.value)} autoComplete="off" />
            </Field>
            <Field label="模型名称">
              <input className="input" value={model} disabled={!!busy} onChange={(event) => setModel(event.target.value)} placeholder="如 deepseek-chat" autoComplete="off" />
            </Field>
            <Field label="API Key" hint={hasApiKey ? '已保存密钥；留空保存表示继续使用。' : '保存在本机数据库；不要写入提示词或主题名称。'}>
              <input type="password" className="input" value={apiKey} disabled={!!busy} onChange={(event) => setApiKey(event.target.value)} placeholder={hasApiKey ? '已保存，留空保持不变' : 'sk-...'} autoComplete="new-password" />
            </Field>
            <Button variant="secondary" icon={<KeyRound size={14} />} loading={busy === 'save-provider'} disabled={!!busy} onClick={() => void handleSaveProvider()}>保存接口配置</Button>
            <Button variant="primary" icon={<Sparkles size={14} />} loading={busy === 'test'} disabled={!!busy} onClick={() => void handleTest()}>保存并测试连接</Button>
            {hasApiKey && <Button variant="link" className="ai-clear-key" icon={<Trash2 size={13} />} disabled={!!busy} onClick={() => setClearKeyOpen(true)}>清除已保存密钥</Button>}
            <div className="ai-provider-note">浏览器直连可能受 CORS、网络与额度限制；“测试连接”只有收到模型有效响应才算成功。API Key 明文保存在本机数据库，完整备份也会包含它，请加密导出并妥善保管。</div>
          </div>
        </Card>

        <Card className="ai-governance-card">
          <div className="card-header"><div className="card-title"><ShieldCheck size={15} />开发与运行规范</div></div>
          <div className="card-body">
            <ol>
              <li><span>01</span><div><strong>类型与白名单</strong><small>未知字段、任意 CSS、URL、脚本和 HTML 一律拒绝。</small></div></li>
              <li><span>02</span><div><strong>服务层最高权限校验</strong><small>隐藏菜单不是权限边界，每次读取、生成和发布都重新校验管理员。</small></div></li>
              <li><span>03</span><div><strong>先预览后发布</strong><small>校验文字对比度与主色辨识度，保留版本并支持回滚。</small></div></li>
              <li><span>04</span><div><strong>不触碰业务数据</strong><small>不修改患者、病历、收费、统计口径与既有导航；密钥不进入审计。</small></div></li>
              <li><span>05</span><div><strong>变更必须可验证</strong><small>按领域模型、服务、页面、样式分层，并通过单元测试、类型检查和构建。</small></div></li>
            </ol>
          </div>
        </Card>

        <Card className="ai-history-card">
          <div className="card-header"><div className="card-title"><History size={15} />历史版本</div><span className="card-extra">保留最近 10 版</span></div>
          <div className="card-body flush">
            {(overview?.history.length ?? 0) === 0 ? <div className="ai-history-empty">发布或恢复后，可在这里回滚。</div> : <div className="ai-history-list">
              {overview!.history.map((item) => <div key={item.id}>
                <span className="ai-history-dot" style={{ background: item.theme.colors.brand }} />
                <div><strong>{item.theme.name}</strong><small>{SOURCE_LABELS[item.source]} · {formatDate(item.publishedAt, true)}</small></div>
                <Button variant="link" size="sm" disabled={!!busy} onClick={() => setRollbackId(item.id)}>回滚</Button>
              </div>)}
            </div>}
          </div>
        </Card>
      </aside>
    </div>

    <ConfirmDialog open={clearKeyOpen} title="清除已保存的 API Key？" confirmText="确认清除" danger loading={busy === 'save-provider'} onConfirm={() => void clearKey()} onClose={() => !busy && setClearKeyOpen(false)}>
      <p>清除后 AI 生成和连接测试需要重新填写密钥。接口地址与模型名称保持不变。</p>
    </ConfirmDialog>
    <ConfirmDialog open={resetOpen} title="恢复默认工作台主题？" confirmText="恢复默认" loading={busy === 'reset'} onConfirm={() => void handleReset()} onClose={() => !busy && setResetOpen(false)}>
      <p>默认青绿主题会立即发布，当前主题自动进入历史版本，可随时回滚。</p>
    </ConfirmDialog>
    <ConfirmDialog open={!!rollbackId} title="回滚到所选历史主题？" confirmText="确认回滚" loading={busy === 'rollback'} onConfirm={() => void handleRollback()} onClose={() => !busy && setRollbackId(undefined)}>
      <p>回滚会生成一条新的发布记录，并保留当前主题，不会删除任何业务数据。</p>
    </ConfirmDialog>
  </div>;
}

function EyeIcon() {
  return <Code2 size={15} />;
}
