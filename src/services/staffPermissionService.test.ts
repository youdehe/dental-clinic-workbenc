import 'fake-indexeddb/auto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { db } from '@/data/db';
import type { User } from '@/domain/types';
import { hasPermission } from '@/domain/permissions';
import { saveStaff } from './clinicService';
import { requirePermission } from './repository';

const admin: User = {
  id: 'u-perm-admin', tenantId: 't', clinicId: 'c', createdAt: '', updatedAt: '', syncVersion: 1,
  name: '权限管理员', role: 'ADMIN', title: '管理员', active: true, initials: '管', color: '#000',
};
const reception: User = {
  ...admin, id: 'u-perm-front', name: '前台', role: 'RECEPTION', title: '前台', initials: '前',
};
const dentist: User = {
  ...admin, id: 'u-perm-dentist', name: '医生', role: 'DENTIST', title: '医生', initials: '医',
  permissionOverrides: { 'action.reportSign': false },
};

async function seedUsers() {
  await db.users.bulkPut([admin, reception, dentist]);
}

beforeAll(async () => { await db.open(); });
beforeEach(seedUsers);
afterEach(async () => { await Promise.all(db.tables.map((table) => table.clear())); });
afterAll(async () => { await db.close(); await db.delete(); });

describe('staff permission persistence', () => {
  it('stores only differences from role defaults and immediately affects permission checks', async () => {
    const saved = await saveStaff({
      id: reception.id,
      name: reception.name,
      title: reception.title,
      role: reception.role,
      active: true,
      permissionOverrides: {
        'action.chargeCatalogManage': true,
        'module.finance': false,
        // 与角色默认相同，不应写入覆盖项。
        'module.patients': true,
      },
    }, admin.id);

    expect(saved.permissionOverrides).toEqual({
      'action.chargeCatalogManage': true,
      'module.finance': false,
    });
    expect(hasPermission(saved, 'action.chargeCatalogManage')).toBe(true);
    expect(hasPermission(saved, 'module.finance')).toBe(false);
    await expect(requirePermission(reception.id, 'action.chargeCatalogManage')).resolves.toMatchObject({ id: reception.id });
    await expect(requirePermission(reception.id, 'module.finance')).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });

  it('preserves overrides when only toggling active state, and clears them after a role change', async () => {
    await saveStaff({
      id: reception.id, name: reception.name, title: reception.title, role: reception.role, active: true,
      permissionOverrides: { 'action.patientDelete': true },
    }, admin.id);
    const disabled = await saveStaff({
      id: reception.id, name: reception.name, title: reception.title, role: reception.role, active: false,
    }, admin.id);
    expect(disabled.permissionOverrides).toEqual({ 'action.patientDelete': true });

    const roleChanged = await saveStaff({
      id: dentist.id, name: dentist.name, title: dentist.title, role: 'RECEPTION', active: true,
      permissionOverrides: { 'action.reportSign': false },
    }, admin.id);
    // 角色发生变化时以新角色为准，不保留旧角色的单独设置。
    expect(roleChanged.permissionOverrides).toBeUndefined();
    expect(hasPermission(roleChanged, 'action.reportSign')).toBe(false);
  });

  it('allows restoring all role defaults with an empty override object', async () => {
    const restored = await saveStaff({
      id: reception.id, name: reception.name, title: reception.title, role: reception.role, active: true,
      permissionOverrides: {},
    }, admin.id);
    expect(restored.permissionOverrides).toBeUndefined();
    expect(hasPermission(restored, 'action.chargeCatalogManage')).toBe(false);
  });

  it('prevents a delegated non-admin from assigning permissions or editing administrator accounts', async () => {
    await db.users.update(dentist.id, { permissionOverrides: { 'action.staffManage': true } });
    await expect(saveStaff({
      id: reception.id, name: reception.name, title: reception.title, role: reception.role, active: true,
      permissionOverrides: { 'action.patientDelete': true },
    }, dentist.id)).rejects.toMatchObject({ code: 'FORBIDDEN' });

    await expect(saveStaff({
      id: admin.id, name: admin.name, title: admin.title, role: admin.role, active: true,
    }, dentist.id)).rejects.toMatchObject({ code: 'FORBIDDEN' });

    await expect(saveStaff({
      name: '新员工', title: '护士', role: 'ASSISTANT', active: true,
    }, dentist.id)).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });

  it('keeps at least one active administrator who can enter HR and assign permissions', async () => {
    await expect(saveStaff({
      id: admin.id, name: admin.name, title: admin.title, role: admin.role, active: true,
      permissionOverrides: { 'module.hrSettings': false },
    }, admin.id)).rejects.toMatchObject({ code: 'LAST_ADMIN' });

    const otherSensitivePermission = await saveStaff({
      id: admin.id, name: admin.name, title: admin.title, role: admin.role, active: true,
      permissionOverrides: { 'action.chargeReverse': false },
    }, admin.id);
    expect(hasPermission(otherSensitivePermission, 'module.hrSettings')).toBe(true);
    expect(hasPermission(otherSensitivePermission, 'action.chargeReverse')).toBe(false);

    await db.users.put({
      ...admin, id: 'u-perm-admin-2', name: '第二管理员', active: true,
      permissionOverrides: { 'action.staffManage': false },
    });
    await expect(saveStaff({
      id: admin.id, name: admin.name, title: admin.title, role: admin.role, active: true,
      permissionOverrides: { 'action.staffManage': false },
    }, admin.id)).rejects.toMatchObject({ code: 'LAST_ADMIN' });
  });
});
