import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { useNavigate, useSearchParams } from 'react-router-dom';
import {
  ArrowRight, Building2, CheckCircle2, Database, ImagePlus, KeyRound, Pencil, Plus,
  Save, Settings2, ShieldCheck, Trash2, UserCog, UsersRound,
} from 'lucide-react';
import { CLINIC_ID, db } from '@/data/db';
import type { User, UserRole } from '@/domain/types';
import { ROLE_LABELS } from '@/domain/labels';
import { saveClinicProfile, saveStaff } from '@/services/clinicService';
import { saveClinicThresholds } from '@/services/perioService';
import { useSession } from '@/services/session';
import { StaffPermissionsEditor } from '@/components/StaffPermissionsEditor';
import { customPermissionCount, hasPermission, normalizePermissionOverrides, type PermissionOverrides } from '@/domain/permissions';
import { AuditPage } from './AuditPage';
import { DataPage } from './DataPage';
import { Badge, Button, Card, Field, Modal, Notice, PageHeader, useToast } from '@/components/ui';
import { WechatPickButton } from '@/components/WechatPickButton';

export function ClinicInfoPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const activeTab = searchParams.get('tab') === 'practice' ? 'practice' : 'profile';
  const switchTab = (tab: 'profile' | 'practice') => {
    setSearchParams(tab === 'practice' ? { tab: 'practice' } : {}, { replace: true });
  };
  return <div className="management-page clinic-merged-page">
    <PageHeader title="诊所信息" description={activeTab === 'profile'
      ? '维护门诊基础档案、联系方式、营业时间和牙椅数量；Logo 与门诊名称一起显示在顶栏。'
      : '查看运营快捷入口，维护牙周提示与历史对比阈值；阈值不替代医生诊断。'} />
    <Card className="clinic-merged-tabs-card">
      <div className="tabs" role="tablist" aria-label="诊所信息设置">
        <button type="button" role="tab" aria-selected={activeTab === 'profile'} className={`tab ${activeTab === 'profile' ? 'active' : ''}`} onClick={() => switchTab('profile')}><Building2 size={15} />基础资料</button>
        <button type="button" role="tab" aria-selected={activeTab === 'practice'} className={`tab ${activeTab === 'practice' ? 'active' : ''}`} onClick={() => switchTab('practice')}><Settings2 size={15} />诊疗与运营</button>
      </div>
    </Card>
    <div role="tabpanel" hidden={activeTab !== 'profile'}><ClinicProfilePanel /></div>
    <div role="tabpanel" hidden={activeTab !== 'practice'}><PracticeManagementPanel /></div>
  </div>;
}

