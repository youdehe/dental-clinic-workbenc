import { db } from '@/data/db';
import type { InventoryCategory, MaterialCatalogItem } from '@/domain/types';
import { nowIso } from './id';
import { recordAudit } from './audit';
import { baseFields, BusinessError, queueUpsert, requireActor, requirePermission } from './repository';
import { parseAmountToFen } from './financeService';
import { DEFAULT_MATERIAL_CATALOG } from '@/domain/materialCatalogSeed';

export const MATERIAL_CATEGORIES: Array<{ value: InventoryCategory; label: string }> = [
  { value: 'CONSUMABLE', label: '一次性耗材' },
  { value: 'MATERIAL', label: '口腔材料' },
  { value: 'MEDICINE', label: '药品' },
  { value: 'INSTRUMENT', label: '器械 / 工具' },
  { value: 'OFFICE', label: '办公用品' },
  { value: 'OTHER', label: '其他' },
];

const CATEGORY_ALIASES: Record<string, InventoryCategory> = {
  一次性耗材: 'CONSUMABLE', 耗材: 'CONSUMABLE', consumable: 'CONSUMABLE',
  口腔材料: 'MATERIAL', 材料: 'MATERIAL', material: 'MATERIAL',
  药品: 'MEDICINE', 药物: 'MEDICINE', medicine: 'MEDICINE',
  器械: 'INSTRUMENT', 器材: 'INSTRUMENT', 器械工具: 'INSTRUMENT', 工具: 'INSTRUMENT', instrument: 'INSTRUMENT',
  办公用品: 'OFFICE', 办公: 'OFFICE', office: 'OFFICE',
  其他: 'OTHER', other: 'OTHER',
};

/** 分类别名匹配前统一去掉空格与斜杠，兼容「器械 / 工具」这类写法。 */
const normalizeCategory = (value: string) => value.replace(/[\s/／\\]/g, '').toLowerCase();

export interface MaterialInput {
  id?: string;
  name: string;
  barcode?: string;
  category: InventoryCategory;
  specification?: string;
  unit: string;
  brand?: string;
  manufacturer?: string;
  approvalNo?: string;
  imageUrl?: string;
  sourcePlatform?: string;
  sourceUrl?: string;
  supplier?: string;
  referencePriceFen?: number;
  note?: string;
  active: boolean;
}

export interface ParsedMaterialRow {
  name: string;
  category: InventoryCategory;
  specification?: string;
  unit: string;
  referencePriceFen?: number;
}

const optional = (value?: string) => value?.trim() || undefined;

/** 解析粘贴导入：每行「名称,分类,规格,单位,参考价」，分类可省略并按材料处理。 */
export function parseMaterialImport(text: string): { rows: ParsedMaterialRow[]; errors: string[] } {
  const rows: ParsedMaterialRow[] = [];
  const errors: string[] = [];
  text.split(/\r?\n/).forEach((raw, index) => {
    const line = raw.trim();
    if (!line) return;
    const cells = line.split(/[,\t，]/).map((cell) => cell.trim());
    const name = cells[0];
    if (!name) { errors.push(`第 ${index + 1} 行：缺少名称`); return; }
    if (/名称/.test(name) && /分类|规格|单位/.test(line)) return; // 表头
    let cursor = 1;
    let category: InventoryCategory = 'MATERIAL';
    const alias = CATEGORY_ALIASES[normalizeCategory(cells[1] ?? '')];
    if (alias) { category = alias; cursor = 2; }
    const specification = optional(cells[cursor]);
    const unit = cells[cursor + 1]?.trim() || '个';
    const priceText = cells[cursor + 2]?.trim();
    const referencePriceFen = priceText ? parseAmountToFen(priceText) ?? undefined : undefined;
    if (priceText && referencePriceFen === undefined) errors.push(`第 ${index + 1} 行：参考价「${priceText}」不是有效金额，已忽略`);
    rows.push({ name, category, specification, unit, referencePriceFen });
  });
  return { rows, errors };
}

