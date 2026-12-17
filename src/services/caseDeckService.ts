import { db } from '@/data/db';
import type { AssetCategory, ClinicalAsset, Encounter, Patient } from '@/domain/types';
import { ASSET_CATEGORY, GENDER_LABELS } from '@/domain/labels';
import { ageFromBirthDate, daysBetween, formatDate, todayLocal } from './id';
import {
  hasClinicalRecord, isVisibleAsset, isVisibleEncounter,
  type CasePresentationData, type CaseVisitRow,
} from './casePresentationService';

/**
 * 病例演讲 PPT 的选题、病例检索与内容编排。
 * 只使用本机已有病历、就诊与影像数据，缺失内容保留占位提示，不生成虚构结论。
 */

export interface CaseDeckTopic {
  id: string;
  label: string;
  description: string;
  /** 用于在病历、诊断、处置标签中检索主题相关记录。 */
  keywords: string[];
  /** 主题相关影像分类，命中分类可在检索结果中额外加权。 */
  assetCategories: AssetCategory[];
}

export const CASE_DECK_TOPICS: CaseDeckTopic[] = [
  {
    id: 'general', label: '全科综合', description: '不限定主题，按最近就诊排序全部可展示病例',
    keywords: [], assetCategories: [],
  },
  {
    id: 'ortho', label: '正畸', description: '固定矫治、隐形矫治、扩弓与保持器病例',
    keywords: ['正畸', '矫治', '托槽', '隐形', '隐适美', '牙套', '扩弓', '牵引', '保持器', '头影', '排齐', '支抗', '牙列拥挤'],
    assetCategories: ['ORTHODONTIC', 'CEPHALOGRAM'],
  },
  {
    id: 'implant', label: '种植', description: '种植体植入、骨增量与即刻种植病例',
    keywords: ['种植', '植体', '种植体', '骨增量', '上颌窦', '基台', 'GBR', '植骨', '即刻种植'],
    assetCategories: ['CBCT'],
  },
  {
    id: 'restorative', label: '修复', description: '冠桥、嵌体、贴面与活动义齿修复病例',
    keywords: ['修复', '全冠', '烤瓷', '全瓷', '嵌体', '贴面', '固定桥', '活动义齿', '咬合重建', '桩核'],
    assetCategories: ['LAB_WORK'],
  },
  {
    id: 'perio', label: '牙周', description: '洁治刮治、翻瓣手术与牙周维护病例',
    keywords: ['牙周', '洁治', '刮治', '翻瓣', '龈下', '牙周袋', '松动', 'SRP', '牙周维护'],
    assetCategories: [],
  },
  {
    id: 'aesthetics', label: '美学 / 美白', description: '前牙美学修复、贴面与美白病例',
    keywords: ['美白', '贴面', '美学', '树脂修复', '漂白', '冷光', '前牙美学', '分层修复'],
    assetCategories: ['WHITENING'],
  },
  {
    id: 'endo', label: '根管', description: '根管治疗、根管再治疗与根尖手术病例',
    keywords: ['根管', '根充', '开髓', '根管预备', '热牙胶', '根尖', '再治疗'],
    assetCategories: ['PERIAPICAL'],
  },
  {
    id: 'pediatric', label: '儿牙', description: '乳牙与年轻恒牙治疗、间隙管理病例',
    keywords: ['儿牙', '乳牙', '年轻恒牙', '窝沟封闭', '涂氟', '间隙管理', '预成冠'],
    assetCategories: [],
  },
  {
    id: 'surgery', label: '外科 / 拔牙', description: '阻生齿拔除、外科手术与囊肿处理病例',
    keywords: ['拔牙', '阻生', '智齿', '外科', '囊肿', '多生牙'],
    assetCategories: [],
  },
];

export function findCaseDeckTopic(topicId?: string): CaseDeckTopic {
  return CASE_DECK_TOPICS.find((topic) => topic.id === topicId) ?? CASE_DECK_TOPICS[0];
}

export interface CaseDeckCandidate {
  patient: Patient;
  /** 主题关键词在病历中的命中次数（含影像分类加权）。 */
  matchScore: number;
  matchKeywords: string[];
  samples: string[];
  visitCount: number;
  recordCount: number;
  assetCount: number;
  imageAssetCount: number;
  lastVisitAt?: string;
}

