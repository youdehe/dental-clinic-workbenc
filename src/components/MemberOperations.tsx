import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowRight, CalendarDays, CreditCard, Gift, Plus, ReceiptText, RefreshCw,
  RotateCcw, Search, Settings2, WalletCards,
} from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import type {
  CouponInstance, CouponTemplate, FinancePaymentMethod, MemberAccount, MemberLedgerEntry, MemberSettlement, Membership,
  MembershipLevel, MemberPlan, MemberSettings, Patient, Receivable,
} from '@/domain/types';
import { db } from '@/data/db';
import { useSession } from '@/services/session';
import { useToast } from './ui';
import { Button, ConfirmDialog, EmptyState, Field, Modal, Badge } from './ui';
import { PatientSelect } from './PatientSelect';
import { DateTimePicker } from './DateTimePicker';
import {
  MEMBERSHIP_LEVELS, MEMBERSHIP_LEVEL_LABELS, MEMBERSHIP_STATUS_LABELS,
  cancelMembership, currentMembership, getMemberSettings, membershipDisplayStatus,
  membershipEndDate, renewalStartDate, saveMembership, saveMemberSettings, upcomingMembership,
  effectiveMembershipDiscount,
} from '@/services/membershipService';
import {
  adjustMemberPoints, getMemberAccount, listPatientLedger, listPatientSettlements,
  rechargeMemberAccount, reverseMemberSettlement, settlementPaymentLabel,
} from '@/services/memberWalletService';
import { FINANCE_PAYMENT_LABELS, formatMoneyFen, parseAmountToFen, toAmountInput } from '@/services/financeService';
import { billOutstandingFen, normalizeLegacyReceived } from '@/services/checkoutService';
import { todayLocal } from '@/services/id';
import { scopeSummary } from './MemberScopeEditor';
import { CheckoutModal } from '@/pages/CheckoutPage';

export const MEMBER_LEDGER_LABELS: Record<MemberLedgerEntry['kind'], string> = {
  RECHARGE: '储值充值',
  BALANCE_PAYMENT: '余额消费',
  BALANCE_REFUND: '余额退回',
  POINTS_EARN: '消费获得积分',
  POINTS_REDEEM: '积分抵扣',
  POINTS_RETURN: '抵扣返还',
  POINTS_REVOKE: '冲正扣回',
  POINTS_ADJUST: '人工调整',
};

export function MembershipBadge({ membership }: { membership?: Membership }) {
  if (!membership) return <Badge tone="gray">非会员</Badge>;
  const status = membershipDisplayStatus(membership);
  const tone = status === 'ACTIVE' ? 'green' : status === 'PENDING' ? 'blue' : status === 'CANCELLED' ? 'red' : 'gray';
  return <Badge tone={tone} dot>{MEMBERSHIP_STATUS_LABELS[status]}</Badge>;
}

export function MemberBalanceSummary({ account, compact = false }: { account?: MemberAccount; compact?: boolean }) {
  return <div className={`member-balance-summary${compact ? ' compact' : ''}`}>
    <div><span>储值余额</span><strong>¥ {formatMoneyFen(account?.balanceFen ?? 0)}</strong></div>
    <div><span>可用积分</span><strong>{(account?.points ?? 0).toLocaleString('zh-CN')}</strong></div>
    {!compact && <div><span>累计充值</span><strong>¥ {formatMoneyFen(account?.totalRechargeFen ?? 0)}</strong></div>}
  </div>;
}

type CardDialogMode = 'CREATE' | 'RENEW';