function ClinicProfilePanel() {
  const { currentUser, can } = useSession();
  const canManageClinic = can('action.clinicManage');
  const { toast } = useToast();
  const clinic = useLiveQuery(() => db.clinics.get(CLINIC_ID), []);
  const [form, setForm] = useState({ name: '', shortName: '', code: '', phone: '', region: '', address: '', businessHours: '', chairCount: '3' });
  // logoDraft：undefined 表示沿用已保存值；null 表示移除；字符串为待保存的新图。
  const [logoDraft, setLogoDraft] = useState<string | null | undefined>(undefined);
  const [logoBusy, setLogoBusy] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const logoInputRef = useRef<HTMLInputElement>(null);
  const logoPreview = logoDraft === undefined ? clinic?.logoDataUrl : logoDraft;

  useEffect(() => {
    if (!clinic) return;
    setForm({
      name: clinic.name,
      shortName: clinic.shortName ?? '',
      code: clinic.code,
      phone: clinic.phone ?? '',
      region: clinic.region ?? '',
      address: clinic.address ?? '',
      businessHours: clinic.businessHours ?? '',
      chairCount: clinic.chairCount ? String(clinic.chairCount) : '',
    });
    setLogoDraft(undefined);
  }, [clinic]);

  const update = (key: keyof typeof form, value: string) => setForm((before) => ({ ...before, [key]: value }));

  const chooseLogo = async (file: File | undefined) => {
    if (!file) return;
    if (!['image/png', 'image/jpeg'].includes(file.type)) {
      setError('Logo 仅支持 PNG 或 JPG 图片。');
      return;
    }
    if (file.size > 2 * 1024 * 1024) {
      setError('Logo 原图不能超过 2 MB，请压缩后再上传。');
      return;
    }
    setLogoBusy(true); setError('');
    try {
      setLogoDraft(await resizeClinicLogo(file));
    } catch {
      setError('图片读取失败，请重新选择清晰的 PNG 或 JPG 文件。');
    } finally {
      setLogoBusy(false);
      if (logoInputRef.current) logoInputRef.current.value = '';
    }
  };

  const save = async () => {
    if (!currentUser) return;
    setSaving(true); setError('');
    try {
      await saveClinicProfile({
        name: form.name,
        shortName: form.shortName,
        phone: form.phone,
        region: form.region,
        address: form.address,
        businessHours: form.businessHours,
        chairCount: form.chairCount ? Number(form.chairCount) : undefined,
        logoDataUrl: logoDraft === undefined ? undefined : logoDraft ?? '',
      }, currentUser.id);
      toast('诊所基础信息已保存');
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : '保存失败');
    } finally {
      setSaving(false);
    }
  };

  return <>
    {!canManageClinic && <Notice tone="orange">当前员工仅可查看诊所资料；如需修改，请由管理员在“人事管理 → 权限”中单独授权。</Notice>}
    {error && <Notice tone="red">{error}</Notice>}
    <Card>
      <div className="card-header"><div><div className="card-title">基础信息</div><span className="card-extra">诊所编码由本地工作区初始化，不可自行修改</span></div><div className="toolbar"><Badge tone="gray">本地单门店</Badge><Button variant="primary" size="sm" icon={<Save size={14} />} loading={saving} disabled={!canManageClinic} onClick={() => void save()}>保存资料</Button></div></div>
      <div className="card-body">
        <div className="clinic-logo-row">
          <div className="clinic-logo-preview">
            {logoPreview ? <img src={logoPreview} alt="诊所 Logo 预览" /> : <Building2 size={30} strokeWidth={1.5} />}
          </div>
          <div className="clinic-logo-main">
            <span className="field-label">诊所标识 / Logo</span>
            <span className="field-hint">与门诊名称一起显示在顶栏左侧；支持 PNG、JPG，原图不超过 2 MB，上传后自动压缩。</span>
            <div className="clinic-logo-actions">
              <input
                ref={logoInputRef}
                type="file"
                accept="image/png,image/jpeg"
                className="native-file-input"
                disabled={!canManageClinic || logoBusy}
                onChange={(event) => void chooseLogo(event.target.files?.[0])}
              />
              <Button size="sm" icon={<ImagePlus size={14} />} loading={logoBusy} disabled={!canManageClinic} onClick={() => logoInputRef.current?.click()}>
                {logoPreview ? '更换 Logo' : '上传 Logo'}
              </Button>
              <WechatPickButton disabled={!canManageClinic || logoBusy} title="从微信文件传输助手选择诊所 Logo 图片" onPick={(picked) => { if (picked[0]) void chooseLogo(picked[0]); }} />
              {logoPreview && <Button size="sm" variant="ghost" icon={<Trash2 size={14} />} disabled={!canManageClinic} onClick={() => setLogoDraft(null)}>移除</Button>}
              {logoDraft !== undefined && <span className="clinic-logo-pending">尚未保存，请点击右上角“保存资料”生效</span>}
            </div>
          </div>
        </div>
        <div className="form-grid management-profile-grid">
          <Field label="诊所全称" required><input className="input" value={form.name} disabled={!canManageClinic} onChange={(event) => update('name', event.target.value)} placeholder="如：天津河西世佳口腔诊所" /></Field>
          <Field label="诊所简称" hint="与 Logo 一起显示在顶栏，留空则使用全称"><input className="input" value={form.shortName} disabled={!canManageClinic} onChange={(event) => update('shortName', event.target.value)} placeholder="如：世佳口腔" /></Field>
          <Field label="诊所编码"><input className="input mono" value={form.code} disabled /></Field>
          <Field label="联系电话"><input className="input" value={form.phone} disabled={!canManageClinic} onChange={(event) => update('phone', event.target.value)} placeholder="座机或手机号" /></Field>
          <Field label="所在地区"><input className="input" value={form.region} disabled={!canManageClinic} onChange={(event) => update('region', event.target.value)} placeholder="如：天津市河西区" /></Field>
          <Field label="牙椅数量" hint="用于运营概览的同时开放工位上限，不用于椅位冲突校验"><input className="input" type="number" min={1} max={100} value={form.chairCount} disabled={!canManageClinic} onChange={(event) => update('chairCount', event.target.value)} /></Field>
          <Field label="营业时间"><input className="input" value={form.businessHours} disabled={!canManageClinic} onChange={(event) => update('businessHours', event.target.value)} placeholder="如：周一至周日 07:00–19:30" /></Field>
          <Field label="详细地址"><input className="input" value={form.address} disabled={!canManageClinic} onChange={(event) => update('address', event.target.value)} placeholder="街道、门牌号及楼层" /></Field>
        </div>
      </div>
    </Card>
    <div className="management-info-grid">
      <Card>
        <div className="card-header"><div className="card-title">尚未接入的门店资料</div><Building2 size={16} color="#8a96a5" /></div>
        <div className="card-body">
          <p className="management-muted">营业执照、医疗机构执业许可证、患者自助登记二维码和制度文件，需要单独的影像存储、预览与下载流程。本页不展示虚构资质或二维码。</p>
        </div>
      </Card>
      <Card>
        <div className="card-header"><div className="card-title">预约与排班边界</div><Settings2 size={16} color="#8a96a5" /></div>
        <div className="card-body">
          <p className="management-muted">营业时间目前仅存档，不会自动推算每日开诊工时；牙椅数量用于运营概览的使用率上限，但不会改变预约看板或椅位冲突校验。使用率的开放工时来自“排班”页的医生出诊时段；具体椅位可在预约或就诊记录中手工填写。</p>
        </div>
      </Card>
    </div>
  </>;
}

