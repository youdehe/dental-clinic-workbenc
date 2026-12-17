import { CLINIC_ID, db } from '@/data/db';
import { VISIT_TYPE_LABELS } from '@/domain/labels';
import type {
  ConsentCategory, ConsentTemplate, Encounter, RecordFieldRule, RecordFieldSettings, RecordPhrase,
  RecordPhraseDirectory, RecordPhraseField, RecordTemplate, RecordTemplateCategory, RecordTemplateType, RecordTextField, VisitType,
} from '@/domain/types';
import { nowIso } from './id';
import { recordAudit } from './audit';
import { baseFields, BusinessError, queueUpsert, requireActor, requirePermission } from './repository';

export const RECORD_FIELD_KEYS: RecordTextField[] = [
  'chiefComplaint', 'presentIllness', 'pastHistory', 'allergies',
  'oralExam', 'auxiliaryExam', 'diagnosis',
  'treatmentPlan', 'treatment', 'orders', 'notes',
];

/** 患者就诊记录中的病历入口文案：有正文为“修改”，空白为“填写”。 */
export function hasVisitRecordContent(encounter: Encounter) {
  // 通过病历表单明确清空全部正文后，不被后续状态或处置摘要重新判定为已写。
  if (encounter.recordHasContent === false) return false;
  const hasClinicalText = RECORD_FIELD_KEYS.some((key) => key !== 'notes' && !!encounter[key]?.trim());
  // 旧数据的 notes 可能只是预约备注；只有病历入口保存过的备注才作为病历正文。
  return hasClinicalText || (!!encounter.recordWrittenAt && !!encounter.notes?.trim());
}

export const RECORD_FIELD_LABELS: Record<RecordTextField, string> = {
  chiefComplaint: '主诉',
  presentIllness: '现病史',
  pastHistory: '既往史',
  allergies: '过敏史',
  oralExam: '口腔检查',
  auxiliaryExam: '辅助检查',
  diagnosis: '诊断',
  treatmentPlan: '治疗方案',
  treatment: '处置',
  orders: '医嘱',
  notes: '备注',
};

export const RECORD_FIELD_PLACEHOLDERS: Record<RecordTextField, string> = {
  chiefComplaint: '患者本次主要诉求与症状',
  presentIllness: '起病时间、诱因、症状特点、发展过程与院外处理',
  pastHistory: '高血压、糖尿病、心脏病、凝血功能等系统疾病与用药史',
  allergies: '药物、材料等过敏情况；无则写明否认过敏史',
  oralExam: '牙位与口内检查所见，可从左侧牙位盘插入牙位',
  auxiliaryExam: '影像、化验等辅助检查结果',
  diagnosis: '完整诊断以正式报告或病历为准',
  treatmentPlan: '本次及后续治疗计划',
  treatment: '本次实际完成的处置内容',
  orders: '术后注意事项、复诊与用药交代',
  notes: '内部备注，患者端不可见',
};

export const DEFAULT_RECORD_FIELD_SETTINGS: RecordFieldSettings = {
  fields: {
    chiefComplaint: { visible: true, requiredOnComplete: false },
    presentIllness: { visible: true, requiredOnComplete: false },
    pastHistory: { visible: true, requiredOnComplete: false },
    allergies: { visible: true, requiredOnComplete: false },
    oralExam: { visible: true, requiredOnComplete: false },
    auxiliaryExam: { visible: true, requiredOnComplete: false },
    diagnosis: { visible: true, requiredOnComplete: false },
    treatmentPlan: { visible: true, requiredOnComplete: false },
    treatment: { visible: true, requiredOnComplete: false },
    orders: { visible: true, requiredOnComplete: false },
    notes: { visible: true, requiredOnComplete: false },
  },
};

/** 病历字段规则按就诊类型分别维护，列表顺序与设置页左侧「病历类型」一致。 */
export const RECORD_FIELD_VISIT_TYPES: VisitType[] = ['NEW', 'FOLLOW_UP', 'EMERGENCY', 'HYGIENE'];
export type FieldRulesByVisitType = Record<VisitType, Record<RecordTextField, RecordFieldRule>>;

