import type {
  RecordPhrase, RecordPhraseField, RecordTemplate, RecordTextField,
} from '@/domain/types';
import { RECORD_FIELD_KEYS } from './recordSettingsService';

/** 专科识别采用“强特征 + 弱特征”，同一段病历可同时命中多个专科。 */
export type ClinicalSpecialtyKey =
  | 'endodontics' | 'prosthodontics' | 'surgery' | 'periodontics'
  | 'implant' | 'orthodontics' | 'pediatric' | 'tmd';

export interface ClinicalSpecialty {
  key: ClinicalSpecialtyKey;
  label: string;
  /** 设置页中的模板分类名称，用于给模板候选归类。 */
  categories: string[];
  strong: string[];
  weak: string[];
}

export const CLINICAL_SPECIALTIES: ClinicalSpecialty[] = [
  {
    key: 'endodontics', label: '牙体牙髓', categories: ['牙体牙髓病学', '口腔内科'],
    strong: ['根管', '牙髓', '开髓', '拔髓', '根尖周炎', '热牙胶', '牙胶尖'],
    weak: ['龋坏', '深龋', '去腐', '充填', '根尖', '探痛', '冷热刺激痛', '自发痛'],
  },
  {
    key: 'prosthodontics', label: '口腔修复', categories: ['口腔修复学', '口腔修复科'],
    strong: ['义齿', '全冠', '固定桥', '贴面', '嵌体', '桩核', '戴牙', '备牙', '局部义齿'],
    weak: ['修复体', '基托', '卡环', '取模', '咬合关系', '牙体预备', '比色', '试戴'],
  },
  {
    key: 'surgery', label: '口腔外科', categories: ['口腔外科', '颌面外科学'],
    strong: ['拔牙', '拔除', '阻生齿', '智齿', '牙外伤', '切开引流', '缝合', '再植'],
    weak: ['残根', '松动', '脓肿', '肿胀', '疼痛', '创口', '出血', '局麻'],
  },
  {
    key: 'periodontics', label: '牙周', categories: ['牙周病学'],
    strong: ['牙周炎', '龈下刮治', '根面平整', '牙周袋', '探诊出血', 'BOP', '龈上洁治'],
    weak: ['牙龈', '牙周', '牙石', '菌斑', '附着丧失', '牙龈退缩', '松动'],
  },
  {
    key: 'implant', label: '口腔种植', categories: ['口腔种植学', '口腔种植科'],
    strong: ['种植体', '种植一期', '种植二期', '植入种植', '愈合基台', '上颌窦提升', 'GBR', '种植修复', '种植手术'],
    weak: ['种植', '骨粉', '骨膜', '骨结合', '缺牙区', '基台'],
  },
  {
    key: 'orthodontics', label: '口腔正畸', categories: ['口腔正畸学', '口腔正畸科'],
    strong: ['正畸', '矫治器', '托槽', '弓丝', '保持器', '加力', '隐形矫治'],
    weak: ['牙列拥挤', '错颌', '反颌', '深覆颌', '覆盖', '中线'],
  },
  {
    key: 'pediatric', label: '儿童口腔', categories: ['儿童口腔', '预防保健科'],
    strong: ['乳牙', '窝沟封闭', '涂氟', '年轻恒牙', '儿童口腔'],
    weak: ['家长代诉', '混合牙列', '萌出', '含奶瓶入睡'],
  },
  {
    key: 'tmd', label: '颞下颌关节', categories: ['颞下颌关节病'],
    strong: ['颞下颌关节', '关节盘', '开口受限', '开口型偏斜'],
    weak: ['弹响', '张口受限', '咀嚼肌', '关节区压痛'],
  },
];

export interface DetectedSpecialty {
  key: ClinicalSpecialtyKey;
  label: string;
  score: number;
}

