import type {
  ClinicalAsset, Encounter, OralExam, PeriodontalExam, Receivable,
} from './types';
import type {
  ComparisonResult, PeriodontalSummary, PerioThresholds,
} from './perio';
import { ORAL_FINDING_LABELS, TOOTH_NAMES } from './labels';
import {
  buildToothHistory, TOOTH_TREATMENT_META, type ToothTreatmentKind,
} from './toothHistory';

export interface OralReportPeriodontalSide {
  exam: PeriodontalExam;
  summary: PeriodontalSummary;
}

export interface OralReportPeriodontalInput {
  latest?: OralReportPeriodontalSide;
  baseline?: OralReportPeriodontalSide;
  comparison?: ComparisonResult;
}

export interface OralReportInput {
  patientName: string;
  generatedOn: string;
  encounters: Encounter[];
  receivables?: Receivable[];
  oralExams: OralExam[];
  periodontal?: OralReportPeriodontalInput;
  /** 已就绪、拟在报告中引用的资料。 */
  assets: ClinicalAsset[];
  thresholds?: PerioThresholds;
}

export interface GeneratedOralReport {
  title: string;
  findings: string;
  diagnosis: string;
  advice: string;
  patientSummary: string;
  /** 供报告页顶部摘要展示的结构化提示。 */
  keyPoints: string[];
  referencedExamVersionIds: string[];
  referencedAssetIds: string[];
}

const DEFAULT_THRESHOLDS: PerioThresholds = { attentionPpd: 4, deepPpd: 6, stableChangeMm: 1 };

