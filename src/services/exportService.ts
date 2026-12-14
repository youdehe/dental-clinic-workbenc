import { db } from '@/data/db';
import type { AuditEvent, Patient, PeriodontalSnapshot } from '@/domain/types';
import type { ComparisonResult } from '@/domain/perio';
import { SITE_LABELS } from '@/domain/labels';
import { downloadBlob, formatDate } from './id';

function escapeCsv(value: unknown): string {
  const text = value === undefined || value === null ? '' : String(value);
  return /[",\n\r]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

function csvFile(headers: string[], rows: unknown[][], fileName: string) {
  const content = '﻿' + [headers, ...rows].map((row) => row.map(escapeCsv).join(',')).join('\r\n');
  downloadBlob(new Blob([content], { type: 'text/csv;charset=utf-8' }), fileName);
}

export function exportPatientsCsv(patients: Patient[]) {
  csvFile(
    ['门诊编号', '姓名', '性别', '出生日期', '电话', '来源', '来源患者编号', '过敏史', '全身病史', '最近就诊', '标签'],
    patients.map((p) => [p.chartNo, p.name, p.gender, p.birthDate, p.phone, p.source, p.sourcePatientId, p.allergies, p.medicalHistory, p.lastVisitAt, p.tags.join('|')]),
    `患者列表_${formatDate(new Date().toISOString())}.csv`,
  );
}

export function exportExamSitesCsv(snapshot: PeriodontalSnapshot, patientName: string) {
  const toothMap = new Map(snapshot.teeth.map((t) => [t.id, t]));
  csvFile(
    ['检查编号', '检查版本', '患者', '检查日期', '牙位', '位点', '牙位类型', '是否纳入', '检查状态', 'PPD_mm', '龈缘_mm', 'CAL_mm', 'CAL来源', 'BOP', '溢脓', '菌斑', '无法评估原因', '备注'],
    snapshot.sites.map((site) => {
      const tooth = toothMap.get(site.toothId);
      return [
        snapshot.exam.examNo, snapshot.version.version, patientName, snapshot.exam.examinedAt,
        tooth?.toothCode, site.siteCode ? `${site.siteCode} ${SITE_LABELS[site.siteCode]}` : '',
        tooth?.objectType, tooth?.included ? '是' : '否', site.status, site.ppd,
        site.gingivalMargin, site.cal, site.calSource, site.bop, site.suppuration, site.plaque,
        site.unableReason, site.note,
      ];
    }),
    `${snapshot.exam.examNo}_六位点_${formatDate(new Date().toISOString())}.csv`,
  );
}

export function exportComparisonCsv(rows: ComparisonResult['rows'], examNo: string) {
  csvFile(
    ['牙位', '位点', '基线PPD', '本次PPD', 'PPD差值', '基线CAL', '本次CAL', 'CAL差值', 'BOP变化', '分类', '原因'],
    rows.map((row) => [row.toothCode, row.siteCode, row.basePpd, row.currentPpd, row.ppdDiff, row.baseCal, row.currentCal, row.calDiff, row.bopChange, row.category, row.reason]),
    `${examNo}_复查对比_${formatDate(new Date().toISOString())}.csv`,
  );
}

export function exportAuditCsv(events: AuditEvent[]) {
  csvFile(
    ['时间', '操作者', '动作', '对象类型', '对象ID', '摘要', '结果', '来源', '请求ID'],
    events.map((event) => [event.createdAt, event.actorId, event.action, event.entityType, event.entityId, event.summary, event.result, event.source, event.requestId]),
    `审计日志_${formatDate(new Date().toISOString())}.csv`,
  );
}
