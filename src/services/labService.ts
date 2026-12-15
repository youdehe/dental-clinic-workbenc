import { db } from '@/data/db';
import type { LabDeliveryType, LabOrder, LabOrderItem, LabOrderItemImage, LabOrderStatus, LabProgressAction, LabProgressEvent } from '@/domain/types';
import { createId, formatDate, nowIso, sha256 } from './id';
import type { FileBlob } from '@/data/db';
import { recordAudit } from './audit';
import { baseFields, BusinessError, queueUpsert, requireActor } from './repository';

export const LAB_ITEM_IMAGE_LIMIT = 6;
export const LAB_ITEM_IMAGE_MAX_BYTES = 15 * 1024 * 1024;
export const LAB_ITEM_IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp'];

export interface LabOrderItemImageInput extends LabOrderItemImage {
  /** 仅在表单提交时存在；保存到 fileBlobs 后从订单正文中移除。 */
  blob?: Blob;
}

export interface LabOrderItemInput extends Omit<LabOrderItem, 'images'> {
  images?: LabOrderItemImageInput[];
}

export interface LabOrderInput {
  id?: string;
  patientId?: string;
  encounterId?: string;
  dentistId?: string;
  labName: string;
  labContact?: string;
  /** 多项目录入；旧调用仍可只传 itemName / quantity 等单项目字段。 */
  items?: LabOrderItemInput[];
  category?: string;
  itemName?: string;
  toothCodes?: string;
  toothRange?: string;
  shade?: string;
  material?: string;
  deliveryTypes?: LabDeliveryType[];
  designRequirement?: string;
  rework?: boolean;
  reworkReason?: string;
  quantity?: number;
  expectedAt?: string;
  note?: string;
}

export const LAB_STATUS_FLOW: Array<{
  status: LabOrderStatus;
  action: LabProgressAction;
  label: string;
  next: LabOrderStatus;
  actionLabel: string;
  timestampField?: keyof LabOrder;
}> = [
  { status: 'DRAFT', action: 'SENT', label: '待寄出', next: 'SENT', actionLabel: '确认已送出', timestampField: 'sentAt' },
  { status: 'SENT', action: 'PRODUCTION_STARTED', label: '已送出', next: 'IN_PRODUCTION', actionLabel: '开始制作' },
  { status: 'IN_PRODUCTION', action: 'READY_FOR_TRY_IN', label: '制作中', next: 'READY_FOR_TRY_IN', actionLabel: '收到 / 待试戴', timestampField: 'receivedAt' },
  { status: 'READY_FOR_TRY_IN', action: 'COMPLETED', label: '待试戴', next: 'COMPLETED', actionLabel: '试戴完成', timestampField: 'tryInAt' },
];

export const LAB_DELIVERY_LABELS: Record<LabDeliveryType, string> = {
  MODEL: '模型',
  INTRAORAL_SCAN: '口扫数据',
  IMPRESSION: '印模',
  PHOTO: '照片',
  OTHER: '其他资料',
};

export const LAB_MATERIAL_SUGGESTIONS = [
  '氧化锆', '二硅酸锂玻璃陶瓷', '长石质陶瓷', '钴铬合金', '纯钛', '钛合金',
  '贵金属合金', 'PMMA 树脂', '铸造树脂', 'PEEK', '弹性义齿材料',
];

export const LAB_COLOR_SUGGESTIONS = ['A1', 'A2', 'A3', 'A3.5', 'A4', 'B1', 'B2', 'B3', 'C1', 'C2', 'D2', 'D3', 'BL1', 'BL2', 'BL3'];

export const LAB_STATUS_LABELS: Record<LabOrderStatus, string> = {
  DRAFT: '待寄出',
  SENT: '已送出',
  IN_PRODUCTION: '制作中',
  READY_FOR_TRY_IN: '待试戴',
  COMPLETED: '已完成',
  CANCELLED: '已取消',
};

export const LAB_STATUS_TONES: Record<LabOrderStatus, 'gray' | 'blue' | 'orange' | 'purple' | 'green' | 'red'> = {
  DRAFT: 'gray',
  SENT: 'blue',
  IN_PRODUCTION: 'orange',
  READY_FOR_TRY_IN: 'purple',
  COMPLETED: 'green',
  CANCELLED: 'gray',
};

