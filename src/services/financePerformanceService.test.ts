import { describe, expect, it } from 'vitest';
import type {
  Consultation, FinanceTransaction, Patient, Receivable, User,
} from '@/domain/types';
import {
  buildFinancePerformance, filterPerformanceDetails, sumPerformanceRows,
} from './financePerformanceService';

const doctor = user('doc-1', 'DENTIST', '张医生');
const nurse = user('nurse-1', 'ASSISTANT', '李护士', '护士');
const assistant = user('assistant-1', 'ASSISTANT', '王助理', '助理');
const consultant = user('consultant-1', 'RECEPTION', '赵咨询', '咨询师');
const users = [doctor, nurse, assistant, consultant];
const patient = { id: 'patient-1', name: '测试患者', chartNo: 'M001', phone: '13800000000' } as Patient;

function user(id: string, role: User['role'], name: string, title = ''): User {
  return {
    id, tenantId: 't', clinicId: 'c', createdAt: '2026-01-01T00:00:00', updatedAt: '2026-01-01T00:00:00',
    syncVersion: 1, name, role, title, active: true, initials: name.slice(0, 1), color: '#000000',
  };
}

function bill(overrides: Partial<Receivable> = {}): Receivable {
  const items = overrides.items ?? [
    { id: 'ri-1', name: '根管治疗', category: '牙体牙髓', quantity: 1, unitPriceFen: 10000, amountFen: 9000, dentistId: doctor.id, nurseId: nurse.id, receivedFen: 6000 },
    { id: 'ri-2', name: '全瓷冠', category: '修复', quantity: 1, unitPriceFen: 5000, amountFen: 4000, dentistId: doctor.id, nurseId: nurse.id, receivedFen: 3000 },
  ];
  return {
    id: 'bill-1', tenantId: 't', clinicId: 'c', createdAt: '2026-12-01T09:00:00', updatedAt: '2026-12-01T09:00:00',
    syncVersion: 1, billNo: 'AR-1', patientId: patient.id, dentistId: doctor.id, issuedAt: '2026-12-01',
    items, originalFen: 15000, totalFen: 13000, discountFen: 2000, receivedFen: 9000, status: 'PARTIAL',
    ...overrides,
  };
}

function transaction(overrides: Partial<FinanceTransaction> = {}): FinanceTransaction {
  return {
    id: 'tx-1', tenantId: 't', clinicId: 'c', createdAt: '2026-12-02T09:00:00', updatedAt: '2026-12-02T09:00:00',
    syncVersion: 1, transactionNo: 'PAY-1', type: 'INCOME', category: 'TREATMENT', amountFen: 9000,
    occurredAt: '2026-12-02', paymentMethod: 'WECHAT', summary: '收治疗费', status: 'ACTIVE',
    recordedBy: 'front', patientId: patient.id, receivableId: 'bill-1', ...overrides,
  };
}

const consultation = {
  id: 'consult-1', patientId: patient.id, consultantId: consultant.id, visitedAt: '2026-11-30',
} as Consultation;

function build(receivables = [bill()], transactions = [transaction()], consultations = [consultation]) {
  return buildFinancePerformance({ users, patients: [patient], receivables, transactions, consultations }, '2026-12-01', '2026-12-31');
}

