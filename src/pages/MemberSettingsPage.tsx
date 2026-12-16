import { useEffect, useMemo, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { useSearchParams } from 'react-router-dom';
import { Gift, Pencil, Plus, Trash2 } from 'lucide-react';
import { db } from '@/data/db';
import type { MemberDiscountScope, MembershipLevel, MemberPlan, MemberPlanCouponGrant, MemberSettings } from '@/domain/types';
import { useSession } from '@/services/session';
import {
  MEMBERSHIP_LEVELS, MEMBERSHIP_LEVEL_LABELS, deleteMemberPlan, getMemberSettings,
  saveMemberPlan,
} from '@/services/membershipService';
import { formatMoneyFen, toAmountInput } from '@/services/financeService';
import { MemberRulesDialog } from '@/components/MemberOperations';
import { CouponManagement } from '@/components/CouponManagement';
import { MemberScopeEditor, scopeSummary } from '@/components/MemberScopeEditor';
import {
  Badge, Button, Card, ConfirmDialog, EmptyState, Field, Modal, Notice, PageHeader, useToast,
} from '@/components/ui';

interface PlanDraft {
  id?: string;
  name: string;
  level: MembershipLevel;
  durationMonths: number;
  fee: string;
  discountEnabled: boolean;
  discountPercent: string;
  scope: MemberDiscountScope;
  hasThreshold: boolean;
  threshold: string;
  couponGrants: MemberPlanCouponGrant[];
  active: boolean;
  note: string;
}

const EMPTY_DRAFT: PlanDraft = {
  name: '', level: 'VIP', durationMonths: 12, fee: '0.00',
  discountEnabled: false, discountPercent: '95', scope: { mode: 'ALL' },
  hasThreshold: false, threshold: '1000.00', couponGrants: [], active: true, note: '',
};

function feeFenFromInput(value: string): number | null {
  const text = value.trim();
  if (!/^\d+(?:\.\d{1,2})?$/.test(text)) return null;
  const [yuan, decimal = ''] = text.split('.');
  const fen = Number(yuan) * 100 + Number(decimal.padEnd(2, '0') || 0);
  return Number.isSafeInteger(fen) && fen >= 0 && fen <= 10_000_000_000 ? fen : null;
}

function discountText(percent: number): string {
  return `${percent}%（${(percent / 10).toFixed(1).replace(/\.0$/, '')} 折）`;
}

export function MemberSettingsPage() {
  const { currentUser, can } = useSession();
  const isAdmin = can('action.memberManage');
  const [searchParams, setSearchParams] = useSearchParams();
  const initialTab = searchParams.get('tab') === 'coupons' ? 'coupons' : 'plans';
  const { toast } = useToast();
  const plans = useLiveQuery(() => db.memberPlans.orderBy('sortOrder').toArray(), [], []) ?? [];
  const couponTemplates = useLiveQuery(() => db.couponTemplates.toArray(), [], []) ?? [];
  const memberships = useLiveQuery(() => db.memberships.toArray(), [], []) ?? [];
  const [tab, setTab] = useState<'plans' | 'coupons'>(initialTab);
  const [settings, setSettings] = useState<MemberSettings>();
  const [rulesOpen, setRulesOpen] = useState(false);
  const [formOpen, setFormOpen] = useState(false);
  const [draft, setDraft] = useState<PlanDraft>(EMPTY_DRAFT);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [deleteTarget, setDeleteTarget] = useState<MemberPlan>();
  const [deleting, setDeleting] = useState(false);
  const [couponCreateRequest, setCouponCreateRequest] = useState(0);
  const [returnToPlanAfterCoupon, setReturnToPlanAfterCoupon] = useState(false);

  useEffect(() => { void getMemberSettings().then(setSettings); }, []);
  useEffect(() => {
    const next = searchParams.get('tab') === 'coupons' ? 'coupons' : 'plans';
    setTab(next);
  }, [searchParams]);
  const changeTab = (next: 'plans' | 'coupons') => {
    setTab(next);
    const params = new URLSearchParams(searchParams);
    if (next === 'coupons') params.set('tab', 'coupons');
    else params.delete('tab');
    setSearchParams(params, { replace: true });
  };

  const usage = useMemo(() => {
    const result = new Map<string, number>();
    for (const card of memberships) {
      if (card.packageId && !card.deletedAt) result.set(card.packageId, (result.get(card.packageId) ?? 0) + 1);
    }
    return result;
  }, [memberships]);

  const openNew = () => {
    setDraft({ ...EMPTY_DRAFT });
    setError('');
    setReturnToPlanAfterCoupon(false);
    setFormOpen(true);
  };

  const openEdit = (plan: MemberPlan) => {
    setDraft({
      id: plan.id,
      name: plan.name,
      level: plan.level,
      durationMonths: plan.durationMonths,
      fee: toAmountInput(plan.feeFen),
      discountEnabled: plan.discountEnabled,
      discountPercent: String(plan.discountPercent),
      scope: plan.discountScope ?? { mode: 'ALL' },
      hasThreshold: (plan.discountThresholdFen ?? 0) > 0,
      threshold: toAmountInput(plan.discountThresholdFen ?? 100000),
      couponGrants: plan.couponGrants ?? [],
      active: plan.active,
      note: plan.note ?? '',
    });
    setError('');
    setReturnToPlanAfterCoupon(false);
    setFormOpen(true);
  };

  const submit = async () => {
    if (!currentUser) return;
    const feeFen = feeFenFromInput(draft.fee);
    if (feeFen === null) { setError('请输入有效的套餐卡费，最多两位小数；0 表示不登记卡费。'); return; }
    if (!draft.name.trim()) { setError('请填写套餐名称。'); return; }
    const discountPercent = Number(draft.discountPercent);
    if (draft.discountEnabled && (!Number.isFinite(discountPercent) || discountPercent <= 0 || discountPercent >= 100)) {
      setError('有优惠折扣时，折扣比例需大于 0 且小于 100；例如 95 表示 95 折。');
      return;
    }
    const thresholdFen = feeFenFromInput(draft.threshold);
    if (draft.hasThreshold && (thresholdFen === null || thresholdFen <= 0)) {
      setError('请填写正确的套餐折扣门槛金额；不设门槛请取消勾选。'); return;
    }
    if (draft.discountEnabled && draft.scope.mode === 'ITEMS' && !(draft.scope.treatmentItemIds?.length)) {
      setError('指定项目折扣请至少选择一个收费项目。'); return;
    }
    if (draft.discountEnabled && draft.scope.mode === 'CATEGORIES' && !(draft.scope.categories?.length)) {
      setError('指定分类折扣请至少选择一个项目分类。'); return;
    }
    setSaving(true);
    setError('');
    try {
      await saveMemberPlan({
        id: draft.id,
        name: draft.name,
        level: draft.level,
        durationMonths: draft.durationMonths,
        feeFen,
        discountEnabled: draft.discountEnabled,
        discountPercent: draft.discountEnabled ? discountPercent : 100,
        discountScope: draft.scope,
        discountThresholdFen: draft.discountEnabled && draft.hasThreshold ? thresholdFen ?? 0 : 0,
        couponGrants: draft.couponGrants,
        active: draft.active,
        note: draft.note,
      }, currentUser.id);
      toast(draft.id ? '会员套餐已保存，历史卡的折扣快照不变。' : '会员套餐已新增，可在开卡时选择。');
      setFormOpen(false);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '保存会员套餐失败。');
    } finally { setSaving(false); }
  };

  const toggleActive = async (plan: MemberPlan) => {
    if (!currentUser) return;
    try {
      await saveMemberPlan({
        id: plan.id, name: plan.name, level: plan.level, durationMonths: plan.durationMonths,
        feeFen: plan.feeFen, discountEnabled: plan.discountEnabled,
        discountPercent: plan.discountPercent, discountScope: plan.discountScope,
        discountThresholdFen: plan.discountThresholdFen, couponGrants: plan.couponGrants,
        active: !plan.active, note: plan.note,
      }, currentUser.id);
      toast(plan.active ? '套餐已停用，不影响已开出的会员卡。' : '套餐已启用，可用于新开卡或续费。');
    } catch (reason) { toast(reason instanceof Error ? reason.message : '更新状态失败', 'error'); }
  };

  const confirmDelete = async () => {
    if (!currentUser || !deleteTarget) return;
    setDeleting(true);
    try {
      await deleteMemberPlan(deleteTarget.id, currentUser.id);
      toast(`已删除未使用套餐「${deleteTarget.name}」`);
      setDeleteTarget(undefined);
    } catch (reason) {
      toast(reason instanceof Error ? reason.message : '删除套餐失败', 'error');
      setDeleteTarget(undefined);
    } finally { setDeleting(false); }
  };

  return <div className="management-page member-settings-page">
    <PageHeader
      title="会员管理"
      description="统一维护会员等级权益、积分规则和指定开卡套餐；套餐用于患者开卡 / 续费时快速带入卡费、期限和优惠。"
      actions={tab === 'plans' ? <Button variant="primary" icon={<Plus size={15} />} disabled={!isAdmin} onClick={openNew}>新增会员套餐</Button> : returnToPlanAfterCoupon ? <Button variant="secondary" icon={<Gift size={15} />} onClick={() => { setReturnToPlanAfterCoupon(false); changeTab('plans'); setFormOpen(true); }}>返回套餐编辑</Button> : undefined}
    />
    <div className="management-tabs member-settings-tabs">
      <button className={tab === 'plans' ? 'active' : ''} onClick={() => changeTab('plans')}>会员等级与套餐</button>
      <button className={tab === 'coupons' ? 'active' : ''} onClick={() => changeTab('coupons')}>优惠券与自动发放</button>
    </div>
    {!isAdmin && <Notice tone="orange">当前角色仅可查看会员配置，新增、编辑、发放或停用请切换为门诊管理员。</Notice>}

    {tab === 'coupons' && <Card className="member-coupon-card"><CouponManagement
      createRequest={couponCreateRequest}
      onCreateHandled={() => setCouponCreateRequest(0)}
      onCouponCancel={() => {
        if (!returnToPlanAfterCoupon) return;
        setReturnToPlanAfterCoupon(false);
        changeTab('plans');
        setFormOpen(true);
      }}
      onCouponSaved={() => {
        if (!returnToPlanAfterCoupon) return;
        setReturnToPlanAfterCoupon(false);
        changeTab('plans');
        setFormOpen(true);
        toast('优惠券已保存并加入可选列表，请继续完善套餐赠券。', 'info');
      }}
    /></Card>}
    {tab === 'plans' && <>
    <Card className="member-rights-card">
      <div className="card-header">
        <div>
          <div className="card-title">会员权益与积分</div>
          <span className="card-extra">未指定套餐的会员卡按等级默认权益执行；指定套餐卡按开卡时的套餐折扣执行。</span>
        </div>
        <Button size="sm" disabled={!isAdmin || !settings} onClick={() => setRulesOpen(true)}>编辑权益与积分</Button>
      </div>
      {settings ? <>
        <div className="member-rights-levels">
          {MEMBERSHIP_LEVELS.map((level) => <div className="member-rights-level" key={level}>
            <span>{MEMBERSHIP_LEVEL_LABELS[level]}</span>
            <strong>{settings.levels[level].discountPercent}%</strong>
            <small>划价折扣 · {settings.levels[level].pointsMultiplier} 倍积分</small>
          </div>)}
        </div>
        <div className="member-rights-options">
          <Badge tone={settings.earnEnabled ? 'green' : 'gray'}>{settings.earnEnabled ? `消费积分已启用 · 每元 ${settings.pointsPerYuan} 分` : '消费积分未启用'}</Badge>
          <Badge tone={settings.redeemEnabled ? 'green' : 'gray'}>{settings.redeemEnabled ? `积分抵扣已启用 · ${settings.pointsPerYuanForRedemption} 分抵 1 元` : '积分抵扣未启用'}</Badge>
          {settings.redeemEnabled && <Badge tone="blue">单笔最多抵扣 {settings.maxRedeemPercent}%</Badge>}
        </div>
      </> : <div className="table-loading">正在读取会员权益…</div>}
    </Card>

    <Card className="member-plan-card">
      <div className="card-header">
        <div><div className="card-title">指定会员套餐</div><span className="card-extra">这里的“套餐”指会员卡售卖方案，与“收费项目 → 组合收费”的治疗项目套餐分开核算。</span></div>
        <Badge tone="gray">{plans.length} 个套餐</Badge>
      </div>
      <div className="table-wrap">
        <table className="data-table member-plan-table">
          <thead><tr>
            <th>套餐名称</th><th>会员等级</th><th>有效期</th><th className="numeric">套餐卡费</th>
            <th>是否有优惠折扣</th><th>折扣比例</th><th className="numeric">已开卡</th><th>状态</th><th style={{ textAlign: 'right' }}>操作</th>
          </tr></thead>
          <tbody>{plans.map((plan) => <tr key={plan.id} className={plan.active ? '' : 'row-inactive'}>
            <td><strong>{plan.name}</strong>{plan.note && <div className="table-subtext" title={plan.note}>{plan.note}</div>}</td>
            <td>{MEMBERSHIP_LEVEL_LABELS[plan.level]}</td>
            <td className="nowrap">{plan.durationMonths} 个月</td>
            <td className="numeric nowrap">¥ {formatMoneyFen(plan.feeFen)}</td>
            <td>{plan.discountEnabled ? <Badge tone="purple">有优惠</Badge> : <Badge tone="gray">无优惠</Badge>}</td>
            <td className="nowrap">{plan.discountEnabled ? <strong className="member-plan-discount">{discountText(plan.discountPercent)}</strong> : <span className="text-muted">不打折（100%）</span>}
              {plan.discountEnabled && <div className="table-subtext">{scopeSummary(plan.discountScope)}{(plan.discountThresholdFen ?? 0) > 0 ? ` · 满 ¥${formatMoneyFen(plan.discountThresholdFen ?? 0)}` : ' · 无门槛'}</div>}
              {!!plan.couponGrants?.length && <div className="table-subtext">赠 {plan.couponGrants.reduce((sum, grant) => sum + grant.quantity, 0)} 张券 / {plan.couponGrants.length} 种</div>}
            </td>
            <td className="numeric">{usage.get(plan.id) ?? 0} 张</td>
            <td>{plan.active ? <Badge tone="green">启用</Badge> : <Badge tone="gray">停用</Badge>}</td>
            <td><div className="table-actions">
              <Button size="sm" icon={<Pencil size={12} />} disabled={!isAdmin} onClick={() => openEdit(plan)}>编辑</Button>
              <Button size="sm" variant="ghost" disabled={!isAdmin} onClick={() => void toggleActive(plan)}>{plan.active ? '停用' : '启用'}</Button>
              <Button size="sm" variant="link" icon={<Trash2 size={12} />} disabled={!isAdmin} onClick={() => setDeleteTarget(plan)}>删除</Button>
            </div></td>
          </tr>)}</tbody>
        </table>
      </div>
      {!plans.length && <EmptyState compact title="还没有指定会员套餐" description="新增后，开卡和续费时可直接选择；未配置套餐不影响原有自定义开卡。" action={isAdmin ? <Button size="sm" variant="primary" icon={<Plus size={13} />} onClick={openNew}>新增第一个套餐</Button> : undefined} />}
      <div className="table-summary"><span>共 {plans.length} 个套餐，启用 {plans.filter((plan) => plan.active).length} 个</span><span>已使用的套餐只能停用，不能删除；修改套餐不会追溯修改历史会员卡</span></div>
    </Card>
    </>}

    <Modal open={formOpen} onClose={() => !saving && setFormOpen(false)} title={draft.id ? '编辑会员套餐' : '新增会员套餐'} width={760} className="member-plan-form-modal"
      footer={<><Button onClick={() => setFormOpen(false)} disabled={saving}>取消</Button><Button variant="primary" loading={saving} onClick={() => void submit()}>保存套餐</Button></>}>
      <div className="form-grid two-columns">
        <Field label="套餐名称" required className="span-2"><input className="form-control" maxLength={60} value={draft.name} onChange={(event) => setDraft({ ...draft, name: event.target.value })} placeholder="如：VIP 年卡、家庭卡、洁牙会员年卡" /></Field>
        <Field label="会员等级" required><select className="form-control" value={draft.level} onChange={(event) => setDraft({ ...draft, level: event.target.value as MembershipLevel })}>{MEMBERSHIP_LEVELS.map((level) => <option key={level} value={level}>{MEMBERSHIP_LEVEL_LABELS[level]}</option>)}</select></Field>
        <Field label="有效期（月）" required><input className="form-control" type="number" min={1} max={120} step={1} value={draft.durationMonths} onChange={(event) => setDraft({ ...draft, durationMonths: Number(event.target.value) })} /></Field>
        <Field label="套餐卡费（元）" required hint="未实际收款时不会生成现金流水"><input className="form-control" inputMode="decimal" value={draft.fee} onChange={(event) => setDraft({ ...draft, fee: event.target.value })} /></Field>
        <Field label="状态"><label className="checkbox-line member-plan-active"><input type="checkbox" checked={draft.active} onChange={(event) => setDraft({ ...draft, active: event.target.checked })} />启用，可用于新开卡和续费</label></Field>
      </div>
      <section className="member-plan-form-section">
        <div className="member-form-section-title"><span>02</span><div><strong>治疗项目优惠</strong><small>只对勾选范围内的项目打折；不设门槛时，开单即按套餐权益计算</small></div></div>
        <div className="member-plan-discount-box">
          <label className="checkbox-row"><input type="checkbox" checked={draft.discountEnabled} onChange={(event) => setDraft({ ...draft, discountEnabled: event.target.checked })} /><strong>本套餐提供治疗项目优惠折扣</strong></label>
          {draft.discountEnabled ? <>
            <div className="form-grid two-columns">
              <Field label="折扣比例（%）" required hint="95 表示 9.5 折；在单项、整单优惠后计算。"><input className="form-control member-rule-input" type="number" min={0.01} max={99.99} step="0.01" value={draft.discountPercent} onChange={(event) => setDraft({ ...draft, discountPercent: event.target.value })} /></Field>
              <Field label="优惠门槛"><label className="checkbox-line"><input type="checkbox" checked={draft.hasThreshold} onChange={(event) => setDraft({ ...draft, hasThreshold: event.target.checked })} />适用项目达到指定金额才可享受</label></Field>
              {draft.hasThreshold && <Field label="最低适用金额（元）" required hint="按本次划价中适用项目的折后金额判断；未达门槛时本次不打折。"><input className="form-control" inputMode="decimal" value={draft.threshold} onChange={(event) => setDraft({ ...draft, threshold: event.target.value })} /></Field>}
            </div>
            <MemberScopeEditor value={draft.scope} compact onChange={(scope) => setDraft({ ...draft, scope })} />
          </> : <div className="form-hint-box">当前为“无优惠折扣”：使用此套餐开出的卡按 100% 计算，不再叠加会员等级默认折扣。下方赠券仍可正常配置。</div>}
        </div>
      </section>
      <section className="member-plan-form-section">
        <div className="member-form-section-title"><span>03</span><div><strong>开卡 / 续费赠券</strong><small>开卡和续费均赠送；每种券可设置数量，发券失败时本次开卡整体取消</small></div></div>
        <div className="member-plan-grants">
          {draft.couponGrants.map((grant, index) => {
            const template = couponTemplates.find((item) => item.id === grant.templateId);
            return <div className="member-plan-grant-row" key={grant.templateId}>
              <div><strong>{grant.name ?? template?.name ?? '优惠券'}</strong><small>{template ? (template.kind === 'CASH' ? `代金券 ¥${formatMoneyFen(template.amountFen ?? 0)}` : `${template.discountPercent}% 折扣券`) : '券模板已失效'}</small></div>
              <label>数量<input className="form-control" type="number" min={1} max={100} value={grant.quantity} onChange={(event) => {
                const couponGrants = draft.couponGrants.map((item, itemIndex) => itemIndex === index ? { ...item, quantity: Math.max(1, Number(event.target.value)) } : item);
                setDraft({ ...draft, couponGrants });
              }} /></label>
              <Button size="sm" variant="link" onClick={() => setDraft({ ...draft, couponGrants: draft.couponGrants.filter((_, itemIndex) => itemIndex !== index) })}>移除</Button>
            </div>;
          })}
          {!draft.couponGrants.length && <div className="form-hint-box member-grant-empty"><span>暂不赠券。开卡或续费时只开通套餐权益。</span><Button size="sm" variant="link" icon={<Plus size={12} />} onClick={() => {
            setReturnToPlanAfterCoupon(true);
            setFormOpen(false);
            changeTab('coupons');
            setCouponCreateRequest((value) => value + 1);
          }}>先去创建优惠券（保留当前套餐草稿）</Button></div>}
          <select className="form-control" value="" onChange={(event) => {
            const templateId = event.target.value;
            const template = couponTemplates.find((item) => item.id === templateId);
            if (!template) return;
            if (draft.couponGrants.some((grant) => grant.templateId === templateId)) return;
            setDraft({ ...draft, couponGrants: [...draft.couponGrants, { templateId, quantity: 1, name: template.name }] });
          }}><option value="">＋ 选择要赠送的优惠券</option>{couponTemplates.filter((item) => item.active && !item.deletedAt && !draft.couponGrants.some((grant) => grant.templateId === item.id)).map((template) => <option key={template.id} value={template.id}>{template.name} · {template.minSpendFen ? `满 ${template.minSpendFen / 100} 可用` : '无门槛'}</option>)}</select>
        </div>
      </section>
      <Field label="套餐说明"><textarea className="form-control" rows={2} maxLength={200} value={draft.note} onChange={(event) => setDraft({ ...draft, note: event.target.value })} placeholder="可选：适用项目、权益约定或内部说明" /></Field>
      <div className="member-plan-live-summary">
        <div className="member-summary-title"><Gift size={14} />开卡后患者将获得</div>
        <div className="member-summary-grid">
          <span>会员卡<strong>{MEMBERSHIP_LEVEL_LABELS[draft.level]} · {draft.durationMonths || 0} 个月</strong></span>
          <span>套餐卡费<strong>¥{feeFenFromInput(draft.fee) === null ? '待核对' : formatMoneyFen(feeFenFromInput(draft.fee)!)}</strong></span>
          <span>治疗优惠<strong>{draft.discountEnabled ? `${discountText(Number(draft.discountPercent) || 0)} · ${scopeSummary(draft.scope)}${draft.hasThreshold ? ` · 满 ¥${feeFenFromInput(draft.threshold) === null ? '待核对' : formatMoneyFen(feeFenFromInput(draft.threshold)!)}` : ' · 无门槛'}` : '不打折，也不叠加等级默认折扣'}</strong></span>
          <span>开卡 / 续费赠券<strong>{draft.couponGrants.length ? `${draft.couponGrants.reduce((sum, grant) => sum + (Number(grant.quantity) || 0), 0)} 张 · ${draft.couponGrants.length} 种` : '不赠送'}</strong></span>
        </div>
        <small>套餐卡保留本次配置快照；之后修改套餐，不影响已开出的会员卡。</small>
      </div>
      {error && <div className="form-error">{error}</div>}
    </Modal>

    {settings && <MemberRulesDialog open={rulesOpen} settings={settings} onClose={() => setRulesOpen(false)} onSaved={setSettings} />}
    <ConfirmDialog open={!!deleteTarget} title="删除会员套餐" danger confirmText="删除" loading={deleting} onConfirm={confirmDelete} onClose={() => !deleting && setDeleteTarget(undefined)}>
      {deleteTarget ? <>确定删除未使用套餐「<strong>{deleteTarget.name}</strong>」吗？删除后不可恢复；如已用于开卡，系统会要求改为停用。</> : null}
    </ConfirmDialog>
  </div>;
}