function encounterTexts(encounter: Encounter): string[] {
  return [
    ...(encounter.treatmentTags ?? []),
    encounter.chiefComplaint, encounter.presentIllness, encounter.pastHistory, encounter.allergies,
    encounter.oralExam, encounter.auxiliaryExam, encounter.diagnosis, encounter.treatmentPlan,
    encounter.treatment, encounter.orders, encounter.notes,
  ].map((value) => (value ?? '').trim()).filter(Boolean);
}

function snippet(text: string, max = 30): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  return clean.length > max ? `${clean.slice(0, max)}…` : clean;
}

function scoreTopic(topic: CaseDeckTopic, patient: Patient, encounters: Encounter[], assets: ClinicalAsset[]) {
  const matched = new Set<string>();
  const samples: string[] = [];
  let score = 0;
  if (topic.keywords.length) {
    const texts = encounters.flatMap(encounterTexts);
    texts.push(...(patient.tags ?? []));
    topic.keywords.forEach((keyword) => {
      const needle = keyword.toLowerCase();
      const hits = texts.filter((text) => text.toLowerCase().includes(needle));
      if (!hits.length) return;
      matched.add(keyword);
      score += hits.length;
      if (samples.length < 3) samples.push(snippet(hits[0]));
    });
  } else {
    // 全科综合：用最近就诊的处置标签作为检索说明。
    const latest = [...encounters].sort((a, b) => b.scheduledAt.localeCompare(a.scheduledAt))[0];
    if (latest) samples.push(...(latest.treatmentTags ?? []).slice(0, 3));
  }
  const categoryHits = assets.filter((asset) => topic.assetCategories.includes(asset.category)).length;
  if (categoryHits) score += Math.min(categoryHits, 5);
  return { score, matchKeywords: [...matched], samples: [...new Set(samples)].slice(0, 3) };
}

export async function findCaseDeckCandidates(input: {
  topicId: string;
  keyword?: string;
  access: { encounters: boolean; assets: boolean };
  limit?: number;
}): Promise<CaseDeckCandidate[]> {
  const topic = findCaseDeckTopic(input.topicId);
  const [patients, encounters, assets] = await Promise.all([
    db.patients.toArray(),
    input.access.encounters ? db.encounters.toArray() : Promise.resolve([] as Encounter[]),
    input.access.assets ? db.assets.toArray() : Promise.resolve([] as ClinicalAsset[]),
  ]);
  const keyword = (input.keyword ?? '').trim().toLowerCase();
  const rows = patients
    .filter((patient) => !patient.deletedAt && patient.status !== 'MERGED')
    .map((patient) => {
      const patientEncounters = encounters.filter((item) => item.patientId === patient.id && isVisibleEncounter(item));
      const patientAssets = assets.filter((item) => item.patientId === patient.id && isVisibleAsset(item));
      const images = patientAssets.filter((item) => item.mimeType.startsWith('image/'));
      const { score, matchKeywords, samples } = scoreTopic(topic, patient, patientEncounters, patientAssets);
      const dated = [...patientEncounters].sort((a, b) => b.scheduledAt.localeCompare(a.scheduledAt));
      return {
        patient,
        matchScore: score,
        matchKeywords,
        samples,
        visitCount: patientEncounters.length,
        recordCount: patientEncounters.filter(hasClinicalRecord).length,
        assetCount: patientAssets.length,
        imageAssetCount: images.length,
        lastVisitAt: dated[0]?.scheduledAt ?? patient.lastVisitAt,
      } satisfies CaseDeckCandidate;
    })
    .filter((row) => {
      if (keyword) {
        const identity = [row.patient.name, row.patient.chartNo, row.patient.phone, ...(row.patient.tags ?? [])]
          .filter(Boolean).join(' ').toLowerCase();
        const corpus = `${identity} ${row.matchKeywords.join(' ')} ${row.samples.join(' ')}`.toLowerCase();
        if (!corpus.includes(keyword)) return false;
      }
      // 有主题时只保留命中主题或至少有一次就诊/影像的病例，避免整库噪音。
      if (topic.keywords.length && row.matchScore === 0) return false;
      return row.visitCount > 0 || row.assetCount > 0;
    })
    .sort((a, b) => b.matchScore - a.matchScore
      || (b.lastVisitAt ?? '').localeCompare(a.lastVisitAt ?? '')
      || a.patient.name.localeCompare(b.patient.name, 'zh-CN'));
  return typeof input.limit === 'number' ? rows.slice(0, input.limit) : rows;
}