const ROLE_OPTIONS = Object.entries(ROLE_LABELS) as Array<[UserRole, string]>;

/** Logo 统一压缩到 160px 见方以内并保留透明背景（PNG），避免本地库膨胀。 */
async function resizeClinicLogo(file: File): Promise<string> {
  const bitmap = await createImageBitmap(file);
  const maxSize = 160;
  const scale = Math.min(1, maxSize / Math.max(bitmap.width, bitmap.height));
  const width = Math.max(1, Math.round(bitmap.width * scale));
  const height = Math.max(1, Math.round(bitmap.height * scale));
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d');
  if (!context) throw new Error('canvas unavailable');
  context.clearRect(0, 0, width, height);
  context.drawImage(bitmap, 0, 0, width, height);
  bitmap.close();
  const type = file.type === 'image/png' ? 'image/png' : 'image/jpeg';
  const dataUrl = canvas.toDataURL(type, 0.85);
  // 极端情况下 PNG 仍然偏大（如复杂照片），退化为 JPEG 白底。
  if (dataUrl.length > 300_000 && type === 'image/png') {
    context.fillStyle = '#ffffff';
    context.globalCompositeOperation = 'destination-over';
    context.fillRect(0, 0, width, height);
    return canvas.toDataURL('image/jpeg', 0.82);
  }
  return dataUrl;
}

