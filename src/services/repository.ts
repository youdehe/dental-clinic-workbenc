import { db, TENANT_ID, CLINIC_ID } from '@/data/db';
import type { BaseEntity, User } from '@/domain/types';
import { createId, nowIso } from './id';

export class BusinessError extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = 'BusinessError';
    this.code = code;
  }
}

export class ConcurrencyError extends BusinessError {
  current: unknown;
  constructor(current: unknown) {
    super('VERSION_CONFLICT', '记录已被其他人修改，请刷新后核对当前值。');
    this.current = current;
  }
}

export function baseFields() {
  const timestamp = nowIso();
  return {
    id: createId(),
    tenantId: TENANT_ID,
    clinicId: CLINIC_ID,
    createdAt: timestamp,
    updatedAt: timestamp,
    syncVersion: 1,
  } satisfies BaseEntity;
}

export async function requireActor(actorId: string): Promise<User> {
  if (!actorId) throw new BusinessError('ACTOR_INACTIVE', '当前员工账号不存在或已停用。');
  const user = await db.users.get(actorId);
  if (!user || !user.active) throw new BusinessError('ACTOR_INACTIVE', '当前员工账号不存在或已停用。');
  return user;
}

export function assertCanConfirm(user: User): void {
  if (!['DENTIST', 'ADMIN', 'QUALITY'].includes(user.role)) {
    throw new BusinessError('FORBIDDEN', '只有医生或授权质控人员可以确认牙周检查。');
  }
}

export function assertCanSign(user: User): void {
  if (!['DENTIST', 'ADMIN'].includes(user.role)) {
    throw new BusinessError('FORBIDDEN', '只有具备签名权限的医生可以签署或发布报告。');
  }
}

export async function queueUpsert(entityType: string, entity: { id: string }): Promise<void> {
  const existing = await db.outbox.where('entityType').equals(entityType)
    .and((item) => item.entityId === entity.id && item.status === 'PENDING').first();
  const timestamp = nowIso();
  if (existing) {
    await db.outbox.update(existing.id, { payload: entity, updatedAt: timestamp });
    return;
  }
  await db.outbox.add({
    ...baseFields(),
    entityType,
    entityId: entity.id,
    operation: 'UPSERT',
    payload: entity,
    attemptCount: 0,
    status: 'PENDING',
  });
}
