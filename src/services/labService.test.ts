import 'fake-indexeddb/auto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CLINIC_ID, TENANT_ID, db } from '@/data/db';
import { nowIso } from './id';
import { saveLabOrder, type LabOrderInput } from './labService';
import { labOrderItems } from '@/domain/labOrder';

const ACTOR = 'test-lab-order-editor';

function orderInput(patch: Partial<LabOrderInput> = {}): LabOrderInput {
  return {
    labName: '测试加工厂',
    category: '固定修复',
    itemName: '氧化锆全冠',
    quantity: 1,
    ...patch,
  };
}

beforeAll(async () => {
  const timestamp = nowIso();
  await db.users.put({
    id: ACTOR, tenantId: TENANT_ID, clinicId: CLINIC_ID,
    createdAt: timestamp, updatedAt: timestamp, syncVersion: 1,
    name: '测试医生', role: 'DENTIST', title: '医师', active: true, initials: '测', color: '#000000',
  });
});

afterAll(async () => {
  await db.delete();
});

describe('技加工单完整加工信息', () => {
  it('保存牙位、材料、颜色、发货形式、设计要求和返工原因，并只记录一次建单返工', async () => {
    const created = await saveLabOrder(orderInput({
      toothCodes: '16、26',
      toothRange: '34–46 作为补充范围',
      material: '氧化锆',
      shade: 'A2',
      deliveryTypes: ['MODEL', 'INTRAORAL_SCAN', 'MODEL'],
      designRequirement: '降低咬合，注意邻接关系',
      rework: true,
      reworkReason: '边缘不密合，重新制作',
    }), ACTOR);

    expect(created).toMatchObject({
      toothCodes: '16、26',
      toothRange: '34–46 作为补充范围',
      material: '氧化锆',
      shade: 'A2',
      deliveryTypes: ['MODEL', 'INTRAORAL_SCAN'],
      designRequirement: '降低咬合，注意邻接关系',
      rework: true,
      reworkReason: '边缘不密合，重新制作',
    });

    const countRework = async () => db.labProgressEvents
      .where('orderId').equals(created.id)
      .filter((event) => event.action === 'REWORK').count();
    expect(await countRework()).toBe(1);

    await saveLabOrder(orderInput({
      id: created.id,
      toothCodes: '16、26',
      material: '多层氧化锆',
      rework: true,
      reworkReason: '边缘不密合，重新制作',
    }), ACTOR);

    expect(await countRework()).toBe(1);
    expect((await db.labOrders.get(created.id))?.material).toBe('多层氧化锆');
  });

  it('一张加工单可保存多个独立牙位、类型、材料、颜色和备注的项目', async () => {
    const created = await saveLabOrder(orderInput({
      itemName: undefined,
      quantity: undefined,
      items: [
        { id: 'crowns', category: '固定修复', itemName: '氧化锆全冠', toothCodes: '11、12', quantity: 2, material: '氧化锆', shade: 'A2', designRequirement: '注意邻接' },
        { id: 'denture', category: '活动修复', itemName: '活动义齿', toothCodes: '26', toothRange: '上颌支架', quantity: 1, material: '钴铬合金', shade: 'A3', note: '支架试戴' },
      ],
    }), ACTOR);

    expect(created.items).toHaveLength(2);
    expect(created).toMatchObject({ itemName: '氧化锆全冠', category: '固定修复', quantity: 3 });
    expect(created.items?.[1]).toMatchObject({ toothCodes: '26', toothRange: '上颌支架', category: '活动修复', note: '支架试戴' });

    const updated = await saveLabOrder(orderInput({
      id: created.id,
      items: [
        ...created.items!,
        { id: 'retainer', category: '正畸装置', itemName: '保持器', quantity: 1 },
      ],
    }), ACTOR);
    expect(updated.items).toHaveLength(3);
    expect(updated.quantity).toBe(4);
  });

  it('项目牙位图写入 fileBlobs，订单只保存附件索引，再次编辑保留已有图片', async () => {
    const blob = new Blob([new Uint8Array([137, 80, 78, 71, 1, 2, 3])], { type: 'image/png' });
    const createdAt = nowIso();
    const created = await saveLabOrder(orderInput({
      itemName: undefined,
      quantity: undefined,
      items: [{
        id: 'with-image', category: '固定修复', itemName: '附牙位图全冠', quantity: 1,
        images: [{ id: 'image-1', blobId: 'blob-lab-image-1', blob, fileName: '手绘牙位.png', mimeType: 'image/png', size: blob.size, createdAt }],
      }],
    }), ACTOR);
    const image = created.items?.[0].images?.[0];
    expect(image).toMatchObject({ id: 'image-1', blobId: 'blob-lab-image-1', fileName: '手绘牙位.png' });
    expect(image).not.toHaveProperty('blob');
    expect((await db.fileBlobs.get('blob-lab-image-1'))?.blob.size).toBe(blob.size);

    const updated = await saveLabOrder(orderInput({ id: created.id, items: created.items }), ACTOR);
    expect(updated.items?.[0].images?.[0]).toMatchObject({ blobId: 'blob-lab-image-1', fileName: '手绘牙位.png' });
  });

  it('加工单关联本次患者与就诊，且只按明确的 encounterId 归入对应病历', async () => {
    const timestamp = nowIso();
    const patientId = 'lab-link-patient';
    const encounterId = 'lab-link-encounter';
    await db.patients.put({
      id: patientId, tenantId: TENANT_ID, clinicId: CLINIC_ID,
      createdAt: timestamp, updatedAt: timestamp, syncVersion: 1,
      chartNo: 'LAB-LINK-001', name: '关联测试患者', gender: 'UNKNOWN', tags: [], status: 'ACTIVE',
    });
    await db.encounters.put({
      id: encounterId, tenantId: TENANT_ID, clinicId: CLINIC_ID,
      createdAt: timestamp, updatedAt: timestamp, syncVersion: 1,
      patientId, dentistId: ACTOR, scheduledAt: timestamp, durationMinutes: 30,
      status: 'IN_PROGRESS', visitType: 'NEW', diagnosis: '测试诊断', recordWrittenAt: timestamp,
    });

    const linked = await saveLabOrder(orderInput({ patientId, encounterId }), ACTOR);
    const patientOnly = await saveLabOrder(orderInput({ patientId, itemName: '仅关联患者的旧加工单' }), ACTOR);

    expect(linked).toMatchObject({ patientId, encounterId });
    expect(patientOnly.encounterId).toBeUndefined();
    expect(await db.labOrders.where('encounterId').equals(encounterId).count()).toBe(1);
    expect((await db.labOrders.where('encounterId').equals(encounterId).first())?.id).toBe(linked.id);

    await expect(saveLabOrder(orderInput({
      patientId: 'another-patient', encounterId, itemName: '患者不匹配的加工单',
    }), ACTOR)).rejects.toMatchObject({ code: 'PATIENT_NOT_FOUND' });

    const otherPatientId = 'lab-link-other-patient';
    await db.patients.put({
      id: otherPatientId, tenantId: TENANT_ID, clinicId: CLINIC_ID,
      createdAt: timestamp, updatedAt: timestamp, syncVersion: 1,
      chartNo: 'LAB-LINK-002', name: '另一位患者', gender: 'UNKNOWN', tags: [], status: 'ACTIVE',
    });
    await expect(saveLabOrder(orderInput({
      patientId: otherPatientId, encounterId, itemName: '就诊不匹配的加工单',
    }), ACTOR)).rejects.toMatchObject({ code: 'ENCOUNTER_MISMATCH' });
  });

  it('旧单的混合牙位文本只把标准编号画入牙位图，范围文字保留为补充说明', () => {
    const items = labOrderItems({
      id: 'legacy', category: '固定修复', itemName: '旧加工单', quantity: 1,
      toothCodes: '16、26、34–46、全口',
    });
    expect(items).toHaveLength(1);
    expect(items[0].toothCodes).toBe('16、26');
    expect(items[0].toothRange).toBe('34–46，全口');
  });

  it('首次标记返工必须填写原因', async () => {
    await expect(saveLabOrder(orderInput({
      itemName: '未填写原因的返工单', rework: true,
    }), ACTOR)).rejects.toMatchObject({ code: 'REWORK_REASON_REQUIRED' });
    expect(await db.labOrders.filter((order) => order.itemName === '未填写原因的返工单').count()).toBe(0);
  });

  it('已有返工事件的历史单不能因补充资料被取消返工标记或重复计数', async () => {
    const old = await saveLabOrder(orderInput({ itemName: '历史返工单' }), ACTOR);
    const timestamp = nowIso();
    await db.labProgressEvents.add({
      id: `history-rework-${old.id}`,
      tenantId: TENANT_ID, clinicId: CLINIC_ID,
      createdAt: timestamp, updatedAt: timestamp, syncVersion: 1,
      orderId: old.id, action: 'REWORK', toStatus: old.status,
      note: '此前已登记返工', operatorId: ACTOR, occurredAt: timestamp,
    });

    const updated = await saveLabOrder(orderInput({
      id: old.id, itemName: '历史返工单', material: '纯钛', rework: false,
    }), ACTOR);
    expect(updated.rework).toBe(true);
    expect(await db.labProgressEvents
      .where('orderId').equals(old.id)
      .filter((event) => event.action === 'REWORK').count()).toBe(1);
  });
});