/** 旧版固定分类，仅作为模板类型表为空时的兜底选项。 */
export const RECORD_TEMPLATE_CATEGORIES: RecordTemplateCategory[] = ['初诊', '复诊', '急诊', '牙周', '修复', '其他'];
export const CONSENT_CATEGORIES: ConsentCategory[] = [
  '治疗通用', '拔牙', '根管', '种植', '正畸', '牙周', '修复',
  '儿童治疗', '美白', '麻醉', '口腔手术', '其他',
];

function clean(value?: string) {
  return value?.trim() || undefined;
}

function required(value: string, label: string, max: number) {
  const result = value.trim();
  if (!result) throw new BusinessError('RECORD_SETTING_REQUIRED', `请填写${label}。`);
  if (result.length > max) throw new BusinessError('RECORD_SETTING_TOO_LONG', `${label}不能超过 ${max} 个字符。`);
  return result;
}

async function assertAdmin(actorId: string) {
  await requirePermission(actorId, 'action.recordSettingsManage', '仅门诊管理员或被单独授权的员工可修改病历、词条、字段与同意书设置。');
}

async function saveConfig<T extends { id: string; updatedAt: string; syncVersion: number }>(
  table: 'recordTemplates' | 'recordTemplateTypes' | 'recordPhrases' | 'consentTemplates',
  input: { id?: string },
  actorId: string,
  entityType: string,
  summary: string,
  values: Omit<T, 'id' | 'tenantId' | 'clinicId' | 'createdAt' | 'updatedAt' | 'syncVersion'>,
) {
  await assertAdmin(actorId);
  const timestamp = nowIso();
  return db.transaction('rw', [db[table], db.outbox, db.auditEvents], async () => {
    const before = input.id ? await db[table].get(input.id) as T | undefined : undefined;
    if (input.id && !before) throw new BusinessError('RECORD_SETTING_NOT_FOUND', '要修改的配置不存在。');
    const saved = before ? {
      ...before,
      ...values,
      updatedAt: timestamp,
      syncVersion: before.syncVersion + 1,
    } as T : {
      ...baseFields(),
      ...values,
    } as unknown as T;
    await (db[table] as any).put(saved);
    await queueUpsert(entityType, saved);
    await recordAudit({
      actorId,
      action: before ? 'UPDATE' : 'CREATE',
      entityType,
      entityId: saved.id,
      summary: `${before ? '编辑' : '新增'}${summary}`,
      before,
      after: saved,
    });
    return saved;
  });
}

export interface RecordTemplateInput {
  id?: string;
  name: string;
  category: RecordTemplateCategory;
  chiefComplaint?: string;
  presentIllness?: string;
  pastHistory?: string;
  allergies?: string;
  oralExam?: string;
  auxiliaryExam?: string;
  diagnosis?: string;
  treatmentPlan?: string;
  treatment?: string;
  orders?: string;
  notes?: string;
  active: boolean;
}

export async function saveRecordTemplate(input: RecordTemplateInput, actorId: string) {
  const name = required(input.name, '模板名称', 60);
  const category = required(input.category, '模板类型', 30);
  const typeCount = await db.recordTemplateTypes.count();
  if (typeCount > 0 && !(await db.recordTemplateTypes.filter((item) => item.name === category).first())) {
    throw new BusinessError('TEMPLATE_CATEGORY_INVALID', '请选择有效的模板类型。');
  }
  const contents = Object.fromEntries(
    RECORD_FIELD_KEYS.map((key) => [key, clean(input[key])]),
  ) as Record<RecordTextField, string | undefined>;
  if (!Object.values(contents).some(Boolean)) throw new BusinessError('TEMPLATE_CONTENT_REQUIRED', '至少填写一个病历字段内容。');
  for (const [key, value] of Object.entries(contents)) {
    if (value && value.length > 4000) throw new BusinessError('TEMPLATE_CONTENT_LONG', `${RECORD_FIELD_LABELS[key as RecordTextField]}不能超过 4000 个字符。`);
  }
  const count = await db.recordTemplates.count();
  return saveConfig<RecordTemplate>('recordTemplates', input, actorId, 'RecordTemplate', `病历模板「${name}」`, {
    name, category, ...contents, active: input.active,
    sortOrder: input.id ? (await db.recordTemplates.get(input.id))?.sortOrder ?? count : count,
  });
}

