import { db, TENANT_ID, CLINIC_ID } from './db';
import { createId, nowIso } from '@/services/id';
import { loadDemoDataset } from './demoData';
import type {
  ChargeCategory, ChargeMethod, ChargePackage, MaterialCatalogItem, RecordTemplate, RecordTemplateType, TreatmentItem, User,
} from '@/domain/types';
import {
  DEFAULT_CHARGE_METHODS, DEFAULT_CHARGE_PACKAGES, DEFAULT_TREATMENT_ITEMS, TREATMENT_CATEGORIES,
  TREATMENT_CATEGORY_NAME,
} from '@/domain/treatmentCatalog';
import { DEFAULT_MATERIAL_CATALOG } from '@/domain/materialCatalogSeed';
import { DEFAULT_CONSENT_TEMPLATES, RETIRED_CONSENT_PHRASES } from './defaultConsentTemplates';
import { DEFAULT_LAB_PROJECTS } from '@/domain/labProject';
import { CHARGE_CATALOG_20261214 } from '@/domain/chargeCatalog20261214';
import { CHARGE_PRICE_BOOK, CHARGE_PRICE_BOOK_FILE_HASH, CHARGE_PRICE_BOOK_VERSION, type ChargePriceBookEntry } from '@/domain/chargePriceBook20261214';
import type { ChargeItemKind } from '@/domain/types';
import { suggestChargeKind } from '@/domain/chargeKindRules';
import { ensureLegacyRegionalPrices } from '@/services/technicalPriceRegionService';
import { queueUpsert } from '@/services/repository';

const USERS: Array<Pick<User, 'id' | 'name' | 'role' | 'title' | 'initials' | 'color'>> = [
  { id: 'user-dentist', name: '林医生', role: 'DENTIST', title: '主治医师 · 牙周', initials: '林', color: '#2f6fed' },
  { id: 'user-assistant', name: '周助手', role: 'ASSISTANT', title: '护士 / 资料采集', initials: '周', color: '#13a89e' },
  { id: 'user-front', name: '陈前台', role: 'RECEPTION', title: '前台 / 预约', initials: '陈', color: '#d9822b' },
  { id: 'user-admin', name: '王管理员', role: 'ADMIN', title: '门诊管理员', initials: '王', color: '#6554c0' },
];

export async function ensureSeedData(): Promise<void> {
  if ((await db.users.count()) === 0) {
    const timestamp = nowIso();
    await db.users.bulkAdd(USERS.map((user) => ({
      ...user,
      tenantId: TENANT_ID,
      clinicId: CLINIC_ID,
      createdAt: timestamp,
      updatedAt: timestamp,
      syncVersion: 1,
      active: true,
    })));
  }
  if ((await db.clinics.count()) === 0) {
    const timestamp = nowIso();
    await db.clinics.add({
      id: CLINIC_ID,
      tenantId: TENANT_ID,
      clinicId: CLINIC_ID,
      name: '本门诊',
      code: 'LOCAL-001',
      createdAt: timestamp,
      updatedAt: timestamp,
      syncVersion: 1,
      periodontalThresholds: { attentionPpd: 4, deepPpd: 6, stableChangeMm: 1 },
    });
  }
  // 常见加工项目仅作为可编辑起点；门诊可停用、改名或补充自己的品牌与工艺。
  if ((await db.labProjects.count()) === 0) {
    const timestamp = nowIso();
    await db.labProjects.bulkAdd(DEFAULT_LAB_PROJECTS.map((project, index) => ({
      ...project,
      id: `lab-project-default-${index + 1}`,
      tenantId: TENANT_ID,
      clinicId: CLINIC_ID,
      active: true,
      reviewStatus: 'CONFIRMED' as const,
      source: 'SEED' as const,
      createdAt: timestamp,
      updatedAt: timestamp,
      syncVersion: 1,
    })));
  }
  // 用户提供的同意书 PDF 只进行一次性播种；之后删除或修改均不自动恢复、不覆盖。
  const consentSeedKey = 'consent.defaults.seeded.20261215';
  const consentSeed = await db.meta.get(consentSeedKey);
  if (!consentSeed) {
    const existingConsentKeys = new Set((await db.consentTemplates.toArray()).map((item) => item.defaultKey).filter(Boolean));
    const missingConsents = DEFAULT_CONSENT_TEMPLATES.filter((item) => !existingConsentKeys.has(item.defaultKey));
    const timestamp = nowIso();
    await db.transaction('rw', [db.consentTemplates, db.meta], async () => {
      if (missingConsents.length) {
        await db.consentTemplates.bulkAdd(missingConsents.map(({ sortPage: _sortPage, ...item }) => ({
          ...item,
          id: `consent-default-${item.defaultKey}`,
          tenantId: TENANT_ID,
          clinicId: CLINIC_ID,
          createdAt: timestamp,
          updatedAt: timestamp,
          syncVersion: 1,
        })));
      }
      await db.meta.put({ key: consentSeedKey, value: timestamp });
      // 全新安装直接写入的就是校订版，无需再次升级或生成同步任务。
      if (existingConsentKeys.size === 0) {
        await db.meta.put({ key: 'consent.defaults.corrected.20261216', value: timestamp });
      }
    });
  }
  // 2026-12-16 原图校订：仅升级从未编辑、从未启用的系统原始 OCR 草稿。
  const correctionKey = 'consent.defaults.corrected.20261216';
  if (!(await db.meta.get(correctionKey))) {
    const defaults = new Map(DEFAULT_CONSENT_TEMPLATES.map((item) => [item.defaultKey, item]));
    const existing = await db.consentTemplates.toArray();
    await db.transaction('rw', [db.consentTemplates, db.outbox, db.meta], async () => {
      for (const item of existing) {
        const corrected = item.defaultKey ? defaults.get(item.defaultKey) : undefined;
        if (!corrected || item.syncVersion !== 1 || item.reviewStatus !== 'DRAFT' || item.active) continue;
        const { sortPage: _sortPage, ...values } = corrected;
        const updated = {
          ...item,
          ...values,
          updatedAt: nowIso(),
          syncVersion: item.syncVersion + 1,
        };
        await db.consentTemplates.put(updated);
        await queueUpsert('ConsentTemplate', updated);
      }
      await db.meta.put({ key: correctionKey, value: nowIso() });
    });
  }
  // 2026-12-16 二次校订：上一版把内部编辑说明写进了患者正文，此处一次性清理。
  // 仅刷新仍未复核、未启用且含这些说明的系统草稿；门诊自行改过的文本不含这些说明，保持原样。
  const editorialCleanupKey = 'consent.defaults.editorialCleanup.20261216';
  if (!(await db.meta.get(editorialCleanupKey))) {
    const defaults = new Map(DEFAULT_CONSENT_TEMPLATES.map((item) => [item.defaultKey, item]));
    const existing = await db.consentTemplates.toArray();
    await db.transaction('rw', [db.consentTemplates, db.outbox, db.meta], async () => {
      for (const item of existing) {
        const corrected = item.defaultKey ? defaults.get(item.defaultKey) : undefined;
        if (!corrected || item.reviewStatus !== 'DRAFT' || item.active) continue;
        if (!RETIRED_CONSENT_PHRASES.some((phrase) => item.content.includes(phrase))) continue;
        const { sortPage: _sortPage, ...values } = corrected;
        const updated = {
          ...item,
          ...values,
          updatedAt: nowIso(),
          syncVersion: item.syncVersion + 1,
        };
        await db.consentTemplates.put(updated);
        await queueUpsert('ConsentTemplate', updated);
      }
      await db.meta.put({ key: editorialCleanupKey, value: nowIso() });
    });
  }
  const meta = await db.meta.get('initialized');
  if (!meta) {
    await db.meta.put({ key: 'initialized', value: nowIso() });
  }
  // 首次使用时提供一套可编辑的病历模板，避免病历书写面板空白；门诊可在「病历设置」中修改或停用。
  if ((await db.recordTemplates.count()) === 0) {
    const timestamp = nowIso();
    const templates: Array<Pick<RecordTemplate,
      'name' | 'category' | 'chiefComplaint' | 'oralExam' | 'diagnosis' | 'treatmentPlan' | 'treatment' | 'orders'>> = [
      {
        name: '全口义齿修复-复诊戴牙', category: '修复',
        treatment: '上/下颌全口义齿就位顺利，固位良好，基托密合，无翘动。调改咬合，抛光。',
        orders: '1、初戴义齿会出现异物感，包括恶心、口水增多、发音障碍等，需要耐心练习使用，会逐渐好转。\n2、初戴义齿的1-2周内，不宜吃硬物，建议进食较软、小块，待适应后再逐渐增加食物的硬度和体积，尽量避免用前牙咬合和大范围的侧方咬合运动。\n3、掌握正确的义齿摘取方法，顺正确的方向推义齿就位，避免不必要的折裂。\n4、注意义齿清洁，进食后及时清除食物残渣，入睡前摘下义齿清洁后浸泡于清水中，建议定期使用义齿清洁片。',
      },
      {
        name: '全口义齿修复-复诊试戴蜡型', category: '修复',
        treatment: '试戴蜡型，核对垂直距离、正中关系与咬合，确认义齿外形与颜色。',
        orders: '试戴后如有压痛或咬合不适及时复诊，不要自行修改蜡型。',
      },
      {
        name: '全口义齿修复-复诊记录颌位关系', category: '修复',
        treatment: '记录正中关系与垂直距离，面弓转移上颌位关系。',
        orders: '保持记录蜡堤完整，按期复诊试戴。',
      },
      {
        name: '全口义齿修复-复诊细模', category: '修复',
        treatment: '制取细模，检查边缘伸展与系带避让。',
        orders: '细模取出后如出现压迫点，请及时复诊调改。',
      },
      {
        name: '全口义齿修复-复诊初模', category: '修复',
        treatment: '制取初模，记录颌位关系。',
        orders: '初模用于制作个别托盘，正式取模需再次复诊。',
      },
      {
        name: '全口义齿修复-初诊', category: '初诊',
        chiefComplaint: '缺牙影响咀嚼与美观。',
        oralExam: '牙列缺失，牙槽嵴吸收，黏膜无明显红肿。',
        diagnosis: '牙列缺失。',
        treatmentPlan: '全口义齿修复。',
        orders: '修复前完成必要检查，按约复诊取模。',
      },
      {
        name: '可摘局部义齿修复-复诊戴牙', category: '修复',
        treatment: '局部义齿就位顺利，卡环固位良好，基托密合，调改咬合。',
        orders: '初戴不适需耐心适应，进食后清洁义齿，睡前取下浸泡。',
      },
      {
        name: '可摘局部义齿修复-复诊试支架', category: '修复',
        treatment: '试戴支架，检查卡环固位与基托密合度。',
        orders: '试支架后避免自行调整，按期复诊取模。',
      },
      {
        name: '复诊常规检查', category: '复诊',
        chiefComplaint: '按约复诊。',
        oralExam: '口腔卫生状况一般，牙龈无明显红肿，修复体边缘密合。',
        diagnosis: '定期复查。',
        treatment: '常规检查与口腔卫生指导。',
        orders: '保持口腔卫生，按期复诊。',
      },
    ];
    await db.recordTemplates.bulkAdd(templates.map((item, index) => ({
      ...item,
      id: createId('tpl'),
      tenantId: TENANT_ID,
      clinicId: CLINIC_ID,
      createdAt: timestamp,
      updatedAt: timestamp,
      syncVersion: 1,
      active: true,
      sortOrder: index,
    })) as RecordTemplate[]);
  }
  // 首次启动写入默认收费分类；门诊可在「设置 → 收费项目」中增改，删除后不自动恢复。
  await ensureChargeCategories();
  // 首次启动写入默认收费项目；门诊可在「设置 → 收费项目」中增改停用，删除后不自动恢复。
  if (!(await db.meta.get('treatmentCatalog.default.v1')) && (await db.treatmentItems.count()) === 0) {
    const timestamp = nowIso();
    await db.treatmentItems.bulkAdd(DEFAULT_TREATMENT_ITEMS.map((item, index) => ({
      id: createId('ti'),
      tenantId: TENANT_ID,
      clinicId: CLINIC_ID,
      category: `cc-${item.category}`,
      code: item.code,
      name: item.name,
      price: item.price,
      unit: item.unit,
      active: true,
      sortOrder: index,
      allowItemDiscount: true,
      allowOrderDiscount: true,
      allowMembershipDiscount: true,
      kind: 'SERVICE',
      reviewStatus: 'CLINIC_CUSTOM',
      createdAt: timestamp,
      updatedAt: timestamp,
      syncVersion: 1,
    })) as TreatmentItem[]);
    await db.meta.put({ key: 'treatmentCatalog.default.v1', value: timestamp });
  }
  await ensureChargeCatalog20261214();
  await ensureChargePriceBook20261214();
  await ensureLegacyRegionalPrices();
  await ensureChargeMethods();
  await ensureChargePackages();
  await ensureRecordTemplateTypes();
  await ensureClinicalTemplates();
  await backfillClinicalTemplateFields();
  await ensureSpecialtyTemplates();
  await dedupeSpecialtyTemplates();
  await ensureMaterialCatalog();
}

