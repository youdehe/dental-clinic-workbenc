import { describe, expect, it } from 'vitest';
import type { Encounter, Patient, Receivable } from '@/domain/types';
import { buildManagementDiagnostics, type ManagementDiagnosticsInput } from './managementDiagnosticsService';

function encounter(id: string, patch: Partial<Encounter> = {}): Encounter {
  return {
    id, patientId: 'p1', dentistId: 'd1', scheduledAt: '2026-12-10T09:00:00',
    durationMinutes: 30, status: 'COMPLETED', visitType: 'FOLLOW_UP',
    createdAt: '2026-12-10T00:00:00', updatedAt: '2026-12-10T00:00:00',
    ...patch,
  } as Encounter;
}

function bill(id: string, patch: Partial<Receivable> = {}): Receivable {
  return {
    id, billNo: id, patientId: 'p1', dentistId: 'd1', issuedAt: '2026-12-10',
    items: [], totalFen: 10_000, receivedFen: 0, status: 'OPEN',
    createdAt: '2026-12-10T00:00:00', updatedAt: '2026-12-10T00:00:00',
    createdBy: 'u1', syncVersion: 1, ...patch,
  } as Receivable;
}

function patient(id: string, createdAt = '2026-12-05T09:00:00'): Patient {
  return {
    id, chartNo: id, name: id, gender: 'UNKNOWN', status: 'ACTIVE', tags: [], createdAt,
    updatedAt: createdAt, syncVersion: 1,
    tenantId: 't1', clinicId: 'c1', createdBy: 'u1',
  } as Patient;
}

function input(patch: Partial<ManagementDiagnosticsInput> = {}): ManagementDiagnosticsInput {
  return {
    from: '2026-12-01', to: '2026-12-14',
    previousFrom: '2026-11-17', previousTo: '2026-11-30',
    asOfIso: '2026-12-15T23:59:59', today: '2026-12-15',
    encounters: [], patients: [],
    treatmentIncomeFen: 0, previousTreatmentIncomeFen: 0,
    chairRate: null, previousChairRate: null, chairOpenMinutes: 0, previousChairOpenMinutes: 0,
    rangeBills: [],
    ...patch,
  };
}

describe('经营诊断', () => {
  it('按已结束预约计算完成/到院，并与等长上期比较；取消单独统计', () => {
    const current = Array.from({ length: 12 }, (_, index) => encounter(`c${index}`, {
      status: index < 6 ? 'COMPLETED' : index < 8 ? 'ARRIVED' : index < 10 ? 'BOOKED' : 'CANCELLED',
      visitType: index < 6 ? 'FOLLOW_UP' : 'NEW',
    }));
    const previous = Array.from({ length: 10 }, (_, index) => encounter(`p${index}`, {
      scheduledAt: '2026-11-20T09:00:00',
      status: index < 9 ? 'COMPLETED' : 'BOOKED',
    }));

    const result = buildManagementDiagnostics(input({ encounters: [...current, ...previous] }));

    expect(result.metrics.completionRate).toMatchObject({ value: 60, previousValue: 90, delta: -30, numerator: 6, denominator: 10 });
    expect(result.metrics.arrivalRate.value).toBe(80);
    expect(result.metrics.cancellationRate).toMatchObject({ value: 16.7, numerator: 2, denominator: 12 });
    expect(result.metrics.followUpShare.value).toBe(60);
    expect(result.findings.some((item) => item.id === 'completion-drop')).toBe(true);
    expect(result.unavailable.join('')).toContain('真实爽约率');
  });

  it('小样本不触发突变提示；无排班时利用率保持 null', () => {
    const encounters = [
      encounter('current', { status: 'BOOKED' }),
      encounter('previous', { scheduledAt: '2026-11-20T09:00:00', status: 'COMPLETED' }),
    ];
    const result = buildManagementDiagnostics(input({ encounters, chairOpenMinutes: 0, chairRate: null }));

    expect(result.metrics.completionRate.value).toBe(0);
    expect(result.metrics.completionRate.previousValue).toBe(100);
    expect(result.metrics.chairRate.value).toBeNull();
    expect(result.findings.some((item) => item.id === 'completion-drop')).toBe(false);
    expect(result.findings.some((item) => item.id === 'no-data')).toBe(false);
  });

  it('逾期金额只统计有到期日且仍有余额的账单；券结清不误报欠费', () => {
    const overdue = [
      bill('a', { dueDate: '2026-12-10' }),
      bill('b', { dueDate: '2026-12-20' }),
      bill('c', { dueDate: '2026-12-11', receivedFen: 10_000, couponDiscountFen: 10_000, status: 'PAID' }),
    ];
    const result = buildManagementDiagnostics(input({ rangeBills: overdue }));

    expect(result.metrics.overdueOutstandingFen).toMatchObject({ value: 10_000, sampleSize: 1 });
    expect(result.findings.some((item) => item.id === 'overdue')).toBe(true);
    expect(result.findings.some((item) => item.id === 'collection-low')).toBe(true);

    const couponPaid = [
      bill('a', { receivedFen: 10_000, couponDiscountFen: 10_000, status: 'PAID' }),
      bill('b', { receivedFen: 10_000, couponDiscountFen: 10_000, status: 'PAID' }),
      bill('c', { receivedFen: 10_000, couponDiscountFen: 10_000, status: 'PAID' }),
    ];
    const cleared = buildManagementDiagnostics(input({ rangeBills: couponPaid }));
    expect(cleared.metrics.collectionRate.value).toBe(100);
    expect(cleared.findings.some((item) => item.id === 'collection-low')).toBe(false);
    expect(cleared.findings.some((item) => item.id === 'overdue')).toBe(false);
  });

  it('治疗收入下降与新建档案使用真实环比，不把上期为 0 算成百分比增长', () => {
    const result = buildManagementDiagnostics(input({
      treatmentIncomeFen: 70_000, previousTreatmentIncomeFen: 100_000,
      patients: [patient('a'), patient('b', '2026-11-20T09:00:00')],
    }));

    expect(result.metrics.incomeFen).toMatchObject({ value: 70_000, previousValue: 100_000, delta: -30_000 });
    expect(result.metrics.newPatients).toMatchObject({ value: 1, previousValue: 1, delta: 0 });
    expect(result.findings.some((item) => item.id === 'income-drop')).toBe(true);
  });
});
