import type { ModelFile } from '@/services/scanArchiveService';

export type ScanJaw = 'upper' | 'lower' | 'other';

export interface ScanLayerInfo {
  jaw: ScanJaw;
  /** 原位、全颌、术前、咬合记录等附加层；默认不与主模型同时叠加。 */
  secondary: boolean;
  biteRecord: boolean;
}

/** 统一识别各品牌常见的上下颌、咬合与重复扫描层名称。 */
export function scanLayerInfo(fileName: string): ScanLayerInfo {
  const name = fileName.toLowerCase();
  const upper = /(upper\s*jaw|upperjaw|maxilla|maxillary|上颌|上颚)/i.test(name);
  const lower = /(lower\s*jaw|lowerjaw|mandible|mandibular|下颌|下颚)/i.test(name);
  const biteRecord = /(bite|occlus|centric|intercuspal|咬合|颌位|正中关系|关系记录)/i.test(name);
  const secondary = biteRecord
    || /(situ|total\s*jaw|totaljaw|full\s*jaw|fulljaw|全颌|原位|scanbody|scan\s*body|pre[-\s_]?op|post[-\s_]?op|术前|术后|复扫|补扫|align|对齐)/i.test(name);
  return {
    jaw: upper ? 'upper' : lower ? 'lower' : 'other',
    secondary,
    biteRecord,
  };
}

function primaryScore(model: ModelFile): number {
  const name = model.name.toLowerCase();
  const info = scanLayerInfo(name);
  let score = 0;
  if (/(upper\s*jaw|upperjaw|lower\s*jaw|lowerjaw|上颌|下颌)/i.test(name)) score += 8;
  if (!info.secondary) score += 6;
  if (/situ|total\s*jaw|totaljaw|fulljaw|全颌|原位/i.test(name)) score -= 5;
  if (info.biteRecord) score -= 8;
  if (/\.(stl|ply)$/i.test(name)) score += 1;
  // 同等条件下优先文件名更短的主模型，避免把 “UpperJaw-Situ-1” 当成主层。
  score -= Math.min(name.length, 80) / 100;
  return score;
}

/**
 * 生成初始可见性：每个颌位只保留一个主扫描层。
 * 其他层仍保留在模型列表中，医生可按需手动打开，不删除任何数据。
 */
export function createDefaultHidden(models: ModelFile[]): Record<string, boolean> {
  const result: Record<string, boolean> = {};
  const groups: Record<Exclude<ScanJaw, 'other'>, ModelFile[]> = { upper: [], lower: [] };
  let hasJaw = false;
  for (const model of models) {
    const jaw = scanLayerInfo(model.name).jaw;
    if (jaw === 'other') continue;
    hasJaw = true;
    groups[jaw].push(model);
  }

  for (const jaw of ['upper', 'lower'] as const) {
    const candidates = groups[jaw];
    if (!candidates.length) continue;
    const primary = [...candidates].sort((a, b) => primaryScore(b) - primaryScore(a))[0];
    for (const model of candidates) {
      if (model.path !== primary.path) result[model.path] = true;
    }
  }

  if (hasJaw) {
    for (const model of models) {
      const info = scanLayerInfo(model.name);
      if (info.jaw === 'other' && (info.biteRecord || info.secondary)) result[model.path] = true;
    }
  }
  return result;
}

/** 视角卡片对应的可见性：保留用户可展开的附加层，但隐藏与本视角无关的颌位。 */
export function hiddenForView(
  models: ModelFile[],
  defaults: Record<string, boolean>,
  view: 'overview' | 'upper' | 'lower' | 'bite',
): Record<string, boolean> {
  const hidden = { ...defaults };
  if (view === 'overview') return hidden;
  for (const model of models) {
    const jaw = scanLayerInfo(model.name).jaw;
    if (view === 'upper' && jaw !== 'upper') hidden[model.path] = true;
    if (view === 'lower' && jaw !== 'lower') hidden[model.path] = true;
    if (view === 'bite' && jaw === 'other') hidden[model.path] = true;
  }
  return hidden;
}
