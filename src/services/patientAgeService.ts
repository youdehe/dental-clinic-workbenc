import type { Patient } from '@/domain/types';
import { ageFromBirthDate } from './id';

export const PATIENT_AGE_BUCKETS = [
  { id: '0-6', label: '0–6 岁', shortLabel: '0–6', min: 0, max: 6 },
  { id: '7-12', label: '7–12 岁', shortLabel: '7–12', min: 7, max: 12 },
  { id: '13-17', label: '13–17 岁', shortLabel: '13–17', min: 13, max: 17 },
  { id: '18-25', label: '18–25 岁', shortLabel: '18–25', min: 18, max: 25 },
  { id: '26-35', label: '26–35 岁', shortLabel: '26–35', min: 26, max: 35 },
  { id: '36-45', label: '36–45 岁', shortLabel: '36–45', min: 36, max: 45 },
  { id: '46-60', label: '46–60 岁', shortLabel: '46–60', min: 46, max: 60 },
  { id: '61+', label: '61 岁以上', shortLabel: '61+', min: 61, max: Number.POSITIVE_INFINITY },
] as const;

export interface PatientAgeBucket {
  id: string;
  label: string;
  shortLabel: string;
  count: number;
  /** 占已知年龄患者的百分比，保留一位小数；无有效年龄时为 null。 */
  percent: number | null;
}

export interface PatientAgeDistribution {
  totalPatients: number;
  knownAgeCount: number;
  unknownAgeCount: number;
  buckets: PatientAgeBucket[];
}

/**
 * 在册患者年龄构成：出生日期优先，其次使用建档时记录的年龄。
 * 年龄未知或非法的患者不计入分布分母，但单独计入 unknownAgeCount。
 */
export function buildPatientAgeDistribution(
  patients: Patient[],
  today = new Date(),
): PatientAgeDistribution {
  const activePatients = patients.filter((patient) => !patient.deletedAt && patient.status !== 'MERGED');
  const counts = new Map<string, number>(PATIENT_AGE_BUCKETS.map((bucket) => [bucket.id, 0]));
  let knownAgeCount = 0;

  for (const patient of activePatients) {
    const age = ageFromBirthDate(patient.birthDate, patient.age, today);
    if (age === null) continue;
    const bucket = PATIENT_AGE_BUCKETS.find((item) => age >= item.min && age <= item.max);
    if (!bucket) continue;
    counts.set(bucket.id, (counts.get(bucket.id) ?? 0) + 1);
    knownAgeCount += 1;
  }

  return {
    totalPatients: activePatients.length,
    knownAgeCount,
    unknownAgeCount: activePatients.length - knownAgeCount,
    buckets: PATIENT_AGE_BUCKETS.map((bucket) => {
      const count = counts.get(bucket.id) ?? 0;
      return {
        id: bucket.id,
        label: bucket.label,
        shortLabel: bucket.shortLabel,
        count,
        percent: knownAgeCount > 0 ? Math.round(count / knownAgeCount * 1000) / 10 : null,
      };
    }),
  };
}