export interface RecordTemplateTypeInput {
  id?: string;
  name: string;
}

/** 新增或重命名模板类型；改名时同步迁移该类型下模板的分类，避免模板失去归类。 */
export async function saveRecordTemplateType(input: RecordTemplateTypeInput, actorId: string): Promise<RecordTemplateType> {
  await assertAdmin(actorId);
  return db.transaction('rw', [db.recordTemplateTypes, db.recordTemplates, db.outbox, db.auditEvents], async () => {
    const name = required(input.name, '模板类型', 30);
    const duplicated = await db.recordTemplateTypes.filter((item) => item.name === name && item.id !== input.id).first();
    if (duplicated) throw new BusinessError('TEMPLATE_TYPE_DUPLICATED', `已存在模板类型「${name}」，请直接编辑该类型。`);
    const before = input.id ? await db.recordTemplateTypes.get(input.id) : undefined;
    if (input.id && !before) throw new BusinessError('TEMPLATE_TYPE_NOT_FOUND', '模板类型不存在，可能已被删除。');
    const timestamp = nowIso();
    const saved: RecordTemplateType = before
      ? { ...before, name, updatedAt: timestamp, syncVersion: before.syncVersion + 1 }
      : { ...baseFields(), name, sortOrder: await db.recordTemplateTypes.count() };
    await db.recordTemplateTypes.put(saved);
    await queueUpsert('RecordTemplateType', saved);

    let movedCount = 0;
    if (before && before.name !== name) {
      const affected = await db.recordTemplates.filter((item) => item.category === before.name).toArray();
      if (affected.length) {
        await db.recordTemplates.bulkPut(affected.map((item) => ({
          ...item, category: name, updatedAt: timestamp, syncVersion: item.syncVersion + 1,
        })));
        movedCount = affected.length;
      }
    }
    await recordAudit({
      actorId,
      action: before ? 'UPDATE' : 'CREATE',
      entityType: 'RecordTemplateType',
      entityId: saved.id,
      summary: `${before ? '编辑' : '新增'}病历模板类型「${name}」${movedCount ? `，同步更新 ${movedCount} 个模板的分类` : ''}`,
      before,
      after: saved,
    });
    return saved;
  });
}

export async function deleteRecordTemplateType(id: string, actorId: string): Promise<void> {
  await assertAdmin(actorId);
  await db.transaction('rw', [db.recordTemplateTypes, db.recordTemplates, db.outbox, db.auditEvents], async () => {
    const before = await db.recordTemplateTypes.get(id);
    if (!before) throw new BusinessError('TEMPLATE_TYPE_NOT_FOUND', '模板类型不存在，可能已被删除。');
    const used = await db.recordTemplates.filter((item) => item.category === before.name).count();
    if (used > 0) throw new BusinessError('TEMPLATE_TYPE_IN_USE', `该类型下还有 ${used} 个模板，请先删除或修改这些模板的类型。`);
    await db.recordTemplateTypes.delete(id);
    await db.outbox.add({
      ...baseFields(),
      entityType: 'RecordTemplateType',
      entityId: id,
      operation: 'DELETE',
      payload: before,
      attemptCount: 0,
      status: 'PENDING',
    });
    await recordAudit({
      actorId, action: 'DELETE', entityType: 'RecordTemplateType', entityId: id,
      summary: `删除病历模板类型「${before.name}」`, before, after: undefined,
    });
  });
}

export async function deleteRecordTemplate(id: string, actorId: string): Promise<void> {
  await assertAdmin(actorId);
  await db.transaction('rw', [db.recordTemplates, db.outbox, db.auditEvents], async () => {
    const before = await db.recordTemplates.get(id);
    if (!before) throw new BusinessError('RECORD_SETTING_NOT_FOUND', '模板不存在，可能已被删除。');
    await db.recordTemplates.delete(id);
    await db.outbox.add({
      ...baseFields(),
      entityType: 'RecordTemplate',
      entityId: id,
      operation: 'DELETE',
      payload: before,
      attemptCount: 0,
      status: 'PENDING',
    });
    await recordAudit({
      actorId, action: 'DELETE', entityType: 'RecordTemplate', entityId: id,
      summary: `删除病历模板「${before.name}」`, before, after: undefined,
    });
  });
}

