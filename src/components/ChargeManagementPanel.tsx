import React, { useMemo, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { HelpCircle, Plus, RotateCcw, Search } from 'lucide-react';
import { db } from '@/data/db';
import type { Encounter, FinanceTransaction } from '@/domain/types';
import { formatDate } from '@/services/id';
import {
  categoryLabel, FINANCE_PAYMENT_LABELS, formatMoneyFen,
} from '@/services/financeService';
import {
  Badge, Button, Card, EmptyState, Metric, Modal, Notice, useToast,
} from '@/components/ui';
import { DateTimePicker } from '@/components/DateTimePicker';
import { CheckoutModal } from '@/pages/CheckoutPage';
import { useSession } from '@/services/session';
import { reverseMemberSettlement } from '@/services/memberWalletService';
import type { MemberSettlement } from '@/domain/types';

type BillStatus = 'PENDING' | 'COMPLETED' | 'DEBT';

const BILL_STATUS_LABELS: Record<BillStatus, string> = {
  PENDING: '待收费',
  COMPLETED: '完结',
  DEBT: '欠费',
};
const BILL_STATUS_TONES: Record<BillStatus, 'orange' | 'green' | 'red'> = {
  PENDING: 'orange',
  COMPLETED: 'green',
  DEBT: 'red',
};

interface BillRow {
  encounter: Encounter;
  billNo: string;
  status: BillStatus;
  doctorName: string;
  incomeFen: number;
  transactions: FinanceTransaction[];
  receivableId?: string;
  receivableNo?: string;
  totalFen?: number;
  discountFen?: number;
  receivedFen?: number;
  couponDiscountFen?: number;
  outstandingFen?: number;
}

/** 由就诊主键稳定派生出账单展示号（BI 前缀），仅为展示标识，不额外落库。 */
function billNoFromEncounter(id: string): string {
  const compact = id.replace(/[^a-z0-9]/gi, '').toUpperCase();
  return `BI${compact.slice(-16).padStart(16, '0')}`;
}

export function ChargeManagementPanel({
  patientId, onAddCharge,
}: {
  patientId: string;
  onAddCharge: () => void;
}) {
  const { toast } = useToast();
  const { currentUser, can } = useSession();
  const canReverseSettlement = can('action.chargeReverse');
  const [checkoutBillId, setCheckoutBillId] = useState<string | null>(null);
  const memberAccount = useLiveQuery(() => db.memberAccounts.where('patientId').equals(patientId).first(), [patientId]);
  const settlements = useLiveQuery(() => db.memberSettlements.where('patientId').equals(patientId).toArray(), [patientId]) ?? [];
  const [reversing, setReversing] = useState<MemberSettlement | null>(null);
  const [reverseReason, setReverseReason] = useState('');
  const [reverseSaving, setReverseSaving] = useState(false);
  const encounters = useLiveQuery(
    () => db.encounters.where('patientId').equals(patientId).reverse().sortBy('scheduledAt'),
    [patientId],
  ) ?? [];
  const finances = useLiveQuery(
    () => db.financeTransactions.where('patientId').equals(patientId).toArray(),
    [patientId],
  ) ?? [];
  const receivables = useLiveQuery(
    () => db.receivables.where('patientId').equals(patientId).toArray(),
    [patientId],
  ) ?? [];
  const users = useLiveQuery(() => db.users.toArray(), [], []) ?? [];

  const [statusDraft, setStatusDraft] = useState('ALL');
  const [fromDraft, setFromDraft] = useState('');
  const [toDraft, setToDraft] = useState('');
  const [applied, setApplied] = useState<{ status: string; from: string; to: string }>({
    status: 'ALL', from: '', to: '',
  });
  const [detail, setDetail] = useState<BillRow | null>(null);

  const userMap = useMemo(() => new Map(users.map((user) => [user.id, user])), [users]);

  // 指标：按患者全部有效流水汇总，不受表格筛选影响。
  const totals = useMemo(() => {
    let income = 0;
    let refund = 0;
    finances.forEach((item) => {
      if (item.status !== 'ACTIVE') return;
      if (item.type === 'INCOME' && item.category !== 'MEMBERSHIP_RECHARGE' && item.category !== 'MEMBERSHIP_FEE') income += item.amountFen;
      else if (item.type === 'EXPENSE' && item.category === 'REFUND') refund += item.amountFen;
    });
    return { income, refund };
  }, [finances]);

  const billingTotals = useMemo(() => {
    const active = receivables.filter((bill) => !bill.deletedAt && bill.status !== 'VOID');
    return active.reduce((sum, bill) => ({
      receivable: sum.receivable + bill.totalFen,
      discount: sum.discount + (bill.discountFen ?? 0),
      received: sum.received + bill.receivedFen,
      coupon: sum.coupon + (bill.couponDiscountFen ?? 0),
      outstanding: sum.outstanding + Math.max(0, bill.totalFen - bill.receivedFen),
    }), { receivable: 0, discount: 0, received: 0, coupon: 0, outstanding: 0 });
  }, [receivables]);
  const hasReceivables = receivables.some((bill) => !bill.deletedAt && bill.status !== 'VOID');

  // 账单行：以非取消就诊为粒度，汇总该就诊关联的有效财务流水。
  const bills = useMemo<BillRow[]>(() => {
    const byEncounter = new Map<string, FinanceTransaction[]>();
    const byReceivable = new Map<string, FinanceTransaction[]>();
    finances.forEach((item) => {
      if (item.status !== 'ACTIVE' || !item.referenceNo) return;
      if (item.receivableId) {
        const billList = byReceivable.get(item.receivableId) ?? [];
        billList.push(item);
        byReceivable.set(item.receivableId, billList);
      }
      const list = byEncounter.get(item.referenceNo) ?? [];
      list.push(item);
      byEncounter.set(item.referenceNo, list);
    });
    const receivableByEncounter = new Map<string, typeof receivables[number]>();
    receivables.forEach((bill) => {
      if (!bill.encounterId || bill.deletedAt || bill.status === 'VOID') return;
      const current = receivableByEncounter.get(bill.encounterId);
      if (!current || current.createdAt < bill.createdAt) receivableByEncounter.set(bill.encounterId, bill);
    });
    return encounters
      .filter((encounter) => encounter.status !== 'CANCELLED')
      .map((encounter) => {
        const receivable = receivableByEncounter.get(encounter.id);
        const linkedTransactions = receivable ? byReceivable.get(receivable.id) : undefined;
        const transactions = linkedTransactions ?? byEncounter.get(encounter.id) ?? [];
        const income = transactions
          .filter((item) => item.type === 'INCOME' && item.category !== 'MEMBERSHIP_RECHARGE' && item.category !== 'MEMBERSHIP_FEE')
          .reduce((sum, item) => sum + item.amountFen, 0);
        const outstanding = receivable
          ? Math.max(0, receivable.totalFen - receivable.receivedFen)
          : undefined;
        const status: BillStatus = receivable
          ? outstanding === 0 ? 'COMPLETED' : receivable.receivedFen > 0 ? 'DEBT' : 'PENDING'
          : income > 0 ? 'COMPLETED' : 'PENDING';
        return {
          encounter,
          billNo: receivable?.billNo ?? billNoFromEncounter(encounter.id),
          status,
          doctorName: userMap.get(encounter.dentistId)?.name ?? '—',
          incomeFen: income,
          transactions,
          receivableId: receivable?.id,
          receivableNo: receivable?.billNo,
          totalFen: receivable?.totalFen,
          discountFen: receivable?.discountFen,
          receivedFen: receivable?.receivedFen,
          couponDiscountFen: receivable?.couponDiscountFen,
          outstandingFen: outstanding,
        };
      });
  }, [encounters, finances, receivables, userMap]);

  const filtered = useMemo(() => bills.filter((row) => {
    if (applied.status !== 'ALL' && row.status !== applied.status) return false;
    const day = row.encounter.scheduledAt.slice(0, 10);
    if (applied.from && day < applied.from) return false;
    if (applied.to && day > applied.to) return false;
    return true;
  }), [bills, applied]);

  const applyFilters = () => setApplied({ status: statusDraft, from: fromDraft, to: toDraft });
  const resetFilters = () => {
    setStatusDraft('ALL');
    setFromDraft('');
    setToDraft('');
    setApplied({ status: 'ALL', from: '', to: '' });
  };
  const openHelp = () => toast(
    '应收、减免和欠费来自划价生成的应收单；累计核销包含现金、余额、积分和优惠券，财务实收不含券减免。欠费按应收减累计核销计算；未生成应收单的历史就诊不倒推应收或欠费。',
    'info',
  );

  return (
    <section className="charge-overview">
      <div className="charge-overview-header">
        <div className="charge-overview-title"><i className="charge-overview-dot" />收费总览</div>
        <button type="button" className="charge-help-link" onClick={openHelp}>
          <HelpCircle size={14} />帮助指导
        </button>
      </div>

      <div className="metric-grid six charge-metric-grid">
        <Metric label="应收金额" value={hasReceivables ? formatMoneyFen(billingTotals.receivable, true) : <span className="charge-unknown">未核算</span>} unit={hasReceivables ? '元' : undefined} hint={hasReceivables ? '划价应收单合计' : '暂无划价应收单'} />
        <Metric label="减免金额" value={hasReceivables ? formatMoneyFen(billingTotals.discount, true) : <span className="charge-unknown">未核算</span>} unit={hasReceivables ? '元' : undefined} hint={hasReceivables ? '项目及整单优惠合计' : '暂无划价减免记录'} />
        <Metric label="治疗实收（不含券）" value={hasReceivables ? formatMoneyFen(Math.max(0, billingTotals.received - billingTotals.coupon), true) : formatMoneyFen(totals.income, true)} unit="元" hint={`累计核销 ¥${formatMoneyFen(billingTotals.received, true)} · 券抵 ¥${formatMoneyFen(billingTotals.coupon, true)}；含余额/积分，不含充值卡费`} />
        <Metric label="退费金额" value={formatMoneyFen(totals.refund, true)} unit="元" hint="患者退款流水合计" />
        <Metric label="欠费金额" value={hasReceivables ? formatMoneyFen(billingTotals.outstanding, true) : '未核算'} tone="red" unit={hasReceivables ? '元' : undefined} hint={hasReceivables ? '应收单尚未收取的余额' : '暂无划价应收单'} />
        <Metric label="储值卡余额" value={formatMoneyFen(memberAccount?.balanceFen ?? 0, true)} unit="元" hint={`可用积分 ${memberAccount?.points ?? 0}；充值与消费见会员管理`} />
      </div>

      <Notice tone="gray">
        应收、减免和欠费按<strong>划价生成的应收单</strong>统计；累计核销包含现金、储值余额、积分和优惠券，财务实收不含券减免，实际现金流仅统计现金/移动支付与退款。尚未生成应收单的历史就诊，其应收、减免和欠费仍标注「— / 未核算」，不依据实收倒推。
      </Notice>

      <div className="charge-toolbar">
        <Button variant="primary" icon={<Plus size={15} />} onClick={onAddCharge}>新增收费</Button>
        <div className="charge-filters">
          <div className="charge-filter-item">
            <span>状态</span>
            <div className="charge-status-filters" role="group" aria-label="账单状态筛选">
              {([
                ['PENDING', '待收费'],
                ['COMPLETED', '完结'],
                ['DEBT', '欠费'],
              ] as const).map(([value, label]) => (
                <button
                  key={value}
                  type="button"
                  className={statusDraft === value ? 'is-active' : ''}
                  aria-pressed={statusDraft === value}
                  onClick={() => setStatusDraft((current) => current === value ? 'ALL' : value)}
                >
                  {label}
                  {statusDraft === value && <i aria-hidden="true">×</i>}
                </button>
              ))}
            </div>
          </div>
          <label className="charge-filter-item">
            <span>就诊日期</span>
            <span className="charge-date-range">
              <DateTimePicker trigger="input" className="input" value={fromDraft} max={toDraft || undefined} onChange={(next) => setFromDraft(next)} aria-label="就诊开始日期" />
              <em>至</em>
              <DateTimePicker trigger="input" className="input" value={toDraft} min={fromDraft || undefined} onChange={(next) => setToDraft(next)} aria-label="就诊结束日期" />
            </span>
          </label>
          <Button size="sm" variant="primary" icon={<Search size={13} />} onClick={applyFilters}>查询</Button>
          <Button size="sm" variant="ghost" icon={<RotateCcw size={13} />} onClick={resetFilters}>重置</Button>
        </div>
      </div>

      <Card className="charge-bills-card">
        <div className="charge-table-wrap">
          <table className="data-table charge-bills-table">
          <thead>
            <tr>
              <th>账单编号</th>
              <th>就诊日期</th>
              <th>状态</th>
              <th>医生</th>
              <th className="numeric">应收金额</th>
              <th className="numeric">减免金额</th>
              <th className="numeric">实收金额</th>
              <th className="numeric">欠费金额</th>
              <th>操作</th>
            </tr>
          </thead>
          <tbody>
            {filtered.map((row) => (
              <tr key={row.encounter.id}>
                <td className="charge-mono">{row.billNo}</td>
                <td>{formatDate(row.encounter.scheduledAt, true)}</td>
                <td><Badge tone={BILL_STATUS_TONES[row.status]}>{BILL_STATUS_LABELS[row.status]}</Badge></td>
                <td>{row.doctorName}</td>
                <td className={`numeric${row.totalFen === undefined ? ' charge-na' : ''}`}>{row.totalFen === undefined ? '—' : formatMoneyFen(row.totalFen, true)}</td>
                <td className={`numeric${row.discountFen === undefined ? ' charge-na' : ''}`}>{row.discountFen === undefined ? '—' : formatMoneyFen(row.discountFen, true)}</td>
                <td className="numeric charge-received-amount">{formatMoneyFen(row.receivedFen ?? row.incomeFen, true)}{!!row.couponDiscountFen && <div className="table-subtext">券抵 {formatMoneyFen(row.couponDiscountFen, true)}</div>}</td>
                <td className={`numeric${row.outstandingFen === undefined ? ' charge-na' : row.outstandingFen > 0 ? ' charge-outstanding-amount' : ''}`}>{row.outstandingFen === undefined ? '—' : formatMoneyFen(row.outstandingFen, true)}</td>
                <td>
                  <div className="charge-actions">
                    {row.receivableId && (row.outstandingFen ?? 0) > 0 && (
                      <button
                        type="button"
                        className={`charge-action-button${row.status === 'DEBT' ? ' is-primary' : ''}`}
                        onClick={() => setCheckoutBillId(row.receivableId ?? null)}
                      >
                        {row.status === 'DEBT' ? '收欠费' : '收款'}
                      </button>
                    )}
                    <button type="button" className="charge-action-button" onClick={() => setDetail(row)}>费用记录</button>
                    <button type="button" className="charge-action-link charge-more" onClick={() => setDetail(row)}>详情</button>
                  </div>
                </td>
              </tr>
            ))}
            {!filtered.length && (
              <tr>
                <td colSpan={9}>
                  <EmptyState
                    compact
                    title={bills.length ? '当前筛选条件下没有账单' : '暂无就诊与收费记录'}
                    description={bills.length ? '请调整状态或就诊日期范围。' : '新建就诊并划价收费后，这里会生成账单。'}
                    action={!bills.length ? <Button size="sm" variant="primary" onClick={onAddCharge}>新增收费</Button> : undefined}
                  />
                </td>
              </tr>
            )}
          </tbody>
        </table>
        </div>
      </Card>

      <Modal
        open={!!detail}
        onClose={() => setDetail(null)}
        title={`账单 ${detail?.billNo ?? ''}`}
        width={720}
        description={detail ? `${formatDate(detail.encounter.scheduledAt, true)} · 医生 ${detail.doctorName}` : undefined}
      >
        {detail && (
          <>
            <div className="charge-detail-summary">
              <div><span>状态</span><Badge tone={BILL_STATUS_TONES[detail.status]}>{BILL_STATUS_LABELS[detail.status]}</Badge></div>
              <div><span>应收金额</span>{detail.totalFen === undefined ? <em className="charge-na-text">未核算</em> : <strong>{formatMoneyFen(detail.totalFen, true)} 元</strong>}</div>
              <div><span>减免金额</span>{detail.discountFen === undefined ? <em className="charge-na-text">未核算</em> : <strong>{formatMoneyFen(detail.discountFen, true)} 元</strong>}</div>
              <div><span>累计核销 / 其中券抵</span><strong className="charge-detail-income">{formatMoneyFen(detail.receivedFen ?? detail.incomeFen, true)} / {formatMoneyFen(detail.couponDiscountFen ?? 0, true)} 元</strong></div>
              <div><span>欠费金额</span>{detail.outstandingFen === undefined ? <em className="charge-na-text">未核算</em> : <strong className={detail.outstandingFen > 0 ? 'text-red' : ''}>{formatMoneyFen(detail.outstandingFen, true)} 元</strong>}</div>
            </div>
            <div className="card-header" style={{ marginTop: 16 }}>
              <div><div className="card-title">费用记录</div></div>
              <span className="card-extra">该就诊关联的财务流水</span>
            </div>
            <div className="charge-table-wrap" style={{ marginTop: 8 }}>
              <table className="data-table">
                <thead>
                  <tr>
                    <th>流水号</th><th>日期</th><th>类型</th><th>摘要</th><th>支付方式</th>
                    <th className="numeric">金额</th><th>状态 / 冲正</th>
                  </tr>
                </thead>
                <tbody>
                  {detail.transactions.length === 0 && (
                    <tr><td colSpan={7} style={{ textAlign: 'center', color: 'var(--text-3)', padding: 24 }}>该就诊暂无收费流水（待收费）。</td></tr>
                  )}
                  {detail.transactions.map((item) => (
                    <tr key={item.id}>
                      <td className="charge-mono">{item.transactionNo}</td>
                      <td>{item.occurredAt}</td>
                      <td><Badge tone={item.type === 'INCOME' ? 'green' : 'orange'}>{item.type === 'INCOME' ? '收入' : '退款'}</Badge></td>
                      <td>{item.summary || categoryLabel(item.category)}</td>
                      <td>{item.paymentMethodLabel || FINANCE_PAYMENT_LABELS[item.paymentMethod]}{item.cashEffect === false && <Badge tone="purple">非现金</Badge>}</td>
                      <td className={`numeric ${item.type === 'INCOME' ? 'text-green' : 'text-orange'}`}>{formatMoneyFen(item.amountFen, true)}</td>
                      <td>{item.status === 'ACTIVE' ? <Badge tone="green">有效</Badge> : <Badge tone="gray">已作废</Badge>}
                        {item.status === 'ACTIVE' && item.settlementId && canReverseSettlement && settlements.some((settlement) => settlement.id === item.settlementId && settlement.status === 'ACTIVE') && <Button size="sm" variant="link" icon={<RotateCcw size={12} />} onClick={() => { setReversing(settlements.find((settlement) => settlement.id === item.settlementId) ?? null); setReverseReason(''); }}>整批冲正</Button>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {detail.encounter.chiefComplaint && (
              <div style={{ marginTop: 12, color: 'var(--text-3)', fontSize: 12 }}>主诉：{detail.encounter.chiefComplaint}</div>
            )}
          </>
        )}
      </Modal>
      <Modal open={!!reversing} onClose={() => setReversing(null)} title="退费并冲正原结算" width={520}
        footer={<><Button onClick={() => setReversing(null)}>取消</Button><Button variant="danger" loading={reverseSaving} onClick={async () => {
          if (!reversing || !currentUser) return;
          if (!reverseReason.trim()) { toast('请填写退费冲正原因。', 'error'); return; }
          setReverseSaving(true);
          try {
            await reverseMemberSettlement({ settlementId: reversing.id, reason: reverseReason, actorId: currentUser.id });
            toast('已整批冲正，应收欠费及会员账户已恢复。'); setReversing(null); setDetail(null);
          } catch (error) { toast(error instanceof Error ? error.message : '冲正失败', 'error'); }
          finally { setReverseSaving(false); }
        }}>确认整批冲正</Button></>}>
        {reversing && <div className="reversal-warning"><strong>{reversing.settlementNo} · ¥{formatMoneyFen(reversing.totalFen, true)}</strong><p>恢复应收欠费 ¥{formatMoneyFen(reversing.totalFen)}；现金/移动支付退款 ¥{formatMoneyFen(reversing.cashFen)}，储值退回 ¥{formatMoneyFen(reversing.balanceFen)}，返还使用积分 {reversing.pointsUsed} 并扣回赠送积分 {reversing.pointsEarned}。原流水保留并作废，每批只能冲正一次。</p></div>}
        <div className="field"><span className="field-label">冲正原因<em>*</em></span><textarea className="form-control" rows={3} value={reverseReason} onChange={(event) => setReverseReason(event.target.value)} /></div>
      </Modal>
      <CheckoutModal billId={checkoutBillId} onClose={() => setCheckoutBillId(null)} />
    </section>
  );
}
