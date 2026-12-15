import { describe, expect, it } from 'vitest';
import type { Encounter, FinanceTransaction, Membership, Patient, Receivable } from '@/domain/types';
import { buildAnnualOperations, collectOperationYears } from './annualOperationsService';

function finance(id: string, patch: Partial<FinanceTransaction> = {}): FinanceTransaction {
  return {
    id, type: 'INCOME', category: 'TREATMENT', amountFen: 10_000,
    occurredAt: '2026-03-05', status: 'ACTIVE', paymentMethod: 'WECHAT',
    summary: id, transactionNo: id, createdAt: '2026-03-05', updatedAt: '2026-03-05',
    createdBy: 'u1', syncVersion: 1, ...patch,
  } as FinanceTransaction;
}

function bill(id: string, patch: Partial<Receivable> = {}): Receivable {
  return {
    id, billNo: id, patientId: 'p1', dentistId: 'u1', issuedAt: '2026-03-02',
    totalFen: 20_000, receivedFen: 5_000, status: 'PARTIAL',
    items: [{ name: '全冠修复', category: '修复', quantity: 1, unitPriceFen: 20_000, amountFen: 20_000 }],
    createdAt: '2026-03-02', updatedAt: '2026-03-02', createdBy: 'u1', syncVersion: 1,
    ...patch,
  } as Receivable;
}

function encounter(id: string, patch: Partial<Encounter> = {}): Encounter {
  return {
    id, patientId: 'p1', dentistId: 'u1', scheduledAt: '2026-03-08',
    status: 'COMPLETED', visitType: 'NEW',
    createdAt: '2026-03-08', updatedAt: '2026-03-08', createdBy: 'u1', syncVersion: 1,
    ...patch,
  } as Encounter;
}

function patient(id: string, patch: Partial<Patient> = {}): Patient {
  return {
    id, chartNo: id, name: id, gender: 'FEMALE', status: 'ACTIVE', tags: [],
    createdAt: '2026-03-02T09:00:00', updatedAt: '2026-03-02T09:00:00', syncVersion: 1,
    ...patch,
  } as Patient;
}

function membership(id: string, patch: Partial<Membership> = {}): Membership {
  return {
    id, patientId: 'p1', planName: '洁牙年卡', level: 'BASIC',
    startDate: '2026-03-01', endDate: '2027-03-01', feeFen: 1_500,
    status: 'ACTIVE', isRenewal: false,
    createdAt: '2026-03-01', updatedAt: '2026-03-01', createdBy: 'u1', syncVersion: 1,
    ...patch,
  } as Membership;
}

