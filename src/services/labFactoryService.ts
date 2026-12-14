import { db } from '@/data/db';
import type { LabFactory } from '@/domain/types';
import { nowIso } from './id';
import { recordAudit } from './audit';
import { baseFields, BusinessError, queueUpsert, requireActor } from './repository';

export interface LabFactoryInput {
  id?: string;
  name: string;
  contactName?: string;
  phone?: string;
  address?: string;
  defaultLeadDays?: number;
  note?: string;
  active: boolean;
}

function optional(value?: string) {
  const trimmed = value?.trim();
  return trimmed || undefined;
}

export async function saveLabFactory(input: LabFactoryInput, actorId: string): Promise<LabFactory> {
  await requireActor(actorId);
  const name = input.name.trim();
  if (!name) throw new BusinessError('LAB_FACTORY_NAME_REQUIRED', '请填写加工厂名称。');
  if (input.defaultLeadDays !== undefined && (!Number.isInteger(input.defaultLeadDays) || input.defaultLeadDays < 1 || input.defaultLeadDays > 365)) {
    throw new BusinessError('LAB_FACTORY_LEAD_DAYS', '默认加工周期需为 1–365 的整数天。');
  }
  const duplicated = await db.labFactories
    .filter((factory) => factory.name.trim().toLowerCase() === name.toLowerCase() && factory.id !== input.id)
    .first();
  if (duplicated) throw new BusinessError('LAB_FACTORY_DUPLICATED', `已存在同名加工厂「${duplicated.name}」，请直接编辑该档案。`);

  return db.transaction('rw', [db.labFactories, db.outbox, db.auditEvents], async () => {
    const timestamp = nowIso();
    const before = input.id ? await db.labFactories.get(input.id) : undefined;
    if (input.id && !before) throw new BusinessError('LAB_FACTORY_NOT_FOUND', '加工厂档案不存在，可能已被删除。');

    const fields = {
      name,
      contactName: optional(input.contactName),
      phone: optional(input.phone),
      address: optional(input.address),
      defaultLeadDays: input.defaultLeadDays,
      note: optional(input.note),
      active: input.active,
    };
    const saved: LabFactory = before
      ? { ...before, ...fields, updatedAt: timestamp, syncVersion: before.syncVersion + 1 }
      : { ...baseFields(), ...fields };
    await db.labFactories.put(saved);
    await queueUpsert('LabFactory', saved);
    await recordAudit({
      actorId,
      action: before ? 'UPDATE' : 'CREATE',
      entityType: 'LabFactory',
      entityId: saved.id,
      summary: `${before ? '编辑' : '新建'}加工厂档案 ${saved.name}`,
      before,
      after: saved,
    });
    return saved;
  });
}

export async function setLabFactoryActive(id: string, active: boolean, actorId: string): Promise<LabFactory> {
  await requireActor(actorId);
  return db.transaction('rw', [db.labFactories, db.outbox, db.auditEvents], async () => {
    const before = await db.labFactories.get(id);
    if (!before) throw new BusinessError('LAB_FACTORY_NOT_FOUND', '加工厂档案不存在，可能已被删除。');
    const saved: LabFactory = { ...before, active, updatedAt: nowIso(), syncVersion: before.syncVersion + 1 };
    await db.labFactories.put(saved);
    await queueUpsert('LabFactory', saved);
    await recordAudit({
      actorId,
      action: 'UPDATE',
      entityType: 'LabFactory',
      entityId: id,
      summary: `${active ? '启用' : '停用'}加工厂档案 ${before.name}`,
      before,
      after: saved,
    });
    return saved;
  });
}
