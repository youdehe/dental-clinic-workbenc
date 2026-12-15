import { describe, expect, it } from 'vitest';
import type { Encounter, FinanceTransaction, Patient } from '@/domain/types';
import { buildOnlineOperationsEffect, matchOnlinePlatform } from './onlineOperationsService';

function patient(id: string, sourceChannel: string, createdAt = '2026-12-01T09:00:00.000Z'): Patient {
  return {
    id, tenantId: 't', clinicId: 'c', createdAt, updatedAt: createdAt, syncVersion: 1,
    chartNo: id, name: id, gender: 'FEMALE', phone: `1380000${id.padStart(4, '0')}`,
    status: 'ACTIVE', tags: [], sourceChannel,
  } as Patient;
}

function encounter(id: string, patientId: string, scheduledAt: string, status: Encounter['status'] = 'ARRIVED'): Encounter {
  return {
    id, tenantId: 't', clinicId: 'c', createdAt: scheduledAt, updatedAt: scheduledAt, syncVersion: 1,
    patientId, dentistId: 'doctor', scheduledAt, status, visitType: 'NEW', arrivedAt: scheduledAt,
  };
}

function transaction(id: string, patch: Partial<FinanceTransaction>): FinanceTransaction {
  const occurredAt = patch.occurredAt ?? '2026-12-10';
  return {
    id, tenantId: 't', clinicId: 'c', createdAt: occurredAt, updatedAt: occurredAt, syncVersion: 1,
    transactionNo: id, type: 'INCOME', category: 'TREATMENT', amountFen: 10_000,
    occurredAt, paymentMethod: 'WECHAT', summary: '治疗收款', status: 'ACTIVE', recordedBy: 'u',
    ...patch,
  };
}

const FROM = '2026-12-01';
const TO = '2026-12-31';