/** 根据病历正文判断专科；强特征命中一次或弱特征累计两次即纳入，允许返回多个。 */
export function detectSpecialties(text: string | undefined | null): DetectedSpecialty[] {
  const source = (text ?? '').toLowerCase();
  if (!source.trim()) return [];
  return CLINICAL_SPECIALTIES.map((specialty) => {
    const strongHits = specialty.strong.filter((word) => source.includes(word.toLowerCase())).length;
    const weakHits = specialty.weak.filter((word) => source.includes(word.toLowerCase())).length;
    const score = strongHits * 3 + weakHits;
    return { key: specialty.key, label: specialty.label, score, strongHits };
  })
    .filter((item) => item.strongHits > 0 || item.score >= 2)
    .sort((a, b) => b.score - a.score)
    .map(({ key, label, score }) => ({ key, label, score }));
}

export type SuggestionSource = '规范词库' | '词条' | '模板';

export interface SuggestionCandidate {
  id: string;
  field: RecordPhraseField;
  content: string;
  source: SuggestionSource;
  sourceName?: string;
  specialties: ClinicalSpecialtyKey[];
}

type TemplateForSuggestion = Pick<RecordTemplate, 'id' | 'name' | 'category'> & Partial<Record<RecordTextField, string | undefined>>;
type PhraseForSuggestion = Pick<RecordPhrase, 'id' | 'field' | 'content' | 'category'>;

const SOURCE_PRIORITY: Record<SuggestionSource, number> = { 规范词库: 3, 词条: 2, 模板: 1 };
const MAX_CANDIDATE_LENGTH = 260;

/** 多行医嘱、长段检查文本拆成可独立引用的短句；不改变原始病历模板。 */
export function splitSuggestionSegments(content: string): string[] {
  return (content ?? '')
    .split(/\r?\n/)
    .flatMap((line) => {
      const trimmed = line.trim().replace(/^\d+[.、)]\s*/, '');
      if (!trimmed) return [];
      if (trimmed.length <= MAX_CANDIDATE_LENGTH) return [trimmed];
      const sentences = trimmed.split(/(?<=[；;。])/).map((item) => item.trim()).filter(Boolean);
      return sentences.length ? sentences : [trimmed.slice(0, MAX_CANDIDATE_LENGTH)];
    })
    .filter((item) => item.length >= 4 && item.length <= MAX_CANDIDATE_LENGTH);
}

function categorySpecialties(category: string, text: string): ClinicalSpecialtyKey[] {
  const detected = detectSpecialties(`${category} ${text}`).map((item) => item.key);
  for (const specialty of CLINICAL_SPECIALTIES) {
    if (specialty.categories.includes(category) && !detected.includes(specialty.key)) {
      detected.push(specialty.key);
    }
  }
  return detected;
}

function addCandidate(
  map: Map<string, SuggestionCandidate>,
  candidate: Omit<SuggestionCandidate, 'specialties'> & { specialties?: ClinicalSpecialtyKey[] },
  categoryText = '',
) {
  const content = candidate.content.trim();
  if (content.length < 4) return;
  const key = `${candidate.field}|${content}`;
  const next: SuggestionCandidate = {
    ...candidate,
    content,
    specialties: candidate.specialties ?? categorySpecialties(categoryText, content),
  };
  const before = map.get(key);
  if (!before || SOURCE_PRIORITY[next.source] > SOURCE_PRIORITY[before.source]) map.set(key, next);
}

/** 把现有病历模板、门诊词条和内置规范词库合并成去重后的联想索引。 */
export function buildSuggestionIndex(input: {
  templates: TemplateForSuggestion[];
  phrases: PhraseForSuggestion[];
}): SuggestionCandidate[] {
  const map = new Map<string, SuggestionCandidate>();

  for (const template of input.templates) {
    for (const field of RECORD_FIELD_KEYS) {
      const raw = template[field];
      if (!raw) continue;
      for (const content of splitSuggestionSegments(raw)) {
        addCandidate(map, {
          id: `tpl:${template.id}:${field}:${content.slice(0, 12)}`,
          field, content, source: '模板', sourceName: template.name,
        }, `${template.category} ${template.name}`);
      }
    }
  }

  for (const phrase of input.phrases) {
    for (const content of splitSuggestionSegments(phrase.content)) {
      addCandidate(map, {
        id: `phrase:${phrase.id}`,
        field: phrase.field, content, source: '词条', sourceName: phrase.category,
      }, phrase.category);
    }
  }

  for (const item of BUILT_IN_SUGGESTIONS) {
    for (const content of splitSuggestionSegments(item.content)) {
      addCandidate(map, {
        id: `builtin:${item.field}:${item.specialty ?? 'common'}:${content.slice(0, 12)}`,
        field: item.field, content, source: '规范词库',
        specialties: item.specialty ? [item.specialty] : [],
      });
    }
  }

  return [...map.values()];
}