function optional(value?: string) {
  const trimmed = value?.trim();
  return trimmed || undefined;
}

async function nextOrderNo() {
  const prefix = `LAB-${formatDate(nowIso()).replaceAll('-', '')}-`;
  const orders = await db.labOrders.filter((order) => order.orderNo.startsWith(prefix)).toArray();
  const sequence = orders.reduce((max, order) => {
    const value = Number(order.orderNo.slice(prefix.length));
    return Number.isInteger(value) ? Math.max(max, value) : max;
  }, 0) + 1;
  return `${prefix}${String(sequence).padStart(3, '0')}`;
}

async function addProgress(
  order: LabOrder,
  action: LabProgressAction,
  actorId: string,
  fromStatus?: LabOrderStatus,
  note?: string,
  occurredAt = nowIso(),
) {
  const progress: LabProgressEvent = {
    ...baseFields(),
    orderId: order.id,
    action,
    fromStatus,
    toStatus: order.status,
    note,
    operatorId: actorId,
    occurredAt,
  };
  await db.labProgressEvents.add(progress);
  await queueUpsert('LabProgressEvent', progress);
  return progress;
}

export async function saveLabOrder(input: LabOrderInput, actorId: string): Promise<LabOrder> {
  await requireActor(actorId);
  const labName = input.labName.trim();
  if (!labName) throw new BusinessError('LAB_REQUIRED', '请填写加工所。');
  const rawItems = input.items?.length ? input.items : input.itemName?.trim() ? [{
    id: 'legacy-input',
    category: input.category ?? '其他加工',
    itemName: input.itemName,
    toothCodes: input.toothCodes,
    toothRange: input.toothRange,
    shade: input.shade,
    material: input.material,
    designRequirement: input.designRequirement,
    quantity: input.quantity ?? 1,
  }] : [];
  if (!rawItems.length) throw new BusinessError('LAB_ITEM_REQUIRED', '请至少添加一个加工项目。');
  const itemIds = new Set<string>();
  const imageBlobs: FileBlob[] = [];
  const items: LabOrderItem[] = rawItems.map((item, index) => {
    const itemName = item.itemName?.trim();
    if (!itemName) throw new BusinessError('LAB_ITEM_REQUIRED', `第 ${index + 1} 个加工项目尚未填写名称。`);
    if (!Number.isInteger(item.quantity) || item.quantity < 1 || item.quantity > 999) {
      throw new BusinessError('INVALID_QUANTITY', `“${itemName}”的数量需为 1–999 的整数。`);
    }
    let id = item.id?.trim() || createId('labitem');
    if (itemIds.has(id)) id = createId('labitem');
    itemIds.add(id);
    if ((item.images?.length ?? 0) > LAB_ITEM_IMAGE_LIMIT) {
      throw new BusinessError('LAB_IMAGE_LIMIT', `“${itemName}”最多上传 ${LAB_ITEM_IMAGE_LIMIT} 张图片。`);
    }
    const images = item.images?.map((image): LabOrderItemImage => {
      if (!image.blob && !image.blobId) throw new BusinessError('LAB_IMAGE_INVALID', `“${itemName}”存在未保存的图片，请重新选择。`);
      if (image.blob) {
        if (!LAB_ITEM_IMAGE_TYPES.includes(image.blob.type)) {
          throw new BusinessError('LAB_IMAGE_TYPE', `“${image.fileName}”不是支持的 JPG、PNG 或 WebP 图片。`);
        }
        if (image.blob.size > LAB_ITEM_IMAGE_MAX_BYTES) {
          throw new BusinessError('LAB_IMAGE_TOO_LARGE', `“${image.fileName}”超过 15 MB，请压缩后重试。`);
        }
      }
      if (image.blob) {
        imageBlobs.push({
          id: image.blobId,
          blob: image.blob,
          fileName: image.fileName,
          sha256: '',
          createdAt: image.createdAt,
        });
      }
      return {
        id: image.id,
        blobId: image.blobId,
        fileName: image.fileName,
        mimeType: image.mimeType || image.blob?.type || 'image/jpeg',
        size: image.size || image.blob?.size || 0,
        width: image.width,
        height: image.height,
        createdAt: image.createdAt,
      };
    });
    return {
      id,
      projectId: item.projectId,
      category: item.category || input.category || '其他加工',
      itemName,
      toothCodes: optional(item.toothCodes),
      toothRange: optional(item.toothRange),
      shade: optional(item.shade),
      material: optional(item.material),
      designRequirement: optional(item.designRequirement),
      note: optional(item.note),
      quantity: item.quantity,
      images: images?.length ? images : undefined,
    };
  });
  for (const file of imageBlobs) {
    file.sha256 = await sha256(file.blob);
  }
  const primaryItem = items[0];
  const totalQuantity = items.reduce((sum, item) => sum + item.quantity, 0);
  if (input.patientId && !(await db.patients.get(input.patientId))) {
    throw new BusinessError('PATIENT_NOT_FOUND', '关联患者不存在。');
  }
  if (input.encounterId) {
    if (!input.patientId) throw new BusinessError('ENCOUNTER_PATIENT_REQUIRED', '关联就诊时必须先选择患者。');
    const encounter = await db.encounters.get(input.encounterId);
    if (!encounter || (input.patientId && encounter.patientId !== input.patientId)) {
      throw new BusinessError('ENCOUNTER_MISMATCH', '关联就诊不存在，或与所选患者不一致。');
    }
  }

  return db.transaction('rw', [db.labOrders, db.labProgressEvents, db.patients, db.encounters, db.outbox, db.auditEvents, db.fileBlobs], async () => {
    const timestamp = nowIso();
    const before = input.id ? await db.labOrders.get(input.id) : undefined;
    if (input.id && !before) throw new BusinessError('LAB_ORDER_NOT_FOUND', '加工单不存在。');
    const hasReworkEvent = before
      ? await db.labProgressEvents.where('orderId').equals(before.id).filter((event) => event.action === 'REWORK').count() > 0
      : false;
    if (before && ['COMPLETED', 'CANCELLED'].includes(before.status)) {
      throw new BusinessError('LAB_ORDER_CLOSED', '已完成或已取消的加工单不能编辑，请新建加工单。');
    }

    const rework = Boolean(input.rework || before?.rework || hasReworkEvent);
    if (input.rework && !input.reworkReason?.trim() && !before?.reworkReason && !hasReworkEvent) {
      throw new BusinessError('REWORK_REASON_REQUIRED', '标记为返工/重做时，请填写返工原因或设计调整要求。');
    }
    const fields = {
      patientId: optional(input.patientId),
      encounterId: optional(input.encounterId),
      // 试戴预约由预约保存流程回写；普通编辑加工单不能将其清空。
      tryInEncounterId: before?.tryInEncounterId,
      dentistId: optional(input.dentistId),
      labName,
      labContact: optional(input.labContact),
      items,
      projectId: primaryItem.projectId,
      category: primaryItem.category,
      itemName: primaryItem.itemName,
      toothCodes: primaryItem.toothCodes,
      toothRange: primaryItem.toothRange,
      shade: primaryItem.shade,
      material: primaryItem.material,
      deliveryTypes: input.deliveryTypes ? [...new Set(input.deliveryTypes)] : before?.deliveryTypes,
      designRequirement: primaryItem.designRequirement,
      rework: rework || undefined,
      reworkReason: rework ? optional(input.reworkReason) || before?.reworkReason : undefined,
      quantity: totalQuantity,
      expectedAt: input.expectedAt || undefined,
      note: optional(input.note),
    };

    let saved: LabOrder;
    if (before) {
      saved = { ...before, ...fields, updatedAt: timestamp, syncVersion: before.syncVersion + 1 };
    } else {
      saved = {
        ...baseFields(),
        ...fields,
        orderNo: await nextOrderNo(),
        status: 'DRAFT',
      };
    }
    if (imageBlobs.length) await db.fileBlobs.bulkPut(imageBlobs);
    await db.labOrders.put(saved);
    await queueUpsert('LabOrder', saved);
    if (!before) {
      await addProgress(saved, 'CREATED', actorId, undefined, '建立加工单');
      if (saved.rework) await addProgress(saved, 'REWORK', actorId, undefined, `返工/重做单：${saved.reworkReason}`);
    } else if (!before.rework && saved.rework && !hasReworkEvent) {
      // 已建单后补标返工也必须进入同一统计；已有返工事件时不重复追加。
      await addProgress(saved, 'REWORK', actorId, before.status, `标记返工/重做：${saved.reworkReason}`);
    }
    await recordAudit({
      actorId,
      action: before ? 'UPDATE' : 'CREATE',
      entityType: 'LabOrder',
      entityId: saved.id,
      summary: `${before ? '编辑' : '新建'}技加工单 ${saved.orderNo}：${saved.itemName}`,
      before,
      after: saved,
    });
    return saved;
  });
}

