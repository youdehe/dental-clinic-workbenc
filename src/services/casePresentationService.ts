import { db } from '@/data/db';
import type {
  ClinicalAsset, Encounter, FollowUp, LabOrder, OralExam, Patient, PeriodontalExam, User,
} from '@/domain/types';
import { dateKeyLocal } from './id';
import { recordAudit } from './audit';

export interface CaseVisitRow {
  encounter: Encounter;
  dentistName: string;
  assetCount: number;
  hasRecord: boolean;
  treatmentItems: string[];
}

export interface CasePresentationAccess {
  encounters: boolean;
  assets: boolean;
  followUps: boolean;
  labOrders: boolean;
}

export interface CasePresentationData {
  patient: Patient;
  visits: CaseVisitRow[];
  assets: ClinicalAsset[];
  oralExams: OralExam[];
  perioExams: PeriodontalExam[];
  followUps: FollowUp[];
  labOrders: LabOrder[];
  dentists: User[];
  access: CasePresentationAccess;
}

export interface CasePatientListItem {
  patient: Patient;
  visitCount: number;
  treatmentCount: number;
  assetCount: number;
  lastVisitAt?: string;
  hasRecord: boolean;
}

export function hasClinicalRecord(encounter: Encounter): boolean {
  return !!(encounter.recordHasContent || encounter.diagnosis || encounter.treatment
    || encounter.chiefComplaint || encounter.presentIllness || encounter.oralExam
    || encounter.auxiliaryExam || encounter.treatmentPlan || encounter.orders);
}

export function isVisibleEncounter(encounter: Encounter): boolean {
  return !encounter.deletedAt && encounter.status !== 'CANCELLED';
}

export function isVisibleAsset(asset: ClinicalAsset): boolean {
  return !asset.deletedAt && asset.status === 'READY' && !!asset.blobId;
}

export async function listCasePatients(access: { encounters: boolean; assets: boolean }): Promise<CasePatientListItem[]> {
  const [patients, encounters, assets] = await Promise.all([
    db.patients.toArray(),
    access.encounters ? db.encounters.toArray() : Promise.resolve([] as Encounter[]),
    access.assets ? db.assets.toArray() : Promise.resolve([] as ClinicalAsset[]),
  ]);
  const activePatients = patients.filter((patient) => !patient.deletedAt && patient.status !== 'MERGED');
  return activePatients.map((patient) => {
    const visits = encounters.filter((item) => item.patientId === patient.id && isVisibleEncounter(item));
    const withTreatment = visits.filter((item) => item.treatment?.trim() || item.treatmentTags?.length);
    const patientAssets = assets.filter((item) => item.patientId === patient.id && isVisibleAsset(item));
    const dated = [...visits].sort((a, b) => b.scheduledAt.localeCompare(a.scheduledAt));
    return {
      patient,
      visitCount: visits.length,
      treatmentCount: withTreatment.length,
      assetCount: patientAssets.length,
      lastVisitAt: dated[0]?.scheduledAt ?? patient.lastVisitAt,
      hasRecord: visits.some(hasClinicalRecord),
    };
  }).sort((a, b) => (b.lastVisitAt ?? '').localeCompare(a.lastVisitAt ?? '') || a.patient.name.localeCompare(b.patient.name, 'zh-CN'));
}

