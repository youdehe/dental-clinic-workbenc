import { useEffect, useMemo, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { Plus, ReceiptText } from 'lucide-react';
import { db } from '@/data/db';
import type { Receivable } from '@/domain/types';
import { formatMoneyFen } from '@/services/financeService';
import { formatDate } from '@/services/id';
import {
  buildPatientTechConsumableBreakdown, scopePatientTechConsumable,
  type PatientTechConsumableBillSummary,
} from '@/services/patientTechConsumableService';
import { Badge, Button, EmptyState, type Tone } from '@/components/ui';

const BILL_STATUS_META: Record<Receivable['status'], { label: string; tone: Tone }> = {
  OPEN: { label: '待收费', tone: 'orange' },
  PARTIAL: { label: '部分收费', tone: 'blue' },
  PAID: { label: '已结清', tone: 'green' },
  VOID: { label: '已作废', tone: 'gray' },
};

function percentText(share: number): string {
  return `${(share * 100).toFixed(1)}%`;
}

/**
 * 患者档案「技耗收费」页签：只读取该患者的真实应收单明细，
 * 支持按全部收费汇总或选择单次收费单查看技术费、耗材费及其他费用。
 */
export function PatientTechConsumablePanel({
  patientId, onAddCharge, onOpenFinance,
}: {
  patientId: string;
  onAddCharge?: () => void;
  onOpenFinance?: () => void;
}) {
  const receivables = useLiveQuery(() => db.receivables.where('patientId').equals(patientId).toArray(), [patientId], []) ?? [];
  const encounters = useLiveQuery(() => db.encounters.where('patientId').equals(patientId).toArray(), [patientId], []) ?? [];
  const users = useLiveQuery(() => db.users.toArray(), [], []) ?? [];
  const [scope, setScope] = useState<'ALL' | 'SINGLE'>('ALL');
  const [selectedBillId, setSelectedBillId] = useState('');

  const userMap = useMemo(() => new Map(users.map((user) => [user.id, user])), [users]);
  const encounterMap = useMemo(() => new Map(encounters.map((encounter) => [encounter.id, encounter])), [encounters]);
  const breakdown = useMemo(() => buildPatientTechConsumableBreakdown(receivables), [receivables]);

  useEffect(() => {
    if (!breakdown.bills.length) {
      setSelectedBillId('');
      return;
    }
    if (!breakdown.bills.some((bill) => bill.billId === selectedBillId)) {
      setSelectedBillId(breakdown.bills[0].billId);
    }
  }, [breakdown.bills, selectedBillId]);

  const activeBillId = scope === 'SINGLE' ? selectedBillId : null;
  const scoped = useMemo(() => scopePatientTechConsumable(breakdown, activeBillId), [breakdown, activeBillId]);
  const visibleGroups = scoped.groups.filter((group) => group.group === 'TECH' || group.group === 'CONSUMABLE' || group.itemCount > 0);
  const billDate = (bill: PatientTechConsumableBillSummary) =>
    (bill.encounterId && encounterMap.get(bill.encounterId)?.scheduledAt) || bill.issuedAt;

  if (!breakdown.bills.length) {
    return (
      <section className="patient-tab-panel ptc-panel">
        <div className="patient-record-toolbar ptc-toolbar">
          <div>
            <h2>技耗收费</h2>
            <p>按有效应收单明细统计技术费与耗材费；金额为折后应收，已收含优惠券核销，不代表成本或利润。</p>
          </div>
          <div className="ptc-toolbar-actions">
            {onAddCharge && <Button size="sm" variant="primary" icon={<Plus size={13} />} onClick={onAddCharge}>新增收费</Button>}
            {onOpenFinance && <Button size="sm" onClick={onOpenFinance}>收费管理</Button>}
          </div>
        </div>
        <EmptyState
          compact
          icon={<ReceiptText size={30} />}
          title="暂无技耗收费记录"
          description="划价收费并生成应收单后，这里会按项目性质分别展示技术费与耗材费的金额、占比、已收与欠费。"
          action={onAddCharge
            ? <Button size="sm" variant="primary" icon={<Plus size={13} />} onClick={onAddCharge}>新增收费</Button>
            : onOpenFinance ? <Button size="sm" onClick={onOpenFinance}>查看收费管理</Button> : undefined}
        />
      </section>
    );
  }

  return (
    <section className="patient-tab-panel ptc-panel">
      <div className="patient-record-toolbar ptc-toolbar">
        <div>
          <h2>技耗收费</h2>
          <p>按有效应收单明细统计技术费与耗材费；金额为折后应收，已收含优惠券核销，不代表成本或利润。</p>
        </div>
        <div className="ptc-toolbar-actions">
          {onAddCharge && <Button size="sm" variant="primary" icon={<Plus size={13} />} onClick={onAddCharge}>新增收费</Button>}
          {onOpenFinance && <Button size="sm" onClick={onOpenFinance}>收费管理</Button>}
        </div>
      </div>

      <div className="ptc-body">
        <div className="ptc-scope-bar">
          <div className="ptc-scope-tabs" role="tablist" aria-label="技耗收费查看范围">
            <button
              type="button"
              role="tab"
              aria-selected={scope === 'ALL'}
              className={scope === 'ALL' ? 'active' : ''}
              onClick={() => setScope('ALL')}
            >
              全部收费<span>{breakdown.bills.length} 次</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={scope === 'SINGLE'}
              className={scope === 'SINGLE' ? 'active' : ''}
              onClick={() => setScope('SINGLE')}
            >
              单次查看
            </button>
          </div>
          {scope === 'SINGLE' && (
            <label className="ptc-bill-picker">
              <span>选择收费单</span>
              <select
                className="ptc-select"
                value={selectedBillId}
                aria-label="选择单次收费单"
                onChange={(event) => setSelectedBillId(event.target.value)}
              >
                {breakdown.bills.map((bill) => (
                  <option key={bill.billId} value={bill.billId}>
                    {formatDate(billDate(bill))} · {userMap.get(bill.dentistId)?.name ?? '未指定医生'} · {bill.billNo}（¥{formatMoneyFen(bill.amountFen, true)}）
                  </option>
                ))}
              </select>
            </label>
          )}
        </div>

        {scope === 'SINGLE' && scoped.bill && (
          <div className="ptc-bill-context">
            <div><span>收费单号</span><strong className="ptc-mono">{scoped.bill.billNo}</strong></div>
            <div><span>收费日期</span><strong>{formatDate(billDate(scoped.bill))}</strong></div>
            <div><span>接诊医生</span><strong>{userMap.get(scoped.bill.dentistId)?.name ?? '—'}</strong></div>
            <div><span>状态</span><Badge tone={BILL_STATUS_META[scoped.bill.status].tone}>{BILL_STATUS_META[scoped.bill.status].label}</Badge></div>
            <div><span>应收合计</span><strong>{formatMoneyFen(scoped.totals.amountFen, true)}</strong></div>
            <div><span>欠费</span><strong className={scoped.totals.outstandingFen > 0 ? 'is-debt' : ''}>{formatMoneyFen(scoped.totals.outstandingFen, true)}</strong></div>
          </div>
        )}

        <div className="ptc-summary-grid" aria-label="技耗收费统计">
          {visibleGroups.map((group) => (
            <article key={group.group} className={`ptc-summary-card ptc-group-${group.group.toLowerCase()}`}>
              <header>
                <i className="ptc-group-dot" />
                <strong>{group.label}</strong>
                <em>{group.itemCount} 项</em>
              </header>
              <div className="ptc-summary-value">{formatMoneyFen(group.amountFen, true)}</div>
              <div className="ptc-share-line">
                <span>占当前合计 {percentText(group.share)}</span>
                <i><b style={{ width: `${Math.min(100, group.share * 100)}%` }} /></i>
              </div>
              <footer>
                <span>数量 {group.quantity}</span>
                <span>已收 {formatMoneyFen(group.receivedFen, true)}</span>
                <span className={group.outstandingFen > 0 ? 'is-debt' : ''}>欠费 {formatMoneyFen(group.outstandingFen, true)}</span>
              </footer>
            </article>
          ))}
        </div>

        <div className="ptc-composition">
          <div className="ptc-composition-head">
            <strong>费用构成</strong>
            <span>
              {scope === 'SINGLE' ? '当前单次收费' : '全部有效收费'}合计 {formatMoneyFen(scoped.totals.amountFen, true)}
              {' · '}共 {scoped.totals.billCount} 张收费单、{scoped.totals.itemCount} 条明细
              {scoped.totals.outstandingFen > 0 && <> · 欠费 <b className="is-debt">{formatMoneyFen(scoped.totals.outstandingFen, true)}</b></>}
            </span>
          </div>
          <div className="ptc-stack-bar" role="img" aria-label="技术费、耗材费及其他费用占比">
            {visibleGroups.filter((group) => group.amountFen > 0).map((group) => (
              <span
                key={group.group}
                className={`ptc-stack-${group.group.toLowerCase()}`}
                style={{ width: `${group.share * 100}%` }}
                title={`${group.label} ${formatMoneyFen(group.amountFen, true)}（${percentText(group.share)}）`}
              />
            ))}
          </div>
          <div className="ptc-legend">
            {visibleGroups.map((group) => (
              <span key={group.group}>
                <i className={`ptc-group-dot ptc-dot-${group.group.toLowerCase()}`} />
                {group.label}
                <b>{formatMoneyFen(group.amountFen, true)}</b>
                <em>{percentText(group.share)}</em>
              </span>
            ))}
          </div>
        </div>

        {scope === 'ALL' && (
          <section className="ptc-section">
            <div className="ptc-section-head">
              <strong>收费单列表</strong>
              <span>点击“查看单次”可只看该次收费的技术费与耗材费</span>
            </div>
            <div className="ptc-table-wrap">
              <table className="ptc-table ptc-bill-table">
                <thead>
                  <tr>
                    <th>收费日期</th>
                    <th>账单编号</th>
                    <th>医生</th>
                    <th>状态</th>
                    <th className="numeric">技术费</th>
                    <th className="numeric">耗材费</th>
                    <th className="numeric">其他 / 待确认</th>
                    <th className="numeric">应收合计</th>
                    <th className="numeric">欠费</th>
                    <th>操作</th>
                  </tr>
                </thead>
                <tbody>
                  {breakdown.bills.map((bill) => {
                    const meta = BILL_STATUS_META[bill.status];
                    const otherFen = bill.groups.OTHER.amountFen + bill.groups.UNCONFIRMED.amountFen;
                    return (
                      <tr key={bill.billId}>
                        <td>{formatDate(billDate(bill))}</td>
                        <td className="ptc-mono">{bill.billNo}</td>
                        <td>{userMap.get(bill.dentistId)?.name ?? '—'}</td>
                        <td><Badge tone={meta.tone}>{meta.label}</Badge></td>
                        <td className="numeric">{formatMoneyFen(bill.groups.TECH.amountFen, true)}</td>
                        <td className="numeric">{formatMoneyFen(bill.groups.CONSUMABLE.amountFen, true)}</td>
                        <td className="numeric">{formatMoneyFen(otherFen, true)}</td>
                        <td className="numeric ptc-strong">{formatMoneyFen(bill.amountFen, true)}</td>
                        <td className={`numeric${bill.outstandingFen > 0 ? ' is-debt' : ''}`}>{formatMoneyFen(bill.outstandingFen, true)}</td>
                        <td>
                          <button
                            type="button"
                            className="ptc-link"
                            onClick={() => { setSelectedBillId(bill.billId); setScope('SINGLE'); }}
                          >
                            查看单次
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </section>
        )}

        <section className="ptc-section">
          <div className="ptc-section-head">
            <strong>技耗费用明细</strong>
            <span>
              {scope === 'SINGLE' && scoped.bill
                ? `${formatDate(billDate(scoped.bill))} · ${scoped.bill.billNo}`
                : '全部收费单'} · {scoped.items.length} 条
            </span>
          </div>
          {scoped.items.length ? (
            <div className="ptc-table-wrap">
              <table className="ptc-table ptc-detail-table">
                <thead>
                  <tr>
                    <th>费用性质</th>
                    <th>项目名称</th>
                    <th>分类</th>
                    {scope === 'ALL' && <th>收费日期</th>}
                    <th className="numeric">数量</th>
                    <th className="numeric">原价</th>
                    <th className="numeric">折后应收</th>
                    <th className="numeric">已收</th>
                    <th className="numeric">欠费</th>
                  </tr>
                </thead>
                <tbody>
                  {scoped.items.map((item, index) => (
                    <tr key={`${item.billId}-${item.group}-${item.name}-${item.code ?? ''}-${index}`}>
                      <td><span className={`ptc-kind-tag ptc-kind-${item.group.toLowerCase()}`}>{item.groupLabel}</span></td>
                      <td>
                        <strong className="ptc-item-name">{item.name}</strong>
                        {item.code && <small className="ptc-item-code">{item.code}</small>}
                        {item.tooth && <small className="ptc-item-code">牙位 {item.tooth}</small>}
                      </td>
                      <td>{item.category}</td>
                      {scope === 'ALL' && <td>{formatDate(item.issuedAt)}</td>}
                      <td className="numeric">{item.quantity}</td>
                      <td className="numeric">{formatMoneyFen(item.originalFen, true)}</td>
                      <td className="numeric ptc-strong">{formatMoneyFen(item.amountFen, true)}</td>
                      <td className="numeric">{formatMoneyFen(item.receivedFen, true)}</td>
                      <td className={`numeric${item.outstandingFen > 0 ? ' is-debt' : ''}`}>{formatMoneyFen(item.outstandingFen, true)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <EmptyState compact title="暂无费用明细" description="该收费单未保存可展示的项目明细。" />
          )}
        </section>

        <p className="ptc-footnote">
          技术费对应收费性质“医疗服务”，耗材费对应“可另收耗材”；产品、会员和其他收费归入“产品/会员/其他”，
          历史明细缺少费用性质时归入“待确认性质”。已作废或删除的收费单不参与统计。
        </p>
      </div>
    </section>
  );
}
