import { useLiveQuery } from 'dexie-react-hooks';
import { db } from '@/data/db';
import { formatDate } from '@/services/id';
import { formatMoneyFen, FINANCE_PAYMENT_LABELS } from '@/services/financeService';
import { Badge, Button, Modal } from '@/components/ui';
import type { TreatmentRecordGroup } from '@/services/treatmentRecordService';

/** 单次就诊的处置与收费明细；不展示或跳转到病历内容。 */
export function TreatmentRecordDetailModal({
  group, onClose, onPrice, onCheckout,
}: {
  group: TreatmentRecordGroup | null;
  onClose: () => void;
  onPrice: (encounterId: string) => void;
  onCheckout: (receivableId: string) => void;
}) {
  const receivableKey = group?.receivableIds.join('|') ?? '';
  const transactions = useLiveQuery(async () => {
    if (!group) return [];
    const rows = await db.financeTransactions.where('patientId').equals(group.encounter.patientId).toArray();
    const billIds = new Set(group.receivableIds);
    return rows
      .filter((row) => row.receivableId
        ? billIds.has(row.receivableId)
        : row.referenceNo === group.encounter.id)
      .sort((a, b) => b.occurredAt.localeCompare(a.occurredAt));
  }, [group?.encounter.id, receivableKey], []);

  if (!group) return null;
  const outstanding = group.outstandingFen ?? 0;
  const checkoutBillId = group.receivableIds[group.receivableIds.length - 1];

  return <Modal
    open
    onClose={onClose}
    title="处置与收费记录"
    width={860}
    className="treatment-detail-modal"
    description={`${group.visitTypeLabel} · 就诊日期 ${group.visitedAtLabel}`}
    footer={<>
      <Button onClick={onClose}>关闭</Button>
      <Button variant="secondary" onClick={() => onPrice(group.encounter.id)}>处置</Button>
      {checkoutBillId && outstanding > 0 && <Button variant="primary" onClick={() => onCheckout(checkoutBillId)}>
        {group.status === 'DEBT' ? '收欠费' : '收费'}
      </Button>}
    </>}
  >
    <div className="charge-detail-summary treatment-detail-summary">
      <div><span>收费状态</span><Badge tone={group.statusTone}>{group.statusLabel}</Badge></div>
      <div><span>应收合计</span><strong>{group.totalFen === undefined ? '未核算' : `¥${formatMoneyFen(group.totalFen)}`}</strong></div>
      <div><span>未收 / 欠费</span><strong className={outstanding > 0 ? 'text-red' : ''}>{group.outstandingFen === undefined ? '未核算' : `¥${formatMoneyFen(outstanding)}`}</strong></div>
      <div><span>关联账单</span><strong>{group.receivableIds.length || '—'}</strong></div>
    </div>

    <section className="treatment-detail-section">
      <div className="treatment-detail-title">
        <h3>处置项目</h3>
        <span>{group.lines.length} 项</span>
      </div>
      <div className="treatment-detail-table-wrap">
        <table className="data-table treatment-detail-table">
          <thead>
            <tr><th>项目</th><th>牙位 / 区域</th><th className="numeric">单价</th><th className="numeric">数量</th><th className="numeric">金额</th><th>医生</th></tr>
          </thead>
          <tbody>
            {group.lines.map((line) => <tr key={line.id}>
              <td className="treatment-detail-name">{line.name}</td>
              <td>{[line.tooth, line.region].filter(Boolean).join(' · ') || '—'}</td>
              <td className="numeric">{line.unitPriceFen === undefined ? '未核算' : `¥${formatMoneyFen(line.unitPriceFen)}`}</td>
              <td className="numeric">{line.quantity} {line.unit || (line.source === 'RECEIVABLE' ? '项' : '次')}</td>
              <td className="numeric">{line.amountFen === undefined ? '未核算' : `¥${formatMoneyFen(line.amountFen)}`}</td>
              <td>{line.dentistName || '—'}</td>
            </tr>)}
          </tbody>
        </table>
      </div>
    </section>

    <section className="treatment-detail-section">
      <div className="treatment-detail-title">
        <h3>收费记录</h3>
        <span>本次就诊关联的财务流水</span>
      </div>
      <div className="treatment-detail-table-wrap">
        <table className="data-table treatment-detail-table">
          <thead>
            <tr><th>流水号</th><th>日期</th><th>类型</th><th>支付方式</th><th className="numeric">金额</th><th>状态</th></tr>
          </thead>
          <tbody>
            {transactions.length === 0 && <tr><td colSpan={6} className="treatment-detail-empty">
              {outstanding > 0
                ? '暂无收费流水，可点击下方“收费”结算。'
                : group.receivableIds.length
                  ? '该就诊暂无关联财务流水，可能为历史核销数据。'
                  : '暂无收费流水，请先进行处置划价。'}
            </td></tr>}
            {transactions.map((row) => <tr key={row.id}>
              <td className="charge-mono">{row.transactionNo}</td>
              <td>{formatDate(row.occurredAt, true)}</td>
              <td><Badge tone={row.type === 'INCOME' ? 'green' : 'orange'}>{row.type === 'INCOME' ? '收入' : '退款'}</Badge></td>
              <td>{row.paymentMethodLabel || FINANCE_PAYMENT_LABELS[row.paymentMethod]}</td>
              <td className={`numeric ${row.type === 'INCOME' ? 'text-green' : 'text-orange'}`}>{formatMoneyFen(row.amountFen, true)}</td>
              <td><Badge tone={row.status === 'ACTIVE' ? 'green' : 'gray'}>{row.status === 'ACTIVE' ? '有效' : '已作废'}</Badge></td>
            </tr>)}
          </tbody>
        </table>
      </div>
    </section>
  </Modal>;
}