export function MembershipCardDialog({
  open, patient, mode, onClose, onSaved,
}: {
  open: boolean;
  patient?: Patient;
  mode: CardDialogMode;
  onClose: () => void;
  onSaved: () => void | Promise<void>;
}) {
  const { currentUser } = useSession();
  const { toast } = useToast();
  const [rows, setRows] = useState<Membership[]>([]);
  const [plans, setPlans] = useState<MemberPlan[]>([]);
  const [packageId, setPackageId] = useState('');
  const [level, setLevel] = useState<MembershipLevel>('VIP');
  const [planName, setPlanName] = useState('VIP 会员卡');
  const [months, setMonths] = useState(12);
  const [startDate, setStartDate] = useState(todayLocal());
  const [endDate, setEndDate] = useState('');
  const [fee, setFee] = useState('0.00');
  const [feePaid, setFeePaid] = useState(false);
  const [paymentMethod, setPaymentMethod] = useState<FinancePaymentMethod>('CASH');
  const [note, setNote] = useState('');
  const [saving, setSaving] = useState(false);
  const [requestKey, setRequestKey] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    if (!open || !patient) return;
    setError('');
    setSaving(false);
    setRequestKey(crypto.randomUUID());
    setPackageId('');
    setLevel('VIP');
    setPlanName('VIP 会员卡');
    setMonths(12);
    setFee('0.00');
    setFeePaid(false);
    setPaymentMethod('CASH');
    setNote('');
    db.memberPlans.orderBy('sortOrder').toArray().then((list) => setPlans(list.filter((item) => item.active && !item.deletedAt))).catch(() => setPlans([]));
    db.memberships.where('patientId').equals(patient.id).toArray().then((history) => {
      const valid = history.filter((item) => !item.deletedAt);
      setRows(valid);
      const start = mode === 'RENEW' ? renewalStartDate(valid) : todayLocal();
      setStartDate(start);
      setEndDate(membershipEndDate(start, 12));
    }).catch((reason) => setError(reason instanceof Error ? reason.message : '读取会员卡历史失败。'));
  }, [open, patient, mode]);

  const changeMonths = (value: number) => {
    setMonths(value);
    try { setEndDate(membershipEndDate(startDate, value)); } catch { /* 日期由服务层复核 */ }
  };
  const selectPlan = (id: string) => {
    setPackageId(id);
    const plan = plans.find((item) => item.id === id);
    if (!plan) return;
    const start = /^\d{4}-\d{2}-\d{2}$/.test(startDate) ? startDate : todayLocal();
    setLevel(plan.level);
    setPlanName(plan.name);
    setMonths(plan.durationMonths);
    setFee(toAmountInput(plan.feeFen));
    try { setEndDate(membershipEndDate(start, plan.durationMonths)); } catch { /* 日期由服务层复核 */ }
  };
  const selectedPlan = plans.find((item) => item.id === packageId);

  const changeStart = (value: string) => {
    setStartDate(value);
    if (/^\d{4}-\d{2}-\d{2}$/.test(value)) {
      try { setEndDate(membershipEndDate(value, months)); } catch { /* 等待完整输入 */ }
    }
  };

  const submit = async () => {
    if (!patient || !currentUser) return;
    const feeFen = parseAmountToFen(fee) ?? (fee === '0' || fee === '0.00' ? 0 : null);
    if (feeFen === null) { setError('请输入有效的卡费金额，最多两位小数。'); return; }
    setSaving(true);
    setError('');
    try {
      const current = currentMembership(rows);
      await saveMembership({
        patientId: patient.id,
        level,
        planName,
        startDate,
        endDate,
        feeFen,
        isRenewal: mode === 'RENEW' || !!current || !!upcomingMembership(rows),
        previousId: current?.id ?? upcomingMembership(rows)?.id,
        packageId: packageId || undefined,
        requestKey,
        note,
        feePaid,
        paymentMethod,
        paymentMethodLabel: FINANCE_PAYMENT_LABELS[paymentMethod],
      }, currentUser.id);
      toast(mode === 'RENEW' ? '会员续期已保存，有效期未缩短。' : '会员卡已开通。');
      await onSaved();
      onClose();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '保存会员卡失败。');
    } finally { setSaving(false); }
  };

  return <Modal
    open={open}
    onClose={onClose}
    title={mode === 'RENEW' ? '会员续费 / 续期' : '开通会员卡'}
    description={patient ? `${patient.name} · ${patient.chartNo}` : undefined}
    width={560}
    footer={<><Button onClick={onClose}>取消</Button><Button variant="primary" loading={saving} onClick={submit}>保存会员卡</Button></>}
  >
    <div className="form-grid two-columns">
      <Field label="指定会员套餐" hint="选择后自动带入套餐内容；不选则自定义开卡">
        <select className="form-control" value={packageId} onChange={(event) => selectPlan(event.target.value)}>
          <option value="">不使用指定套餐（自定义）</option>
          {plans.map((plan) => <option key={plan.id} value={plan.id}>{plan.name} · {plan.discountEnabled ? `${plan.discountPercent}% 折扣` : '无优惠折扣'}</option>)}
        </select>
      </Field>
      <Field label="会员等级" required>
        <select className="form-control" value={level} disabled={!!selectedPlan} onChange={(event) => {
          const next = event.target.value as MembershipLevel;
          setLevel(next);
          setPlanName(`${MEMBERSHIP_LEVEL_LABELS[next].replace('卡', '')}会员卡`);
        }}>
          {MEMBERSHIP_LEVELS.map((item) => <option key={item} value={item}>{MEMBERSHIP_LEVEL_LABELS[item]}</option>)}
        </select>
      </Field>
      <Field label="会员卡名称" required><input className="form-control" value={planName} readOnly={!!selectedPlan} onChange={(event) => setPlanName(event.target.value)} /></Field>
      <Field label="有效期（月）" required>
        <select className="form-control" value={months} disabled={!!selectedPlan} onChange={(event) => changeMonths(Number(event.target.value))}>
          {![1, 3, 6, 12, 24, 36].includes(months) && <option value={months}>{months} 个月</option>}
          {[1, 3, 6, 12, 24, 36].map((item) => <option key={item} value={item}>{item} 个月</option>)}
        </select>
      </Field>
      <Field label="卡费（元）"><input className="form-control" inputMode="decimal" readOnly={!!selectedPlan} value={fee} onChange={(event) => setFee(event.target.value)} /></Field>
      <Field label="开始日期" required><DateTimePicker value={startDate} onChange={changeStart} /></Field>
      <Field label="到期日期" required><DateTimePicker value={endDate} onChange={setEndDate} /></Field>
    </div>
    {selectedPlan && <div className="membership-plan-benefit-preview">
      <strong>本次套餐权益</strong>
      <span>{selectedPlan.discountEnabled ? `${selectedPlan.discountPercent}% 折扣 · ${scopeSummary(selectedPlan.discountScope)} · ${(selectedPlan.discountThresholdFen ?? 0) > 0 ? `适用项目满 ¥${formatMoneyFen(selectedPlan.discountThresholdFen ?? 0)}` : '无门槛'}` : '治疗项目不打折，且不叠加等级默认折扣'}</span>
      <span>{selectedPlan.couponGrants?.length ? `开卡 / 续费赠券：${selectedPlan.couponGrants.map((grant) => `${grant.name ?? '优惠券'} × ${grant.quantity}`).join('、')}` : '本套餐不赠送优惠券'}</span>
      <small>开卡后按以上配置保存权益快照；后续修改套餐不影响本次已开的卡。</small>
    </div>}
    {mode === 'RENEW' && <div className="form-hint-box">续费从现有生效或待生效卡的最晚到期日次日开始，不会缩短原有效期；也可手动调整日期。</div>}
    <label className="checkbox-row member-fee-paid">
      <input type="checkbox" checked={feePaid} onChange={(event) => setFeePaid(event.target.checked)} />
      <span>本次已实际收到卡费 {feePaid && parseAmountToFen(fee) ? `¥ ${formatMoneyFen(parseAmountToFen(fee)!)}` : ''}，同时登记现金流水</span>
    </label>
    {feePaid && <Field label="收款方式"><select className="form-control" value={paymentMethod} onChange={(event) => setPaymentMethod(event.target.value as FinancePaymentMethod)}>
      {(Object.keys(FINANCE_PAYMENT_LABELS) as FinancePaymentMethod[]).map((item) => <option key={item} value={item}>{FINANCE_PAYMENT_LABELS[item]}</option>)}
    </select></Field>}
    <Field label="备注"><textarea className="form-control" rows={2} value={note} onChange={(event) => setNote(event.target.value)} placeholder="可选：权益约定、经办人说明等" /></Field>
    {error && <div className="form-error">{error}</div>}
  </Modal>;
}