// 库房材料目录的初始数据来自口腔垂直平台公开商品页；仅首次启动写入，删除后不自动恢复。
const MATERIAL_CATALOG_PACK_KEY = 'materialCatalog.collected.v1';
const MATERIAL_CATALOG_FLAG_KEY = 'materialCatalog.default.flag.v1';

async function ensureMaterialCatalog(): Promise<void> {
  const timestamp = nowIso();
  if (!(await db.meta.get(MATERIAL_CATALOG_PACK_KEY))) {
    if ((await db.materialCatalog.count()) === 0) {
      await db.materialCatalog.bulkAdd(DEFAULT_MATERIAL_CATALOG.map((item) => ({
        ...item,
        id: createId('mat'),
        tenantId: TENANT_ID,
        clinicId: CLINIC_ID,
        createdAt: timestamp,
        updatedAt: timestamp,
        syncVersion: 1,
        active: true,
        isDefault: true,
      })) as MaterialCatalogItem[]);
    }
    await db.meta.put({ key: MATERIAL_CATALOG_PACK_KEY, value: timestamp });
  }
  // 旧版已写入的初始目录补「默认」标记，便于页面区分并支持手动恢复。
  if (!(await db.meta.get(MATERIAL_CATALOG_FLAG_KEY))) {
    const defaultKeys = new Set(DEFAULT_MATERIAL_CATALOG.map((item) => `${item.category}|${item.name}|${item.specification ?? ''}`));
    const items = await db.materialCatalog.toArray();
    const marked = items
      .filter((item) => !item.isDefault && defaultKeys.has(`${item.category}|${item.name}|${item.specification ?? ''}`))
      .map((item) => ({ ...item, isDefault: true }));
    if (marked.length) await db.materialCatalog.bulkPut(marked);
    await db.meta.put({ key: MATERIAL_CATALOG_FLAG_KEY, value: timestamp });
  }
}

/** 收费分类默认清单；固定 id 便于旧版按静态 key 存储的项目直接迁移。 */
async function ensureChargeCategories(): Promise<void> {
  const timestamp = nowIso();
  if (!(await db.meta.get('chargeCategories.default.v1')) && (await db.chargeCategories.count()) === 0) {
    await db.chargeCategories.bulkAdd(TREATMENT_CATEGORIES.map((item, index) => ({
      id: `cc-${item.key}`,
      tenantId: TENANT_ID,
      clinicId: CLINIC_ID,
      name: item.name,
      sortOrder: index,
      createdAt: timestamp,
      updatedAt: timestamp,
      syncVersion: 1,
    })) as ChargeCategory[]);
    await db.meta.put({ key: 'chargeCategories.default.v1', value: timestamp });
  }

  // 旧版本收费项目按静态分类 key 存储，这里统一迁移为分类 id。
  const categories = await db.chargeCategories.toArray();
  if (!categories.length) return;
  const idSet = new Set(categories.map((item) => item.id));
  const legacyMap = new Map(TREATMENT_CATEGORIES.map((item) => [item.key, `cc-${item.key}`]));
  const nameMap = new Map(categories.map((item) => [item.name, item.id]));
  const items = await db.treatmentItems.toArray();
  const migrated = items
    .filter((item) => !idSet.has(item.category))
    .map((item) => ({
      ...item,
      category: legacyMap.get(item.category)
        ?? nameMap.get(TREATMENT_CATEGORY_NAME[item.category] ?? item.category)
        ?? categories[0].id,
      updatedAt: timestamp,
      syncVersion: item.syncVersion + 1,
    }));
  if (migrated.length) await db.treatmentItems.bulkPut(migrated);
}

/** 将 2026-12-14 门诊价目表作为一次性默认目录补齐；不覆盖同名项目的门诊修改。 */
export async function ensureChargeCatalog20261214(): Promise<{ imported: number; preserved: number; categoriesAdded: number }> {
  const metaKey = 'treatmentCatalog.charge20261214.v1';
  const completed = await db.meta.get(metaKey);
  if (completed) return { imported: 0, preserved: CHARGE_CATALOG_20261214.length, categoriesAdded: 0 };

  return db.transaction('rw', [db.chargeCategories, db.treatmentItems, db.meta], async () => {
    const existingMeta = await db.meta.get(metaKey);
    if (existingMeta) return { imported: 0, preserved: CHARGE_CATALOG_20261214.length, categoriesAdded: 0 };
    const timestamp = nowIso();
    const categories = await db.chargeCategories.toArray();
    const categoryIds = new Map(TREATMENT_CATEGORIES.map((def) => [def.key, `cc-${def.key}`]));
    let categoriesAdded = 0;
    let categorySort = categories.reduce((max, item) => Math.max(max, item.sortOrder), -1);

    for (const def of TREATMENT_CATEGORIES) {
      const existing = categories.find((item) => item.name === def.name)
        ?? categories.find((item) => item.id === `cc-${def.key}`);
      if (existing) {
        categoryIds.set(def.key, existing.id);
        continue;
      }
      const category: ChargeCategory = {
        id: createId('cc'),
        tenantId: TENANT_ID,
        clinicId: CLINIC_ID,
        name: def.name,
        sortOrder: ++categorySort,
        createdAt: timestamp,
        updatedAt: timestamp,
        syncVersion: 1,
      };
      await db.chargeCategories.add(category);
      categories.push(category);
      categoryIds.set(def.key, category.id);
      categoriesAdded += 1;
    }

    const existingItems = await db.treatmentItems.toArray();
    const consumed = new Set<string>();
    const groups = new Map<string, typeof CHARGE_CATALOG_20261214>();
    for (const item of CHARGE_CATALOG_20261214) {
      const categoryId = categoryIds.get(item.category);
      if (!categoryId) throw new Error(`收费分类未初始化：${item.category}`);
      const key = `${categoryId}\u0000${item.name.replace(/\s+/g, '').toLowerCase()}`;
      const group = groups.get(key) ?? [];
      group.push(item);
      groups.set(key, group);
    }

    let imported = 0;
    let preserved = 0;
    let sortOrder = existingItems.reduce((max, item) => Math.max(max, item.sortOrder), -1) + 1;
    for (const [identity, defs] of groups) {
      const categoryId = identity.split('\u0000')[0];
      const candidates = existingItems.filter((item) => item.category === categoryId
        && item.name.replace(/\s+/g, '').toLowerCase() === defs[0].name.replace(/\s+/g, '').toLowerCase()
        && !consumed.has(item.id));
      for (const def of defs) {
        const matched = candidates.find((item) => item.code.trim().toLowerCase() === def.code.toLowerCase()
          && !consumed.has(item.id)) ?? candidates[0];
        if (matched) {
          consumed.add(matched.id);
          preserved += 1;
          // 仅校正最初四条占位项目的正式编码和单位；门诊改过编码后不再覆盖。
          if (def.sourceRow && def.sourceRow <= 5 && /^EX00[1-4]$/i.test(matched.code.trim())) {
            await db.treatmentItems.update(matched.id, {
              code: def.code,
              unit: def.unit,
              updatedAt: timestamp,
              syncVersion: matched.syncVersion + 1,
            });
          }
          continue;
        }
        await db.treatmentItems.add({
          ...baseCatalogFields(timestamp),
          id: createId('ti'),
          category: categoryId,
          code: def.code,
          name: def.name,
          price: def.price,
          unit: def.unit,
          active: true,
          sortOrder: sortOrder++,
          allowItemDiscount: true,
          allowOrderDiscount: true,
        } as TreatmentItem);
        imported += 1;
      }
    }
    await db.meta.put({ key: metaKey, value: JSON.stringify({ at: timestamp, imported, preserved, categoriesAdded }) });
    return { imported, preserved, categoriesAdded };
  });
}

export interface ChargePriceBookImportSummary {
  imported: number;
  preserved: number;
  categoriesAdded: number;
  pendingPrice: number;
  needsReview: number;
  at?: string;
}

const PRICE_BOOK_META_KEY = `treatmentCatalog.${CHARGE_PRICE_BOOK_VERSION}`;
const PRICE_BOOK_BASELINE_KEY = 'treatmentCatalog.charge20261214.v2.baseline';
const PRICE_BOOK_DELETED_KEY = 'treatmentCatalog.charge20261214.deletedRows';

export async function getDeletedPriceBookRows(): Promise<number[]> {
  const meta = await db.meta.get(PRICE_BOOK_DELETED_KEY);
  if (!meta) return [];
  try {
    const rows = JSON.parse(meta.value);
    return Array.isArray(rows) ? rows.filter((row): row is number => Number.isInteger(row)) : [];
  } catch {
    return [];
  }
}

export async function markPriceBookRowDeleted(sourceRow: number): Promise<void> {
  const rows = new Set(await getDeletedPriceBookRows());
  rows.add(sourceRow);
  await db.meta.put({ key: PRICE_BOOK_DELETED_KEY, value: JSON.stringify([...rows]) });
}

function normalizeCatalogCode(code: string): string {
  const value = code.trim().toUpperCase();
  return /^\d+$/.test(value) ? value.replace(/^0+/, '') || '0' : value;
}

function normalizeCatalogName(name: string): string {
  return name.replace(/\s+/g, '').trim();
}

function officialItemFields(entry: ChargePriceBookEntry): Partial<TreatmentItem> {
  return {
    priceBookVersion: CHARGE_PRICE_BOOK_VERSION,
    sourceFileHash: CHARGE_PRICE_BOOK_FILE_HASH,
    sourceRow: entry.sourceRow,
    continuedRows: entry.continuedRows,
    sourceSection: entry.section,
    sourceRawName: entry.rawName,
    officialCode: entry.code,
    sourcePriceText: entry.priceText,
    level1PriceFen: entry.level1Fen,
    level2PriceFen: entry.level2Fen,
    level3PriceFen: entry.level3Fen,
    serviceOutput: entry.serviceOutput,
    priceComposition: entry.priceComposition,
    addonText: entry.addonText,
    extensionText: entry.extensionText,
    pricingNote: entry.pricingNote,
    exclusions: entry.exclusions,
    pricingRole: entry.role,
    parentSourceRow: entry.parentSourceRow,
  };
}

/**
 * 新物价表作为参考档案和缺失项目来源：
 * 新建取一级价；已有项目只补来源资料，不覆盖现价、停用状态或门诊编码。
 */
