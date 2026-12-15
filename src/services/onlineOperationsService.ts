import { db } from '@/data/db';
import type {
  Encounter, FinanceTransaction, OnlinePlatform, OnlinePlatformProfile, OnlineWorkItem,
  Patient, Receivable,
} from '@/domain/types';
import { baseFields, BusinessError, queueUpsert, requireActor } from './repository';
import { dateKeyLocal, nowIso } from './id';
import { recordAudit } from './audit';

export const ONLINE_PLATFORMS: Array<{
  id: OnlinePlatform;
  label: string;
  shortLabel: string;
  merchantName: string;
  merchantUrl: string;
  description: string;
  channelHint: string;
}> = [
  {
    id: 'DOUYIN', label: '抖音', shortLabel: '抖音', merchantName: '抖音来客',
    merchantUrl: 'https://life.douyin.com/',
    description: '维护抖音门店、团购内容与评价跟进，追踪抖音来源患者的到院和收款。',
    channelHint: '患者来源可识别：抖音',
  },
  {
    id: 'MEITUAN', label: '美团', shortLabel: '美团', merchantName: '美团商家中心',
    merchantUrl: 'https://epassport.meituan.com/',
    description: '维护美团 / 大众点评门店、团购与评价跟进，追踪渠道患者到院和收款。',
    channelHint: '患者来源可识别：美团、大众点评',
  },
  {
    id: 'AMAP', label: '高德地图', shortLabel: '高德', merchantName: '高德地图标注中心',
    merchantUrl: 'https://g.amap.com/',
    description: '维护高德门店位置、电话、营业时间与图片，追踪地图来源患者的到院和收款。',
    channelHint: '患者来源可识别：高德地图、高德',
  },
];

const PLATFORM_ALIASES: Record<OnlinePlatform, RegExp> = {
  DOUYIN: /抖音|dou\s*yin|douyin/i,
  MEITUAN: /美团|meituan|大众点评|点评|dianping/i,
  AMAP: /高德|amap/i,
};

export function matchOnlinePlatform(source?: string | null): OnlinePlatform | undefined {
  const value = source?.trim();
  if (!value) return undefined;
  const matches = ONLINE_PLATFORMS.filter((item) => PLATFORM_ALIASES[item.id].test(value));
  // “美团/大众点评”属于同一平台；同时出现抖音和高德等多渠道文本时不猜测唯一归属。
  return matches.length === 1 ? matches[0].id : undefined;
}

const inRange = (value: string | undefined, from: string, to: string) => {
  if (!value) return false;
  // 纯日期/本地时间直接取日历日；带 Z 或时区偏移的 ISO 时间先转本地时区。
  const day = /(?:Z|[+-]\d{2}:?\d{2})$/.test(value) ? dateKeyLocal(value) : value.slice(0, 10);
  return day >= from && day <= to;
};

const active = (row: { deletedAt?: string | null }) => !row.deletedAt;
const arrivedStatuses = new Set(['ARRIVED', 'IN_PROGRESS', 'COMPLETED']);
const excludedIncomeCategories = new Set(['MEMBERSHIP_RECHARGE', 'MEMBERSHIP_FEE']);

export interface OnlinePatientEffect {
  patientId: string;
  name: string;
  chartNo: string;
  phone?: string;
  sourceChannel: string;
  createdAt: string;
  isNewInRange: boolean;
  visitCount: number;
  receivedFen: number;
  transactionCount: number;
  lastActivityAt: string;
}

export interface OnlinePlatformEffect {
  platform: OnlinePlatform;
  newPatients: number;
  visitCount: number;
  visitPatients: number;
  receivedFen: number;
  payingPatients: number;
  transactionCount: number;
  promotionFen: number;
  patientRows: OnlinePatientEffect[];
}

export interface OnlineOperationsEffect {
  rows: Record<OnlinePlatform, OnlinePlatformEffect>;
  totals: Omit<OnlinePlatformEffect, 'platform' | 'patientRows'>;
  unattributedPromotionFen: number;
}

export interface OnlineEffectInput {
  patients: Patient[];
  encounters: Encounter[];
  transactions: FinanceTransaction[];
  receivables?: Receivable[];
}

