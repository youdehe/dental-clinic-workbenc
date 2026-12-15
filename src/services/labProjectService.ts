import { db } from '@/data/db';
import type { LabProject } from '@/domain/types';
import { createProjectMatcher, matchLabProject, normalizeProjectName } from '@/domain/labProject';
import { nowIso } from './id';
import { recordAudit } from './audit';
import { baseFields, BusinessError, queueUpsert, requireActor } from './repository';

export interface LabProjectInput {
  id?: string;
  name: string;
  category: string;
  aliases?: string[];
  defaultUnit: string;
  defaultMaterial?: string;
  description?: string;
  active: boolean;
  sortOrder?: number;
}

export function normalizeAliases(value: string | string[] | undefined): string[] {
  const list = Array.isArray(value) ? value : (value ?? '').split(/[,，、\n]/);
  return [...new Set(list.map((item) => item.trim()).filter(Boolean))].slice(0, 30);
}

export async function saveLabProject(input: LabProjectInput, actorId: string): Promise<LabProject> {
  await requireActor(actorId);
  const name = input.name.trim();
  if (!name) throw new BusinessError('LAB_PROJECT_NAME_REQUIRED', '请填写项目名称。');
  if (name.length > 80) throw new BusinessError('LAB_PROJECT_NAME_LONG', '项目名称不能超过 80 个字符。');
  if (!input.category.trim()) throw new BusinessError('LAB_PROJECT_CATEGORY_REQUIRED', '请选择项目分类。');
  const defaultUnit = input.defaultUnit.trim();
  if (!defaultUnit || defaultUnit.length > 12) throw new BusinessError('LAB_PROJECT_UNIT_INVALID', '默认单位需为 1–12 个字符。');
  const aliases = normalizeAliases(input.aliases);
  const duplicated = await db.labProjects.filter((project) => {
    if (project.id === input.id) return false;
    const names = [project.name, ...(project.aliases ?? [])].map(normalizeProjectName);
    return names.includes(normalizeProjectName(name));
  }).first();
  if (duplicated) throw new BusinessError('LAB_PROJECT_DUPLICATED', `项目名称或别名与「${duplicated.name}」重复，请直接编辑该项目。`);
  const aliasConflict = await db.labProjects.filter((project) => project.id !== input.id && aliases.some((alias) => {
    const key = normalizeProjectName(alias);
    return normalizeProjectName(project.name) === key || (project.aliases ?? []).some((item) => normalizeProjectName(item) === key);
  })).first();
  if (aliasConflict) throw new BusinessError('LAB_PROJECT_ALIAS_DUPLICATED', `别名与「${aliasConflict.name}」冲突，请使用更明确的名称。`);

  return db.transaction('rw', [db.labProjects, db.outbox, db.auditEvents], async () => {
    const before = input.id ? await db.labProjects.get(input.id) : undefined;
    if (input.id && !before) throw new BusinessError('LAB_PROJECT_NOT_FOUND', '加工项目不存在，可能已被删除。');
    const timestamp = nowIso();
    const saved: LabProject = {
      ...(before ?? baseFields()),
      name,
      category: input.category,
      aliases: before && before.name !== name ? normalizeAliases([...aliases, before.name]) : aliases,
      defaultUnit,
      defaultMaterial: input.defaultMaterial?.trim() || undefined,
      description: input.description?.trim() || undefined,
      active: input.active,
      sortOrder: input.sortOrder ?? before?.sortOrder ?? Math.round(Date.now() / 1000),
      reviewStatus: 'CONFIRMED',
      source: before?.source ?? 'MANUAL',
      updatedAt: timestamp,
      syncVersion: (before?.syncVersion ?? 0) + 1,
    };
    await db.labProjects.put(saved);
    await queueUpsert('LabProject', saved);
    await recordAudit({
      actorId,
      action: before ? 'UPDATE' : 'CREATE',
      entityType: 'LabProject',
      entityId: saved.id,
      summary: `${before ? '编辑' : '新增'}加工项目「${saved.name}」`,
      before,
      after: saved,
    });
    return saved;
  });
}

