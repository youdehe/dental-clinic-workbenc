import { describe, expect, it } from 'vitest';
import {
  comparePeriodontalExams, createEmptySites, createTeethForVersion, summarizePeriodontal,
  type PerioThresholds,
} from './perio';
import { generateOralReport } from './oralReport';
import type {
  ClinicalAsset, Encounter, OralExam, PeriodontalExam, SiteRecord, ToothRecord,
} from './types';

const thresholds: PerioThresholds = { attentionPpd: 4, deepPpd: 6, stableChangeMm: 1 };

function dentition(ppdBySite: Record<string, number>, bopBySite: Record<string, string> = {}) {
  const teeth = createTeethForVersion('v1', { includedToothCodes: ['16'] });
  const sites = teeth.flatMap(createEmptySites) as SiteRecord[];
  const tooth = teeth.find((item) => item.toothCode === '16')!;
  sites.forEach((site) => {
    if (site.toothId !== tooth.id) return;
    const ppd = ppdBySite[site.siteCode];
    if (ppd !== undefined) {
      Object.assign(site, {
        status: 'EXAMINED', ppd, bop: bopBySite[site.siteCode] ?? 'NO',
        suppuration: 'NO', plaque: 'NO',
      });
    }
  });
  return { teeth: teeth as ToothRecord[], sites };
}

function perioExam(id: string, versionId: string, day: string): PeriodontalExam {
  return {
    id, examNo: `PE-${day}`, patientId: 'p1', examinedAt: `${day}T02:00:00.000Z`,
    examinerId: 'd1', status: 'CONFIRMED', currentVersionId: versionId, confirmedVersionId: versionId,
    type: 'PARTIAL', reference: 'CEJ', tenantId: 't', clinicId: 'c', createdAt: `${day}T02:00:00.000Z`,
    updatedAt: `${day}T02:00:00.000Z`, syncVersion: 1,
  } as unknown as PeriodontalExam;
}

function encounter(id: string, day: string, treatment: string, patch: Partial<Encounter> = {}): Encounter {
  return {
    id, tenantId: 't', clinicId: 'c', createdAt: `${day}T02:00:00.000Z`, updatedAt: `${day}T02:00:00.000Z`, syncVersion: 1,
    patientId: 'p1', dentistId: 'd1', scheduledAt: `${day}T02:00:00.000Z`, status: 'COMPLETED', visitType: 'FOLLOW_UP',
    recordWrittenAt: `${day}T02:20:00.000Z`, treatment, ...patch,
  };
}

function asset(id: string, title: string, mimeType = 'image/jpeg'): ClinicalAsset {
  return {
    id, title, mimeType, fileName: `${title}.jpg`, category: 'INTRAORAL_CAMERA', examinedAt: '2026-12-10T02:00:00.000Z',
    status: 'READY', size: 100, sha256: id, patientId: 'p1', tenantId: 't', clinicId: 'c',
    createdAt: '2026-12-10T02:00:00.000Z', updatedAt: '2026-12-10T02:00:00.000Z', syncVersion: 1,
  };
}

function oralExam(findings: OralExam['findings'], patch: Partial<OralExam> = {}): OralExam {
  return {
    id: 'oe1', patientId: 'p1', examinedAt: '2026-12-12T02:00:00.000Z', examinerId: 'd1', findings,
    tenantId: 't', clinicId: 'c', createdAt: '2026-12-12T02:00:00.000Z', updatedAt: '2026-12-12T02:00:00.000Z', syncVersion: 1,
    ...patch,
  };
}

