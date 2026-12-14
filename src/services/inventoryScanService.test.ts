import 'fake-indexeddb/auto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CLINIC_ID, TENANT_ID, db } from '@/data/db';
import { nowIso } from './id';
import { saveMaterial } from './materialCatalogService';
import { findInventoryByScanCode, saveInventoryItem, scanInbound, searchScanMaterials } from './inventoryService';

const ACTOR = 'test-user-inventory-scan';
const BARCODE = '6901234567890';

beforeAll(async () => {
  const timestamp = nowIso();
  await db.users.put({
    id: ACTOR, tenantId: TENANT_ID, clinicId: CLINIC_ID, createdAt: timestamp, updatedAt: timestamp,
    syncVersion: 1, name: '库房测试员', role: 'ADMIN', title: '管理员', active: true, initials: '库', color: '#000000',
  });
});

afterAll(async () => {
  await db.delete();
});

describe('扫码入库调取库房材料', () => {
  it('目录有条码但未建库存档案时，识别材料并在首次入库时建档', async () => {
    const material = await saveMaterial({
      name: '扫码测试光固化树脂',
      barcode: BARCODE,
      category: 'MATERIAL',
      specification: 'A2 4g/支',
      unit: '支',
      brand: '测试品牌',
      manufacturer: '测试医疗器械有限公司',
      approvalNo: '国械注测20260001',
      supplier: '目录默认供应商',
      active: true,
    }, ACTOR);

    const lookup = await findInventoryByScanCode(BARCODE);
    expect(lookup?.source).toBe('MATERIAL');
    expect(lookup?.item).toBeUndefined();
    expect(lookup?.material?.id).toBe(material.id);

    const candidates = await searchScanMaterials('A2 4g');
    expect(candidates.some((entry) => entry.material?.id === material.id)).toBe(true);

    const first = await scanInbound({
      code: BARCODE,
      materialId: material.id,
      quantity: 3,
      actorId: ACTOR,
      batchNo: 'SCAN-BATCH-1',
      expiryDate: '2099-12-31',
      producedAt: '2026-12-01',
      documentNo: 'SCAN-DOC-1',
      supplier: '本次到货供应商',
    });

    expect(first.createdItem).toBe(true);
    expect(first.item.stock).toBe(3);
    expect(first.item.barcode).toBe(BARCODE);
    expect(first.item.specification).toBe('A2 4g/支');
    expect(first.item.brand).toBe('测试品牌');
    expect(first.item.manufacturer).toBe('测试医疗器械有限公司');
    expect(first.item.approvalNo).toBe('国械注测20260001');

    const linkedMaterial = await db.materialCatalog.get(material.id);
    expect(linkedMaterial?.syncedItemId).toBe(first.item.id);

    const movements = await db.inventoryMovements.where('itemId').equals(first.item.id).toArray();
    expect(movements).toHaveLength(1);
    expect(movements[0]).toMatchObject({
      type: 'IN', quantity: 3, stockBefore: 0, stockAfter: 3,
      documentNo: 'SCAN-DOC-1', supplier: '本次到货供应商',
    });

    const second = await scanInbound({
      code: BARCODE,
      materialId: material.id,
      itemId: first.item.id,
      quantity: 2,
      actorId: ACTOR,
      batchNo: 'SCAN-BATCH-1',
      expiryDate: '2099-12-31',
    });
    expect(second.createdItem).toBe(false);
    expect(second.item.id).toBe(first.item.id);
    expect(second.item.stock).toBe(5);
    expect(await db.inventoryItems.count()).toBe(1);
    expect(await db.inventoryMovements.where('itemId').equals(first.item.id).count()).toBe(2);

    const byBarcode = await findInventoryByScanCode(BARCODE);
    expect(byBarcode?.item?.id).toBe(first.item.id);
    expect(byBarcode?.matchedBy).toBe('BARCODE');
  });

  it('兼容粘接/粘结、3M 品牌连写和英文商品名，并避免品牌+用途误召回', async () => {
    const bond = await saveMaterial({
      name: '3M ESPE Single Bond Universal 通用粘结剂',
      category: 'MATERIAL',
      specification: '5ml（41282）',
      unit: '瓶',
      brand: '3M ESPE',
      manufacturer: '3M Deutschland GmbH',
      active: true,
    }, ACTOR);
    await saveMaterial({
      name: '3M 一次性丁腈手套',
      category: 'CONSUMABLE',
      specification: 'M 码',
      unit: '盒',
      brand: '3M',
      active: true,
    }, ACTOR);

    for (const keyword of ['粘接剂', '3M粘接剂', '3M 粘结剂', '3M的粘接剂', 'Single Bond']) {
      const results = await searchScanMaterials(keyword);
      expect(results.some((entry) => entry.material?.id === bond.id), keyword).toBe(true);
    }

    const combined = await searchScanMaterials('3M粘接剂');
    expect(combined.some((entry) => entry.material?.name.includes('丁腈手套'))).toBe(false);
    expect(combined[0]?.material?.id).toBe(bond.id);
  });

  it('已有库存档案缺少规格时，扫码自动补入唯一匹配的目录资料但不覆盖已维护值', async () => {
    const material = await saveMaterial({
      name: '扫码测试丁香油',
      category: 'MATERIAL',
      specification: '20ml/瓶',
      unit: '瓶',
      manufacturer: '目录厂家',
      active: true,
    }, ACTOR);
    const item = await saveInventoryItem({
      sku: 'SCAN-EXISTING-1',
      name: '扫码测试丁香油',
      category: 'MATERIAL',
      unit: '瓶',
      manufacturer: '门诊已核对厂家',
      lowStockThreshold: 1,
      expiryWarnDays: 90,
      trackBatch: false,
    }, ACTOR);

    const result = await scanInbound({
      code: 'SCAN-EXISTING-1',
      itemId: item.id,
      quantity: 1,
      actorId: ACTOR,
    });

    expect(result.item.specification).toBe('20ml/瓶');
    expect(result.item.manufacturer).toBe('门诊已核对厂家');
    expect(result.item.stock).toBe(1);
    const linked = await db.materialCatalog.get(material.id);
    expect(linked?.syncedItemId).toBe(item.id);
  });
});
