import { db, CLINIC_ID } from '@/data/db';
import type { Clinic, User, UserRole } from '@/domain/types';
import {
  ALL_USER_ROLES, hasPermission, normalizePermissionOverrides, roleHasPermission,
  type PermissionOverrides,
} from '@/domain/permissions';
import { nowIso } from './id';
import { recordAudit } from './audit';
import { baseFields, BusinessError, queueUpsert, requireActor, requirePermission } from './repository';

export interface ClinicProfileInput {
  name: string;
  shortName?: string;
  /** 传 undefined 表示不修改；传空字符串表示移除 Logo。 */
  logoDataUrl?: string;
  phone?: string;
  region?: string;
  address?: string;
  businessHours?: string;
  chairCount?: number;
}

function text(value?: string) {
  const result = value?.trim();
  return result || undefined;
}

function requireLength(value: string, label: string, max: number) {
  const result = value.trim();
  if (!result) throw new BusinessError('CLINIC_FIELD_REQUIRED', `请填写${label}。`);
  if (result.length > max) throw new BusinessError('CLINIC_FIELD_TOO_LONG', `${label}不能超过 ${max} 个字符。`);
  return result;
}

export async function saveClinicProfile(input: ClinicProfileInput, actorId: string): Promise<Clinic> {
  await requirePermission(actorId, 'action.clinicManage', '仅门诊管理员或被单独授权的员工可修改诊所信息。');
  const name = requireLength(input.name, '诊所全称', 80);
  const shortName = text(input.shortName);
  const phone = text(input.phone);
  const businessHours = text(input.businessHours);
  const region = text(input.region);
  const address = text(input.address);
  if (shortName && shortName.length > 40) throw new BusinessError('CLINIC_SHORT_NAME_LONG', '诊所简称不能超过 40 个字符。');
  if (phone && !/^[0-9+\-()\s]{5,30}$/.test(phone)) {
    throw new BusinessError('CLINIC_PHONE_INVALID', '联系电话格式不正确，可填写座机或手机号。');
  }
  if (businessHours && businessHours.length > 100) throw new BusinessError('CLINIC_HOURS_LONG', '营业时间不能超过 100 个字符。');
  if (address && address.length > 180) throw new BusinessError('CLINIC_ADDRESS_LONG', '详细地址不能超过 180 个字符。');
  // Logo 只接受本地上传后生成的 PNG/JPEG data URL，并限制体积，避免把超大图片塞进本地数据库。
  let logoDataUrl: string | undefined;
  if (input.logoDataUrl !== undefined) {
    const logo = input.logoDataUrl.trim();
    if (logo) {
      if (!/^data:image\/(png|jpeg);base64,[A-Za-z0-9+/=\s]+$/.test(logo)) {
        throw new BusinessError('CLINIC_LOGO_INVALID', 'Logo 格式无效，请重新上传 PNG 或 JPG 图片。');
      }
      if (logo.length > 300_000) throw new BusinessError('CLINIC_LOGO_TOO_LARGE', 'Logo 过大，请上传小于 2 MB 的图片，系统会自动压缩。');
      logoDataUrl = logo;
    }
  }
  if (input.chairCount !== undefined && (!Number.isInteger(input.chairCount) || input.chairCount < 1 || input.chairCount > 100)) {
    throw new BusinessError('CLINIC_CHAIR_COUNT_INVALID', '牙椅数量需为 1–100 的整数。');
  }

  return db.transaction('rw', [db.clinics, db.outbox, db.auditEvents], async () => {
    const clinic = await db.clinics.get(CLINIC_ID);
    if (!clinic) throw new BusinessError('CLINIC_NOT_FOUND', '门诊配置不存在，请重启应用完成初始化。');
    const updated: Clinic = {
      ...clinic,
      name,
      shortName,
      phone,
      region,
      address,
      businessHours,
      chairCount: input.chairCount,
      // 未传 logoDataUrl（undefined）时保留原值；传空串则移除。
      logoDataUrl: input.logoDataUrl === undefined ? clinic.logoDataUrl : logoDataUrl,
      updatedAt: nowIso(),
      syncVersion: clinic.syncVersion + 1,
    };
    await db.clinics.put(updated);
    await queueUpsert('Clinic', updated);
    await recordAudit({
      actorId,
      action: 'UPDATE',
      entityType: 'Clinic',
      entityId: clinic.id,
      summary: '更新诊所基础信息',
      before: {
        name: clinic.name, shortName: clinic.shortName, phone: clinic.phone,
        region: clinic.region, address: clinic.address, businessHours: clinic.businessHours,
        chairCount: clinic.chairCount, hasLogo: !!clinic.logoDataUrl,
      },
      after: {
        name: updated.name, shortName: updated.shortName, phone: updated.phone,
        region: updated.region, address: updated.address, businessHours: updated.businessHours,
        chairCount: updated.chairCount, hasLogo: !!updated.logoDataUrl,
      },
    });
    return updated;
  });
}

