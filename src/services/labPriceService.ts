import { db } from '@/data/db';
import type { LabFactoryPrice } from '@/domain/types';
import { createProjectMatcher, matchLabProject } from '@/domain/labProject';
import { ensureLabProjectsForNames } from './labProjectService';
import { nowIso } from './id';
import { recordAudit } from './audit';
import { baseFields, BusinessError, queueUpsert, requireActor } from './repository';
import { parseAmountToFen } from './financeService';

export interface LabPriceInput {
  id?: string;
  factoryId: string;
  /** null 表示用户明确清除关联；undefined 表示沿用原报价（编辑场景）。 */
  projectId?: string | null;
  itemName: string;
  unitPriceFen: number;
  unit?: string;
  note?: string;
  active: boolean;
}

export interface ParsedPriceRow {
  projectId?: string;
  itemName: string;
  unitPriceFen: number;
  unit: string;
  note?: string;
}

/** 解析粘贴导入的价格文本：每行「产品名,单价(元),单位」，支持逗号或制表符分隔。 */
export function parsePriceImport(text: string): { rows: ParsedPriceRow[]; errors: string[] } {
  const rows: ParsedPriceRow[] = [];
  const errors: string[] = [];
  text.split(/\r?\n/).forEach((raw, index) => {
    const line = raw.trim();
    if (!line) return;
    const cells = line.split(/[,\t，]/).map((cell) => cell.trim());
    const [name, price, unit = '颗', note] = cells;
    if (!name) { errors.push(`第 ${index + 1} 行：缺少产品名称`); return; }
    if (/产品|项目|名称/.test(name) && /单价|价格/.test(cells[1] ?? '')) return; // 表头
    const amountFen = parseAmountToFen(price ?? '');
    if (amountFen === null) { errors.push(`第 ${index + 1} 行：单价「${price ?? ''}」不是有效金额`); return; }
    rows.push({ itemName: name, unitPriceFen: amountFen, unit: unit || '颗', note: note || undefined });
  });
  return { rows, errors };
}

function optional(value?: string) {
  const trimmed = value?.trim();
  return trimmed || undefined;
}

export async function saveLabFactoryPrice(input: LabPriceInput, actorId: string): Promise<LabFactoryPrice> {
  await requireActor(actorId);
  const itemName = input.itemName.trim();
  if (!itemName) throw new BusinessError('LAB_PRICE_NAME_REQUIRED', '请填写产品名称。');
  if (!Number.isSafeInteger(input.unitPriceFen) || input.unitPriceFen <= 0) {
    throw new BusinessError('LAB_PRICE_AMOUNT_INVALID', '单价需为大于 0、最多两位小数的金额。');
  }
  if (!input.factoryId) throw new BusinessError('LAB_PRICE_FACTORY_REQUIRED', '请选择加工厂。');
  const duplicated = await db.labFactoryPrices
    .filter((price) => price.factoryId === input.factoryId && price.itemName === itemName && price.id !== input.id)
    .first();
  if (duplicated) throw new BusinessError('LAB_PRICE_DUPLICATED', `该加工厂已存在产品「${itemName}」，请直接编辑。`);
  const before = input.id ? await db.labFactoryPrices.get(input.id) : undefined;
  if (input.id && !before) throw new BusinessError('LAB_PRICE_NOT_FOUND', '价目不存在，可能已被删除。');
  const requestedProjectId = input.projectId === undefined ? before?.projectId : input.projectId || undefined;
  const matchedProject = matchLabProject(createProjectMatcher(await db.labProjects.toArray()), itemName);
  const projectId = requestedProjectId || matchedProject?.id
    || (await ensureLabProjectsForNames([itemName], actorId)).get(itemName)?.id;

  return db.transaction('rw', [db.labFactoryPrices, db.outbox, db.auditEvents], async () => {
    const timestamp = nowIso();
    const fields = {
      factoryId: input.factoryId,
      projectId: projectId || before?.projectId,
      itemName,
      unitPriceFen: input.unitPriceFen,
      unit: input.unit?.trim() || '颗',
      note: optional(input.note),
      active: input.active,
    };
    const saved: LabFactoryPrice = before
      ? { ...before, ...fields, updatedAt: timestamp, syncVersion: before.syncVersion + 1 }
      : { ...baseFields(), ...fields };
    await db.labFactoryPrices.put(saved);
    await queueUpsert('LabFactoryPrice', saved);
    await recordAudit({
      actorId,
      action: before ? 'UPDATE' : 'CREATE',
      entityType: 'LabFactoryPrice',
      entityId: saved.id,
      summary: `${before ? '编辑' : '新增'}加工厂价目「${saved.itemName}」${(saved.unitPriceFen / 100).toFixed(2)} 元/${saved.unit}`,
      before,
      after: saved,
    });
    return saved;
  });
}