export interface SuggestionQuery {
  /** 光标前连续的中英文/数字片段，最多保留 12 个字符用于匹配。 */
  query: string;
  /** 实际应被候选替换的尾部字符数；长句只替换命中的关键词后缀。 */
  replaceLength: number;
  start: number;
  end: number;
}

export type SuggestionLearningRank = Record<string, { count: number; lastUsed: number }>;

/** 读取光标前的输入词。中文没有空格，因此同时限制匹配窗口，避免整句参与查询。 */
export function getSuggestionQuery(value: string, caret: number): SuggestionQuery {
  const end = Math.max(0, Math.min(caret, value.length));
  const before = value.slice(0, end);
  const match = before.match(/([\u4e00-\u9fa5A-Za-z0-9_]+)$/);
  if (!match) return { query: '', replaceLength: 0, start: end, end };
  const raw = match[1];
  const start = end - raw.length;
  return {
    query: raw.slice(-12),
    replaceLength: raw.length <= 12 ? raw.length : 0,
    start,
    end,
  };
}

export interface RankedSuggestion extends SuggestionCandidate {
  matchedLength: number;
  score: number;
}

/** 代码补全式虚影：只从“输入词正好是候选开头”的项生成，避免光标后出现重复前缀。 */
export function getInlineGhost(
  suggestions: RankedSuggestion[],
  query: string,
  activeIndex = 0,
): { candidate: RankedSuggestion; suffix: string; remaining: string; matchedLength: number; word: string } | null {
  const prefix = query.trim();
  if (prefix.length < 2) return null;
  const lower = prefix.toLowerCase();
  const active = suggestions[Math.min(activeIndex, suggestions.length - 1)];
  const ordered = active ? [active, ...suggestions.filter((item) => item.id !== active.id)] : suggestions;
  for (const candidate of ordered) {
    let word = '';
    let matchIndex = -1;
    if (candidate.content.toLowerCase().startsWith(lower)) {
      word = prefix;
      matchIndex = 0;
    } else {
      // 从候选中定位用户输入的短词（支持“__ 牙开髓”这类占位符前缀），
      // 取最后一次出现，保证“根管治疗后开髓”接续的是本次操作而不是前文。
      const queryTail = prefix.slice(-Math.min(prefix.length, 12));
      const directIndex = candidate.content.toLowerCase().lastIndexOf(queryTail.toLowerCase());
      if (directIndex >= 0 && queryTail.length >= 2) {
        word = queryTail;
        matchIndex = directIndex;
      } else if (candidate.matchedLength >= 2 && candidate.matchedLength <= 8) {
        word = prefix.slice(-candidate.matchedLength);
        matchIndex = candidate.content.toLowerCase().lastIndexOf(word.toLowerCase());
      }
    }
    if (matchIndex < 0 || !word) continue;
    const remainder = candidate.content.slice(matchIndex + word.length);
    const suffix = nextCompletionChunk(remainder);
    if (!suffix) continue;
    return {
      candidate, suffix, remaining: remainder,
      matchedLength: word.length, word,
    };
  }
  return null;
}

