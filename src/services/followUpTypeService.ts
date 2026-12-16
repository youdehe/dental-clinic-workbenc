import { db } from '@/data/db';
import type { FollowUpConfigNode, FollowUpTypeSettings, LegacyFollowUpType } from '@/domain/types';
import { createId } from './id';
import { recordAudit } from './audit';
import { BusinessError, requirePermission } from './repository';

const SETTINGS_KEY = 'followUp.typeSettings.v1';
export const FOLLOW_UP_NOTE_MAX_LENGTH = 300;

export const LEGACY_FOLLOW_UP_TYPES: Array<{ code: LegacyFollowUpType; name: string }> = [
  { code: 'POST_OP', name: '术后回访' },
  { code: 'VISIT', name: '就诊回访' },
  { code: 'PERIODONTAL', name: '牙周复查' },
  { code: 'MATERIAL', name: '资料/修复回访' },
  { code: 'REPORT', name: '报告沟通随访' },
];

function node(id: string, name: string, sortOrder: number, legacyCode?: LegacyFollowUpType): FollowUpConfigNode {
  return { id, name, sortOrder, ...(legacyCode ? { legacyCode } : {}) };
}

export function createDefaultFollowUpTypeSettings(): FollowUpTypeSettings {
  const types: FollowUpConfigNode[] = [
    ...LEGACY_FOLLOW_UP_TYPES.map((item, index) => node(`followup-type-${item.code.toLowerCase()}`, item.name, index, item.code)),
    node('followup-type-denture', '活动牙', 5),
    node('followup-type-satisfaction', '客户满意度调查', 6),
    node('followup-type-unclosed', '到诊未成交', 7),
    node('followup-type-no-show', '预约未到诊', 8),
    node('followup-type-other', '其他', 9),
  ];
  const projects = [
    { id: 'followup-project-postop-24h', typeId: 'followup-type-post_op', name: '术后 24 小时', sortOrder: 0 },
    { id: 'followup-project-postop-1w', typeId: 'followup-type-post_op', name: '术后一周', sortOrder: 1 },
    { id: 'followup-project-perio-6w', typeId: 'followup-type-periodontal', name: '牙周基础治疗后 6 周', sortOrder: 0 },
    { id: 'followup-project-denture-1w', typeId: 'followup-type-denture', name: '戴牙后一周', sortOrder: 0 },
    { id: 'followup-project-no-show-reason', typeId: 'followup-type-no-show', name: '未到诊原因了解', sortOrder: 0 },
  ];
  const contents = [
    { id: 'followup-content-postop-feeling', projectId: 'followup-project-postop-24h', name: '询问术后反应与注意事项', sortOrder: 0 },
    { id: 'followup-content-denture-feeling', projectId: 'followup-project-denture-1w', name: '询问佩戴与咀嚼感受', sortOrder: 0 },
    { id: 'followup-content-no-show-reason', projectId: 'followup-project-no-show-reason', name: '了解未到诊原因并协助改约', sortOrder: 0 },
  ];
  return { version: 1, types, projects, contents };
}

function normalizeNodes(value: unknown): FollowUpConfigNode[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((raw) => {
    if (!raw || typeof raw !== 'object') return [];
    const item = raw as Record<string, unknown>;
    if (typeof item.id !== 'string' || typeof item.name !== 'string') return [];
    const legacyCode = LEGACY_FOLLOW_UP_TYPES.some((entry) => entry.code === item.legacyCode)
      ? item.legacyCode as LegacyFollowUpType
      : undefined;
    return [{
      id: item.id,
      name: item.name.slice(0, 30),
      sortOrder: Number.isFinite(item.sortOrder) ? Number(item.sortOrder) : 0,
      ...(legacyCode ? { legacyCode } : {}),
      ...(typeof item.typeId === 'string' ? { typeId: item.typeId } : {}),
      ...(typeof item.projectId === 'string' ? { projectId: item.projectId } : {}),
    }];
  });
}

function normalizeSettings(raw: unknown): FollowUpTypeSettings | null {
  if (!raw || typeof raw !== 'object') return null;
  const value = raw as Record<string, unknown>;
  if (!Array.isArray(value.types) || !Array.isArray(value.projects) || !Array.isArray(value.contents)) return null;
  return {
    version: 1,
    types: normalizeNodes(value.types),
    projects: normalizeNodes(value.projects),
    contents: normalizeNodes(value.contents),
  };
}