export type CaseDeckSlideKind = 'cover' | 'overview' | 'narrative' | 'timeline' | 'images' | 'comparison' | 'stats' | 'closing';

export interface CaseDeckTextBlock {
  label: string;
  text: string;
}

export interface CaseDeckTable {
  headers: string[];
  rows: string[][];
}

export interface CaseDeckStat {
  label: string;
  value: string;
  unit?: string;
}

export interface CaseDeckSlide {
  id: string;
  kind: CaseDeckSlideKind;
  title: string;
  subtitle?: string;
  blocks: CaseDeckTextBlock[];
  table?: CaseDeckTable;
  /** 概览与总结页的关键指标卡。 */
  stats?: CaseDeckStat[];
  /** 该页使用的影像 id；对比页固定为 [术前, 术后]。 */
  assetIds: string[];
  enabled: boolean;
  /** 内容为空时的说明，供编辑界面提示。 */
  emptyHint?: string;
}

export interface CaseDeckModel {
  topicId: string;
  topicLabel: string;
  title: string;
  subtitle: string;
  presenter: string;
  organization: string;
  presentationDate: string;
  anonymize: boolean;
  slides: CaseDeckSlide[];
  warnings: string[];
}

export interface CaseDeckOptions {
  topicId?: string;
  title?: string;
  presenter?: string;
  organization?: string;
  anonymize?: boolean;
  beforeAssetId?: string;
  afterAssetId?: string;
  maxTimelineVisits?: number;
  presentationDate?: string;
}

export function maskPatientName(name: string): string {
  const trimmed = (name ?? '').trim();
  if (!trimmed) return '患者';
  return `${trimmed.slice(0, 1)}**`;
}

/** 依次从最近的就诊中取第一个非空字段，避免旧记录覆盖新记录。 */
function latestValue(visits: CaseVisitRow[], get: (encounter: Encounter) => string | undefined): string {
  for (const visit of visits) {
    const value = (get(visit.encounter) ?? '').trim();
    if (value) return value;
  }
  return '';
}

function countTreatmentItems(visits: CaseVisitRow[]): Array<{ name: string; count: number }> {
  const counter = new Map<string, number>();
  visits.forEach((visit) => {
    visit.treatmentItems.forEach((item) => {
      const name = item.trim();
      if (!name) return;
      counter.set(name, (counter.get(name) ?? 0) + 1);
    });
  });
  return [...counter.entries()]
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, 'zh-CN'));
}

function withEnabled(slide: Omit<CaseDeckSlide, 'enabled'>, hasContent: boolean): CaseDeckSlide {
  return { ...slide, enabled: hasContent };
}