/** 长候选按逗号/分号/句号拆成可连续接受的小段；没有标点时限制单次预览长度。 */
export function nextCompletionChunk(text: string, maxLength = 96): string {
  const source = text.replace(/^\s+/, '');
  if (!source) return '';
  const stop = source.search(/[，,；;。]/);
  if (stop >= 0 && stop < maxLength) return source.slice(0, stop + 1);
  if (source.length <= maxLength) return source;
  const slice = source.slice(0, maxLength);
  const lastBreak = Math.max(slice.lastIndexOf('，'), slice.lastIndexOf(','), slice.lastIndexOf('；'), slice.lastIndexOf(';'));
  return lastBreak >= 12 ? slice.slice(0, lastBreak + 1) : slice;
}

export interface NextFieldPrefill extends SuggestionCandidate {}

/**
 * 顺序书写时的下一段预填：根据此前已写病历中的症状/治疗关键词，
 * 从当前字段的规范词库、词条和模板中挑选最相关的一条。
 * 仅作为虚影建议返回，是否写入完全由医生按 Tab/Enter 决定。
 */
export function getNextFieldPrefill(
  index: SuggestionCandidate[],
  options: {
    field: RecordTextField;
    previousText: string;
    specialties?: ClinicalSpecialtyKey[];
  },
): NextFieldPrefill | null {
  const previous = options.previousText.trim();
  if (!previous) return null;
  const candidates = getSuggestions(index, {
    field: options.field,
    query: '',
    specialties: options.specialties,
    limit: 40,
  });
  if (!candidates.length) return null;

  // 用专科词表提取前文关键表现，命中越多的候选越优先，例如主诉“冷热刺激痛”
  // 会优先选择包含同一表现的现病史片段，而不是无关的通用模板。
  const contextTerms = new Set(
    CLINICAL_SPECIALTIES.flatMap((item) => [...item.strong, ...item.weak])
      .filter((term) => term.length >= 2 && previous.includes(term)),
  );
  const teeth = [...new Set(previous.match(/(?<![0-9])[1-4][1-8](?![0-9])/g) ?? [])];

  let best: RankedSuggestion | null = null;
  let bestScore = -Infinity;
  for (const candidate of candidates) {
    const overlap = [...contextTerms].filter((term) => candidate.content.includes(term)).length;
    // 关键词重合是主排序；原有专科、来源和词条得分作为次要加权。
    const score = overlap * 24 + candidate.score;
    if (score > bestScore) {
      bestScore = score;
      best = candidate;
    }
  }
  if (!best) return null;

  let content = best.content;
  // 仅在“__ 牙”这种牙位占位处带入前文已出现的牙位，其他数值占位（如 __ mm）保持医生填写。
  if (teeth.length && /__\s*牙/.test(content)) {
    content = content.replace(/__\s*牙/, `${teeth.join('、')}牙`);
  }
  return { ...best, content };
}

/** 按当前字段、已识别专科、输入关键词和来源优先级排序。 */
export function getSuggestions(
  index: SuggestionCandidate[],
  options: {
    field: RecordTextField;
    query?: string;
    specialties?: ClinicalSpecialtyKey[];
    limit?: number;
    learning?: SuggestionLearningRank;
    learningKey?: (field: RecordTextField, content: string) => string;
  },
): RankedSuggestion[] {
  const query = (options.query ?? '').trim().toLowerCase();
  const activeSpecialties = new Set(options.specialties ?? []);
  const limit = options.limit ?? 8;
  const ranked: RankedSuggestion[] = [];

  for (const candidate of index) {
    if (candidate.field !== options.field && candidate.field !== 'all') continue;
    const text = candidate.content.toLowerCase();
    let matchedLength = 0;
    let matchScore = 0;

    if (!query) {
      matchScore = 10;
    } else if (text.includes(query)) {
      matchedLength = query.length;
      matchScore = 80 + (text.startsWith(query) ? 24 : 0) - Math.min(text.indexOf(query), 20);
    } else if (query.length > 2) {
      // 允许“患者出现自发痛”这种长句尾部的“自发痛”触发联想。
      const max = Math.min(8, query.length - 1);
      for (let length = max; length >= 2; length -= 1) {
        const suffix = query.slice(-length);
        if (text.includes(suffix)) {
          matchedLength = length;
          matchScore = 52 + length * 2 + (text.startsWith(suffix) ? 12 : 0);
          break;
        }
      }
    }
    if (query && !matchedLength) continue;

    const specialtyMatch = candidate.specialties.filter((key) => activeSpecialties.has(key)).length;
    const learningStat = options.learning?.[options.learningKey?.(options.field, candidate.content) ?? ''];
    // 个人采纳是排序增强，不替代关键词匹配；次数有上限，最近使用提供小幅 freshness 加权。
    const learningBonus = learningStat
      ? Math.min(30, learningStat.count * 4) + (Date.now() - learningStat.lastUsed < 7 * 86400000 ? 4 : 0)
      : 0;
    const score = matchScore
      + specialtyMatch * 18
      + (candidate.field === options.field ? 8 : 0)
      + SOURCE_PRIORITY[candidate.source] * 3
      + learningBonus;
    ranked.push({ ...candidate, matchedLength, score });
  }

  return ranked.sort((a, b) => b.score - a.score
    || b.matchedLength - a.matchedLength
    || a.content.length - b.content.length).slice(0, limit);
}