export function RechargeDialog({ open, patient, onClose, onSaved }: {
  open: boolean; patient?: Patient; onClose: () => void; onSaved: () => void | Promise<void>;
}) {
  const { currentUser } = useSession();
  const { toast } = useToast();
  const [amount, setAmount] = useState('');
  const [method, setMethod] = useState<FinancePaymentMethod>('WECHAT');
  const [note, setNote] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => { if (open) { setAmount(''); setNote(''); setError(''); setSaving(false); } }, [open, patient?.id]);
  const submit = async () => {
    if (!patient || !currentUser) return;
    const amountFen = parseAmountToFen(amount);
    if (!amountFen) { setError('请输入大于 0 的充值金额，最多两位小数。'); return; }
    setSaving(true); setError('');
    try {
      await rechargeMemberAccount({ patientId: patient.id, amountFen, paymentMethod: method, paymentMethodLabel: FINANCE_PAYMENT_LABELS[method], note }, currentUser.id);
      toast(`充值成功，已入账 ¥${formatMoneyFen(amountFen)}；该笔充值不计治疗收入。`);
      await onSaved(); onClose();
    } catch (reason) { setError(reason instanceof Error ? reason.message : '充值失败。'); }
    finally { setSaving(false); }
  };
  return <Modal open={open} onClose={onClose} title="会员储值充值" description={patient ? `${patient.name} · ${patient.chartNo}` : undefined} width={480}
    footer={<><Button onClick={onClose}>取消</Button><Button variant="primary" loading={saving} onClick={submit}>确认充值入账</Button></>}>
    <div className="form-grid">
      <Field label="充值金额（元）" required><input className="form-control member-amount-input" autoFocus inputMode="decimal" placeholder="0.00" value={amount} onChange={(event) => setAmount(event.target.value)} /></Field>
      <Field label="实际收款方式" required><select className="form-control" value={method} onChange={(event) => setMethod(event.target.value as FinancePaymentMethod)}>
        {(Object.keys(FINANCE_PAYMENT_LABELS) as FinancePaymentMethod[]).map((item) => <option key={item} value={item}>{FINANCE_PAYMENT_LABELS[item]}</option>)}
      </select></Field>
      <Field label="备注"><textarea className="form-control" rows={2} value={note} onChange={(event) => setNote(event.target.value)} placeholder="可选：赠送金额请单独备注，不计入本金余额" /></Field>
    </div>
    <div className="form-hint-box">充值登记为“会员储值充值”实际资金流入，同时形成患者储值余额；后续余额支付不再重复记现金收入。赠送金额请先明确门店财务政策，本版本不自动赠送。</div>
    {error && <div className="form-error">{error}</div>}
  </Modal>;
}

export function PointsAdjustDialog({ open, patient, onClose, onSaved }: {
  open: boolean; patient?: Patient; onClose: () => void; onSaved: () => void | Promise<void>;
}) {
  const { currentUser } = useSession();
  const { toast } = useToast();
  const [points, setPoints] = useState('');
  const [reason, setReason] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => { if (open) { setPoints(''); setReason(''); setError(''); } }, [open]);
  const submit = async () => {
    if (!patient || !currentUser) return;
    const value = Number(points);
    if (!Number.isInteger(value) || value === 0) { setError('请输入非 0 整数；正数增加，负数扣减。'); return; }
    setSaving(true); setError('');
    try {
      await adjustMemberPoints(patient.id, value, reason, currentUser.id);
      toast('会员积分已调整并记录原因。'); await onSaved(); onClose();
    } catch (reasonError) { setError(reasonError instanceof Error ? reasonError.message : '积分调整失败。'); }
    finally { setSaving(false); }
  };
  return <Modal open={open} onClose={onClose} title="人工调整积分" width={460}
    footer={<><Button onClick={onClose}>取消</Button><Button variant="primary" loading={saving} onClick={submit}>确认调整</Button></>}>
    <Field label="调整积分" required hint="正数为增加，负数为扣减；仅管理员可操作。"><input className="form-control" inputMode="numeric" value={points} onChange={(event) => setPoints(event.target.value)} placeholder="例如 100 或 -50" /></Field>
    <Field label="调整原因" required><textarea className="form-control" rows={3} value={reason} onChange={(event) => setReason(event.target.value)} placeholder="例如：历史活动补录、差错更正" /></Field>
    {error && <div className="form-error">{error}</div>}
  </Modal>;
}

