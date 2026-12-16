import { db } from '@/data/db';
import type {
  LabOrder,
  LabReconciliation,
  LabReconciliationLine,
  LabReconciliationResult,
  Patient,
} from '@/domain/types';
import { labOrderDisplayName, labOrderQuantity } from '@/domain/labOrder';
import { costMonthOf, type LabCostLine } from './labCostService';
import { createId, nowIso } from './id';
import { recordAudit } from './audit';
import { baseFields, BusinessError, queueUpsert, requireActor } from './repository';

export const LAB_RECONCILIATION_RESULT_LABELS: Record<LabReconciliationResult, string> = {
  UNCHECKED: '未核对',
  MATCHED: '一致',
  DIFFERENCE: '有差异',
  FOLLOW_UP: '待跟进',
};

export interface LabReconciliationSummary {
  lineCount: number;
  localOrderCount: number;
  localQuantity: number;
  estimatedFen: number;
  estimatedMissingCount: number;
  estimatedIncompleteCount: number;
  factoryQuantity?: number;
  factoryAmountFen: number;
  factoryAmountMissingCount: number;
  checkedCount: number;
  matchedCount: number;
  differenceCount: number;
  uncheckedCount: number;
  factoryDataMissingCount: number;
  /** 工厂账单总额减去已填写明细金额；明细不全时仅用于检查录入完整性。 */
  statementLineDifferenceFen?: number;
}

export function summarizeLabReconciliation(
  lines: LabReconciliationLine[],
  statementTotalFen?: number,
): LabReconciliationSummary {
  const localLines = lines.filter((line) => line.orderId);
  const factoryQuantities = lines.map((line) => line.factoryQuantity).filter((value): value is number => value !== undefined);
  return {
    lineCount: lines.length,
    localOrderCount: localLines.length,
    localQuantity: lines.reduce((sum, line) => sum + Math.max(0, line.localQuantity || 0), 0),
    estimatedFen: lines.reduce((sum, line) => sum + (line.localEstimatedFen ?? 0), 0),
    estimatedMissingCount: localLines.filter((line) => line.localEstimatedFen === undefined).length,
    estimatedIncompleteCount: localLines.filter((line) => line.localEstimatedFen === undefined || !!line.localUnpricedItemCount).length,
    factoryQuantity: factoryQuantities.length ? factoryQuantities.reduce((sum, value) => sum + value, 0) : undefined,
    factoryAmountFen: lines.reduce((sum, line) => sum + (line.factoryAmountFen ?? 0), 0),
    factoryAmountMissingCount: lines.filter((line) => line.factoryAmountFen === undefined).length,
    checkedCount: lines.filter((line) => line.result !== 'UNCHECKED').length,
    matchedCount: lines.filter((line) => line.result === 'MATCHED').length,
    differenceCount: lines.filter((line) => ['DIFFERENCE', 'FOLLOW_UP'].includes(line.result)).length,
    uncheckedCount: lines.filter((line) => line.result === 'UNCHECKED').length,
    factoryDataMissingCount: lines.filter((line) => line.factoryQuantity === undefined || line.factoryAmountFen === undefined).length,
    statementLineDifferenceFen: statementTotalFen === undefined
      ? undefined
      : statementTotalFen - lines.reduce((sum, line) => sum + (line.factoryAmountFen ?? 0), 0),
  };
}

/** 以发出月份生成本店底稿；估价只取已定价明细，全部未定价时保留 undefined。 */
export function buildLocalReconciliationLines(
  orders: LabOrder[],
  patients: Array<Pick<Patient, 'id' | 'name'>>,
  period: string,
  costLines: LabCostLine[] = [],
): LabReconciliationLine[] {
  const patientById = new Map(patients.map((patient) => [patient.id, patient.name]));
  const estimateByOrder = new Map<string, number>();
  const unpricedByOrder = new Map<string, number>();
  for (const line of costLines) {
    if (!line.priced) {
      unpricedByOrder.set(line.order.id, (unpricedByOrder.get(line.order.id) ?? 0) + 1);
      continue;
    }
    estimateByOrder.set(line.order.id, (estimateByOrder.get(line.order.id) ?? 0) + line.costFen);
  }
  return orders
    .filter((order) => order.status !== 'CANCELLED' && costMonthOf(order) === period)
    .sort((a, b) => (a.sentAt ?? '').localeCompare(b.sentAt ?? '') || a.orderNo.localeCompare(b.orderNo))
    .map((order) => {
      const quantity = labOrderQuantity(order);
      const estimatedFen = estimateByOrder.get(order.id);
      return {
        id: order.id,
        orderId: order.id,
        orderNo: order.orderNo,
        patientName: order.patientId ? patientById.get(order.patientId) : undefined,
        itemName: labOrderDisplayName(order),
        sentAt: order.sentAt,
        localQuantity: quantity,
        localEstimatedFen: estimatedFen,
        localUnpricedItemCount: unpricedByOrder.get(order.id),
        result: 'UNCHECKED' as const,
      };
    });
}