export interface RecordPhraseInput {
  id?: string;
  field: RecordPhraseField;
  category: string;
  content: string;
  active: boolean;
}

function assertPhraseField(field: RecordPhraseField) {
  if (field !== 'all' && !RECORD_FIELD_KEYS.includes(field)) {
    throw new BusinessError('PHRASE_FIELD_INVALID', '请选择词条适用字段。');
  }
}

export interface RecordPhraseDirectoryInput {
  id?: string;
  field: RecordPhraseField;
  name: string;
}

/** 新增或重命名词条目录；改名时同步迁移目录下词条的分类，避免词条失去归类。 */
export async function saveRecordPhraseDirectory(input: RecordPhraseDirectoryInput, actorId: string): Promise<RecordPhraseDirectory> {
  await assertAdmin(actorId);
  return db.transaction('rw', [db.recordPhraseDirectories, db.recordPhrases, db.outbox, db.auditEvents], async () => {
    assertPhraseField(input.field);
    const name = required(input.name, '目录名称', 30);
    const duplicated = await db.recordPhraseDirectories.filter((item) => item.field === input.field && item.name === name && item.id !== input.id).first();
    if (duplicated) throw new BusinessError('PHRASE_DIRECTORY_DUPLICATED', `该字段下已存在目录「${name}」，请直接编辑该目录。`);
    const before = input.id ? await db.recordPhraseDirectories.get(input.id) : undefined;
    if (input.id && !before) throw new BusinessError('PHRASE_DIRECTORY_NOT_FOUND', '词条目录不存在，可能已被删除。');
    if (before && before.field !== input.field) throw new BusinessError('PHRASE_DIRECTORY_FIELD_LOCKED', '目录所属字段不可修改，请在新字段下另建目录。');
    const timestamp = nowIso();
    const saved: RecordPhraseDirectory = before
      ? { ...before, name, updatedAt: timestamp, syncVersion: before.syncVersion + 1 }
      : {
        ...baseFields(), field: input.field, name,
        sortOrder: await db.recordPhraseDirectories.filter((item) => item.field === input.field).count(),
      };
    await db.recordPhraseDirectories.put(saved);
    await queueUpsert('RecordPhraseDirectory', saved);

    let movedCount = 0;
    if (before && before.name !== name) {
      const affected = await db.recordPhrases.filter((item) => item.field === before.field && item.category === before.name).toArray();
      if (affected.length) {
        await db.recordPhrases.bulkPut(affected.map((item) => ({
          ...item, category: name, updatedAt: timestamp, syncVersion: item.syncVersion + 1,
        })));
        movedCount = affected.length;
      }
    }
    await recordAudit({
      actorId,
      action: before ? 'UPDATE' : 'CREATE',
      entityType: 'RecordPhraseDirectory',
      entityId: saved.id,
      summary: `${before ? '编辑' : '新增'}词条目录「${name}」${movedCount ? `，同步更新 ${movedCount} 条词条的目录` : ''}`,
      before,
      after: saved,
    });
    return saved;
  });
}

export async function deleteRecordPhraseDirectory(id: string, actorId: string): Promise<void> {
  await assertAdmin(actorId);
  await db.transaction('rw', [db.recordPhraseDirectories, db.recordPhrases, db.outbox, db.auditEvents], async () => {
    const before = await db.recordPhraseDirectories.get(id);
    if (!before) throw new BusinessError('PHRASE_DIRECTORY_NOT_FOUND', '词条目录不存在，可能已被删除。');
    const used = await db.recordPhrases.filter((item) => item.field === before.field && item.category === before.name).count();
    if (used > 0) throw new BusinessError('PHRASE_DIRECTORY_IN_USE', `该目录下还有 ${used} 条词条，请先删除这些词条后再删除目录。`);
    await db.recordPhraseDirectories.delete(id);
    await db.outbox.add({
      ...baseFields(),
      entityType: 'RecordPhraseDirectory',
      entityId: id,
      operation: 'DELETE',
      payload: before,
      attemptCount: 0,
      status: 'PENDING',
    });
    await recordAudit({
      actorId, action: 'DELETE', entityType: 'RecordPhraseDirectory', entityId: id,
      summary: `删除词条目录「${before.name}」`, before, after: undefined,
    });
  });
}

