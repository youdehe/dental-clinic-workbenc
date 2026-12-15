import type { RecordTextField, VisitType } from '@/domain/types';
import { RECORD_FIELD_KEYS, RECORD_FIELD_LABELS } from './recordSettingsService';
import { detectSpecialties, type ClinicalSpecialtyKey } from './clinicalSuggestionService';

export type RecordQualitySeverity = 'error' | 'warning';

export interface RecordQualityIssue {
  id: string;
  field: RecordTextField;
  severity: RecordQualitySeverity;
  title: string;
  detail: string;
  /** 可直接补入字段的规范文本；必须经医生审核，不代表已核实的患者事实。 */
  suggestion?: string;
  /** 是否允许“一键补入全部”。病史、过敏史等事实性内容必须逐项核实后单独采纳。 */
  autoFill?: boolean;
}

export interface RecordQualityReport {
  issues: RecordQualityIssue[];
  errorCount: number;
  warningCount: number;
  /** 已填字段数 / 可见字段数，仅用于展示完整度，不作为医疗质量评分。 */
  filledCount: number;
  visibleCount: number;
}

export type RecordValues = Record<RecordTextField, string>;

function text(values: RecordValues, field: RecordTextField) {
  return (values[field] ?? '').trim();
}

function hasAny(values: RecordValues, fields: RecordTextField[]) {
  return fields.some((field) => text(values, field));
}

function appendSuggestionIfMissing(issues: RecordQualityIssue[], issue: RecordQualityIssue, value: string) {
  if (issue.suggestion && value.includes(issue.suggestion)) return;
  issues.push(issue);
}

const PROCEDURE_RE = /拔除|拔牙|根管|开髓|拔髓|充填|去腐|洁治|刮治|手术|植入|备牙|牙体预备|试戴|戴入|粘接|翻瓣|缝合/;

function ordersSuggestion(specialties: ClinicalSpecialtyKey[]): string {
  if (specialties.includes('implant')) {
    return '术后温凉软食，避免手术侧咀嚼，按医嘱用药；保持口腔清洁，如出血不止、肿胀加重或发热，请及时就诊。';
  }
  if (specialties.includes('surgery')) {
    return '术后咬紧棉卷止血，24 小时内避免漱口、吸吮伤口及患侧咀嚼；如出血不止、肿胀或疼痛加重，请及时复诊。';
  }
  if (specialties.includes('endodontics')) {
    return '治疗后避免患侧咀嚼硬物；如出现自发痛、夜间痛或咬合痛加重，请及时复诊。';
  }
  if (specialties.includes('prosthodontics')) {
    return '治疗后避免咬硬物，保持口腔及修复体清洁；如出现修复体松动、边缘刺激或咬合不适，请及时复诊。';
  }
  if (specialties.includes('periodontics')) {
    return '治疗后保持口腔清洁，使用软毛牙刷及牙线或牙间隙刷；如牙龈出血、肿痛加重，请及时复诊。';
  }
  return '保持口腔卫生，避免患侧咀嚼硬物；如疼痛、肿胀或出血加重，请及时就诊，并按约复诊。';
}

/**
 * 规则只做完整性和一致性提示，不推断患者真实病史，也不给出诊断结论。
 * error：必须补齐才能完成审核；warning：可补入建议、定位修改或由医生明确忽略。
 */