function toDay(value?: string): string {
  if (!value) return '';
  const date = new Date(value.length === 10 ? `${value}T00:00:00` : value);
  if (Number.isNaN(date.getTime())) return value.slice(0, 10);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

function formatNumber(value: number | null | undefined, suffix = ''): string {
  return value === null || value === undefined ? '—' : `${value}${suffix}`;
}

function deltaText(previous: number | null, current: number | null, delta: number | null, suffix = ''): string {
  if (previous === null || current === null || current === undefined) return '无法比较';
  if (delta === null || delta === undefined) return '无法比较';
  if (Math.abs(delta) < 0.05) return '持平';
  return `${delta > 0 ? '上升' : '下降'} ${Math.abs(Math.round(delta * 10) / 10)}${suffix}`;
}

function toothDisplay(code: string): string {
  return TOOTH_NAMES[code] ? `${code}（${TOOTH_NAMES[code]}）` : code;
}

function encounterTime(encounter: Encounter): string {
  return encounter.completedAt || encounter.recordWrittenAt || encounter.scheduledAt || encounter.updatedAt || encounter.createdAt;
}

function hasClinicalRecord(encounter: Encounter): boolean {
  return !!(
    encounter.recordWrittenAt || encounter.recordHasContent || encounter.chiefComplaint
    || encounter.presentIllness || encounter.oralExam || encounter.diagnosis
    || encounter.treatment || encounter.orders || encounter.treatmentPlan || encounter.notes
  );
}

/** 返回已有病历内容的已完成/接诊中记录，按时间倒序；预约与取消记录不纳入报告。 */
export function listClinicalEncounters(encounters: Encounter[]): Encounter[] {
  return encounters
    .filter((item) => item.status !== 'CANCELLED' && item.status !== 'BOOKED' && hasClinicalRecord(item))
    .sort((a, b) => encounterTime(b).localeCompare(encounterTime(a)));
}

export function generateOralReport(input: OralReportInput): GeneratedOralReport {
  const thresholds = input.thresholds ?? DEFAULT_THRESHOLDS;
  const day = input.generatedOn || toDay(new Date().toISOString());
  const sortedExams = [...input.oralExams].sort((a, b) => b.examinedAt.localeCompare(a.examinedAt));
  const latestExam = sortedExams[0];
  const findingsLines: string[] = [];
  const assessment: string[] = [];
  const advice: string[] = [];
  const keyPoints: string[] = [];

  // 一、牙体牙列检查：仅展示已保存检查的真实所见，不把空白牙位解释为正常。
  findingsLines.push('一、牙体牙列检查');
  const findingCodes: string[] = [];
  if (!latestExam) {
    findingsLines.push('尚无已保存的口腔检查记录，本次未生成牙位所见汇总。');
    keyPoints.push('尚无已保存口腔检查');
  } else {
    const entries = Object.entries(latestExam.findings ?? {}).filter(([, items]) => items.length > 0);
    const findingsCount = entries.reduce((sum, [, items]) => sum + items.length, 0);
    const examDate = toDay(latestExam.examinedAt);
    if (!entries.length && latestExam.allNormal) {
      findingsLines.push(`${examDate} 口腔检查明确记录：本次牙体未见异常。`);
      keyPoints.push('最近口腔检查：本次牙体未见异常');
    } else if (!entries.length) {
      findingsLines.push(`${examDate} 已保存口腔检查，但未标记具体牙位异常，且未勾选“未见异常”；未标记牙位不视为正常。`);
      keyPoints.push('口腔检查牙位未标记');
    } else {
      const ordered = entries.sort(([a], [b]) => a.localeCompare(b));
      ordered.forEach(([code, items]) => findingCodes.push(code));
      findingsLines.push(`${examDate} 口腔检查共标记 ${ordered.length} 颗牙、${findingsCount} 项所见：`);
      ordered.forEach(([code, items]) => {
        const details = items.map((item) => {
          const pieces = [ORAL_FINDING_LABELS[item.kind]];
          if (item.surface) pieces.push(`部位：${item.surface}`);
          if (item.note) pieces.push(`备注：${item.note}`);
          return pieces.join('，');
        });
        findingsLines.push(`- ${toothDisplay(code)}：${details.join('；')}`);
      });
      findingsLines.push('说明：仅统计已保存检查中医生主动标记的牙位；未标记牙位不默认视为正常。');
      keyPoints.push(`牙位检查：标记 ${ordered.length} 颗牙 / ${findingsCount} 项`);
    }
    if (latestExam.note) findingsLines.push(`整体检查备注：${latestExam.note}`);
  }

  // 二、治疗与处置历程：沿用牙位治疗历程规则（病历处置、收费牙位、已保存检查）。
  findingsLines.push('', '二、治疗与处置历程');
  const history = buildToothHistory({
    encounters: input.encounters,
    receivables: input.receivables ?? [],
    oralExams: input.oralExams,
  }, day);
  const statusEntries = [...history.values()]
    .filter((summary) => summary.current)
    .sort((a, b) => a.toothCode.localeCompare(b.toothCode));
  if (statusEntries.length) {
    findingsLines.push(`截至 ${day} 共识别 ${statusEntries.length} 颗牙位的最近治疗/修复状态：`);
    statusEntries.forEach((summary) => {
      const current = summary.current!;
      const label = TOOTH_TREATMENT_META[current.kind as ToothTreatmentKind]?.label ?? current.label;
      findingsLines.push(`- ${toothDisplay(summary.toothCode)}：${label}（${toDay(current.occurredAt)}，共 ${summary.events.length} 条牙位记录）`);
    });
    keyPoints.push(`已记录治疗/修复状态 ${statusEntries.length} 颗牙`);
  } else {
    findingsLines.push('现有已完成病历、收费项目及口腔检查中，暂无可明确归属牙位的治疗/修复记录。');
  }

  // 三、牙周检查与前后对比。
  findingsLines.push('', '三、牙周检查及前后对比');
  const latestPerio = input.periodontal?.latest;
  const baselinePerio = input.periodontal?.baseline;
  const comparison = input.periodontal?.comparison;
  if (latestPerio) {
    const { exam, summary } = latestPerio;
    findingsLines.push(
      `最近已确认牙周检查 ${exam.examNo}（${toDay(exam.examinedAt)}）：纳入 ${summary.toothCount} 牙，`
      + `已检查 ${summary.examinedSites}/${summary.expectedSites} 位点；平均 PPD ${formatNumber(summary.meanPpd, ' mm')}，`
      + `平均 CAL ${formatNumber(summary.meanCal, ' mm')}；BOP 阳性率 ${formatNumber(summary.bopRate, '%')}（${summary.bopPositive} 位点）；`
      + `PPD ≥${thresholds.attentionPpd} mm ${summary.attentionSites} 点，PPD ≥${thresholds.deepPpd} mm ${summary.deepSites} 点。`
      + (summary.missingTeeth.length ? `缺失牙：${summary.missingTeeth.join('、')}。` : ''),
    );
    keyPoints.push(`牙周：平均 PPD ${formatNumber(summary.meanPpd, ' mm')} · BOP ${formatNumber(summary.bopRate, '%')} · 深袋 ${summary.deepSites} 点`);
    if (baselinePerio && comparison) {
      const m = comparison.metrics;
      findingsLines.push(
        `与既往已确认牙周检查 ${baselinePerio.exam.examNo}（${toDay(baselinePerio.exam.examinedAt)}）对比：`
        + `平均 PPD ${formatNumber(m.meanPpd.previous)} → ${formatNumber(m.meanPpd.current)} mm（${deltaText(m.meanPpd.previous, m.meanPpd.current, m.meanPpd.delta, ' mm')}）；`
        + `BOP 阳性率 ${formatNumber(m.bopRate.previous)}% → ${formatNumber(m.bopRate.current)}%（${deltaText(m.bopRate.previous, m.bopRate.current, m.bopRate.delta, ' 个百分点')}）；`
        + `可比位点 ${comparison.comparable} 个，改善 ${comparison.improved}、稳定 ${comparison.stable}、加重 ${comparison.worsened}；`
        + `出血变化：新增 ${comparison.newBleeding}、持续 ${comparison.persistentBleeding}、消退 ${comparison.resolvedBleeding} 位点。`,
      );
      keyPoints.push(`牙周对比：改善 ${comparison.improved} · 稳定 ${comparison.stable} · 加重 ${comparison.worsened}`);
    } else {
      findingsLines.push('暂无可用于对比的更早已确认牙周检查，未生成前后对比数据。');
    }
  } else {
    findingsLines.push('暂无已确认的牙周检查，未生成牙周检查图及前后对比。');
    keyPoints.push('暂无已确认牙周检查');
  }

  // 四、既往病历摘要。
  findingsLines.push('', '四、既往病历摘要');
  const clinicalEncounters = listClinicalEncounters(input.encounters).slice(0, 3);
  if (clinicalEncounters.length) {
    clinicalEncounters.forEach((encounter) => {
      const parts: string[] = [];
      if (encounter.chiefComplaint) parts.push(`主诉：${encounter.chiefComplaint}`);
      if (encounter.diagnosis) parts.push(`诊断：${encounter.diagnosis}`);
      if (encounter.treatment) parts.push(`处置：${encounter.treatment}`);
      if (encounter.treatmentPlan) parts.push(`治疗方案：${encounter.treatmentPlan}`);
      if (encounter.orders) parts.push(`医嘱：${encounter.orders}`);
      findingsLines.push(`- ${toDay(encounterTime(encounter))}：${parts.join('；')}`);
    });
    keyPoints.push(`引用近期病历 ${clinicalEncounters.length} 份`);
  } else {
    findingsLines.push('暂无已书写内容的既往病历记录。');
  }

  // 五、影像与照片资料。
  findingsLines.push('', '五、影像与照片资料');
  const imageAssets = input.assets.filter((asset) => asset.mimeType.startsWith('image/'));
  if (input.assets.length) {
    const names = input.assets.slice(0, 6).map((asset) => asset.title || asset.fileName).join('、');
    findingsLines.push(`本次报告参考患者已就绪资料 ${input.assets.length} 项${imageAssets.length ? `（其中图片 ${imageAssets.length} 张）` : ''}：${names}${input.assets.length > 6 ? ' 等' : ''}。`);
    keyPoints.push(`引用影像/照片 ${input.assets.length} 项`);
  } else {
    findingsLines.push('患者暂无已就绪的影像或照片资料可供参考。');
  }

  // 评估提示：基于实际记录给出，不替代医生诊断。
  assessment.push('以下为系统依据现有口腔检查、牙周检查、病历与影像资料自动汇总的初步评估提示，仅供接诊医生审核参考，不等同于最终诊断。');
  const cariesOrDefect = latestExam?.findings
    ? Object.entries(latestExam.findings)
      .filter(([, items]) => items.some((item) => item.kind === 'CARIES' || item.kind === 'DEFECT'))
      .map(([code]) => code)
    : [];
  if (cariesOrDefect.length) {
    assessment.push(`牙体情况：${cariesOrDefect.join('、')} 牙位记录龋损/缺损，建议临床复核深度与范围，评估充填或修复方案。`);
  }
  const wisdom = latestExam?.findings
    ? Object.entries(latestExam.findings)
      .filter(([, items]) => items.some((item) => item.kind === 'WISDOM'))
      .map(([code]) => code)
    : [];
  if (wisdom.length) {
    assessment.push(`智齿观察：${wisdom.join('、')} 牙位为智齿观察记录，如反复炎症、龋坏或邻牙影响，建议评估拔除指征。`);
  }
  if (latestExam && !latestExam.allNormal && !Object.keys(latestExam.findings ?? {}).length) {
    assessment.push('口腔检查尚无明确牙位结论，需医生结合口内检查完善并确认。');
  }
  const p = latestPerio?.summary;
  if (p) {
    if (p.deepSites > 0) {
      assessment.push(`牙周情况：已确认牙周检查显示 PPD ≥${thresholds.deepPpd} mm 位点 ${p.deepSites} 点，提示存在较深牙周袋相关位点，需医生进一步评估牙周状况并制定干预方案。`);
    } else if (p.attentionSites > 0 || (p.bopRate !== null && p.bopRate > 0)) {
      assessment.push(`牙周情况：存在 PPD ≥${thresholds.attentionPpd} mm 位点 ${p.attentionSites} 点，BOP 阳性率 ${formatNumber(p.bopRate, '%')}，提示需加强菌斑控制并进行牙周复查评估。`);
    } else if (p.examinedSites > 0) {
      assessment.push(`牙周情况：本次已确认检查未见 PPD ≥${thresholds.attentionPpd} mm 提示阈值位点，BOP 阳性率 ${formatNumber(p.bopRate, '%')}，建议保持口腔卫生并定期复查。`);
    }
  } else {
    assessment.push('牙周情况：尚无已确认牙周检查，建议在医生评估后完善全口牙周检查（PPD、CAL、BOP）。');
  }
  if (comparison) {
    const worsened = comparison.worsened;
    const newBleeding = comparison.newBleeding;
    const ppdDelta = comparison.metrics.meanPpd.delta;
    const bopDelta = comparison.metrics.bopRate.delta;
    if (worsened > 0 || newBleeding > 0 || (ppdDelta ?? 0) > 0.1 || (bopDelta ?? 0) > 0) {
      assessment.push(`与既往牙周检查相比：加重位点 ${worsened} 个、新增出血 ${newBleeding} 个${ppdDelta !== null ? `，平均 PPD ${deltaText(comparison.metrics.meanPpd.previous, comparison.metrics.meanPpd.current, ppdDelta, ' mm')}` : ''}，提示部分牙周指标较前加重，建议复查并评估牙周基础治疗或强化维护。`);
    } else if (comparison.improved > 0 || comparison.resolvedBleeding > 0 || (ppdDelta ?? 0) < -0.1) {
      assessment.push(`与既往牙周检查相比：改善位点 ${comparison.improved} 个、出血消退 ${comparison.resolvedBleeding} 个，尚无加重位点，提示牙周状况较前改善或稳定，建议继续维持口腔卫生与定期复查。`);
    }
  }
  if (statusEntries.length) {
    const activeLabels = statusEntries.map((summary) => `${summary.toothCode} ${TOOTH_TREATMENT_META[summary.current!.kind as ToothTreatmentKind]?.label ?? summary.current!.label}`).join('、');
    assessment.push(`已记录治疗/修复牙位：${activeLabels}。需结合临床检查评估修复体、根管治疗及缺失牙修复后的维护需求。`);
  }
  if (!latestExam && !latestPerio) {
    assessment.push('现有资料有限，尚未形成明确评估结论，需医生补充口腔检查、牙周检查及影像资料后综合判断。');
  } else if (assessment.length === 1) {
    assessment.push('现有资料有限，尚未形成明确评估结论，需医生补充口腔检查、牙周检查及影像资料后综合判断。');
  }

  // 治疗建议与医嘱。
  advice.push('1. 口腔卫生维护：每日早晚正确刷牙（建议巴氏刷牙法），配合牙线或牙缝刷清洁邻面，控制菌斑。');
  if (latestPerio && (p!.deepSites > 0 || p!.attentionSites > 0 || (p!.bopRate ?? 0) > 0)) {
    advice.push(`2. 牙周复诊：建议 ${p!.deepSites > 0 ? '1–3' : '3–6'} 个月内复查牙周检查（同一口径记录 PPD、CAL、BOP），医生根据复查结果评估是否需要牙周基础治疗。`);
  } else {
    advice.push('2. 牙周维护：建议每 6–12 个月进行常规牙周检查与洁治评估；如出现牙龈出血、肿痛、牙齿松动及时就诊。');
  }
  if (cariesOrDefect.length) {
    advice.push(`3. 牙体治疗评估：对 ${cariesOrDefect.join('、')} 牙位的龋损/缺损尽快安排临床复核，医生评估后决定充填、嵌体或冠修复等方案。`);
  } else if (!latestExam) {
    advice.push('3. 完善检查：建议先完成并保存口腔牙位检查，明确牙体、牙列及缺失牙情况后再制定治疗计划。');
  } else {
    advice.push('3. 牙体复查：本次未见明确龋损/缺损标记，建议定期口腔检查，发现冷热敏感、食物嵌塞或疼痛及时就诊。');
  }
  if (statusEntries.length) {
    advice.push('4. 修复与治疗后维护：已行根管治疗、冠/嵌体/种植修复或拔除的牙位按计划复查，避免咀嚼过硬食物；出现疼痛、松动、牙龈红肿出血时及时就诊。');
  }
  advice.push(`${statusEntries.length ? '5' : '4'}. 审核说明：以上建议由系统根据患者现有病历、口腔检查、牙周检查及影像资料自动汇总，须由接诊医生审核确认后再用于患者沟通；不构成自动诊断或疗效承诺。`);

  const summaryBits: string[] = [];
  if (latestExam) summaryBits.push('口腔牙位检查');
  if (latestPerio) summaryBits.push('牙周检查与对比');
  if (clinicalEncounters.length) summaryBits.push('既往病历');
  if (input.assets.length) summaryBits.push('影像/照片资料');
  const patientSummary = summaryBits.length
    ? `本报告汇总了您截至 ${day} 的${summaryBits.join('、')}。${latestExam?.allNormal && !findingCodes.length ? '最近一次口腔检查记录牙体未见异常。' : findingCodes.length ? `口腔检查标记了 ${findingCodes.join('、')} 等牙位，需要医生进一步确认。` : ''}${latestPerio ? `牙周检查平均 PPD ${formatNumber(latestPerio.summary.meanPpd, ' mm')}，BOP 阳性率 ${formatNumber(latestPerio.summary.bopRate, '%')}${comparison ? `，与既往检查对比加重 ${comparison.worsened} 个位点、改善 ${comparison.improved} 个位点` : ''}。` : ''}具体诊断与治疗计划请以医生审核后的说明为准。`
    : `截至 ${day} 尚缺少可汇总的口腔检查、牙周检查、病历或影像资料，无法生成当前口腔情况摘要，请先完善相关检查并保存。`;

  const referencedExamVersionIds = [
    latestPerio?.exam.confirmedVersionId,
    baselinePerio?.exam.confirmedVersionId,
  ].filter((id): id is string => !!id);

  // 去除重复的检查版本号，保持引用顺序。
  const uniqueVersionIds = Array.from(new Set(referencedExamVersionIds));

  return {
    title: '口腔综合检查报告',
    findings: findingsLines.join('\n'),
    diagnosis: assessment.join('\n'),
    advice: advice.join('\n'),
    patientSummary,
    keyPoints,
    referencedExamVersionIds: uniqueVersionIds,
    referencedAssetIds: input.assets.map((asset) => asset.id),
  };
}
