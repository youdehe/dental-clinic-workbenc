import { describe, expect, it } from 'vitest';
import type { Encounter, OralExam, Receivable } from './types';
import { buildToothHistory, parseToothCodes } from './toothHistory';

function encounter(id: string, scheduledAt: string, treatment: string, patch: Partial<Encounter> = {}): Encounter {
  return {
    id, tenantId: 't', clinicId: 'c', createdAt: scheduledAt, updatedAt: scheduledAt, syncVersion: 1,
    patientId: 'p1', dentistId: 'd1', scheduledAt, status: 'COMPLETED', visitType: 'FOLLOW_UP',
    recordWrittenAt: scheduledAt, treatment, ...patch,
  };
}

function bill(id: string, issuedAt: string, items: Receivable['items'], patch: Partial<Receivable> = {}): Receivable {
  return {
    id, tenantId: 't', clinicId: 'c', createdAt: issuedAt, updatedAt: issuedAt, syncVersion: 1,
    billNo: id, patientId: 'p1', dentistId: 'd1', issuedAt, items, totalFen: 100,
    receivedFen: 100, status: 'PAID', ...patch,
  };
}

describe('toothHistory', () => {
  it('解析明确的 FDI 与中文象限牙位，不把日期或数量当牙位', () => {
    expect(parseToothCodes('16、17 根管治疗；21 全冠')).toEqual(['16', '17', '21']);
    expect(parseToothCodes('右上第一磨牙行根管治疗')).toEqual(['16']);
    expect(parseToothCodes('2026-12-14 复诊，根管治疗')).toEqual([]);
    expect(parseToothCodes('根管工作长度 16 mm，17 根管充填')).toEqual(['17']);
  });

  it('16 先根管再牙冠：保留完整历程，当前图标更新为牙冠', () => {
    const history = buildToothHistory({
      encounters: [
        encounter('e-crown', '2026-12-10T02:00:00.000Z', '16 全冠修复，冠就位'),
        encounter('e-rct', '2026-11-02T02:00:00.000Z', '16 根管治疗，根管充填'),
      ],
    });
    const tooth = history.get('16');
    expect(tooth?.events.map((event) => event.kind)).toEqual(['ROOT_CANAL', 'CROWN']);
    expect(tooth?.current?.kind).toBe('CROWN');
    expect(tooth?.current?.sourceId).toBe('e-crown');
  });

  it('按检查日期回看历史，不提前显示后来完成的牙冠', () => {
    const input = {
      encounters: [
        encounter('e-rct', '2026-11-02T02:00:00.000Z', '16 根管治疗'),
        encounter('e-crown', '2026-12-10T02:00:00.000Z', '16 全冠修复'),
      ],
    };
    const beforeCrown = buildToothHistory(input, '2026-11-30').get('16');
    expect(beforeCrown?.events.map((event) => event.kind)).toEqual(['ROOT_CANAL']);
    expect(beforeCrown?.current?.kind).toBe('ROOT_CANAL');
  });

  it('同一次病历中的多颗牙和多个项目分别归属，不猜测无牙位项目', () => {
    const history = buildToothHistory({
      encounters: [
        encounter('e1', '2026-12-10T02:00:00.000Z', '16、17 根管治疗；16 树脂充填；36 全冠修复；根管治疗'),
      ],
    });
    expect(history.get('16')?.events.map((event) => event.kind)).toEqual(['ROOT_CANAL', 'FILLING']);
    expect(history.get('17')?.events.map((event) => event.kind)).toEqual(['ROOT_CANAL']);
    expect(history.get('36')?.current?.kind).toBe('CROWN');
    expect(history.size).toBe(3);
  });

  it('治疗方案、建议、未实施项目以及预约/取消记录不生成治疗状态', () => {
    const history = buildToothHistory({
      encounters: [
        encounter('e-plan', '2026-12-10T02:00:00.000Z', '16 建议根管治疗，后期行全冠修复；17 未行根管治疗', { treatmentPlan: '16 根管治疗后冠修复' }),
        encounter('e-booked', '2026-12-11T02:00:00.000Z', '16 全冠修复', { status: 'BOOKED', recordWrittenAt: undefined }),
        encounter('e-cancel', '2026-12-12T02:00:00.000Z', '16 全冠修复', { status: 'CANCELLED' }),
      ],
    });
    expect(history.size).toBe(0);
  });

  it('已支付收费项目可补充牙位治疗；作废账单和无牙位项目不生成', () => {
    const history = buildToothHistory({
      encounters: [],
      receivables: [
        bill('b-paid', '2026-12-10T02:00:00.000Z', [
          { name: '16 全瓷冠', tooth: '16', category: '修复', quantity: 1, unitPriceFen: 100, amountFen: 100 },
          { name: '根管治疗', category: '牙体牙髓', quantity: 1, unitPriceFen: 100, amountFen: 100 },
        ]),
        bill('b-void', '2026-12-11T02:00:00.000Z', [
          { name: '17 全冠', tooth: '17', category: '修复', quantity: 1, unitPriceFen: 100, amountFen: 100 },
        ], { status: 'VOID' }),
      ],
    });
    expect(history.get('16')?.current?.kind).toBe('CROWN');
    expect(history.has('17')).toBe(false);
  });

  it('病历口腔检查中的明确治疗现状也可汇总，并与处置去重', () => {
    const history = buildToothHistory({
      encounters: [encounter('e-exam-note', '2026-12-10T02:00:00.000Z', '16 全冠修复', {
        oralExam: '16 根管治疗后，全冠边缘密合',
      })],
    });
    expect(history.get('16')?.events.map((event) => event.kind)).toEqual(['ROOT_CANAL', 'CROWN']);
  });

  it('后来的龋损检查不会把牙位主状态从根管或牙冠覆盖回龋损', () => {
    const exam: OralExam = {
      id: 'o1', tenantId: 't', clinicId: 'c', createdAt: '2026-12-12', updatedAt: '2026-12-12', syncVersion: 1,
      patientId: 'p1', examinedAt: '2026-12-12T02:00:00.000Z', examinerId: 'd1',
      findings: { 16: [{ kind: 'CARIES', note: '继发龋评估' }] },
    };
    const history = buildToothHistory({
      encounters: [encounter('e-rct', '2026-11-02T02:00:00.000Z', '16 根管治疗')],
      oralExams: [exam],
    });
    expect(history.get('16')?.events.map((event) => event.kind)).toEqual(['ROOT_CANAL', 'CARIES']);
    expect(history.get('16')?.current?.kind).toBe('ROOT_CANAL');
  });
});