describe('年度经营数据聚合', () => {
  it('按自然月汇总应收快照、实际收支、就诊和会员，并排除跨年及作废记录', () => {
    const summary = buildAnnualOperations({
      year: '2026', asOf: '2026-12-13',
      finance: [
        finance('income'),
        finance('expense', { type: 'EXPENSE', category: 'LAB', amountFen: 4_000, occurredAt: '2026-03-20' }),
        finance('void', { amountFen: 99_999, status: 'VOID' }),
        finance('last-year', { occurredAt: '2025-12-31' }),
      ],
      receivables: [
        bill('bill'),
        bill('void-bill', { status: 'VOID', totalFen: 50_000 }),
        bill('last-year-bill', { issuedAt: '2025-12-31' }),
      ],
      encounters: [
        encounter('new'),
        encounter('follow', { visitType: 'FOLLOW_UP' }),
        encounter('cancelled', { status: 'CANCELLED' }),
      ],
      memberships: [
        membership('new-member'),
        membership('renew', { isRenewal: true, startDate: '2026-04-01' }),
        membership('cancelled-member', { status: 'CANCELLED' }),
      ],
      patients: [
        patient('created-march'),
        patient('created-april', { createdAt: '2026-04-02T09:00:00' }),
        patient('deleted', { deletedAt: '2026-03-03T09:00:00' }),
        patient('merged', { status: 'MERGED' }),
        patient('last-year', { createdAt: '2025-12-31T09:00:00' }),
      ],
    });

    const march = summary.months[2];
    expect(march.billedFen).toBe(20_000);
    expect(march.billReceivedFen).toBe(5_000);
    expect(march.outstandingFen).toBe(15_000);
    expect(march.incomeFen).toBe(10_000);
    expect(march.expenseFen).toBe(4_000);
    expect(march.netCashFen).toBe(6_000);
    expect(march.visitTotal).toBe(2);
    expect(march.visits).toMatchObject({ NEW: 1, FOLLOW_UP: 1 });
    expect(march.newPatients).toBe(1);
    expect(summary.months[3].newPatients).toBe(1);
    expect(march.newMemberships).toBe(1);
    expect(summary.months[3].renewalMemberships).toBe(1);
    expect(summary.totals.billedFen).toBe(20_000);
    expect(summary.totals.visitCount).toBe(2);
    expect(summary.totals.newPatientCount).toBe(2);
    expect(summary.visitsByType.FOLLOW_UP).toBe(1);
  });

  it('排除晚于统计截止日的未来流水、预约、开单和会员卡', () => {
    const summary = buildAnnualOperations({
      year: '2026', asOf: '2026-12-13',
      finance: [finance('future-income', { occurredAt: '2026-12-14' })],
      receivables: [bill('future-bill', { issuedAt: '2026-12-14' })],
      encounters: [encounter('future-visit', { scheduledAt: '2026-12-14' })],
      memberships: [membership('future-member', { startDate: '2026-12-14' })],
      patients: [patient('future-patient', { createdAt: '2026-12-14T09:00:00' })],
    });

    expect(summary.totals.incomeFen).toBe(0);
    expect(summary.totals.billedFen).toBe(0);
    expect(summary.totals.visitCount).toBe(0);
    expect(summary.totals.newMemberships).toBe(0);
    expect(summary.totals.newPatientCount).toBe(0);
    expect(summary.completedEncounterCount).toBe(0);
  });

  it('项目按名称和分类汇总数量及应收金额，支出按实际分类排序', () => {
    const summary = buildAnnualOperations({
      year: '2026', asOf: '2026-12-13',
      finance: [
        finance('salary', { type: 'EXPENSE', category: 'SALARY', amountFen: 8_000 }),
        finance('lab', { type: 'EXPENSE', category: 'LAB', amountFen: 3_000 }),
      ],
      receivables: [bill('a'), bill('b', {
        items: [{ name: '全冠修复', category: '修复', quantity: 2, unitPriceFen: 20_000, amountFen: 40_000 }],
      })],
      encounters: [], memberships: [],
    });

    expect(summary.projects).toHaveLength(1);
    expect(summary.projects[0].quantity).toBe(3);
    expect(summary.projects[0].amountFen).toBe(60_000);
    expect(summary.projectTotalFen).toBe(60_000);
    expect(summary.expenseByCategory.map((item) => item.category)).toEqual(['SALARY', 'LAB']);
  });

  it('诊断按换行、分号和序号拆分，同份病历重复原文只计一次，未完成就诊不纳入', () => {
    const summary = buildAnnualOperations({
      year: '2026', asOf: '2026-12-13', finance: [], receivables: [], memberships: [],
      encounters: [
        encounter('one', { diagnosis: '1. 慢性牙周炎\n2、牙龈炎；慢性牙周炎' }),
        encounter('two', { diagnosis: '慢性牙周炎；龋病' }),
        encounter('draft', { status: 'IN_PROGRESS', diagnosis: '不应统计' }),
        encounter('empty', { diagnosis: '   ' }),
      ],
    });

    expect(summary.completedEncounterCount).toBe(3);
    expect(summary.completedWithDiagnosisCount).toBe(2);
    expect(summary.diagnosisEncounterCount).toBe(2);
    expect(summary.diagnoses[0]).toEqual({ label: '慢性牙周炎', value: 2 });
    expect(summary.diagnoses.slice(1)).toHaveLength(2);
    expect(summary.diagnoses.slice(1)).toEqual(expect.arrayContaining([
      { label: '牙龈炎', value: 1 },
      { label: '龋病', value: 1 },
    ]));
  });

  it('再消费按实际收款患者去重，仅计此前已有患者付款的再次收款', () => {
    const summary = buildAnnualOperations({
      year: '2026', asOf: '2026-12-31',
      finance: [
        finance('p1-previous-year', { patientId: 'p1', occurredAt: '2025-12-01' }),
        finance('p1-first', { patientId: 'p1', occurredAt: '2026-01-10' }),
        finance('p1-second', { patientId: 'p1', occurredAt: '2026-01-10', amountFen: 2_000 }),
        finance('p2-same-day', { patientId: 'p2', occurredAt: '2026-01-10' }),
        finance('p3-first', { patientId: 'p3', occurredAt: '2026-01-05' }),
        finance('p3-february', { patientId: 'p3', occurredAt: '2026-02-10' }),
        finance('p4-first', { patientId: 'p4', occurredAt: '2026-01-05' }),
        finance('p4-march', { patientId: 'p4', occurredAt: '2026-03-10' }),
        finance('p5-first-after-visit', { patientId: 'p5', occurredAt: '2026-03-15' }),
        finance('no-patient', { occurredAt: '2026-04-10' }),
        finance('void-repeat', { patientId: 'p1', occurredAt: '2026-05-10', status: 'VOID' }),
        finance('deleted-repeat', { patientId: 'p1', occurredAt: '2026-05-11', deletedAt: '2026-05-12' }),
        finance('future-repeat', { patientId: 'p1', occurredAt: '2027-01-10' }),
      ],
      receivables: [
        bill('p3-bill', { patientId: 'p3', issuedAt: '2026-02-01' }),
        bill('p1-deleted-bill', { patientId: 'p1', issuedAt: '2025-12-01', deletedAt: '2025-12-02' }),
      ],
      encounters: [
        encounter('p1-history', { patientId: 'p1', scheduledAt: '2025-12-20' }),
        encounter('p2-first', { patientId: 'p2', scheduledAt: '2026-01-10' }),
        encounter('p5-visit-only', { patientId: 'p5', scheduledAt: '2025-12-01' }),
      ],
      memberships: [],
    });

    expect(summary.months.map((month) => month.repeatPatients).slice(0, 5)).toEqual([1, 1, 1, 0, 0]);
    expect(summary.totals.repeatPatientCount).toBe(3);
  });

  it('年度汇总保留 12 个对齐月份，并排除软删除业务记录', () => {
    const summary = buildAnnualOperations({
      year: '2026', asOf: '2026-12-31',
      finance: [finance('deleted-income', { deletedAt: '2026-03-06' })],
      receivables: [bill('deleted-bill', { deletedAt: '2026-03-06' })],
      encounters: [encounter('deleted-visit', { deletedAt: '2026-03-06' })],
      memberships: [membership('deleted-member', { deletedAt: '2026-03-06' })],
    });

    expect(summary.months).toHaveLength(12);
    expect(summary.months.map((month) => month.key)).toEqual(
      Array.from({ length: 12 }, (_, index) => `2026-${String(index + 1).padStart(2, '0')}`),
    );
    expect(summary.totals.incomeFen).toBe(0);
    expect(summary.totals.billedFen).toBe(0);
    expect(summary.totals.visitCount).toBe(0);
    expect(summary.totals.newMemberships).toBe(0);
  });

  it('年份选择包含当前年及业务记录年份并倒序排列', () => {
    expect(collectOperationYears(['2024-01-01', '2026-02-01', undefined, 'bad'], '2026'))
      .toEqual(['2026', '2024']);
  });
});