describe('口腔综合报告生成', () => {
  it('基于真实牙位检查、治疗历程、牙周对比、病历与照片生成报告及建议', () => {
    const baselineData = dentition({ MB: 3, B: 3, DB: 4, ML: 3, L: 3, DL: 3 }, { MB: 'NO' });
    const latestData = dentition({ MB: 5, B: 3, DB: 4, ML: 4, L: 3, DL: 3 }, { MB: 'YES' });
    const baselineSummary = summarizePeriodontal(baselineData, thresholds, 'CEJ');
    const latestSummary = summarizePeriodontal(latestData, thresholds, 'CEJ');
    const comparison = comparePeriodontalExams(baselineData, latestData, thresholds, 'CEJ', 'CEJ');

    const report = generateOralReport({
      patientName: '测试患者',
      generatedOn: '2026-12-16',
      thresholds,
      encounters: [
        encounter('e-rct', '2026-11-02', '16 根管治疗'),
        encounter('e-crown', '2026-12-10', '16 全冠修复', { diagnosis: '16 牙体缺损', orders: '避免咀嚼过硬食物' }),
      ],
      oralExams: [
        oralExam({
          '16': [{ kind: 'CARIES', surface: '咬合面', note: '深龋评估' }],
          '21': [{ kind: 'DEFECT' }],
        }, { note: '口腔卫生一般' }),
      ],
      periodontal: {
        latest: { exam: perioExam('pe2', 'ver2', '2026-12-10'), summary: latestSummary },
        baseline: { exam: perioExam('pe1', 'ver1', '2026-11-02'), summary: baselineSummary },
        comparison,
      },
      assets: [asset('a1', '口内照片-正面'), asset('a2', '全景片', 'application/pdf')],
    });

    expect(report.title).toBe('口腔综合检查报告');
    expect(report.findings).toContain('16（右上第一磨牙）');
    expect(report.findings).toContain('龋损');
    expect(report.findings).toContain('深龋评估');
    expect(report.findings).toContain('21（左上中切牙）');
    expect(report.findings).toContain('根管治疗');
    expect(report.findings).toContain('牙冠修复');
    expect(report.findings).toContain('PE-2026-12-10');
    expect(report.findings).toContain('PE-2026-11-02');
    expect(report.findings).toContain('BOP');
    expect(report.findings).toContain('可比位点 6 个');
    expect(report.findings).toContain('16 牙体缺损');
    expect(report.findings).toContain('避免咀嚼过硬食物');
    expect(report.findings).toContain('图片 1 张');
    expect(report.findings).toContain('口内照片-正面');
    expect(report.findings).toContain('口腔卫生一般');

    expect(report.diagnosis).toContain('不等同于最终诊断');
    expect(report.diagnosis).toContain('龋损/缺损');
    expect(report.diagnosis).toContain('加重位点');
    expect(report.diagnosis).toContain('根管治疗');

    expect(report.advice).toContain('巴氏刷牙法');
    expect(report.advice).toContain('复查牙周检查');
    expect(report.advice).toContain('充填');
    expect(report.advice).toContain('须由接诊医生审核确认');

    expect(report.referencedExamVersionIds).toEqual(['ver2', 'ver1']);
    expect(report.referencedAssetIds).toEqual(['a1', 'a2']);
    expect(report.patientSummary).toContain('16');
    expect(report.patientSummary).toContain('加重');
    expect(report.keyPoints.length).toBeGreaterThan(3);
  });

  it('无检查、病历、牙周或照片时不虚构内容，并提示资料不足', () => {
    const report = generateOralReport({
      patientName: '空白患者',
      generatedOn: '2026-12-16',
      thresholds,
      encounters: [],
      oralExams: [],
      assets: [],
    });

    expect(report.findings).toContain('尚无已保存的口腔检查记录');
    expect(report.findings).toContain('暂无已确认的牙周检查');
    expect(report.findings).toContain('暂无已书写内容的既往病历记录');
    expect(report.findings).toContain('暂无已就绪的影像或照片资料');
    expect(report.findings).not.toContain('PPD');
    expect(report.diagnosis).toContain('尚无已确认牙周检查');
    expect(report.diagnosis).toContain('资料有限');
    expect(report.advice).toContain('完善检查');
    expect(report.referencedExamVersionIds).toEqual([]);
    expect(report.referencedAssetIds).toEqual([]);
    expect(report.patientSummary).toContain('尚缺少');
  });

  it('明确勾选本次牙体未见异常时如实表达，不生成龋损治疗建议', () => {
    const report = generateOralReport({
      patientName: '正常患者',
      generatedOn: '2026-12-16',
      thresholds,
      encounters: [],
      oralExams: [oralExam({}, { allNormal: true })],
      assets: [],
    });

    expect(report.findings).toContain('本次牙体未见异常');
    expect(report.advice).toContain('牙体复查');
    expect(report.patientSummary).toContain('牙体未见异常');
  });

  it('未完成/取消的就诊不会进入既往病历摘要', () => {
    const report = generateOralReport({
      patientName: '患者',
      generatedOn: '2026-12-16',
      thresholds,
      encounters: [
        encounter('booked', '2026-12-15', '16 根管治疗', { status: 'BOOKED', recordWrittenAt: undefined }),
        encounter('cancel', '2026-12-14', '16 全冠修复', { status: 'CANCELLED' }),
      ],
      oralExams: [],
      assets: [],
    });
    expect(report.findings).not.toContain('根管治疗');
    expect(report.findings).not.toContain('牙冠修复');
    expect(report.findings).toContain('暂无已书写内容的既往病历记录');
  });
});