/** 停用不影响历史加工单和已有报价；仅从新开单、新增报价的默认选项中隐藏。 */
export async function setLabProjectActive(id: string, active: boolean, actorId: string): Promise<LabProject> {
  await requireActor(actorId);
  const before = await db.labProjects.get(id);
  if (!before) throw new BusinessError('LAB_PROJECT_NOT_FOUND', '加工项目不存在。');
  const saved = { ...before, active, reviewStatus: 'CONFIRMED' as const, updatedAt: nowIso(), syncVersion: before.syncVersion + 1 };
  await db.transaction('rw', [db.labProjects, db.outbox, db.auditEvents], async () => {
    await db.labProjects.put(saved);
    await queueUpsert('LabProject', saved);
    await recordAudit({ actorId, action: 'UPDATE', entityType: 'LabProject', entityId: id, summary: `${active ? '启用' : '停用'}加工项目「${before.name}」`, before, after: saved });
  });
  return saved;
}

/** 旧报价一次性补关联：只写 projectId，不改报价名称、金额或历史加工单。 */
export async function linkExistingLabPrices(actorId: string): Promise<{ linked: number; created: number }> {
  await requireActor(actorId);
  const prices = await db.labFactoryPrices.toArray();
  const missing = prices.filter((price) => !price.projectId);
  if (!missing.length) return { linked: 0, created: 0 };
  const beforeCount = await db.labProjects.count();
  const initialMatcher = createProjectMatcher(await db.labProjects.toArray());
  const unresolvedNames = missing.filter((price) => !matchLabProject(initialMatcher, price.itemName)).map((price) => price.itemName);
  const matches = await ensureLabProjectsForNames(unresolvedNames, actorId, { source: 'PRICE_IMPORT', actorVerified: true });
  const created = (await db.labProjects.count()) - beforeCount;
  const matcher = createProjectMatcher(await db.labProjects.toArray());
  let linked = 0;
  const timestamp = nowIso();
  await db.transaction('rw', [db.labFactoryPrices, db.outbox, db.auditEvents], async () => {
    for (const price of missing) {
      const project = matchLabProject(matcher, price.itemName) ?? matches.get(price.itemName.trim());
      if (!project) continue;
      const saved = { ...price, projectId: project.id, updatedAt: timestamp, syncVersion: price.syncVersion + 1 };
      await db.labFactoryPrices.put(saved);
      await queueUpsert('LabFactoryPrice', saved);
      linked += 1;
    }
    await recordAudit({
      actorId, action: 'UPDATE', entityType: 'LabProject', entityId: 'LINK_EXISTING_PRICES',
      summary: `整理加工厂报价：关联 ${linked} 条，自动补建 ${created} 个项目`,
    });
  });
  return { linked, created };
}

/** 报价导入：匹配现有名称 / 别名；从未见过的报价名自动建档为待完善项目。 */
export async function ensureLabProjectsForNames(
  names: string[],
  actorId: string,
  options: { source?: 'PRICE_IMPORT' | 'ORDER'; actorVerified?: boolean } = {},
): Promise<Map<string, LabProject>> {
  if (!options.actorVerified) await requireActor(actorId);
  const normalizedNames = [...new Set(names.map((name) => name.trim()).filter(Boolean))];
  if (!normalizedNames.length) return new Map();
  return db.transaction('rw', [db.labProjects, db.outbox, db.auditEvents], async () => {
    const all = await db.labProjects.toArray();
    const result = new Map<string, LabProject>();
    const pending: LabProject[] = [];
    for (const name of normalizedNames) {
      const key = normalizeProjectName(name);
      const existing = all.find((project) => normalizeProjectName(project.name) === key || (project.aliases ?? []).some((alias) => normalizeProjectName(alias) === key));
      if (existing) { result.set(name, existing); continue; }
      const timestamp = nowIso();
      const project: LabProject = {
        ...baseFields(),
        name,
        category: '其他加工',
        aliases: [],
        defaultUnit: '颗',
        active: true,
        sortOrder: 1000 + pending.length,
        reviewStatus: 'PENDING',
        source: options.source ?? 'PRICE_IMPORT',
        createdAt: timestamp,
        updatedAt: timestamp,
      };
      pending.push(project);
      all.push(project);
      result.set(name, project);
    }
    for (const project of pending) {
      await db.labProjects.add(project);
      await queueUpsert('LabProject', project);
    }
    if (pending.length) {
      await recordAudit({
        actorId, action: 'CREATE', entityType: 'LabProject', entityId: 'AUTO_CREATED',
        summary: `报价导入自动建立 ${pending.length} 个加工项目，待完善分类：${pending.slice(0, 6).map((project) => project.name).join('、')}${pending.length > 6 ? ' 等' : ''}`,
        after: pending,
      });
    }
    return result;
  });
}