export async function getFollowUpTypeSettings(): Promise<FollowUpTypeSettings> {
  const row = await db.meta.get(SETTINGS_KEY);
  let raw: unknown = row?.value;
  if (typeof raw === 'string') {
    try { raw = JSON.parse(raw); } catch { raw = null; }
  }
  const normalized = normalizeSettings(raw);
  // 实时查询可能调用本函数：读取路径不得开启读写事务。默认配置在首次保存计划或修改字典时持久化。
  return normalized ?? createDefaultFollowUpTypeSettings();
}

async function saveSettings(settings: FollowUpTypeSettings): Promise<void> {
  await db.meta.put({ key: SETTINGS_KEY, value: JSON.stringify(settings) });
}

export type FollowUpConfigLevel = 'types' | 'projects' | 'contents';

export interface SaveFollowUpConfigInput {
  id?: string;
  name: string;
  typeId?: string;
  projectId?: string;
}

function siblings(settings: FollowUpTypeSettings, level: FollowUpConfigLevel, input: SaveFollowUpConfigInput) {
  return settings[level].filter((item) => {
    if (level === 'projects') return item.typeId === input.typeId;
    if (level === 'contents') return item.projectId === input.projectId;
    return true;
  });
}

export async function saveFollowUpConfigNode(
  level: FollowUpConfigLevel,
  input: SaveFollowUpConfigInput,
  actorId: string,
): Promise<FollowUpTypeSettings> {
  await requirePermission(actorId, 'module.followUps', '当前员工没有维护回访类型的权限。');
  const name = input.name.trim();
  if (!name) throw new BusinessError('FOLLOW_UP_CONFIG_NAME_REQUIRED', '请填写名称。');
  if (name.length > 30) throw new BusinessError('FOLLOW_UP_CONFIG_NAME_TOO_LONG', '名称不能超过 30 个字。');
  const settings = await getFollowUpTypeSettings();
  if (level === 'projects' && !settings.types.some((item) => item.id === input.typeId)) {
    throw new BusinessError('FOLLOW_UP_CONFIG_TYPE_REQUIRED', '请先选择有效的回访类型。');
  }
  if (level === 'contents' && !settings.projects.some((item) => item.id === input.projectId)) {
    throw new BusinessError('FOLLOW_UP_CONFIG_PROJECT_REQUIRED', '请先选择有效的回访项目。');
  }
  const sameGroup = siblings(settings, level, input);
  if (sameGroup.some((item) => item.name === name && item.id !== input.id)) {
    throw new BusinessError('FOLLOW_UP_CONFIG_DUPLICATED', '同一级分类下已存在相同名称，请直接编辑原记录。');
  }
  const before = input.id ? settings[level].find((item) => item.id === input.id) : undefined;
  if (input.id && !before) throw new BusinessError('FOLLOW_UP_CONFIG_NOT_FOUND', '要修改的配置不存在。');
  const saved: FollowUpConfigNode = {
    id: before?.id ?? createId(`fu-${level}`),
    name,
    sortOrder: before?.sortOrder ?? Math.max(-1, ...sameGroup.map((item) => item.sortOrder)) + 1,
    ...(before?.legacyCode ? { legacyCode: before.legacyCode } : {}),
    ...(level === 'projects' ? { typeId: input.typeId } : before?.typeId ? { typeId: before.typeId } : {}),
    ...(level === 'contents' ? { projectId: input.projectId } : before?.projectId ? { projectId: before.projectId } : {}),
  };
  settings[level] = settings[level].map((item) => item.id === saved.id ? saved : item);
  if (!before) settings[level].push(saved);
  await saveSettings(settings);
  await recordAudit({
    actorId, action: before ? 'UPDATE' : 'CREATE', entityType: 'FollowUpTypeSettings', entityId: saved.id,
    summary: `${before ? '修改' : '新增'}回访${level === 'types' ? '类型' : level === 'projects' ? '项目' : '内容'}：${name}`,
    before, after: saved,
  });
  return settings;
}

export async function deleteFollowUpConfigNode(
  level: FollowUpConfigLevel,
  id: string,
  actorId: string,
): Promise<FollowUpTypeSettings> {
  await requirePermission(actorId, 'module.followUps', '当前员工没有删除回访类型的权限。');
  const settings = await getFollowUpTypeSettings();
  const before = settings[level].find((item) => item.id === id);
  if (!before) return settings;
  const removedProjectIds = level === 'types'
    ? settings.projects.filter((item) => item.typeId === id).map((item) => item.id)
    : level === 'projects' ? [id] : [];
  settings.types = settings.types.filter((item) => !(level === 'types' && item.id === id));
  settings.projects = settings.projects.filter((item) => !(level === 'projects' && item.id === id)
    && !(level === 'types' && item.typeId === id));
  settings.contents = settings.contents.filter((item) => {
    if (level === 'contents') return item.id !== id;
    return !removedProjectIds.includes(item.projectId ?? '');
  });
  await saveSettings(settings);
  await recordAudit({
    actorId, action: 'DELETE', entityType: 'FollowUpTypeSettings', entityId: id,
    summary: `删除回访${level === 'types' ? '类型' : level === 'projects' ? '项目' : '内容'}：${before.name}；历史随访快照保留`,
    before,
  });
  return settings;
}

