export function createId(prefix = ''): string {
  const value = crypto.randomUUID();
  return prefix ? `${prefix}_${value}` : value;
}

export function dateKeyLocal(value: string | Date): string {
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
  const date = typeof value === 'string' ? new Date(value) : value;
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function todayLocal(): string {
  return dateKeyLocal(new Date());
}

export function nowIso(): string {
  return new Date().toISOString();
}

export function startOfLocalDay(date = new Date()): string {
  const value = new Date(date);
  value.setHours(0, 0, 0, 0);
  return value.toISOString();
}

export function endOfLocalDay(date = new Date()): string {
  const value = new Date(date);
  value.setHours(23, 59, 59, 999);
  return value.toISOString();
}

export function ageFromBirthDate(birthDate?: string, recordedAge?: number, now = new Date()): number | null {
  if (!birthDate) {
    return recordedAge !== undefined && Number.isInteger(recordedAge) && recordedAge >= 0 && recordedAge <= 120
      ? recordedAge
      : null;
  }
  const birth = new Date(`${birthDate}T00:00:00`);
  if (Number.isNaN(birth.getTime())) return null;
  let age = now.getFullYear() - birth.getFullYear();
  const month = now.getMonth() - birth.getMonth();
  if (month < 0 || (month === 0 && now.getDate() < birth.getDate())) age -= 1;
  return age >= 0 && age < 130 ? age : null;
}

export const CHILD_TAG = '儿童';
export const SENIOR_TAG = '老年人';

/** 按年龄派生的展示标签：小于 14 岁为儿童，60 岁及以上为老年人；不写入患者标签库，随年龄自动变化。 */
export function ageGroupTags(age: number | null): string[] {
  if (age === null) return [];
  if (age < 14) return [CHILD_TAG];
  if (age >= 60) return [SENIOR_TAG];
  return [];
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  const index = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  return `${(bytes / 1024 ** index).toFixed(index === 0 ? 0 : 1)} ${units[index]}`;
}

export async function sha256(file: Blob): Promise<string> {
  if (!crypto.subtle) {
    // 非安全上下文的本地开发兜底；localhost 与 HTTPS 均使用 WebCrypto。
    const buffer = await file.arrayBuffer();
    let hash = 2166136261;
    const bytes = new Uint8Array(buffer);
    for (let index = 0; index < bytes.length; index += 1) {
      hash ^= bytes[index];
      hash = Math.imul(hash, 16777619);
    }
    return `fnv1a-${(hash >>> 0).toString(16)}`;
  }
  // 大 CBCT / 口扫压缩包不能一次性 arrayBuffer()，按 8 MB 分块计算。
  const { sha256: nobleSha256 } = await import('@noble/hashes/sha2.js');
  const hash = nobleSha256.create();
  const chunkSize = 8 * 1024 * 1024;
  for (let offset = 0; offset < file.size; offset += chunkSize) {
    const buffer = await file.slice(offset, Math.min(file.size, offset + chunkSize)).arrayBuffer();
    hash.update(new Uint8Array(buffer));
  }
  return Array.from(hash.digest()).map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

export function downloadBlob(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = fileName;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function formatDate(value?: string, withTime = false): string {
  if (!value) return '—';
  const date = new Date(value.length === 10 ? `${value}T00:00:00` : value);
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat('zh-CN', {
    year: 'numeric', month: '2-digit', day: '2-digit',
    ...(withTime ? { hour: '2-digit', minute: '2-digit', hour12: false } : {}),
  }).format(date).replaceAll('/', '-');
}

export function formatTime(value?: string): string {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  return new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false }).format(date);
}

export function daysBetween(a: string, b: string): number {
  const first = new Date(`${a.slice(0, 10)}T00:00:00`).getTime();
  const second = new Date(`${b.slice(0, 10)}T00:00:00`).getTime();
  return Math.round((second - first) / 86_400_000);
}