export async function ensureChargePriceBook20261214(): Promise<ChargePriceBookImportSummary> {
  await ensureChargeCategories();
  const completed = await db.meta.get(PRICE_BOOK_META_KEY);
  if (completed) {
    try { return JSON.parse(completed.value) as ChargePriceBookImportSummary; } catch { /* 重新执行修复摘要 */ }
  }

  return db.transaction('rw', [db.chargeCategories, db.treatmentItems, db.meta], async () => {
    const existingSummary = await db.meta.get(PRICE_BOOK_META_KEY);
    if (existingSummary) {
      try { return JSON.parse(existingSummary.value) as ChargePriceBookImportSummary; } catch { /* 继续修复 */ }
    }
    const timestamp = nowIso();
    const categories = await db.chargeCategories.toArray();
    const categoryIds = new Map<string, string>();
    let categoriesAdded = 0;
    for (const def of TREATMENT_CATEGORIES) {
      const matched = categories.find((item) => item.id === `cc-${def.key}` || item.name === def.name);
      if (matched) categoryIds.set(def.key, matched.id);
    }
    // 正常启动已补齐分类；直接调用本函数的测试或异常库在这里补建缺失分类。
    let categorySort = categories.reduce((max, item) => Math.max(max, item.sortOrder), -1);
    for (const def of TREATMENT_CATEGORIES) {
      if (categoryIds.has(def.key)) continue;
      const category: ChargeCategory = {
        id: createId('cc'), tenantId: TENANT_ID, clinicId: CLINIC_ID, name: def.name,
        sortOrder: ++categorySort, createdAt: timestamp, updatedAt: timestamp, syncVersion: 1,
      };
      await db.chargeCategories.add(category);
      categoryIds.set(def.key, category.id);
      categories.push(category);
      categoriesAdded += 1;
    }

    const allItems = await db.treatmentItems.toArray();
    let baselineIds: string[];
    const baselineMeta = await db.meta.get(PRICE_BOOK_BASELINE_KEY);
    if (baselineMeta) {
      try { baselineIds = JSON.parse(baselineMeta.value) as string[]; } catch { baselineIds = allItems.map((item) => item.id); }
    } else {
      baselineIds = allItems.filter((item) => !item.priceBookVersion).map((item) => item.id);
      await db.meta.put({ key: PRICE_BOOK_BASELINE_KEY, value: JSON.stringify(baselineIds) });
    }
    const baseline = new Set(baselineIds);
    const deletedRows = new Set(await getDeletedPriceBookRows());
    const consumed = new Set<string>();
    let sortOrder = allItems.reduce((max, item) => Math.max(max, item.sortOrder), -1) + 1;
    let imported = 0;
    let preserved = 0;

    for (const entry of CHARGE_PRICE_BOOK) {
      if (deletedRows.has(entry.sourceRow)) continue;
      const categoryId = categoryIds.get(entry.suggestedCategory)!;
      const codeKey = normalizeCatalogCode(entry.code);
      const nameKey = normalizeCatalogName(entry.name);
      const sourceMatched = allItems.find((item) => item.priceBookVersion
        && (item.sourceFileHash === CHARGE_PRICE_BOOK_FILE_HASH
          || (!item.sourceFileHash && item.priceBookVersion.startsWith('2026-12-14-')))
        && item.sourceRow === entry.sourceRow && !consumed.has(item.id));
      const candidates = allItems.filter((item) => !consumed.has(item.id)
        // 已有明确来源行的记录只能由该行接管，不能被同名父项或其他行兜底消费。
        && !(item.priceBookVersion && item.sourceRow !== undefined && item.sourceRow !== entry.sourceRow));
      const matched = sourceMatched
        ?? candidates.find((item) => normalizeCatalogName(item.name) === nameKey
          && normalizeCatalogCode(item.code) === codeKey)
        ?? candidates.find((item) => item.category === categoryId
          && normalizeCatalogName(item.name) === nameKey);

      if (matched) {
        consumed.add(matched.id);
        preserved += 1;
        const fields = officialItemFields(entry);
        const next: TreatmentItem = {
          ...matched,
          ...fields,
          name: [207, 216, 237, 260].includes(entry.sourceRow)
            && (matched.name === entry.rawName?.replace(/\s+/g, '').replace(/-儿童（加收）$/, '')
              || (entry.sourceRow === 207 || entry.sourceRow === 216) && matched.name.endsWith('-儿童（加'))
            && entry.name.endsWith('（加收）') ? entry.name : matched.name,
          code: matched.code,
          unit: matched.unit,
          price: matched.price,
          active: matched.active,
          kind: matched.kind ?? 'SERVICE',
          reviewStatus: matched.reviewStatus === 'PRICE_PENDING' && matched.price > 0 && entry.level1Fen !== undefined
            ? 'OFFICIAL'
            : (matched.reviewStatus === 'NEEDS_REVIEW' || !matched.reviewStatus ? 'OFFICIAL' : matched.reviewStatus),
          allowMembershipDiscount: matched.allowMembershipDiscount ?? true,
          updatedAt: timestamp,
          syncVersion: matched.syncVersion + 1,
        };
        // 首次匹配的旧价仅作参考；已导入且通过编辑完成定价的项目，重跑不得重新锁定。
        if (entry.level1Fen === undefined && (!matched.priceBookVersion || matched.reviewStatus === 'PRICE_PENDING')) {
          next.reviewStatus = 'PRICE_PENDING';
        }
        await db.treatmentItems.put(next);
        continue;
      }

      const hasPrice = entry.level1Fen !== undefined;
      const item: TreatmentItem = {
        ...baseCatalogFields(timestamp),
        id: createId('ti'),
        category: categoryId,
        code: entry.code,
        name: entry.name,
        price: hasPrice ? entry.level1Fen! / 100 : 0,
        unit: entry.unit || '次',
        active: true,
        sortOrder: sortOrder++,
        allowItemDiscount: true,
        allowOrderDiscount: true,
        allowMembershipDiscount: true,
        kind: 'SERVICE',
        reviewStatus: hasPrice ? 'OFFICIAL' : 'PRICE_PENDING',
        ...officialItemFields(entry),
      };
      await db.treatmentItems.add(item);
      allItems.push(item);
      consumed.add(item.id);
      imported += 1;
    }

    let needsReview = 0;
    for (const item of allItems) {
      if (!baseline.has(item.id) || item.priceBookVersion || consumed.has(item.id)) continue;
      if (item.reviewStatus === 'OFFICIAL' || item.catalogReviewedAt || item.kindConfirmedBy) continue;
      if ((item.kind ?? 'UNCONFIRMED') !== 'UNCONFIRMED') continue;
      if (item.reviewStatus === 'NEEDS_REVIEW') continue;
      needsReview += 1;
      const kind: ChargeItemKind = item.kind === 'MEMBERSHIP' || item.category === categoryIds.get('member')
        ? 'MEMBERSHIP'
        : item.kind === 'OTHER' ? 'OTHER' : 'UNCONFIRMED';
      const categoryName = categories.find((category) => category.id === item.category)?.name;
      const canSuggest = (item.kind ?? 'UNCONFIRMED') === 'UNCONFIRMED'
        && item.kindConfirmedBy !== 'CLINIC_MANUAL' && !item.catalogReviewedAt;
      const suggestion = kind === 'UNCONFIRMED' && canSuggest ? suggestChargeKind(item, categoryName) : undefined;
      await db.treatmentItems.update(item.id, {
        kind: suggestion?.kind ?? kind,
        reviewStatus: 'NEEDS_REVIEW',
        allowMembershipDiscount: item.allowMembershipDiscount ?? true,
        ...(suggestion ? {
          kindConfirmedBy: 'SYSTEM_RULE',
          kindConfirmedAt: timestamp,
          kindConfirmedByUserId: undefined,
          kindRuleVersion: suggestion.ruleVersion,
          kindRuleReason: suggestion.reason,
        } : {}),
        updatedAt: timestamp,
        syncVersion: item.syncVersion + 1,
      });
    }

    const pendingPrice = await db.treatmentItems.filter((item) => item.reviewStatus === 'PRICE_PENDING').count();
    const summary: ChargePriceBookImportSummary = {
      imported, preserved, categoriesAdded, pendingPrice, needsReview, at: timestamp,
    };
    await db.meta.put({ key: PRICE_BOOK_META_KEY, value: JSON.stringify(summary) });
    return summary;
  });
}

function baseCatalogFields(timestamp: string) {
  return {
    tenantId: TENANT_ID,
    clinicId: CLINIC_ID,
    createdAt: timestamp,
    updatedAt: timestamp,
    deletedAt: null,
    syncVersion: 1,
  };
}

async function ensureChargeMethods(): Promise<void> {
  const timestamp = nowIso();
  if (!(await db.meta.get('chargeMethods.default.v1')) && (await db.chargeMethods.count()) === 0) {
    await db.chargeMethods.bulkAdd(DEFAULT_CHARGE_METHODS.map((name, index) => ({
      id: createId('cm'),
      tenantId: TENANT_ID,
      clinicId: CLINIC_ID,
      name,
      sortOrder: index,
      createdAt: timestamp,
      updatedAt: timestamp,
      syncVersion: 1,
    })) as ChargeMethod[]);
    await db.meta.put({ key: 'chargeMethods.default.v1', value: timestamp });
  }
  // 页面重载可能中断上一次初始化，按名称去重避免同一收费方式重复出现。
  const methods = await db.chargeMethods.orderBy('sortOrder').toArray();
  const seen = new Set<string>();
  const duplicated = methods.filter((item) => {
    if (seen.has(item.name)) return true;
    seen.add(item.name);
    return false;
  });
  if (duplicated.length) await db.chargeMethods.bulkDelete(duplicated.map((item) => item.id));
}

export async function ensureChargePackages(): Promise<void> {
  const timestamp = nowIso();
  const items = await db.treatmentItems.toArray();
  if (!(await db.meta.get('chargePackages.default.v1')) && (await db.chargePackages.count()) === 0) {
    const packages = DEFAULT_CHARGE_PACKAGES
      .map((pack, index) => {
        const lines = pack.itemNames
          .map((name) => items.find((item) => item.name.replace(/\s+/g, '') === name.replace(/\s+/g, '')))
          .filter((item): item is TreatmentItem => !!item)
          .map((item) => ({ itemId: item.id, quantity: 1 }));
        if (!lines.length) return null;
        return {
          id: createId('cp'),
          tenantId: TENANT_ID,
          clinicId: CLINIC_ID,
          name: pack.name,
          lines,
          sortOrder: index,
          createdAt: timestamp,
          updatedAt: timestamp,
          syncVersion: 1,
        } as ChargePackage;
      })
      .filter((item): item is ChargePackage => !!item);
    if (packages.length) await db.chargePackages.bulkAdd(packages);
  } else if (!(await db.meta.get('chargePackages.default.v2'))) {
    // v2只补一次新增组合；之后门诊删除或修改默认组合不再自动恢复。
    const existing = await db.chargePackages.toArray();
    const existingNames = new Set(existing.map((pack) => pack.name.replace(/\s+/g, '')));
    const missing = DEFAULT_CHARGE_PACKAGES.filter((pack) => !existingNames.has(pack.name.replace(/\s+/g, '')))
      .map((pack, index) => {
        const lines = pack.itemNames
          .map((name) => items.find((item) => item.name.replace(/\s+/g, '') === name.replace(/\s+/g, '') && item.active))
          .filter((item): item is TreatmentItem => !!item)
          .map((item) => ({ itemId: item.id, quantity: 1 }));
        if (!lines.length) return null;
        return {
          id: createId('cp'), tenantId: TENANT_ID, clinicId: CLINIC_ID, name: pack.name, lines,
          sortOrder: existing.length + index, createdAt: timestamp, updatedAt: timestamp, syncVersion: 1,
        } as ChargePackage;
      })
      .filter((pack): pack is ChargePackage => !!pack);
    if (missing.length) await db.chargePackages.bulkAdd(missing);
  }
  await db.meta.put({ key: 'chargePackages.default.v1', value: timestamp });
  await db.meta.put({ key: 'chargePackages.default.v2', value: timestamp });
  // 初始化被中断时可能重复写入同名组合，这里按名称去重。
  const packages = await db.chargePackages.orderBy('sortOrder').toArray();
  const seen = new Set<string>();
  const duplicated = packages.filter((item) => {
    if (seen.has(item.name)) return true;
    seen.add(item.name);
    return false;
  });
  if (duplicated.length) await db.chargePackages.bulkDelete(duplicated.map((item) => item.id));
}