export async function saveMaterial(input: MaterialInput, actorId: string): Promise<MaterialCatalogItem> {
  await requirePermission(actorId, 'action.materialManage', '当前员工无权新增或编辑库房材料目录。');
  const name = input.name.trim();
  if (!name) throw new BusinessError('MATERIAL_NAME_REQUIRED', '请填写材料 / 器材名称。');
  if (!input.unit.trim()) throw new BusinessError('MATERIAL_UNIT_REQUIRED', '请填写单位，如：支、盒、个。');
  const duplicated = await db.materialCatalog.filter((item) => item.name === name
    && item.category === input.category
    && (item.specification ?? '') === (input.specification?.trim() ?? '')
    && item.id !== input.id).first();
  if (duplicated) throw new BusinessError('MATERIAL_DUPLICATED', `目录中已有「${name}」，可直接编辑该条目。`);

  return db.transaction('rw', [db.materialCatalog, db.outbox, db.auditEvents], async () => {
    const timestamp = nowIso();
    const before = input.id ? await db.materialCatalog.get(input.id) : undefined;
    if (input.id && !before) throw new BusinessError('MATERIAL_NOT_FOUND', '材料不存在，可能已被删除。');
    const fields = {
      name,
      barcode: optional(input.barcode),
      category: input.category,
      specification: optional(input.specification),
      unit: input.unit.trim(),
      brand: optional(input.brand),
      manufacturer: optional(input.manufacturer),
      approvalNo: optional(input.approvalNo),
      imageUrl: optional(input.imageUrl),
      sourcePlatform: optional(input.sourcePlatform),
      sourceUrl: optional(input.sourceUrl),
      supplier: optional(input.supplier),
      referencePriceFen: input.referencePriceFen,
      note: optional(input.note),
      active: input.active,
    };
    const saved: MaterialCatalogItem = before
      ? { ...before, ...fields, updatedAt: timestamp, syncVersion: before.syncVersion + 1 }
      : { ...baseFields(), ...fields };
    await db.materialCatalog.put(saved);
    await queueUpsert('MaterialCatalogItem', saved);
    await recordAudit({
      actorId,
      action: before ? 'UPDATE' : 'CREATE',
      entityType: 'MaterialCatalogItem',
      entityId: saved.id,
      summary: `${before ? '编辑' : '新增'}库房材料「${saved.name}」`,
      before,
      after: saved,
    });
    return saved;
  });
}

export async function deleteMaterial(id: string, actorId: string): Promise<void> {
  await requirePermission(actorId, 'action.materialManage', '当前员工无权删除库房材料目录。');
  await db.transaction('rw', [db.materialCatalog, db.outbox, db.auditEvents], async () => {
    const before = await db.materialCatalog.get(id);
    if (!before) throw new BusinessError('MATERIAL_NOT_FOUND', '材料不存在，可能已被删除。');
    if (before.syncedItemId) throw new BusinessError('MATERIAL_SYNCED', '该条目已同步到物资档案，请改为停用，避免库房记录失去来源。');
    await db.materialCatalog.delete(id);
    await db.outbox.add({
      ...baseFields(), entityType: 'MaterialCatalogItem', entityId: id,
      operation: 'DELETE', payload: before, attemptCount: 0, status: 'PENDING',
    });
    await recordAudit({
      actorId, action: 'DELETE', entityType: 'MaterialCatalogItem', entityId: id,
      summary: `删除库房材料「${before.name}」`, before, after: undefined,
    });
  });
}

/** 批量导入：同分类 + 名称 + 规格视为同一条目，更新规格与参考价。 */
export async function importMaterials(rows: ParsedMaterialRow[], actorId: string): Promise<{ created: number; updated: number }> {
  await requirePermission(actorId, 'action.materialManage', '当前员工无权批量导入库房材料目录。');
  if (!rows.length) throw new BusinessError('MATERIAL_IMPORT_EMPTY', '没有可导入的材料行。');
  return db.transaction('rw', [db.materialCatalog, db.outbox, db.auditEvents], async () => {
    const existing = await db.materialCatalog.toArray();
    const map = new Map(existing.map((item) => [`${item.category}|${item.name}|${item.specification ?? ''}`, item]));
    const timestamp = nowIso();
    let created = 0;
    let updated = 0;
    for (const row of rows) {
      const key = `${row.category}|${row.name}|${row.specification ?? ''}`;
      const before = map.get(key);
      const saved: MaterialCatalogItem = before
        ? { ...before, specification: row.specification, unit: row.unit, referencePriceFen: row.referencePriceFen ?? before.referencePriceFen, updatedAt: timestamp, syncVersion: before.syncVersion + 1 }
        : { ...baseFields(), name: row.name, category: row.category, specification: row.specification, unit: row.unit, referencePriceFen: row.referencePriceFen, active: true };
      await db.materialCatalog.put(saved);
      await queueUpsert('MaterialCatalogItem', saved);
      if (before) updated += 1; else created += 1;
    }
    await recordAudit({
      actorId, action: 'CREATE', entityType: 'MaterialCatalogItem', entityId: 'import',
      summary: `批量导入库房材料：新增 ${created} 条、更新 ${updated} 条`,
    });
    return { created, updated };
  });
}

