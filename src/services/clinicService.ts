import { db, CLINIC_ID } from '@/data/db';
import type { Clinic, User, UserRole } from '@/domain/types';
import { nowIso } from './id';
import { recordAudit } from './audit';
import { baseFields, BusinessError, queueUpsert, requireActor } from './repository';

export interface ClinicProfileInput {
  name: string;
  shortName?: string;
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
  const actor = await requireActor(actorId);
  if (actor.role !== 'ADMIN') throw new BusinessError('FORBIDDEN', '仅门诊管理员可修改诊所信息。');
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
        chairCount: clinic.chairCount,
      },
      after: {
        name: updated.name, shortName: updated.shortName, phone: updated.phone,
        region: updated.region, address: updated.address, businessHours: updated.businessHours,
        chairCount: updated.chairCount,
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
}

const STAFF_COLORS = ['#2f6fed', '#13a89e', '#d9822b', '#6554c0', '#c44d6d', '#3b8c62'];

export async function saveStaff(input: StaffInput, actorId: string): Promise<User> {
  const actor = await requireActor(actorId);
  if (actor.role !== 'ADMIN') throw new BusinessError('FORBIDDEN', '仅门诊管理员可维护员工与角色。');
  const name = requireLength(input.name, '员工姓名', 30);
  const title = requireLength(input.title, '岗位 / 职称', 60);
  const roles: UserRole[] = ['ADMIN', 'DENTIST', 'ASSISTANT', 'RECEPTION', 'QUALITY'];
  if (!roles.includes(input.role)) throw new BusinessError('STAFF_ROLE_INVALID', '请选择有效角色。');

  return db.transaction('rw', [db.users, db.outbox, db.auditEvents], async () => {
    const before = input.id ? await db.users.get(input.id) : undefined;
    if (input.id && !before) throw new BusinessError('STAFF_NOT_FOUND', '员工记录不存在。');
    if (before?.id === actorId && !input.active) {
      throw new BusinessError('STAFF_SELF_DISABLE', '不能停用当前正在操作的管理员；请先切换到其他管理员。');
    }
    if (before?.role === 'ADMIN' && before.active && (input.role !== 'ADMIN' || !input.active)) {
      const admins = await db.users.filter((user) => user.active && user.role === 'ADMIN').count();
      if (admins <= 1) throw new BusinessError('LAST_ADMIN', '至少需要保留一名启用的门诊管理员。');
    }
    const timestamp = nowIso();
    const saved: User = before ? {
      ...before,
      name, title, role: input.role, active: input.active,
      initials: name.slice(-1),
      updatedAt: timestamp,
      syncVersion: before.syncVersion + 1,
    } : {
      ...baseFields(),
      name, title, role: input.role, active: input.active,
      initials: name.slice(-1),
      color: STAFF_COLORS[(await db.users.count()) % STAFF_COLORS.length],
    };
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
