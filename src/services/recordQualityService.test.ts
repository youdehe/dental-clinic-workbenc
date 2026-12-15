import { describe, expect, it } from 'vitest';
import { RECORD_FIELD_KEYS } from './recordSettingsService';
import {
  appendRecordSuggestion, buildRecordQualityReport, recordContentSignature,
} from './recordQualityService';
import type { RecordValues } from './recordQualityService';

function values(patch: Partial<RecordValues> = {}): RecordValues {
  const base = Object.fromEntries(RECORD_FIELD_KEYS.map((key) => [key, ''])) as RecordValues;
  return { ...base, ...patch };
}

describe('recordQualityService', () => {
  it('必填字段缺失产生阻断错误', () => {
    const report = buildRecordQualityReport({
      values: values(), requiredFields: ['chiefComplaint', 'diagnosis'],
    });
    expect(report.errorCount).toBe(2);
    expect(report.issues.filter((item) => item.id.startsWith('required:')).every((item) => item.severity === 'error')).toBe(true);
  });

  it('未替换的牙位占位符会被提醒', () => {
    const report = buildRecordQualityReport({
      values: values({ chiefComplaint: '__ 牙疼痛 3 天' }),
    });
    expect(report.issues.some((item) => item.id === 'placeholder:chiefComplaint')).toBe(true);
  });

  it('拔牙处置后缺少医嘱时给出外科规范建议，且不覆盖原文', () => {
    const current = values({ treatment: '局麻下拔除 __ 牙，压迫止血。', diagnosis: '残根' });
    const report = buildRecordQualityReport({ values: current, specialties: ['surgery'] });
    const issue = report.issues.find((item) => item.id === 'missing:orders-after-treatment');
    expect(issue?.suggestion).toContain('24 小时内');
    const next = appendRecordSuggestion(current.orders, issue!.suggestion!);
    expect(next).toBe(issue!.suggestion!);
    expect(appendRecordSuggestion(next, issue!.suggestion!)).toBe(next);
  });

  it('过敏史和既往史建议明确要求医生核实，不允许一键盲目补入', () => {
    const report = buildRecordQualityReport({ values: values() });
    const allergy = report.issues.find((item) => item.id === 'missing:allergies');
    const history = report.issues.find((item) => item.id === 'missing:pastHistory');
    expect(allergy?.autoFill).toBe(false);
    expect(history?.autoFill).toBe(false);
    expect(allergy?.detail).toContain('核实');
  });

  it('重复段落和诊断/处置不一致可被发现', () => {
    const report = buildRecordQualityReport({
      values: values({
        diagnosis: '牙列不齐',
        treatment: '开髓、拔髓，根管预备。',
        orders: '避免咬硬物。\n避免咬硬物。',
      }),
    });
    expect(report.issues.some((item) => item.id === 'consistency:endo-diagnosis-treatment')).toBe(true);
    expect(report.issues.some((item) => item.id === 'duplicate:orders')).toBe(true);
  });

  it('内容指纹可识别审核后的修改', () => {
    const before = values({ chiefComplaint: '复诊' });
    const after = { ...before, chiefComplaint: '复诊，无不适' };
    expect(recordContentSignature(before)).toBe(recordContentSignature({ ...before }));
    expect(recordContentSignature(before)).not.toBe(recordContentSignature(after));
  });
});
