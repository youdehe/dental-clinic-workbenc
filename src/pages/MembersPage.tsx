import { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  ChevronRight, Search, TicketPercent, Users,
} from 'lucide-react';
import type {
  MemberAccount, MemberLedgerEntry, MemberSettings, Membership, Patient,
} from '@/domain/types';
import { db } from '@/data/db';
import { useSession } from '@/services/session';
import { Card, EmptyState, Metric, PageHeader, Badge, Button, Modal } from '@/components/ui';
import {
  MemberRulesButton, MembershipBadge, MembershipPanel,
} from '@/components/MemberOperations';
import {
  MEMBERSHIP_LEVELS, MEMBERSHIP_LEVEL_LABELS, currentMembership,
  getMemberSettings, membershipDisplayStatus, upcomingMembership,
} from '@/services/membershipService';
import { runAutomaticCouponGrants } from '@/services/couponService';
import { formatMoneyFen } from '@/services/financeService';
import { todayLocal } from '@/services/id';

type StatusFilter = 'ALL' | 'ACTIVE' | 'EXPIRING' | 'PENDING' | 'EXPIRED' | 'NONE';

interface MemberRow {
  patient: Patient;
  cards: Membership[];
  active?: Membership;
  upcoming?: Membership;
  status: ReturnType<typeof membershipDisplayStatus> | 'NONE';
  account?: MemberAccount;
}

function patientSearch(patient: Patient, keyword: string): boolean {
  const value = keyword.trim().toLowerCase();
  if (!value) return true;
  return [patient.name, patient.chartNo, patient.phone]
    .filter(Boolean).some((item) => String(item).toLowerCase().includes(value));
}