export function buildCaseDeck(data: CasePresentationData, options: CaseDeckOptions = {}): CaseDeckModel {
  const topic = findCaseDeckTopic(options.topicId);
  const visits = data.visits;
  const chronological = [...visits].reverse();
  const images = [...data.assets]
    .filter((asset) => asset.mimeType.startsWith('image/'))
    .sort((a, b) => a.examinedAt.localeCompare(b.examinedAt));
  const anonymize = options.anonymize ?? true;
  const patientName = anonymize ? maskPatientName(data.patient.name) : data.patient.name;
  const age = ageFromBirthDate(data.patient.birthDate, data.patient.age);
  const gender = GENDER_LABELS[data.patient.gender] ?? '未记录';
  const firstVisit = chronological[0];
  const lastVisit = visits[0];
  const periodDays = firstVisit && lastVisit ? Math.max(0, daysBetween(formatDate(firstVisit.encounter.scheduledAt), formatDate(lastVisit.encounter.scheduledAt))) : 0;
  const completedVisits = visits.filter((visit) => visit.encounter.status === 'COMPLETED').length;
  const treatments = countTreatmentItems(visits);
  const warnings: string[] = [];

  if (!data.access.encounters) warnings.push('当前权限不包含就诊与病历，PPT 中的主诉、诊断、治疗过程将为空。');
  if (!data.access.assets) warnings.push('当前权限不包含影像，PPT 中的影像页与前后对比页无法生成。');
  if (visits.length && !visits.some((visit) => hasClinicalRecord(visit.encounter))) warnings.push('该病例尚未保存病历正文，导出后可在 PPT 中手动补充记录内容。');
  if (images.length < 2) warnings.push('可嵌入的可对比影像不足 2 张，术前术后对比页将保留占位说明。');

  const title = options.title?.trim() || `${topic.label}病例展示`;
  const subtitle = `${topic.label}病例｜${anonymize ? '患者信息已脱敏' : `病历号 ${data.patient.chartNo}`}`;

  const cover: CaseDeckSlide = {
    id: 'cover', kind: 'cover', title, subtitle,
    blocks: [{ label: '患者', text: `${patientName}｜${gender}｜${age ?? '—'} 岁` }],
    assetIds: [], enabled: true,
  };

  const overview = withEnabled({
    id: 'overview', kind: 'overview', title: '病例概览',
    blocks: [
      { label: '基本信息', text: `${gender}｜${age ?? '—'} 岁｜${anonymize ? '病历号已隐藏' : `病历号 ${data.patient.chartNo}`}` },
      {
        label: '诊疗周期',
        text: firstVisit && lastVisit
          ? `${formatDate(firstVisit.encounter.scheduledAt)} ~ ${formatDate(lastVisit.encounter.scheduledAt)}，共 ${periodDays} 天｜就诊 ${visits.length} 次（已完成 ${completedVisits} 次）`
          : '暂无可展示的就诊记录',
      },
      { label: '标签与过敏史', text: `标签：${(data.patient.tags ?? []).join('、') || '未标记'}｜过敏史：${data.patient.allergies || '未记录'}` },
    ],
    stats: [
      { label: '就诊次数', value: String(visits.length), unit: '次' },
      { label: '完成就诊', value: String(completedVisits), unit: '次' },
      { label: '治疗周期', value: String(periodDays), unit: '天' },
      { label: '影像资料', value: data.access.assets ? String(data.assets.length) : '—', unit: '份' },
    ],
    assetIds: [],
  }, visits.length > 0);

  const chiefComplaint = latestValue(visits, (e) => e.chiefComplaint);
  const presentIllness = latestValue(visits, (e) => e.presentIllness);
  const pastHistory = latestValue(visits, (e) => e.pastHistory) || (data.patient.medicalHistory ?? '').trim();
  const allergies = latestValue(visits, (e) => e.allergies) || (data.patient.allergies ?? '').trim();
  const history = withEnabled({
    id: 'history', kind: 'narrative', title: '主诉与病史',
    blocks: [
      { label: '主诉', text: chiefComplaint },
      { label: '现病史', text: presentIllness },
      { label: '既往史', text: pastHistory },
      { label: '过敏史', text: allergies },
    ],
    assetIds: [],
    emptyHint: '本次记录中没有主诉与病史，可在导出后的 PPT 中补充；系统不会自动编写。',
  }, !!(chiefComplaint || presentIllness || pastHistory || allergies));

  const oralExam = latestValue(visits, (e) => e.oralExam);
  const auxiliaryExam = latestValue(visits, (e) => e.auxiliaryExam);
  const exam = withEnabled({
    id: 'exam', kind: 'narrative', title: '口腔检查与影像所见',
    blocks: [
      { label: '口腔检查', text: oralExam },
      { label: '辅助检查（含影像所见）', text: auxiliaryExam },
      { label: '检查记录', text: `口腔检查 ${data.oralExams.length} 次｜牙周检查 ${data.perioExams.length} 次｜关联影像 ${data.assets.length} 份` },
    ],
    assetIds: [],
    emptyHint: '尚未记录口腔检查或辅助检查内容。',
  }, !!(oralExam || auxiliaryExam));

  const diagnosis = latestValue(visits, (e) => e.diagnosis);
  const diagnosisSlide = withEnabled({
    id: 'diagnosis', kind: 'narrative', title: '诊断',
    blocks: [{ label: '诊断', text: diagnosis }],
    assetIds: [],
    emptyHint: '病历中尚未填写诊断，请勿在 PPT 中代替医生补写。',
  }, !!diagnosis);

  const treatmentPlan = latestValue(visits, (e) => e.treatmentPlan);
  const planSlide = withEnabled({
    id: 'plan', kind: 'narrative', title: '治疗计划',
    blocks: [
      { label: '治疗计划', text: treatmentPlan },
      { label: '已执行的处置项目', text: treatments.slice(0, 10).map((item) => `${item.name}（${item.count} 次）`).join('、') },
    ],
    assetIds: [],
    emptyHint: '病历中尚未填写治疗计划。',
  }, !!(treatmentPlan || treatments.length));

  const maxTimeline = Math.max(1, options.maxTimelineVisits ?? 10);
  const timelineVisits = chronological.slice(0, maxTimeline);
  const timeline: CaseDeckSlide = {
    id: 'timeline',
    kind: 'timeline',
    title: '治疗过程',
    subtitle: chronological.length > maxTimeline
      ? `按时间顺序展示前 ${maxTimeline} 次就诊（共 ${chronological.length} 次）；其余记录可在门诊系统查看`
      : `按时间顺序展示全部 ${chronological.length} 次就诊`,
    blocks: [],
    table: {
      headers: ['日期', '医生', '处置项目', '病历要点'],
      rows: timelineVisits.map((visit) => [
        formatDate(visit.encounter.scheduledAt),
        visit.dentistName,
        snippet(visit.treatmentItems.join('、') || visit.encounter.treatment || '未记录', 40),
        snippet(visit.encounter.diagnosis || visit.encounter.chiefComplaint || '未填写病历', 32),
      ]),
    },
    assetIds: [],
    emptyHint: '暂无有效就诊记录。',
    enabled: chronological.length > 0,
  };

  const latestImages = [...images].reverse().slice(0, 4);
  const imageSlide = withEnabled({
    id: 'images', kind: 'images', title: '影像资料',
    blocks: [{
      label: '影像清单',
      text: images.length
        ? `共 ${images.length} 份可预览影像，本页展示最近的 ${latestImages.length} 份：${latestImages.map((asset) => `${formatDate(asset.examinedAt)} ${ASSET_CATEGORY[asset.category]?.label ?? '影像'}`).join('；')}`
        : '暂无可嵌入的图片影像；CBCT、口扫等文件请在门诊系统中查看原始资料。',
    }],
    assetIds: latestImages.map((asset) => asset.id),
    emptyHint: latestImages.length ? undefined : '没有可嵌入的图片影像。',
  }, latestImages.length > 0);

  const beforeAsset = (options.beforeAssetId ? images.find((asset) => asset.id === options.beforeAssetId) : undefined)
    ?? images[0];
  const afterAsset = (options.afterAssetId ? images.find((asset) => asset.id === options.afterAssetId) : undefined)
    ?? images[images.length - 1];
  const comparisonReady = !!beforeAsset && !!afterAsset && beforeAsset.id !== afterAsset.id;
  const comparison: CaseDeckSlide = {
    id: 'comparison', kind: 'comparison', title: '术前术后对比',
    blocks: [
      { label: '术前 / 对照', text: beforeAsset ? `${formatDate(beforeAsset.examinedAt)}｜${beforeAsset.title}` : '未选择影像' },
      { label: '术后 / 复查', text: afterAsset ? `${formatDate(afterAsset.examinedAt)}｜${afterAsset.title}` : '未选择影像' },
    ],
    assetIds: [beforeAsset?.id ?? '', afterAsset?.id ?? ''].filter(Boolean),
    emptyHint: '需要至少两张不同日期的影像才能生成对比页。',
    enabled: comparisonReady,
  };

  const averageInterval = chronological.length > 1 && periodDays > 0
    ? Math.round(periodDays / (chronological.length - 1))
    : 0;
  const stats = withEnabled({
    id: 'stats', kind: 'stats', title: '疗效评估与总结',
    blocks: [
      {
        label: '治疗概览',
        text: `就诊 ${visits.length} 次｜完成 ${completedVisits} 次｜治疗周期 ${periodDays} 天｜影像 ${data.assets.length} 份｜随访 ${data.access.followUps ? `${data.followUps.length} 条` : '无权限'}｜技加工 ${data.access.labOrders ? `${data.labOrders.length} 张` : '无权限'}`,
      },
      {
        label: '主要处置项目',
        text: treatments.length ? treatments.slice(0, 6).map((item) => `${item.name} ×${item.count}`).join('、') : '未记录处置项目',
      },
      {
        label: '复诊节奏',
        text: averageInterval ? `平均复诊间隔约 ${averageInterval} 天` : '就诊次数不足，暂无法统计复诊间隔',
      },
    ],
    stats: [
      { label: '处置项目', value: String(treatments.length), unit: '项' },
      { label: '平均复诊间隔', value: averageInterval ? String(averageInterval) : '—', unit: '天' },
      { label: '随访记录', value: data.access.followUps ? String(data.followUps.length) : '—', unit: '条' },
      { label: '技加工单', value: data.access.labOrders ? String(data.labOrders.length) : '—', unit: '张' },
    ],
    assetIds: [],
    emptyHint: '缺少就诊与处置记录，无法汇总。',
  }, visits.length > 0);

  const closing: CaseDeckSlide = {
    id: 'closing', kind: 'closing', title: '讨论',
    blocks: [
      {
        label: '讨论要点（请按实际情况补充）',
        text: '· 诊断依据与治疗方案的取舍\n· 治疗过程中的调整及原因\n· 疗效评价与稳定性观察\n· 患者依从性与后续维护计划',
      },
      {
        label: '资料说明',
        text: `资料来源于门诊电子病历与影像归档，数据截至 ${formatDate(todayLocal())}${anonymize ? '；患者身份信息已脱敏' : ''}。本资料仅用于临床病例讨论。`,
      },
    ],
    assetIds: [],
    enabled: true,
  };

  return {
    topicId: topic.id,
    topicLabel: topic.label,
    title,
    subtitle,
    presenter: options.presenter?.trim() || '未填写讲者',
    organization: options.organization?.trim() || '本门诊',
    presentationDate: options.presentationDate || todayLocal(),
    anonymize,
    slides: [cover, overview, history, exam, diagnosisSlide, planSlide, timeline, imageSlide, comparison, stats, closing],
    warnings,
  };
}

