import { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, CheckCircle2, Crosshair, ShieldCheck, Sparkles, XCircle } from 'lucide-react';
import type { RecordTextField, VisitType } from '@/domain/types';
import { RECORD_FIELD_LABELS } from '@/services/recordSettingsService';
import type { ClinicalSpecialtyKey } from '@/services/clinicalSuggestionService';
import {
  buildRecordQualityReport, type RecordValues,
} from '@/services/recordQualityService';
import { Modal } from './ui';

/**
 * 规范检查弹窗：错误必须补齐；警告可补入建议、定位修改或逐项忽略。
 * 忽略只对本次审核有效，不会写入病历，也不会改变字段规则。
 */
export function RecordQualityModal({
  open, values, visitType, visibleFields, requiredFields, specialties, reviewKey,
  saving, onClose, onApply, onLocate, onConfirm,
}: {
  open: boolean;
  values: RecordValues;
  visitType: VisitType;
  visibleFields: RecordTextField[];
  requiredFields: RecordTextField[];
  specialties: ClinicalSpecialtyKey[];
  reviewKey: string;
  saving?: boolean;
  onClose: () => void;
  onApply: (field: RecordTextField, suggestion: string) => void;
  onLocate: (field: RecordTextField) => void;
  onConfirm: () => void;
}) {
  const [ignored, setIgnored] = useState<Set<string>>(() => new Set());
  const [applied, setApplied] = useState<Set<string>>(() => new Set());

  useEffect(() => {
    setIgnored(new Set());
    setApplied(new Set());
  }, [reviewKey]);

  const report = useMemo(() => buildRecordQualityReport({
    values, visitType, visibleFields, requiredFields, specialties,
  }), [values, visitType, visibleFields, requiredFields, specialties]);

  const pendingWarnings = report.issues
    .filter((item) => item.severity === 'warning' && !ignored.has(item.id) && !applied.has(item.id));
  const blocked = report.errorCount > 0 || pendingWarnings.length > 0 || !!saving;
  const resolvedWarnings = report.warningCount - pendingWarnings.length;

  return <Modal
    open={open}
    onClose={onClose}
    title={<span className="rq-title"><ShieldCheck size={18} />病历规范检查</span>}
    width={820}
    className="rq-modal"
    backdropClassName="rq-backdrop"
    bodyClassName="rq-body"
    footerClassName="rq-footer"
    footer={<>
      <span className="rq-footer-status">
        {report.errorCount > 0 ? `还有 ${report.errorCount} 项必填问题`
          : pendingWarnings.length > 0 ? `还有 ${pendingWarnings.length} 项待核对`
            : '已完成本次病历核对'}
      </span>
      <button type="button" className="rq-btn rq-btn-cancel" onClick={onClose} disabled={saving}>返回修改</button>
      <button type="button" className="rq-btn rq-btn-primary" disabled={blocked} onClick={onConfirm}>
        {saving ? '保存中…' : '确认无误，完成病历'}
      </button>
    </>}
  >
    <div className="rq-notice">
      <ShieldCheck size={15} />
      <span>检查仅用于完整性、占位符和前后一致性提示，不替代医生诊断。补入的规范表述仍需按患者实际情况审核修改。</span>
    </div>
    <div className="rq-summary">
      <div className={`rq-stat${report.errorCount ? ' has-error' : ''}`}>
        <XCircle size={17} /><span><b>{report.errorCount}</b> 项必填问题</span>
      </div>
      <div className={`rq-stat${pendingWarnings.length ? ' has-warning' : ''}`}>
        <AlertTriangle size={17} /><span><b>{pendingWarnings.length}</b> 项待核对提醒</span>
      </div>
      <div className="rq-stat rq-stat-plain">
        <CheckCircle2 size={17} /><span>字段已填 <b>{report.filledCount}/{report.visibleCount}</b></span>
      </div>
      {report.issues.some((item) => item.autoFill && item.suggestion && !ignored.has(item.id)) && <button
        type="button"
        className="rq-fill-all"
        onClick={() => {
          report.issues.filter((item) => item.autoFill && item.suggestion && !ignored.has(item.id))
            .forEach((item) => onApply(item.field, item.suggestion!));
        }}
      >
        <Sparkles size={13} />一键补入可自动生成的规范建议
      </button>}
    </div>

    <div className="rq-list">
      {report.issues.map((issue) => {
        const isIgnored = issue.severity === 'warning' && ignored.has(issue.id);
        return <section key={issue.id} className={`rq-item ${issue.severity}${isIgnored ? ' ignored' : ''}`}>
          <div className="rq-item-main">
            <span className="rq-item-icon">{issue.severity === 'error' ? <XCircle size={16} /> : <AlertTriangle size={16} />}</span>
            <div className="rq-item-copy">
              <div className="rq-item-title">
                <strong>{issue.title}</strong>
                <em>{RECORD_FIELD_LABELS[issue.field]}</em>
                {isIgnored && <span className="rq-ignored-tag">本次已忽略</span>}
              </div>
              <p>{issue.detail}</p>
              {issue.suggestion && !isIgnored && <div className="rq-suggestion">
                <Sparkles size={12} />
                <span>{issue.suggestion}</span>
              </div>}
            </div>
          </div>
          {!isIgnored && <div className="rq-item-actions">
            {issue.suggestion && <button type="button" className="rq-action primary" onClick={() => onApply(issue.field, issue.suggestion!)}>
              {issue.autoFill ? '补入建议' : '核实后补入'}
            </button>}
            <button type="button" className="rq-action" onClick={() => onLocate(issue.field)}>
              <Crosshair size={12} />定位字段
            </button>
            {issue.severity === 'warning' && <button type="button" className="rq-action muted" onClick={() => setIgnored((before) => new Set(before).add(issue.id))}>
              忽略此项
            </button>}
          </div>}
          {isIgnored && <div className="rq-item-actions">
            <button type="button" className="rq-action" onClick={() => setIgnored((before) => {
              const next = new Set(before); next.delete(issue.id); return next;
            })}>撤销忽略</button>
          </div>}
        </section>;
      })}
      {!report.issues.length && <div className="rq-empty">
        <CheckCircle2 size={34} />
        <strong>未发现完整性或一致性问题</strong>
        <span>请再核对诊断、处置和医嘱是否符合本次实际诊疗，然后确认完成病历。</span>
      </div>}
      {!report.errorCount && report.issues.length > 0 && pendingWarnings.length === 0 && resolvedWarnings > 0 && <div className="rq-all-handled">
        <CheckCircle2 size={14} />所有提醒均已补入、修改或忽略，请确认最终病历内容。
      </div>}
    </div>
  </Modal>;
}
