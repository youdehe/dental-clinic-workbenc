import type { RecordTextField } from '@/domain/types';
import type { SuggestionSource } from './clinicalSuggestionService';

/**
 * 联想偏好只保存在本机 localStorage，按员工隔离，不进入业务数据库、不同步、不上传。
 * 仅记录“某字段采纳过哪个候选短语”的次数和最近使用时间，不记录本次输入上下文或患者标识；
 * 若门诊模板本身包含患者信息，该候选文本也只会保存在本机，不进入同步或云端训练。
 */
export interface SuggestionLearningStat {
  count: number;
  lastUsed: number;
}

export type SuggestionLearningMap = Record<string, SuggestionLearningStat>;
type LearningStore = Record<string, SuggestionLearningMap>;

const STORAGE_KEY = 'record.suggestion.learning.v1';
const MAX_ENTRIES_PER_USER = 500;
const CHANGE_EVENT = 'record-suggestion-learning-change';

export function learningKey(field: RecordTextField, content: string): string {
  return `${field}|${content.replace(/\s+/g, ' ').trim()}`;
}

function readStore(): LearningStore {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as LearningStore;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function writeStore(store: LearningStore) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(store));
    window.dispatchEvent(new Event(CHANGE_EVENT));
  } catch {
    // 隐私模式或存储空间不足时不影响病历书写。
  }
}

export function getSuggestionLearning(actorId: string): SuggestionLearningMap {
  if (!actorId) return {};
  return readStore()[actorId] ?? {};
}

/** 记录一次主动采纳；相同短语累计次数，长期未用的低频项会被淘汰。 */
export function rememberSuggestionAccepted(input: {
  actorId: string;
  field: RecordTextField;
  content: string;
  source: SuggestionSource;
}): SuggestionLearningMap {
  if (!input.actorId || !input.content.trim()) return getSuggestionLearning(input.actorId);
  const store = readStore();
  const current = store[input.actorId] ?? {};
  const key = learningKey(input.field, input.content);
  const before = current[key];
  current[key] = { count: Math.min(999, (before?.count ?? 0) + 1), lastUsed: Date.now() };

  const entries = Object.entries(current);
  if (entries.length > MAX_ENTRIES_PER_USER) {
    entries.sort((a, b) => {
      const byCount = b[1].count - a[1].count;
      return byCount !== 0 ? byCount : b[1].lastUsed - a[1].lastUsed;
    });
    store[input.actorId] = Object.fromEntries(entries.slice(0, MAX_ENTRIES_PER_USER));
  } else {
    store[input.actorId] = current;
  }
  writeStore(store);
  return store[input.actorId];
}

export function resetSuggestionLearning(actorId: string) {
  const store = readStore();
  delete store[actorId];
  writeStore(store);
}

export const SUGGESTION_LEARNING_EVENT = CHANGE_EVENT;