/** 病历模板类型「模板类型」默认清单，与参考门诊的分类保持一致。 */
const RECORD_TEMPLATE_TYPE_PACK_KEY = 'recordTemplateTypes.default.v1';
const DEFAULT_RECORD_TEMPLATE_TYPES = [
  '口腔修复学', '口腔种植学', '颞下颌关节病', '牙周病学', '牙体牙髓病学', '颌面外科学',
  '口腔正畸学', '预防保健科', '口腔种植科', '口腔正畸科', '口腔修复科', '口腔外科', '口腔内科',
];
/** 旧版本固定分类到新模板类型的归并关系，避免历史模板无处归类。 */
const LEGACY_TEMPLATE_TYPE_MAP: Record<string, string> = {
  初诊: '口腔内科', 复诊: '口腔内科', 急诊: '口腔外科', 牙周: '牙周病学', 修复: '口腔修复科', 其他: '口腔内科',
};

async function ensureRecordTemplateTypes(): Promise<void> {
  const timestamp = nowIso();
  if (!(await db.meta.get(RECORD_TEMPLATE_TYPE_PACK_KEY))) {
    await db.recordTemplateTypes.bulkAdd(DEFAULT_RECORD_TEMPLATE_TYPES.map((name, index) => ({
      id: createId('rtp'),
      tenantId: TENANT_ID,
      clinicId: CLINIC_ID,
      name,
      sortOrder: index,
      createdAt: timestamp,
      updatedAt: timestamp,
      syncVersion: 1,
    })) as RecordTemplateType[]);
    await db.meta.put({ key: RECORD_TEMPLATE_TYPE_PACK_KEY, value: timestamp });
  }

  const types = await db.recordTemplateTypes.toArray();
  const known = new Set(types.map((item) => item.name));

  // 旧分类归并到新类型，保持模板设置页左栏不出现重复语义的分类。
  const templates = await db.recordTemplates.toArray();
  const merged = templates
    .filter((item) => LEGACY_TEMPLATE_TYPE_MAP[item.category] && LEGACY_TEMPLATE_TYPE_MAP[item.category] !== item.category)
    .map((item) => ({ ...item, category: LEGACY_TEMPLATE_TYPE_MAP[item.category], updatedAt: timestamp, syncVersion: item.syncVersion + 1 }));
  if (merged.length) await db.recordTemplates.bulkPut(merged);
  merged.forEach((item) => known.add(item.category));

  // 门诊自行填写过的分类补建为模板类型，避免模板在左栏找不到归属。
  const extras = [...new Set(templates.map((item) => LEGACY_TEMPLATE_TYPE_MAP[item.category] ?? item.category))]
    .filter((name) => name && !known.has(name));
  if (extras.length) {
    const base = await db.recordTemplateTypes.count();
    await db.recordTemplateTypes.bulkAdd(extras.map((name, index) => ({
      id: createId('rtp'),
      tenantId: TENANT_ID,
      clinicId: CLINIC_ID,
      name,
      sortOrder: base + index,
      createdAt: timestamp,
      updatedAt: timestamp,
      syncVersion: 1,
    })) as RecordTemplateType[]);
  }
}

// 初诊 / 复诊常用病历模板，门诊可在「病历设置 → 模板」中修改或停用。
const CLINICAL_TEMPLATE_PACK_KEY = 'recordTemplatePack.clinical.v1';
type ClinicalTemplate = Pick<
  RecordTemplate,
  'name' | 'category' | 'chiefComplaint' | 'presentIllness' | 'pastHistory' | 'allergies'
  | 'oralExam' | 'auxiliaryExam' | 'diagnosis' | 'treatmentPlan' | 'treatment' | 'orders' | 'notes'
>;