export interface StaffInput {
  id?: string;
  name: string;
  role: UserRole;
  title: string;
  active: boolean;
  /** 传空对象表示恢复角色默认；不传表示保留已有授权（用于仅启停员工）。 */
  permissionOverrides?: PermissionOverrides;
}

function differingOverrides(role: UserRole, input: unknown): PermissionOverrides | undefined {
  const normalized = normalizePermissionOverrides(input);
  if (!normalized) return undefined;
  const result: PermissionOverrides = {};
  for (const [key, allowed] of Object.entries(normalized)) {
    const permission = key as keyof PermissionOverrides;
    if (typeof allowed === 'boolean' && allowed !== roleHasPermission(role, permission)) {
      result[permission] = allowed;
    }
  }
  return Object.keys(result).length ? result : undefined;
}

const STAFF_COLORS = ['#2f6fed', '#13a89e', '#d9822b', '#6554c0', '#c44d6d', '#3b8c62'];

export async function saveStaff(input: StaffInput, actorId: string): Promise<User> {
  const actor = await requirePermission(actorId, 'action.staffManage', '当前员工没有维护员工档案的权限。');
  const name = requireLength(input.name, '员工姓名', 30);
  const title = requireLength(input.title, '岗位 / 职称', 60);
  if (!ALL_USER_ROLES.includes(input.role)) throw new BusinessError('STAFF_ROLE_INVALID', '请选择有效角色。');
  if (actor.role !== 'ADMIN') {
    if (!input.id) throw new BusinessError('FORBIDDEN', '被授权维护员工的非管理员不能新增员工或调整角色。');
    if (input.permissionOverrides !== undefined) throw new BusinessError('FORBIDDEN', '仅门诊管理员可以分配员工权限。');
  }

  return db.transaction('rw', [db.users, db.outbox, db.auditEvents], async () => {
    const before = input.id ? await db.users.get(input.id) : undefined;
    if (input.id && !before) throw new BusinessError('STAFF_NOT_FOUND', '员工记录不存在。');
    if (actor.role !== 'ADMIN' && before && (before.role === 'ADMIN' || input.role === 'ADMIN' || before.role !== input.role)) {
      throw new BusinessError('FORBIDDEN', '仅门诊管理员可以调整管理员账号或员工角色。');
    }
    if (before?.id === actorId && !input.active) {
      throw new BusinessError('STAFF_SELF_DISABLE', '不能停用当前正在操作的管理员；请先切换到其他管理员。');
    }
    if (before?.role === 'ADMIN' && before.active && (input.role !== 'ADMIN' || !input.active)) {
      const otherAdmins = await db.users.filter((user) => user.id !== before.id && user.active && user.role === 'ADMIN').toArray();
      if (!otherAdmins.some((user) => hasPermission(user, 'action.staffManage') && hasPermission(user, 'module.hrSettings'))) {
        throw new BusinessError('LAST_ADMIN', '至少需要保留一名可进入人事管理并维护员工权限的启用管理员。');
      }
    }
    const nextOverrides = before && before.role !== input.role
      ? undefined
      : input.permissionOverrides !== undefined
        ? differingOverrides(input.role, input.permissionOverrides)
        : before?.permissionOverrides;
    const timestamp = nowIso();
    const saved: User = before ? {
      ...before,
      name, title, role: input.role, active: input.active,
      permissionOverrides: nextOverrides,
      initials: name.slice(-1),
      updatedAt: timestamp,
      syncVersion: before.syncVersion + 1,
    } : {
      ...baseFields(),
      name, title, role: input.role, active: input.active,
      permissionOverrides: differingOverrides(input.role, input.permissionOverrides),
      initials: name.slice(-1),
      color: STAFF_COLORS[(await db.users.count()) % STAFF_COLORS.length],
    };
    if (saved.role === 'ADMIN' && saved.active
      && (!hasPermission(saved, 'action.staffManage') || !hasPermission(saved, 'module.hrSettings'))) {
      const otherAdmins = await db.users.filter((user) => user.id !== saved.id && user.active && user.role === 'ADMIN').toArray();
      const canManageStaff = otherAdmins.some((user) => hasPermission(user, 'action.staffManage') && hasPermission(user, 'module.hrSettings'));
      if (!canManageStaff) {
        throw new BusinessError('LAST_ADMIN', '至少保留一名可进入人事管理并维护员工权限的启用管理员。');
      }
    }
    await db.users.put(saved);
    await queueUpsert('User', saved);
    await recordAudit({
      actorId,
      action: before ? 'UPDATE' : 'CREATE',
      entityType: 'User',
      entityId: saved.id,
      summary: `${before ? '编辑' : '新增'}本机员工 ${saved.name}（${saved.title}）`,
      before,
      after: saved,
    });
    return saved;
  });
}
