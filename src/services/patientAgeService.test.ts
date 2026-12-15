import { describe, expect, it } from 'vitest';
import type { Patient } from '@/domain/types';
import { buildPatientAgeDistribution, PATIENT_AGE_BUCKETS } from './patientAgeService';

function patient(id: string, patch: Partial<Patient> = {}): Patient {
  return {
    id, chartNo: id, name: id, gender: 'UNKNOWN', status: 'ACTIVE', tags: [],
    createdAt: '2026-01-01T00:00:00', updatedAt: '2026-01-01T00:00:00', syncVersion: 1,
    ...patch,
  } as Patient;
}

describe('患者年龄构成', () => {
  it('按出生日期优先计算年龄，排除删除和合并档案，并将未知年龄单列', () => {
    const today = new Date(2026, 11, 15);
    const patients: Patient[] = [
      patient('a', { birthDate: '2020-12-16', age: 99 }), // 明天满 6 岁，仍属于 0–6。
      patient('b', { birthDate: '2019-12-15' }), // 今天满 7 岁。
      patient('c', { age: 15 }),
      patient('d', { age: 25 }),
      patient('e', { age: 30 }),
      patient('f', { age: 40 }),
      patient('g', { age: 50 }),
      patient('h', { age: 70 }),
      patient('unknown'),
      patient('invalid', { age: -1 }),
      patient('deleted', { age: 30, deletedAt: '2026-12-01T00:00:00' }),
      patient('merged', { age: 30, status: 'MERGED' }),
    ];

    const result = buildPatientAgeDistribution(patients, today);

    expect(result.totalPatients).toBe(10);
    expect(result.knownAgeCount).toBe(8);
    expect(result.unknownAgeCount).toBe(2);
    expect(result.buckets.map((bucket) => bucket.count)).toEqual([1, 1, 1, 1, 1, 1, 1, 1]);
    expect(result.buckets.every((bucket) => bucket.percent === 12.5)).toBe(true);
  });

  it('覆盖各年龄段边界；未来或非法出生日期不进入分布', () => {
    const today = new Date(2026, 11, 15);
    const ages = [0, 6, 7, 12, 13, 17, 18, 25, 26, 35, 36, 45, 46, 60, 61, 120];
    const patients = ages.map((age, index) => patient(`age-${index}`, { age }));
    patients.push(patient('future-birth', { birthDate: '2027-01-01' }));
    patients.push(patient('bad-birth', { birthDate: 'not-a-date' }));

    const result = buildPatientAgeDistribution(patients, today);

    expect(result.knownAgeCount).toBe(16);
    expect(result.unknownAgeCount).toBe(2);
    expect(result.buckets.map((bucket) => bucket.count)).toEqual([2, 2, 2, 2, 2, 2, 2, 2]);
    expect(PATIENT_AGE_BUCKETS).toHaveLength(8);
  });

  it('没有有效年龄时占比为 null，不伪造 0% 分母', () => {
    const result = buildPatientAgeDistribution([patient('unknown')], new Date(2026, 11, 15));

    expect(result).toMatchObject({ totalPatients: 1, knownAgeCount: 0, unknownAgeCount: 1 });
    expect(result.buckets.every((bucket) => bucket.count === 0 && bucket.percent === null)).toBe(true);
  });
});
