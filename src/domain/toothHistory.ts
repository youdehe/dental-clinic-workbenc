import type {
  Encounter, OralExam, OralFindingKind, OralToothFinding, Receivable, ReceivableItem,
} from './types';

export type ToothTreatmentKind =
  | 'ROOT_CANAL' | 'CROWN' | 'IMPLANT' | 'EXTRACTION' | 'MISSING'
  | 'FILLING' | 'INLAY' | 'VENEER' | 'BRIDGE' | 'SEALANT';

export type ToothHistoryKind = ToothTreatmentKind | OralFindingKind;
export type ToothHistorySource = 'ENCOUNTER' | 'RECEIVABLE' | 'ORAL_EXAM';

export interface ToothHistoryEvent {
  id: string;
  toothCode: string;
  kind: ToothHistoryKind;
  /** 收费项目可保留项目全名；病历解析保留标准治疗名称。 */
  label: string;
  occurredAt: string;
  /** 本地日期 YYYY-MM-DD，用于按检查日期回看，避免时区造成跨日。 */
  day: string;
  source: ToothHistorySource;
  sourceId: string;
  encounterId?: string;
  detail?: string;
  /** 同一记录文本中的项目顺序，仅用于同日排序。 */
  sequence?: number;
}

export interface ToothHistorySummary {
  toothCode: string;
  /** 按发生时间从早到晚排列，包含龋损、缺损等检查所见。 */
  events: ToothHistoryEvent[];
  /** 最近一次会改变牙体/修复状态的事件；龋损和缺损不会覆盖牙冠等状态。 */
  current?: ToothHistoryEvent;
}

export const TOOTH_TREATMENT_META: Record<ToothTreatmentKind, {
  label: string;
  shortLabel: string;
  color: string;
}> = {
  ROOT_CANAL: { label: '根管治疗', shortLabel: '根', color: '#8664a8' },
  CROWN: { label: '牙冠修复', shortLabel: '冠', color: '#b9822f' },
  IMPLANT: { label: '种植修复', shortLabel: '种', color: '#5578b8' },
  EXTRACTION: { label: '拔除 / 缺失', shortLabel: '拔', color: '#87959d' },
  MISSING: { label: '缺失牙', shortLabel: '缺', color: '#98a4aa' },
  FILLING: { label: '充填治疗', shortLabel: '补', color: '#168f85' },
  INLAY: { label: '嵌体修复', shortLabel: '嵌', color: '#c0703d' },
  VENEER: { label: '贴面修复', shortLabel: '贴', color: '#bf6686' },
  BRIDGE: { label: '固定桥修复', shortLabel: '桥', color: '#9a7445' },
  SEALANT: { label: '窝沟封闭', shortLabel: '封', color: '#4f9a78' },
};

const STATUS_KINDS = new Set<ToothHistoryKind>(Object.keys(TOOTH_TREATMENT_META) as ToothTreatmentKind[]);

interface ProcedurePattern {
  kind: ToothTreatmentKind;
  pattern: RegExp;
}

// 顺序只用于同一句话中多个项目的排序；是否生成事件以实际命中的文字为准。
const PROCEDURE_PATTERNS: ProcedurePattern[] = [
  { kind: 'EXTRACTION', pattern: /拔除|拔牙|牙缺失|牙齿缺失|脱落/ },
  { kind: 'IMPLANT', pattern: /种植体|种植牙|种植修复|种植手术|植入种植/ },
  { kind: 'ROOT_CANAL', pattern: /根管治疗|根管再治疗|根管充填|根管预备|根管清理|根管消毒|\bRCT\b/i },
  { kind: 'INLAY', pattern: /高嵌体|嵌体/ },
  { kind: 'VENEER', pattern: /贴面修复|牙贴面|瓷贴面|贴面/ },
  { kind: 'BRIDGE', pattern: /固定桥|桥修复|连桥|桥体/ },
  { kind: 'CROWN', pattern: /牙冠|全冠|冠修复|烤瓷冠|全瓷冠|烤瓷牙|全瓷牙|临时冠|戴冠|做冠|行冠|冠就位/ },
  { kind: 'SEALANT', pattern: /窝沟封闭/ },
  { kind: 'FILLING', pattern: /(?<!根管)充填|补牙|玻璃离子/ },
];

