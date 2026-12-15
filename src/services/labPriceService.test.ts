import 'fake-indexeddb/auto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CLINIC_ID, TENANT_ID, db } from '@/data/db';
import { nowIso } from './id';
import { importLabFactoryPrices } from './labPriceService';

const ACTOR = 'test-lab-price-importer';
const FACTORY = 'test-price-factory';

beforeAll(async () => {
  const timestamp = nowIso();
  await db.users.put({
    id: ACTOR, tenantId: TENANT_ID, clinicId: CLINIC_ID,
    createdAt: timestamp, updatedAt: timestamp, syncVersion: 1,
    name: '测试价目导入员', role: 'DENTIST', title: '医师', active: true, initials: '价', color: '#000000',
  });
});

afterAll(async () => {
  await db.delete();
});

describe('加工厂价目批量导入', () => {
  it('新增和同名更新使用现有价目规则，并记录导入来源', async () => {
    const first = await importLabFactoryPrices(FACTORY, [
      { itemName: '测试全冠', unitPriceFen: 80000, unit: '颗', note: '旧备注' },
      { itemName: '测试保持器', unitPriceFen: 15000, unit: '副' },
    ], ACTOR, { source: '测试价格表.xlsx' });
    expect(first).toEqual({ created: 2, updated: 0, projectsCreated: 2 });

    const second = await importLabFactoryPrices(FACTORY, [
      { itemName: '测试全冠', unitPriceFen: 82000, unit: '颗' },
    ], ACTOR);
    expect(second).toEqual({ created: 0, updated: 1, projectsCreated: 0 });
    const crown = await db.labFactoryPrices.where('factoryId').equals(FACTORY).filter((price) => price.itemName === '测试全冠').first();
    expect(crown?.unitPriceFen).toBe(82000);
    expect(crown?.note).toBe('旧备注');
    const audit = await db.auditEvents.where('entityId').equals(FACTORY).reverse().first();
    expect(audit?.summary).toContain('批量导入加工厂价目');
  });

  it('同批重名、空名称和 0 元在写库前拒绝，不产生部分更新', async () => {
    const before = await db.labFactoryPrices.where('factoryId').equals(FACTORY).count();
    await expect(importLabFactoryPrices(FACTORY, [
      { itemName: '不应写入的新项目', unitPriceFen: 10000, unit: '颗' },
      { itemName: '不应写入的新项目', unitPriceFen: 12000, unit: '颗' },
    ], ACTOR)).rejects.toMatchObject({ code: 'LAB_PRICE_IMPORT_DUPLICATE' });
    await expect(importLabFactoryPrices(FACTORY, [
      { itemName: '不应写入的新项目', unitPriceFen: 0, unit: '颗' },
    ], ACTOR)).rejects.toMatchObject({ code: 'LAB_PRICE_IMPORT_AMOUNT' });
    await expect(importLabFactoryPrices(FACTORY, [
      { itemName: '   ', unitPriceFen: 10000, unit: '颗' },
    ], ACTOR)).rejects.toMatchObject({ code: 'LAB_PRICE_IMPORT_NAME' });
    expect(await db.labFactoryPrices.where('factoryId').equals(FACTORY).count()).toBe(before);
  });
});
