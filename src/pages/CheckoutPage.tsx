import { useEffect, useMemo, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { useNavigate } from 'react-router-dom';
import { Check, Plus, Printer, ReceiptText, Settings2, Trash2 } from 'lucide-react';
import { db } from '@/data/db';
import type { FinancePaymentMethod } from '@/domain/types';
import { VISIT_TYPE_LABELS } from '@/domain/labels';
import { CHARGE_KIND_LABELS, chargeDisplayGroup, resolveBillItemReceivedFen, summarizeChargeDisplayGroups } from '@/domain/chargePricing';
import { ageFromBirthDate, formatDate } from '@/services/id';
import { useSession } from '@/services/session';
import { formatMoneyFen, parseAmountToFen } from '@/services/financeService';
import {
  allocatePaymentSequentially, billOutstandingFen, itemOutstandingFen,
  normalizeLegacyReceived, receivableItemKey, receiveReceivablePaymentWithSettlement,
} from '@/services/checkoutService';
import { getMemberAccount, pointsDiscountForRedemption } from '@/services/memberWalletService';
import { getMemberSettings } from '@/services/membershipService';
import { getUsableCouponEvaluations } from '@/services/couponService';
import type { CouponInstance, MemberAccount, MemberSettings } from '@/domain/types';
import { Button, EmptyState, Modal, useToast } from '@/components/ui';
import { ToothQuadrantMap } from '@/components/ToothQuadrant';

function parseToothCodes(value?: string) {
  return value?.split(/[,，\s]+/).map((code) => code.trim()).filter(Boolean) ?? [];
}

const METHOD_TO_FINANCE: Record<string, FinancePaymentMethod> = {
  '现金': 'CASH',
  '微信': 'WECHAT',
  '支付宝': 'ALIPAY',
  '银行卡': 'BANK_CARD',
  '银行转账': 'BANK_TRANSFER',
  '医保': 'OTHER',
  '其他': 'OTHER',
};

interface PaymentRowDraft {
  key: string;
  methodName: string;
  amount: string;
}

interface ItemSelection {
  checked: boolean;
}

function newPayment(methodName: string, amountFen = 0): PaymentRowDraft {
  return {
    key: `pay-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    methodName,
    amount: amountFen > 0 ? (amountFen / 100).toFixed(2) : '',
  };
}

/**
 * 收费结算弹窗。所有业务页面共用，不改变底层应收单与财务流水数据。
 * billId 为空时不展示；关闭后由调用方清空。
 */
export function CheckoutModal({ billId, initialCouponInstanceId, onClose }: {
  billId?: string | null;
  /** 从患者券包进入时预选；最终可用性与抵扣金额仍由结算服务复核。 */
  initialCouponInstanceId?: string | null;
  onClose: () => void;
}) {
  const navigate = useNavigate();
  const { currentUser } = useSession();
  const { toast } = useToast();
  const open = !!billId;
  const billRaw = useLiveQuery(() => (billId ? db.receivables.get(billId) : undefined), [billId]);
  const patient = useLiveQuery(async () => (
    billRaw ? db.patients.get(billRaw.patientId) : undefined
  ), [billRaw?.patientId]);
  const encounter = useLiveQuery(async () => (
    billRaw?.encounterId ? db.encounters.get(billRaw.encounterId) : undefined
  ), [billRaw?.encounterId]);
  const users = useLiveQuery(() => db.users.toArray(), [], []) ?? [];
  const methods = useLiveQuery(() => db.chargeMethods.orderBy('sortOrder').toArray(), [], []) ?? [];
  const clinic = useLiveQuery(() => db.clinics.get('local-clinic'), []);

  const bill = useMemo(() => billRaw ? normalizeLegacyReceived(billRaw) : undefined, [billRaw]);
  const userMap = useMemo(() => new Map(users.map((user) => [user.id, user.name])), [users]);
  const [selections, setSelections] = useState<Record<string, ItemSelection>>({});
  const [payments, setPayments] = useState<PaymentRowDraft[]>([]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [initializedFor, setInitializedFor] = useState('');
  const [memberAccount, setMemberAccount] = useState<MemberAccount>();
  const [memberSettings, setMemberSettings] = useState<MemberSettings>();
  const [useBalance, setUseBalance] = useState(false);
  const [balanceAmount, setBalanceAmount] = useState('');
  const [usePoints, setUsePoints] = useState(false);
  const [pointsInput, setPointsInput] = useState('');
  const [idempotencyKey, setIdempotencyKey] = useState('');
  const [couponOptions, setCouponOptions] = useState<Array<{ coupon: CouponInstance; evaluation: Awaited<ReturnType<typeof getUsableCouponEvaluations>>[number]['evaluation'] }>>([]);
  const [selectedCouponId, setSelectedCouponId] = useState('');

  const rows = useMemo(() => bill?.items.map((item, index) => ({
    item,
    key: receivableItemKey(item, index),
    outstanding: itemOutstandingFen(item),
  })) ?? [], [bill]);

  const defaultMethod = methods.find((method) => method.name === '现金')?.name
    ?? methods[0]?.name ?? '现金';

  // 切换账单或关闭后再次打开时，清除上一次未提交的勾选与金额。
  useEffect(() => {
    setSelections({});
    setPayments([]);
    setInitializedFor('');
    setError('');
    setUseBalance(false); setBalanceAmount(''); setUsePoints(false); setPointsInput('');
    setSelectedCouponId(initialCouponInstanceId ?? ''); setCouponOptions([]);
    setIdempotencyKey(crypto.randomUUID());
  }, [billId, initialCouponInstanceId]);

  useEffect(() => {
    if (!billRaw?.patientId) { setMemberAccount(undefined); setMemberSettings(undefined); return; }
    void Promise.all([getMemberAccount(billRaw.patientId), getMemberSettings()]).then(([account, settings]) => {
      setMemberAccount(account); setMemberSettings(settings);
    }).catch(() => { setMemberAccount(undefined); });
  }, [billRaw?.patientId, billRaw?.receivedFen]);

  // 每次打开另一张账单，或该账单收款后余额变化时，重置为“全选未收项目、全额收款”。
  useEffect(() => {
    if (!bill || initializedFor === `${bill.id}:${bill.receivedFen}`) return;
    const next: Record<string, ItemSelection> = {};
    rows.forEach(({ key, outstanding }) => {
      next[key] = { checked: outstanding > 0 };
    });
    setSelections(next);
    const outstanding = billOutstandingFen(bill);
    setPayments(outstanding > 0 ? [newPayment(defaultMethod, outstanding)] : []);
    setError('');
    setInitializedFor(`${bill.id}:${bill.receivedFen}`);
  }, [bill, rows, defaultMethod, initializedFor]);

  const outstanding = bill ? billOutstandingFen(bill) : 0;
  const kindSummaries = useMemo(() => {
    const items = bill?.items ?? [];
    const receivedAmounts = resolveBillItemReceivedFen(items, bill?.receivedFen, bill?.totalFen);
    return summarizeChargeDisplayGroups(items.map((item) => ({
      kind: item.kind,
      originalFen: item.unitPriceFen * item.quantity,
      amountFen: item.amountFen,
      quantity: item.quantity,
    }))).map((group) => ({
      ...group,
      receivedFen: items.reduce((sum, item, index) => (
        chargeDisplayGroup(item.kind) === group.group ? sum + receivedAmounts[index] : sum
      ), 0),
      outstandingFen: items.reduce((sum, item, index) => (
        chargeDisplayGroup(item.kind) === group.group
          ? sum + Math.max(0, item.amountFen - receivedAmounts[index]) : sum
      ), 0),
    })).filter((group) => group.itemCount > 0);
  }, [bill]);
  const selectableRows = rows.filter(({ outstanding: itemOutstanding }) => itemOutstanding > 0);
  const allSelectableChecked = selectableRows.length > 0 && selectableRows.every(({ key }) => selections[key]?.checked);
  const selectedRows = rows.filter(({ key, outstanding: itemOutstanding }) => (
    selections[key]?.checked && itemOutstanding > 0
  ));
  const selectedOutstandingFen = selectedRows.reduce((sum, row) => sum + row.outstanding, 0);
  useEffect(() => {
    if (!billRaw?.patientId || !selectedRows.length) { setCouponOptions([]); return; }
    let alive = true;
    const memberDiscountUsed = selectedRows.some((row) => {
      if (row.item.packageDiscountPercent !== undefined) return row.item.packageDiscountPercent < 100;
      if (row.item.membershipDiscountPercent !== undefined) return row.item.membershipDiscountPercent < 100;
      return row.item.membershipDiscountAllowed !== false;
    });
    void getUsableCouponEvaluations(billRaw.patientId, selectedRows.map((row) => ({
      key: row.key, treatmentItemId: row.item.treatmentItemId, code: row.item.code,
      category: row.item.category, outstandingFen: row.outstanding,
    })), memberDiscountUsed).then((options) => { if (alive) setCouponOptions(options); }).catch(() => { if (alive) setCouponOptions([]); });
    return () => { alive = false; };
  }, [billRaw?.patientId, billRaw?.receivedFen, selectedOutstandingFen, selectedRows.map((row) => row.key).join('|')]);
  const selectedCouponOption = couponOptions.find((option) => option.coupon.id === selectedCouponId && option.evaluation.available);
  const selectedCouponUnavailable = selectedCouponId
    ? couponOptions.find((option) => option.coupon.id === selectedCouponId && !option.evaluation.available)
    : undefined;
  const couponDiscountFen = selectedCouponOption?.evaluation.discountFen ?? 0;
  const amountAfterCouponFen = Math.max(0, selectedOutstandingFen - couponDiscountFen);
  const cashPaymentFen = payments.reduce((sum, payment) => (
    sum + (payment.amount.trim() === '' ? 0 : parseAmountToFen(payment.amount) ?? 0)
  ), 0);
  const balanceFen = useBalance ? parseAmountToFen(balanceAmount) ?? 0 : 0;
  const pointsUsed = usePoints ? Number(pointsInput) || 0 : 0;
  const pointsDiscountFen = usePoints && memberSettings
    ? (() => { try { return pointsDiscountForRedemption(pointsUsed, memberSettings.pointsPerYuanForRedemption); } catch { return 0; } })()
    : 0;
  const paymentTotalFen = cashPaymentFen + balanceFen + pointsDiscountFen;
  const couponAllocationByKey = new Map(selectedCouponOption?.evaluation.allocations.map((row) => [row.itemKey, row.amountFen]) ?? []);
  const allocations = selectedCouponOption
    ? selectedRows.map(({ key, outstanding: itemOutstanding }) => ({
      itemKey: key,
      // 0 元行表示该项目由券全额核销，也用于向后端明确本次勾选范围。
      amountFen: Math.max(0, itemOutstanding - (couponAllocationByKey.get(key) ?? 0)),
    }))
    : allocatePaymentSequentially(paymentTotalFen, selectedRows.map(({ key, outstanding: itemOutstanding }) => ({
      itemKey: key,
      outstandingFen: itemOutstanding,
    })));
  const allocatedByKey = new Map(allocations.map((allocation) => [allocation.itemKey, allocation.amountFen]));
  const remainingAfterFen = Math.max(0, outstanding - paymentTotalFen - couponDiscountFen);
  const selectedUnallocatedFen = Math.max(0, amountAfterCouponFen - paymentTotalFen);
  const overPayment = paymentTotalFen > amountAfterCouponFen;
  const isPaid = bill?.status === 'PAID' || outstanding <= 0;
  const maxPointsDiscountFen = memberSettings ? Math.floor(amountAfterCouponFen * memberSettings.maxRedeemPercent / 100) : 0;
  const pointsUnit = memberSettings?.pointsPerYuanForRedemption ?? 100;
  const maxPointsByPercent = Math.floor(maxPointsDiscountFen / 100) * pointsUnit;
  const maxUsablePoints = Math.min(memberAccount?.points ?? 0, maxPointsByPercent);
  const memberEnabled = !!memberSettings && (memberSettings.redeemEnabled || (memberAccount?.balanceFen ?? 0) > 0);

  useEffect(() => {
    if (!selectedCouponOption) return;
    const cashDue = Math.max(0, amountAfterCouponFen - balanceFen - pointsDiscountFen);
    setPayments((before) => {
      if (!before.length) return cashDue > 0 ? [newPayment(defaultMethod, cashDue)] : [];
      return [
        { ...before[0], amount: cashDue > 0 ? (cashDue / 100).toFixed(2) : '' },
        ...before.slice(1).map((row) => ({ ...row, amount: '' })),
      ];
    });
    // 只在选券或券分摊变化时自动收齐，避免覆盖用户手动编辑的多笔支付。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedCouponId, couponDiscountFen]);

  const setItemChecked = (key: string, checked: boolean) => {
    setSelections((before) => ({ ...before, [key]: { checked } }));
    setError('');
  };

  const toggleAllSelectable = (checked: boolean) => {
    setSelections((before) => {
      const next = { ...before };
      selectableRows.forEach(({ key }) => { next[key] = { checked }; });
      return next;
    });
    setError('');
  };

  const syncPaymentToSelected = () => {
    if (amountAfterCouponFen <= 0 && !selectedCouponOption) {
      setError('请先勾选至少一个待收款项目。');
      return;
    }
    const cashDue = Math.max(0, amountAfterCouponFen - balanceFen - pointsDiscountFen);
    setPayments((before) => {
      if (!before.length) return cashDue > 0 ? [newPayment(defaultMethod, cashDue)] : [];
      const [first, ...rest] = before;
      const nextFirst = cashDue > 0
        ? { ...first, amount: (cashDue / 100).toFixed(2) }
        : { ...first, amount: '' };
      return [nextFirst, ...rest];
    });
    setError('');
  };

  const applyFullBalance = () => {
    const usable = Math.min(memberAccount?.balanceFen ?? 0, amountAfterCouponFen - pointsDiscountFen);
    setUseBalance(true);
    setBalanceAmount(usable > 0 ? (usable / 100).toFixed(2) : '');
    const cashDue = Math.max(0, amountAfterCouponFen - usable - pointsDiscountFen);
    setPayments((before) => {
      const rest = before.slice(1).map((row) => ({ ...row, amount: '' }));
      if (!before.length) return cashDue > 0 ? [newPayment(defaultMethod, cashDue)] : [];
      return [{ ...before[0], amount: cashDue > 0 ? (cashDue / 100).toFixed(2) : '' }, ...rest];
    });
  };

  const applyMaxPoints = () => {
    const usable = Math.max(0, maxUsablePoints - (maxUsablePoints % pointsUnit));
    setUsePoints(true);
    setPointsInput(String(usable));
    const nextDiscount = usable / pointsUnit * 100;
    const cashDue = Math.max(0, amountAfterCouponFen - balanceFen - nextDiscount);
    setPayments((before) => {
      if (!before.length) return cashDue > 0 ? [newPayment(defaultMethod, cashDue)] : [];
      return [{ ...before[0], amount: cashDue > 0 ? (cashDue / 100).toFixed(2) : '' }, ...before.slice(1).map((row) => ({ ...row, amount: '' }))];
    });
  };

  const updatePayment = (key: string, patch: Partial<PaymentRowDraft>) => {
    setPayments((before) => before.map((payment) => payment.key === key ? { ...payment, ...patch } : payment));
    setError('');
  };

  const addPaymentRow = () => {
    const unallocated = Math.max(0, amountAfterCouponFen - paymentTotalFen);
    setPayments((before) => [...before, newPayment(defaultMethod, unallocated)]);
  };

  const removePaymentRow = (key: string) => {
    setPayments((before) => before.filter((payment) => payment.key !== key));
  };

  const confirmPayment = async () => {
    if (!bill || !currentUser) {
      setError('未识别当前收费人，请刷新页面后重试。');
      return;
    }
    if (!selectedRows.length) {
      setError('请至少勾选一个待收款项目。');
      return;
    }
    if (paymentTotalFen <= 0 && couponDiscountFen <= 0) {
      setError('请填写大于 0 的本次收款金额，或使用会员余额 / 积分 / 优惠券。');
      return;
    }
    if (selectedCouponId && (!selectedCouponOption || couponDiscountFen <= 0)) {
      setError('所选优惠券不适用于当前勾选项目，请查看不可用原因或重新选择。');
      return;
    }
    if (selectedCouponOption && (overPayment || selectedUnallocatedFen > 0 || balanceFen > amountAfterCouponFen - pointsDiscountFen)) {
      setError('使用优惠券时，所勾选项目必须按券后金额一次结清；请点击“按券后金额收齐”。');
      return;
    }
    if (payments.some((payment) => payment.amount.trim() !== '' && parseAmountToFen(payment.amount) === null)) {
      setError('每笔已填写的支付金额需为大于 0、最多两位小数的有效数值。');
      return;
    }
    if (useBalance && (!balanceAmount || balanceFen <= 0)) { setError('请填写大于 0 的储值余额支付金额，或取消使用余额。'); return; }
    if (balanceFen > (memberAccount?.balanceFen ?? 0)) { setError('会员储值余额不足。'); return; }
    if (usePoints && (pointsUsed <= 0 || pointsUsed % pointsUnit !== 0)) { setError(`积分需按 ${pointsUnit} 的整数倍使用。`); return; }
    if (pointsUsed > (memberAccount?.points ?? 0)) { setError('会员可用积分不足。'); return; }
    if (pointsDiscountFen > maxPointsDiscountFen) { setError(`积分抵扣超过本单上限，最多可抵 ${formatMoneyFen(maxPointsDiscountFen)} 元。`); return; }
    const effectivePayments = payments.filter((payment) => payment.amount.trim() !== '');
    if (overPayment) {
      setError(`本次收款不能超过所选项目的未收金额 ${formatMoneyFen(selectedOutstandingFen)} 元；如需收取其他项目，请一并勾选。`);
      return;
    }

    setSaving(true);
    setError('');
    try {
      await receiveReceivablePaymentWithSettlement({
        billId: bill.id,
        actorId: currentUser.id,
        allocations,
        payments: effectivePayments.map((payment) => ({
          paymentMethod: METHOD_TO_FINANCE[payment.methodName] ?? 'OTHER',
          paymentMethodLabel: payment.methodName,
          amountFen: parseAmountToFen(payment.amount) ?? 0,
        })),
        memberPayment: {
          balanceFen,
          pointsUsed,
          idempotencyKey,
          couponInstanceId: selectedCouponOption?.coupon.id,
        },
      });
      toast(`已核销 ${formatMoneyFen(paymentTotalFen + couponDiscountFen)} 元${couponDiscountFen ? `（券抵 ${formatMoneyFen(couponDiscountFen)}）` : ''}${paymentTotalFen + couponDiscountFen < outstanding ? '，剩余部分保留为欠费' : ''}`);
      onClose();
    } catch (caught) {
      const message = caught instanceof Error ? caught.message : '收款失败';
      setError(message);
      toast(message, 'error');
    } finally {
      setSaving(false);
    }
  };

  const openPaymentSettings = () => {
    onClose();
    navigate('/management/charge-items');
  };

  const patientAge = patient ? ageFromBirthDate(patient.birthDate, patient.age) : null;
  const title = <span className="checkout-modal-title">
    <span>收费结算</span>
    {bill && <em>{bill.billNo}</em>}
    {bill && <b className={`checkout-status status-${bill.status.toLowerCase()}`}>
      {isPaid ? '已结清' : bill.status === 'PARTIAL' ? '部分收款' : '待收款'}
    </b>}
  </span>;

  const footer = bill ? <div className="checkout-footer checkout-modal-footer">
    <span className="checkout-footer-note">金额单位：元 · 按项目顺序自动核销</span>
    <span className="checkout-clinic">收费门店：{clinic?.name || '本门诊'}</span>
    <div className="checkout-footer-actions">
      <Button variant="ghost" icon={<Printer size={14} />} onClick={() => window.print()}>打印</Button>
      <Button onClick={onClose}>取消</Button>
      <Button
        className="checkout-confirm-btn"
        variant="primary"
        icon={<Check size={15} />}
        loading={saving}
        disabled={isPaid || !selectedRows.length}
        onClick={() => void confirmPayment()}
      >{isPaid ? '账单已结清' : '确认收款'}</Button>
    </div>
  </div> : undefined;

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={title}
      width={1600}
      className="checkout-modal"
      bodyClassName="checkout-modal-body"
      footerClassName="checkout-modal-footer-wrap"
      footer={footer}
    >
      {!bill ? <EmptyState
        title={billRaw === undefined ? '正在读取应收单…' : '应收单不存在'}
        description={billRaw === undefined ? undefined : '该账单可能已被删除，请关闭弹窗后刷新收费管理。'}
        action={billRaw === undefined ? undefined : <Button onClick={onClose}>关闭</Button>}
      /> : <div className="checkout-page">
        <section className="checkout-patient-bar" aria-label="患者与就诊信息">
          <div className="checkout-patient-identity">
            <span className="checkout-patient-avatar">{patient?.name?.slice(0, 1) || '患'}</span>
            <span className="checkout-patient-name"><b>{patient?.name ?? '—'}</b><em>{patient?.gender === 'FEMALE' ? '女' : patient?.gender === 'MALE' ? '男' : '—'} · {patientAge === null ? '年龄未知' : `${patientAge}岁`}</em></span>
          </div>
          <span><label>手机号</label><b>{patient?.phone || '—'}</b></span>
          <span><label>就诊类型</label><b>{encounter ? VISIT_TYPE_LABELS[encounter.visitType] : '—'}</b></span>
          <span className="checkout-visit-time"><label>就诊时间</label><b>{encounter ? formatDate(encounter.scheduledAt, true) : '—'}</b></span>
          <span className="checkout-selected-count">已选 <b>{selectedRows.length}</b> 项待收</span>
        </section>

        <div className="checkout-workspace">
          <main className="checkout-main">
            <div className="checkout-table-scroll">
              <table className="checkout-table">
                <colgroup>
                  <col className="checkout-col-select" />
                  <col className="checkout-col-tooth" />
                  <col className="checkout-col-name" />
                  <col className="checkout-col-code" />
                  <col className="checkout-col-money" />
                  <col className="checkout-col-qty" />
                  <col className="checkout-col-unit" />
                  <col className="checkout-col-discount" />
                  <col className="checkout-col-money" />
                  <col className="checkout-col-money" />
                  <col className="checkout-col-money" />
                  <col className="checkout-col-money" />
                  <col className="checkout-col-allocated" />
                  <col className="checkout-col-staff" />
                </colgroup>
                <thead>
                  <tr>
                    <th className="checkout-select-col">
                      <input
                        type="checkbox"
                        aria-label="全选待收款项目"
                        title={allSelectableChecked ? '取消全选待收项目' : '全选待收项目'}
                        checked={allSelectableChecked}
                        ref={(input) => { if (input) input.indeterminate = selectedRows.length > 0 && !allSelectableChecked; }}
                        disabled={!selectableRows.length || isPaid}
                        onChange={(event) => toggleAllSelectable(event.target.checked)}
                      />
                    </th>
                    <th>牙位</th>
                    <th>处置名称</th>
                    <th>项目编码</th>
                    <th className="numeric">单价</th>
                    <th className="numeric">数量</th>
                    <th>单位</th>
                    <th className="numeric">单项折扣</th>
                    <th className="numeric">单项应收</th>
                    <th className="numeric">已收金额</th>
                    <th className="numeric">减免金额</th>
                    <th className="numeric">欠费金额</th>
                    <th className="numeric">本次收款</th>
                    <th>医生 / 护士</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map(({ item, key, outstanding: itemOutstanding }) => {
                    const selection = selections[key] ?? { checked: false };
                    const paid = item.receivedFen ?? 0;
                    const hasChargeSnapshot = item.treatmentItemId !== undefined || item.itemDiscountAllowed !== undefined
                      || item.orderDiscountAllowed !== undefined || item.membershipDiscountAllowed !== undefined;
                    const discount = hasChargeSnapshot
                      ? Math.max(0, item.unitPriceFen * item.quantity - item.amountFen)
                      : Math.max(0, item.unitPriceFen * item.quantity
                        - Math.round(item.unitPriceFen * item.quantity * (item.discountPercent ?? 100) / 100));
                    const kindLabel = CHARGE_KIND_LABELS[item.kind ?? 'LEGACY'];
                    return <tr key={key} className={selection.checked ? 'selected' : ''}>
                      <td className="checkout-select-col">
                        <input
                          type="checkbox"
                          aria-label={`选择 ${item.name}`}
                          checked={selection.checked}
                          disabled={itemOutstanding <= 0 || isPaid}
                          onChange={(event) => setItemChecked(key, event.target.checked)}
                        />
                      </td>
                      <td><ToothQuadrantMap teeth={parseToothCodes(item.tooth)} title={item.tooth ? `牙位 ${item.tooth}` : '未选择牙位'} /></td>
                      <td className="checkout-item-name" title={`${item.name}${item.pricingOptionName ? ` · ${item.pricingOptionName}` : ''}${item.region ? ` · ${item.region}` : ''}`}>
                        {item.name}{item.region && <em>{item.region}</em>}
                        <small className={`checkout-item-kind charge-kind-${chargeDisplayGroup(item.kind)}`}><b>{kindLabel}</b>{item.pricingOptionName ? ` · ${item.pricingOptionName}` : ''}<em className="checkout-stock-state">{item.inventoryDeducted ? ' · 已出库' : ''}</em></small>
                      </td>
                      <td className="checkout-code" title={item.code}>{item.code || '—'}</td>
                      <td className="numeric">{formatMoneyFen(item.unitPriceFen, true)}</td>
                      <td className="numeric">{item.quantity}</td>
                      <td>{item.unit || '次'}</td>
                      <td className="numeric">{item.discountPercent ?? 100}%</td>
                      <td className="numeric">{formatMoneyFen(item.amountFen, true)}</td>
                      <td className="numeric">{formatMoneyFen(paid, true)}</td>
                      <td className="numeric">{formatMoneyFen(discount, true)}</td>
                      <td className={`numeric${itemOutstanding > 0 ? ' owes' : ''}`}>{formatMoneyFen(itemOutstanding, true)}</td>
                      <td className={`numeric checkout-allocated-amount${(allocatedByKey.get(key) ?? 0) > 0 ? ' has-amount' : ''}`} title="按右侧实收金额和项目顺序自动分摊">
                        {formatMoneyFen(allocatedByKey.get(key) ?? 0, true)}
                      </td>
                      <td className="checkout-staff">
                        <span>{userMap.get(item.dentistId ?? '') || userMap.get(bill.dentistId) || '—'}</span>
                        <em>{userMap.get(item.nurseId ?? '') || '—'}</em>
                      </td>
                    </tr>;
                  })}
                </tbody>
              </table>
            </div>

            <section className="checkout-bill-summary" aria-label="账单汇总">
              <div className="checkout-kind-summary" aria-label="技耗分类汇总">
                {kindSummaries.map((group) => (
                  <div key={group.group} className={`checkout-kind-${group.group.toLowerCase()}`}>
                    <span><b>{group.label}</b><em>{group.itemCount}项</em></span>
                    <strong>{formatMoneyFen(group.amountFen, true)}</strong>
                    <small>已收 {formatMoneyFen(group.receivedFen, true)} · 欠费 {formatMoneyFen(group.outstandingFen, true)}</small>
                  </div>
                ))}
                <p>技术与耗材在同一账单统一收费；分类为折后应收，不另加一次费用。</p>
              </div>
              <div className="checkout-summary-metrics">
                <div><span>合计原价</span><b>{formatMoneyFen(bill.originalFen ?? bill.totalFen + (bill.discountFen ?? 0), true)}</b></div>
                <div><span>整单折扣</span><b>{bill.wholeDiscountPercent === undefined ? '分段划价' : `${bill.wholeDiscountPercent}%`}</b></div>
                <div><span>优惠金额</span><b>{formatMoneyFen(bill.discountFen ?? 0, true)}</b></div>
                <div><span>应收金额</span><b>{formatMoneyFen(bill.totalFen, true)}</b></div>
                <div><span>已收金额</span><b className="paid">{formatMoneyFen(bill.receivedFen, true)}</b></div>
                <div className="checkout-outstanding-metric"><span>当前欠费</span><b className={outstanding > 0 ? 'danger' : ''}>{formatMoneyFen(outstanding, true)}</b></div>
                <div><span>退费金额</span><b>{formatMoneyFen(0, true)}</b></div>
              </div>
              <div className="checkout-bill-meta">
                <span>开单 <b>{bill.openedAt ? formatDate(bill.openedAt, true) : formatDate(`${bill.issuedAt}T12:00:00`, true)}</b></span>
                <span>收费 <b>{bill.paidAt ? formatDate(bill.paidAt, true) : '尚未完成'}</b></span>
                <span>收费人 <b>{currentUser?.name ?? '—'}</b></span>
                <span className="checkout-bill-note" title={bill.note || '无'}><ReceiptText size={12} />备注 <b>{bill.note || '无'}</b></span>
              </div>
            </section>
          </main>

          <aside className="checkout-payment-panel">
            <div className="checkout-payment-heading">
              <span>收款金额</span>
              <button type="button" onClick={openPaymentSettings} title="设置收费方式">
                <Settings2 size={13} />设置
              </button>
            </div>
            <div className="checkout-receivable-line"><span>当前待收</span><b>{formatMoneyFen(outstanding, true)}</b></div>
            {selectedCouponOption && <div className="checkout-coupon-discount-line"><span>优惠券抵扣</span><b>− {formatMoneyFen(couponDiscountFen, true)}</b></div>}
            <div className="checkout-current-line"><span>{selectedCouponOption ? '券后还需支付' : '本次收款'}</span><strong>{formatMoneyFen(amountAfterCouponFen, true)}</strong></div>
            {(balanceFen > 0 || pointsDiscountFen > 0 || couponDiscountFen > 0) && <div className="checkout-member-breakdown"><span>现金 ¥{formatMoneyFen(cashPaymentFen)}</span>{balanceFen > 0 && <span>余额 ¥{formatMoneyFen(balanceFen)}</span>}{pointsDiscountFen > 0 && <span>积分抵 ¥{formatMoneyFen(pointsDiscountFen)}</span>}{couponDiscountFen > 0 && <span>券抵 ¥{formatMoneyFen(couponDiscountFen)}</span>}</div>}
            <div className="checkout-selected-line">
              <span>已选 <b>{selectedRows.length}</b> 项 · 未收 <b>{formatMoneyFen(selectedOutstandingFen, true)}</b></span>
              <button type="button" onClick={syncPaymentToSelected}>{selectedCouponOption ? '按券后金额收齐' : '按所选金额收齐'}</button>
              {paymentTotalFen > 0 && paymentTotalFen < amountAfterCouponFen && (
                <em>本次后仍有 {formatMoneyFen(selectedUnallocatedFen)} 元留为欠费</em>
              )}
            </div>
            {!isPaid && (couponOptions.length > 0 || !!initialCouponInstanceId) && <div className="checkout-coupon-selector">
              <label>优惠券</label>
              <select value={selectedCouponId} onChange={(event) => {
                const id = event.target.value;
                setSelectedCouponId(id);
                setError('');
                if (!id) return;
                const option = couponOptions.find((item) => item.coupon.id === id);
                if (!option?.evaluation.available) { setError(option?.evaluation.reason ?? '该券当前不可用'); }
              }}>
                <option value="">不使用优惠券</option>
                {couponOptions.map(({ coupon, evaluation }) => <option key={coupon.id} value={coupon.id} disabled={!evaluation.available}>
                  {coupon.templateName}{evaluation.available ? ` · 可抵 ¥${formatMoneyFen(evaluation.discountFen)}` : ` · ${evaluation.reason}`}
                </option>)}
              </select>
              {selectedCouponOption ? <small>本单限用一张；所选项目须按券后金额一次结清。</small> : selectedCouponId ? <small className="checkout-coupon-unavailable">{selectedCouponUnavailable ? `${selectedCouponUnavailable.evaluation.reason}。` : '该券当前不可用或已被使用。'}可取消选券或更换其他券。</small> : <small>{couponOptions.filter((item) => item.evaluation.available).length} 张可用，其余券会显示门槛或项目限制。</small>}
            </div>}
            <div className="checkout-payment-method-title"><span>支付方式</span><small>支持组合支付</small></div>

            <div className="checkout-payment-list">
              {payments.map((payment, index) => (
                <div className="checkout-payment-row" key={payment.key}>
                  <select
                    value={payment.methodName}
                    aria-label={`第 ${index + 1} 笔收款方式`}
                    onChange={(event) => updatePayment(payment.key, { methodName: event.target.value })}
                  >
                    {methods.length
                      ? methods.map((method) => <option key={method.id} value={method.name}>{method.name}</option>)
                      : Object.keys(METHOD_TO_FINANCE).map((name) => <option key={name} value={name}>{name}</option>)}
                  </select>
                  <input
                    value={payment.amount}
                    inputMode="decimal"
                    placeholder="0.00"
                    aria-label={`第 ${index + 1} 笔收款金额`}
                    onChange={(event) => updatePayment(payment.key, { amount: event.target.value })}
                    onFocus={(event) => event.target.select()}
                  />
                  {index === payments.length - 1 ? (
                    <button type="button" className="checkout-add-pay" aria-label="增加一种收款方式" title="增加一笔收款" onClick={addPaymentRow}><Plus size={15} /></button>
                  ) : (
                    <button type="button" className="checkout-remove-pay" aria-label={`删除第 ${index + 1} 笔收款`} onClick={() => removePaymentRow(payment.key)}><Trash2 size={14} /></button>
                  )}
                </div>
              ))}
              {!payments.length && !isPaid && (
                <Button size="sm" variant="ghost" icon={<Plus size={13} />} onClick={addPaymentRow}>添加收款方式</Button>
              )}
            </div>

            {memberEnabled && !isPaid && <div className="checkout-member-payments">
              <div className="checkout-member-title"><span>会员账户</span><small>余额 ¥{formatMoneyFen(memberAccount?.balanceFen ?? 0)} · 积分 {memberAccount?.points ?? 0}</small></div>
              {(memberAccount?.balanceFen ?? 0) > 0 && <div className={`checkout-member-option${useBalance ? ' active' : ''}`}>
                <label><input type="checkbox" checked={useBalance} onChange={(event) => { setUseBalance(event.target.checked); if (!event.target.checked) setBalanceAmount(''); }} /><span>使用储值余额</span></label>
                {useBalance && <div className="member-pay-input"><span>¥</span><input inputMode="decimal" aria-label="余额支付金额" value={balanceAmount} onChange={(event) => setBalanceAmount(event.target.value)} /></div>}
                <button type="button" onClick={applyFullBalance}>全部可用</button>
              </div>}
              {memberSettings?.redeemEnabled && <div className={`checkout-member-option${usePoints ? ' active' : ''}`}>
                <label><input type="checkbox" checked={usePoints} onChange={(event) => { setUsePoints(event.target.checked); if (!event.target.checked) setPointsInput(''); }} /><span>使用积分抵扣</span></label>
                {usePoints && <div className="member-pay-input"><input inputMode="numeric" aria-label="使用积分数量" value={pointsInput} onChange={(event) => setPointsInput(event.target.value)} /><span>分</span></div>}
                <button type="button" onClick={applyMaxPoints}>最多可用</button>
                <small className="checkout-points-hint">{pointsUnit} 积分抵 1 元，本单最多抵 ¥{formatMoneyFen(maxPointsDiscountFen)}</small>
              </div>}
            </div>}

            <div className="checkout-payment-spacer" />
            <div className="checkout-total-boxes">
              <div><span>支付后欠费</span><strong className={remainingAfterFen > 0 ? 'danger' : ''}>{formatMoneyFen(remainingAfterFen, true)}</strong></div>
              <div><span>核销所选项目</span><strong>{formatMoneyFen(Math.min(paymentTotalFen + couponDiscountFen, selectedOutstandingFen), true)}</strong></div>
            </div>
            {overPayment && <p className="checkout-pay-warning">收款合计不能超过所选项目的未收金额。</p>}
            {error && <div className="checkout-error" role="alert">{error}</div>}
            {isPaid && <div className="checkout-paid-notice"><Check size={15} /><span>该账单已结清，无需重复收款</span></div>}
          </aside>
        </div>
      </div>}
    </Modal>
  );
}
