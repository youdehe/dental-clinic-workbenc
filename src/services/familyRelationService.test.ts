import 'fake-indexeddb/auto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { db } from '@/data/db';
import type { Patient, User } from '@/domain/types';
import { nowIso } from './id';
import {
  DEFAULT_FAMILY_RELATION_TYPES, deleteFamilyRelationType, ensureFamilyRelationTypes,
  listFamilyRelations, removeFamilyRelation, saveFamilyRelation, saveFamilyRelationType,
} from './familyRelationService';

const admin: User = {
  id: 'u-family-admin', tenantId: 't', clinicId: 'c', createdAt: '', updatedAt: '', syncVersion: 1,
  name: '关系管理员', role: 'ADMIN', title: '管理员', active: true, initials: '关', color: '#0a8',
};
const reception: User = { ...admin, id: 'u-family-front', name: '前台', role: 'RECEPTION' };

function patient(id: string, name: string, chartNo: string): Patient {
  return {
    id, tenantId: 't', clinicId: 'c', createdAt: nowIso(), updatedAt: nowIso(), syncVersion: 1,
    name, chartNo, gender: 'FEMALE', tags: [], status: 'ACTIVE', phone: `138${chartNo.padStart(8, '0')}`,
  };
}

beforeAll(async () => { await db.open(); });
beforeEach(async () => {
  await db.users.bulkPut([admin, reception]);
  await db.patients.bulkPut([
    patient('family-a', '张秀芬', '0001'),
    patient('family-b', '张奋斗', '0002'),
    patient('family-c', '第三人', '0003'),
  ]);
});
afterEach(async () => { await Promise.all(db.tables.map((table) => table.clear())); });
afterAll(async () => { await db.close(); await db.delete(); });

async function typeId(name = '父亲'): Promise<string> {
  await ensureFamilyRelationTypes();
  const type = await db.familyRelationTypes.where('name').equals(name).first();
  if (!type) throw new Error(`缺少测试称谓 ${name}`);
  return type.id;
}

describe('patient family relations', () => {
  it('首次初始化常用双向称谓且重复执行不重复新增', async () => {
    await ensureFamilyRelationTypes();
    await ensureFamilyRelationTypes();
    expect(await db.familyRelationTypes.count()).toBe(DEFAULT_FAMILY_RELATION_TYPES.length);
    const father = await db.familyRelationTypes.where('name').equals('父亲').first();
    expect(father?.reverseName).toBe('子女');
  });

  it('添加后双方均可见，并按各自视角显示反向称谓、备注和审计', async () => {
    const fatherType = await typeId('父亲');
    const saved = await saveFamilyRelation({
      patientId: 'family-a', relativePatientId: 'family-b',
      relationTypeId: fatherType, relationName: '父亲', note: '主要联系人',
    }, reception.id);

    const fromA = await listFamilyRelations('family-a');
    const fromB = await listFamilyRelations('family-b');
    expect(fromA).toHaveLength(1);
    expect(fromA[0]).toMatchObject({ relativePatientId: 'family-b', relationName: '父亲', note: '主要联系人', direction: 'FORWARD' });
    expect(fromB[0]).toMatchObject({ id: saved.id, relativePatientId: 'family-a', relationName: '子女', note: '主要联系人', direction: 'REVERSE' });
    expect(await db.auditEvents.where('entityType').equals('PatientFamilyRelation').count()).toBe(1);
    expect(await db.outbox.where('entityType').equals('PatientFamilyRelation').count()).toBe(1);
  });

  it('阻止本人绑定、重复双向绑定、无效患者和超长备注', async () => {
    const fatherType = await typeId('父亲');
    await expect(saveFamilyRelation({
      patientId: 'family-a', relativePatientId: 'family-a', relationTypeId: fatherType, relationName: '父亲',
    }, reception.id)).rejects.toThrow('不能将患者本人');
    await expect(saveFamilyRelation({
      patientId: 'family-a', relativePatientId: 'missing', relationTypeId: fatherType, relationName: '父亲',
    }, reception.id)).rejects.toThrow('所选亲友档案不存在');
    await expect(saveFamilyRelation({
      patientId: 'family-a', relativePatientId: 'family-b', relationTypeId: fatherType,
      relationName: '父亲', note: '备'.repeat(201),
    }, reception.id)).rejects.toThrow('不能超过 200');

    await saveFamilyRelation({ patientId: 'family-a', relativePatientId: 'family-b', relationTypeId: fatherType, relationName: '父亲' }, reception.id);
    await expect(saveFamilyRelation({ patientId: 'family-b', relativePatientId: 'family-a', relationTypeId: fatherType, relationName: '子女' }, reception.id)).rejects.toThrow('已经存在亲友关系');
    expect(await db.familyRelations.filter((item) => !item.deletedAt).count()).toBe(1);
  });

  it('从任一侧修改备注或称谓都不会颠倒原始方向，解除后双方同时不可见', async () => {
    const fatherType = await typeId('父亲');
    const saved = await saveFamilyRelation({
      patientId: 'family-a', relativePatientId: 'family-b', relationTypeId: fatherType, relationName: '父亲', note: '旧备注',
    }, reception.id);

    await saveFamilyRelation({
      patientId: 'family-a', relativePatientId: 'family-b', relationTypeId: fatherType, relationName: '父亲', note: '新备注',
    }, reception.id, saved.id);
    expect((await listFamilyRelations('family-b'))[0].note).toBe('新备注');

    const reverseView = (await listFamilyRelations('family-b'))[0];
    expect(reverseView.relationName).toBe('子女');
    await saveFamilyRelation({
      patientId: 'family-b', relativePatientId: 'family-a', relationTypeId: fatherType,
      relationName: '子女', note: '子女侧更新',
    }, reception.id, saved.id);
    const stored = await db.familyRelations.get(saved.id);
    expect(stored).toMatchObject({ patientId: 'family-a', relativePatientId: 'family-b', relationName: '父亲', reverseRelationName: '子女' });
    expect((await listFamilyRelations('family-a'))[0]).toMatchObject({ relationName: '父亲', note: '子女侧更新' });

    await removeFamilyRelation(saved.id, reception.id);
    expect(await listFamilyRelations('family-a')).toHaveLength(0);
    expect(await listFamilyRelations('family-b')).toHaveLength(0);
    expect((await db.familyRelations.get(saved.id))?.deletedAt).toBeTruthy();
    await expect(removeFamilyRelation(saved.id, reception.id)).rejects.toThrow('不存在或已解除');
  });

  it('只有管理员能维护称谓；被使用的称谓不能删除但可停用', async () => {
    const fatherType = await typeId('父亲');
    await expect(saveFamilyRelationType({ name: '舅舅', reverseName: '外甥', active: true }, reception.id)).rejects.toThrow('仅门诊管理员');
    const uncle = await saveFamilyRelationType({ name: '舅舅', reverseName: '外甥', active: true }, admin.id);
    expect(uncle).toMatchObject({ name: '舅舅', reverseName: '外甥' });
    await expect(saveFamilyRelationType({ name: '舅舅', reverseName: '外甥', active: true }, admin.id)).rejects.toThrow('已存在');

    await saveFamilyRelation({ patientId: 'family-a', relativePatientId: 'family-b', relationTypeId: fatherType, relationName: '父亲' }, reception.id);
    await expect(deleteFamilyRelationType(fatherType, admin.id)).rejects.toThrow('不能删除');
    await deleteFamilyRelationType(uncle.id, admin.id);
    expect((await db.familyRelationTypes.get(uncle.id))?.deletedAt).toBeTruthy();
  });
});
