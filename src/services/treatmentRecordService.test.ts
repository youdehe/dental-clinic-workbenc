import { describe, expect, it } from 'vitest';
import type { Encounter, Receivable, ReceivableItem, User } from '@/domain/types';
import { buildTreatmentRecordGroups, filterTreatmentRecordGroups } from './treatmentRecordService';

const base = '2026-12-16T08:00:00';

const dentistA: User = {
  id: 'u-a', tenantId: 't', clinicId: 'c', createdAt: base, updatedAt: base, syncVersion: 1,
  name: '张医生', role: 'DENTIST', title: '医师', active: true, initials: '张', color: '#168f88',
};
const dentistB: User = {
  id: 'u-b', tenantId: 't', clinicId: 'c', createdAt: base, updatedAt: base, syncVersion: 1,
  name: '李医生', role: 'DENTIST', title: '医师', active: true, initials: '李', color: '#168f88',
};
const users = [dentistA, dentistB];

function encounter(overrides: Partial<Encounter> & { id: string }): Encounter {
  return {
    tenantId: 't', clinicId: 'c', createdAt: base, updatedAt: base, syncVersion: 1,
    patientId: 'p-1', dentistId: 'u-a', scheduledAt: '2026-12-16T09:30:00',
    status: 'COMPLETED', visitType: 'NEW',
    ...overrides,
  };
}

function item(overrides: Partial<ReceivableItem> = {}): ReceivableItem {
  return {
    id: 'item-1', name: '口腔检查费', category: '检查', quantity: 1,
    unitPriceFen: 1500, amountFen: 1500,
    ...overrides,
  };
}

function bill(overrides: Partial<Receivable> & { id: string; encounterId: string }): Receivable {
  return {
    tenantId: 't', clinicId: 'c', createdAt: base, updatedAt: base, syncVersion: 1,
    billNo: `B-${overrides.id}`, patientId: 'p-1', dentistId: 'u-a', issuedAt: base,
    items: [item()], totalFen: 1500, receivedFen: 1500, status: 'PAID',
    ...overrides,
  };
}