/** 患者会员工作台：会员卡、余额积分、充值和流水。独立会员中心也复用。 */
export function MembershipPanel({ patient, onPatientChange, onDataChanged, onGoToFinance }: {
  patient: Patient;
  onPatientChange?: (patient: Patient) => void;
  onDataChanged?: () => void | Promise<void>;
  /** 会员中心等没有收费页签的场景，可由外层关闭弹窗并跳转患者收费。 */
  onGoToFinance?: () => void;
}) {
  const { currentUser, can } = useSession();
  const { toast } = useToast();
  const navigate = useNavigate();
  const [memberships, setMemberships] = useState<Membership[]>([]);
  const [account, setAccount] = useState<MemberAccount>();
  const [ledger, setLedger] = useState<MemberLedgerEntry[]>([]);
  const [settlements, setSettlements] = useState<MemberSettlement[]>([]);
  const [receivables, setReceivables] = useState<Receivable[]>([]);
  const [coupons, setCoupons] = useState<CouponInstance[]>([]);
  const [couponTemplates, setCouponTemplates] = useState<CouponTemplate[]>([]);
  const [checkoutBillId, setCheckoutBillId] = useState<string | null>(null);
  const [checkoutCouponId, setCheckoutCouponId] = useState<string | null>(null);
  const [couponFilter, setCouponFilter] = useState<'AVAILABLE' | 'ALL'>('AVAILABLE');
  const [showAllBills, setShowAllBills] = useState(false);
  const [loading, setLoading] = useState(true);
  const [cardDialog, setCardDialog] = useState<CardDialogMode | null>(null);
  const [rechargeOpen, setRechargeOpen] = useState(false);
  const [pointsOpen, setPointsOpen] = useState(false);
  const [historyTab, setHistoryTab] = useState<'LEDGER' | 'COUPONS' | 'SETTLEMENTS' | 'CARDS'>('LEDGER');
  const [cancelling, setCancelling] = useState<Membership>();
  const [cancelReason, setCancelReason] = useState('');
  const [reversing, setReversing] = useState<MemberSettlement>();
  const [reverseReason, setReverseReason] = useState('');
  const [actionLoading, setActionLoading] = useState(false);
  const outstandingRef = useRef<HTMLDivElement>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [cards, nextAccount, nextLedger, nextSettlements, nextReceivables, nextCoupons, nextCouponTemplates] = await Promise.all([
        db.memberships.where('patientId').equals(patient.id).toArray(),
        getMemberAccount(patient.id), listPatientLedger(patient.id), listPatientSettlements(patient.id),
        db.receivables.where('patientId').equals(patient.id).toArray(),
        db.couponInstances.where('patientId').equals(patient.id).toArray(),
        db.couponTemplates.toArray(),
      ]);
      setMemberships(cards.filter((item) => !item.deletedAt).sort((a, b) => b.startDate.localeCompare(a.startDate)));
      setAccount(nextAccount); setLedger(nextLedger); setSettlements(nextSettlements);
      setReceivables(nextReceivables.filter((bill) => !bill.deletedAt && bill.status !== 'VOID'));
      setCoupons(nextCoupons.filter((coupon) => !coupon.deletedAt));
      setCouponTemplates(nextCouponTemplates);
    } finally { setLoading(false); }
  }, [patient.id]);
  const reloadAfterMutation = useCallback(async () => {
    await load();
    await onDataChanged?.();
  }, [load, onDataChanged]);
  useEffect(() => { void load(); }, [load]);

  const active = currentMembership(memberships);
  const upcoming = upcomingMembership(memberships);
  const canManage = can('action.memberManage');
  const daysToExpiry = active ? Math.ceil((new Date(`${active.endDate}T12:00:00`).getTime() - new Date(`${todayLocal()}T12:00:00`).getTime()) / 86400000) : null;
  const outstandingBills = useMemo(() => receivables.map((bill) => ({
    bill: normalizeLegacyReceived(bill), outstandingFen: billOutstandingFen(bill),
  })).filter((row) => row.outstandingFen > 0).sort((a, b) => (
    b.bill.openedAt ?? b.bill.issuedAt).localeCompare(a.bill.openedAt ?? a.bill.issuedAt)), [receivables]);
  const outstandingFen = outstandingBills.reduce((sum, row) => sum + row.outstandingFen, 0);
  const openBillId = outstandingBills[0]?.bill.id;
  const isCouponUsable = useCallback((coupon: CouponInstance) => {
    const template = couponTemplates.find((item) => item.id === coupon.templateId);
    return coupon.status === 'ISSUED' && !coupon.deletedAt
      && coupon.validFrom <= todayLocal() && coupon.validUntil >= todayLocal()
      && !!template?.active && !template.deletedAt;
  }, [couponTemplates]);
  const usableCoupons = useMemo(() => coupons.filter(isCouponUsable), [coupons, isCouponUsable]);
  const goToFinance = () => {
    if (onGoToFinance) onGoToFinance();
    else navigate(`/patients/${patient.id}?tab=finance`);
  };
  const openCharge = (billId?: string, couponId?: string) => {
    setCheckoutCouponId(couponId ?? null);
    if (billId) {
      setCheckoutBillId(billId);
    } else if (outstandingBills.length > 1) {
      setShowAllBills(true);
      window.setTimeout(() => outstandingRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' }), 0);
      toast(`该患者有 ${outstandingBills.length} 张待收账单，请先选择本次要结算的账单。`, 'info');
    } else if (openBillId) {
      setCheckoutBillId(openBillId);
    } else goToFinance();
  };

  const confirmCancel = async () => {
    if (!cancelling || !currentUser) return;
    setActionLoading(true);
    try { await cancelMembership(cancelling.id, cancelReason, currentUser.id); toast('会员卡已取消，历史记录与资金流水保留。'); setCancelling(undefined); setCancelReason(''); await reloadAfterMutation(); }
    catch (error) { toast(error instanceof Error ? error.message : '取消失败', 'error'); }
    finally { setActionLoading(false); }
  };
  const confirmReverse = async () => {
    if (!reversing || !currentUser) return;
    setActionLoading(true);
    try {
      await reverseMemberSettlement({ settlementId: reversing.id, reason: reverseReason, actorId: currentUser.id });
      toast('结算批次已冲正，应收欠费、余额与积分已恢复。'); setReversing(undefined); setReverseReason(''); await reloadAfterMutation();
    } catch (error) { toast(error instanceof Error ? error.message : '冲正失败', 'error'); }
    finally { setActionLoading(false); }
  };

  return <div className="membership-panel">
    <div className="membership-overview-grid">
      <div className="membership-current-card">
        <div className="membership-card-top"><span><CreditCard size={17} /> 当前会员卡</span><MembershipBadge membership={active} /></div>
        {active ? <>
          <strong className="membership-plan-name">{active.planName}</strong>
          <div className="membership-card-meta">{MEMBERSHIP_LEVEL_LABELS[active.level]} · {active.startDate} 至 {active.endDate}</div>
          {daysToExpiry !== null && daysToExpiry <= 30 && <div className={`membership-expiry-tip${daysToExpiry < 0 ? ' danger' : ''}`}><CalendarDays size={14} />{daysToExpiry === 0 ? '今天到期' : `还有 ${daysToExpiry} 天到期`}</div>}
        </> : <><strong className="membership-plan-name">尚未开通会员卡</strong><div className="membership-card-meta">开卡后可按门诊规则享受等级折扣与积分权益</div></>}
        {upcoming && <div className="membership-upcoming">待生效：{upcoming.planName} · {upcoming.startDate} 开始</div>}
        <div className="membership-card-actions">
          <Button size="sm" variant="primary" icon={<Plus size={15} />} onClick={() => setCardDialog(active || upcoming ? 'RENEW' : 'CREATE')}>{active || upcoming ? '续费 / 续期' : '开通会员卡'}</Button>
          {outstandingFen > 0 && <Button size="sm" icon={<ReceiptText size={14} />} onClick={() => openCharge()}>去收款 ¥{formatMoneyFen(outstandingFen)}</Button>}
          {active && canManage && <Button size="sm" variant="ghost" onClick={() => { setCancelling(active); setCancelReason(''); }}>取消会员</Button>}
        </div>
      </div>
      <div className="membership-wallet-card">
        <div className="membership-card-top"><span><WalletCards size={17} /> 储值与积分</span></div>
        <MemberBalanceSummary account={account} />
        <div className="membership-card-actions">
          <Button size="sm" variant="primary" onClick={() => setRechargeOpen(true)}>储值充值</Button>
          {canManage && <Button size="sm" onClick={() => setPointsOpen(true)}>积分调整</Button>}
        </div>
      </div>
    </div>

    <div className="member-next-strip" aria-label="会员待办与快捷入口">
      <button type="button" className="member-next-item debt" onClick={() => outstandingBills.length && setHistoryTab('SETTLEMENTS')}>
        <span className="member-next-icon"><ReceiptText size={17} /></span>
        <span><small>待收欠费</small><strong>¥{formatMoneyFen(outstandingFen)}</strong><em>{outstandingBills.length ? `${outstandingBills.length} 张账单待收款` : '暂无待收账单'}</em></span>
        {!!outstandingBills.length && <ArrowRight size={14} />}
      </button>
      <button type="button" className="member-next-item coupon" onClick={() => setHistoryTab('COUPONS')}>
        <span className="member-next-icon"><Gift size={17} /></span>
        <span><small>有效优惠券</small><strong>{usableCoupons.length} 张</strong><em>{usableCoupons.length ? '门槛与项目适用性以收费页为准' : '暂无未使用且在有效期内的券'}</em></span>
        <ArrowRight size={14} />
      </button>
      <button type="button" className="member-next-item" onClick={() => setRechargeOpen(true)}>
        <span className="member-next-icon"><WalletCards size={17} /></span>
        <span><small>储值余额</small><strong>¥{formatMoneyFen(account?.balanceFen ?? 0)}</strong><em>充值与余额消费逐笔可查</em></span>
        <ArrowRight size={14} />
      </button>
      <button type="button" className="member-next-item" onClick={goToFinance}>
        <span className="member-next-icon"><ReceiptText size={17} /></span>
        <span><small>完整收费记录</small><strong>账单与流水</strong><em>查看收费总览、减免和冲正</em></span>
        <ArrowRight size={14} />
      </button>
    </div>

    {outstandingBills.length > 0 && <div className="member-outstanding-list" ref={outstandingRef}>
      <div className="member-section-title"><strong>待收账单{showAllBills ? `（全部 ${outstandingBills.length} 张）` : ''}</strong><span>点击账单直接收款；用券后所选项目需一次结清</span></div>
      {(showAllBills ? outstandingBills : outstandingBills.slice(0, 3)).map(({ bill, outstandingFen: amount }) => <div key={bill.id} className="member-outstanding-row">
        <div><strong>{bill.billNo}</strong><small>{bill.openedAt?.slice(0, 10) ?? bill.issuedAt} · {bill.items.length} 个项目</small></div>
        <span>待收 <b>¥{formatMoneyFen(amount)}</b></span>
        <Button size="sm" variant="primary" onClick={() => openCharge(bill.id, checkoutCouponId ?? undefined)}>收款</Button>
      </div>)}
      {outstandingBills.length > 3 && !showAllBills && <button type="button" className="member-more-bills" onClick={() => setShowAllBills(true)}>还有 {outstandingBills.length - 3} 张待收账单，展开选择 <ArrowRight size={13} /></button>}
    </div>}

    <div className="card membership-history-card">
      <div className="membership-history-header">
        <div className="tabs" role="tablist">
          {([['LEDGER', '余额 / 积分流水'], ['COUPONS', '优惠券'], ['SETTLEMENTS', '收款与冲正'], ['CARDS', '会员卡历史']] as const).map(([key, label]) => <button key={key} type="button" role="tab" aria-selected={historyTab === key} className={`tab${historyTab === key ? ' active' : ''}`} onClick={() => setHistoryTab(key)}>{label}</button>)}
        </div>
        <Button size="sm" variant="ghost" icon={<RefreshCw size={14} />} onClick={() => void load()}>刷新</Button>
      </div>
      {loading ? <div className="table-loading">正在读取会员记录…</div> : <>
        {historyTab === 'LEDGER' && (ledger.length ? <div className="table-scroll"><table className="data-table compact-table"><thead><tr><th>时间</th><th>类型</th><th>说明</th><th className="numeric">余额变动</th><th className="numeric">积分变动</th><th className="numeric">交易后余额 / 积分</th></tr></thead><tbody>
          {ledger.map((entry) => <tr key={entry.id}><td className="nowrap">{entry.occurredAt.replace('T', ' ').slice(0, 16)}</td><td><Badge tone={entry.kind.includes('REFUND') || entry.kind === 'POINTS_RETURN' ? 'green' : entry.kind.includes('REVOKE') || entry.kind === 'POINTS_REDEEM' ? 'orange' : 'blue'}>{MEMBER_LEDGER_LABELS[entry.kind]}</Badge></td><td className="membership-note-cell" title={entry.note}>{entry.note || '—'}</td><td className={`numeric ${entry.balanceChangeFen > 0 ? 'text-green' : entry.balanceChangeFen < 0 ? 'text-red' : ''}`}>{entry.balanceChangeFen ? `${entry.balanceChangeFen > 0 ? '+' : ''}${formatMoneyFen(entry.balanceChangeFen)}` : '—'}</td><td className={`numeric ${entry.pointsChange > 0 ? 'text-green' : entry.pointsChange < 0 ? 'text-red' : ''}`}>{entry.pointsChange ? `${entry.pointsChange > 0 ? '+' : ''}${entry.pointsChange}` : '—'}</td><td className="numeric nowrap">¥{formatMoneyFen(entry.balanceAfterFen)} / {entry.pointsAfter}</td></tr>)}
        </tbody></table></div> : <EmptyState compact title="暂无余额或积分流水" description="充值、余额消费和积分变动会逐笔记录在这里。" />)}
        {historyTab === 'COUPONS' && <PatientCouponList
          coupons={coupons}
          templates={couponTemplates}
          filter={couponFilter}
          onFilterChange={setCouponFilter}
          onCharge={(couponId) => openCharge(undefined, couponId)}
          onViewBills={goToFinance}
        />}
        {historyTab === 'SETTLEMENTS' && (settlements.length ? <div className="table-scroll"><table className="data-table compact-table"><thead><tr><th>收款时间</th><th>结算单号</th><th>支付构成</th><th className="numeric">实际支付 / 券抵</th><th className="numeric">获得积分</th><th>状态</th><th>操作</th></tr></thead><tbody>
          {settlements.map((settlement) => <tr key={settlement.id} className={settlement.status === 'REVERSED' ? 'row-reversed' : ''}><td className="nowrap">{settlement.occurredAt.replace('T', ' ').slice(0, 16)}</td><td className="mono">{settlement.settlementNo}</td><td>{settlementPaymentLabel(settlement)}</td><td className="numeric">¥{formatMoneyFen(settlement.totalFen - (settlement.couponDiscountFen ?? 0))}{!!settlement.couponDiscountFen && <div className="table-subtext">券抵 ¥{formatMoneyFen(settlement.couponDiscountFen)}</div>}</td><td className="numeric">{settlement.pointsEarned}</td><td>{settlement.status === 'REVERSED' ? <Badge tone="red">已冲正</Badge> : <Badge tone="green">有效</Badge>}</td><td>{settlement.status === 'ACTIVE' && canManage ? <Button size="sm" variant="link" icon={<RotateCcw size={13} />} onClick={() => { setReversing(settlement); setReverseReason(''); }}>退费冲正</Button> : <span className="text-muted">{settlement.reversalReason || '—'}</span>}</td></tr>)}
        </tbody></table></div> : <EmptyState compact title="暂无结算批次" description="每次收款都会生成可追溯批次，支持管理员整批冲正。" />)}
        {historyTab === 'CARDS' && (memberships.length ? <div className="table-scroll"><table className="data-table compact-table"><thead><tr><th>会员卡</th><th>等级</th><th>有效期</th><th className="numeric">卡费</th><th>类型</th><th>状态</th></tr></thead><tbody>
          {memberships.map((card) => <tr key={card.id}><td><strong>{card.planName}</strong>{card.packageDiscountPercent !== undefined && <div className="table-subtext">指定套餐 · {card.packageDiscountPercent < 100 ? `${card.packageDiscountPercent}% 折扣` : '无优惠折扣'}</div>}{card.note && <div className="table-subtext">{card.note}</div>}</td><td>{MEMBERSHIP_LEVEL_LABELS[card.level]}</td><td className="nowrap">{card.startDate} 至 {card.endDate}</td><td className="numeric">¥{formatMoneyFen(card.feeFen)}</td><td>{card.isRenewal ? '续费' : '新开卡'}</td><td><MembershipBadge membership={card} /></td></tr>)}
        </tbody></table></div> : <EmptyState compact title="暂无会员卡记录" />)}
      </>}
    </div>

    <div className="membership-patient-link"><Button variant="link" size="sm" onClick={() => navigate(`/patients/${patient.id}`)}>查看患者完整档案</Button>{onPatientChange && <span className="text-muted">当前患者：{patient.name}</span>}</div>

    <MembershipCardDialog open={!!cardDialog} patient={patient} mode={cardDialog ?? 'CREATE'} onClose={() => setCardDialog(null)} onSaved={reloadAfterMutation} />
    <CheckoutModal billId={checkoutBillId} initialCouponInstanceId={checkoutCouponId} onClose={() => { setCheckoutBillId(null); setCheckoutCouponId(null); void reloadAfterMutation(); }} />
    <RechargeDialog open={rechargeOpen} patient={patient} onClose={() => setRechargeOpen(false)} onSaved={reloadAfterMutation} />
    <PointsAdjustDialog open={pointsOpen} patient={patient} onClose={() => setPointsOpen(false)} onSaved={reloadAfterMutation} />
    <Modal open={!!cancelling} onClose={() => setCancelling(undefined)} title="取消会员卡" width={460} footer={<><Button onClick={() => setCancelling(undefined)}>保留会员卡</Button><Button variant="danger" loading={actionLoading} onClick={confirmCancel}>确认取消</Button></>}>
      <p>取消后该卡立即失去会员权益，历史开卡、充值、消费和积分记录不会删除。已收卡费如需退回，请另在财务流水中登记患者退款。</p>
      <Field label="取消原因" required><textarea className="form-control" rows={3} value={cancelReason} onChange={(event) => setCancelReason(event.target.value)} /></Field>
    </Modal>
    <Modal open={!!reversing} onClose={() => setReversing(undefined)} title="退费并冲正原结算" width={540} footer={<><Button onClick={() => setReversing(undefined)}>取消</Button><Button variant="danger" loading={actionLoading} onClick={confirmReverse}>确认退费冲正</Button></>}>
      {reversing && <div className="reversal-warning">
        <strong>{reversing.settlementNo} · 原核销 ¥{formatMoneyFen(reversing.totalFen)}（实际支付 ¥{formatMoneyFen(reversing.totalFen - (reversing.couponDiscountFen ?? 0))}）</strong>
        <ul><li>恢复应收单及对应项目未收金额，已核销项目需重新核对。</li><li>现金/移动支付 ¥{formatMoneyFen(reversing.cashFen)} 登记患者退款，请核对实际原路退回。</li><li>储值余额 ¥{formatMoneyFen(reversing.balanceFen)} 退回账户；返还使用的 {reversing.pointsUsed} 积分，并扣回本次赠送的 {reversing.pointsEarned} 积分。</li>{!!reversing.couponDiscountFen && <li>本批次券抵 ¥{formatMoneyFen(reversing.couponDiscountFen)}：冲正后有效券恢复为未使用；若已过期则作废且不恢复，不退还现金。</li>}<li>原流水保留并标记作废，不删除历史记录；每批仅可冲正一次。</li></ul>
      </div>}
      <Field label="退费冲正原因" required><textarea className="form-control" rows={2} value={reverseReason} onChange={(event) => setReverseReason(event.target.value)} /></Field>
    </Modal>
  </div>;
}