/** 同步新开或补发出的加工单；已存在行的工厂填写内容和差异备注保持不变。 */
export function mergeNewLocalLines(
  existing: LabReconciliationLine[],
  current: LabReconciliationLine[],
): LabReconciliationLine[] {
  const currentById = new Map(current.map((line) => [line.orderId!, line]));
  const knownOrderIds = new Set(existing.map((line) => line.orderId).filter(Boolean));
  const updated = existing.map((line) => {
    const latest = line.orderId ? currentById.get(line.orderId) : undefined;
    return latest ? { ...line, ...latest, id: line.id, result: line.result } : line;
  });
  return [
    ...updated,
    ...current.filter((line) => !knownOrderIds.has(line.orderId)).map((line) => ({ ...line, id: createId() })),
  ];
}

function validateLines(lines: LabReconciliationLine[]): void {
  const orderIds = new Set<string>();
  for (const line of lines) {
    if (!line.orderNo.trim()) throw new BusinessError('LAB_RECON_ORDER_NO', '请填写加工单号或工厂账单项目名称。');
    if (!line.itemName.trim()) throw new BusinessError('LAB_RECON_ITEM', '请填写加工项目。');
    if (!Number.isInteger(line.localQuantity) || line.localQuantity < 0) {
      throw new BusinessError('LAB_RECON_LOCAL_QTY', '本店数量必须是非负整数。');
    }
    if (line.factoryQuantity !== undefined && (!Number.isInteger(line.factoryQuantity) || line.factoryQuantity < 0)) {
      throw new BusinessError('LAB_RECON_FACTORY_QTY', '工厂数量必须是非负整数。');
    }
    for (const [value, label] of [[line.localEstimatedFen, '本店估价'], [line.factoryAmountFen, '工厂金额']] as const) {
      if (value !== undefined && (!Number.isSafeInteger(value) || value < 0)) {
        throw new BusinessError('LAB_RECON_AMOUNT', `${label}必须是非负整数（单位：分）。`);
      }
    }
    if (line.orderId) {
      if (orderIds.has(line.orderId)) throw new BusinessError('LAB_RECON_DUPLICATE', `加工单 ${line.orderNo} 重复出现在核对清单中。`);
      orderIds.add(line.orderId);
    }
    if (['DIFFERENCE', 'FOLLOW_UP'].includes(line.result) && !line.differenceReason?.trim()) {
      throw new BusinessError('LAB_RECON_REASON_REQUIRED', `请填写 ${line.orderNo} 的差异原因或跟进说明。`);
    }
  }
}

export function confirmationIssues(recon: Pick<LabReconciliation, 'lines' | 'factoryStatementTotalFen' | 'differenceNote'>): string[] {
  const issues: string[] = [];
  if (!recon.lines.length) issues.push('本月还没有可核对的加工单或工厂额外项');
  const summary = summarizeLabReconciliation(recon.lines, recon.factoryStatementTotalFen);
  if (summary.uncheckedCount) issues.push(`还有 ${summary.uncheckedCount} 行未核对`);
  if (summary.factoryDataMissingCount) issues.push(`还有 ${summary.factoryDataMissingCount} 行未填写工厂数量或金额（零费用请填 0）`);
  if ((summary.differenceCount || summary.statementLineDifferenceFen) && !recon.differenceNote?.trim()) {
    issues.push('存在差异或待跟进事项，请填写月度差异原因和后续安排');
  }
  return issues;
}

export interface SaveLabReconciliationInput {
  id?: string;
  period: string;
  factoryName: string;
  factoryId?: string;
  lines: LabReconciliationLine[];
  factoryStatementNo?: string;
  factoryStatementTotalFen?: number;
  differenceNote?: string;
}

function cleanText(value?: string) {
  return value?.trim() || undefined;
}

