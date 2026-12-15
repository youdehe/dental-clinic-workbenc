import { db } from '@/data/db';

const CHART_NO_KEY = 'clinic.patientChartNoSequence';

/** 生成病历号：TJHXS + yyMMdd + 5 位序号；保存时仍由患者服务检查唯一性。 */
export async function suggestChartNo(): Promise<string> {
  const now = new Date();
  const yymmdd = `${String(now.getFullYear()).slice(2)}${String(now.getMonth() + 1).padStart(2, '0')}${String(now.getDate()).padStart(2, '0')}`;
  const prefix = `TJHXS${yymmdd}`;
  let sequence = 0;
  try {
    const stored = Number(globalThis.localStorage?.getItem(CHART_NO_KEY) ?? 0);
    sequence = Number.isFinite(stored) && stored > 0 ? Math.floor(stored) : 0;
  } catch { /* 无本地存储时仅查库生成。 */ }
  const existing = await db.patients.filter((patient) => patient.chartNo.startsWith(prefix)).toArray();
  existing.forEach((patient) => {
    const suffix = patient.chartNo.slice(prefix.length);
    if (/^\d{5,}$/.test(suffix)) sequence = Math.max(sequence, Number(suffix));
  });
  do { sequence += 1; } while (existing.some((patient) => patient.chartNo === `${prefix}${String(sequence).padStart(5, '0')}`));
  try { globalThis.localStorage?.setItem(CHART_NO_KEY, String(sequence)); } catch { /* 存储不可用时仍返回候选编号。 */ }
  return `${prefix}${String(sequence).padStart(5, '0')}`;
}