function emptyEffect(platform: OnlinePlatform): OnlinePlatformEffect {
  return {
    platform, newPatients: 0, visitCount: 0, visitPatients: 0,
    receivedFen: 0, payingPatients: 0, transactionCount: 0, promotionFen: 0, patientRows: [],
  };
}

function expensePlatform(record: FinanceTransaction): OnlinePlatform | undefined {
  return matchOnlinePlatform([
    record.summary, record.counterparty, record.note, record.referenceNo,
  ].filter(Boolean).join(' '));
}

/**
 * 按患者当前“来源渠道”归因：新建档、到院、收款分别按各自业务日期落入区间。
 * 收款不含会员卡费/充值，患者退款为负数；推广支出只归集能明确识别平台的市场推广流水。
 */
export function buildOnlineOperationsEffect(
  input: OnlineEffectInput,
  from: string,
  to: string,
): OnlineOperationsEffect {
  const rows = Object.fromEntries(ONLINE_PLATFORMS.map((item) => [item.id, emptyEffect(item.id)])) as Record<OnlinePlatform, OnlinePlatformEffect>;
  const patientPlatform = new Map<string, OnlinePlatform>();
  const patientRows = new Map<string, OnlinePatientEffect>();

  input.patients.filter((patient) => !patient.deletedAt && patient.status !== 'MERGED').forEach((patient) => {
    const platform = matchOnlinePlatform(patient.sourceChannel || patient.source);
    if (!platform) return;
    patientPlatform.set(patient.id, platform);
    const isNewInRange = inRange(patient.createdAt, from, to);
    if (isNewInRange) rows[platform].newPatients += 1;
    patientRows.set(patient.id, {
      patientId: patient.id,
      name: patient.name,
      chartNo: patient.chartNo,
      phone: patient.phone,
      sourceChannel: patient.sourceChannel || (patient.source ?? ''),
      createdAt: patient.createdAt,
      isNewInRange,
      visitCount: 0,
      receivedFen: 0,
      transactionCount: 0,
      lastActivityAt: patient.createdAt,
    });
  });

  const visitPatients = new Map<OnlinePlatform, Set<string>>();
  ONLINE_PLATFORMS.forEach((item) => visitPatients.set(item.id, new Set()));
  input.encounters.filter(active).forEach((encounter) => {
    const platform = patientPlatform.get(encounter.patientId);
    if (!platform || !arrivedStatuses.has(encounter.status)) return;
    const occurredAt = encounter.arrivedAt ?? encounter.registeredAt ?? encounter.scheduledAt;
    if (!inRange(occurredAt, from, to)) return;
    const row = rows[platform];
    row.visitCount += 1;
    visitPatients.get(platform)!.add(encounter.patientId);
    const patient = patientRows.get(encounter.patientId)!;
    patient.visitCount += 1;
    if (occurredAt > patient.lastActivityAt) patient.lastActivityAt = occurredAt;
  });

  const billPatient = new Map(input.receivables?.map((bill) => [bill.id, bill.patientId]) ?? []);
  const payingPatients = new Map<OnlinePlatform, Set<string>>();
  ONLINE_PLATFORMS.forEach((item) => payingPatients.set(item.id, new Set()));
  let unattributedPromotionFen = 0;

  input.transactions.filter(active).forEach((transaction) => {
    if (transaction.status !== 'ACTIVE') return;
    if (!inRange(transaction.occurredAt, from, to)) return;
    if (transaction.type === 'EXPENSE' && transaction.category !== 'REFUND') {
      if (transaction.category !== 'MARKETING') return;
      const platform = expensePlatform(transaction);
      if (platform) rows[platform].promotionFen += Math.abs(transaction.amountFen);
      else unattributedPromotionFen += Math.abs(transaction.amountFen);
      return;
    }
    if (transaction.type === 'INCOME' && excludedIncomeCategories.has(transaction.category)) return;
    const patientId = transaction.patientId ?? (transaction.receivableId ? billPatient.get(transaction.receivableId) : undefined);
    if (!patientId) return;
    const platform = patientPlatform.get(patientId);
    if (!platform) return;
    const signedAmount = transaction.category === 'REFUND' || transaction.type === 'EXPENSE'
      ? -Math.abs(transaction.amountFen)
      : transaction.amountFen;
    const row = rows[platform];
    row.receivedFen += signedAmount;
    row.transactionCount += 1;
    if (signedAmount > 0) payingPatients.get(platform)!.add(patientId);
    const patient = patientRows.get(patientId);
    if (patient) {
      patient.receivedFen += signedAmount;
      patient.transactionCount += 1;
      if (transaction.occurredAt > patient.lastActivityAt) patient.lastActivityAt = transaction.occurredAt;
    }
  });

  ONLINE_PLATFORMS.forEach(({ id }) => {
    rows[id].visitPatients = visitPatients.get(id)!.size;
    rows[id].payingPatients = payingPatients.get(id)!.size;
    rows[id].patientRows = [...patientRows.values()]
      .filter((patient) => patientPlatform.get(patient.patientId) === id)
      .filter((patient) => patient.isNewInRange || patient.visitCount > 0 || patient.transactionCount > 0)
      .sort((a, b) => b.lastActivityAt.localeCompare(a.lastActivityAt));
  });

  const totals = ONLINE_PLATFORMS.reduce((sum, { id }) => {
    const row = rows[id];
    return {
      newPatients: sum.newPatients + row.newPatients,
      visitCount: sum.visitCount + row.visitCount,
      visitPatients: sum.visitPatients + row.visitPatients,
      receivedFen: sum.receivedFen + row.receivedFen,
      payingPatients: sum.payingPatients + row.payingPatients,
      transactionCount: sum.transactionCount + row.transactionCount,
      promotionFen: sum.promotionFen + row.promotionFen,
    };
  }, {
    newPatients: 0, visitCount: 0, visitPatients: 0, receivedFen: 0,
    payingPatients: 0, transactionCount: 0, promotionFen: 0,
  });

  return { rows, totals, unattributedPromotionFen };
}

