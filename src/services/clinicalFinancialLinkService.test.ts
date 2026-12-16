import { describe, expect, it } from 'vitest';
import type { FinanceTransaction, Receivable } from '@/domain/types';
import { buildFinancialLinkIndex, getEncounterFinancialSummary, preferredCheckoutBillId } from './clinicalFinancialLinkService';

function bill(id: string, patch: Partial<Receivable> = {}): Receivable {
  return {
    id, patientId: 'p1', encounterId: 'e1', totalFen: 10_000, receivedFen: 0,
    status: 'OPEN', deletedAt: undefined, ...patch,
  } as Receivable;
}

function income(id: string, patch: Partial<FinanceTransaction> = {}): FinanceTransaction {
  return {
    id, type: 'INCOME', status: 'ACTIVE', amountFen: 5_000,
    referenceNo: 'e1', ...patch,
  } as FinanceTransaction;
}

describe('clinicalFinancialLinkService', () => {
  it('合并同一就诊的多张有效账单，而不是只看最新一张', () => {
    const index = buildFinancialLinkIndex([
      bill('b1', { totalFen: 10_000, receivedFen: 10_000, status: 'PAID' }),
      bill('b2', { totalFen: 8_000, receivedFen: 3_000, status: 'PARTIAL' }),
    ]);
    expect(index.byEncounter.get('e1')).toMatchObject({
      totalFen: 18_000, receivedFen: 13_000, outstandingFen: 5_000, paid: false,
    });
  });

  it('收费入口优先选择最近一张仍有欠费的有效账单，已结清则不再重复划价', () => {
    const index = buildFinancialLinkIndex([
      bill('paid-latest', { totalFen: 8_000, receivedFen: 8_000, status: 'PAID' }),
      bill('partial-old', { totalFen: 10_000, receivedFen: 3_000, status: 'PARTIAL' }),
    ]);
    const summary = index.byEncounter.get('e1');
    expect(preferredCheckoutBillId(summary, index.billById)).toBe('partial-old');
    expect(preferredCheckoutBillId(buildFinancialLinkIndex([
      bill('paid', { totalFen: 8_000, receivedFen: 8_000, status: 'PAID' }),
    ]).byEncounter.get('e1'), index.billById)).toBeUndefined();
    expect(preferredCheckoutBillId(undefined)).toBeUndefined();
  });

  it('作废、删除和取消就诊的账单不进入患者欠费', () => {
    const index = buildFinancialLinkIndex([
      bill('active', { totalFen: 10_000, receivedFen: 2_000 }),
      bill('void', { status: 'VOID', totalFen: 90_000 }),
      bill('deleted', { deletedAt: '2026-12-14T00:00:00.000Z', totalFen: 90_000 }),
    ]);
    expect(index.byPatient.get('p1')?.outstandingFen).toBe(8_000);
  });

  it('无就诊账单也计入患者欠费，但不虚构就诊收费状态', () => {
    const index = buildFinancialLinkIndex([
      bill('walk-in', { encounterId: undefined, totalFen: 6_600, receivedFen: 100 }),
    ]);
    expect(index.byPatient.get('p1')?.outstandingFen).toBe(6_500);
    expect(getEncounterFinancialSummary(index, { id: 'e1', treatment: '检查' })).toMatchObject({
      hasReceivable: false, outstandingFen: 0, hasCharge: true,
    });
  });

  it('有 receivableId 的旧源收费单号不会被误当成就诊 ID', () => {
    const index = buildFinancialLinkIndex(
      [bill('b1', { receivedFen: 5_000, status: 'PARTIAL' })],
      [income('t1', { receivableId: 'b1', referenceNo: 'SOURCE-CHARGE-1' })],
    );
    expect(index.byEncounter.get('e1')?.incomeFen).toBe(5_000);
    expect(index.byEncounter.get('other')?.paid).toBeUndefined();
  });

  it('无账单的历史就诊只接受直接以就诊 ID 为 referenceNo 的有效收入', () => {
    const index = buildFinancialLinkIndex([], [
      income('direct', { referenceNo: 'e1', amountFen: 2_000 }),
      income('void', { referenceNo: 'e1', status: 'VOID', amountFen: 9_000 }),
      income('old-source', { referenceNo: 'SOURCE-1', amountFen: 9_000 }),
    ], new Set(['e1']));
    expect(index.byEncounter.get('e1')).toMatchObject({ paid: true, incomeFen: 2_000 });
    expect(index.byEncounter.has('SOURCE-1')).toBe(false);
  });
});