/** 独立会员中心使用：先选择/定位患者，再渲染统一会员工作台。 */
export function MemberPatientWorkspace({ patients }: { patients: Patient[] }) {
  const [patientId, setPatientId] = useState('');
  const selected = patients.find((patient) => patient.id === patientId);
  return <div className="member-workspace-picker card">
    <div className="member-picker-title"><Search size={17} /><strong>查询患者会员账户</strong></div>
    <PatientSelect value={patientId} onChange={(id) => setPatientId(id ?? '')} placeholder="输入姓名、病历号或手机号搜索患者" />
    {selected ? <MembershipPanel patient={selected} /> : <EmptyState compact title="请选择患者" description="选择后可开卡、续费、充值、调整积分并查看完整流水。" />}
  </div>;
}

export function MemberRulesDialog({ open, settings, onClose, onSaved }: {
  open: boolean; settings: MemberSettings; onClose: () => void; onSaved: (settings: MemberSettings) => void;
}) {
  const { currentUser } = useSession();
  const { toast } = useToast();
  const [draft, setDraft] = useState<MemberSettings>(settings);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => { if (open) { setDraft(settings); setError(''); } }, [open, settings]);
  const updateLevel = (level: MembershipLevel, field: 'discountPercent' | 'pointsMultiplier', value: number) => {
    setDraft((old) => ({ ...old, levels: { ...old.levels, [level]: { ...old.levels[level], [field]: value } } }));
  };
  const submit = async () => {
    if (!currentUser) return;
    setSaving(true); setError('');
    try { const saved = await saveMemberSettings(draft, currentUser.id); toast('会员权益规则已保存，仅影响之后的划价与收款。'); onSaved(saved); onClose(); }
    catch (reason) { setError(reason instanceof Error ? reason.message : '保存规则失败。'); }
    finally { setSaving(false); }
  };
  return <Modal open={open} onClose={onClose} title="会员等级与积分规则" description="默认不打折、不启用积分；修改只影响之后的新划价和新收款。" width={720}
    footer={<><Button onClick={onClose}>取消</Button><Button variant="primary" loading={saving} onClick={submit}>保存规则</Button></>}>
    <div className="table-scroll"><table className="data-table"><thead><tr><th>会员等级</th><th>划价折扣（%）</th><th>积分倍率</th></tr></thead><tbody>
      {MEMBERSHIP_LEVELS.map((level) => <tr key={level}><td><strong>{MEMBERSHIP_LEVEL_LABELS[level]}</strong></td><td><input type="number" min={0} max={100} step="0.01" className="form-control member-rule-input" value={draft.levels[level].discountPercent} onChange={(event) => updateLevel(level, 'discountPercent', Number(event.target.value))} /></td><td><input type="number" min={0} max={100} step="0.1" className="form-control member-rule-input" value={draft.levels[level].pointsMultiplier} onChange={(event) => updateLevel(level, 'pointsMultiplier', Number(event.target.value))} /></td></tr>)}
    </tbody></table></div>
    <div className="form-grid two-columns member-rules-fields">
      <label className="checkbox-row"><input type="checkbox" checked={draft.earnEnabled} onChange={(event) => setDraft({ ...draft, earnEnabled: event.target.checked })} /><span>启用消费积分</span></label>
      <Field label="每实际支付 1 元获得基础积分" hint="按现金 + 储值余额的治疗收款计算，再乘等级倍率；积分抵扣部分不重复赠送。"><input type="number" min={0} max={100} step="0.1" className="form-control" value={draft.pointsPerYuan} onChange={(event) => setDraft({ ...draft, pointsPerYuan: Number(event.target.value) })} /></Field>
      <label className="checkbox-row"><input type="checkbox" checked={draft.redeemEnabled} onChange={(event) => setDraft({ ...draft, redeemEnabled: event.target.checked })} /><span>启用积分抵扣</span></label>
      <Field label="多少积分抵 1 元"><input type="number" min={1} step={1} className="form-control" value={draft.pointsPerYuanForRedemption} onChange={(event) => setDraft({ ...draft, pointsPerYuanForRedemption: Number(event.target.value) })} /></Field>
      <Field label="单笔积分抵扣上限（%）" hint="占本次所选项目收款合计的比例；100% 表示可全额抵扣。"><input type="number" min={0} max={100} step={1} className="form-control" value={draft.maxRedeemPercent} onChange={(event) => setDraft({ ...draft, maxRedeemPercent: Number(event.target.value) })} /></Field>
    </div>
    {error && <div className="form-error">{error}</div>}
  </Modal>;
}