describe('处置记录分组', () => {
  it('同一就诊多张应收单合并为完结，保留项目单价、数量、总价和医生', () => {
    const e = encounter({ id: 'e-1' });
    const bills = [
      bill({
        id: 'b-1',
        encounterId: 'e-1',
        items: [item({ id: 'i-1', name: 'X线根尖片', pricingOptionName: '牙片', unit: '次', quantity: 1, unitPriceFen: 2200, amountFen: 1823 })],
        totalFen: 1823,
        receivedFen: 1823,
      }),
      bill({
        id: 'b-2',
        encounterId: 'e-1',
        items: [item({ id: 'i-2', name: '根管预备费', unit: '根管', quantity: 2, unitPriceFen: 11200, amountFen: 12000, tooth: '16', dentistId: 'u-b' })],
        totalFen: 12000,
        receivedFen: 12000,
      }),
    ];
    const [group] = buildTreatmentRecordGroups({ encounters: [e], receivables: bills, users });
    expect(group.status).toBe('COMPLETED');
    expect(group.statusLabel).toBe('完结');
    expect(group.statusTone).toBe('green');
    expect(group.receivableIds).toEqual(['b-1', 'b-2']);
    expect(group.totalFen).toBe(13823);
    expect(group.outstandingFen).toBe(0);
    expect(group.lines).toHaveLength(2);
    expect(group.lines[0]).toMatchObject({
      name: 'X线根尖片（牙片）', unit: '次', quantity: 1, unitPriceFen: 2200, amountFen: 1823,
      dentistName: '张医生', source: 'RECEIVABLE',
    });
    expect(group.lines[1]).toMatchObject({
      name: '根管预备费', unit: '根管', quantity: 2, unitPriceFen: 11200, amountFen: 12000,
      dentistName: '李医生', tooth: '16', toothCodes: ['16'],
    });
  });

  it('按已收金额区分待收费与欠费', () => {
    const pending = encounter({ id: 'e-pending', scheduledAt: '2026-12-15T09:00:00' });
    const debt = encounter({ id: 'e-debt', scheduledAt: '2026-12-14T09:00:00' });
    const groups = buildTreatmentRecordGroups({
      encounters: [pending, debt],
      receivables: [
        bill({ id: 'b-pending', encounterId: 'e-pending', totalFen: 5000, receivedFen: 0, status: 'OPEN' }),
        bill({ id: 'b-debt', encounterId: 'e-debt', totalFen: 9000, receivedFen: 3000, status: 'PARTIAL' }),
      ],
      users,
    });
    const byId = new Map(groups.map((group) => [group.encounter.id, group]));
    expect(byId.get('e-pending')).toMatchObject({ status: 'PENDING', statusLabel: '待收费', statusTone: 'orange', totalFen: 5000, outstandingFen: 5000 });
    expect(byId.get('e-debt')).toMatchObject({ status: 'DEBT', statusLabel: '欠费', statusTone: 'red', totalFen: 9000, outstandingFen: 6000 });
  });

  it('无应收单时回退病历处置原文，金额标注未核算且不虚构应收', () => {
    const e = encounter({ id: 'e-clinical', treatment: '树脂充填\n\n窝沟封闭', diagnosis: '龋病' });
    const diagnosisOnly = encounter({ id: 'e-diagnosis', scheduledAt: '2026-12-13T09:00:00', treatment: '  ', diagnosis: '慢性牙周炎' });
    const groups = buildTreatmentRecordGroups({ encounters: [e, diagnosisOnly], receivables: [], users });
    const byId = new Map(groups.map((group) => [group.encounter.id, group]));
    const clinical = byId.get('e-clinical')!;
    expect(clinical.status).toBe('UNPRICED');
    expect(clinical.statusLabel).toBe('待划价');
    expect(clinical.receivableIds).toEqual([]);
    expect(clinical.totalFen).toBeUndefined();
    expect(clinical.outstandingFen).toBeUndefined();
    expect(clinical.lines.map((line) => line.name)).toEqual(['树脂充填', '窝沟封闭']);
    expect(clinical.lines[0]).toMatchObject({ quantity: 1, dentistName: '张医生', source: 'CLINICAL', toothCodes: [] });
    expect(clinical.lines[0].unitPriceFen).toBeUndefined();
    expect(clinical.lines[0].amountFen).toBeUndefined();
    expect(byId.get('e-diagnosis')!.lines.map((line) => line.name)).toEqual(['慢性牙周炎']);
  });

  it('排除已取消/删除的就诊，忽略作废与已删除的应收单', () => {
    const valid = encounter({ id: 'e-valid', treatment: '洁牙' });
    const cancelled = encounter({ id: 'e-cancelled', status: 'CANCELLED', treatment: '洁牙' });
    const deleted = encounter({ id: 'e-deleted', deletedAt: base, treatment: '洁牙' });
    const voidBillEncounter = encounter({ id: 'e-void', treatment: '补牙', scheduledAt: '2026-12-12T09:00:00' });
    const deletedBillEncounter = encounter({ id: 'e-deleted-bill', treatment: '补牙', scheduledAt: '2026-12-11T09:00:00' });
    const groups = buildTreatmentRecordGroups({
      encounters: [valid, cancelled, deleted, voidBillEncounter, deletedBillEncounter],
      receivables: [
        bill({ id: 'b-void', encounterId: 'e-void', status: 'VOID', totalFen: 5000, receivedFen: 0 }),
        bill({ id: 'b-deleted', encounterId: 'e-deleted-bill', deletedAt: base, totalFen: 5000, receivedFen: 0 }),
      ],
      users,
    });
    expect(groups.map((group) => group.encounter.id).sort()).toEqual(['e-deleted-bill', 'e-valid', 'e-void']);
    const byId = new Map(groups.map((group) => [group.encounter.id, group]));
    expect(byId.get('e-void')).toMatchObject({ status: 'UNPRICED', receivableIds: [], lines: [expect.objectContaining({ name: '补牙', source: 'CLINICAL' })] });
    expect(byId.get('e-deleted-bill')!.receivableIds).toEqual([]);
  });

  it('牙位字段支持多颗与区域，病历原文只提取明确牙位，避免把金额或年份误识别为牙位', () => {
    const e = encounter({ id: 'e-teeth', treatment: '16、17 树脂充填；2026-12-16 复诊' });
    const [clinical] = buildTreatmentRecordGroups({ encounters: [e], receivables: [], users });
    expect(clinical.lines[0].toothCodes).toEqual(['16', '17']);

    const priced = encounter({ id: 'e-priced' });
    const [group] = buildTreatmentRecordGroups({
      encounters: [priced],
      receivables: [bill({
        id: 'b-teeth', encounterId: 'e-priced',
        items: [item({ tooth: '16，17、26', region: '咬合面' })],
      })],
      users,
    });
    expect(group.lines[0]).toMatchObject({ toothCodes: ['16', '17', '26'], region: '咬合面' });
  });

  it('有应收明细时不重复拼接病历处置原文，并按就诊时间倒序排列', () => {
    const newer = encounter({ id: 'e-newer', scheduledAt: '2026-12-16T10:00:00', treatment: '病历原文', diagnosis: '诊断文本' });
    const older = encounter({ id: 'e-older', scheduledAt: '2026-12-10T10:00:00', treatment: '旧处置' });
    const groups = buildTreatmentRecordGroups({
      encounters: [older, newer],
      receivables: [bill({ id: 'b-newer', encounterId: 'e-newer' })],
      users,
    });
    expect(groups.map((group) => group.encounter.id)).toEqual(['e-newer', 'e-older']);
    expect(groups[0].lines).toHaveLength(1);
    expect(groups[0].hasClinicalText).toBe(true);
    expect(groups[1].lines.map((line) => line.name)).toEqual(['旧处置']);
  });

  it('旧明细缺失单位时按数量推算展示单价，缺失数量按 1 处理', () => {
    const e = encounter({ id: 'e-legacy' });
    const legacyItem = {
      name: '旧项目', category: '治疗', quantity: 0, amountFen: 3000,
    } as unknown as ReceivableItem;
    const computedItem = {
      name: '估算单价', category: '治疗', quantity: 3, amountFen: 3000,
    } as unknown as ReceivableItem;
    const [group] = buildTreatmentRecordGroups({
      encounters: [e],
      receivables: [bill({ id: 'b-legacy', encounterId: 'e-legacy', items: [legacyItem, computedItem], totalFen: 6000, receivedFen: 6000 })],
      users,
    });
    expect(group.lines[0]).toMatchObject({ name: '旧项目', quantity: 1, unitPriceFen: undefined, amountFen: 3000 });
    expect(group.lines[1]).toMatchObject({ name: '估算单价', quantity: 3, unitPriceFen: 1000, amountFen: 3000 });
  });
});

