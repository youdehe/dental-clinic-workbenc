import { useEffect, useMemo, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { Pencil, Plus, Trash2 } from 'lucide-react';
import { db } from '@/data/db';
import type { MembershipLevel, MemberPlan, MemberSettings } from '@/domain/types';
import { useSession } from '@/services/session';
import {
  MEMBERSHIP_LEVELS, MEMBERSHIP_LEVEL_LABELS, deleteMemberPlan, getMemberSettings,
  saveMemberPlan,
} from '@/services/membershipService';
import { formatMoneyFen, toAmountInput } from '@/services/financeService';
import { MemberRulesDialog } from '@/components/MemberOperations';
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
  active: boolean;
  note: string;
}

const EMPTY_DRAFT: PlanDraft = {
  name: '', level: 'VIP', durationMonths: 12, fee: '0.00',
  discountEnabled: false, discountPercent: '95', active: true, note: '',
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
  const { currentUser, isAdmin } = useSession();
  const { toast } = useToast();
  const plans = useLiveQuery(() => db.memberPlans.orderBy('sortOrder').toArray(), [], []) ?? [];
  const memberships = useLiveQuery(() => db.memberships.toArray(), [], []) ?? [];
  const [settings, setSettings] = useState<MemberSettings>();
  const [rulesOpen, setRulesOpen] = useState(false);
  const [formOpen, setFormOpen] = useState(false);
  const [draft, setDraft] = useState<PlanDraft>(EMPTY_DRAFT);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [deleteTarget, setDeleteTarget] = useState<MemberPlan>();
  const [deleting, setDeleting] = useState(false);

  useEffect(() => { void getMemberSettings().then(setSettings); }, []);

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
      active: plan.active,
      note: plan.note ?? '',
    });
    setError('');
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
        discountPercent: plan.discountPercent, active: !plan.active, note: plan.note,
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
      actions={<Button variant="primary" icon={<Plus size={15} />} disabled={!isAdmin} onClick={openNew}>新增会员套餐</Button>}
    />
    {!isAdmin && <Notice tone="orange">当前角色仅可查看会员配置，新增、编辑或停用请切换为门诊管理员。</Notice>}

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
            <td className="nowrap">{plan.discountEnabled ? <strong className="member-plan-discount">{discountText(plan.discountPercent)}</strong> : <span className="text-muted">不打折（100%）</span>}</td>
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

    <Modal open={formOpen} onClose={() => !saving && setFormOpen(false)} title={draft.id ? '编辑会员套餐' : '新增会员套餐'} width={580}
      footer={<><Button onClick={() => setFormOpen(false)} disabled={saving}>取消</Button><Button variant="primary" loading={saving} onClick={() => void submit()}>保存套餐</Button></>}>
      <div className="form-grid two-columns">
        <Field label="套餐名称" required className="span-2"><input className="form-control" maxLength={60} value={draft.name} onChange={(event) => setDraft({ ...draft, name: event.target.value })} placeholder="如：VIP 年卡、家庭卡、洁牙会员年卡" /></Field>
        <Field label="会员等级" required><select className="form-control" value={draft.level} onChange={(event) => setDraft({ ...draft, level: event.target.value as MembershipLevel })}>{MEMBERSHIP_LEVELS.map((level) => <option key={level} value={level}>{MEMBERSHIP_LEVEL_LABELS[level]}</option>)}</select></Field>
        <Field label="有效期（月）" required><input className="form-control" type="number" min={1} max={120} step={1} value={draft.durationMonths} onChange={(event) => setDraft({ ...draft, durationMonths: Number(event.target.value) })} /></Field>
        <Field label="套餐卡费（元）" required hint="未实际收款时不会生成现金流水"><input className="form-control" inputMode="decimal" value={draft.fee} onChange={(event) => setDraft({ ...draft, fee: event.target.value })} /></Field>
        <Field label="状态"><label className="checkbox-line member-plan-active"><input type="checkbox" checked={draft.active} onChange={(event) => setDraft({ ...draft, active: event.target.checked })} />启用，可用于新开卡和续费</label></Field>
      </div>
      <div className="member-plan-discount-box">
        <label className="checkbox-row"><input type="checkbox" checked={draft.discountEnabled} onChange={(event) => setDraft({ ...draft, discountEnabled: event.target.checked })} /><strong>本套餐提供治疗项目优惠折扣</strong></label>
        {draft.discountEnabled ? <Field label="折扣比例（%）" required hint="95 表示应收金额的 95%，即 9.5 折；可与整单优惠叠加。"><input className="form-control member-rule-input" type="number" min={0.01} max={99.99} step="0.01" value={draft.discountPercent} onChange={(event) => setDraft({ ...draft, discountPercent: event.target.value })} /></Field> : <div className="form-hint-box">当前为“无优惠折扣”：使用此套餐开出的卡按 100% 计算，不再叠加会员等级默认折扣。</div>}
      </div>
      <Field label="套餐说明"><textarea className="form-control" rows={2} maxLength={200} value={draft.note} onChange={(event) => setDraft({ ...draft, note: event.target.value })} placeholder="可选：适用项目、权益约定或内部说明" /></Field>
      {error && <div className="form-error">{error}</div>}
    </Modal>

    {settings && <MemberRulesDialog open={rulesOpen} settings={settings} onClose={() => setRulesOpen(false)} onSaved={setSettings} />}
    <ConfirmDialog open={!!deleteTarget} title="删除会员套餐" danger confirmText="删除" loading={deleting} onConfirm={confirmDelete} onClose={() => !deleting && setDeleteTarget(undefined)}>
      {deleteTarget ? <>确定删除未使用套餐「<strong>{deleteTarget.name}</strong>」吗？删除后不可恢复；如已用于开卡，系统会要求改为停用。</> : null}
    </ConfirmDialog>
  </div>;
}