function PatientCouponList({ coupons, templates, filter, onFilterChange, onCharge, onViewBills }: {
  coupons: CouponInstance[];
  templates: CouponTemplate[];
  filter: 'AVAILABLE' | 'ALL';
  onFilterChange: (filter: 'AVAILABLE' | 'ALL') => void;
  onCharge: (couponId?: string) => void;
  onViewBills: () => void;
}) {
  const today = todayLocal();
  const rows = useMemo(() => [...coupons].sort((a, b) => b.issuedAt.localeCompare(a.issuedAt)), [coupons]);
  const templateMap = useMemo(() => new Map(templates.map((template) => [template.id, template])), [templates]);
  const statusOf = (coupon: CouponInstance) => {
    if (coupon.status === 'USED') return '已使用';
    if (coupon.status === 'VOID') return '已作废';
    if (coupon.validUntil < today) return '已过期';
    if (coupon.validFrom > today) return '未生效';
    const template = templateMap.get(coupon.templateId);
    if (!template?.active || template.deletedAt) return '已停用';
    return '可使用';
  };
  const available = rows.filter((coupon) => statusOf(coupon) === '可使用');
  const visible = filter === 'AVAILABLE' ? available : rows;
  return <div className="patient-coupon-wrap">
    <div className="patient-coupon-toolbar">
      <div className="tabs" role="tablist" aria-label="患者券包筛选">
        <button type="button" role="tab" aria-selected={filter === 'AVAILABLE'} className={`tab${filter === 'AVAILABLE' ? ' active' : ''}`} onClick={() => onFilterChange('AVAILABLE')}>有效期内 {available.length}</button>
        <button type="button" role="tab" aria-selected={filter === 'ALL'} className={`tab${filter === 'ALL' ? ' active' : ''}`} onClick={() => onFilterChange('ALL')}>全部记录 {rows.length}</button>
      </div>
      <Button size="sm" variant="primary" icon={<ReceiptText size={13} />} onClick={() => onCharge()}>去收费使用</Button>
    </div>
    {visible.length ? <div className="coupon-patient-grid">{visible.map((coupon) => {
      const status = statusOf(coupon);
      const tone = status === '可使用' ? 'green' : status === '未生效' ? 'blue' : status === '已使用' ? 'blue' : 'gray';
      return <div className={`patient-coupon-card status-${status}`} key={coupon.id}>
        <div><strong>{coupon.templateName}</strong><Badge tone={tone}>{status}</Badge></div>
        <b>{coupon.rule.kind === 'CASH' ? `¥${formatMoneyFen(coupon.rule.amountFen ?? 0)}` : `${coupon.rule.discountPercent}%`}</b>
        <span>{coupon.rule.minSpendFen ? `适用项目满 ¥${formatMoneyFen(coupon.rule.minSpendFen)} 可用` : '无门槛 · 按适用项目未收金额抵扣'}</span>
        <small>{coupon.validFrom} 至 {coupon.validUntil}</small>
        <small>{coupon.rule.scope.mode === 'ALL' ? '全部治疗项目' : coupon.rule.scope.mode === 'CATEGORIES' ? `分类：${coupon.rule.scope.categories?.join('、')}` : `指定 ${coupon.rule.scope.treatmentItemIds?.length ?? coupon.rule.scope.items?.length ?? 0} 个项目`}</small>
        <small>{coupon.issuanceReason || ({ MANUAL: '手动发放', PLAN: '会员套餐赠送', BIRTHDAY: '生日关怀', CUMULATIVE: '累计达标', SYSTEM: '系统发放' }[coupon.sourceType])}</small>
        {status === '可使用' && <button type="button" className="patient-coupon-use" onClick={() => onCharge(coupon.id)}>去收费核对适用性 <ArrowRight size={12} /></button>}
        {coupon.usedAt && <small>核销：{coupon.usedAt.replace('T', ' ').slice(0, 16)}</small>}
        {coupon.voidReason && <small>{coupon.voidReason}</small>}
      </div>;
    })}</div> : <EmptyState
      compact
      title={rows.length ? '没有有效期内的优惠券' : '暂无优惠券'}
      description={rows.length ? '可切换到“全部记录”查看已使用、未生效、已停用或已过期的券；账单是否可用以收费页校验为准。' : '可在设置 → 会员管理 → 优惠券与自动发放中发放，或通过会员套餐开卡赠送。'}
      action={rows.length ? <Button size="sm" onClick={() => onFilterChange('ALL')}>查看全部记录</Button> : <Button size="sm" onClick={onViewBills}>先查看待收账单</Button>}
    />}
    <div className="patient-coupon-footnote">收费时每批次最多使用一张；选券后，所勾选项目需按券后金额一次结清。冲正会保留原记录，有效券恢复，已过期券不恢复。</div>
  </div>;
}