export async function advanceLabOrder(id: string, actorId: string, note?: string): Promise<LabOrder> {
  await requireActor(actorId);
  return db.transaction('rw', [db.labOrders, db.labProgressEvents, db.outbox, db.auditEvents], async () => {
    const before = await db.labOrders.get(id);
    if (!before) throw new BusinessError('LAB_ORDER_NOT_FOUND', '加工单不存在。');
    const flow = LAB_STATUS_FLOW.find((item) => item.status === before.status);
    if (!flow) throw new BusinessError('LAB_ORDER_CLOSED', '当前状态不能继续推进；已完成或已取消的加工单不可逆转。');
    const timestamp = nowIso();
    const updated: LabOrder = {
      ...before,
      status: flow.next,
      updatedAt: timestamp,
      syncVersion: before.syncVersion + 1,
    };
    if (flow.timestampField) {
      if (flow.timestampField === 'sentAt') updated.sentAt = timestamp;
      if (flow.timestampField === 'receivedAt') updated.receivedAt = timestamp;
      if (flow.timestampField === 'tryInAt') updated.tryInAt = timestamp;
    }
    if (flow.next === 'COMPLETED') updated.completedAt = timestamp;
    await db.labOrders.put(updated);
    await queueUpsert('LabOrder', updated);
    await addProgress(updated, flow.action, actorId, before.status, optional(note));
    await recordAudit({
      actorId,
      action: 'UPDATE',
      entityType: 'LabOrder',
      entityId: id,
      summary: `技加工单 ${before.orderNo}：${LAB_STATUS_LABELS[before.status]} → ${LAB_STATUS_LABELS[updated.status]}`,
      before,
      after: updated,
    });
    return updated;
  });
}