const CLINICAL_TEMPLATES: ClinicalTemplate[] = [
  {
    name: '初诊-常规口腔检查', category: '初诊',
    chiefComplaint: '要求口腔检查 / __ 牙不适 __ 天。',
    presentIllness: '__ 牙遇冷热不适 __ 天，无明显自发痛；未在外院处理及自行用药。',
    pastHistory: '否认高血压、糖尿病、心脏病等系统疾病；否认长期服用抗凝药物。',
    allergies: '否认药物、材料过敏史。',
    oralExam: '颌面部对称，开口度约三指，开口型正常，颞下颌关节无明显弹响及压痛。\n口腔卫生状况一般，菌斑软垢（+），牙石（+）。\n__ 牙咬合面深龋，探痛（+），叩诊（-），松动度 0 度，牙龈无明显红肿。',
    auxiliaryExam: '曲面断层片示全口牙槽骨未见明显吸收；__ 牙龋坏接近髓腔，根尖周未见明显透射区。',
    diagnosis: '1. __ 牙 深龋；2. 牙石沉积。',
    treatmentPlan: '1. 完善影像与牙周检查；2. 全口龈上洁治；3. __ 牙去腐充填；4. 6 个月复查。',
    treatment: '完成口腔常规检查、全口牙位记录与口腔卫生宣教。',
    orders: '1. 建议全口洁治，去除牙石与菌斑；\n2. 每日早晚刷牙各一次，配合牙线或牙间隙刷清洁邻面；\n3. 如出现牙痛、牙龈出血加重请及时就诊；\n4. 建议每 6 个月复查一次。',
    notes: '既往史、过敏史见上方字段，本次无补充。',
  },
  {
    name: '初诊-龋病与牙髓病', category: '初诊',
    chiefComplaint: '__ 牙遇冷热痛 __ 天，咬合痛 __ 天。',
    presentIllness: '__ 天前出现 __ 牙冷热刺激痛，进食甜食后加重，__ 天前出现自发痛 / 夜间痛；未在外院治疗，自行服用止痛药效果不佳。',
    pastHistory: '否认高血压、糖尿病、心脏病等系统疾病；否认长期服用抗凝药物。',
    allergies: '否认青霉素、局麻药过敏史。',
    oralExam: '__ 牙咬合面/邻面深龋，探痛（+），冷测一过性敏感/激发痛持续数秒，叩诊（±），松动度 0 度，牙龈无明显红肿，未见窦道。',
    auxiliaryExam: '根尖片示 __ 牙龋坏接近髓腔，根尖周未见明显透射区。',
    diagnosis: '__ 牙 深龋 / 慢性牙髓炎 / 慢性根尖周炎。',
    treatmentPlan: '1. 去腐、垫底、光固化树脂充填；若穿髓则行根管治疗；2. 治疗后 1 周复查牙髓状态与咬合；3. 必要时冠修复保护患牙。',
    treatment: '已向患者说明病情、治疗方案、替代方案、费用与风险，患者知情同意。去腐、垫底、光固化树脂充填，调咬合、抛光。',
    orders: '1. 治疗后 2 小时内避免进食，24 小时内避免患侧咀嚼硬物；\n2. 如出现自发痛、夜间痛或咬合痛加重，及时复诊；\n3. 保持口腔卫生，配合牙线清洁邻面。',
    notes: '已签署知情同意书，已告知治疗后可能出现短暂敏感。',
  },
  {
    name: '初诊-牙周检查与洁治', category: '初诊',
    chiefComplaint: '刷牙出血、牙龈红肿 __ 月，要求牙周检查。',
    presentIllness: '近 __ 月刷牙出血、牙龈红肿，偶有口臭，未接受系统牙周治疗。',
    pastHistory: '否认糖尿病、凝血功能异常等影响牙周治疗的疾病。',
    allergies: '否认药物过敏史。',
    oralExam: '全口牙龈红肿，边缘充血，龈乳头圆钝；探诊出血（BOP）（+），牙周袋深度 2-6 mm，附着丧失 __ mm；牙石（++），菌斑（++）；__ 牙松动 I 度。',
    auxiliaryExam: '曲面断层片示全口牙槽骨水平吸收，吸收约根长 1/3。',
    diagnosis: '1. 慢性牙周炎（__ 期 __ 度）；2. 牙石沉积。',
    treatmentPlan: '1. 全口龈上洁治 + 龈下刮治（分 __ 次完成）；2. 牙周基础治疗后 6-8 周复查；3. 必要时行牙周手术治疗。',
    treatment: '完成牙周检查、菌斑控制指导与全口龈上洁治，抛光。',
    orders: '1. 洁治后 1-2 天牙龈少量出血属正常现象；\n2. 使用软毛牙刷，改良 Bass 刷牙法，配合牙线或牙间隙刷；\n3. 按约复诊完成龈下刮治；\n4. 吸烟会影响牙周愈合，建议戒烟。',
    notes: '牙周基础治疗需分次完成，已告知复查时间。',
  },
  {
    name: '初诊-拔牙', category: '初诊',
    chiefComplaint: '__ 牙松动、疼痛或仅存残根，要求拔除。',
    presentIllness: '__ 牙松动 __ 月，咀嚼无力 / 反复肿痛 __ 天，未在外院处理。',
    pastHistory: '否认高血压、糖尿病、心脏病等系统疾病；否认长期服用抗凝药物。',
    allergies: '否认利多卡因等局麻药过敏史。',
    oralExam: '__ 牙残根 / III 度松动，叩痛（±），牙龈无明显红肿；邻牙无明显松动；开口度正常，颞下颌关节无压痛。',
    auxiliaryExam: '根尖片示 __ 牙根尖周透射区 / 牙根折裂。',
    diagnosis: '__ 牙 残根 / 牙周炎晚期 / 根折。',
    treatmentPlan: '局麻下拔除 __ 牙，术后 3 个月评估修复或种植方案。',
    treatment: '2% 利多卡因（含肾上腺素）局部浸润麻醉，麻醉生效后完整拔除 __ 牙，刮除肉芽组织，生理盐水冲洗，压迫止血。',
    orders: '1. 咬紧棉卷 30-40 分钟后吐出，24 小时内不漱口、不刷创面、不吸吮；\n2. 当天进食温凉软食，避免患侧咀嚼；\n3. 24 小时内唾液中带少量血丝属正常，如出血不止请及时就诊；\n4. 术后 7-10 天复诊复查；\n5. 拔牙后 3 个月评估修复方案。',
    notes: '已签署拔牙知情同意书，术后医嘱已口头交代并书面告知。',
  },
  {
    name: '初诊-缺牙修复评估', category: '初诊',
    chiefComplaint: '缺牙影响咀嚼、美观 __ 月，要求修复。',
    presentIllness: '__ 牙缺失 __ 月 / 年，影响咀嚼与美观，要求修复，未佩戴过义齿。',
    pastHistory: '否认糖尿病、骨质疏松等影响修复的疾病；否认长期服用双膦酸盐。',
    allergies: '否认义齿基托材料过敏史。',
    oralExam: '缺牙区牙槽嵴丰满度尚可，黏膜无红肿压痛；邻牙无明显倾斜，对颌牙无明显伸长；咬合关系基本正常，口腔卫生一般。',
    auxiliaryExam: '曲面断层片示缺牙区牙槽骨高度、宽度可，邻牙根尖周未见明显异常。',
    diagnosis: '__ 牙缺失。',
    treatmentPlan: '1. 可摘局部义齿 / 固定桥 / 种植修复（已说明各方案优缺点、费用与疗程）；2. 按选定方案取模制作。',
    treatment: '完成口腔检查、影像评估与修复方案沟通，患者选择 __ 修复，已签署知情同意书。',
    orders: '1. 修复前保持缺牙区清洁；\n2. 按约复诊取模；\n3. 如邻牙出现敏感或疼痛请及时告知医生。',
    notes: '已说明各修复方案的费用、疗程与风险，患者自行选择。',
  },
  {
    name: '初诊-正畸咨询', category: '初诊',
    chiefComplaint: '牙列不齐，要求正畸咨询 __ 月。',
    presentIllness: '牙列不齐 __ 年，影响美观与咬合，未曾接受正畸治疗。',
    pastHistory: '否认颞下颌关节疾病，否认口呼吸、咬唇等不良习惯。',
    allergies: '否认金属、乳胶过敏史。',
    oralExam: '恒牙列，__ 牙列拥挤 __ mm，覆盖 __ mm，覆咬合 __ mm，中线偏移 __ mm；双侧颞下颌关节无明显弹响；口腔卫生一般。',
    auxiliaryExam: '已拍摄曲面断层片、头颅侧位片与口内照片；__ 牙阻生 / 缺失。',
    diagnosis: '1. 安氏 __ 类错咬合畸形；2. 牙列拥挤。',
    treatmentPlan: '1. 完善正畸资料采集与模型分析；2. 制定固定 / 隐形矫治方案；3. 预计疗程 __ 个月，需按约复诊。',
    treatment: '完成初诊检查、资料采集与矫治方案初步沟通。',
    orders: '1. 正畸期间加强口腔清洁，使用正畸专用牙刷与牙线；\n2. 避免啃咬硬物及黏性食物；\n3. 按约复诊，矫治结束后按医嘱佩戴保持器。',
    notes: '已告知矫治周期、费用与配合要求。',
  },
  {
    name: '初诊-儿童口腔检查', category: '初诊',
    chiefComplaint: '家长代诉：__ 牙龋坏 / 牙痛 __ 天。',
    presentIllness: '家长发现 __ 牙龋坏 __ 天，进食冷热、甜食时疼痛，未在外院治疗。',
    pastHistory: '足月顺产，生长发育正常，否认系统疾病及长期用药史。',
    allergies: '否认药物、材料过敏史（家长确认）。',
    oralExam: '乳牙列 / 混合牙列，__ 牙龋坏，__ 牙萌出中；口腔卫生一般，软垢（+）；舌系带正常，咬合关系基本正常。',
    auxiliaryExam: '（按需）根尖片示 __ 牙龋坏深度与根尖周情况。',
    diagnosis: '__ 牙 乳牙龋 / 慢性牙髓炎。',
    treatmentPlan: '1. 去腐充填或乳牙根管治疗；2. 全口涂氟与窝沟封闭；3. 3-6 个月复查。',
    treatment: '完成儿童口腔检查与行为引导，向家长说明病情与治疗方案，口腔卫生宣教。',
    orders: '1. 家长协助儿童刷牙，每日 2 次，使用含氟牙膏；\n2. 控制含糖食物与饮料摄入，避免含奶瓶入睡；\n3. 3-6 个月复查并涂氟。',
    notes: '治疗过程需家长陪同，已完成儿童行为引导。',
  },
  {
    name: '复诊-常规复查', category: '复诊',
    chiefComplaint: '按约复诊，无特殊不适。',
    oralExam: '口腔卫生状况良好 / 一般，牙龈无明显红肿，修复体边缘密合，未见继发龋，咬合关系稳定。',
    auxiliaryExam: '本次未复查影像。',
    diagnosis: '定期复查。',
    treatmentPlan: '维持口腔卫生，每 6 个月复查。',
    treatment: '常规检查，菌斑显示与口腔卫生指导。',
    orders: '1. 保持每日刷牙 2 次并使用牙线；\n2. 6 个月复查一次，如有不适随时就诊。',
    notes: '',
  },
  {
    name: '复诊-牙体治疗复诊', category: '复诊',
    chiefComplaint: '__ 牙治疗后 __ 天复诊，无明显自发痛及咬合不适。',
    oralExam: '__ 牙充填体完整，边缘密合，无继发龋；叩诊（-），冷测正常，牙龈无红肿。',
    auxiliaryExam: '本次未复查影像。',
    diagnosis: '__ 牙 深龋充填后复查。',
    treatmentPlan: '观察牙髓状态，必要时冠修复保护。',
    treatment: '检查充填体边缘与咬合接触，调咬合、抛光。',
    orders: '1. 避免患牙咬硬物；\n2. 如出现自发痛、夜间痛或咬合痛，及时复诊；\n3. 保持口腔卫生。',
    notes: '',
  },
  {
    name: '复诊-根管治疗后复查', category: '复诊',
    chiefComplaint: '__ 牙根管治疗后 __ 月复查，无疼痛与肿胀。',
    oralExam: '__ 牙充填体完整，叩诊（-），松动度 0 度，牙龈无红肿，未见窦道。',
    auxiliaryExam: '根尖片示 __ 牙根充填物致密，根尖周透射区缩小 / 无明显异常。',
    diagnosis: '__ 牙 根管治疗后，根尖周病变愈合中。',
    treatmentPlan: '1. 1-2 周内完成冠修复保护患牙；2. 6-12 个月复查根尖片。',
    treatment: '复查根尖周状况与充填体，建议冠修复。',
    orders: '1. 尽早完成冠修复，避免牙体折裂；\n2. 避免患牙咬硬物；\n3. 6-12 个月复查根尖片。',
    notes: '',
  },
  {
    name: '复诊-牙周维护复治', category: '复诊',
    chiefComplaint: '牙周基础治疗后 __ 周复诊。',
    oralExam: '牙龈颜色转粉，BOP（±），牙周袋深度 __ mm，菌斑控制良好 / 一般，个别位点探诊出血。',
    auxiliaryExam: '本次未复查影像。',
    diagnosis: '慢性牙周炎（维护期）。',
    treatmentPlan: '牙周维护治疗，每 3-6 个月复查。',
    treatment: '牙周复查，全口龈上洁治与抛光，个别位点龈下刮治。',
    orders: '1. 坚持每日使用牙线或牙间隙刷清洁邻面；\n2. 每 3-6 个月牙周维护一次；\n3. 吸烟者建议戒烟。',
    notes: '',
  },
  {
    name: '复诊-拔牙后复查', category: '复诊',
    chiefComplaint: '拔牙后 __ 天复诊。',
    oralExam: '拔牙创愈合良好，无红肿渗液，血凝块机化，邻牙无明显松动，牙龈无明显炎症。',
    auxiliaryExam: '本次未复查影像。',
    diagnosis: '拔牙创愈合中。',
    treatmentPlan: '观察创口愈合，3 个月后评估修复方案。',
    treatment: '检查拔牙创，生理盐水冲洗，口腔卫生指导。',
    orders: '1. 保持口腔清洁，餐后漱口；\n2. 拔牙后 3 个月复诊评估修复方案；\n3. 如创口红肿疼痛加重请及时就诊。',
    notes: '',
  },
  {
    name: '复诊-修复试戴与戴牙', category: '复诊',
    chiefComplaint: '按约试戴 / 戴入修复体。',
    oralExam: '修复体就位顺利，边缘密合，固位良好，咬合接触均匀，邻接关系正常，基托无压迫。',
    auxiliaryExam: '本次未复查影像。',
    diagnosis: '__ 牙缺失修复。',
    treatmentPlan: '修复后定期复查边缘与咬合。',
    treatment: '试戴 / 戴入修复体，调改咬合与邻接，抛光，口腔卫生宣教。',
    orders: '1. 初戴如有轻度不适需 1-2 周适应；\n2. 避免咬硬物；\n3. 活动义齿餐后取下清洁，睡前浸泡于清水；\n4. 定期复查修复体边缘与咬合。',
    notes: '',
  },
  {
    name: '复诊-正畸加力复诊', category: '复诊',
    chiefComplaint: '按约正畸复诊。',
    oralExam: '托槽 / 附件无脱落，弓丝就位，__ 牙移位 __ mm，口腔卫生一般，牙龈轻度红肿。',
    auxiliaryExam: '本次未复查影像。',
    diagnosis: '错咬合畸形矫治中。',
    treatmentPlan: '按矫治计划继续加力，按期复诊。',
    treatment: '更换弓丝 / 加力，调整结扎，口腔卫生指导。',
    orders: '1. 加力后 2-3 天牙齿酸胀属正常现象；\n2. 避免啃咬硬物与黏性食物；\n3. 加强刷牙，按约复诊。',
    notes: '',
  },
];

async function ensureClinicalTemplates() {
  if (await db.meta.get(CLINICAL_TEMPLATE_PACK_KEY)) return;
  const existingNames = new Set((await db.recordTemplates.toArray()).map((item) => item.name));
  const pending = CLINICAL_TEMPLATES.filter((item) => !existingNames.has(item.name));
  const baseCount = await db.recordTemplates.count();
  const timestamp = nowIso();
  if (pending.length) {
    await db.recordTemplates.bulkAdd(pending.map((item, index) => ({
      ...item,
      id: createId('tpl'),
      tenantId: TENANT_ID,
      clinicId: CLINIC_ID,
      createdAt: timestamp,
      updatedAt: timestamp,
      syncVersion: 1,
      active: true,
      sortOrder: baseCount + index,
    })) as RecordTemplate[]);
  }
  await db.meta.put({ key: CLINICAL_TEMPLATE_PACK_KEY, value: timestamp });
}

// 病历字段新增现病史、既往史、过敏史后，把此前导入模板里的核对性备注迁回对应字段。
const CLINICAL_TEMPLATE_BACKFILL_KEY = 'recordTemplatePack.clinical.v2';

async function backfillClinicalTemplateFields() {
  if (await db.meta.get(CLINICAL_TEMPLATE_BACKFILL_KEY)) return;
  const saved = await db.recordTemplates.toArray();
  const byName = new Map(saved.map((item) => [item.name, item]));
  const timestamp = nowIso();
  const updates: RecordTemplate[] = [];
  for (const def of CLINICAL_TEMPLATES) {
    const item = byName.get(def.name);
    if (!item) continue;
    const patch: Partial<RecordTemplate> = {};
    if (!item.presentIllness && def.presentIllness) patch.presentIllness = def.presentIllness;
    if (!item.pastHistory && def.pastHistory) patch.pastHistory = def.pastHistory;
    if (!item.allergies && def.allergies) patch.allergies = def.allergies;
    // 仅迁移本系统写入的核对结论，门诊自行改写的备注保持原样。
    if (item.notes?.startsWith('既往史、过敏史已核对') || item.notes?.startsWith('全身情况已核对') || item.notes?.startsWith('术前已核对全身情况')) {
      patch.notes = def.notes || undefined;
    }
    if (Object.keys(patch).length) {
      updates.push({ ...item, ...patch, updatedAt: timestamp, syncVersion: item.syncVersion + 1 });
    }
  }
  if (updates.length) await db.recordTemplates.bulkPut(updates);
  await db.meta.put({ key: CLINICAL_TEMPLATE_BACKFILL_KEY, value: timestamp });
}

// 仅在用户明确点击“载入测试数据 / 载入演示病例”时调用；正常启动不写入演示数据。
export async function loadDemoCases(): Promise<number> {
  const result = await loadDemoDataset();
  return result.alreadyLoaded ? 0 : result.patients;
}


// ========================================================
// 专业科室病历模板包（v1）：牙体牙髓 / 牙周手术 / 种植 / 固定修复 / 正畸 / 急诊外科 / 预防保健
// 门诊已有同名模板时自动跳过，不会覆盖自定义内容。
// ========================================================
const SPECIALTY_TEMPLATE_PACK_KEY = 'recordTemplatePack.specialty.v1a';