/** 将候选写入光标位置；有选中文字时替换选区，否则按匹配长度替换尾部关键词。 */
export function applySuggestionText(
  value: string,
  selectionStart: number,
  selectionEnd: number,
  content: string,
  matchedLength = 0,
): { value: string; caret: number } {
  const start = Math.max(0, Math.min(selectionStart, value.length));
  const end = Math.max(start, Math.min(selectionEnd, value.length));
  const replaceStart = start === end ? Math.max(0, start - matchedLength) : start;
  const next = value.slice(0, replaceStart) + content + value.slice(end);
  return { value: next, caret: replaceStart + content.length };
}

interface BuiltInSuggestion {
  field: RecordPhraseField;
  specialty?: ClinicalSpecialtyKey;
  content: string;
}

// 内置规范短语只提供可编辑片段，不包含患者真实数据；“__”为需要医生替换的牙位/数值占位。
const BUILT_IN_SUGGESTIONS: BuiltInSuggestion[] = [
  { field: 'chiefComplaint', content: '要求口腔检查，无明显不适。' },
  { field: 'chiefComplaint', content: '按约复诊，无特殊不适。' },
  { field: 'presentIllness', content: '未在外院处理，自行用药效果不佳。' },
  { field: 'pastHistory', content: '否认高血压、糖尿病、心脏病等系统疾病史。' },
  { field: 'pastHistory', content: '否认长期服用抗凝药物及双膦酸盐类药物。' },
  { field: 'allergies', content: '否认药物及材料过敏史。' },
  { field: 'oralExam', content: '口腔卫生一般，牙龈无明显红肿，未见明显异常。' },
  { field: 'auxiliaryExam', content: '本次未复查影像。' },
  { field: 'diagnosis', content: '定期复查。' },
  { field: 'treatmentPlan', content: '保持口腔卫生，按约复诊。' },
  { field: 'orders', content: '保持口腔卫生，如有疼痛、肿胀或出血加重请及时就诊。' },
  { field: 'orders', content: '建议每 6 个月复查一次，必要时行牙周维护治疗。' },

  // 牙体牙髓
  { field: 'chiefComplaint', specialty: 'endodontics', content: '__ 牙冷热刺激痛 __ 天，无明显自发痛。' },
  { field: 'presentIllness', specialty: 'endodontics', content: '__ 牙遇冷热刺激后疼痛，刺激去除后缓解，无夜间痛及咬合痛。' },
  { field: 'oralExam', specialty: 'endodontics', content: '__ 牙咬合面/邻面深龋，探痛（+），冷测一过性敏感，叩诊（-），松动 0 度，牙龈无明显红肿。' },
  { field: 'auxiliaryExam', specialty: 'endodontics', content: '根尖片示 __ 牙龋坏接近髓腔，根尖周未见明显透射区。' },
  { field: 'diagnosis', specialty: 'endodontics', content: '__ 牙深龋。' },
  { field: 'diagnosis', specialty: 'endodontics', content: '__ 牙慢性牙髓炎/慢性根尖周炎。' },
  { field: 'treatmentPlan', specialty: 'endodontics', content: '__ 牙去腐充填；若露髓或出现牙髓炎症状，行根管治疗后冠修复。' },
  { field: 'treatment', specialty: 'endodontics', content: '__ 牙去腐、垫底、光固化树脂充填，调咬合、抛光。' },
  { field: 'treatment', specialty: 'endodontics', content: '__ 牙开髓、拔髓，测定工作长度 __ mm，根管预备至 __ 号，冲洗、封药后暂封。' },
  { field: 'orders', specialty: 'endodontics', content: '治疗后 2 小时内避免进食，24 小时内避免患侧咀嚼硬物；如出现自发痛、夜间痛或咬合痛加重，请及时复诊。' },

  // 口腔修复
  { field: 'chiefComplaint', specialty: 'prosthodontics', content: '__ 牙缺损/缺失，影响咀嚼与美观，要求修复。' },
  { field: 'oralExam', specialty: 'prosthodontics', content: '修复体就位顺利，边缘密合，固位良好，咬合接触均匀，邻接关系正常，基托无明显压迫。' },
  { field: 'diagnosis', specialty: 'prosthodontics', content: '__ 牙缺损/缺失，拟行冠/固定桥/可摘局部义齿修复。' },
  { field: 'treatmentPlan', specialty: 'prosthodontics', content: '完善口腔检查及牙周治疗后，行 __ 修复；已说明各修复方案的优缺点、费用与疗程。' },
  { field: 'treatment', specialty: 'prosthodontics', content: '试戴修复体，检查就位、边缘密合度、固位、邻接及咬合，调改后抛光。' },
  { field: 'treatment', specialty: 'prosthodontics', content: '__ 牙牙体预备，排龈，取模，记录咬合关系，比色，制作并粘接临时修复体。' },
  { field: 'orders', specialty: 'prosthodontics', content: '初戴如有轻度不适可逐步适应；避免咬硬物，保持修复体及邻间隙清洁，按约复诊。' },
  { field: 'orders', specialty: 'prosthodontics', content: '活动义齿每次进食后清洁，睡前取下并浸泡于清水；如出现黏膜压痛请及时复诊调改。' },

  // 口腔外科
  { field: 'chiefComplaint', specialty: 'surgery', content: '__ 牙反复肿痛/松动，或仅存残根，要求拔除。' },
  { field: 'pastHistory', specialty: 'surgery', content: '否认高血压、糖尿病、心脏病及凝血功能异常；否认长期服用抗凝药物。' },
  { field: 'oralExam', specialty: 'surgery', content: '__ 牙残根/松动，叩诊（±），牙龈无明显红肿，邻牙未见明显松动，开口度及开口型基本正常。' },
  { field: 'auxiliaryExam', specialty: 'surgery', content: '根尖片/CBCT 示 __ 牙根尖周透射区/牙根折裂，与邻近解剖结构关系已评估。' },
  { field: 'diagnosis', specialty: 'surgery', content: '__ 牙残根/残冠/牙周炎晚期/阻生齿。' },
  { field: 'treatment', specialty: 'surgery', content: '局部麻醉生效后拔除 __ 牙，检查拔牙窝完整，刮除肉芽组织，压迫止血。' },
  { field: 'orders', specialty: 'surgery', content: '咬紧棉卷 30～40 分钟后吐出；24 小时内不漱口、不刷创面、不吸吮伤口，进食温凉软食。' },
  { field: 'orders', specialty: 'surgery', content: '24 小时内唾液中带少量血丝属正常；如出血不止、肿胀或发热加重，请及时就诊。' },

  // 牙周
  { field: 'chiefComplaint', specialty: 'periodontics', content: '刷牙出血、牙龈红肿 __ 月，要求牙周检查与治疗。' },
  { field: 'oralExam', specialty: 'periodontics', content: '牙龈边缘充血，龈乳头圆钝，探诊出血（BOP）（+），牙周袋深度 __ mm，牙石/菌斑（+）。' },
  { field: 'auxiliaryExam', specialty: 'periodontics', content: '曲面断层片示牙槽骨吸收约根长 __，具体位点结合牙周探诊记录。' },
  { field: 'diagnosis', specialty: 'periodontics', content: '慢性牙周炎（__ 期 __ 级）/牙龈炎。' },
  { field: 'treatmentPlan', specialty: 'periodontics', content: '行牙周基础治疗，6～8 周后复查牙周探诊，根据恢复情况决定是否进一步手术治疗。' },
  { field: 'treatment', specialty: 'periodontics', content: '完成牙周检查、菌斑控制指导及龈上洁治/龈下刮治，局部冲洗上药。' },
  { field: 'orders', specialty: 'periodontics', content: '使用软毛牙刷及牙线/牙间隙刷清洁邻面；洁治后短期少量出血属正常，按约复查。' },

  // 种植
  { field: 'chiefComplaint', specialty: 'implant', content: '__ 牙缺失 __ 月，要求种植修复。' },
  { field: 'auxiliaryExam', specialty: 'implant', content: 'CBCT 示缺牙区可用骨高度 __ mm、骨宽度 __ mm，与邻近重要解剖结构关系已评估。' },
  { field: 'diagnosis', specialty: 'implant', content: '__ 牙缺失，种植修复中。' },
  { field: 'treatmentPlan', specialty: 'implant', content: '完善术前评估后行种植体植入，愈合 __ 个月后行二期手术及冠修复。' },
  { field: 'treatment', specialty: 'implant', content: '常规消毒铺巾、局部麻醉，切开翻瓣，逐级备孔，植入 __ 规格种植体，缝合。' },
  { field: 'orders', specialty: 'implant', content: '术后温凉软食，避免手术侧咀嚼；按医嘱用药，保持口腔清洁，7～10 天拆线，按期复查。' },

  // 正畸
  { field: 'chiefComplaint', specialty: 'orthodontics', content: '牙列不齐/前牙突出，要求正畸治疗。' },
  { field: 'oralExam', specialty: 'orthodontics', content: '恒牙列，牙列拥挤 __ mm，覆盖 __ mm，覆咬合 __ mm，中线偏斜 __ mm，颞下颌关节无明显压痛。' },
  { field: 'diagnosis', specialty: 'orthodontics', content: '安氏 __ 类错颌畸形，牙列拥挤。' },
  { field: 'treatment', specialty: 'orthodontics', content: '检查托槽/附件及弓丝就位情况，更换弓丝/加力，调整结扎，行口腔卫生指导。' },
  { field: 'orders', specialty: 'orthodontics', content: '避免啃咬硬物及黏性食物，加强托槽周围清洁；如托槽脱落、弓丝扎嘴或疼痛明显，请及时复诊。' },

  // 儿童口腔
  { field: 'chiefComplaint', specialty: 'pediatric', content: '家长代诉：__ 牙龋坏/疼痛 __ 天。' },
  { field: 'oralExam', specialty: 'pediatric', content: '乳牙列/混合牙列，__ 牙龋坏，__ 牙萌出中，口腔卫生一般，牙龈无明显红肿。' },
  { field: 'treatment', specialty: 'pediatric', content: '完成儿童行为引导及口腔检查，向家长说明病情与治疗方案，行 __ 治疗。' },
  { field: 'orders', specialty: 'pediatric', content: '家长协助儿童每日刷牙两次并使用含氟牙膏，控制含糖食物及饮料摄入，每 3～6 个月复查。' },

  // 颞下颌关节
  { field: 'chiefComplaint', specialty: 'tmd', content: '颞下颌关节弹响/疼痛 __ 月，开口受限 __ 天。' },
  { field: 'oralExam', specialty: 'tmd', content: '开口度 __ 指，开口型偏斜 __ 侧，关节区压痛（__），咀嚼肌紧张，未见明显咬合干扰。' },
  { field: 'treatmentPlan', specialty: 'tmd', content: '以保守治疗为主，避免大张口及硬物，配合物理治疗/咬合板，2～4 周复查。' },
];