export async function moveFollowUpConfigNode(
  level: FollowUpConfigLevel,
  id: string,
  direction: -1 | 1,
  actorId: string,
): Promise<FollowUpTypeSettings> {
  await requirePermission(actorId, 'module.followUps', '当前员工没有调整回访类型排序的权限。');
  const settings = await getFollowUpTypeSettings();
  const before = settings[level].find((item) => item.id === id);
  if (!before) return settings;
  const group = siblings(settings, level, before).sort((a, b) => a.sortOrder - b.sortOrder);
  const index = group.findIndex((item) => item.id === id);
  const target = group[index + direction];
  if (!target) return settings;
  const firstOrder = before.sortOrder;
  before.sortOrder = target.sortOrder;
  target.sortOrder = firstOrder;
  await saveSettings(settings);
  await recordAudit({ actorId, action: 'UPDATE', entityType: 'FollowUpTypeSettings', entityId: id, summary: `调整回访分类顺序：${before.name}` });
  return settings;
}

/** 保存计划时校验三级关联，并生成不随后续配置变化的名称快照。 */
export function resolveFollowUpTemplate(
  settings: FollowUpTypeSettings,
  input: { type?: string; typeId?: string; projectId?: string; contentId?: string },
  existing?: {
    type?: string; typeId?: string; typeName?: string;
    projectId?: string; projectName?: string; contentId?: string; contentName?: string;
  },
) {
  let typeNode = input.typeId ? settings.types.find((item) => item.id === input.typeId) : undefined;
  if (!typeNode && input.type) {
    typeNode = settings.types.find((item) => item.id === input.type || item.legacyCode === input.type);
  }
  const preserveType = !!existing && (
    (!!input.typeId && (existing.typeId === input.typeId || existing.type === input.typeId))
    || (!input.typeId && existing.type === input.type)
  );
  if (input.typeId && !typeNode && !preserveType) throw new BusinessError('FOLLOW_UP_TYPE_NOT_FOUND', '所选回访类型已删除，请重新选择。');
  const project = input.projectId ? settings.projects.find((item) => item.id === input.projectId) : undefined;
  const preserveProject = !!existing?.projectId && existing.projectId === input.projectId;
  if (input.projectId && !project && !preserveProject) {
    throw new BusinessError('FOLLOW_UP_PROJECT_INVALID', '所选回访项目已删除，请重新选择。');
  }
  if (project && project.typeId !== typeNode?.id && !(preserveProject && !typeNode)) {
    throw new BusinessError('FOLLOW_UP_PROJECT_INVALID', '回访项目与所选类型不匹配，请重新选择。');
  }
  const content = input.contentId ? settings.contents.find((item) => item.id === input.contentId) : undefined;
  const preserveContent = !!existing?.contentId && existing.contentId === input.contentId;
  if (input.contentId && !content && !preserveContent) {
    throw new BusinessError('FOLLOW_UP_CONTENT_INVALID', '所选回访内容已删除，请重新选择。');
  }
  if (content && content.projectId !== project?.id && !(preserveContent && !project)) {
    throw new BusinessError('FOLLOW_UP_CONTENT_INVALID', '回访内容与所选项目不匹配，请重新选择。');
  }
  const legacyCode = typeNode?.legacyCode
    ?? LEGACY_FOLLOW_UP_TYPES.find((item) => item.code === input.type)?.code;
  return {
    type: legacyCode ?? typeNode?.id ?? input.type ?? existing?.type ?? '',
    typeId: typeNode?.id ?? (preserveType ? existing?.typeId ?? existing?.type ?? input.typeId : undefined),
    typeName: typeNode?.name ?? (preserveType ? existing?.typeName : undefined),
    projectId: project?.id ?? (preserveProject ? existing?.projectId : undefined),
    projectName: project?.name ?? (preserveProject ? existing?.projectName : undefined),
    contentId: content?.id ?? (preserveContent ? existing?.contentId : undefined),
    contentName: content?.name ?? (preserveContent ? existing?.contentName : undefined),
  };
}