export function enabledSlides(deck: CaseDeckModel): CaseDeckSlide[] {
  return deck.slides.filter((slide) => slide.enabled);
}

/** 在已编排的大纲上切换脱敏开关：同步替换患者姓名、病历号与脱敏声明，保留其它编辑内容。 */
export function setDeckAnonymize(deck: CaseDeckModel, patient: Patient, anonymize: boolean): CaseDeckModel {
  if (deck.anonymize === anonymize) return deck;
  const realName = patient.name;
  const maskedName = maskPatientName(realName);
  const fromName = anonymize ? realName : maskedName;
  const toName = anonymize ? maskedName : realName;
  const chartNo = patient.chartNo;
  const sanitize = (text: string) => {
    let next = text.split(fromName).join(toName);
    next = anonymize
      ? next.split(`病历号 ${chartNo}`).join('病历号已隐藏')
      : next.split('病历号已隐藏').join(`病历号 ${chartNo}`);
    if (anonymize) {
      if (!next.includes('患者身份信息已脱敏')) next = next.replace('。本资料仅用于', '；患者身份信息已脱敏。本资料仅用于');
    } else {
      next = next.split('；患者身份信息已脱敏').join('');
    }
    return next;
  };
  const subtitle = `${deck.topicLabel}病例｜${anonymize ? '患者信息已脱敏' : `病历号 ${chartNo}`}`;
  return {
    ...deck,
    anonymize,
    subtitle,
    slides: deck.slides.map((slide) => ({
      ...slide,
      subtitle: slide.kind === 'cover' ? subtitle : slide.subtitle,
      blocks: slide.blocks.map((block) => ({ ...block, text: sanitize(block.text) })),
    })),
  };
}

export function caseDeckFileName(deck: CaseDeckModel, patient: Patient): string {
  const safe = (value: string) => value.replace(/[\\/:*?"<>|]/g, '').trim() || '病例';
  const patientPart = deck.anonymize ? maskPatientName(patient.name) : patient.name;
  return `${safe(deck.title)}_${safe(patientPart)}_${formatDate(todayLocal()).replaceAll('-', '')}.pptx`;
}