export function HrManagementPage() {
  const { currentUser, isAdmin, can } = useSession();
  const canManageStaff = can('action.staffManage');
  const { toast } = useToast();
  const allUsers = useLiveQuery(() => db.users.toArray(), [], []) ?? [];
  const [includeInactive, setIncludeInactive] = useState(true);
  const [editing, setEditing] = useState<User | null>(null);
  const [permissionStaff, setPermissionStaff] = useState<User | null>(null);
  const [creating, setCreating] = useState(false);
  const [busyId, setBusyId] = useState('');

  const users = useMemo(() => allUsers.filter((user) => includeInactive || user.active), [allUsers, includeInactive]);

  const toggleActive = async (user: User) => {
    if (!currentUser) return;
    setBusyId(user.id);
    try {
      await saveStaff({ id: user.id, name: user.name, role: user.role, title: user.title, active: !user.active }, currentUser.id);
      toast(user.active ? `${user.name} 已停用` : `${user.name} 已启用`);
    } catch (error) {
      toast(error instanceof Error ? error.message : '操作失败', 'error');
    } finally {
      setBusyId('');
    }
  };

  return <div className="management-page">
    <PageHeader title="人事管理" description="维护本机员工、岗位职称和操作角色。员工停用后不能再切换为当前操作员，历史审计仍保留原姓名关联。"
      actions={<Button variant="primary" icon={<Plus size={15} />} disabled={!isAdmin || !canManageStaff} onClick={() => setCreating(true)}>新增员工</Button>} />
    <Notice tone="red" icon={<KeyRound size={16} />}>当前员工切换只是本地流程演示，没有密码、登录会话或服务端鉴权；这里不是完整的人力资源系统，不包含考勤、排班、薪酬、社保和绩效。</Notice>
    <Card>
      <div className="card-header">
        <div className="card-title">员工与角色 <span className="finance-count">{allUsers.filter((user) => user.active).length} 名启用</span></div>
        <label className="checkbox-line"><input type="checkbox" checked={includeInactive} onChange={(event) => setIncludeInactive(event.target.checked)} />显示已停用</label>
      </div>
      <div className="table-wrap">
        <table className="data-table management-staff-table">
          <thead><tr><th>员工</th><th>岗位 / 职称</th><th>操作角色</th><th>状态</th><th>操作</th></tr></thead>
          <tbody>{users.map((user) => <tr key={user.id} className={user.active ? '' : 'row-inactive'}>
            <td><div className="management-person"><span className="avatar" style={{ background: user.color, color: '#fff' }}>{user.initials}</span><div><strong>{user.name}</strong><span className="cell-secondary mono">{user.id}</span></div></div></td>
            <td>{user.title}</td>
            <td><Badge tone={user.role === 'ADMIN' ? 'purple' : user.role === 'DENTIST' ? 'blue' : 'gray'}>{ROLE_LABELS[user.role]}</Badge>{customPermissionCount(user) > 0 && <div className="staff-custom-count">单独设置 {customPermissionCount(user)} 项</div>}</td>
            <td>{user.active ? <Badge tone="green">启用</Badge> : <Badge tone="gray">已停用</Badge>}{user.id === currentUser?.id && <div className="cell-secondary">当前操作员</div>}</td>
            <td><div className="table-actions staff-row-actions">
              <Button size="sm" variant="ghost" icon={<Pencil size={13} />} disabled={!canManageStaff || (user.role === 'ADMIN' && !isAdmin)} onClick={() => { setPermissionStaff(null); setEditing(user); }}>编辑</Button>
              <Button size="sm" variant="ghost" icon={<ShieldCheck size={13} />} disabled={!isAdmin || !canManageStaff} onClick={() => { setEditing(null); setPermissionStaff(user); }}>权限</Button>
              <Button size="sm" variant="link" loading={busyId === user.id} disabled={!canManageStaff || (user.role === 'ADMIN' && !isAdmin)} onClick={() => void toggleActive(user)}>{user.active ? '停用' : '启用'}</Button>
            </div></td>
          </tr>)}</tbody>
        </table>
      </div>
      <div className="table-summary"><span>显示 {users.length} / {allUsers.length} 名员工</span><span>至少保留一名启用的门诊管理员</span></div>
    </Card>
    <StaffModal
      open={creating || !!editing || !!permissionStaff}
      staff={editing ?? permissionStaff}
      initialTab={permissionStaff ? 'permissions' : 'profile'}
      onClose={() => { setCreating(false); setEditing(null); setPermissionStaff(null); }}
      onSaved={() => { setCreating(false); setEditing(null); setPermissionStaff(null); }}
    />
  </div>;
}