describe('处置记录筛选', () => {
  const groups = buildTreatmentRecordGroups({
    encounters: [
      encounter({ id: 'e-1', scheduledAt: '2026-12-16T09:00:00', visitType: 'NEW' }),
      encounter({ id: 'e-2', scheduledAt: '2026-12-12T09:00:00', visitType: 'FOLLOW_UP' }),
      encounter({ id: 'e-3', scheduledAt: '2026-12-08T09:00:00', treatment: '超声洁治' }),
    ],
    receivables: [
      bill({ id: 'b-1', encounterId: 'e-1', items: [item({ name: '种植体植入' })], totalFen: 1500, receivedFen: 1500 }),
      bill({ id: 'b-2', encounterId: 'e-2', items: [item({ name: '树脂充填' })], totalFen: 3000, receivedFen: 1000, status: 'PARTIAL' }),
    ],
    users,
  });

  it('按状态、就诊日期范围和关键词组合筛选', () => {
    expect(filterTreatmentRecordGroups(groups, 'DEBT', '', '', '').map((group) => group.encounter.id)).toEqual(['e-2']);
    expect(filterTreatmentRecordGroups(groups, 'UNPRICED', '', '', '').map((group) => group.encounter.id)).toEqual(['e-3']);
    expect(filterTreatmentRecordGroups(groups, 'ALL', '2026-12-10', '2026-12-15', '').map((group) => group.encounter.id)).toEqual(['e-2']);
    expect(filterTreatmentRecordGroups(groups, 'ALL', '', '2026-12-10', '').map((group) => group.encounter.id)).toEqual(['e-3']);
    expect(filterTreatmentRecordGroups(groups, 'ALL', '2026-12-09', '', '').map((group) => group.encounter.id)).toEqual(['e-1', 'e-2']);
    expect(filterTreatmentRecordGroups(groups, 'ALL', '', '', '洁治').map((group) => group.encounter.id)).toEqual(['e-3']);
    expect(filterTreatmentRecordGroups(groups, 'ALL', '', '', '树脂').map((group) => group.encounter.id)).toEqual(['e-2']);
    expect(filterTreatmentRecordGroups(groups, 'COMPLETED', '', '', '树脂')).toEqual([]);
  });
});
