import { db, TENANT_ID, CLINIC_ID } from '@/data/db';
import type { AuditAction, AuditEvent } from '@/domain/types';
import { createId, nowIso } from './id';

export async function recordAudit(input: {
  actorId: string;
  action: AuditAction;
  entityType: string;
  entityId: string;
  summary: string;
  before?: unknown;
  after?: unknown;
  result?: AuditEvent['result'];
  source?: AuditEvent['source'];
  metadata?: AuditEvent['metadata'];
}): Promise<void> {
  const timestamp = nowIso();
  const event: AuditEvent = {
    id: createId('aud'),
    tenantId: TENANT_ID,
    clinicId: CLINIC_ID,
    createdAt: timestamp,
    updatedAt: timestamp,
    syncVersion: 1,
    actorId: input.actorId,
    action: input.action,
    entityType: input.entityType,
    entityId: input.entityId,
    summary: input.summary,
    before: input.before,
    after: input.after,
    result: input.result ?? 'SUCCESS',
    requestId: createId('req'),
    source: input.source ?? 'LOCAL_WEB',
    metadata: input.metadata,
  };
  await db.auditEvents.add(event);
}