function normalizeHttpUrl(value: string | undefined, label: string): string | undefined {
  const trimmed = value?.trim();
  if (!trimmed) return undefined;
  let url: URL;
  try { url = new URL(trimmed); }
  catch { throw new BusinessError('ONLINE_URL_INVALID', `${label}需填写完整的 http(s) 网址。`); }
  if (!['http:', 'https:'].includes(url.protocol)) {
    throw new BusinessError('ONLINE_URL_INVALID', `${label}仅支持 http 或 https 网址。`);
  }
  return url.toString();
}

export async function saveOnlineProfile(
  platform: OnlinePlatform,
  input: Pick<OnlinePlatformProfile, 'storeUrl' | 'merchantUrl' | 'accountName' | 'note'>,
  actorId: string,
): Promise<OnlinePlatformProfile> {
  await requireActor(actorId);
  const storeUrl = normalizeHttpUrl(input.storeUrl, '门店主页');
  const merchantUrl = normalizeHttpUrl(input.merchantUrl, '商家后台');
  const accountName = input.accountName?.trim() || undefined;
  const note = input.note?.trim() || undefined;
  if (accountName && accountName.length > 80) throw new BusinessError('ONLINE_ACCOUNT_LONG', '账号/门店名称不能超过 80 个字符。');
  if (note && note.length > 500) throw new BusinessError('ONLINE_NOTE_LONG', '备注不能超过 500 个字符。');
  const existing = await db.onlinePlatformProfiles.where('platform').equals(platform).first();
  const timestamp = nowIso();
  const saved: OnlinePlatformProfile = {
    ...(existing ?? baseFields()),
    platform, storeUrl, merchantUrl, accountName, note,
    updatedAt: timestamp,
    syncVersion: (existing?.syncVersion ?? 0) + 1,
  };
  await db.transaction('rw', [db.onlinePlatformProfiles, db.outbox, db.auditEvents], async () => {
    await db.onlinePlatformProfiles.put(saved);
    await queueUpsert('OnlinePlatformProfile', saved);
    await recordAudit({
      actorId, action: existing ? 'UPDATE' : 'CREATE', entityType: 'OnlinePlatformProfile', entityId: saved.id,
      summary: `保存${ONLINE_PLATFORMS.find((item) => item.id === platform)?.label}线上门店配置`,
      before: existing, after: saved,
    });
  });
  return saved;
}