export function buildRecordQualityReport(options: {
  values: RecordValues;
  visitType?: VisitType;
  requiredFields?: RecordTextField[];
  visibleFields?: RecordTextField[];
  specialties?: ClinicalSpecialtyKey[];
}): RecordQualityReport {
  const { values, visitType = 'FOLLOW_UP' } = options;
  const issues: RecordQualityIssue[] = [];
  const required = new Set(options.requiredFields ?? []);
  const visible = options.visibleFields ?? RECORD_FIELD_KEYS;
  const allText = RECORD_FIELD_KEYS.map((key) => values[key] ?? '').join('\n');
  const specialties = options.specialties ?? detectSpecialties(allText).map((item) => item.key);

  for (const field of required) {
    if (!text(values, field)) {
      issues.push({
        id: `required:${field}`, field, severity: 'error',
        title: `${RECORD_FIELD_LABELS[field]}未填写`,
        detail: '该字段已被设置为本次就诊类型的完成必填项，请补充后再完成病历。',
      });
    }
  }

  for (const field of visible) {
    const value = values[field] ?? '';
    const placeholders = value.match(/__+|＿＿+|X{2,}|XX|待补充|待填写/gi);
    if (placeholders?.length) {
      issues.push({
        id: `placeholder:${field}`, field, severity: 'warning',
        title: `${RECORD_FIELD_LABELS[field]}仍有 ${placeholders.length} 处待替换内容`,
        detail: '请替换牙位、数值等占位符；若该内容确实不适用，可删除占位文本，或核对后忽略此项。',
      });
    }
  }

  if (visible.includes('allergies') && !text(values, 'allergies')) {
    issues.push({
      id: 'missing:allergies', field: 'allergies', severity: 'warning',
      title: '过敏史尚未记录',
      detail: '请先向患者或家属核实药物、材料过敏史；只有确认无过敏时，才可补入“否认”表述。',
      suggestion: '否认药物及材料过敏史。', autoFill: false,
    });
  }

  if (visible.includes('pastHistory') && !text(values, 'pastHistory')) {
    issues.push({
      id: 'missing:pastHistory', field: 'pastHistory', severity: 'warning',
      title: '既往史尚未记录',
      detail: '请核实高血压、糖尿病、心脏病、凝血及用药情况；只有已核实后才能使用否定性规范表述。',
      suggestion: '否认高血压、糖尿病、心脏病等系统疾病史及长期用药史。', autoFill: false,
    });
  }

  if (['NEW', 'EMERGENCY'].includes(visitType) && visible.includes('presentIllness') && !text(values, 'presentIllness')) {
    issues.push({
      id: 'missing:presentIllness', field: 'presentIllness', severity: 'warning',
      title: '现病史尚未记录',
      detail: '建议补充起病时间、诱因、症状特点、病情变化及院外处理；不使用未经询问的模板事实。',
    });
  }

  if (visible.includes('oralExam') && !text(values, 'oralExam') && hasAny(values, ['chiefComplaint', 'diagnosis', 'treatment'])) {
    issues.push({
      id: 'missing:oralExam', field: 'oralExam', severity: 'warning',
      title: '口腔检查尚未记录',
      detail: '建议记录相关牙位、牙体/牙周/黏膜检查所见；如本次仅为咨询，请在忽略前确认。',
    });
  }

  if (visible.includes('diagnosis') && !text(values, 'diagnosis') && text(values, 'treatment')) {
    issues.push({
      id: 'missing:diagnosis', field: 'diagnosis', severity: 'warning',
      title: '已有处置记录，但诊断/印象为空',
      detail: '请补充本次诊断或初步印象；诊断应由医生根据检查结果填写。',
    });
  }

  if (visible.includes('treatmentPlan') && !text(values, 'treatmentPlan') && text(values, 'diagnosis')) {
    issues.push({
      id: 'missing:treatmentPlan', field: 'treatmentPlan', severity: 'warning',
      title: '已有诊断，但治疗方案为空',
      detail: '建议补充本次治疗计划、后续步骤及替代方案告知情况；如仅做检查，可核对后忽略。',
    });
  }

  const treatment = text(values, 'treatment');
  const orders = text(values, 'orders');
  if (visible.includes('orders') && treatment && PROCEDURE_RE.test(treatment) && !orders) {
    const suggestion = ordersSuggestion(specialties);
    appendSuggestionIfMissing(issues, {
      id: 'missing:orders-after-treatment', field: 'orders', severity: 'warning',
      title: '已有治疗/处置记录，但医嘱为空',
      detail: '可补入与本次专科处置对应的术后注意事项，补入后仍需按实际治疗内容审核修改。',
      suggestion, autoFill: true,
    }, orders);
  }

  if (visible.includes('auxiliaryExam') && !text(values, 'auxiliaryExam')
    && specialties.some((key) => ['surgery', 'implant', 'endodontics'].includes(key))) {
    issues.push({
      id: 'review:auxiliaryExam', field: 'auxiliaryExam', severity: 'warning',
      title: '请核对是否需要影像/辅助检查记录',
      detail: '本次内容涉及外科、种植或牙体牙髓处置。如已摄片或做其他检查，请记录结果；未检查或无需检查可忽略。',
    });
  }

  const diagnosis = text(values, 'diagnosis');
  if (diagnosis && /根管|开髓|拔髓/.test(treatment) && !/牙髓|根尖|龋|牙体|修复/.test(diagnosis)) {
    issues.push({
      id: 'consistency:endo-diagnosis-treatment', field: 'diagnosis', severity: 'warning',
      title: '诊断与根管处置的对应关系请核对',
      detail: '处置中包含根管相关操作，但诊断未体现牙髓、根尖周或牙体疾病。请确认诊断与实际治疗是否一致。',
    });
  }

  for (const field of visible) {
    const paragraphs = (values[field] ?? '').split(/\r?\n/).map((item) => item.trim()).filter(Boolean);
    if (paragraphs.length > 1 && new Set(paragraphs).size < paragraphs.length) {
      issues.push({
        id: `duplicate:${field}`, field, severity: 'warning',
        title: `${RECORD_FIELD_LABELS[field]}存在重复段落`,
        detail: '检测到完全相同的重复行，请核对是否为重复引用；可定位后手动删除。',
      });
    }
  }

  const filledCount = visible.filter((field) => text(values, field)).length;
  return {
    issues,
    errorCount: issues.filter((item) => item.severity === 'error').length,
    warningCount: issues.filter((item) => item.severity === 'warning').length,
    filledCount,
    visibleCount: visible.length,
  };
}

/** 规范建议采用追加方式，绝不覆盖医生已经写好的内容。 */
export function appendRecordSuggestion(value: string, suggestion: string): string {
  const current = value.trimEnd();
  if (!current) return suggestion;
  if (current.includes(suggestion)) return value;
  return `${current}\n${suggestion}`;
}

/** 简单稳定哈希，仅用于判断审核后病历是否又被修改，不作为加密或签名。 */
export function recordContentSignature(values: RecordValues): string {
  const source = RECORD_FIELD_KEYS.map((key) => `${key}:${values[key] ?? ''}`).join('\u0001');
  let hash = 2166136261;
  for (let index = 0; index < source.length; index += 1) {
    hash ^= source.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return `fnv1a-${(hash >>> 0).toString(16)}`;
}
