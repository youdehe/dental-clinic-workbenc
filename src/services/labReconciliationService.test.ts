import 'fake-indexeddb/auto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { CLINIC_ID, TENANT_ID, db } from '@/data/db';
import type { LabOrder, LabReconciliationLine } from '@/domain/types';
import { nowIso } from './id';
import {
  buildLocalReconciliationLines,
  confirmationIssues,
  confirmLabReconciliation,
  mergeNewLocalLines,
  reopenLabReconciliation,
  saveLabReconciliation,
  summarizeLabReconciliation,
} from './labReconciliationService';

const baseTime = '2026-12-01T08:00:00.000Z';
const ACTOR = 'test-lab-reconciliation-editor';

function order(patch: Partial<LabOrder> = {}): LabOrder {
  return {
    id: 'o1', orderNo: 'LAB-001', tenantId: TENANT_ID, clinicId: CLINIC_ID,
    createdAt: baseTime, updatedAt: baseTime, syncVersion: 1,
    labName: '测试加工厂', category: '固定修复', itemName: '全瓷冠', quantity: 2,
    status: 'SENT', sentAt: '2026-12-08T08:00:00.000Z', ...patch,
  };
}

function line(patch: Partial<LabReconciliationLine> = {}): LabReconciliationLine {
  return {
    id: 'l1', orderId: 'o1', orderNo: 'LAB-001', itemName: '全瓷冠', localQuantity: 2,
    localEstimatedFen: 60000, factoryQuantity: 2, factoryAmountFen: 60000,
    result: 'MATCHED', ...patch,
  };
}

beforeAll(async () => {
  await db.users.put({
    id: ACTOR, tenantId: TENANT_ID, clinicId: CLINIC_ID,
    createdAt: baseTime, updatedAt: baseTime, syncVersion: 1,
    name: '核对测试员', role: 'ADMIN', title: '管理员', active: true, initials: '核', color: '#000000',
  });
});

beforeEach(async () => {
  await db.labReconciliations.clear();
});

afterAll(async () => {
  await db.delete();
});

describe('月度核对底稿与汇总', () => {
  it('只归集发出月份内未取消的加工单，并保留数量、患者和未定价项目数', () => {
    const orders = [
      order(),
      order({ id: 'draft', orderNo: 'DRAFT', status: 'DRAFT', sentAt: undefined }),
      order({ id: 'cancelled', orderNo: 'CANCEL', status: 'CANCELLED' }),
      order({ id: 'november', orderNo: 'NOV', sentAt: '2026-11-30T08:00:00.000Z' }),
      order({ id: 'received', orderNo: 'RECEIVED', status: 'READY_FOR_TRY_IN', receivedAt: '2026-12-10T08:00:00.000Z' }),
    ];
    const costLines = [
      { order: orders[0], item: { id: 'i1' }, factoryName: '测试加工厂', priced: true, costFen: 60000 },
      { order: orders[0], item: { id: 'i2' }, factoryName: '测试加工厂', priced: false, costFen: 0 },
    ] as never[];
    const lines = buildLocalReconciliationLines(orders, [{ id: 'p1', name: '张患者' }], '2026-12', costLines);
    expect(lines.map((item) => item.orderNo)).toEqual(['LAB-001', 'RECEIVED']);
    expect(lines[0]).toMatchObject({ localQuantity: 2, localEstimatedFen: 60000, localUnpricedItemCount: 1 });
    expect(lines[1].localEstimatedFen).toBeUndefined();
  });

  it('工厂金额留空不计为 0，并计算账单总额与明细差额', () => {
    const summary = summarizeLabReconciliation([
      line({ factoryAmountFen: undefined, result: 'UNCHECKED' }),
      line({ id: 'l2', orderId: 'o2', orderNo: 'LAB-002', factoryAmountFen: 10000 }),
    ], 15000);
    expect(summary.factoryAmountMissingCount).toBe(1);
    expect(summary.factoryAmountFen).toBe(10000);
    expect(summary.statementLineDifferenceFen).toBe(5000);
    expect(summary.uncheckedCount).toBe(1);
  });

  it('新增本地单同步时保留已填写的工厂单号、金额和差异备注', () => {
    const existing = [line({ factoryOrderNo: 'FC-001', differenceReason: '待返工', result: 'FOLLOW_UP' })];
    const latest = [line({ localQuantity: 3, localEstimatedFen: 90000 }), line({ id: 'new', orderId: 'o2', orderNo: 'LAB-002' })];
    const merged = mergeNewLocalLines(existing, latest);
    expect(merged).toHaveLength(2);
    expect(merged[0]).toMatchObject({ localQuantity: 3, factoryOrderNo: 'FC-001', result: 'FOLLOW_UP', differenceReason: '待返工' });
    expect(merged[1].orderNo).toBe('LAB-002');
  });
});

describe('月度核对保存与确认', () => {
  it('差异行必须填写原因，确认时还需填写月度处理说明', async () => {
    await expect(saveLabReconciliation({
      period: '2026-12', factoryName: '测试加工厂', lines: [line({ result: 'DIFFERENCE' })],
    }, ACTOR)).rejects.toThrow('请填写 LAB-001 的差异原因');

    const saved = await saveLabReconciliation({
      period: '2026-12', factoryName: '测试加工厂',
      lines: [line({ result: 'DIFFERENCE', differenceReason: '工厂数量多一件' })],
    }, ACTOR);
    expect(confirmationIssues(saved)).toContain('存在差异或待跟进事项，请填写月度差异原因和后续安排');
    await expect(confirmLabReconciliation(saved.id, ACTOR)).rejects.toThrow('暂时不能确认');
  });

  it('全部核对且账实一致后可确认；确认锁定，重新打开后可继续修改', async () => {
    const saved = await saveLabReconciliation({
      period: '2026-12', factoryName: '测试加工厂',
      lines: [line()], factoryStatementNo: 'STAT-12', factoryStatementTotalFen: 60000,
    }, ACTOR);
    const confirmed = await confirmLabReconciliation(saved.id, ACTOR);
    expect(confirmed.status).toBe('CONFIRMED');
    expect(confirmed.confirmedBy).toBe(ACTOR);
    await expect(saveLabReconciliation({
      id: saved.id, period: '2026-12', factoryName: '测试加工厂', lines: [line({ factoryAmountFen: 59000 })],
    }, ACTOR)).rejects.toThrow('已确认');

    const reopened = await reopenLabReconciliation(saved.id, ACTOR);
    expect(reopened.status).toBe('DRAFT');
    expect(reopened.confirmedAt).toBeUndefined();
    const updated = await saveLabReconciliation({
      id: saved.id, period: '2026-12', factoryName: '测试加工厂', lines: [line({ factoryAmountFen: 59000 })],
      differenceNote: '差额 10 元为工厂优惠，下月按调整后价格核对',
    }, ACTOR);
    expect(updated.lines[0].factoryAmountFen).toBe(59000);
  });
});