export async function loadCasePresentation(patientId: string, access: CasePresentationAccess): Promise<CasePresentationData | undefined> {
  const patient = await db.patients.get(patientId);
  if (!patient || patient.deletedAt || patient.status === 'MERGED') return undefined;
  // 无权限模块不发起查询、不进入页面状态或导出文本。
  const [encounters, assets, oralExams, perioExams, followUps, labOrders, users] = await Promise.all([
    access.encounters ? db.encounters.where('patientId').equals(patientId).toArray() : Promise.resolve([] as Encounter[]),
    access.assets ? db.assets.where('patientId').equals(patientId).toArray() : Promise.resolve([] as ClinicalAsset[]),
    access.encounters ? db.oralExams.filter((item) => item.patientId === patientId).toArray().catch(() => [] as OralExam[]) : Promise.resolve([] as OralExam[]),
    access.encounters ? db.exams.filter((item) => item.patientId === patientId).toArray().catch(() => [] as PeriodontalExam[]) : Promise.resolve([] as PeriodontalExam[]),
    access.followUps ? db.followUps.filter((item) => item.patientId === patientId).toArray().catch(() => [] as FollowUp[]) : Promise.resolve([] as FollowUp[]),
    access.labOrders ? db.labOrders.filter((item) => item.patientId === patientId).toArray().catch(() => [] as LabOrder[]) : Promise.resolve([] as LabOrder[]),
    access.encounters ? db.users.toArray() : Promise.resolve([] as User[]),
  ]);
  const visibleEncounters = encounters.filter(isVisibleEncounter)
    .sort((a, b) => b.scheduledAt.localeCompare(a.scheduledAt));
  const visibleAssets = assets.filter(isVisibleAsset)
    .sort((a, b) => b.examinedAt.localeCompare(a.examinedAt));
  const dentists = users.filter((user) => user.active);
  const dentistMap = new Map(dentists.map((user) => [user.id, user.name]));
  const visits = visibleEncounters.map((encounter) => ({
    encounter,
    dentistName: dentistMap.get(encounter.dentistId) ?? '未记录医生',
    assetCount: visibleAssets.filter((asset) => asset.encounterId === encounter.id).length,
    hasRecord: hasClinicalRecord(encounter),
    treatmentItems: [
      ...(encounter.treatmentTags ?? []),
      ...(encounter.treatment?.split(/[；;\n]/).map((item) => item.trim()).filter(Boolean) ?? []),
    ].filter((item, index, all) => all.indexOf(item) === index),
  }));
  return {
    patient,
    visits,
    assets: visibleAssets,
    oralExams: oralExams.filter((item) => !item.deletedAt),
    perioExams: perioExams.filter((item) => !item.deletedAt),
    followUps: followUps.filter((item) => !item.deletedAt),
    labOrders: labOrders.filter((item) => !item.deletedAt && item.status !== 'CANCELLED'),
    dentists,
    access,
  };
}

export function filterCasePatients(rows: CasePatientListItem[], keyword: string, onlyWithAssets: boolean): CasePatientListItem[] {
  const query = keyword.trim().toLocaleLowerCase('zh-CN');
  return rows.filter(({ patient, assetCount, visitCount }) => {
    if (onlyWithAssets && assetCount === 0) return false;
    if (!query) return true;
    return [patient.name, patient.chartNo, patient.phone, patient.tags?.join(' ')]
      .some((value) => value?.toLocaleLowerCase('zh-CN').includes(query));
  });
}

export function assetComparisonDate(asset: ClinicalAsset): string {
  return dateKeyLocal(asset.examinedAt);
}

export function sameEncounterAssets(assets: ClinicalAsset[], encounterId?: string): ClinicalAsset[] {
  if (!encounterId) return [];
  return assets.filter((asset) => asset.encounterId === encounterId);
}

export interface CaseChecklistItem {
  key: string;
  label: string;
  done: boolean;
  detail: string;
}