function StaffModal({ open, staff, initialTab = 'profile', onClose, onSaved }: {
  open: boolean;
  staff: User | null;
  initialTab?: 'profile' | 'permissions';
  onClose: () => void;
  onSaved: () => void;
}) {
  const { currentUser, isAdmin } = useSession();
  const { toast } = useToast();
  const canAssignPermissions = isAdmin && currentUser ? hasPermission(currentUser, 'action.staffManage') : false;
  const [tab, setTab] = useState<'profile' | 'permissions'>(initialTab);
  const [name, setName] = useState('');
  const [title, setTitle] = useState('');
  const [role, setRole] = useState<UserRole>('DENTIST');
  const [active, setActive] = useState(true);
  const [overrides, setOverrides] = useState<PermissionOverrides>({});
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    setTab(initialTab);
    setName(staff?.name ?? '');
    setTitle(staff?.title ?? '');
    setRole(staff?.role ?? 'DENTIST');
    setActive(staff?.active ?? true);
    setOverrides({ ...(normalizePermissionOverrides(staff?.permissionOverrides) ?? {}) });
    setError('');
  }, [open, staff, initialTab]);

  const submit = async () => {
    if (!currentUser) return;
    setSaving(true); setError('');
    try {
      await saveStaff({
        id: staff?.id, name, title, role, active,
        permissionOverrides: canAssignPermissions ? overrides : undefined,
      }, currentUser.id);
      toast(staff ? '员工资料与权限已保存' : '员工已新增');
      onSaved();
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : '保存失败');
    } finally {
      setSaving(false);
    }
  };

  return <Modal
    open={open}
    onClose={onClose}
    title={staff ? `${initialTab === 'permissions' ? '员工权限' : '编辑员工'} · ${staff.name}` : '新增本机员工'}
    description={staff ? `${ROLE_LABELS[staff.role]} · ${staff.title}` : '先设置基础资料，也可以直接配置该员工的单独权限。'}
    width={tab === 'permissions' ? 1180 : 600}
    className={`staff-permission-modal ${tab === 'permissions' ? 'is-permission-mode' : 'is-profile-mode'}`}
    footer={<><Button onClick={onClose}>取消</Button><Button variant="primary" loading={saving} onClick={() => void submit()}>保存员工与权限</Button></>}
  >
    <div className="staff-modal-tabs">
      <button type="button" className={tab === 'profile' ? 'active' : ''} onClick={() => setTab('profile')}>基础资料</button>
      {canAssignPermissions && <button type="button" className={tab === 'permissions' ? 'active' : ''} onClick={() => setTab('permissions')}>功能与操作权限</button>}
    </div>
    <div hidden={tab !== 'profile'}>
      <div className="form-grid">
        <Field label="员工姓名" required><input className="input" value={name} onChange={(event) => setName(event.target.value)} placeholder="真实姓名或内部工号名称" /></Field>
        <Field label="岗位 / 职称" required><input className="input" value={title} onChange={(event) => setTitle(event.target.value)} placeholder="如：主治医师 · 全科" /></Field>
        <Field label="操作角色" hint={!canAssignPermissions ? '仅门诊管理员可调整角色' : '切换角色会清空该员工原有的单独授权'}><select className="select" value={role} disabled={!canAssignPermissions} onChange={(event) => { setRole(event.target.value as UserRole); setOverrides({}); }}>{ROLE_OPTIONS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></Field>
        <Field label="账号状态"><label className="checkbox-line management-active-check"><input type="checkbox" checked={active} onChange={(event) => setActive(event.target.checked)} />允许切换为当前操作员</label></Field>
      </div>
      <div style={{ marginTop: 14 }}><Notice tone="gray">角色决定默认功能范围；员工单独权限可在“功能与操作权限”中覆盖。新增员工不会创建密码或登录凭据。</Notice></div>
    </div>
    {tab === 'permissions' && canAssignPermissions && <StaffPermissionsEditor role={role} value={overrides} onChange={setOverrides} />}
    {error && <div style={{ marginTop: 12 }}><Notice tone="red">{error}</Notice></div>}
  </Modal>;
}