/** 为历史词条补齐目录记录；幂等，只补建缺失目录，不改动词条内容。 */
export async function syncPhraseDirectories(): Promise<void> {
  const [phrases, directories] = await Promise.all([db.recordPhrases.toArray(), db.recordPhraseDirectories.toArray()]);
  if (!phrases.length) return;
  const existing = new Set(directories.map((item) => `${item.field}|${item.name}`));
  const counters = new Map<RecordPhraseField, number>();
  directories.forEach((item) => counters.set(item.field, Math.max(counters.get(item.field) ?? 0, item.sortOrder + 1)));
  const missing: RecordPhraseDirectory[] = [];
  for (const phrase of phrases) {
    const key = `${phrase.field}|${phrase.category}`;
    if (existing.has(key)) continue;
    existing.add(key);
    missing.push({ ...baseFields(), field: phrase.field, name: phrase.category, sortOrder: counters.get(phrase.field) ?? 0 });
    counters.set(phrase.field, (counters.get(phrase.field) ?? 0) + 1);
  }
  if (missing.length) await db.recordPhraseDirectories.bulkPut(missing);
}

export async function saveRecordPhrase(input: RecordPhraseInput, actorId: string) {
  const content = required(input.content, '词条内容', 500);
  const category = required(input.category, '词条分类', 30);
  assertPhraseField(input.field);
  const directory = await db.recordPhraseDirectories.filter((item) => item.field === input.field && item.name === category).first();
  if (!directory) await saveRecordPhraseDirectory({ field: input.field, name: category }, actorId);
  const siblings = await db.recordPhrases.filter((item) => item.field === input.field && item.category === category).count();
  return saveConfig<RecordPhrase>('recordPhrases', input, actorId, 'RecordPhrase', `病历词条「${content.slice(0, 30)}」`, {
    field: input.field, category, content, active: input.active,
    sortOrder: input.id ? (await db.recordPhrases.get(input.id))?.sortOrder ?? siblings : siblings,
  });
}

export async function deleteRecordPhrase(id: string, actorId: string): Promise<void> {
  await assertAdmin(actorId);
  await db.transaction('rw', [db.recordPhrases, db.outbox, db.auditEvents], async () => {
    const before = await db.recordPhrases.get(id);
    if (!before) throw new BusinessError('RECORD_SETTING_NOT_FOUND', '词条不存在，可能已被删除。');
    await db.recordPhrases.delete(id);
    await db.outbox.add({
      ...baseFields(),
      entityType: 'RecordPhrase',
      entityId: id,
      operation: 'DELETE',
      payload: before,
      attemptCount: 0,
      status: 'PENDING',
    });
    await recordAudit({
      actorId, action: 'DELETE', entityType: 'RecordPhrase', entityId: id,
      summary: `删除病历词条「${before.content.slice(0, 30)}」`, before, after: undefined,
    });
  });
}

export interface ConsentTemplateInput {
  id?: string;
  name: string;
  category: ConsentCategory;
  version: string;
  content: string;
  active: boolean;
  sourcePages?: number[];
  sourceFileName?: string;
  recognitionMethod?: ConsentTemplate['recognitionMethod'];
  reviewStatus?: ConsentTemplate['reviewStatus'];
  brandCleaned?: boolean;
  categoryDefault?: boolean;
}