/** 补充默认目录：只新增缺失条目，不覆盖门诊已修改的名称、规格、价格等字段。 */
export async function restoreDefaultMaterials(actorId: string): Promise<{ created: number; skipped: number }> {
  await requirePermission(actorId, 'action.materialManage', '当前员工无权补充默认库房材料目录。');
  return db.transaction('rw', [db.materialCatalog, db.outbox, db.auditEvents], async () => {
    const existing = await db.materialCatalog.toArray();
    const keys = new Set(existing.map((item) => `${item.category}|${item.name}|${item.specification ?? ''}`));
    let created = 0;
    for (const item of DEFAULT_MATERIAL_CATALOG) {
      const key = `${item.category}|${item.name}|${item.specification ?? ''}`;
      if (keys.has(key)) continue;
      const saved: MaterialCatalogItem = { ...baseFields(), ...item, isDefault: true, active: true };
      await db.materialCatalog.put(saved);
      await queueUpsert('MaterialCatalogItem', saved);
      keys.add(key);
      created += 1;
    }
    const skipped = DEFAULT_MATERIAL_CATALOG.length - created;
    if (created) {
      await recordAudit({
        actorId, action: 'CREATE', entityType: 'MaterialCatalogItem', entityId: 'default-catalog',
        summary: `补充默认库房材料目录：新增 ${created} 条，已存在 ${skipped} 条`,
      });
    }
    return { created, skipped };
  });
}

/** 把目录条目同步为物资档案（同名同规格已存在时只关联，不重复建档）。 */
export async function syncMaterialToInventory(id: string, actorId: string): Promise<{ itemId: string; created: boolean }> {
  await requirePermission(actorId, 'action.materialSync', '当前员工没有将材料目录同步为库房物资档案的权限。');
  return db.transaction('rw', [db.materialCatalog, db.inventoryItems, db.outbox, db.auditEvents], async () => {
    const material = await db.materialCatalog.get(id);
    if (!material) throw new BusinessError('MATERIAL_NOT_FOUND', '材料不存在，可能已被删除。');
    if (material.syncedItemId) return { itemId: material.syncedItemId, created: false };
    const existing = await db.inventoryItems.filter((item) => item.name === material.name
      && (item.specification ?? '') === (material.specification ?? '')).first();
    const timestamp = nowIso();
    if (existing) {
      const linked: MaterialCatalogItem = { ...material, syncedItemId: existing.id, updatedAt: timestamp, syncVersion: material.syncVersion + 1 };
      await db.materialCatalog.put(linked);
      await queueUpsert('MaterialCatalogItem', linked);
      return { itemId: existing.id, created: false };
    }
    const itemId = `item-${Date.now().toString(36)}`;
    const item = {
      ...baseFields(),
      id: itemId,
      sku: `LC-${String(Date.now()).slice(-6)}`,
      barcode: material.barcode,
      name: material.name,
      category: material.category,
      specification: material.specification,
      brand: material.brand,
      unit: material.unit,
      stock: 0,
      lowStockThreshold: 0,
      trackBatch: material.category === 'MEDICINE',
      manufacturer: material.manufacturer ?? material.brand,
      approvalNo: material.approvalNo,
      supplier: material.supplier,
      note: material.note,
      active: true,
    };
    await db.inventoryItems.put(item);
    await queueUpsert('InventoryItem', item);
    const linked: MaterialCatalogItem = { ...material, syncedItemId: itemId, updatedAt: timestamp, syncVersion: material.syncVersion + 1 };
    await db.materialCatalog.put(linked);
    await queueUpsert('MaterialCatalogItem', linked);
    await recordAudit({
      actorId, action: 'CREATE', entityType: 'InventoryItem', entityId: itemId,
      summary: `从材料目录同步物资档案「${material.name}」`,
    });
    return { itemId, created: true };
  });
}