export async function cancelLabOrder(id: string, actorId: string, reason: string): Promise<LabOrder> {
  await requireActor(actorId);
  const cancelReason = reason.trim();
  if (!cancelReason) throw new BusinessError('CANCEL_REASON_REQUIRED', '请填写取消原因。');
  return db.transaction('rw', [db.labOrders, db.labProgressEvents, db.outbox, db.auditEvents], async () => {
    const before = await db.labOrders.get(id);
    if (!before) throw new BusinessError('LAB_ORDER_NOT_FOUND', '加工单不存在。');
    if (['COMPLETED', 'CANCELLED'].includes(before.status)) {
      throw new BusinessError('LAB_ORDER_CLOSED', '已完成或已取消的加工单不能再次取消。');
    }
    const timestamp = nowIso();
    const updated: LabOrder = {
      ...before,
      status: 'CANCELLED',
      cancelledAt: timestamp,
      cancelReason,
      updatedAt: timestamp,
      syncVersion: before.syncVersion + 1,
    };
    await db.labOrders.put(updated);
    await queueUpsert('LabOrder', updated);
    await addProgress(updated, 'CANCELLED', actorId, before.status, cancelReason);
    await recordAudit({
      actorId, action: 'VOID', entityType: 'LabOrder', entityId: id,
      summary: `取消技加工单 ${before.orderNo}：${cancelReason}`, before, after: updated,
    });
    return updated;
  });
}

function progressOccurredAt(value?: string): string {
  if (!value) return nowIso();
  const timestamp = new Date(value).getTime();
  if (Number.isNaN(timestamp)) {
    throw new BusinessError('INVALID_PROGRESS_TIME', '请填写有效的实际发生时间。');
  }
  // 允许一分钟内的时钟误差，但不允许把未来时间登记为已经发生。
  if (timestamp > Date.now() + 60_000) {
    throw new BusinessError('FUTURE_PROGRESS_TIME', '实际发生时间不能晚于当前时间。');
  }
  return new Date(timestamp).toISOString();
}