export default function MembersPage() {
  const navigate = useNavigate();
  const { currentUser, can } = useSession();
  const [patients, setPatients] = useState<Patient[]>([]);
  const [cards, setCards] = useState<Membership[]>([]);
  const [accounts, setAccounts] = useState<MemberAccount[]>([]);
  const [ledger, setLedger] = useState<MemberLedgerEntry[]>([]);
  const [settings, setSettings] = useState<MemberSettings>();
  const [keyword, setKeyword] = useState('');
  const [status, setStatus] = useState<StatusFilter>('ALL');
  const [level, setLevel] = useState('ALL');
  const [selectedId, setSelectedId] = useState<string>();
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [nextPatients, nextCards, nextAccounts, nextLedger, nextSettings] = await Promise.all([
        db.patients.toArray(), db.memberships.toArray(), db.memberAccounts.toArray(),
        db.memberLedger.toArray(), getMemberSettings(),
      ]);
      setPatients(nextPatients.filter((patient) => !patient.deletedAt));
      setCards(nextCards.filter((card) => !card.deletedAt));
      setAccounts(nextAccounts.filter((account) => !account.deletedAt));
      setLedger(nextLedger.filter((entry) => !entry.deletedAt));
      setSettings(nextSettings);
    } finally { setLoading(false); }
  }, []);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => {
    const timer = window.setTimeout(() => { void runAutomaticCouponGrants('PAGE').then((result) => { if (result.issued > 0) load(); }).catch(() => undefined); }, 900);
    return () => window.clearTimeout(timer);
  }, [load]);

  const rows = useMemo<MemberRow[]>(() => {
    const cardsByPatient = new Map<string, Membership[]>();
    for (const card of cards) {
      const list = cardsByPatient.get(card.patientId) ?? [];
      list.push(card); cardsByPatient.set(card.patientId, list);
    }
    const accountByPatient = new Map(accounts.map((account) => [account.patientId, account]));
    return patients.map((patient) => {
      const patientCards = cardsByPatient.get(patient.id) ?? [];
      const active = currentMembership(patientCards);
      const upcoming = upcomingMembership(patientCards);
      const latest = [...patientCards].sort((a, b) => b.endDate.localeCompare(a.endDate))[0];
      return {
        patient, cards: patientCards, active, upcoming,
        status: active ? 'ACTIVE' : upcoming ? 'PENDING' : latest ? membershipDisplayStatus(latest) : 'NONE',
        account: accountByPatient.get(patient.id),
      };
    });
  }, [patients, cards, accounts]);

  const filtered = useMemo(() => rows.filter((row) => {
    if (!patientSearch(row.patient, keyword)) return false;
    if (level !== 'ALL' && row.active?.level !== level && !row.cards.some((card) => card.level === level)) return false;
    if (status === 'ACTIVE' && row.status !== 'ACTIVE') return false;
    if (status === 'PENDING' && row.status !== 'PENDING') return false;
    if (status === 'EXPIRED' && row.status !== 'EXPIRED') return false;
    if (status === 'NONE' && row.status !== 'NONE') return false;
    if (status === 'EXPIRING') {
      if (!row.active) return false;
      const days = (new Date(`${row.active.endDate}T12:00:00`).getTime() - new Date(`${todayLocal()}T12:00:00`).getTime()) / 86400000;
      return days >= 0 && days <= 30;
    }
    return true;
  }).sort((a, b) => {
    const aActive = a.active ? 1 : 0; const bActive = b.active ? 1 : 0;
    if (aActive !== bActive) return bActive - aActive;
    return (a.active?.endDate ?? '9999').localeCompare(b.active?.endDate ?? '9999') || a.patient.name.localeCompare(b.patient.name, 'zh-CN');
  }), [rows, keyword, status, level]);

  const metrics = useMemo(() => {
    const active = rows.filter((row) => row.status === 'ACTIVE').length;
    const expiring = rows.filter((row) => {
      if (!row.active) return false;
      const days = (new Date(`${row.active.endDate}T12:00:00`).getTime() - new Date(`${todayLocal()}T12:00:00`).getTime()) / 86400000;
      return days >= 0 && days <= 30;
    }).length;
    const startMonth = todayLocal().slice(0, 7);
    const monthLedger = ledger.filter((entry) => entry.occurredAt.slice(0, 7) === startMonth);
    return {
      active, expiring,
      balance: accounts.reduce((sum, account) => sum + account.balanceFen, 0),
      points: accounts.reduce((sum, account) => sum + account.points, 0),
      monthRecharge: monthLedger.filter((entry) => entry.kind === 'RECHARGE').reduce((sum, entry) => sum + entry.balanceChangeFen, 0),
      monthConsume: -monthLedger.filter((entry) => entry.kind === 'BALANCE_PAYMENT').reduce((sum, entry) => sum + entry.balanceChangeFen, 0),
    };
  }, [rows, accounts, ledger]);

  const selected = rows.find((row) => row.patient.id === selectedId)?.patient;
  const isAdmin = can('action.memberManage');
  const discountActive = settings && MEMBERSHIP_LEVELS.some((level) => settings.levels[level].discountPercent < 100);

  return <div className="page members-page">
    <PageHeader
      title="会员中心"
      description="会员卡、储值余额与积分统一核算；充值不计治疗收入，余额支付不重复记现金。"
      actions={<>{isAdmin && <Button icon={<TicketPercent size={16} />} onClick={() => navigate('/management/members?tab=coupons')}>优惠券与发放</Button>}{isAdmin && <MemberRulesButton onSaved={setSettings} />}<button className="btn btn-primary btn-md" onClick={() => navigate('/patients')}>新增患者 / 建档</button></>}
    />
    <div className="metric-grid members-metrics">
      <Metric label="有效会员" value={metrics.active} unit="人" hint={`共 ${rows.length} 位患者档案`} />
      <Metric label="30 天内到期" value={metrics.expiring} unit="人" hint="含今天到期，不含已过期" tone={metrics.expiring > 0 ? 'orange' : undefined} />
      <Metric label="储值余额合计" value={formatMoneyFen(metrics.balance)} unit="元" hint="患者预收余额，不等同诊所存款" />
      <Metric label="未核销积分" value={metrics.points.toLocaleString('zh-CN')} unit="分" hint={`本月充值 ¥${formatMoneyFen(metrics.monthRecharge)} · 余额消费 ¥${formatMoneyFen(Math.max(0, metrics.monthConsume))}`} />
    </div>

    <Card className="members-list-card">
      <div className="members-toolbar">
        <div className="search-input member-search"><Search size={17} /><input value={keyword} onChange={(event) => setKeyword(event.target.value)} placeholder="搜索姓名、病历号或手机号" /></div>
        <select className="form-control" value={status} onChange={(event) => setStatus(event.target.value as StatusFilter)} aria-label="会员状态筛选">
          <option value="ALL">全部患者 / 会员</option>
          <option value="ACTIVE">生效中</option>
          <option value="EXPIRING">30 天内到期</option>
          <option value="PENDING">待生效</option>
          <option value="EXPIRED">已到期 / 已取消</option>
          <option value="NONE">未开卡</option>
        </select>
        <select className="form-control" value={level} onChange={(event) => setLevel(event.target.value)} aria-label="会员等级筛选">
          <option value="ALL">全部等级</option>
          {MEMBERSHIP_LEVELS.map((item) => <option key={item} value={item}>{MEMBERSHIP_LEVEL_LABELS[item]}</option>)}
        </select>
        <span className="members-result-count">{filtered.length} 人</span>
      </div>
      {settings && <div className="members-rules-summary">
        <span>当前权益：</span>
        {MEMBERSHIP_LEVELS.map((level) => <Badge key={level} tone={discountActive && settings.levels[level].discountPercent < 100 ? 'purple' : 'gray'}>
          {MEMBERSHIP_LEVEL_LABELS[level]} {settings.levels[level].discountPercent}% / {settings.levels[level].pointsMultiplier}倍积分
        </Badge>)}
        <Badge tone={settings.earnEnabled ? 'green' : 'gray'}>{settings.earnEnabled ? '积分获取已启用' : '积分获取未启用'}</Badge>
        <Badge tone={settings.redeemEnabled ? 'green' : 'gray'}>{settings.redeemEnabled ? `${settings.pointsPerYuanForRedemption} 积分抵 1 元` : '积分抵扣未启用'}</Badge>
      </div>}
      {loading ? <div className="table-loading">正在读取会员账户…</div> : filtered.length ? <div className="table-scroll members-table-wrap">
        <table className="data-table members-table">
          <thead><tr><th>患者</th><th>会员卡</th><th>等级 / 有效期</th><th className="numeric">储值余额</th><th className="numeric">可用积分</th><th>账户动态</th><th>操作</th></tr></thead>
          <tbody>{filtered.slice(0, 200).map((row) => {
            const days = row.active ? Math.ceil((new Date(`${row.active.endDate}T12:00:00`).getTime() - new Date(`${todayLocal()}T12:00:00`).getTime()) / 86400000) : null;
            return <tr key={row.patient.id} onDoubleClick={() => navigate(`/patients/${row.patient.id}`)}>
              <td><button className="patient-name-link" onClick={() => navigate(`/patients/${row.patient.id}`)}>{row.patient.name}</button><div className="table-subtext">{row.patient.chartNo}{row.patient.phone ? ` · ${row.patient.phone}` : ''}</div></td>
              <td><MembershipBadge membership={row.active ?? row.upcoming ?? row.cards[0]} />{row.upcoming && <div className="table-subtext">{row.upcoming.startDate} 待生效</div>}</td>
              <td>{row.active ? <><div>{MEMBERSHIP_LEVEL_LABELS[row.active.level]}</div><div className={`table-subtext${days !== null && days <= 30 ? ' text-orange' : ''}`}>{row.active.endDate} 到期{days !== null && days <= 30 ? ` · ${days} 天` : ''}</div></> : <span className="text-muted">{row.status === 'NONE' ? '未开卡' : '—'}</span>}</td>
              <td className="numeric member-balance-cell">¥ {formatMoneyFen(row.account?.balanceFen ?? 0)}</td>
              <td className="numeric">{(row.account?.points ?? 0).toLocaleString('zh-CN')}</td>
              <td>{row.account ? <div className="table-subtext">累计充值 ¥{formatMoneyFen(row.account.totalRechargeFen)}<br />余额消费 ¥{formatMoneyFen(row.account.totalConsumeFen)}</div> : <span className="text-muted">尚未建立资金账户</span>}</td>
              <td><div className="row-actions"><Button size="sm" variant="primary" onClick={() => setSelectedId(row.patient.id)}>办理</Button><button className="icon-btn" title="查看患者档案" onClick={() => navigate(`/patients/${row.patient.id}`)}><ChevronRight size={17} /></button></div></td>
            </tr>;
          })}</tbody>
        </table>
        {filtered.length > 200 && <div className="table-footer-note">当前显示前 200 位，请通过姓名、病历号、手机号或状态缩小范围。</div>}
      </div> : <EmptyState icon={<Users size={30} />} title="没有符合条件的患者" description="可更换搜索词或筛选条件；新患者建档后可在此开通会员。" />}
    </Card>

    <Modal
      open={!!selected}
      onClose={() => setSelectedId(undefined)}
      width={1120}
      className="member-workspace-modal"
      title={selected ? `${selected.name} · 会员账户` : '会员账户'}
      description={selected ? `${selected.chartNo}${selected.phone ? ` · ${selected.phone}` : ''} · 开卡、充值、优惠券与收款记录统一办理` : undefined}
      footer={<><Button onClick={() => setSelectedId(undefined)}>关闭</Button>{selected && <Button variant="primary" onClick={() => navigate(`/patients/${selected.id}?tab=membership`)}>在患者档案中查看</Button>}</>}
    >
      {selected && <MembershipPanel
        key={selected.id}
        patient={selected}
        onDataChanged={load}
        onGoToFinance={() => { setSelectedId(undefined); navigate(`/patients/${selected.id}?tab=finance`); }}
      />}
    </Modal>
  </div>;
}