function PracticeManagementPanel() {
  const { currentUser, can } = useSession();
  const canManageClinic = can('action.clinicManage');
  const { toast } = useToast();
  const navigate = useNavigate();
  const clinic = useLiveQuery(() => db.clinics.get(CLINIC_ID), []);
  const [attention, setAttention] = useState(4);
  const [deep, setDeep] = useState(6);
  const [stable, setStable] = useState(1);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!clinic) return;
    setAttention(clinic.periodontalThresholds.attentionPpd);
    setDeep(clinic.periodontalThresholds.deepPpd);
    setStable(clinic.periodontalThresholds.stableChangeMm);
  }, [clinic]);

  const save = async () => {
    if (!currentUser) return;
    setSaving(true);
    try {
      await saveClinicThresholds({ attentionPpd: attention, deepPpd: deep, stableChangeMm: stable }, currentUser.id);
      toast('诊疗统计阈值已保存');
    } catch (error) {
      toast(error instanceof Error ? error.message : '保存失败', 'error');
    } finally {
      setSaving(false);
    }
  };

  return <div className="clinic-practice-panel">
    <div className="management-entry-grid">
      <button type="button" onClick={() => navigate('/analytics')}><UsersRound size={19} /><span><strong>运营概览</strong><small>就诊、建档、牙周和报告统计</small></span><ArrowRight size={15} /></button>
      <button type="button" onClick={() => navigate('/finance')}><Database size={19} /><span><strong>财务分析</strong><small>实际收款、付款与现金流</small></span><ArrowRight size={15} /></button>
      <button type="button" onClick={() => navigate('/inventory')}><Settings2 size={19} /><span><strong>库房管理</strong><small>物资库存与出入库流水</small></span><ArrowRight size={15} /></button>
    </div>
    <Card>
      <div className="card-header"><div><div className="card-title">牙周提示与对比阈值</div><span className="card-extra">门诊级配置，修改写入审计，不回写历史报告</span></div><Badge tone="orange">非诊断标准</Badge></div>
      <div className="card-body">
        <Notice tone="orange">PPD ≥4 mm 仅作为复查提示，不能单独用于牙周炎诊断、分期或疗效判断。请结合 CAL、影像、病史和医生检查。</Notice>
        <div className="threshold-grid" style={{ marginTop: 16 }}>
          <Field label="关注阈值（mm）" hint="PPD 大于或等于该值计入关注位点"><input type="number" min={1} max={20} className="input" value={attention} disabled={!canManageClinic} onChange={(event) => setAttention(Number(event.target.value))} /></Field>
          <Field label="深袋提示阈值（mm）" hint="默认 ≥6 mm，仍需医生复核"><input type="number" min={1} max={20} className="input" value={deep} disabled={!canManageClinic} onChange={(event) => setDeep(Number(event.target.value))} /></Field>
          <Field label="稳定变化阈值（mm）" hint="|ΔPPD| ≤ 该值判为稳定，默认 1"><input type="number" min={0} max={10} step={0.5} className="input" value={stable} disabled={!canManageClinic} onChange={(event) => setStable(Number(event.target.value))} /></Field>
        </div>
        <div className="form-actions" style={{ marginTop: 16 }}><Button variant="primary" icon={<Save size={14} />} loading={saving} disabled={!canManageClinic} onClick={() => void save()}>保存阈值</Button></div>
        {!canManageClinic && <div className="cell-secondary" style={{ marginTop: 8 }}>当前员工无修改权限；可由管理员在人事管理中单独授权。</div>}
      </div>
    </Card>
  </div>;
}

export function ManagementDataPage() {
  return <div className="management-page"><DataPage /></div>;
}

export function SecurityManagementPage() {
  const auditCount = useLiveQuery(() => db.auditEvents.count(), [], 0);
  const userCount = useLiveQuery(() => db.users.filter((user) => user.active).count(), [], 0);
  return <div className="management-page">
    <PageHeader title="安全管理" description="查看本地操作审计、当前角色边界和数据安全说明。审计日志可在下方直接筛选与导出。" />
    <div className="management-security-grid">
      <Card><div className="card-body"><div className="management-security-item"><ShieldCheck size={20} /><div><strong>{auditCount} 条审计事件</strong><span>关键业务新增、修改、作废、导出与恢复留痕</span></div><CheckCircle2 size={16} /></div></div></Card>
      <Card><div className="card-body"><div className="management-security-item"><UserCog size={20} /><div><strong>{userCount} 名启用员工</strong><span>本地角色切换不是登录认证，正式联网前必须接入身份系统</span></div><KeyRound size={16} /></div></div></Card>
    </div>
    <Notice tone="orange">当前数据保存在本机 IndexedDB，未启用数据库加密或登录鉴权。清理浏览器数据前请先导出完整备份；备份包含敏感病历，应加密保存并控制访问。</Notice>
    <div className="management-audit-wrap"><AuditPage /></div>
  </div>;
}