const PLAN_OR_NOT_DONE = /建议|拟行|拟做|计划|择期|待行|待做|需行|需要行|下一步|后期|后续|日后|未行|未做|未实施|尚未|拒绝|暂不|无需|不予/;
const FDI_CODE = /(^|[^\d])([1-4][1-8])(?!\d|\s*(?:mm|毫米|cm|元|颗|个|粒|单位|%|％))/gi;
const CHINESE_QUADRANT = /(右上|左上|右下|左下)\s*(?:第)?\s*([1-8]|中切牙|侧切牙|尖牙|第一前磨牙|第二前磨牙|第一磨牙|第二磨牙|第三磨牙)/g;
const QUADRANT_PREFIX: Record<string, string> = { 右上: '1', 左上: '2', 左下: '3', 右下: '4' };
const TOOTH_ORDINAL: Record<string, string> = {
  '1': '1', '2': '2', '3': '3', '4': '4', '5': '5', '6': '6', '7': '7', '8': '8',
  中切牙: '1', 侧切牙: '2', 尖牙: '3', 第一前磨牙: '4', 第二前磨牙: '5',
  第一磨牙: '6', 第二磨牙: '7', 第三磨牙: '8',
};
const EXAM_LABELS: Partial<Record<OralFindingKind, string>> = {
  CARIES: '龋损检查所见',
  DEFECT: '牙体缺损检查所见',
  WISDOM: '智齿检查所见',
  OTHER: '其他检查所见',
};

export function isToothStatusKind(kind: ToothHistoryKind): boolean {
  return STATUS_KINDS.has(kind);
}

export function toothStatusOrder(kind: ToothHistoryKind | OralFindingKind): number {
  return STATUS_PRIORITY[kind] ?? 0;
}

const STATUS_PRIORITY: Partial<Record<ToothHistoryKind, number>> = {
  SEALANT: 1, FILLING: 1, ROOT_CANAL: 2, INLAY: 3, VENEER: 3,
  CROWN: 4, BRIDGE: 4, IMPLANT: 5, EXTRACTION: 6, MISSING: 6,
};

/** 同一份检查可勾选多个治疗状态，主图标取最终修复/缺失状态。 */
export function primaryObservedFinding(findings: OralToothFinding[] = []): OralToothFinding | undefined {
  return [...findings]
    .filter((item) => isToothStatusKind(item.kind))
    .sort((a, b) => toothStatusOrder(a.kind) - toothStatusOrder(b.kind))
    .at(-1);
}