export async function saveConsentTemplate(input: ConsentTemplateInput, actorId: string) {
  const name = required(input.name, '同意书名称', 80);
  const version = required(input.version, '版本号', 20);
  const content = required(input.content, '同意书正文', 30000);
  if (!CONSENT_CATEGORIES.includes(input.category)) throw new BusinessError('CONSENT_CATEGORY_INVALID', '请选择有效的同意书分类。');
  const recognitionMethod = input.recognitionMethod ?? 'MANUAL';
  const reviewStatus = input.reviewStatus ?? (recognitionMethod === 'OCR' ? 'DRAFT' : 'REVIEWED');
  if (input.active && reviewStatus !== 'REVIEWED') {
    throw new BusinessError('CONSENT_REVIEW_REQUIRED', '请先对照原件完成复核，再启用该同意书草稿。');
  }
  return saveConfig<ConsentTemplate>('consentTemplates', input, actorId, 'ConsentTemplate', `知情同意书「${name}」`, {
    name, category: input.category, version, content, active: input.active,
    sourcePages: input.sourcePages,
    sourceFileName: input.sourceFileName,
    recognitionMethod,
    reviewStatus,
    brandCleaned: input.brandCleaned ?? false,
    categoryDefault: input.categoryDefault ?? false,
  });
}

/**
 * 同一分类只保留一份默认同意书：设为默认时自动取消同分类的其他默认，取消则直接清除。
 * 仅调整默认标记，不改正文、复核状态和启用状态。
 */
export async function setConsentCategoryDefault(templateId: string, categoryDefault: boolean, actorId: string) {
  await assertAdmin(actorId);
  const target = await db.consentTemplates.get(templateId);
  if (!target) throw new BusinessError('CONSENT_NOT_FOUND', '该同意书已被删除，请刷新后重试。');
  return db.transaction('rw', [db.consentTemplates, db.outbox, db.auditEvents], async () => {
    const timestamp = nowIso();
    const sameCategory = await db.consentTemplates.where('category').equals(target.category).toArray();
    let changed = 0;
    for (const before of sameCategory) {
      const want = before.id === target.id ? categoryDefault : false;
      if (!!before.categoryDefault === want) continue;
      const after: ConsentTemplate = {
        ...before, categoryDefault: want, updatedAt: timestamp, syncVersion: before.syncVersion + 1,
      };
      await db.consentTemplates.put(after);
      await queueUpsert('ConsentTemplate', after);
      await recordAudit({
        actorId, action: 'UPDATE', entityType: 'ConsentTemplate', entityId: before.id,
        summary: want ? `将知情同意书「${before.name}」设为「${before.category}」分类默认` : `取消知情同意书「${before.name}」的分类默认`,
        before, after,
      });
      changed += 1;
    }
    return { changed };
  });
}

export type ConsentBatchStatusAction = 'REVIEW_ENABLE' | 'ENABLE' | 'DISABLE';
/** 批量变更仅处理复核/启停状态，不修改正文；所有条目在同一事务内写入并逐份审计。 */
export async function batchUpdateConsentStatus(ids: string[], action: ConsentBatchStatusAction, actorId: string) {
  await assertAdmin(actorId);
  const uniqueIds = [...new Set(ids)];
  if (!uniqueIds.length) throw new BusinessError('CONSENT_BATCH_EMPTY', '请先选择需要操作的同意书。');
  return db.transaction('rw', [db.consentTemplates, db.outbox, db.auditEvents], async () => {
    const selected = await db.consentTemplates.bulkGet(uniqueIds);
    if (selected.some((item) => !item)) throw new BusinessError('CONSENT_BATCH_NOT_FOUND', '部分同意书已被删除，请刷新后重新选择。');
    const items = selected as ConsentTemplate[];
    if (action === 'ENABLE' && items.some((item) => item.reviewStatus === 'DRAFT')) {
      throw new BusinessError('CONSENT_BATCH_REVIEW_REQUIRED', '所选内容包含待复核草稿，不能绕过复核直接启用。');
    }
    const timestamp = nowIso();
    let changed = 0;
    for (const before of items) {
      const reviewStatus = action === 'REVIEW_ENABLE' ? 'REVIEWED' : before.reviewStatus;
      const active = action === 'DISABLE' ? false : action === 'ENABLE' || action === 'REVIEW_ENABLE' ? true : before.active;
      if (before.reviewStatus === reviewStatus && before.active === active) continue;
      const after: ConsentTemplate = {
        ...before, reviewStatus, active, updatedAt: timestamp, syncVersion: before.syncVersion + 1,
      };
      await db.consentTemplates.put(after);
      await queueUpsert('ConsentTemplate', after);
      await recordAudit({
        actorId, action: 'UPDATE', entityType: 'ConsentTemplate', entityId: before.id,
        summary: `${action === 'REVIEW_ENABLE' ? '批量复核并启用' : action === 'ENABLE' ? '批量启用' : '批量停用'}知情同意书「${before.name}」`,
        before, after,
      });
      changed += 1;
    }
    return { selected: items.length, changed };
  });
}

