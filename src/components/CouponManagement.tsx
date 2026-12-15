import { useEffect, useMemo, useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { Gift, Pencil, Plus, Power, Send, Trash2, WandSparkles } from 'lucide-react';
import { db } from '@/data/db';
import type {
  CouponGrantRule, CouponInstance, CouponTemplate, MemberDiscountScope, MembershipLevel,
} from '@/domain/types';
import { useSession } from '@/services/session';
import { formatMoneyFen, toAmountInput } from '@/services/financeService';
import { todayLocal } from '@/services/id';
import {
  COUPON_LEVEL_LABELS, couponRuleDescription, deleteCouponGrantRule, deleteCouponTemplate,
  findCouponRecipients, grantCouponsManually, runAutomaticCouponGrants, saveCouponGrantRule,
  saveCouponTemplate,
} from '@/services/couponService';
import { MemberScopeEditor, scopeSummary } from './MemberScopeEditor';
import { DateTimePicker } from './DateTimePicker';
import {
  Badge, Button, Card, ConfirmDialog, EmptyState, Field, Modal, Notice, useToast,
} from '@/components/ui';

function fen(value: string): number {
  const match = /^(\d+)(?:\.(\d{1,2}))?$/.exec(value.trim());
  if (!match) return Number.NaN;
  return Number(match[1]) * 100 + Number((match[2] ?? '').padEnd(2, '0') || 0);
}

function yuan(value: number | undefined): string {
  return value === undefined ? '' : toAmountInput(value);
}

const EMPTY_SCOPE: MemberDiscountScope = { mode: 'ALL' };

interface CouponDraft {
  id?: string;
  name: string;
  kind: 'CASH' | 'PERCENT';
  amount: string;
  percent: string;
  cap: string;
  threshold: string;
  hasThreshold: boolean;
  scope: MemberDiscountScope;
  validityType: 'FIXED' | 'RELATIVE';
  startDate: string;
  endDate: string;
  validDays: number;
  totalQuantity: string;
  perPatientLimit: number;
  active: boolean;
  allowMembershipStack: boolean;
  note: string;
}

function newCouponDraft(): CouponDraft {
  return {
    name: '', kind: 'CASH', amount: '20.00', percent: '90', cap: '', threshold: '100.00',
    hasThreshold: false, scope: { ...EMPTY_SCOPE }, validityType: 'RELATIVE',
    startDate: todayLocal(), endDate: todayLocal(), validDays: 30,
    totalQuantity: '', perPatientLimit: 1, active: true, allowMembershipStack: true, note: '',
  };
}

export function CouponManagement({ onDataChanged, createRequest = 0, onCreateHandled, onCouponSaved, onCouponCancel }: {
  onDataChanged?: () => void;
  /** 从套餐编辑跳转来创建券时递增；仅响应新的请求。 */
  createRequest?: number;
  onCreateHandled?: () => void;
  onCouponSaved?: (template: CouponTemplate) => void;
  onCouponCancel?: () => void;
}) {
  const { currentUser, isAdmin } = useSession();
  const { toast } = useToast();
  const templates = useLiveQuery(() => db.couponTemplates.toArray(), [], []) ?? [];
  const instances = useLiveQuery(() => db.couponInstances.toArray(), [], []) ?? [];
  const patients = useLiveQuery(() => db.patients.toArray(), [], []) ?? [];
  const rules = useLiveQuery(() => db.couponGrantRules.toArray(), [], []) ?? [];
  const settlements = useLiveQuery(() => db.memberSettlements.toArray(), [], []) ?? [];
  const runs = useLiveQuery(() => db.couponGrantRuns.orderBy('evaluatedAt').reverse().limit(30).toArray(), [], []) ?? [];
  const [couponOpen, setCouponOpen] = useState(false);
  const [draft, setDraft] = useState<CouponDraft>(newCouponDraft());
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [deleteTarget, setDeleteTarget] = useState<CouponTemplate>();
  const [grantTarget, setGrantTarget] = useState<CouponTemplate>();
  const [ruleOpen, setRuleOpen] = useState(false);
  const [ruleDraft, setRuleDraft] = useState<Partial<CouponGrantRule>>({});
  const [running, setRunning] = useState(false);
  const lastCreateRequest = useRef(0);

  useEffect(() => {
    if (createRequest === lastCreateRequest.current) return;
    lastCreateRequest.current = createRequest;
    if (createRequest > 0 && isAdmin) {
      openNew();
      onCreateHandled?.();
    }
  }, [createRequest, isAdmin, onCreateHandled]);

  useEffect(() => {
    const timer = window.setTimeout(() => { void runAutomaticCouponGrants('PAGE').catch(() => undefined); }, 1200);
    return () => window.clearTimeout(timer);
  }, []);

  const issuedCount = useMemo(() => {
    const map = new Map<string, number>();
    instances.forEach((coupon) => map.set(coupon.templateId, (map.get(coupon.templateId) ?? 0) + 1));
    return map;
  }, [instances]);

  const recentInstances = useMemo(() => [...instances]
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, 50), [instances]);
  const patientNames = useMemo(() => new Map(patients.map((patient) => [patient.id, patient.name])), [patients]);
  const settlementNos = useMemo(() => new Map(settlements.map((row) => [row.id, row.settlementNo])), [settlements]);
  const ruleNames = useMemo(() => new Map(rules.map((rule) => [rule.id, rule.name])), [rules]);

  const openNew = () => { setDraft(newCouponDraft()); setError(''); setCouponOpen(true); };
  const openEdit = (template: CouponTemplate) => {
    setDraft({
      id: template.id, name: template.name, kind: template.kind,
      amount: yuan(template.amountFen), percent: String(template.discountPercent ?? 90),
      cap: yuan(template.maxDiscountFen), threshold: yuan(template.minSpendFen) || '0.00',
      hasThreshold: template.minSpendFen > 0, scope: template.scope,
      validityType: template.validityType, startDate: template.startDate ?? todayLocal(),
      endDate: template.endDate ?? todayLocal(), validDays: template.validDays ?? 30,
      totalQuantity: template.totalQuantity === undefined ? '' : String(template.totalQuantity),
      perPatientLimit: template.perPatientLimit, active: template.active,
      allowMembershipStack: template.allowMembershipStack, note: template.note ?? '',
    });
    setError('');
    setCouponOpen(true);
  };

  const submitCoupon = async () => {
    if (!currentUser) return;
    const amountFen = fen(draft.amount);
    const thresholdFen = draft.hasThreshold ? fen(draft.threshold) : 0;
    const maxDiscountFen = draft.cap.trim() ? fen(draft.cap) : undefined;
    if (!draft.name.trim()) { setError('请填写优惠券名称。'); return; }
    if (draft.kind === 'CASH' && (!Number.isSafeInteger(amountFen) || amountFen <= 0)) { setError('请填写正确的代金券面额。'); return; }
    if (!Number.isSafeInteger(thresholdFen) || thresholdFen < 0) { setError('请填写正确的使用门槛。'); return; }
    if (maxDiscountFen !== undefined && (!Number.isSafeInteger(maxDiscountFen) || maxDiscountFen <= 0)) { setError('最高优惠金额无效；不限封顶请留空。'); return; }
    setSaving(true); setError('');
    try {
      const saved = await saveCouponTemplate({
        id: draft.id, name: draft.name, kind: draft.kind,
        amountFen: draft.kind === 'CASH' ? amountFen : undefined,
        discountPercent: draft.kind === 'PERCENT' ? Number(draft.percent) : undefined,
        maxDiscountFen: draft.kind === 'PERCENT' ? maxDiscountFen : undefined,
        minSpendFen: thresholdFen, scope: draft.scope,
        validityType: draft.validityType,
        startDate: draft.validityType === 'FIXED' ? draft.startDate : undefined,
        endDate: draft.validityType === 'FIXED' ? draft.endDate : undefined,
        validDays: draft.validityType === 'RELATIVE' ? draft.validDays : undefined,
        totalQuantity: draft.totalQuantity.trim() ? Number(draft.totalQuantity) : undefined,
        perPatientLimit: draft.perPatientLimit, active: draft.active,
        allowMembershipStack: draft.allowMembershipStack, note: draft.note,
      }, currentUser.id);
      toast(draft.id ? '优惠券已保存。' : '优惠券已创建，可以手动发放或加入会员套餐。');
      setCouponOpen(false);
      if (!draft.id) onCouponSaved?.(saved);
      onDataChanged?.();
    } catch (reason) { setError(reason instanceof Error ? reason.message : '保存优惠券失败。'); }
    finally { setSaving(false); }
  };

  const remove = async () => {
    if (!currentUser || !deleteTarget) return;
    try {
      await deleteCouponTemplate(deleteTarget.id, currentUser.id);
      toast('未发行优惠券已删除。');
      setDeleteTarget(undefined);
    } catch (reason) { toast(reason instanceof Error ? reason.message : '删除失败', 'error'); }
  };

  const runAuto = async () => {
    setRunning(true);
    try {
      const result = await runAutomaticCouponGrants('MANUAL');
      toast(`检查完成：${result.rules} 条规则，新发 ${result.issued} 张，失败 ${result.failed} 人。`);
      onDataChanged?.();
    } catch (reason) { toast(reason instanceof Error ? reason.message : '自动检查失败', 'error'); }
    finally { setRunning(false); }
  };

  const editRule = (rule?: CouponGrantRule) => {
    setRuleDraft(rule ?? {
      name: '', enabled: true, trigger: 'BIRTHDAY', leadDays: 7,
      metric: 'TREATMENT_RECEIVED', thresholdFen: 100000, startDate: todayLocal(),
      frequency: 'ONCE', membershipLevels: [], patientTags: [],
    });
    setRuleOpen(true);
  };

  return <div className="coupon-management">
    <div className="coupon-toolbar">
      <div><strong>优惠券模板</strong><span>每笔收款最多使用一张；券减免不计现金收入或业绩。</span></div>
      <div className="table-actions">
        <Button size="sm" icon={<WandSparkles size={13} />} loading={running} onClick={() => void runAuto()}>检查自动发放</Button>
        <Button size="sm" variant="primary" icon={<Plus size={13} />} disabled={!isAdmin} onClick={openNew}>新增优惠券</Button>
      </div>
    </div>
    <div className="table-wrap">
      <table className="data-table coupon-template-table">
        <thead><tr><th>优惠券</th><th>类型 / 面额</th><th>门槛</th><th>适用项目</th><th>有效期</th><th>发放 / 限领</th><th>状态</th><th style={{ textAlign: 'right' }}>操作</th></tr></thead>
        <tbody>{templates.map((template) => <tr key={template.id}>
          <td><strong>{template.name}</strong>{template.note && <div className="table-subtext">{template.note}</div>}</td>
          <td className="nowrap">{template.kind === 'CASH' ? <Badge tone="purple">代金券 ¥{formatMoneyFen(template.amountFen ?? 0)}</Badge> : <Badge tone="blue">{template.discountPercent}% 折扣</Badge>}{template.maxDiscountFen !== undefined && <div className="table-subtext">最多减 ¥{formatMoneyFen(template.maxDiscountFen)}</div>}</td>
          <td className="nowrap">{template.minSpendFen ? `满 ¥${formatMoneyFen(template.minSpendFen)}` : '无门槛'}</td>
          <td>{scopeSummary(template.scope)}</td>
          <td className="nowrap">{template.validityType === 'FIXED' ? <>{template.startDate}<br />至 {template.endDate}</> : `领券后 ${template.validDays} 天`}</td>
          <td className="nowrap">{issuedCount.get(template.id) ?? 0} / {template.totalQuantity ?? '不限'} 张<div className="table-subtext">每人限持 {template.perPatientLimit} 张</div></td>
          <td>{template.active ? <Badge tone="green">启用</Badge> : <Badge tone="gray">停用</Badge>}</td>
          <td><div className="table-actions">
            <Button size="sm" icon={<Pencil size={12} />} disabled={!isAdmin} onClick={() => openEdit(template)}>编辑</Button>
            <Button size="sm" icon={<Send size={12} />} disabled={!isAdmin || !template.active} onClick={() => setGrantTarget(template)}>发放</Button>
            <Button size="sm" variant="link" icon={<Trash2 size={12} />} disabled={!isAdmin} onClick={() => setDeleteTarget(template)}>删除</Button>
          </div></td>
        </tr>)}</tbody>
      </table>
    </div>
    {!templates.length && <EmptyState compact title="还没有优惠券" description="可创建满减券、无门槛代金券或指定项目折扣券，再手动发放或加入会员套餐。" action={isAdmin ? <Button size="sm" variant="primary" icon={<Plus size={13} />} onClick={openNew}>新增优惠券</Button> : undefined} />}

    {instances.length > 0 && <details className="coupon-run-log coupon-instance-log">
      <summary>最近患者券记录（显示最近 {recentInstances.length} 条，共 {instances.length} 条）</summary>
      {recentInstances.map((instance) => <div key={instance.id}>
        <strong>{patientNames.get(instance.patientId) ?? '患者已删除'}</strong>
        <span>{instance.templateName}</span>
        <Badge tone={instance.status === 'ISSUED' ? 'green' : instance.status === 'USED' ? 'gray' : 'red'}>{instance.status === 'ISSUED' ? '未使用' : instance.status === 'USED' ? '已使用' : '已作废'}</Badge>
        <span>{({ MANUAL: '手动发放', PLAN: '套餐赠送', BIRTHDAY: '生日发放', CUMULATIVE: '累计达标' } as Record<string, string>)[instance.sourceType] ?? instance.sourceType}</span>
        <span>{instance.validFrom} 至 {instance.validUntil}</span>
        <span>{instance.usedAt ? `核销 ${instance.usedAt.slice(0, 16).replace('T', ' ')}${instance.usedSettlementId ? ` · ${settlementNos.get(instance.usedSettlementId) ?? '结算记录已删除'}` : ''}` : instance.voidReason ?? `发放 ${instance.issuedAt.slice(0, 16).replace('T', ' ')}`}</span>
      </div>)}
    </details>}

    <div className="coupon-rule-section">
      <div className="coupon-section-heading">
        <div><strong>自动发放规则</strong><span>生日与累计达标不追溯历史；同一患者同一年度 / 月份仅发放一次。</span></div>
        <Button size="sm" disabled={!isAdmin || !templates.length} onClick={() => editRule()}>新增自动规则</Button>
      </div>
      <div className="coupon-rule-grid">
        {rules.map((rule) => {
          const template = templates.find((item) => item.id === rule.templateId);
          return <div className="coupon-rule-card" key={rule.id}>
            <div><strong>{rule.name}</strong><Badge tone={rule.enabled ? 'green' : 'gray'}>{rule.enabled ? '启用' : '停用'}</Badge></div>
            <p>{rule.trigger === 'BIRTHDAY' ? `生日前 ${rule.leadDays ?? 0} 天至生日当天` : `${rule.metric === 'RECHARGE_RECEIVED' ? '累计储值充值' : '累计治疗实收'}满 ¥${formatMoneyFen(rule.thresholdFen ?? 0)} · ${rule.frequency === 'MONTHLY' ? '每自然月一次' : '每位患者一次'}`}</p>
            <small>{template?.name ?? '优惠券已删除'} · {rule.membershipLevels?.length ? rule.membershipLevels.map((level) => COUPON_LEVEL_LABELS[level]).join('/') : '全部会员等级'} · {rule.patientTags?.length ? rule.patientTags.join('/') : '全部标签'}</small>
            <div className="table-actions">
              <Button size="sm" onClick={() => editRule(rule)} disabled={!isAdmin}>编辑</Button>
              <Button size="sm" variant="ghost" icon={<Power size={12} />} disabled={!isAdmin} onClick={() => void saveCouponGrantRule({
                id: rule.id, name: rule.name, enabled: !rule.enabled, templateId: rule.templateId,
                trigger: rule.trigger, leadDays: rule.leadDays, metric: rule.metric,
                thresholdFen: rule.thresholdFen, startDate: rule.startDate, frequency: rule.frequency,
                membershipLevels: rule.membershipLevels, patientTags: rule.patientTags,
              }, currentUser!.id).then(() => toast(rule.enabled ? '自动规则已停用，已发放的券不受影响。' : '自动规则已启用。')).catch((reason) => toast(reason instanceof Error ? reason.message : '更新规则失败', 'error'))}>{rule.enabled ? '停用' : '启用'}</Button>
              <Button size="sm" variant="link" disabled={!isAdmin} onClick={() => void deleteCouponGrantRule(rule.id, currentUser!.id).then(() => toast('规则已删除')).catch((reason) => toast(reason instanceof Error ? reason.message : '删除规则失败', 'error'))}>删除</Button>
            </div>
          </div>;
        })}
        {!rules.length && <div className="form-hint-box">暂无自动发放规则。可配置生日券，或累计治疗实收 / 充值达标券。</div>}
      </div>
      {runs.length > 0 && <details className="coupon-run-log"><summary>最近自动发放记录（{runs.length}）</summary>{runs.map((run) => {
        return <div key={run.id}><Badge tone={run.status === 'SUCCESS' ? 'green' : run.status === 'FAILED' ? 'red' : 'gray'}>{run.status === 'SUCCESS' ? '已发放' : run.status === 'FAILED' ? '发放失败' : '已跳过'}</Badge><span>{patientNames.get(run.patientId) ?? '患者已删除'}</span><span>{ruleNames.get(run.ruleId) ?? '规则已删除'}</span><span>{run.evaluatedAt.slice(0, 16).replace('T', ' ')} · {run.periodKey} · {run.lastError ?? run.reason ?? ''}</span></div>;
      })}</details>}
    </div>

    <Modal open={couponOpen} onClose={() => {
      if (saving) return;
      const creating = !draft.id;
      setCouponOpen(false);
      if (creating) onCouponCancel?.();
    }} title={draft.id ? '编辑优惠券' : '新增优惠券'} width={720}
      footer={<><Button onClick={() => {
        const creating = !draft.id;
        setCouponOpen(false);
        if (creating) onCouponCancel?.();
      }} disabled={saving}>取消</Button><Button variant="primary" loading={saving} onClick={() => void submitCoupon()}>保存优惠券</Button></>}>
      {draft.id && (issuedCount.get(draft.id) ?? 0) > 0 && <Notice tone="orange">该券已发行 {issuedCount.get(draft.id)} 张。面额、门槛、范围、有效期和叠加规则已锁定，只能修改名称、说明、总量或停用；需要新规则请新建券。</Notice>}
      <Notice tone="blue">{draft.kind === 'CASH' ? '代金券：满足门槛后，在适用项目未收金额内按固定面额抵扣；最多抵到这些项目的未收余额为止。' : '折扣券：按适用项目的未收金额和折扣比例计算优惠；设置封顶后，优惠不超过封顶金额。'} 每批收款限用一张。</Notice>
      <div className="form-grid two-columns coupon-form-basic">
        <Field label="优惠券名称" required className="span-2"><input className="form-control" maxLength={60} value={draft.name} onChange={(event) => setDraft({ ...draft, name: event.target.value })} placeholder="如：洁牙满 200 减 30、VIP 项目 9 折券" /></Field>
        <Field label="优惠券类型" required><select className="form-control" value={draft.kind} disabled={!!draft.id && (issuedCount.get(draft.id) ?? 0) > 0} onChange={(event) => setDraft({ ...draft, kind: event.target.value as CouponDraft['kind'] })}><option value="CASH">代金券（固定减免）</option><option value="PERCENT">折扣券（按比例）</option></select></Field>
        {draft.kind === 'CASH' ? <Field label="减免金额（元）" required><input className="form-control" inputMode="decimal" value={draft.amount} onChange={(event) => setDraft({ ...draft, amount: event.target.value })} /></Field> : <>
          <Field label="折扣比例（%）" required hint="90 表示 9 折，券后最多减 10%"><input className="form-control" type="number" min="0.01" max="99.99" step="0.01" value={draft.percent} onChange={(event) => setDraft({ ...draft, percent: event.target.value })} /></Field>
          <Field label="最高优惠（元）" hint="留空表示不封顶"><input className="form-control" inputMode="decimal" value={draft.cap} onChange={(event) => setDraft({ ...draft, cap: event.target.value })} /></Field>
        </>}
        <Field label="使用门槛"><label className="checkbox-line"><input type="checkbox" checked={draft.hasThreshold} onChange={(event) => setDraft({ ...draft, hasThreshold: event.target.checked })} />需要满足最低适用金额</label></Field>
        {draft.hasThreshold && <Field label="最低适用金额（元）" required hint="按本次勾选且适用项目的未收金额计算"><input className="form-control" inputMode="decimal" value={draft.threshold} onChange={(event) => setDraft({ ...draft, threshold: event.target.value })} /></Field>}
      </div>
      <MemberScopeEditor value={draft.scope} disabled={!!draft.id && (issuedCount.get(draft.id) ?? 0) > 0} onChange={(scope) => setDraft({ ...draft, scope })} />
      <div className="form-grid two-columns coupon-validity-grid">
        <Field label="有效期类型"><select className="form-control" value={draft.validityType} disabled={!!draft.id && (issuedCount.get(draft.id) ?? 0) > 0} onChange={(event) => setDraft({ ...draft, validityType: event.target.value as CouponDraft['validityType'] })}><option value="RELATIVE">发放后 N 天</option><option value="FIXED">固定起止日期</option></select></Field>
        {draft.validityType === 'RELATIVE' ? <Field label="有效天数" required><input className="form-control" type="number" min={1} max={3650} value={draft.validDays} onChange={(event) => setDraft({ ...draft, validDays: Number(event.target.value) })} /></Field> : <>
          <Field label="生效日期" required><DateTimePicker value={draft.startDate} onChange={(startDate) => setDraft({ ...draft, startDate })} disabled={!!draft.id && (issuedCount.get(draft.id) ?? 0) > 0} /></Field>
          <Field label="失效日期" required><DateTimePicker value={draft.endDate} onChange={(endDate) => setDraft({ ...draft, endDate })} disabled={!!draft.id && (issuedCount.get(draft.id) ?? 0) > 0} /></Field>
        </>}
        <Field label="发行总量" hint="留空不限量"><input className="form-control" type="number" min={1} value={draft.totalQuantity} onChange={(event) => setDraft({ ...draft, totalQuantity: event.target.value })} /></Field>
        <Field label="每人最多持有" required hint="未使用且未过期的数量上限"><input className="form-control" type="number" min={1} max={999} value={draft.perPatientLimit} onChange={(event) => setDraft({ ...draft, perPatientLimit: Number(event.target.value) })} /></Field>
      </div>
      <div className="coupon-form-options">
        <label className="checkbox-line"><input type="checkbox" checked={draft.allowMembershipStack} disabled={!!draft.id && (issuedCount.get(draft.id) ?? 0) > 0} onChange={(event) => setDraft({ ...draft, allowMembershipStack: event.target.checked })} />允许与会员 / 套餐折扣叠加；整单优惠、余额和积分默认可叠加（每单仍限一张券）</label>
        <label className="checkbox-line"><input type="checkbox" checked={draft.active} onChange={(event) => setDraft({ ...draft, active: event.target.checked })} />启用，可发放和核销</label>
      </div>
      <Field label="内部说明"><textarea className="form-control" rows={2} value={draft.note} onChange={(event) => setDraft({ ...draft, note: event.target.value })} /></Field>
      <div className="coupon-live-summary">
        <strong>收款时的使用规则预览</strong>
        <span>{draft.kind === 'CASH' ? `适用项目未收金额内固定减 ¥${fen(draft.amount) > 0 && Number.isSafeInteger(fen(draft.amount)) ? formatMoneyFen(fen(draft.amount)) : '待核对'}` : `按 ${Number(draft.percent) || 0}% 收取${draft.cap.trim() ? `，最高减 ¥${fen(draft.cap) > 0 ? formatMoneyFen(fen(draft.cap)) : '待核对'}` : '，不封顶'}`}</span>
        <span>{draft.hasThreshold ? `适用项目当前未收金额满 ¥${fen(draft.threshold) > 0 ? formatMoneyFen(fen(draft.threshold)) : '待核对'} 才可使用` : '无门槛，按适用项目当前未收金额判断'}</span>
        <span>{scopeSummary(draft.scope)} · {draft.validityType === 'RELATIVE' ? `发放后 ${draft.validDays || 0} 天内有效` : `${draft.startDate} 至 ${draft.endDate}`}</span>
        <small>券减免不计现金收入、治疗实收或业绩；整单优惠、余额和积分可叠加，是否可与会员 / 套餐折扣同用由上方开关控制。</small>
      </div>
      {error && <div className="form-error">{error}</div>}
    </Modal>

    {grantTarget && <GrantCouponDialog template={grantTarget} onClose={() => setGrantTarget(undefined)} onGranted={() => { setGrantTarget(undefined); onDataChanged?.(); }} />}
    {ruleOpen && <GrantRuleDialog rule={ruleDraft} templates={templates} onClose={() => setRuleOpen(false)} onSaved={() => { setRuleOpen(false); onDataChanged?.(); }} />}
    <ConfirmDialog open={!!deleteTarget} title="删除优惠券" danger confirmText="删除" onConfirm={async () => { await remove(); }} onClose={() => setDeleteTarget(undefined)}>
      确定删除未发行优惠券「{deleteTarget?.name}」吗？已有患者领取的券不能删除，只能停用。
    </ConfirmDialog>
  </div>;
}