const SPECIALTY_TEMPLATES: ClinicalTemplate[] = [
  // ---------- 牙体牙髓病学 ----------
  {
    name: '根管治疗-开髓引流（急性牙髓炎/根尖周炎急诊）', category: '牙体牙髓病学',
    chiefComplaint: '__ 牙剧烈疼痛 __ 小时 / 天，夜间痛明显。',
    presentIllness: '__ 天前 __ 牙出现冷热刺激痛，__ 小时前自发痛 / 夜间痛，咬合痛明显，无法定位 / 可定位；曾自服止痛药效果不佳。',
    pastHistory: '否认高血压、糖尿病、心脏病等系统疾病；否认长期服用抗凝药物。',
    allergies: '否认利多卡因等局麻药、青霉素等抗生素过敏史。',
    oralExam: '__ 牙咬合面 / 邻面深龋，探痛（++），冷测激发痛持续 / 无反应，叩诊（++），松动度 I 度，牙龈红肿，根尖区黏膜压痛，未见 / 可见窦道口。',
    auxiliaryExam: '根尖片示 __ 牙龋坏穿髓 / 接近髓腔，根尖周阴影明显 / 牙周膜间隙增宽。',
    diagnosis: '__ 牙 急性牙髓炎 / 急性根尖周炎。',
    treatmentPlan: '1. 局麻下开髓引流、解除髓腔压力；2. 急性炎症控制后行根管预备、消毒、充填；3. 术后冠修复保护患牙。',
    treatment: '2% 利多卡因（含肾上腺素）局麻生效后，__ 牙上橡皮障，开髓、揭髓顶，探及根管 __ 根，拔髓、根管冲洗，开髓孔开放 / 暂封碘仿。',
    orders: '1. 开髓引流后疼痛通常 2-3 天内缓解；\n2. 24 小时内避免患侧咀嚼，温凉饮食；\n3. 按约复诊完成根管治疗；\n4. 如出现面部肿胀、发热请及时就诊。',
    notes: '已签署根管治疗知情同意书，已向患者说明治疗方案、替代方案及费用。',
  },
  {
    name: '根管治疗-根管预备与消毒', category: '牙体牙髓病学',
    chiefComplaint: '__ 牙根管治疗第 __ 次复诊，无明显疼痛。',
    presentIllness: '开髓引流后疼痛缓解，本次进行根管预备。',
    pastHistory: '同前。',
    allergies: '同前。',
    oralExam: '__ 牙暂封完好，叩诊（-）/（±），松动度 0 度，牙龈无明显红肿。',
    auxiliaryExam: '根管长度测量仪工作长度 __ mm；试尖片示主尖到达根尖止点。',
    diagnosis: '__ 牙 根管治疗中。',
    treatmentPlan: '本次完成根管预备与消毒，下次复诊根管充填。',
    treatment: '上橡皮障，去除暂封，清理髓室，使用镍钛机用锉 / 手用锉根管预备至 __ 号，5% 次氯酸钠 + 17% EDTA 交替冲洗，超声荡洗，纸尖干燥，封氢氧化钙糊剂，暂封窝洞。',
    orders: '1. 暂封物脱落请及时就诊重新暂封；\n2. 避免患侧咀嚼硬物；\n3. 按约复诊完成根管充填。',
    notes: '工作长度已记录在病历中，下次复诊需核对。',
  },
  {
    name: '根管治疗-根管充填', category: '牙体牙髓病学',
    chiefComplaint: '__ 牙根管治疗第 __ 次复诊，无不适。',
    presentIllness: '根管预备消毒后，本次进行根管充填。',
    pastHistory: '同前。',
    allergies: '同前。',
    oralExam: '__ 牙暂封完好，叩诊（-），松动度 0 度，牙龈无红肿。',
    auxiliaryExam: '试尖片示主尖到达根尖止点，超填 / 欠填 __ mm。',
    diagnosis: '__ 牙 根管治疗完成。',
    treatmentPlan: '本次根管充填后建议 1-2 周内行冠修复保护牙体。',
    treatment: '上橡皮障，去除暂封，纸尖干燥根管，AH-Plus 根管封闭剂 + 冷侧压 / 热牙胶垂直加压充填，拍 X 线确认充填质量，光固化树脂充填开髓孔。',
    orders: '1. 根管充填后 1-2 天内可有轻微咬合痛，属正常反应；\n2. 尽快完成冠修复，避免牙体折裂；\n3. 避免患侧咬硬物；\n4. 6-12 个月复查根尖片。',
    notes: '根管充填质量良好，建议尽早冠修复。',
  },
  {
    name: '牙齿脱敏治疗', category: '牙体牙髓病学',
    chiefComplaint: '__ 牙遇冷热、酸甜刺激敏感 __ 天，无自发痛。',
    presentIllness: '__ 牙近期出现冷热刺激敏感，刺激去除后症状立即消失，无自发痛及咬合痛。',
    pastHistory: '否认系统疾病；未使用过美白牙膏 / 美白产品。',
    allergies: '否认药物、材料过敏史。',
    oralExam: '__ 牙颈部楔状缺损 / 咬合面磨耗 / 邻面龋，探诊敏感点明确；牙龈退缩 / 充填体边缘密合。',
    auxiliaryExam: 'X 线示牙体缺损未接近髓腔，根尖周无明显异常。',
    diagnosis: '__ 牙 牙本质敏感症（__ 型楔状缺损 / 磨耗）。',
    treatmentPlan: '1. 行牙齿脱敏治疗；2. 缺损明显处行充填治疗；3. 口腔卫生指导。',
    treatment: '清洁牙面，局部涂抹含氟 / 硝酸钾脱敏剂，光固化；缺损处行光固化树脂充填，调咬合、抛光。',
    orders: '1. 避免冷热酸甜刺激，刷牙采用水平颤动法；\n2. 使用抗敏感牙膏；\n3. 1-2 周复查，如症状无改善进一步检查。',
    notes: '',
  },

  // ---------- 牙周病学 ----------
  {
    name: '龈下刮治与根面平整', category: '牙周病学',
    chiefComplaint: '牙周基础治疗 / 龈下刮治第 __ 次复诊。',
    presentIllness: '牙周基础治疗后牙龈炎症有所减轻，本次进行龈下刮治。',
    pastHistory: '否认影响牙周治疗的系统疾病；已告知控制血糖 / 戒烟。',
    allergies: '否认利多卡因过敏史。',
    oralExam: '__ 区牙周袋深度 __ mm，探诊出血（BOP）（+），根面粗糙感明显，附着丧失 __ mm。',
    auxiliaryExam: '本次未复查影像 / 上次曲面断层片示 __ 区牙槽骨吸收。',
    diagnosis: '慢性牙周炎（__ 期）。',
    treatmentPlan: '本次完成 __ 区龈下刮治与根面平整，下次复诊完成剩余区域。',
    treatment: '2% 利多卡因局部浸润麻醉，超声龈下治疗仪 + 手工 Gracey 刮治器行龈下刮治与根面平整，生理盐水冲洗，牙周袋内上药。',
    orders: '1. 治疗后 24-48 小时牙龈少量出血、轻微肿痛属正常；\n2. 使用软毛牙刷，避免治疗区域用力刷；\n3. 牙周冲洗液不可吞咽；\n4. 按约复诊完成剩余区域治疗。',
    notes: '本次完成 __ 区域，剩余区域下次复诊。',
  },
  {
    name: '牙周手术（翻瓣术/引导再生）', category: '牙周病学',
    chiefComplaint: '__ 牙牙周袋深 __ mm，常规刮治效果不佳，要求手术治疗。',
    presentIllness: '__ 牙牙周炎经龈下刮治后牙周袋仍 ≥ 6 mm，探诊仍有出血，建议手术治疗。',
    pastHistory: '控制血糖 __ mmol/L；已戒烟 / 吸烟 __ 支/日；否认双膦酸盐使用史。',
    allergies: '否认利多卡因、青霉素、材料过敏史。',
    oralExam: '__ 牙牙周袋深度 __ mm，BOP（+），附着丧失 __ mm，牙龈退缩 __ mm，角化龈宽度 __ mm；邻牙牙周状况良好。',
    auxiliaryExam: '根尖片示 __ 牙牙槽骨水平 / 垂直吸收；CBCT 评估骨缺损形态。',
    diagnosis: '__ 牙 慢性牙周炎（__ 度），骨缺损 __ 型。',
    treatmentPlan: '1. 行翻瓣术 / GTR / GBR 引导性组织再生术；2. 缝合、上药；3. 术后 10-14 天拆线，6-8 周复查。',
    treatment: '2% 利多卡因局部浸润麻醉，切开、翻瓣，彻底清创、刮除肉芽组织，骨缺损区植入骨粉 + 覆盖生物膜，龈瓣复位、缝合，上牙周保护剂。',
    orders: '1. 术后 2 小时可进食温凉软食，避免手术侧咀嚼；\n2. 24 小时内不刷牙、不漱口，必要时用氯己定含漱液漱口；\n3. 5-7 天拆线，伤口避免沾水；\n4. 术后 6-8 周复查牙周袋深度与附着水平；\n5. 严格控制血糖、戒烟。',
    notes: '已签署牙周手术知情同意书，已说明手术风险与预后。',
  },
  {
    name: '牙周维护治疗', category: '牙周病学',
    chiefComplaint: '牙周基础治疗后 __ 个月定期维护复诊。',
    presentIllness: '牙周治疗后每 __ 个月定期复查牙周状况。',
    pastHistory: '血糖控制良好 / 糖化血红蛋白 __%；已戒烟。',
    allergies: '否认药物过敏史。',
    oralExam: '全口牙龈颜色粉红，BOP（±），牙周袋深度 __ mm，附着丧失稳定；个别位点探诊有出血。',
    auxiliaryExam: '本次未复查影像。',
    diagnosis: '慢性牙周炎（维护期），病情稳定。',
    treatmentPlan: '牙周维护治疗，每 3-6 个月定期复查。',
    treatment: '全口牙周探诊记录，个别位点超声龈下刮治 / 手工刮治，抛光，菌斑控制指导。',
    orders: '1. 坚持每日使用牙线、牙间隙刷清洁邻面；\n2. 继续控制血糖、保持戒烟；\n3. 每 3-6 个月定期牙周维护一次；\n4. 如牙龈出血、牙周脓肿及时就诊。',
    notes: '本次牙周探诊结果已记录，与上次对比无明显变化 / 略有改善。',
  },

  // ---------- 口腔种植学 ----------
  {
    name: '种植术前评估', category: '口腔种植学',
    chiefComplaint: '__ 牙缺失 __ 月 / 年，要求种植修复。',
    presentIllness: '__ 牙因 __ 原因拔除 __ 月，曾考虑固定桥但邻牙健康不愿磨除，现要求种植修复。',
    pastHistory: '否认糖尿病（空腹血糖 < 7.0）、骨质疏松；否认长期服用双膦酸盐；已告知控制血糖、戒烟（吸烟增加种植失败风险）。',
    allergies: '否认金属 / 钛合金过敏史。',
    oralExam: '缺牙区牙槽嵴宽度 __ mm，高度 __ mm，近远中距离 __ mm；对颌牙轻度伸长 / 邻牙轻度倾斜；口腔卫生一般。',
    auxiliaryExam: 'CBCT 示缺牙区可用骨高度 __ mm，宽度 __ mm，距下牙槽神经管 / 上颌窦底距离 __ mm；颌骨密度 __ 级。',
    diagnosis: '__ 牙缺失，具备种植条件。',
    treatmentPlan: '1. 一期手术植入 Straumann / Nobel / OSSTEM __ 规格种植体；2. 愈合期 __ 个月；3. 二期手术连接愈合基台；4. 取模戴冠完成修复。',
    treatment: '已完成种植术前检查、影像评估与修复方案沟通，患者选择 __ 种植体品牌，已签署种植知情同意书。',
    orders: '1. 术前建议控制血糖、戒烟 2 周；\n2. 术前 1 小时口服抗生素（如阿莫西林 500mg）；\n3. 术前 3 天使用氯己定含漱液漱口；\n4. 安排手术日期，按约复诊。',
    notes: '已说明种植治疗周期、费用、替代方案（固定桥 / 活动义齿）及风险（种植失败、上颌窦提升、下牙槽神经损伤等）。',
  },
  {
    name: '种植一期手术（植入种植体）', category: '口腔种植学',
    chiefComplaint: '__ 牙种植一期手术。',
    presentIllness: '术前评估通过，本次进行种植体植入手术。',
    pastHistory: '术前血糖 __ mmol/L，已戒烟 __ 天；无手术禁忌。',
    allergies: '否认利多卡因、抗生素、钛合金过敏史。',
    oralExam: '术前消毒铺巾，麻醉生效，缺牙区骨宽度 __ mm。',
    auxiliaryExam: 'CBCT 引导下手术。',
    diagnosis: '__ 牙缺失种植修复中（一期）。',
    treatmentPlan: '植入 __ 规格种植体，必要时同期行上颌窦提升 / GBR。',
    treatment: '常规消毒铺巾，2% 利多卡因（含肾上腺素）浸润麻醉；牙槽嵴顶 / 角形切口，翻瓣；逐级备孔，植入 __ 品牌、__ 规格种植体，植入扭矩 __ N·cm；同期 GBR（骨粉 + 生物膜）/ 覆盖愈合螺丝；龈瓣复位、缝合。',
    orders: '1. 术后 2 小时内不要进食，24 小时内不刷牙、不漱口；\n2. 口服抗生素 5-7 天（阿莫西林 500mg tid），必要时止痛药；\n3. 冷敷手术侧面部 24 小时，每次 15 分钟；\n4. 温凉软食，避免手术侧咀嚼；\n5. 7-10 天拆线，4-6 个月复查愈合。',
    notes: '种植体型号、植入扭矩、是否行上颌窦提升 / GBR 已记录。',
  },
  {
    name: '种植二期手术（基台连接）', category: '口腔种植学',
    chiefComplaint: '__ 牙种植一期手术后 __ 个月，行二期手术。',
    presentIllness: '种植体植入后已愈合 __ 个月，X 线示骨结合良好，本次连接愈合基台。',
    pastHistory: '血糖控制良好，已保持戒烟。',
    allergies: '否认利多卡因、材料过敏史。',
    oralExam: '种植体周围黏膜健康，无红肿；种植体位置、方向理想。',
    auxiliaryExam: '根尖片示种植体周围骨结合良好，无明显骨吸收。',
    diagnosis: '__ 牙种植修复中（二期）。',
    treatmentPlan: '连接愈合基台，3-4 周后取模戴冠。',
    treatment: '2% 利多卡因局麻，环切刀 / 小切口显露愈合螺丝，连接 __ 规格愈合基台，缝合 / 不缝合。',
    orders: '1. 温凉软食，避免愈合基台区域受力；\n2. 使用软毛牙刷轻柔清洁种植体周围；\n3. 3-4 周后取模戴冠。',
    notes: '愈合基台规格已记录。',
  },
  {
    name: '种植修复戴冠', category: '口腔种植学',
    chiefComplaint: '__ 牙种植修复戴冠。',
    presentIllness: '二期手术后 __ 周，牙龈成形良好，本次戴入种植全瓷冠。',
    pastHistory: '同前。',
    allergies: '否认粘接剂、全瓷材料过敏史。',
    oralExam: '愈合基台周围牙龈健康，袖口形态良好，咬合空间充足。',
    auxiliaryExam: '本次未复查影像。',
    diagnosis: '__ 牙 种植修复完成。',
    treatmentPlan: '戴冠完成，定期复查种植体周围骨水平。',
    treatment: '试戴种植全瓷冠，检查边缘密合度、咬合接触、邻接关系；调咬合、抛光；粘接 / 螺丝固位，清理粘接剂残留。',
    orders: '1. 初戴后如有轻度不适 1-2 周适应；\n2. 避免咬硬物（坚果、螃蟹等）；\n3. 使用牙线或特殊种植体清洁器清洁冠周围；\n4. 每 6-12 个月复查种植体周围骨水平与冠边缘；\n5. 注意：种植修复同样需要维护，并非一劳永逸。',
    notes: '修复完成，建议每 1 年拍摄根尖片复查。',
  },

  // ---------- 口腔修复学 ----------
  {
    name: '固定冠修复（牙体缺损/根管治疗后）', category: '口腔修复学',
    chiefComplaint: '__ 牙缺损 / 根管治疗后，要求冠修复。',
    presentIllness: '__ 牙因龋坏 / 隐裂 / 根管治疗后牙体大面积缺损，要求冠修复保护牙体并恢复外形。',
    pastHistory: '否认糖尿病、骨质疏松等影响修复的疾病；否认长期服用双膦酸盐。',
    allergies: '否认义齿材料、粘接剂过敏史。',
    oralExam: '__ 牙牙体缺损 / 根管治疗后，剩余牙体组织 ≥ 50%，牙周健康，咬合空间充足，口腔卫生一般。',
    auxiliaryExam: 'X 线示 __ 牙根管充填完好 / 牙体缺损范围，根尖周无明显异常。',
    diagnosis: '__ 牙 牙体缺损 / 根管治疗后，需冠修复。',
    treatmentPlan: '1. 牙体预备、取模；2. 制作临时冠；3. 试戴、戴入最终冠修复体。',
    treatment: '牙体预备（聚合度 2-5°，边缘肩台 / 深凹面），排龈，硅橡胶 / 聚醚橡胶双重取模，记录咬合关系，比色（VITA __ 色），制作临时冠粘接。',
    orders: '1. 临时冠避免咬硬物，脱落请及时复诊；\n2. 保持临时冠周围清洁，避免食物嵌塞；\n3. 1-2 周后试戴最终冠。',
    notes: '已说明冠修复方案（全瓷 / 烤瓷 / 全锆）优缺点、费用与疗程。',
  },
  {
    name: '固定桥修复（多牙缺失）', category: '口腔修复学',
    chiefComplaint: '__ 牙缺失 __ 月，邻牙健康，要求固定桥修复。',
    presentIllness: '__ 牙缺失 __ 月，缺牙区牙槽嵴丰满；邻牙（__ 牙）健康，牙体缺损 / 牙周健康；患者选择固定桥修复，不愿接受种植手术。',
    pastHistory: '否认糖尿病、骨质疏松等；否认长期服用双膦酸盐。',
    allergies: '否认义齿材料、粘接剂过敏史。',
    oralExam: '缺牙区牙槽嵴丰满度可，黏膜健康；基牙（__）冠部高度充足，牙周健康，无明显倾斜扭转。',
    auxiliaryExam: 'X 线示基牙根尖周健康，牙槽骨高度可。',
    diagnosis: '__ 牙缺失，__-__ 固定桥修复。',
    treatmentPlan: '1. 基牙牙体预备、取模；2. 试戴桥体；3. 永久粘接。',
    treatment: '__-__ 基牙牙体预备（基牙边缘肩台 / 深凹面，聚合度 2-5°），排龈，硅橡胶取模，咬合记录，比色，制作临时桥。',
    orders: '1. 临时桥避免咬硬物，脱落请及时复诊；\n2. 使用牙线清洁桥体下方；\n3. 1-2 周后试戴最终固定桥。',
    notes: '已说明固定桥需磨除邻牙，与种植修复方案对比供患者选择。',
  },
  {
    name: '瓷贴面修复（前牙美学）', category: '口腔修复学',
    chiefComplaint: '__ 前牙颜色 / 形态 / 排列不美观，要求贴面修复。',
    presentIllness: '__ 前牙因四环素牙 / 氟斑牙 / 轻度拥挤 / 间隙，影响美观，曾考虑正畸但不愿接受矫治器。',
    pastHistory: '否认系统性疾病；否认严重磨牙症。',
    allergies: '否认粘接剂、陶瓷材料过敏史。',
    oralExam: '__ 前牙颜色偏黄 / 偏暗 / 有白斑，间隙 __ mm / 轻度扭转；口腔卫生良好，牙龈健康。',
    auxiliaryExam: '微笑线照片与模拟效果图已展示；X 线示牙体 / 牙根无明显异常。',
    diagnosis: '__ 前牙美学缺陷。',
    treatmentPlan: '超薄瓷贴面修复（磨除量 ≤ 0.5 mm），共 __ 颗牙。',
    treatment: '牙体表面抛光、排龈，酸蚀（37% 磷酸 15-20s），涂布粘接剂，光固化。',
    orders: '1. 贴面粘接后 24 小时内避免咬硬物（坚果、螃蟹壳、骨头）；\n2. 避免用前牙开瓶盖或咬金属等硬物；\n3. 正常刷牙配合牙线清洁；\n4. 避免喝浓茶、咖啡、红酒等易染色饮品，或及时漱口；\n5. 6-12 个月复查。',
    notes: '已说明贴面修复需要磨除少量牙体组织，不可逆；已向患者说明磨牙症患者可能需要夜磨牙保护垫。',
  },

  // ---------- 口腔正畸学 ----------
  {
    name: '正畸-隐形矫治复诊', category: '口腔正畸学',
    chiefComplaint: '隐形矫治器第 __ 副复诊 / 更换新矫治器。',
    presentIllness: '隐形矫治器佩戴 __ 天，按计划复诊，检查牙齿移动效果。',
    pastHistory: '颞下颌关节无不适，口腔卫生良好。',
    allergies: '否认隐形矫治器材料过敏史。',
    oralExam: '__ 牙按预期移动 __ mm / 与预期略有偏差；戴用 __ 小时 / 日；附件完好 / 有脱落；咬合调整良好。',
    auxiliaryExam: '本次未复查影像。',
    diagnosis: '安氏 __ 类错咬合畸形（隐形矫治中）。',
    treatmentPlan: '继续按计划佩戴 __ 号矫治器 __ 天；如有偏差需重新设计方案。',
    treatment: '检查牙齿移动、附件状态、戴用时间，更换下一阶段矫治器；如有偏差记录并向厂家反馈。',
    orders: '1. 每 10-14 天更换下一副矫治器；\n2. 每日佩戴 ≥ 20 小时，进食时取下；\n3. 矫治器清洁：用软毛刷 + 清水 / 义齿清洁剂，避免热水；\n4. 如有附件脱落、矫治器破损及时复诊；\n5. 保持良好口腔卫生。',
    notes: '本次检查结果与预期 / 有偏差，已与厂家沟通调整方案。',
  },
  {
    name: '正畸-保持器佩戴与维护', category: '口腔正畸学',
    chiefComplaint: '正畸治疗结束，开始佩戴保持器。',
    presentIllness: '正畸固定矫治 __ 个月，牙列排齐、咬合关系良好，本次开始佩戴保持器。',
    pastHistory: '否认颞下颌关节疾病。',
    allergies: '否认保持器材料过敏史。',
    oralExam: '牙列整齐，咬合关系稳定，中线对齐，口腔卫生良好。',
    auxiliaryExam: '本次未复查影像。',
    diagnosis: '安氏 __ 类错咬合畸形（矫治完成）。',
    treatmentPlan: '佩戴 Hawley 保持器 / 透明压膜保持器，保持效果稳定。',
    treatment: '取模制作保持器，试戴调整，佩戴舒适。',
    orders: '1. 第一年：白天 + 夜晚全天佩戴（除进食），约 20 小时/天；\n2. 第二年：仅夜间佩戴；\n3. 第三年及以后：每周 2-3 次夜间佩戴；\n4. 保持器清洁：每日清水 / 软毛刷清洗，避免热水 / 酒精；\n5. 保持器丢失 / 损坏请及时复诊重新制作（可能需要重新取模）；\n6. 每 6-12 个月复诊检查保持效果。',
    notes: '已向患者说明正畸治疗结束后复发风险，保持器必须按要求长期佩戴。',
  },

  // ---------- 急诊 / 口腔外科 ----------
  {
    name: '牙外伤（冠折/脱位）急诊', category: '口腔外科',
    chiefComplaint: '__ 牙外伤 __ 小时，牙齿折断 / 松动 / 脱落。',
    presentIllness: '__ 小时前因摔倒 / 撞击 / 运动导致 __ 牙外伤，牙冠折断 / 松动 / 完全脱落；已自行捡起脱落牙并保存在牛奶 / 生理盐水中。',
    pastHistory: '否认高血压、糖尿病等系统疾病；无凝血功能障碍史。',
    allergies: '否认利多卡因、破伤风抗毒素过敏史。',
    oralExam: '__ 牙冠折 __ 型 / 部分 / 完全脱位 / 嵌入性脱位；松动度 __ 度；叩诊（__）；口腔黏膜 __；咬合关系基本正常 / 有干扰。',
    auxiliaryExam: '根尖片示 __ 牙根折 / 牙根发育 __ 完成 / 牙根吸收情况；排除根折。',
    diagnosis: '__ 牙 牙外伤（冠折 __ 型 / 脱位 __ 型）。',
    treatmentPlan: '1. 脱位牙尝试再植；2. 结扎固定 __ 周；3. 必要时根管治疗；4. 后续美学修复。',
    treatment: '2% 利多卡因局麻，脱位牙再植回牙槽窝，手指加压复位至正常咬合位置；使用钢丝 + 复合树脂 / 正畸托槽结扎固定于邻牙；根尖片确认位置；开放性伤口清创、缝合。',
    orders: '1. 咬紧棉卷 30 分钟；\n2. 固定期间避免患侧咀嚼，温凉软食；\n3. 24 小时内不刷牙、不漱口，氯己定含漱液漱口 7 天；\n4. 口服抗生素 5-7 天；\n5. 7-10 天拆线，2-4 周拆除固定；\n6. 后续随访：外伤后 1、3、6、12、24 个月复查牙根情况与牙髓活力。',
    notes: '已签署牙外伤知情同意书，已告知牙髓坏死、牙根吸收等远期并发症。',
  },
  {
    name: '急性牙周脓肿切开引流', category: '口腔外科',
    chiefComplaint: '__ 牙牙龈肿胀、跳痛 __ 天。',
    presentIllness: '__ 天前 __ 牙牙龈出现肿胀，逐渐增大，出现跳痛，影响咬合与咀嚼；已服用止痛药效果不佳。',
    pastHistory: '已有慢性牙周炎病史；血糖控制 __ / 需进一步检查。',
    allergies: '否认利多卡因、抗生素过敏史。',
    oralExam: '__ 牙牙龈局限性肿胀，牙龈表面发红、温度升高；有波动感；叩诊（+）；牙周袋深度 __ mm；患者伴 / 不伴面部肿胀。',
    auxiliaryExam: '根尖片示 __ 牙牙周膜间隙增宽 / 牙槽骨吸收。',
    diagnosis: '__ 牙 急性牙周脓肿。',
    treatmentPlan: '1. 切开引流、排出脓液；2. 牙周基础治疗；3. 全身抗生素控制急性炎症；4. 炎症控制后行系统牙周治疗。',
    treatment: '2% 利多卡因局麻，脓肿切开、钝性分离，充分引流脓液，生理盐水冲洗脓腔，放置碘甘油引流条，牙周袋内上药。',
    orders: '1. 脓肿切开后 1-2 天疼痛、肿胀逐渐缓解；\n2. 每日用氯己定含漱液漱口 3 次；\n3. 口服抗生素 __ 天（如阿莫西林 + 甲硝唑）；\n4. 脓腔引流条脱落请及时复诊；\n5. 炎症控制后行系统牙周基础治疗。',
    notes: '已告知血糖控制对牙周愈合的重要性，建议检查糖化血红蛋白。',
  },
  {
    name: '阻生智齿拔除（复杂/埋伏）', category: '口腔外科',
    chiefComplaint: '__ 阻生智齿反复冠周炎发作 / 压迫邻牙牙根，要求拔除。',
    presentIllness: '__ 阻生智齿冠周炎反复发作 __ 次，每次肿痛 __ 天；CBCT 示智齿压迫邻牙牙根。',
    pastHistory: '已控制急性炎症 1 周以上；否认高血压（< 140/90 mmHg）、糖尿病（< 7.8 mmol/L）；否认长期服用抗凝药物；术前已禁食、禁水 4 小时。',
    allergies: '否认利多卡因、抗生素过敏史。',
    oralExam: '术前消毒铺巾，麻醉生效；__ 阻生类型（近中水平 / 垂直高位 / 倒置低位）；开口度正常。',
    auxiliaryExam: 'CBCT 示牙根形态（融合 / 分叉）、与下牙槽神经管位置关系。',
    diagnosis: '__ 阻生智齿。',
    treatmentPlan: '翻瓣、去骨、劈冠 / 超声骨刀分根后分段拔除，缝合。',
    treatment: '2% 利多卡因 + 阿替卡因联合阻滞 / 浸润麻醉；切开、翻瓣；高速涡轮手机 / 超声骨刀去骨暴露牙体，劈冠 / 分根；牙挺挺出 / 牙钳拔出；刮除肉芽组织，生理盐水冲洗；龈瓣复位、缝合（可吸收 / 不可吸收）。',
    orders: '1. 术后 2 小时内不要进食进水，24 小时内不刷牙漱口；\n2. 口服抗生素 3-5 天（阿莫西林 + 甲硝唑）、止痛药（布洛芬 6 小时 1 次）；\n3. 冷敷 24 小时，温热敷 48 小时后；\n4. 温凉软食，避免拔牙侧咀嚼；\n5. 7-10 天拆线；\n6. 如出现下唇麻木（神经损伤）、张口受限明显、出血不止请及时复诊。',
    notes: '已签署阻生智齿拔除知情同意书，已告知下牙槽神经损伤、干槽症、邻牙损伤等风险。',
  },

  // ---------- 颞下颌关节 ----------
  {
    name: '颞下颌关节紊乱（TMD）初诊', category: '颞下颌关节病',
    chiefComplaint: '张闭口关节弹响 / 疼痛 __ 月，开口受限 __ 天。',
    presentIllness: '__ 月前出现颞下颌关节区弹响 / 疼痛，开口度逐渐减小 / 进食硬食物后加重；曾出现急性脱位 __ 次。',
    pastHistory: '否认类风湿关节炎、系统性红斑狼疮等结缔组织病；有磨牙 / 紧咬牙习惯；否认外伤史。',
    allergies: '否认药物过敏史。',
    oralExam: '开口度 __ 指（正常 3 指），开口型偏斜 __ 侧；双侧关节弹响 / 无弹响；关节区压痛（__ 侧）；咀嚼肌紧张（__ 侧咬肌 / 翼内肌）。',
    auxiliaryExam: '曲面断层片排除骨性病变；关节 CT / MRI 示髁突位置 __ / 关节盘移位 __。',
    diagnosis: '颞下颌关节紊乱综合征（__ 型）。',
    treatmentPlan: '1. 保守治疗为主：合板治疗 + 物理治疗；2. 肌松剂 + NSAIDs 对症；3. 避免大张口、硬食物。',
    treatment: '完成 TMD 专项检查与合板 / 物理治疗方案沟通，取模制作咬合板。',
    orders: '1. 避免大张口（打哈欠、咬苹果、看牙）；\n2. 避免进食硬食物、坚果、口香糖；\n3. 不要单侧咀嚼；\n4. 热敷关节区 15 分钟，每日 3 次；\n5. 佩戴咬合板（夜间佩戴 / 全天佩戴）；\n6. 2-4 周复查，必要时关节腔注射。',
    notes: '已说明 TMD 病因复杂，治疗以保守为主，手术为辅；需要患者配合改变不良习惯。',
  },

  // ---------- 预防保健 ----------
  {
    name: '儿童口腔预防保健（涂氟/窝沟封闭）', category: '预防保健科',
    chiefComplaint: '家长代诉：要求为儿童进行口腔涂氟 / 窝沟封闭 __ 颗牙。',
    presentIllness: '儿童 __ 岁，全口无龋 / 有 __ 颗乳牙龋坏；恒牙 __ 牙已萌出，窝沟较深，要求做窝沟封闭。',
    pastHistory: '出生体重正常，生长发育正常；无氟斑牙 / 高氟地区居住史；否认哮喘等气道敏感史。',
    allergies: '否认氟剂、材料过敏史。',
    oralExam: '口腔卫生良好 / 一般；恒牙 __ 牙完全萌出，窝沟深，未见明显龋坏；软组织健康。',
    auxiliaryExam: '（按需）根尖片排除早期龋坏。',
    diagnosis: '__ 牙窝沟深，适合封闭；__ 岁儿童，适合涂氟。',
    treatmentPlan: '窝沟封闭 __ 颗恒牙；全口涂氟 __ 次 / 半年。',
    treatment: '窝沟封闭：清洁牙面、酸蚀、涂布粘结剂、光固化、检查边缘；涂氟：氟泡沫 / 氟漆涂布牙面，儿童含漱 1 分钟后吐出。',
    orders: '1. 窝沟封闭后 2 小时内不要进食，24 小时内避免较硬、较黏食物；\n2. 涂氟后 30 分钟内不要进食饮水 / 漱口；\n3. 每天早晚刷牙，家长监督，配合使用牙线；\n4. 控制含糖食物与饮料摄入，避免含奶瓶入睡；\n5. 3-6 个月复查并再次涂氟；\n6. 每 6 个月做一次口腔检查。',
    notes: '已向家长说明窝沟封闭 / 涂氟的防龋效果，同时必须配合日常口腔护理。',
  },
];

