import { useMemo, useState, type ReactNode } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { useLiveQuery } from 'dexie-react-hooks';
import dayjs from 'dayjs';
import {
  ArrowRight, CalendarCheck, Check, Circle, Clock3, ExternalLink, Globe2, Info, Megaphone,
  ListChecks, MapPin, MessageSquareText, Plus, Search, Settings2, Store, UserPlus,
  UsersRound, WalletCards,
} from 'lucide-react';
import { db } from '@/data/db';
import type { OnlinePlatform, OnlineWorkItem, OnlineWorkKind } from '@/domain/types';
import { useSession } from '@/services/session';
import { formatMoneyFen } from '@/services/financeService';
import { todayLocal } from '@/services/id';
import {
  buildOnlineOperationsEffect, ONLINE_PLATFORMS, saveOnlineProfile, saveOnlineWork,
  setOnlineWorkStatus,
} from '@/services/onlineOperationsService';
import { Badge, Button, Card, EmptyState, Field, Modal, Notice, PageHeader, useToast } from '@/components/ui';
import { DateTimePicker } from '@/components/DateTimePicker';

type RangePreset = 'month' | '30' | '90' | 'year' | 'custom';
type WorkFilter = 'OPEN' | 'DONE' | 'ALL';

const PLATFORM_PATH: Record<OnlinePlatform, string> = {
  DOUYIN: '/online-ops/douyin',
  MEITUAN: '/online-ops/meituan',
  AMAP: '/online-ops/amap',
};

const PLATFORM_TONE: Record<OnlinePlatform, string> = {
  DOUYIN: 'douyin', MEITUAN: 'meituan', AMAP: 'amap',
};

function validDate(value: string) {
  return /^\d{4}-\d{2}-\d{2}$/.test(value) && dayjs(value).isValid() && dayjs(value).format('YYYY-MM-DD') === value;
}

function platformFromPath(pathname: string): OnlinePlatform | undefined {
  if (pathname.endsWith('/douyin')) return 'DOUYIN';
  if (pathname.endsWith('/meituan')) return 'MEITUAN';
  if (pathname.endsWith('/amap')) return 'AMAP';
  return undefined;
}

function PlatformMark({ platform, size = 'md' }: { platform: OnlinePlatform; size?: 'md' | 'lg' }) {
  const label = platform === 'DOUYIN' ? '抖' : platform === 'MEITUAN' ? '美' : '高';
  return <span className={`online-platform-mark tone-${PLATFORM_TONE[platform]} size-${size}`} aria-hidden="true">{label}</span>;
}

function Metric({ label, value, unit, hint, icon }: { label: string; value: string | number; unit?: string; hint?: string; icon: ReactNode }) {
  return <div className="online-metric">
    <span className="online-metric-icon">{icon}</span>
    <div className="online-metric-body">
      <span className="online-metric-label">{label}</span>
      <strong>{value}{unit && <small>{unit}</small>}</strong>
      {hint && <em>{hint}</em>}
    </div>
  </div>;
}

