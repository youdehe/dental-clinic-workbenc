import { db, TENANT_ID, CLINIC_ID } from '@/data/db';
import type { BaseEntity, User } from '@/domain/types';
import { hasPermission, type PermissionKey } from '@/domain/permissions';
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

export function assertPermission(user: User, permission: PermissionKey, message?: string): void {
  if (!hasPermission(user, permission)) {
    throw new BusinessError('FORBIDDEN', message ?? '当前员工没有执行此操作的权限，请联系门诊管理员授权。');
  }
}

export async function requirePermission(actorId: string, permission: PermissionKey, message?: string): Promise<User> {
  const actor = await requireActor(actorId);
  assertPermission(actor, permission, message);
  return actor;
}

export function assertCanConfirm(user: User): void {
  assertPermission(user, 'action.perioConfirm', '只有医生、授权质控人员或被单独授权的员工可以确认牙周检查。');
}

export function assertCanSign(user: User): void {
  assertPermission(user, 'action.reportSign', '只有具备报告签署权限的员工可以签署或发布报告。');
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