export async function saveLabReconciliation(input: SaveLabReconciliationInput, actorId: string): Promise<LabReconciliation> {
  await requireActor(actorId);
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(input.period)) throw new BusinessError('LAB_RECON_PERIOD', '请选择正确的核对月份。');
  const factoryName = input.factoryName.trim();
  if (!factoryName) throw new BusinessError('LAB_RECON_FACTORY', '请选择加工厂。');
  if (input.factoryStatementTotalFen !== undefined && (!Number.isSafeInteger(input.factoryStatementTotalFen) || input.factoryStatementTotalFen < 0)) {
    throw new BusinessError('LAB_RECON_STATEMENT_TOTAL', '工厂账单总额不正确。');
  }
  validateLines(input.lines);

  return db.transaction('rw', [db.labReconciliations, db.outbox, db.auditEvents], async () => {
    const before = input.id
      ? await db.labReconciliations.get(input.id)
      : await db.labReconciliations.where('[period+factoryName]').equals([input.period, factoryName]).first();
    if (before?.status === 'CONFIRMED') throw new BusinessError('LAB_RECON_LOCKED', '该月核对已确认；如需修改，请先重新打开。');
    const timestamp = nowIso();
    const saved: LabReconciliation = {
      ...(before ?? { ...baseFields(), id: input.id ?? `lab-recon-${input.period}-${factoryName}` }),
      period: input.period,
      factoryName,
      factoryId: input.factoryId || before?.factoryId,
      status: before?.status ?? 'DRAFT',
      lines: input.lines.map((line) => ({ ...line, id: line.id || createId() })),
      factoryStatementNo: cleanText(input.factoryStatementNo),
      factoryStatementTotalFen: input.factoryStatementTotalFen,
      differenceNote: cleanText(input.differenceNote),
      confirmedAt: before?.confirmedAt,
      confirmedBy: before?.confirmedBy,
      updatedAt: timestamp,
      syncVersion: (before?.syncVersion ?? 0) + 1,
    };
    await db.labReconciliations.put(saved);
    await queueUpsert('LabReconciliation', saved);
    await recordAudit({
      actorId,
      action: before ? 'UPDATE' : 'CREATE',
      entityType: 'LabReconciliation',
      entityId: saved.id,
      summary: `保存 ${saved.period} ${saved.factoryName} 月度加工核对：${saved.lines.length} 行`,
      before,
      after: saved,
    });
    return saved;
  });
}

export async function confirmLabReconciliation(id: string, actorId: string): Promise<LabReconciliation> {
  await requireActor(actorId);
  return db.transaction('rw', [db.labReconciliations, db.outbox, db.auditEvents], async () => {
    const before = await db.labReconciliations.get(id);
    if (!before) throw new BusinessError('LAB_RECON_NOT_FOUND', '核对记录不存在，请先保存。');
    if (before.status === 'CONFIRMED') return before;
    const issues = confirmationIssues(before);
    if (issues.length) throw new BusinessError('LAB_RECON_NOT_READY', `暂时不能确认：${issues.join('；')}。`);
    const timestamp = nowIso();
    const saved: LabReconciliation = {
      ...before,
      status: 'CONFIRMED',
      confirmedAt: timestamp,
      confirmedBy: actorId,
      updatedAt: timestamp,
      syncVersion: before.syncVersion + 1,
    };
    await db.labReconciliations.put(saved);
    await queueUpsert('LabReconciliation', saved);
    await recordAudit({
      actorId, action: 'CONFIRM', entityType: 'LabReconciliation', entityId: saved.id,
      summary: `确认 ${saved.period} ${saved.factoryName} 月度加工核对`, before, after: saved,
    });
    return saved;
  });
}

export async function reopenLabReconciliation(id: string, actorId: string): Promise<LabReconciliation> {
  await requireActor(actorId);
  return db.transaction('rw', [db.labReconciliations, db.outbox, db.auditEvents], async () => {
    const before = await db.labReconciliations.get(id);
    if (!before) throw new BusinessError('LAB_RECON_NOT_FOUND', '核对记录不存在。');
    const timestamp = nowIso();
    const saved: LabReconciliation = {
      ...before,
      status: 'DRAFT',
      confirmedAt: undefined,
      confirmedBy: undefined,
      updatedAt: timestamp,
      syncVersion: before.syncVersion + 1,
    };
    await db.labReconciliations.put(saved);
    await queueUpsert('LabReconciliation', saved);
    await recordAudit({
      actorId, action: 'REVISE', entityType: 'LabReconciliation', entityId: saved.id,
      summary: `重新打开 ${saved.period} ${saved.factoryName} 月度加工核对`, before, after: saved,
    });
    return saved;
  });
}