export function MemberRulesButton({ onSaved }: { onSaved?: (settings: MemberSettings) => void }) {
  const { currentUser, can } = useSession();
  const [settings, setSettings] = useState<MemberSettings>();
  const [open, setOpen] = useState(false);
  useEffect(() => { if (open) void getMemberSettings().then(setSettings); }, [open]);
  if (!can('action.memberManage')) return null;
  return <>{settings && <MemberRulesDialog open={open} settings={settings} onClose={() => setOpen(false)} onSaved={(next) => { setSettings(next); onSaved?.(next); }} />}<Button icon={<Settings2 size={16} />} onClick={() => setOpen(true)}>权益与积分规则</Button></>;
}

export function useMemberAccount(patientId?: string) {
  const [account, setAccount] = useState<MemberAccount>();
  const [settings, setSettings] = useState<MemberSettings>();
  const [membership, setMembership] = useState<Membership>();
  const refresh = useCallback(async () => {
    if (!patientId) { setAccount(undefined); setMembership(undefined); return; }
    const [nextAccount, rows, nextSettings] = await Promise.all([
      getMemberAccount(patientId), db.memberships.where('patientId').equals(patientId).toArray(), getMemberSettings(),
    ]);
    setAccount(nextAccount); setMembership(currentMembership(rows)); setSettings(nextSettings);
  }, [patientId]);
  useEffect(() => { void refresh(); }, [refresh]);
  return useMemo(() => ({ account, settings, membership, refresh }), [account, settings, membership, refresh]);
}