async function ensureSpecialtyTemplates() {
  if (await db.meta.get(SPECIALTY_TEMPLATE_PACK_KEY)) return;
  const existingNames = new Set((await db.recordTemplates.toArray()).map((item) => item.name));
  const pending = SPECIALTY_TEMPLATES.filter((item) => !existingNames.has(item.name));
  const baseCount = await db.recordTemplates.count();
  const timestamp = nowIso();
  if (pending.length) {
    await db.recordTemplates.bulkAdd(pending.map((item, index) => ({
      ...item,
      id: createId('tpl'),
      tenantId: TENANT_ID,
      clinicId: CLINIC_ID,
      createdAt: timestamp,
      updatedAt: timestamp,
      syncVersion: 1,
      active: true,
      sortOrder: baseCount + index,
    })) as RecordTemplate[]);
  }
  await db.meta.put({ key: SPECIALTY_TEMPLATE_PACK_KEY, value: timestamp });
}

// 历史版本切换过导入标记，同一批专业模板可能被写入两次，导致列表出现同名重复。
// 按「名称」归并：每个专业模板名只保留最近更新的一条，其余删除；门诊手动新增的其他名称模板不受影响。
const SPECIALTY_TEMPLATE_DEDUPE_KEY = 'recordTemplatePack.specialty.dedupe.v2';

async function dedupeSpecialtyTemplates() {
  if (await db.meta.get(SPECIALTY_TEMPLATE_DEDUPE_KEY)) return;
  const names = new Set(SPECIALTY_TEMPLATES.map((item) => item.name));
  const all = await db.recordTemplates.toArray();
  const grouped = new Map<string, RecordTemplate[]>();
  for (const item of all) {
    if (!names.has(item.name)) continue;
    const list = grouped.get(item.name) ?? [];
    list.push(item);
    grouped.set(item.name, list);
  }
  const removeIds: string[] = [];
  grouped.forEach((list) => {
    if (list.length < 2) return;
    // 保留最近编辑的一条，避免丢掉门诊对模板内容的修改。
    const sorted = [...list].sort((a, b) => {
      const byUpdated = (b.updatedAt ?? '').localeCompare(a.updatedAt ?? '');
      return byUpdated !== 0 ? byUpdated : (b.createdAt ?? '').localeCompare(a.createdAt ?? '');
    });
    removeIds.push(...sorted.slice(1).map((item) => item.id));
  });
  if (removeIds.length) await db.recordTemplates.bulkDelete(removeIds);
  await db.meta.put({ key: SPECIALTY_TEMPLATE_DEDUPE_KEY, value: nowIso() });
}