function GrantCouponDialog({ template, onClose, onGranted }: { template: CouponTemplate; onClose: () => void; onGranted: () => void }) {
  const { currentUser } = useSession();
  const { toast } = useToast();
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState<'ALL' | 'ACTIVE' | 'NONE'>('ALL');
  const [level, setLevel] = useState<MembershipLevel | 'ALL'>('ALL');
  const [tag, setTag] = useState('');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState<number>();
  const tags = useLiveQuery(async () => [...new Set((await db.patients.toArray()).flatMap((patient) => patient.tags))].sort(), [], []) ?? [];

  const check = async () => {
    const recipients = await findCouponRecipients({ search, membershipStatus: status, membershipLevel: level, patientTag: tag || undefined });
    setPreview(recipients.length);
  };
  useEffect(() => { void check(); }, [search, status, level, tag]);

  const submit = async () => {
    if (!currentUser) return;
    setBusy(true);
    try {
      const result = await grantCouponsManually({
        templateId: template.id, filter: { search, membershipStatus: status, membershipLevel: level, patientTag: tag || undefined },
        reason, requestKey: crypto.randomUUID(), actorId: currentUser.id,
      });
      toast(`发放完成：${result.patients} 位患者，${result.issued} 张；跳过 ${result.skipped.length} 人。`);
      onGranted();
    } catch (error) { toast(error instanceof Error ? error.message : '发放失败', 'error'); }
    finally { setBusy(false); }
  };

  return <Modal open onClose={() => !busy && onClose()} title={`发放优惠券：${template.name}`} width={620}
    footer={<><Button onClick={onClose} disabled={busy}>取消</Button><Button variant="primary" loading={busy} onClick={() => void submit()}>确认发放{preview !== undefined ? `给 ${preview} 人` : ''}</Button></>}>
      <Notice tone="blue">{couponRuleDescription(template)}。每人最多持有 {template.perPatientLimit} 张，达到上限的患者会自动跳过并记录。</Notice>
      <div className="form-grid two-columns">
        <Field label="搜索患者"><input className="form-control" value={search} onChange={(event) => setSearch(event.target.value)} placeholder="姓名、病历号或手机号" /></Field>
        <Field label="会员状态"><select className="form-control" value={status} onChange={(event) => setStatus(event.target.value as typeof status)}><option value="ALL">全部患者</option><option value="ACTIVE">仅有效会员</option><option value="NONE">仅未开卡 / 已过期</option></select></Field>
        <Field label="会员等级"><select className="form-control" value={level} onChange={(event) => setLevel(event.target.value as typeof level)}><option value="ALL">全部等级</option>{Object.entries(COUPON_LEVEL_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></Field>
        <Field label="患者标签"><select className="form-control" value={tag} onChange={(event) => setTag(event.target.value)}><option value="">全部标签</option>{tags.map((item) => <option key={item} value={item}>{item}</option>)}</select></Field>
      </div>
      <div className="coupon-recipient-preview"><Gift size={16} /><strong>预计符合 {preview ?? '…'} 人</strong><span>每位符合患者发放 1 张；实际数量受每人限领和发行总量限制。</span></div>
      <Field label="发放原因" required hint="会写入患者券来源和操作审计"><textarea className="form-control" rows={2} value={reason} onChange={(event) => setReason(event.target.value)} placeholder="如：本月会员回访、洁牙活动补偿、到店礼" /></Field>
    </Modal>;
}

function GrantRuleDialog({ rule, templates, onClose, onSaved }: { rule: Partial<CouponGrantRule>; templates: CouponTemplate[]; onClose: () => void; onSaved: () => void }) {
  const { currentUser } = useSession();
  const { toast } = useToast();
  const [draft, setDraft] = useState(rule);
  const [threshold, setThreshold] = useState(toAmountInput(rule.thresholdFen ?? 100000));
  const [levels, setLevels] = useState<MembershipLevel[]>(rule.membershipLevels ?? []);
  const [tags, setTags] = useState<string[]>(rule.patientTags ?? []);
  const [busy, setBusy] = useState(false);
  const allTags = useLiveQuery(async () => [...new Set((await db.patients.toArray()).flatMap((patient) => patient.tags))].sort(), [], []) ?? [];
  const toggleLevel = (level: MembershipLevel) => setLevels(levels.includes(level) ? levels.filter((item) => item !== level) : [...levels, level]);

  const submit = async () => {
    if (!currentUser) return;
    setBusy(true);
    try {
      await saveCouponGrantRule({
        id: draft.id, name: draft.name ?? '', enabled: !!draft.enabled, templateId: draft.templateId ?? '',
        trigger: draft.trigger ?? 'BIRTHDAY', leadDays: draft.leadDays,
        metric: draft.metric, thresholdFen: fen(threshold), startDate: draft.startDate,
        frequency: draft.frequency, membershipLevels: levels, patientTags: tags,
      }, currentUser.id);
      toast('自动发放规则已保存。');
      onSaved();
    } catch (error) { toast(error instanceof Error ? error.message : '保存规则失败', 'error'); }
    finally { setBusy(false); }
  };

  return <Modal open onClose={() => !busy && onClose()} title={draft.id ? '编辑自动发放规则' : '新增自动发放规则'} width={620}
    footer={<><Button onClick={onClose}>取消</Button><Button variant="primary" loading={busy} onClick={() => void submit()}>保存规则</Button></>}>
      <div className="form-grid two-columns">
        <Field label="规则名称" required><input className="form-control" value={draft.name ?? ''} onChange={(event) => setDraft({ ...draft, name: event.target.value })} placeholder="如：生日关怀券、年度洁牙达标券" /></Field>
        <Field label="发放优惠券" required><select className="form-control" value={draft.templateId ?? ''} onChange={(event) => setDraft({ ...draft, templateId: event.target.value })}><option value="">请选择</option>{templates.filter((item) => item.active).map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></Field>
        <Field label="触发条件"><select className="form-control" value={draft.trigger} onChange={(event) => setDraft({ ...draft, trigger: event.target.value as CouponGrantRule['trigger'] })}><option value="BIRTHDAY">患者生日窗口</option><option value="CUMULATIVE">累计消费 / 充值达标</option></select></Field>
        {draft.trigger === 'BIRTHDAY' ? <Field label="提前发放天数" hint="0 表示仅生日当天；最多提前 30 天"><input className="form-control" type="number" min={0} max={30} value={draft.leadDays ?? 0} onChange={(event) => setDraft({ ...draft, leadDays: Number(event.target.value) })} /></Field> : <>
          <Field label="累计口径"><select className="form-control" value={draft.metric} onChange={(event) => setDraft({ ...draft, metric: event.target.value as CouponGrantRule['metric'] })}><option value="TREATMENT_RECEIVED">累计治疗实收（现金＋余额）</option><option value="RECHARGE_RECEIVED">累计储值充值实收</option></select></Field>
          <Field label="达标金额（元）" required><input className="form-control" value={threshold} onChange={(event) => setThreshold(event.target.value)} /></Field>
          <Field label="统计起点" required hint="新规则不追溯起点前历史"><DateTimePicker value={draft.startDate ?? todayLocal()} onChange={(startDate) => setDraft({ ...draft, startDate })} /></Field>
          <Field label="发放频率"><select className="form-control" value={draft.frequency} onChange={(event) => setDraft({ ...draft, frequency: event.target.value as CouponGrantRule['frequency'] })}><option value="ONCE">每位患者仅一次</option><option value="MONTHLY">每自然月一次</option></select></Field>
        </>}
      </div>
      <div className="coupon-audience-box"><strong>适用患者</strong><div>{(Object.keys(COUPON_LEVEL_LABELS) as MembershipLevel[]).map((level) => <label className="checkbox-line" key={level}><input type="checkbox" checked={levels.includes(level)} onChange={() => toggleLevel(level)} />{COUPON_LEVEL_LABELS[level]}</label>)}</div><small>不勾选等级表示不限；只判断当前有效会员卡等级。</small><select className="form-control" multiple value={tags} onChange={(event) => setTags(Array.from(event.target.selectedOptions).map((option) => option.value))}><option value="" disabled>按住 Ctrl / Command 可多选患者标签；不选为不限</option>{allTags.map((tag) => <option key={tag} value={tag}>{tag}</option>)}</select></div>
      <label className="checkbox-line"><input type="checkbox" checked={!!draft.enabled} onChange={(event) => setDraft({ ...draft, enabled: event.target.checked })} />启用规则（应用打开或进入本页时检查）</label>
    </Modal>;
}

export type { CouponInstance };