export function buildCaseChecklist(data: CasePresentationData): CaseChecklistItem[] {
  const completedVisits = data.visits.filter((item) => item.encounter.status === 'COMPLETED');
  const records = data.visits.filter((item) => item.hasRecord);
  const treated = data.visits.filter((item) => item.treatmentItems.length || item.encounter.treatment);
  const before = [...data.assets].sort((a, b) => a.examinedAt.localeCompare(b.examinedAt))[0];
  const after = [...data.assets].sort((a, b) => b.examinedAt.localeCompare(a.examinedAt))[0];
  return [
    { key: 'identity', label: '患者身份与编号', done: !!data.patient.name && !!data.patient.chartNo, detail: `${data.patient.name} · ${data.patient.chartNo}` },
    { key: 'record', label: '病历 / 检查记录', done: records.length > 0, detail: data.access.encounters ? (records.length ? `${records.length} 次就诊有病历或检查内容` : '未读取到病历或检查内容') : '无就诊 / 病历模块权限' },
    { key: 'treatment', label: '治疗 / 处置记录', done: treated.length > 0, detail: data.access.encounters ? (treated.length ? `${treated.length} 次就诊有治疗或处置记录` : '未读取到治疗或处置记录') : '无就诊 / 治疗模块权限' },
    { key: 'visits', label: '完成就诊核对', done: completedVisits.length > 0, detail: data.access.encounters ? `${completedVisits.length} 次已完成就诊；预约未到院不计入治疗` : '无就诊模块权限' },
    { key: 'assets', label: '影像资料', done: data.assets.length > 0, detail: data.access.assets ? `${data.assets.length} 份可预览资料` : '无影像模块权限' },
    { key: 'compare', label: '前后影像时间差', done: !!before && !!after && assetComparisonDate(before) !== assetComparisonDate(after), detail: !data.access.assets ? '无影像模块权限' : before && after ? `${assetComparisonDate(before)} 至 ${assetComparisonDate(after)}` : '至少需要两个不同日期的影像才能作前后对照' },
  ];
}

export function caseSummaryText(data: CasePresentationData, checklist: CaseChecklistItem[], generatedBy: string): string {
  const p = data.patient;
  const lines = [
    '病例展示与核对摘要',
    `患者：${p.name}（${p.chartNo}）`,
    `导出时间：${new Date().toLocaleString('zh-CN')}`,
    `生成人：${generatedBy}`,
    '',
    '一、数据完整性核对',
    ...checklist.map((item) => `[${item.done ? '有记录' : '待补充'}] ${item.label}：${item.detail}`),
    '',
    '二、治疗与就诊时间线（按时间倒序）',
    ...data.visits.map(({ encounter, dentistName, treatmentItems, hasRecord }) => [
      `${encounter.scheduledAt}｜${encounter.visitType}｜${encounter.status}｜医生：${dentistName}`,
      `主诉：${encounter.chiefComplaint || '未记录'}`,
      `诊断：${encounter.diagnosis || '未记录'}`,
      `治疗 / 处置：${treatmentItems.join('、') || encounter.treatment || '未记录'}`,
      `医嘱：${encounter.orders || '未记录'}`,
      `病历内容：${hasRecord ? '有' : '无'}；关联影像：${data.assets.filter((a) => a.encounterId === encounter.id).length} 份`,
    ].join('\n')),
    '',
    '三、影像清单',
    ...data.assets.map((asset) => `${asset.examinedAt}｜${asset.title}｜${asset.category}｜${asset.fileName}`),
    '',
    `随访记录：${data.access.followUps ? `${data.followUps.length} 条` : '无权限查看'}；技加工单：${data.access.labOrders ? `${data.labOrders.length} 张` : '无权限查看'}；口腔检查：${data.access.encounters ? `${data.oralExams.length} 次` : '无权限查看'}；牙周检查：${data.access.encounters ? `${data.perioExams.length} 次` : '无权限查看'}。`,
    '',
    '说明：本摘要仅汇总本机已有记录，空白表示未登记或当前权限不可见，不代表未发生。照片比对仅供医生核对，不自动判断疗效；未填写的诊断、治疗和影像不得由展示页补写。',
  ];
  return lines.join('\n');
}

export async function recordCaseExport(patientId: string, actorId: string, format: 'TEXT' | 'PRINT' | 'PPT'): Promise<void> {
  const label = format === 'PRINT' ? '打印' : format === 'PPT' ? '导出演讲 PPT' : '导出';
  await recordAudit({
    actorId, action: 'EXPORT', entityType: 'CasePresentation', entityId: patientId,
    summary: `${label}病例展示与核对摘要`,
  });
}
