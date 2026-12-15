import React, { useEffect, useState } from 'react';
import { Check, RotateCcw, SlidersHorizontal } from 'lucide-react';
import {
  DEFAULT_AI_PREFERENCES,
  type AiAssetCategory, type AiHomeMetric, type AiHomeShortcut, type AiPreferences,
  type AiPatientCreatedRange, type AiPatientGender,
} from '@/domain/aiAssistant';
import { getAiPreferences, saveAiPreferences } from '@/services/aiAssistantService';
import { recordAudit } from '@/services/audit';
import { nowIso } from '@/services/id';
import { Badge, Button, Card, Field } from '@/components/ui';
import { useToast } from '@/components/ui';

const METRICS: Array<{ key: AiHomeMetric; label: string }> = [
  { key: 'newPatients', label: '新建患者' }, { key: 'appointments', label: '预约' },
  { key: 'visits', label: '就诊' }, { key: 'records', label: '病历数' },
  { key: 'followUps', label: '计划回访' }, { key: 'income', label: '收费' },
];
const SHORTCUTS: Array<{ key: AiHomeShortcut; label: string }> = [
  { key: 'newAppointment', label: '新建预约' }, { key: 'newVisit', label: '新建就诊' },
  { key: 'newPatient', label: '新建患者' }, { key: 'newFollowUp', label: '新建随访' },
  { key: 'uploadAsset', label: '上传影像' }, { key: 'finance', label: '财务分析' },
];
const ASSET_CATEGORIES: Array<{ value: AiAssetCategory; label: string }> = [
  ['ALL', '全部分类'], ['PANORAMIC', '全景片'], ['CEPHALOGRAM', '头颅侧位片'], ['PERIAPICAL', '根尖片'],
  ['CBCT', 'CBCT'], ['INTRAORAL_CAMERA', '口内照'], ['SCAN', '扫描模型'], ['WHITENING', '美白对比'],
  ['ORTHODONTIC', '正畸资料'], ['LAB_WORK', '技加工资料'], ['OTHER', '其他'],
].map(([value, label]) => ({ value: value as AiAssetCategory, label: label as string }));

export function AiPreferenceSettings({ actorId }: { actorId: string }) {
  const { toast } = useToast();
  const [preferences, setPreferences] = useState<AiPreferences>(DEFAULT_AI_PREFERENCES);
  const [loaded, setLoaded] = useState(false);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let active = true;
    void getAiPreferences(actorId).then((saved) => { if (active) { setPreferences(saved); setLoaded(true); } });
    return () => { active = false; };
  }, [actorId]);

  const toggleMetric = (key: AiHomeMetric) => {
    setPreferences((current) => ({
      ...current,
      hiddenHomeMetrics: current.hiddenHomeMetrics.includes(key)
        ? current.hiddenHomeMetrics.filter((item) => item !== key)
        : [...current.hiddenHomeMetrics, key],
    }));
  };
  const toggleShortcut = (key: AiHomeShortcut) => {
    setPreferences((current) => ({
      ...current,
      homeShortcuts: current.homeShortcuts.includes(key)
        ? current.homeShortcuts.filter((item) => item !== key)
        : [...current.homeShortcuts, key],
    }));
  };
  const updatePatient = (patch: AiPreferences['defaultFilters']['patient']) => {
    setPreferences((current) => ({ ...current, defaultFilters: { ...current.defaultFilters, patient: { ...current.defaultFilters.patient, ...patch } } }));
  };

  const save = async (reset = false) => {
    setSaving(true);
    try {
      const next = reset ? { ...DEFAULT_AI_PREFERENCES, updatedAt: nowIso() } : { ...preferences, updatedAt: nowIso() };
      await saveAiPreferences(actorId, next);
      if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent('ai-preferences-updated', { detail: next }));
      await recordAudit({ actorId, action: 'UPDATE', entityType: 'AiPreferences', entityId: actorId, summary: reset ? '恢复个人 AI 工作台默认偏好' : '保存个人首页与列表默认筛选', metadata: { source: 'MANUAL_SETTINGS' } });
      setPreferences(next);
      toast(reset ? '已恢复个人默认工作台偏好' : '个人工作台偏好已保存');
    } catch (error) {
      toast(error instanceof Error ? error.message : '保存偏好失败', 'error');
    } finally { setSaving(false); }
  };

  return <Card className="ai-preference-card">
    <div className="card-header">
      <div><div className="card-title"><SlidersHorizontal size={16} />我的工作台与 AI 助手</div><span className="card-extra">按当前操作员保存，不影响其他账号；也可直接对 AI 助手说“隐藏收费卡片”或“把新建患者放到快捷入口”。</span></div>
      <Badge tone="green">个人偏好</Badge>
    </div>
    <div className="card-body">
      {!loaded ? <span className="text-gray">正在读取个人偏好…</span> : <>
        <Field label="首页显示的统计卡（取消勾选即隐藏）">
          <div className="ai-preference-grid">{METRICS.map((metric) => <label key={metric.key} className="ai-preference-check">
            <input type="checkbox" checked={!preferences.hiddenHomeMetrics.includes(metric.key)} onChange={() => toggleMetric(metric.key)} />{metric.label}
          </label>)}</div>
        </Field>
        <Field label="首页快捷入口">
          <div className="ai-preference-grid">{SHORTCUTS.map((shortcut) => <label key={shortcut.key} className="ai-preference-check">
            <input type="checkbox" checked={preferences.homeShortcuts.includes(shortcut.key)} onChange={() => toggleShortcut(shortcut.key)} />{shortcut.label}
          </label>)}</div>
        </Field>
        <div className="form-grid">
          <Field label="患者列表默认性别">
            <select className="select" value={preferences.defaultFilters.patient.gender ?? 'ALL'} onChange={(event) => updatePatient({ gender: event.target.value as AiPatientGender })}>
              <option value="ALL">全部</option><option value="MALE">男</option><option value="FEMALE">女</option><option value="UNKNOWN">未记录</option>
            </select>
          </Field>
          <Field label="患者列表默认建档时间">
            <select className="select" value={preferences.defaultFilters.patient.createdRange ?? 'ALL'} onChange={(event) => updatePatient({ createdRange: event.target.value as AiPatientCreatedRange })}>
              <option value="ALL">全部时间</option><option value="TODAY">今天新建</option><option value="7">近 7 天</option><option value="30">近 30 天</option>
            </select>
          </Field>
          <Field label="影像列表默认分类">
            <select className="select" value={preferences.defaultFilters.assets.category ?? 'ALL'} onChange={(event) => setPreferences((current) => ({ ...current, defaultFilters: { ...current.defaultFilters, assets: { ...current.defaultFilters.assets, category: event.target.value as AiAssetCategory } } }))}>
              {ASSET_CATEGORIES.map((category) => <option key={category.value} value={category.value}>{category.label}</option>)}
            </select>
          </Field>
        </div>
        <label className="ai-preference-check ai-preference-arrears">
          <input type="checkbox" checked={!!preferences.defaultFilters.patient.arrears} onChange={(event) => updatePatient({ arrears: event.target.checked || undefined })} />
          进入患者列表时默认只看有欠费余额的患者
        </label>
        <div className="ai-composer-actions">
          <Button variant="primary" icon={<Check size={14} />} loading={saving} onClick={() => void save()}>保存个人偏好</Button>
          <Button icon={<RotateCcw size={14} />} disabled={saving} onClick={() => void save(true)}>恢复默认</Button>
          <span className="card-extra">带搜索、日期或欠费条件进入列表时，以页面条件为准。</span>
        </div>
      </>}
    </div>
  </Card>;
}