describe('online operations channel attribution', () => {
  it('recognizes Douyin, Meituan/Dianping and Amap source aliases', () => {
    expect(matchOnlinePlatform('抖音')).toBe('DOUYIN');
    expect(matchOnlinePlatform('美团团购')).toBe('MEITUAN');
    expect(matchOnlinePlatform('大众点评')).toBe('MEITUAN');
    expect(matchOnlinePlatform('高德地图')).toBe('AMAP');
    expect(matchOnlinePlatform('美团 / 大众点评')).toBe('MEITUAN');
    expect(matchOnlinePlatform('抖音、高德地图联合活动')).toBeUndefined();
    expect(matchOnlinePlatform('朋友介绍')).toBeUndefined();
    expect(matchOnlinePlatform('')).toBeUndefined();
  });

  it('separates new patients, actual visits and net receipts by their own dates', () => {
    const patients = [
      patient('dy', '抖音', '2026-12-02T09:00:00.000Z'),
      patient('mt', '美团', '2026-11-02T09:00:00.000Z'),
      patient('amap', '高德地图', '2026-12-03T09:00:00.000Z'),
      patient('other', '转介绍'),
    ];
    const encounters = [
      encounter('e1', 'dy', '2026-12-03T09:00:00'),
      encounter('e2', 'dy', '2026-12-04T09:00:00', 'COMPLETED'),
      encounter('e3', 'dy', '2026-12-05T09:00:00', 'BOOKED'),
      encounter('e4', 'mt', '2026-11-30T09:00:00'),
      encounter('e5', 'amap', '2026-12-06T09:00:00', 'CANCELLED'),
    ];
    const transactions = [
      transaction('t1', { patientId: 'dy', amountFen: 10_000, occurredAt: '2026-12-04' }),
      transaction('t2', { patientId: 'dy', category: 'REFUND', amountFen: 2_000, occurredAt: '2026-12-08' }),
      transaction('t3', { patientId: 'dy', category: 'MEMBERSHIP_RECHARGE', amountFen: 50_000 }),
      transaction('t4', { patientId: 'mt', amountFen: 8_000, occurredAt: '2026-12-05' }),
      transaction('t5', { patientId: 'amap', amountFen: 6_000, status: 'VOID' }),
      transaction('t6', { patientId: 'dy', amountFen: 9_000, occurredAt: '2026-11-30' }),
    ];

    const result = buildOnlineOperationsEffect({ patients, encounters, transactions }, FROM, TO);

    expect(result.rows.DOUYIN.newPatients).toBe(1);
    expect(result.rows.DOUYIN.visitCount).toBe(2);
    expect(result.rows.DOUYIN.visitPatients).toBe(1);
    expect(result.rows.DOUYIN.receivedFen).toBe(8_000);
    expect(result.rows.DOUYIN.transactionCount).toBe(2);
    expect(result.rows.DOUYIN.payingPatients).toBe(1);
    expect(result.rows.MEITUAN.newPatients).toBe(0);
    expect(result.rows.MEITUAN.visitCount).toBe(0);
    expect(result.rows.MEITUAN.receivedFen).toBe(8_000);
    expect(result.rows.AMAP.visitCount).toBe(0);
    expect(result.rows.AMAP.receivedFen).toBe(0);
    expect(result.totals.newPatients).toBe(2);
    expect(result.totals.receivedFen).toBe(16_000);
    expect(result.rows.DOUYIN.patientRows[0]).toMatchObject({ patientId: 'dy', visitCount: 2, receivedFen: 8_000 });
    expect(result.rows.AMAP.patientRows).toHaveLength(1); // 区间内新建档，即使没有到院或收款也保留。
  });

  it('uses receivable patient when transaction lacks direct patientId and excludes deleted records', () => {
    const patients = [patient('mt', '大众点评')];
    const transactions = [
      transaction('t1', { patientId: undefined, receivableId: 'bill1', amountFen: 4_500 }),
      transaction('t2', { patientId: 'mt', deletedAt: '2026-12-10T00:00:00.000Z' }),
    ];
    const result = buildOnlineOperationsEffect({
      patients, encounters: [], transactions,
      receivables: [{ id: 'bill1', patientId: 'mt' } as never],
    }, FROM, TO);
    expect(result.rows.MEITUAN.receivedFen).toBe(4_500);
    expect(result.rows.MEITUAN.transactionCount).toBe(1);
  });

  it('only assigns identifiable marketing expenses and never counts clinic expenses as receipts', () => {
    const transactions = [
      transaction('ad1', { type: 'EXPENSE', category: 'MARKETING', amountFen: 1_500, summary: '抖音门店推广费' }),
      transaction('ad2', { type: 'EXPENSE', category: 'MARKETING', amountFen: 800, counterparty: '美团' }),
      transaction('ad3', { type: 'EXPENSE', category: 'MARKETING', amountFen: 600, summary: '高德旺铺年费' }),
      transaction('ad4', { type: 'EXPENSE', category: 'MARKETING', amountFen: 900, summary: '线上推广' }),
      transaction('ad5', { type: 'EXPENSE', category: 'MARKETING', amountFen: 500, summary: '抖音和高德联合投放' }),
      transaction('rent', { type: 'EXPENSE', category: 'RENT', amountFen: 5_000, summary: '抖音大厦房租' }),
      transaction('void-ad', { type: 'EXPENSE', category: 'MARKETING', amountFen: 700, summary: '抖音推广', status: 'VOID' }),
    ];
    const result = buildOnlineOperationsEffect({ patients: [], encounters: [], transactions }, FROM, TO);
    expect(result.rows.DOUYIN.promotionFen).toBe(1_500);
    expect(result.rows.MEITUAN.promotionFen).toBe(800);
    expect(result.rows.AMAP.promotionFen).toBe(600);
    expect(result.unattributedPromotionFen).toBe(1_400);
    expect(result.totals.receivedFen).toBe(0);
  });

  it('returns no patient activity rows for old unrelated records', () => {
    const patients = [patient('dy', '抖音', '2025-01-01T00:00:00.000Z')];
    const result = buildOnlineOperationsEffect({
      patients,
      encounters: [encounter('old', 'dy', '2025-01-02T00:00:00')],
      transactions: [transaction('old-pay', { patientId: 'dy', occurredAt: '2025-01-03' })],
    }, FROM, TO);
    expect(result.rows.DOUYIN.newPatients).toBe(0);
    expect(result.rows.DOUYIN.patientRows).toHaveLength(0);
  });
});