export async function deleteLabFactoryPrice(id: string, actorId: string): Promise<void> {
  await requireActor(actorId);
  await db.transaction('rw', [db.labFactoryPrices, db.outbox, db.auditEvents], async () => {
    const before = await db.labFactoryPrices.get(id);
    if (!before) throw new BusinessError('LAB_PRICE_NOT_FOUND', '价目不存在，可能已被删除。');
    await db.labFactoryPrices.delete(id);
    await db.outbox.add({
      ...baseFields(),
      entityType: 'LabFactoryPrice',
      entityId: id,
      operation: 'DELETE',
      payload: before,
      attemptCount: 0,
      status: 'PENDING',
    });
    await recordAudit({
      actorId, action: 'DELETE', entityType: 'LabFactoryPrice', entityId: id,
      summary: `删除加工厂价目「${before.itemName}」`, before, after: undefined,
    });
  });
}

/** 批量导入价目：同名产品更新单价，其余新增。 */
export async function importLabFactoryPrices(
  factoryId: string,
  rows: ParsedPriceRow[],
  actorId: string,
  options: { source?: string } = {},
): Promise<{ created: number; updated: number; projectsCreated: number }> {
  await requireActor(actorId);
  if (!rows.length) throw new BusinessError('LAB_PRICE_IMPORT_EMPTY', '没有可导入的价格行。');
  const names = new Set<string>();
  for (const [index, row] of rows.entries()) {
    const itemName = row.itemName.trim();
    if (!itemName) throw new BusinessError('LAB_PRICE_IMPORT_NAME', `第 ${index + 1} 行缺少产品名称，整批未导入。`);
    if (!Number.isSafeInteger(row.unitPriceFen) || row.unitPriceFen <= 0) {
      throw new BusinessError('LAB_PRICE_IMPORT_AMOUNT', `第 ${index + 1} 行「${itemName}」单价无效，整批未导入。`);
    }
    if (names.has(itemName)) throw new BusinessError('LAB_PRICE_IMPORT_DUPLICATE', `本批存在重复产品「${itemName}」，请合并后重新导入。`);
    names.add(itemName);
  }
  return db.transaction('rw', [db.labFactoryPrices, db.labProjects, db.outbox, db.auditEvents], async () => {
    const projectsBefore = await db.labProjects.count();
    const initialMatcher = createProjectMatcher(await db.labProjects.toArray());
    const unresolvedNames = rows
      .filter((row) => !row.projectId && !matchLabProject(initialMatcher, row.itemName))
      .map((row) => row.itemName);
    const projectMatches = await ensureLabProjectsForNames(unresolvedNames, actorId, { source: 'PRICE_IMPORT', actorVerified: true });
    const projectsCreated = (await db.labProjects.count()) - projectsBefore;
    const matcher = createProjectMatcher(await db.labProjects.toArray());
    const resolvedRows = rows.map((row) => ({
      ...row,
      projectId: row.projectId || matchLabProject(matcher, row.itemName)?.id || projectMatches.get(row.itemName.trim())?.id,
    }));
    const timestamp = nowIso();
    const existing = await db.labFactoryPrices.where('factoryId').equals(factoryId).toArray();
    const map = new Map(existing.map((price) => [price.itemName, price]));
    let created = 0;
    let updated = 0;
    for (const row of resolvedRows) {
      const before = map.get(row.itemName);
      const saved: LabFactoryPrice = before
        ? { ...before, projectId: row.projectId ?? before.projectId, unitPriceFen: row.unitPriceFen, unit: row.unit, note: row.note ?? before.note, updatedAt: timestamp, syncVersion: before.syncVersion + 1 }
        : { ...baseFields(), factoryId, projectId: row.projectId, itemName: row.itemName, unitPriceFen: row.unitPriceFen, unit: row.unit, note: row.note, active: true };
      await db.labFactoryPrices.put(saved);
      await queueUpsert('LabFactoryPrice', saved);
      if (before) updated += 1; else created += 1;
    }
    await recordAudit({
      actorId, action: 'CREATE', entityType: 'LabFactoryPrice', entityId: factoryId,
      summary: `批量导入加工厂价目：新增 ${created} 条、更新 ${updated} 条${options.source ? `（${options.source.slice(0, 160)}）` : ''}`,
      metadata: { source: options.source?.slice(0, 160) },
      before: undefined, after: undefined,
    });
    return { created, updated, projectsCreated };
  });
}