export default function OnlineOperationsPage() {
  const location = useLocation();
  const navigate = useNavigate();
  const activePlatform = platformFromPath(location.pathname);
  const { currentUser } = useSession();
  const { toast } = useToast();

  const patients = useLiveQuery(() => db.patients.toArray(), [], []) ?? [];
  const encounters = useLiveQuery(() => db.encounters.toArray(), [], []) ?? [];
  const transactions = useLiveQuery(() => db.financeTransactions.toArray(), [], []) ?? [];
  const receivables = useLiveQuery(() => db.receivables.toArray(), [], []) ?? [];
  const profiles = useLiveQuery(() => db.onlinePlatformProfiles.toArray(), [], []) ?? [];
  const workItems = useLiveQuery(() => db.onlineWorkItems.toArray(), [], []) ?? [];

  const [preset, setPreset] = useState<RangePreset>('month');
  const [from, setFrom] = useState(dayjs().startOf('month').format('YYYY-MM-DD'));
  const [to, setTo] = useState(todayLocal());
  const [keyword, setKeyword] = useState('');
  const [workFilter, setWorkFilter] = useState<WorkFilter>('OPEN');
  const [profileOpen, setProfileOpen] = useState(false);
  const [workOpen, setWorkOpen] = useState(false);
  const [editingWork, setEditingWork] = useState<OnlineWorkItem | null>(null);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState('');
  const [profileForm, setProfileForm] = useState({ storeUrl: '', merchantUrl: '', accountName: '', note: '' });
  const [workForm, setWorkForm] = useState<{ kind: OnlineWorkKind; title: string; dueDate: string; detail: string }>({
    kind: 'TODO', title: '', dueDate: '', detail: '',
  });

  const rangeValid = validDate(from) && validDate(to) && from <= to;
  const effect = useMemo(() => buildOnlineOperationsEffect(
    { patients, encounters, transactions, receivables },
    rangeValid ? from : '0000-01-01',
    rangeValid ? to : '0000-01-01',
  ), [patients, encounters, transactions, receivables, from, to, rangeValid]);

  const profile = profiles.find((item) => item.platform === activePlatform && !item.deletedAt);
  const platformMeta = ONLINE_PLATFORMS.find((item) => item.id === activePlatform);
  const pendingCount = (platform?: OnlinePlatform) => workItems.filter((item) => !item.deletedAt && item.status === 'OPEN' && (!platform || item.platform === platform)).length;
  const platformWork = workItems
    .filter((item) => !item.deletedAt && (!activePlatform || item.platform === activePlatform))
    .filter((item) => workFilter === 'ALL' || item.status === workFilter)
    .sort((a, b) => {
      if (a.status !== b.status) return a.status === 'OPEN' ? -1 : 1;
      if (a.dueDate && b.dueDate && a.dueDate !== b.dueDate) return a.dueDate.localeCompare(b.dueDate);
      if (a.dueDate && !b.dueDate) return -1;
      if (!a.dueDate && b.dueDate) return 1;
      return b.createdAt.localeCompare(a.createdAt);
    });
  const visiblePatients = (activePlatform ? effect.rows[activePlatform].patientRows : [])
    .filter((patient) => {
      const query = keyword.trim().toLowerCase();
      return !query || [patient.name, patient.chartNo, patient.phone, patient.sourceChannel].some((value) => value?.toLowerCase().includes(query));
    });

  const changePreset = (next: Exclude<RangePreset, 'custom'>) => {
    const end = dayjs();
    const start = next === 'month'
      ? end.startOf('month')
      : next === 'year'
        ? end.subtract(1, 'year')
        : end.subtract(Number(next) - 1, 'day');
    setPreset(next);
    setFrom(start.format('YYYY-MM-DD'));
    setTo(end.format('YYYY-MM-DD'));
  };

  const openProfile = () => {
    if (!activePlatform) return;
    setProfileForm({
      storeUrl: profile?.storeUrl ?? '', merchantUrl: profile?.merchantUrl ?? '',
      accountName: profile?.accountName ?? '', note: profile?.note ?? '',
    });
    setFormError('');
    setProfileOpen(true);
  };

  const saveProfile = async () => {
    if (!activePlatform || !currentUser) return;
    setSaving(true); setFormError('');
    try {
      await saveOnlineProfile(activePlatform, profileForm, currentUser.id);
      toast('线上门店配置已保存');
      setProfileOpen(false);
    } catch (error) {
      setFormError(error instanceof Error ? error.message : '保存失败');
    } finally { setSaving(false); }
  };

  const openWork = (item?: OnlineWorkItem) => {
    if (!activePlatform) return;
    setEditingWork(item ?? null);
    setWorkForm(item ? {
      kind: item.kind, title: item.title, dueDate: item.dueDate ?? '', detail: item.detail ?? '',
    } : { kind: 'TODO', title: '', dueDate: '', detail: '' });
    setFormError('');
    setWorkOpen(true);
  };

  const saveWork = async () => {
    if (!activePlatform || !currentUser) return;
    setSaving(true); setFormError('');
    try {
      await saveOnlineWork({ id: editingWork?.id, platform: activePlatform, ...workForm }, currentUser.id);
      toast(editingWork ? '跟进事项已更新' : '已添加跟进事项');
      setWorkOpen(false);
    } catch (error) {
      setFormError(error instanceof Error ? error.message : '保存失败');
    } finally { setSaving(false); }
  };

  const toggleWork = async (item: OnlineWorkItem) => {
    if (!currentUser) return;
    try {
      await setOnlineWorkStatus(item.id, item.status === 'DONE' ? 'OPEN' : 'DONE', currentUser.id);
      toast(item.status === 'DONE' ? '已重新打开' : '已完成跟进');
    } catch (error) {
      toast(error instanceof Error ? error.message : '状态更新失败', 'error');
    }
  };

  const openExternal = (url?: string) => {
    if (url) window.open(url, '_blank', 'noopener,noreferrer');
  };

  const dateToolbar = <Card className="online-date-card">
    <div className="online-date-toolbar">
      <div className="online-periods" aria-label="统计区间">
        {([['month', '本月'], ['30', '近30天'], ['90', '近90天'], ['year', '近1年']] as const).map(([id, label]) => (
          <button key={id} type="button" className={preset === id ? 'active' : ''} onClick={() => changePreset(id)}>{label}</button>
        ))}
      </div>
      <div className="online-date-range">
        <DateTimePicker trigger="input" className="input input-sm" aria-label="线上运营开始日期" value={from} max={to || undefined} onChange={(next) => { setFrom(next); setPreset('custom'); }} />
        <span>至</span>
        <DateTimePicker trigger="input" className="input input-sm" aria-label="线上运营结束日期" value={to} min={from || undefined} max={todayLocal()} onChange={(next) => { setTo(next); setPreset('custom'); }} />
      </div>
      <span className="online-date-note">按业务发生日期统计，不受跟进事项完成状态影响</span>
    </div>
    {!rangeValid && <Notice tone="orange">请检查日期区间：需为有效日期，且开始日期不能晚于结束日期。</Notice>}
  </Card>;

  return <div className="page online-ops-page">
    <PageHeader
      title={activePlatform ? `${platformMeta?.label}运营` : '线上运营'}
      description={activePlatform
        ? `${platformMeta?.description} 患者归因以档案“来源渠道”为准。`
        : '统一维护抖音、美团 / 大众点评、高德地图的门店入口与运营跟进，并核对各渠道真实患者到院、收款及可识别推广支出。'}
      actions={activePlatform ? <>
        <Button icon={<Settings2 size={15} />} onClick={openProfile}>门店配置</Button>
        <Button variant="primary" icon={<Plus size={15} />} onClick={() => openWork()}>登记跟进</Button>
      </> : <Button variant="primary" icon={<ListChecks size={15} />} onClick={() => navigate('/online-ops/douyin')}>处理平台事项</Button>}
    />

    <div className="online-platform-switch" aria-label="线上平台页面">
      <button type="button" className={!activePlatform ? 'active' : ''} onClick={() => navigate('/online-ops')}><Globe2 size={15} />全部平台</button>
      {ONLINE_PLATFORMS.map((platform) => <button key={platform.id} type="button" className={activePlatform === platform.id ? `active tone-${PLATFORM_TONE[platform.id]}` : ''} onClick={() => navigate(PLATFORM_PATH[platform.id])}>
        <PlatformMark platform={platform.id} />{platform.label}
        {pendingCount(platform.id) > 0 && <em>{pendingCount(platform.id)}</em>}
      </button>)}
    </div>

    <Notice tone="blue" icon={<Info size={16} />} className="online-api-notice">
      <strong>平台官方经营数据尚未接入。</strong>
      当前不展示或虚构曝光量、访问量、评分、团购销量及平台评价原文；这些数据请进入对应商家后台查看。本页统计来自本工作台的患者档案、就诊、收退款和运营支出。
    </Notice>

    {dateToolbar}

    {!activePlatform && <>
      <section className="online-platform-grid" aria-label="线上平台">
        {ONLINE_PLATFORMS.map((platform) => {
          const row = effect.rows[platform.id];
          const savedProfile = profiles.find((item) => item.platform === platform.id && !item.deletedAt);
          const merchantUrl = savedProfile?.merchantUrl || platform.merchantUrl;
          return <Card key={platform.id} className={`online-platform-card tone-${PLATFORM_TONE[platform.id]}`}>
            <div className="online-platform-head">
              <PlatformMark platform={platform.id} size="lg" />
              <div>
                <h2>{platform.label}</h2>
                <span>{savedProfile?.accountName || platform.merchantName}</span>
              </div>
              <Badge tone={pendingCount(platform.id) ? 'orange' : 'green'} dot>{pendingCount(platform.id) ? `${pendingCount(platform.id)} 项待办` : '暂无待办'}</Badge>
            </div>
            <div className="online-platform-metrics">
              <div><span>新建档</span><strong>{row.newPatients}<small>人</small></strong></div>
              <div><span>到院</span><strong>{row.visitCount}<small>人次</small></strong></div>
              <div><span>净实收</span><strong>{formatMoneyFen(row.receivedFen)}<small>元</small></strong></div>
              <div><span>可识别推广费</span><strong>{formatMoneyFen(row.promotionFen)}<small>元</small></strong></div>
            </div>
            <div className="online-platform-footer">
              <button type="button" className="online-text-button" onClick={() => navigate(PLATFORM_PATH[platform.id])}>进入平台运营 <ArrowRight size={14} /></button>
              <button type="button" className="online-external-button" onClick={() => openExternal(merchantUrl)}><ExternalLink size={14} />{platform.merchantName}</button>
            </div>
          </Card>;
        })}
      </section>

      <div className="online-overview-grid">
        <Card className="online-summary-card">
          <div className="online-card-heading"><div><h3>渠道效果汇总</h3><p>不同平台是不同患者来源，可合计；同一患者仅按当前档案来源归属一个平台。</p></div></div>
          <div className="table-wrap">
            <table className="table online-summary-table">
              <thead><tr><th>平台</th><th>新建档</th><th>到院人次 / 人数</th><th>付款人数</th><th>净实收（元）</th><th>推广支出（元）</th><th></th></tr></thead>
              <tbody>
                {ONLINE_PLATFORMS.map((platform) => {
                  const row = effect.rows[platform.id];
                  return <tr key={platform.id}>
                    <td><button type="button" className="online-platform-name" onClick={() => navigate(PLATFORM_PATH[platform.id])}><PlatformMark platform={platform.id} />{platform.label}</button></td>
                    <td>{row.newPatients}</td><td>{row.visitCount} / {row.visitPatients}</td><td>{row.payingPatients}</td>
                    <td className="online-money">{formatMoneyFen(row.receivedFen)}</td><td className="online-money">{formatMoneyFen(row.promotionFen)}</td>
                    <td><Button variant="link" size="sm" onClick={() => navigate(PLATFORM_PATH[platform.id])}>详情</Button></td>
                  </tr>;
                })}
              </tbody>
              <tfoot><tr><td>已识别渠道合计</td><td>{effect.totals.newPatients}</td><td>{effect.totals.visitCount} / {effect.totals.visitPatients}</td><td>{effect.totals.payingPatients}</td><td className="online-money">{formatMoneyFen(effect.totals.receivedFen)}</td><td className="online-money">{formatMoneyFen(effect.totals.promotionFen)}</td><td /></tr></tfoot>
            </table>
          </div>
          <div className="online-unattributed">另有 <strong>{formatMoneyFen(effect.unattributedPromotionFen)} 元</strong>市场推广支出未注明唯一平台，未强行分摊。可在运营支出的摘要或对方名称中补充“抖音 / 美团 / 高德”；同时涉及多个平台的费用请拆开登记。<button type="button" onClick={() => navigate('/expenses')}>前往运营支出</button></div>
        </Card>

        <Card className="online-todo-card">
          <div className="online-card-heading"><div><h3>待办提醒</h3><p>评价回复、门店资料、团购活动等手工跟进。</p></div><Badge tone="orange">{pendingCount()} 待处理</Badge></div>
          <div className="online-mini-work-list">
            {workItems.filter((item) => !item.deletedAt && item.status === 'OPEN').slice(0, 6).map((item) => <button type="button" key={item.id} onClick={() => navigate(PLATFORM_PATH[item.platform])}>
              <PlatformMark platform={item.platform} />
              <span><strong>{item.title}</strong><em>{item.dueDate ? `计划 ${item.dueDate}` : '未设置日期'}</em></span>
              <ArrowRight size={14} />
            </button>)}
            {!pendingCount() && <EmptyState compact icon={<Check size={24} />} title="暂无待处理事项" description="进入各平台页可登记评价回复或运营待办。" />}
          </div>
        </Card>
      </div>
    </>}

    {activePlatform && platformMeta && <div className="online-platform-detail">
      <Card className="online-platform-banner">
        <div className="online-platform-title">
          <PlatformMark platform={activePlatform} size="lg" />
          <div><h2>{profile?.accountName || platformMeta.merchantName}</h2><p>{platformMeta.channelHint}；患者当前来源渠道变更后，历史统计也会随当前归属变化。</p></div>
        </div>
        <div className="online-platform-actions">
          <Button icon={<Store size={15} />} disabled={!profile?.storeUrl} onClick={() => openExternal(profile?.storeUrl)}>打开门店主页</Button>
          <Button variant="primary" icon={<ExternalLink size={15} />} onClick={() => openExternal(profile?.merchantUrl || platformMeta.merchantUrl)}>进入{platformMeta.merchantName}</Button>
        </div>
      </Card>

      <section className="online-metric-grid">
        <Metric label="区间新建档" value={effect.rows[activePlatform].newPatients} unit="人" hint="按患者建档日期" icon={<UserPlus size={19} />} />
        <Metric label="实际到院" value={effect.rows[activePlatform].visitCount} unit="人次" hint={`${effect.rows[activePlatform].visitPatients} 位患者，按到院/挂号/预约时间`} icon={<CalendarCheck size={19} />} />
        <Metric label="渠道净实收" value={formatMoneyFen(effect.rows[activePlatform].receivedFen)} unit="元" hint={`${effect.rows[activePlatform].transactionCount} 笔收退款；${effect.rows[activePlatform].payingPatients} 位付款患者`} icon={<WalletCards size={19} />} />
        <Metric label="可识别推广支出" value={formatMoneyFen(effect.rows[activePlatform].promotionFen)} unit="元" hint="仅市场推广且明确注明本平台" icon={<Megaphone size={19} />} />
      </section>

      <div className="online-work-layout">
        <Card className="online-work-card">
          <div className="online-card-heading">
            <div><h3>评价与运营待办</h3><p>仅保存本地跟进记录，不抓取或冒充平台评价。</p></div>
            <Button size="sm" variant="primary" icon={<Plus size={14} />} onClick={() => openWork()}>登记</Button>
          </div>
          <div className="online-work-tabs">
            {([['OPEN', '待处理'], ['DONE', '已完成'], ['ALL', '全部']] as const).map(([id, label]) => <button key={id} type="button" className={workFilter === id ? 'active' : ''} onClick={() => setWorkFilter(id)}>{label}</button>)}
          </div>
          <div className="online-work-list">
            {platformWork.map((item) => {
              const overdue = item.status === 'OPEN' && item.dueDate && item.dueDate < todayLocal();
              return <div key={item.id} className={`online-work-item ${item.status === 'DONE' ? 'is-done' : ''}`}>
                <button type="button" className="online-work-check" aria-label={item.status === 'DONE' ? `重新打开 ${item.title}` : `完成 ${item.title}`} onClick={() => void toggleWork(item)}>
                  {item.status === 'DONE' ? <Check size={15} /> : <Circle size={15} />}
                </button>
                <div className="online-work-content">
                  <div><Badge tone={item.kind === 'REVIEW' ? 'purple' : 'blue'}>{item.kind === 'REVIEW' ? '评价跟进' : '运营事项'}</Badge><strong>{item.title}</strong></div>
                  {item.detail && <p>{item.detail}</p>}
                  <span className={overdue ? 'is-overdue' : ''}>{overdue ? <Clock3 size={12} /> : item.dueDate ? <CalendarCheck size={12} /> : <ListChecks size={12} />}{item.dueDate ? `${item.dueDate}${overdue ? ' · 已逾期' : ''}` : '未设置计划日期'}{item.status === 'DONE' && item.completedAt ? ` · 已完成 ${dayjs(item.completedAt).format('YYYY-MM-DD HH:mm')}` : ''}</span>
                </div>
                <Button variant="link" size="sm" onClick={() => openWork(item)}>编辑</Button>
              </div>;
            })}
            {!platformWork.length && <EmptyState compact icon={<MessageSquareText size={25} />} title={workFilter === 'OPEN' ? '暂无待处理事项' : '暂无跟进记录'} description="可登记“回复最新评价”“更新门店营业时间”“检查团购项目”等事项。" />}
          </div>
        </Card>

        <Card className="online-channel-card">
          <div className="online-card-heading"><div><h3>渠道说明与门店信息</h3><p>配置仅保存在本机，可随完整备份恢复。</p></div></div>
          <dl className="online-profile-list">
            <div><dt><Store size={14} />门店账号</dt><dd>{profile?.accountName || '尚未填写'}</dd></div>
            <div><dt><Globe2 size={14} />门店主页</dt><dd>{profile?.storeUrl ? <button type="button" onClick={() => openExternal(profile.storeUrl)}>打开已配置主页 <ExternalLink size={12} /></button> : '未配置'}</dd></div>
            <div><dt><UsersRound size={14} />归因方式</dt><dd>{platformMeta.channelHint}</dd></div>
            <div><dt><MapPin size={14} />官方后台</dt><dd><button type="button" onClick={() => openExternal(profile?.merchantUrl || platformMeta.merchantUrl)}>{platformMeta.merchantName} <ExternalLink size={12} /></button></dd></div>
          </dl>
          {profile?.note && <div className="online-profile-note">{profile.note}</div>}
          <Button className="online-profile-edit" icon={<Settings2 size={14} />} onClick={openProfile}>编辑链接与备注</Button>
          <Notice tone="gray">推广费按现有财务流水中的“市场推广”分类归集；无法识别平台的支出不会按比例猜测。</Notice>
        </Card>
      </div>

      <Card className="online-patient-card">
        <div className="online-card-heading online-patient-heading">
          <div><h3>渠道患者明细</h3><p>只显示在所选区间内新建档、到院或有收退款的本平台患者；金额为该患者在区间内的全部有效收退款，不限定具体项目。</p></div>
          <div className="search-input online-patient-search"><Search size={15} /><input value={keyword} onChange={(event) => setKeyword(event.target.value)} placeholder="姓名 / 病历号 / 手机号" aria-label="搜索渠道患者" /></div>
        </div>
        <div className="table-wrap">
          <table className="table online-patient-table">
            <thead><tr><th>患者</th><th>来源渠道</th><th>建档日期</th><th>区间到院</th><th>区间净实收（元）</th><th>最近活动</th><th>档案</th></tr></thead>
            <tbody>
              {visiblePatients.map((patient) => <tr key={patient.patientId}>
                <td><button type="button" className="online-patient-name" onClick={() => navigate(`/patients/${patient.patientId}`)}>{patient.name}</button><small>{patient.chartNo}{patient.phone ? ` · ${patient.phone}` : ''}</small></td>
                <td><Badge tone={PLATFORM_TONE[activePlatform] === 'meituan' ? 'orange' : 'blue'}>{patient.sourceChannel}</Badge></td>
                <td>{dayjs(patient.createdAt).format('YYYY-MM-DD')}{patient.isNewInRange && <em className="online-new-tag">新</em>}</td>
                <td>{patient.visitCount} 次</td>
                <td className={`online-money ${patient.receivedFen < 0 ? 'is-negative' : ''}`}>{formatMoneyFen(patient.receivedFen)}</td>
                <td>{patient.lastActivityAt.slice(0, 10)}</td>
                <td><Button variant="link" size="sm" onClick={() => navigate(`/patients/${patient.patientId}`)}>查看</Button></td>
              </tr>)}
            </tbody>
          </table>
          {!visiblePatients.length && <EmptyState compact icon={<UsersRound size={25} />} title={keyword ? '没有匹配的渠道患者' : '所选区间暂无渠道患者活动'} description="可调整日期或搜索条件；新患者请在建档时选择对应来源渠道。" />}
        </div>
      </Card>
    </div>}

    <Modal
      open={profileOpen} onClose={() => setProfileOpen(false)} title={`${platformMeta?.label ?? ''}门店配置`} width={560}
      description="门店主页和商家后台仅保存快捷入口；账号密码不要填写在此页面。"
      footer={<><Button onClick={() => setProfileOpen(false)}>取消</Button><Button variant="primary" loading={saving} onClick={() => void saveProfile()}>保存配置</Button></>}
    >
      <div className="form-grid online-form-grid">
        <Field label="账号 / 门店名称" className="span-2"><input className="input" value={profileForm.accountName} maxLength={80} onChange={(event) => setProfileForm({ ...profileForm, accountName: event.target.value })} placeholder="用于区分门店，不填写则显示平台商家名称" /></Field>
        <Field label="门店主页网址" className="span-2" hint="可填写平台门店页；留空时不显示“打开门店主页”。"><input className="input" value={profileForm.storeUrl} onChange={(event) => setProfileForm({ ...profileForm, storeUrl: event.target.value })} placeholder="https://..." /></Field>
        <Field label="商家后台网址" className="span-2" hint={`默认入口：${platformMeta?.merchantUrl ?? ''}`}><input className="input" value={profileForm.merchantUrl} onChange={(event) => setProfileForm({ ...profileForm, merchantUrl: event.target.value })} placeholder={platformMeta?.merchantUrl || 'https://...'} /></Field>
        <Field label="运营备注" className="span-2"><textarea className="textarea" rows={3} maxLength={500} value={profileForm.note} onChange={(event) => setProfileForm({ ...profileForm, note: event.target.value })} placeholder="如账号保管人、门店资料待完善事项；不要记录密码或验证码" /></Field>
      </div>
      {formError && <Notice tone="red">{formError}</Notice>}
    </Modal>

    <Modal
      open={workOpen} onClose={() => setWorkOpen(false)} title={editingWork ? '编辑运营跟进' : '登记运营跟进'} width={520}
      footer={<><Button onClick={() => setWorkOpen(false)}>取消</Button><Button variant="primary" loading={saving} onClick={() => void saveWork()}>{editingWork ? '保存修改' : '添加事项'}</Button></>}
    >
      <div className="form-grid online-form-grid">
        <Field label="事项类型"><select className="select" value={workForm.kind} onChange={(event) => setWorkForm({ ...workForm, kind: event.target.value as OnlineWorkKind })}><option value="TODO">运营事项</option><option value="REVIEW">评价跟进</option></select></Field>
        <Field label="计划日期"><DateTimePicker trigger="input" className="input" value={workForm.dueDate} onChange={(next) => setWorkForm({ ...workForm, dueDate: next })} placeholder="可不设置" /></Field>
        <Field label="跟进内容" required className="span-2"><input className="input" value={workForm.title} maxLength={120} onChange={(event) => setWorkForm({ ...workForm, title: event.target.value })} placeholder="如：回复本周新评价、更新门店营业时间" /></Field>
        <Field label="处理说明" className="span-2"><textarea className="textarea" rows={4} maxLength={1000} value={workForm.detail} onChange={(event) => setWorkForm({ ...workForm, detail: event.target.value })} placeholder="记录处理结果或下一步；不要粘贴平台账号密码、患者隐私评价原文" /></Field>
      </div>
      {formError && <Notice tone="red">{formError}</Notice>}
    </Modal>
  </div>;
}
