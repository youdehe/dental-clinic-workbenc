import { describe, expect, it } from 'vitest';
import {
  ACTION_PERMISSIONS, ALL_USER_ROLES, MODULE_PERMISSIONS, PERMISSION_DEFINITIONS,
  firstAccessiblePath, hasPermission, normalizePermissionOverrides, permissionForPath, roleHasPermission,
} from './permissions';
import type { User } from './types';

function user(role: User['role'], permissionOverrides?: User['permissionOverrides']): Pick<User, 'role' | 'permissionOverrides'> {
  return { role, permissionOverrides };
}

describe('employee permissions', () => {
  it('defines stable unique keys and gives every administrator all permissions by default', () => {
    const keys = PERMISSION_DEFINITIONS.map((item) => item.key);
    expect(new Set(keys).size).toBe(keys.length);
    expect(MODULE_PERMISSIONS.length).toBeGreaterThan(20);
    expect(ACTION_PERMISSIONS.length).toBeGreaterThan(15);
    for (const key of keys) {
      expect(roleHasPermission('ADMIN', key)).toBe(true);
    }
  });

  it('keeps existing role defaults when no employee override exists', () => {
    expect(hasPermission(user('RECEPTION'), 'action.chargeCatalogManage')).toBe(false);
    expect(hasPermission(user('RECEPTION'), 'action.materialSync')).toBe(true);
    expect(hasPermission(user('DENTIST'), 'action.reportSign')).toBe(true);
    expect(hasPermission(user('ASSISTANT'), 'action.reportSign')).toBe(false);
    expect(hasPermission(user('QUALITY'), 'action.perioConfirm')).toBe(true);
    expect(hasPermission(user('DENTIST'), 'action.dataManage')).toBe(true);
  });

  it('allows individual grants and revocations independently of the role', () => {
    expect(hasPermission(user('RECEPTION', { 'action.chargeCatalogManage': true }), 'action.chargeCatalogManage')).toBe(true);
    expect(hasPermission(user('ADMIN', { 'action.chargeReverse': false }), 'action.chargeReverse')).toBe(false);
    expect(hasPermission(user('DENTIST', { 'module.finance': false, 'module.labFactories': true }), 'module.finance')).toBe(false);
    expect(hasPermission(user('DENTIST', { 'module.finance': false }), 'module.patients')).toBe(true);
  });

  it('drops unknown and non-boolean override values when reading backup or imported data', () => {
    expect(normalizePermissionOverrides({
      'module.finance': false,
      'action.reportSign': true,
      'unknown.permission': true,
      'module.lab': 'yes',
    })).toEqual({ 'module.finance': false, 'action.reportSign': true });
    expect(normalizePermissionOverrides({ unknown: true })).toBeUndefined();
    expect(normalizePermissionOverrides(null)).toBeUndefined();
  });

  it('matches the most specific module path and handles aliases', () => {
    expect(permissionForPath('/lab/factories/factory-1')).toBe('module.labFactories');
    expect(permissionForPath('/lab/costs')).toBe('module.labCosts');
    expect(permissionForPath('/lab')).toBe('module.lab');
    expect(permissionForPath('/management/assets')).toBe('module.imaging');
    expect(permissionForPath('/management/hr')).toBe('module.hrSettings');
    expect(permissionForPath('/patients/patient-1?tab=finance')).toBe('module.patients');
    expect(permissionForPath('/unknown')).toBeNull();
  });

  it('selects an accessible landing page without looping back to a denied route', () => {
    expect(firstAccessiblePath(user('DENTIST', { 'module.today': false, 'module.schedule': false, 'module.appointments': false }))).toBe('/patients');
    const allModulesDenied = Object.fromEntries(MODULE_PERMISSIONS.map((item) => [item.key, false]));
    expect(firstAccessiblePath(user('RECEPTION', allModulesDenied))).toBeNull();
  });

  it('finds an accessible child page when its parent module landing page is denied', () => {
    const onlyFactory = user('DENTIST', {
      'module.today': false, 'module.schedule': false, 'module.appointments': false,
      'module.patients': false, 'module.encounters': false, 'module.followUps': false,
      'module.members': false, 'module.imaging': false, 'module.reports': false,
      'module.lab': false,
    });
    expect(firstAccessiblePath(onlyFactory)).toBe('/lab/factories');
  });

  it('covers every known role in the role selector', () => {
    expect(ALL_USER_ROLES).toEqual(['ADMIN', 'DENTIST', 'ASSISTANT', 'RECEPTION', 'QUALITY']);
  });
});