export async function saveRecordFieldSettings(rules: FieldRulesByVisitType, actorId: string) {
  await assertAdmin(actorId);
  for (const visitType of RECORD_FIELD_VISIT_TYPES) {
    const typeRules = rules[visitType];
    const typeLabel = `${VISIT_TYPE_LABELS[visitType]}病历`;
    for (const key of RECORD_FIELD_KEYS) {
      const rule = typeRules?.[key];
      if (!rule || typeof rule.visible !== 'boolean' || typeof rule.requiredOnComplete !== 'boolean') {
        throw new BusinessError('FIELD_SETTING_INVALID', `${typeLabel}的病历字段配置不完整。`);
      }
      if (!rule.visible && rule.requiredOnComplete) {
        throw new BusinessError('FIELD_REQUIRED_HIDDEN', `${typeLabel}中隐藏的${RECORD_FIELD_LABELS[key]}不能同时设为完成就诊必填。`);
      }
    }
    if (RECORD_FIELD_KEYS.every((key) => !typeRules[key].visible)) {
      throw new BusinessError('ALL_FIELDS_HIDDEN', `${typeLabel}至少保留一个可见的病历文本字段。`);
    }
  }
  const settings: RecordFieldSettings = { fields: rules.NEW, byVisitType: rules };
  return db.transaction('rw', [db.clinics, db.outbox, db.auditEvents], async () => {
    const clinic = await db.clinics.get(CLINIC_ID);
    if (!clinic) throw new BusinessError('CLINIC_NOT_FOUND', '门诊配置不存在。');
    const updated = { ...clinic, recordFieldSettings: settings, updatedAt: nowIso(), syncVersion: clinic.syncVersion + 1 };
    await db.clinics.put(updated);
    await queueUpsert('Clinic', updated);
    await recordAudit({
      actorId, action: 'UPDATE', entityType: 'Clinic', entityId: clinic.id,
      summary: '更新各就诊类型的病历字段显示与完成就诊必填规则', before: clinic.recordFieldSettings, after: settings,
    });
    return updated;
  });
}

/** 读取全部就诊类型的字段规则；旧数据只有通用规则时按通用规则回填。 */
export function getFieldRulesByVisitType(clinic?: { recordFieldSettings?: RecordFieldSettings }): FieldRulesByVisitType {
  const saved = clinic?.recordFieldSettings;
  return Object.fromEntries(RECORD_FIELD_VISIT_TYPES.map((visitType) => [visitType,
    Object.fromEntries(RECORD_FIELD_KEYS.map((key) => [key, {
      visible: saved?.byVisitType?.[visitType]?.[key]?.visible ?? saved?.fields?.[key]?.visible ?? true,
      requiredOnComplete: saved?.byVisitType?.[visitType]?.[key]?.requiredOnComplete
        ?? saved?.fields?.[key]?.requiredOnComplete ?? false,
    }])),
  ])) as FieldRulesByVisitType;
}

export function getRecordFieldSettings(
  clinic?: { recordFieldSettings?: RecordFieldSettings },
  visitType: VisitType = 'NEW',
): RecordFieldSettings {
  const rules = getFieldRulesByVisitType(clinic);
  return { fields: rules[visitType], byVisitType: rules };
}

export function applyTemplateText(text: string, variables: { patientName?: string; date?: string; dentistName?: string }) {
  return text
    .replaceAll('{{患者姓名}}', variables.patientName || '患者')
    .replaceAll('{{日期}}', variables.date || new Date().toISOString().slice(0, 10))
    .replaceAll('{{医生}}', variables.dentistName || '接诊医生');
}