describe('financePerformanceService', () => {
  it('按开单日期汇总应收、减免和欠费，医生/护士/咨询使用各自归属', () => {
    const result = build();
    const doctorRow = result.rows.doctors[0];
    expect(doctorRow).toMatchObject({ receivableFen: 13000, discountFen: 2000, outstandingFen: 4000 });
    expect(result.rows.nurses[0]).toMatchObject({ receivableFen: 13000, discountFen: 2000, outstandingFen: 4000 });
    expect(result.rows.consultants[0]).toMatchObject({ receivableFen: 13000, discountFen: 2000, outstandingFen: 4000 });
    expect(result.rows.assistants).toHaveLength(1);
    expect(result.rows.assistants[0]).toMatchObject({ userId: assistant.id, receivedFen: 0 });
    expect(sumPerformanceRows(result.rows.doctors).receivableFen).toBe(13000);
    expect(sumPerformanceRows(result.categories).receivableFen).toBe(13000);
    expect(result.categories.find((row) => row.userName === '牙体牙髓')?.receivableFen).toBe(9000);
    expect(result.categories.find((row) => row.userName === '修复')?.receivableFen).toBe(4000);
  });

  it('实收按收款日期和项目权重分摊，退款保持负数且总额守恒', () => {
    const refund = transaction({ id: 'tx-2', transactionNo: 'RF-1', type: 'EXPENSE', category: 'REFUND', amountFen: 1000, occurredAt: '2026-12-03' });
    const result = build([bill()], [transaction(), refund]);
    expect(result.details).toHaveLength(4);
    expect(result.details.reduce((sum, row) => sum + row.amountFen, 0)).toBe(8000);
    expect(result.rows.doctors[0].receivedFen).toBe(8000);
    expect(result.rows.nurses[0].receivedFen).toBe(8000);
    expect(result.rows.consultants[0].receivedFen).toBe(8000);
    expect(result.categories.reduce((sum, row) => sum + row.receivedFen, 0)).toBe(8000);
    const negative = result.details.filter((row) => row.amountFen < 0);
    expect(negative).toHaveLength(2);
    expect(negative.reduce((sum, row) => sum + row.amountFen, 0)).toBe(-1000);
  });

  it('排除作废流水、作废账单和区间外记录，旧流水进入未归属', () => {
    const result = build(
      [bill({ id: 'void', status: 'VOID' }), bill({ id: 'old', issuedAt: '2026-11-30' })],
      [
        transaction({ id: 'active-void', status: 'VOID' }),
        transaction({ id: 'old-tx', occurredAt: '2026-11-30' }),
        transaction({ id: 'legacy', receivableId: undefined, patientId: undefined, amountFen: 500 }),
      ],
      [],
    );
    expect(result.rows.doctors[0].receivedFen).toBe(0);
    expect(result.unassigned.receivedFen).toBe(500);
    expect(result.details).toHaveLength(1);
    expect(result.details[0]).toMatchObject({ patientName: '未关联患者', doctorName: '未归属医生', amountFen: 500 });
  });

  it('房租、工资和采购等运营支出不进入绩效，只有患者退款计为负数', () => {
    const result = build([], [
      transaction({ id: 'rent', type: 'EXPENSE', category: 'RENT', amountFen: 5000, receivableId: undefined }),
      transaction({ id: 'salary', type: 'EXPENSE', category: 'SALARY', amountFen: 9000, receivableId: undefined }),
      transaction({ id: 'refund', type: 'EXPENSE', category: 'REFUND', amountFen: 500, receivableId: undefined }),
    ]);
    expect(result.details).toHaveLength(1);
    expect(result.details[0]).toMatchObject({ amountFen: -500, chargeType: '退款 / 支出' });
    expect(result.unassigned.receivedFen).toBe(-500);
    expect(result.categories.reduce((sum, row) => sum + row.receivedFen, 0)).toBe(-500);
  });

  it('按收费大类汇总，明细支持患者、项目、单号、收费类型和医生筛选', () => {
    const result = build();
    const categories = buildFinancePerformance(
      { users, patients: [patient], receivables: [bill()], transactions: [transaction()], consultations: [] },
      '2026-12-01', '2026-12-31', 'categories',
    );
    expect(categories.categories.map((row) => row.userName).sort()).toEqual(['修复', '牙体牙髓']);
    expect(sumPerformanceRows(categories.categories).receivedFen).toBe(9000);
    expect(filterPerformanceDetails(result.details, { patientKeyword: 'M001' })).toHaveLength(2);
    expect(filterPerformanceDetails(result.details, { projectKeyword: '全瓷冠' })).toHaveLength(1);
    expect(filterPerformanceDetails(result.details, { transactionNo: 'PAY-1' })).toHaveLength(2);
    expect(filterPerformanceDetails(result.details, { team: 'doctors', userId: doctor.id })).toHaveLength(2);
    expect(filterPerformanceDetails(result.details, { team: 'nurses', userId: nurse.id })).toHaveLength(2);
    expect(filterPerformanceDetails(result.details, { team: 'consultants', userId: consultant.id })).toHaveLength(2);
    expect(filterPerformanceDetails(result.details, { doctorId: 'missing' })).toHaveLength(0);
  });
});