/** 补登加工厂签收；不改变加工单当前状态，重复签收也会逐条留痕。 */
export async function recordLabFactorySigned(
  id: string,
  actorId: string,
  input: { occurredAt?: string; note?: string } = {},
): Promise<LabProgressEvent> {
  await requireActor(actorId);
  const occurredAt = progressOccurredAt(input.occurredAt);
  return db.transaction('rw', [db.labOrders, db.labProgressEvents, db.outbox, db.auditEvents], async () => {
    const order = await db.labOrders.get(id);
    if (!order) throw new BusinessError('LAB_ORDER_NOT_FOUND', '加工单不存在。');
    if (order.status === 'CANCELLED') throw new BusinessError('LAB_ORDER_CANCELLED', '已取消的加工单不能登记厂签。');
    if (!order.sentAt) throw new BusinessError('LAB_ORDER_NOT_SENT', '请先确认加工单已送出，再登记加工厂签收。');
    const event = await addProgress(order, 'FACTORY_SIGNED', actorId, order.status, optional(input.note), occurredAt);
    await recordAudit({
      actorId, action: 'UPDATE', entityType: 'LabOrder', entityId: id,
      summary: `登记技加工单 ${order.orderNo} 的加工厂签收`, after: { occurredAt, note: optional(input.note) },
    });
    return event;
  });
}

/** 返工只增加质量留痕，不回退原状态，也不重复扣减或新增加工成本。 */
export async function recordLabRework(
  id: string,
  actorId: string,
  input: { occurredAt?: string; note?: string } = {},
): Promise<LabProgressEvent> {
  await requireActor(actorId);
  const occurredAt = progressOccurredAt(input.occurredAt);
  const note = optional(input.note);
  if (!note) throw new BusinessError('REWORK_NOTE_REQUIRED', '请填写返工原因、内容或处理结果，便于后续核对。');
  return db.transaction('rw', [db.labOrders, db.labProgressEvents, db.outbox, db.auditEvents], async () => {
    const order = await db.labOrders.get(id);
    if (!order) throw new BusinessError('LAB_ORDER_NOT_FOUND', '加工单不存在。');
    if (order.status === 'CANCELLED') throw new BusinessError('LAB_ORDER_CANCELLED', '已取消的加工单不能登记返工。');
    if (!order.sentAt) throw new BusinessError('LAB_ORDER_NOT_SENT', '尚未送出的加工单不能登记返工。');
    const event = await addProgress(order, 'REWORK', actorId, order.status, note, occurredAt);
    await recordAudit({
      actorId, action: 'UPDATE', entityType: 'LabOrder', entityId: id,
      summary: `登记技加工单 ${order.orderNo} 返工：${note}`, after: { occurredAt, note },
    });
    return event;
  });
}

export async function addLabProgressNote(id: string, actorId: string, note: string): Promise<LabProgressEvent> {
  await requireActor(actorId);
  const content = note.trim();
  if (!content) throw new BusinessError('NOTE_REQUIRED', '请填写进度备注。');
  return db.transaction('rw', [db.labOrders, db.labProgressEvents, db.outbox, db.auditEvents], async () => {
    const order = await db.labOrders.get(id);
    if (!order) throw new BusinessError('LAB_ORDER_NOT_FOUND', '加工单不存在。');
    if (['COMPLETED', 'CANCELLED'].includes(order.status)) {
      throw new BusinessError('LAB_ORDER_CLOSED', '已完成或已取消的加工单不能再添加备注。');
    }
    const event: LabProgressEvent = {
      ...baseFields(),
      orderId: id,
      action: 'NOTE',
      fromStatus: order.status,
      toStatus: order.status,
      note: content,
      operatorId: actorId,
      occurredAt: nowIso(),
    };
    await db.labProgressEvents.add(event);
    await queueUpsert('LabProgressEvent', event);
    await recordAudit({
      actorId, action: 'CREATE', entityType: 'LabProgressEvent', entityId: event.id,
      summary: `技加工单 ${order.orderNo} 添加进度备注`, after: event,
    });
    return event;
  });
}