export interface OnlineWorkInput {
  id?: string;
  platform: OnlinePlatform;
  kind: 'REVIEW' | 'TODO';
  title: string;
  detail?: string;
  dueDate?: string;
}

export async function saveOnlineWork(input: OnlineWorkInput, actorId: string): Promise<OnlineWorkItem> {
  await requireActor(actorId);
  const title = input.title.trim();
  if (!title) throw new BusinessError('ONLINE_WORK_TITLE_REQUIRED', '请填写跟进事项。');
  if (title.length > 120) throw new BusinessError('ONLINE_WORK_TITLE_LONG', '跟进事项不能超过 120 个字符。');
  const detail = input.detail?.trim() || undefined;
  if (detail && detail.length > 1000) throw new BusinessError('ONLINE_WORK_DETAIL_LONG', '跟进说明不能超过 1000 个字符。');
  if (input.dueDate) {
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(input.dueDate);
    const year = Number(match?.[1]);
    const month = Number(match?.[2]);
    const day = Number(match?.[3]);
    const parsed = match ? new Date(year, month - 1, day, 12) : null;
    if (!parsed || parsed.getFullYear() !== year || parsed.getMonth() !== month - 1 || parsed.getDate() !== day) {
      throw new BusinessError('ONLINE_DUE_DATE_INVALID', '请选择有效的计划日期。');
    }
  }
  const existing = input.id ? await db.onlineWorkItems.get(input.id) : undefined;
  if (input.id && (!existing || existing.deletedAt)) throw new BusinessError('ONLINE_WORK_NOT_FOUND', '跟进事项不存在或已删除。');
  const timestamp = nowIso();
  const saved: OnlineWorkItem = {
    ...(existing ?? baseFields()),
    platform: input.platform,
    kind: input.kind,
    title,
    detail,
    dueDate: input.dueDate || undefined,
    status: existing?.status ?? 'OPEN',
    completedAt: existing?.completedAt,
    completedById: existing?.completedById,
    updatedAt: timestamp,
    syncVersion: (existing?.syncVersion ?? 0) + 1,
  };
  await db.transaction('rw', [db.onlineWorkItems, db.outbox, db.auditEvents], async () => {
    await db.onlineWorkItems.put(saved);
    await queueUpsert('OnlineWorkItem', saved);
    await recordAudit({
      actorId, action: existing ? 'UPDATE' : 'CREATE', entityType: 'OnlineWorkItem', entityId: saved.id,
      summary: `${existing ? '更新' : '新增'}${ONLINE_PLATFORMS.find((item) => item.id === input.platform)?.label}运营跟进：${title}`,
      before: existing, after: saved,
    });
  });
  return saved;
}

export async function setOnlineWorkStatus(
  id: string,
  status: 'OPEN' | 'DONE',
  actorId: string,
): Promise<OnlineWorkItem> {
  await requireActor(actorId);
  const existing = await db.onlineWorkItems.get(id);
  if (!existing || existing.deletedAt) throw new BusinessError('ONLINE_WORK_NOT_FOUND', '跟进事项不存在或已删除。');
  const timestamp = nowIso();
  const saved: OnlineWorkItem = {
    ...existing,
    status,
    completedAt: status === 'DONE' ? timestamp : undefined,
    completedById: status === 'DONE' ? actorId : undefined,
    updatedAt: timestamp,
    syncVersion: existing.syncVersion + 1,
  };
  await db.transaction('rw', [db.onlineWorkItems, db.outbox, db.auditEvents], async () => {
    await db.onlineWorkItems.put(saved);
    await queueUpsert('OnlineWorkItem', saved);
    await recordAudit({
      actorId, action: status === 'DONE' ? 'CONFIRM' : 'UPDATE', entityType: 'OnlineWorkItem', entityId: id,
      summary: `${status === 'DONE' ? '完成' : '重新打开'}线上运营跟进：${existing.title}`,
      before: existing, after: saved,
    });
  });
  return saved;
}
