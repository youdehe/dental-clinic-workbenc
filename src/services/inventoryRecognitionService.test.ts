import 'fake-indexeddb/auto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CLINIC_ID, TENANT_ID, db } from '@/data/db';
import type { InventoryPhotoDraftFields } from '@/services/inventoryRecognitionService';
import {
  applyRecognitionRules, confirmInventoryPhotoDrafts, parseInventoryLabelText, recognitionSourceKey,
  type InventoryPhotoDraft,
} from '@/services/inventoryRecognitionService';
import { nowIso } from '@/services/id';

const ACTOR = 'test-user-photo-inbound';

const labelFields = (overrides: Partial<InventoryPhotoDraftFields> = {}): InventoryPhotoDraftFields => ({
  name: '', specification: '', unit: '', brand: '', manufacturer: '', approvalNo: '', barcode: '',
  category: 'MATERIAL', quantity: '1', batchNo: '', producedAt: '', expiryDate: '', supplier: '',
  documentNo: '', unitCost: '', note: '', ...overrides,
});

const draftOf = (overrides: Partial<InventoryPhotoDraft> = {}): InventoryPhotoDraft => {
  const base = labelFields({ name: '照片识别测试材料', unit: '瓶', quantity: '2', barcode: '6901234500011' });
  return {
    ...base,
    id: `draft-${Math.random().toString(36).slice(2, 8)}`,
    fileName: 'label.jpg',
    thumbnail: '',
    rawText: '',
    confidence: 85,
    recognizedBy: 'OCR',
    matchSource: 'NONE',
    trackBatch: false,
    appliedRule: false,
    needsReview: true,
    warnings: [],
    selected: true,
    original: { ...base },
    ...overrides,
  };
};

beforeAll(async () => {
  const timestamp = nowIso();
  await db.users.put({
    id: ACTOR, tenantId: TENANT_ID, clinicId: CLINIC_ID, createdAt: timestamp, updatedAt: timestamp,
    syncVersion: 1, name: '照片入库测试员', role: 'ADMIN', title: '管理员', active: true, initials: '照', color: '#000000',
  });
});

afterAll(async () => {
  await db.delete();
});

describe('照片识别文字解析', () => {
  it('从包装标签提取名称、规格、批号、效期、注册证和条码', () => {
    const result = parseInventoryLabelText([
      '产品名称：3M ESPE Single Bond Universal 通用粘结剂',
      '规格：5ml（41282）',
      '生产批号：20250301',
      '生产日期：2025-03-01',
      '有效期至：2028-02-28',
      '注册证编号：国械注进20163630001',
      '生产企业：3M Deutschland GmbH',
      '商品条码：6901234567890',
    ].join('\n'));

    expect(result.name).toBe('3M ESPE Single Bond Universal 通用粘结剂');
    expect(result.specification).toContain('5ml');
    expect(result.batchNo).toBe('20250301');
    expect(result.producedAt).toBe('2025-03-01');
    expect(result.expiryDate).toBe('2028-02-28');
    expect(result.approvalNo).toBe('国械注进20163630001');
    expect(result.manufacturer).toContain('3M Deutschland');
    expect(result.barcode).toBe('6901234567890');
    expect(result.category).toBe('MATERIAL');
  });

  it('不把批号、效期等说明行误当成材料名称', () => {
    const result = parseInventoryLabelText('有效期至：2028-02-28\n生产批号：20250301\n一次性使用无菌注射器');
    expect(result.name).toBe('一次性使用无菌注射器');
    expect(result.category).toBe('CONSUMABLE');
  });
});

describe('识别修正记忆', () => {
  it('再次识别到同一原文时自动套用上次确认的名称和单位', () => {
    const rule = {
      id: 'rule-1', tenantId: TENANT_ID, clinicId: CLINIC_ID, createdAt: nowIso(), updatedAt: nowIso(), syncVersion: 1,
      sourceKey: recognitionSourceKey('3M粘接剂'), kind: 'FIELD_CORRECTION' as const,
      rawText: '3M粘接剂',
      corrections: { name: '3M ESPE Single Bond Universal 通用粘结剂', unit: '瓶' },
      hitCount: 1,
    };
    const { fields, rule: matched } = applyRecognitionRules(labelFields({ name: '3M粘接剂' }), [rule]);
    expect(matched?.id).toBe('rule-1');
    expect(fields.name).toBe('3M ESPE Single Bond Universal 通用粘结剂');
    expect(fields.unit).toBe('瓶');
  });
});

describe('待确认清单确认入库', () => {
  it('确认后写入库存与流水，并把用户的修正保存为下次识别规则', async () => {
    const original = labelFields({
      name: '照片测试粘接剂 OCR 原文', unit: '瓶', barcode: '6901234500028', category: 'MATERIAL',
    });
    const draft = draftOf({
      ...original,
      name: '照片测试粘接剂',
      original,
      quantity: '3',
      batchNo: 'PHOTO-BATCH-1',
      expiryDate: '2099-12-31',
      trackBatch: true,
      selected: true,
    });

    const result = await confirmInventoryPhotoDrafts([draft], ACTOR);
    expect(result.failures).toHaveLength(0);
    expect(result.succeeded).toBe(1);

    const item = await db.inventoryItems.where('barcode').equals('6901234500028').first();
    expect(item?.name).toBe('照片测试粘接剂');
    expect(item?.stock).toBe(3);
    expect(item?.trackBatch).toBe(true);
    const movements = await db.inventoryMovements.where('itemId').equals(item!.id).toArray();
    expect(movements).toHaveLength(1);
    expect(movements[0]).toMatchObject({ type: 'IN', quantity: 3, batchNo: 'PHOTO-BATCH-1' });

    const rule = await db.inventoryRecognitionRules.where('sourceKey').equals(recognitionSourceKey(original.name)).first();
    expect(rule?.itemId).toBe(item?.id);
    expect(rule?.corrections).toMatchObject({ name: '照片测试粘接剂' });
  });

  it('缺少名称或数量时不写入库存，并返回逐项原因', async () => {
    const before = await db.inventoryItems.count();
    const missingName = draftOf({ name: '', original: labelFields({ name: '' }) });
    const badQuantity = draftOf({ name: '数量错误测试材料', quantity: '0' });

    const result = await confirmInventoryPhotoDrafts([missingName, badQuantity], ACTOR);
    expect(result.succeeded).toBe(0);
    expect(result.failures).toHaveLength(2);
    expect(result.failures[0].message).toContain('名称和单位');
    expect(result.failures[1].message).toContain('数量');
    expect(await db.inventoryItems.count()).toBe(before);
  });
});