export function toothDayKey(value: string | Date): string {
  const date = typeof value === 'string' ? new Date(value.length === 10 ? `${value}T00:00:00` : value) : value;
  if (Number.isNaN(date.getTime())) return '';
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

/** 提取明确的 FDI 牙位；不猜测没有牙位前缀的治疗项目。 */
export function parseToothCodes(text?: string): string[] {
  if (!text) return [];
  const withoutDates = text.replace(/(?:19|20)\d{2}\s*[-/.年]\s*\d{1,2}\s*[-/.月]\s*\d{1,2}\s*日?/g, ' ');
  const codes = new Set<string>();
  for (const match of withoutDates.matchAll(FDI_CODE)) codes.add(match[2]);
  for (const match of withoutDates.matchAll(CHINESE_QUADRANT)) {
    const prefix = QUADRANT_PREFIX[match[1]];
    const ordinal = TOOTH_ORDINAL[match[2]];
    if (prefix && ordinal) codes.add(prefix + ordinal);
  }
  return [...codes];
}

function detectProcedures(text: string): Array<{ kind: ToothTreatmentKind; index: number }> {
  return PROCEDURE_PATTERNS.flatMap(({ kind, pattern }) => {
    const match = pattern.exec(text);
    return match ? [{ kind, index: match.index }] : [];
  }).sort((a, b) => a.index - b.index);
}

function splitTreatmentClauses(text: string): Array<{ text: string; resetAfter: boolean }> {
  const parts = text.replace(/\r/g, '').split(/([，,。；;\n]+)/);
  const clauses: Array<{ text: string; resetAfter: boolean }> = [];
  for (let index = 0; index < parts.length; index += 2) {
    const clause = parts[index].trim();
    const separator = parts[index + 1] ?? '';
    if (clause) clauses.push({ text: clause, resetAfter: /[。；;\n]/.test(separator) });
  }
  return clauses;
}

interface TextEventSeed {
  toothCode: string;
  kind: ToothTreatmentKind;
  label: string;
  detail: string;
  order: number;
}

/**
 * 从实际病历处置或收费项目名称中提取牙位治疗。
 * 仅处理包含明确牙位的分句；“建议、拟行、未行”等计划/未实施语句不生成状态。
 */
export function extractTreatmentSeeds(text: string | undefined): TextEventSeed[] {
  if (!text) return [];
  const seeds: TextEventSeed[] = [];
  let inheritedCodes: string[] = [];
  let order = 0;

  for (const { text: clause, resetAfter } of splitTreatmentClauses(text)) {
    const explicitCodes = parseToothCodes(clause);
    if (explicitCodes.length) inheritedCodes = explicitCodes;
    if (!PLAN_OR_NOT_DONE.test(clause)) {
      const procedures = detectProcedures(clause);
      if (procedures.length) {
        const codes = explicitCodes.length ? explicitCodes : inheritedCodes;
        if (codes.length) {
          for (const toothCode of codes) {
            for (const procedure of procedures) {
              seeds.push({
                toothCode,
                kind: procedure.kind,
                label: TOOTH_TREATMENT_META[procedure.kind].label,
                detail: clause,
                order: order++,
              });
            }
          }
        }
      }
    }
    if (resetAfter) inheritedCodes = [];
  }
  return seeds;
}

function encounterOccurredAt(encounter: Encounter): string {
  return encounter.completedAt || encounter.recordWrittenAt || encounter.scheduledAt || encounter.updatedAt || encounter.createdAt;
}

function isActualEncounter(encounter: Encounter): boolean {
  if (encounter.status === 'CANCELLED' || encounter.status === 'BOOKED') return false;
  return encounter.status === 'COMPLETED'
    || !!encounter.recordWrittenAt
    || encounter.recordHasContent === true;
}

function billOccurredAt(bill: Receivable, encounter?: Encounter): string {
  if (encounter) return encounterOccurredAt(encounter);
  return bill.issuedAt || bill.openedAt || bill.updatedAt || bill.createdAt;
}

function isActualBill(bill: Receivable, encounter?: Encounter): boolean {
  if (bill.status === 'VOID') return false;
  // 未关联就诊的欠费/部分收款可能只是治疗前划价；已付清或有关联实际病历时才作为已完成处置线索。
  return bill.status === 'PAID' || !!encounter;
}

function eventKey(event: ToothHistoryEvent): string {
  const visitKey = event.encounterId ? `encounter:${event.encounterId}` : `${event.source}:${event.sourceId}`;
  return `${event.toothCode}|${event.kind}|${visitKey}`;
}

const SOURCE_PRIORITY: Record<ToothHistorySource, number> = { ORAL_EXAM: 1, RECEIVABLE: 2, ENCOUNTER: 3 };

export interface BuildToothHistoryInput {
  encounters: Encounter[];
  receivables?: Receivable[];
  oralExams?: OralExam[];
}

/**
 * 汇总患者历次牙位事件。asOfDay 为本地日期（YYYY-MM-DD）时，只保留该日及以前的记录，
 * 用于回看旧口腔检查，避免把后来完成的牙冠提前显示在旧图上。
 */
export function buildToothHistory({ encounters, receivables = [], oralExams = [] }: BuildToothHistoryInput, asOfDay?: string): Map<string, ToothHistorySummary> {
  const encounterById = new Map(encounters.map((item) => [item.id, item]));
  const events: ToothHistoryEvent[] = [];

  for (const encounter of encounters) {
    if (!isActualEncounter(encounter)) continue;
    const occurredAt = encounterOccurredAt(encounter);
    const day = toothDayKey(occurredAt);
    const treatmentSeeds = [
      ...extractTreatmentSeeds(encounter.oralExam),
      ...extractTreatmentSeeds(encounter.treatment).map((seed) => ({ ...seed, order: seed.order + 1000 })),
    ];
    for (const seed of treatmentSeeds) {
      events.push({
        id: `encounter-${encounter.id}-${seed.toothCode}-${seed.kind}-${seed.order}`,
        toothCode: seed.toothCode,
        kind: seed.kind,
        label: seed.label,
        occurredAt,
        day,
        source: 'ENCOUNTER',
        sourceId: encounter.id,
        encounterId: encounter.id,
        detail: seed.detail,
        sequence: seed.order,
      });
    }
  }

  for (const bill of receivables) {
    const encounter = bill.encounterId ? encounterById.get(bill.encounterId) : undefined;
    const actualEncounter = encounter && isActualEncounter(encounter) ? encounter : undefined;
    if (!isActualBill(bill, actualEncounter)) continue;
    const occurredAt = billOccurredAt(bill, actualEncounter);
    const day = toothDayKey(occurredAt);
    for (const item of bill.items) {
      for (const seed of extractReceivableItemSeeds(item)) {
        events.push({
          id: `receivable-${bill.id}-${seed.toothCode}-${seed.kind}-${seed.order}`,
          toothCode: seed.toothCode,
          kind: seed.kind,
          label: item.name.trim() || seed.label,
          occurredAt,
          day,
          source: 'RECEIVABLE',
          sourceId: bill.id,
          encounterId: actualEncounter?.id,
          detail: item.name,
        });
      }
    }
  }

  for (const exam of oralExams) {
    if (exam.deletedAt) continue;
    const occurredAt = exam.examinedAt || exam.updatedAt || exam.createdAt;
    const day = toothDayKey(occurredAt);
    for (const [toothCode, findings] of Object.entries(exam.findings ?? {})) {
      if (!parseToothCodes(toothCode).includes(toothCode) && !/^[1-4][1-8]$/.test(toothCode)) continue;
      for (const finding of findings) {
        if (!isToothStatusKind(finding.kind) && !['CARIES', 'DEFECT', 'WISDOM', 'OTHER'].includes(finding.kind)) continue;
        events.push({
          id: `oral-${exam.id}-${toothCode}-${finding.kind}-${findings.indexOf(finding)}`,
          toothCode,
          kind: finding.kind,
          label: TOOTH_TREATMENT_META[finding.kind as ToothTreatmentKind]?.label
            ?? EXAM_LABELS[finding.kind as OralFindingKind]
            ?? '口腔检查所见',
          occurredAt,
          day,
          source: 'ORAL_EXAM',
          sourceId: exam.id,
          encounterId: exam.encounterId,
          detail: [finding.surface, finding.note].filter(Boolean).join(' · ') || undefined,
        });
      }
    }
  }

  // 同一次就诊中，病历处置、收费项目和检查记录可能重复表达同一项目；优先保留病历原文。
  const deduped = new Map<string, ToothHistoryEvent>();
  for (const event of events) {
    if (asOfDay && event.day > asOfDay) continue;
    const key = eventKey(event);
    const existing = deduped.get(key);
    if (!existing || SOURCE_PRIORITY[event.source] > SOURCE_PRIORITY[existing.source]) {
      deduped.set(key, event);
    }
  }

  const sorted = [...deduped.values()].sort((a, b) => {
    if (a.day !== b.day) return a.day.localeCompare(b.day);
    if (a.occurredAt !== b.occurredAt) {
      const timeDiff = new Date(a.occurredAt).getTime() - new Date(b.occurredAt).getTime();
      if (timeDiff) return timeDiff;
    }
    if (a.encounterId && a.encounterId === b.encounterId && a.sequence !== undefined && b.sequence !== undefined) {
      if (a.sequence !== b.sequence) return a.sequence - b.sequence;
    }
    return SOURCE_PRIORITY[a.source] - SOURCE_PRIORITY[b.source];
  });

  const result = new Map<string, ToothHistorySummary>();
  for (const event of sorted) {
    const summary = result.get(event.toothCode) ?? { toothCode: event.toothCode, events: [] };
    summary.events.push(event);
    if (isToothStatusKind(event.kind)) summary.current = event;
    result.set(event.toothCode, summary);
  }
  return result;
}

function extractReceivableItemSeeds(item: ReceivableItem): TextEventSeed[] {
  const toothCodes = parseToothCodes(item.tooth);
  if (!toothCodes.length) return [];
  const procedures = detectProcedures(item.name);
  const order = 0;
  return toothCodes.flatMap((toothCode) => procedures.map((procedure, index) => ({
    toothCode,
    kind: procedure.kind,
    label: item.name.trim() || TOOTH_TREATMENT_META[procedure.kind].label,
    detail: item.name,
    order: index + order,
  })));
}
