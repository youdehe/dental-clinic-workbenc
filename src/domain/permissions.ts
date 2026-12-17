import type { User, UserRole } from './types';

/**
 * 员工级功能权限。
 *
 * 每个权限都有角色默认值；User.permissionOverrides 中只保存管理员明确调整过的结果。
 * 未配置覆盖时完全沿用角色默认值，避免升级后改变既有员工的操作范围。
 */
export const ALL_USER_ROLES: UserRole[] = ['ADMIN', 'DENTIST', 'ASSISTANT', 'RECEPTION', 'QUALITY'];

export type ModulePermissionKey =
  | 'module.today'
  | 'module.schedule'
  | 'module.appointments'
  | 'module.patients'
  | 'module.members'
  | 'module.encounters'
  | 'module.followUps'
  | 'module.imaging'
  | 'module.reports'
  | 'module.lab'
  | 'module.labFactories'
  | 'module.labTasks'
  | 'module.labCosts'
  | 'module.labProjects'
  | 'module.inventory'
  | 'module.inventoryStock'
  | 'module.inventoryBatches'
  | 'module.inventoryMovements'
  | 'module.materials'
  | 'module.disinfection'
  | 'module.disinfectionRecords'
  | 'module.disinfectionMonitoring'
  | 'module.disinfectionPacks'
  | 'module.disinfectionReports'
  | 'module.analytics'
  | 'module.performance'
  | 'module.finance'
  | 'module.expenses'
  | 'module.metrics'
  | 'module.routine'
  | 'module.onlineOps'
  | 'module.ai'
  | 'module.clinicSettings'
  | 'module.hrSettings'
  | 'module.practiceSettings'
  | 'module.chargeSettings'
  | 'module.memberSettings'
  | 'module.recordSettings'
  | 'module.casePresentation'
  | 'module.consentSettings'
  | 'module.tagSettings'
  | 'module.integrationSettings'
  | 'module.dataSettings'
  | 'module.securitySettings';

export type ActionPermissionKey =
  | 'action.clinicManage'
  | 'action.staffManage'
  | 'action.chargeCatalogManage'
  | 'action.memberManage'
  | 'action.chargeReverse'
  | 'action.recordSettingsManage'
  | 'action.casePresentationExport'
  | 'action.tagManage'
  | 'action.familyRelationManage'
  | 'action.integrationManage'
  | 'action.dataManage'
  | 'action.patientDelete'
  | 'action.assetDelete'
  | 'action.reportSign'
  | 'action.perioConfirm'
  | 'action.perioVoidConfirmed'
  | 'action.disinfectionDeviceManage'
  | 'action.disinfectionRelease'
  | 'action.disinfectionCorrectReleased'
  | 'action.disinfectionPackManage'
  | 'action.labPriceManage'
  | 'action.taxManage'
  | 'action.aiAdmin'
  | 'action.routineManage'
  | 'action.materialManage'
  | 'action.materialSync';

export type PermissionKey = ModulePermissionKey | ActionPermissionKey;
export type PermissionOverrides = Partial<Record<PermissionKey, boolean>>;

export interface PermissionDefinition {
  key: PermissionKey;
  label: string;
  description?: string;
  kind: 'module' | 'action';
  defaultRoles: UserRole[];
}

const moduleDefinition = (key: ModulePermissionKey, label: string, description?: string): PermissionDefinition => ({
  key, label, description, kind: 'module', defaultRoles: ALL_USER_ROLES,
});

const actionDefinition = (
  key: ActionPermissionKey,
  label: string,
  defaultRoles: UserRole[],
  description?: string,
): PermissionDefinition => ({ key, label, description, kind: 'action', defaultRoles });

const ADMIN: UserRole[] = ['ADMIN'];
const CLINICAL: UserRole[] = ['ADMIN', 'DENTIST'];

export const PERMISSION_DEFINITIONS: PermissionDefinition[] = [
  moduleDefinition('module.today', '今日工作台'),
  moduleDefinition('module.schedule', '排班'),
  moduleDefinition('module.appointments', '预约看板'),
  moduleDefinition('module.patients', '患者中心与患者详情'),
  moduleDefinition('module.members', '会员中心'),
  moduleDefinition('module.encounters', '就诊记录'),
  moduleDefinition('module.followUps', '随访与提醒'),
  moduleDefinition('module.imaging', '影像管理'),
  moduleDefinition('module.reports', '报告与沟通'),
  moduleDefinition('module.lab', '技加工总览'),
  moduleDefinition('module.labFactories', '加工厂档案'),
  moduleDefinition('module.labTasks', '加工任务统计'),
  moduleDefinition('module.labCosts', '加工成本分析'),
  moduleDefinition('module.labProjects', '加工项目管理'),
  moduleDefinition('module.inventory', '库房可视化总览'),
  moduleDefinition('module.inventoryStock', '库存台账'),
  moduleDefinition('module.inventoryBatches', '批次与效期'),
  moduleDefinition('module.inventoryMovements', '出入库流水'),
  moduleDefinition('module.materials', '库房材料目录'),
  moduleDefinition('module.disinfection', '消毒总览'),
  moduleDefinition('module.disinfectionRecords', '消毒记录'),
  moduleDefinition('module.disinfectionMonitoring', '监测与设备'),
  moduleDefinition('module.disinfectionPacks', '器械包追溯'),
  moduleDefinition('module.disinfectionReports', '定期报告'),
  moduleDefinition('module.analytics', '运营概览'),
  moduleDefinition('module.performance', '绩效'),
  moduleDefinition('module.finance', '财务分析'),
  moduleDefinition('module.expenses', '运营支出'),
  moduleDefinition('module.metrics', '指标与口径'),
  moduleDefinition('module.routine', '例行工作提醒'),
  moduleDefinition('module.onlineOps', '线上运营'),
  moduleDefinition('module.ai', 'AI 助手与个人偏好'),
  moduleDefinition('module.clinicSettings', '设置 · 诊所信息'),
  moduleDefinition('module.hrSettings', '设置 · 人事管理'),
  moduleDefinition('module.practiceSettings', '设置 · 诊所管理'),
  moduleDefinition('module.chargeSettings', '设置 · 收费项目'),
  moduleDefinition('module.memberSettings', '设置 · 会员管理'),
  moduleDefinition('module.recordSettings', '设置 · 病历设置'),
  moduleDefinition('module.casePresentation', '患者与就诊 · 病例展示', '只读汇总患者治疗、就诊、病历与影像；仍受患者、就诊和影像模块权限限制。'),
  moduleDefinition('module.consentSettings', '设置 · 知情同意书'),
  moduleDefinition('module.tagSettings', '设置 · 标签管理'),
  moduleDefinition('module.integrationSettings', '设置 · 模块与集成'),
  moduleDefinition('module.dataSettings', '设置 · 数据管理'),
  moduleDefinition('module.securitySettings', '设置 · 安全管理与审计'),

  actionDefinition('action.clinicManage', '修改诊所信息与诊疗阈值', ADMIN),
  actionDefinition('action.staffManage', '维护员工资料、角色和员工权限', ADMIN, '可管理其他非管理员账号；不能修改管理员账号或提升为管理员。'),
  actionDefinition('action.chargeCatalogManage', '新增和维护收费项目、价格、折扣及费用性质', ADMIN),
  actionDefinition('action.memberManage', '维护会员配置、套餐、优惠券、取消会员及积分调整', ADMIN),
  actionDefinition('action.chargeReverse', '整批收费冲正与患者退款冲正', ADMIN),
  actionDefinition('action.recordSettingsManage', '维护病历模板、字段规则、词条和知情同意书', ADMIN),
  actionDefinition('action.casePresentationExport', '导出或打印病例展示核对摘要', CLINICAL),
  actionDefinition('action.tagManage', '新增、改名、停用或删除患者标签', ADMIN),
  actionDefinition('action.familyRelationManage', '维护亲友关系称谓与反向称谓', ADMIN),
  actionDefinition('action.integrationManage', '保存第三方接口参数与密钥', ADMIN),
  actionDefinition('action.dataManage', '备份、恢复、导入、清空及迁移数据', ALL_USER_ROLES, '沿用当前本机原型：默认所有员工可执行；建议仅授权给可信管理员。'),
  actionDefinition('action.patientDelete', '从患者列表删除档案', ADMIN),
  actionDefinition('action.assetDelete', '删除影像与临床资料', ['ADMIN', 'DENTIST', 'ASSISTANT']),
  actionDefinition('action.reportSign', '审核、签署、发布和撤回报告', CLINICAL),
  actionDefinition('action.perioConfirm', '确认或退回牙周检查、作废草稿', ['ADMIN', 'DENTIST', 'QUALITY']),
  actionDefinition('action.perioVoidConfirmed', '作废已确认的牙周检查', ['ADMIN', 'QUALITY']),
  actionDefinition('action.disinfectionDeviceManage', '新增、编辑、停用消毒设备', ADMIN),
  actionDefinition('action.disinfectionRelease', '复查并放行消毒批次', ['ADMIN', 'DENTIST', 'QUALITY']),
  actionDefinition('action.disinfectionCorrectReleased', '更正已放行批次并完成异常复查', ADMIN),
  actionDefinition('action.disinfectionPackManage', '报废器械包、解除召回', ['ADMIN', 'QUALITY']),
  actionDefinition('action.labPriceManage', '上传、导入和采用加工厂价格', ADMIN),
  actionDefinition('action.taxManage', '维护财税档案、测算数据与政策依据', ADMIN),
  actionDefinition('action.aiAdmin', '配置 AI 模型、全站主题和查看管理功能', ADMIN),
  actionDefinition('action.routineManage', '维护例行工作周期模板', ADMIN),
  actionDefinition('action.materialManage', '新增、导入、编辑、停用和删除库房材料目录', ADMIN),
  actionDefinition('action.materialSync', '将材料目录同步为库房物资档案', ['ADMIN', 'RECEPTION', 'QUALITY']),
];

export const PERMISSION_DEFINITION_MAP = new Map(PERMISSION_DEFINITIONS.map((item) => [item.key, item]));
export const PERMISSION_KEYS = PERMISSION_DEFINITIONS.map((item) => item.key);
export const MODULE_PERMISSIONS = PERMISSION_DEFINITIONS.filter((item) => item.kind === 'module');
export const ACTION_PERMISSIONS = PERMISSION_DEFINITIONS.filter((item) => item.kind === 'action');

export function roleHasPermission(role: UserRole, key: PermissionKey): boolean {
  return PERMISSION_DEFINITION_MAP.get(key)?.defaultRoles.includes(role) ?? false;
}

export function hasPermission(user: Pick<User, 'role' | 'permissionOverrides'> | undefined | null, key: PermissionKey): boolean {
  if (!user) return false;
  const override = user.permissionOverrides?.[key];
  if (typeof override === 'boolean') return override;
  return roleHasPermission(user.role, key);
}

export function hasAnyPermission(user: Pick<User, 'role' | 'permissionOverrides'> | undefined | null, keys: PermissionKey[]): boolean {
  return keys.some((key) => hasPermission(user, key));
}

export function customPermissionCount(user: Pick<User, 'permissionOverrides'>): number {
  return Object.values(user.permissionOverrides ?? {}).filter((value): value is boolean => typeof value === 'boolean').length;
}

/** 清理未知键和非布尔值，避免备份或手工写入的异常数据影响权限判断。 */
export function normalizePermissionOverrides(input: unknown): PermissionOverrides | undefined {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return undefined;
  const result: PermissionOverrides = {};
  for (const key of PERMISSION_KEYS) {
    const value = (input as Record<string, unknown>)[key];
    if (typeof value === 'boolean') result[key] = value;
  }
  return Object.keys(result).length ? result : undefined;
}

interface PathPermissionRule {
  prefix: string;
  permission: PermissionKey;
}

// 按最长前缀匹配，因此 /lab/factories 不会被 /lab 的权限覆盖。
const PATH_PERMISSION_RULES: PathPermissionRule[] = [
  { prefix: '/today', permission: 'module.today' },
  { prefix: '/schedule', permission: 'module.schedule' },
  { prefix: '/appointments', permission: 'module.appointments' },
  { prefix: '/patients', permission: 'module.patients' },
  { prefix: '/perio', permission: 'module.patients' },
  { prefix: '/members', permission: 'module.members' },
  { prefix: '/encounters', permission: 'module.encounters' },
  { prefix: '/follow-ups', permission: 'module.followUps' },
  { prefix: '/assets', permission: 'module.imaging' },
  { prefix: '/reports', permission: 'module.reports' },

  { prefix: '/lab/factories', permission: 'module.labFactories' },
  { prefix: '/lab/tasks', permission: 'module.labTasks' },
  { prefix: '/lab/costs', permission: 'module.labCosts' },
  { prefix: '/lab/projects', permission: 'module.labProjects' },
  { prefix: '/lab', permission: 'module.lab' },

  { prefix: '/inventory/overview', permission: 'module.inventory' },
  { prefix: '/inventory/stock', permission: 'module.inventoryStock' },
  { prefix: '/inventory/batches', permission: 'module.inventoryBatches' },
  { prefix: '/inventory/movements', permission: 'module.inventoryMovements' },
  { prefix: '/inventory/materials', permission: 'module.materials' },
  { prefix: '/inventory', permission: 'module.inventory' },

  { prefix: '/disinfection/records', permission: 'module.disinfectionRecords' },
  { prefix: '/disinfection/monitoring', permission: 'module.disinfectionMonitoring' },
  { prefix: '/disinfection/devices', permission: 'module.disinfectionMonitoring' },
  { prefix: '/disinfection/packs', permission: 'module.disinfectionPacks' },
  { prefix: '/disinfection/reports', permission: 'module.disinfectionReports' },
  { prefix: '/disinfection', permission: 'module.disinfection' },

  { prefix: '/analytics', permission: 'module.analytics' },
  { prefix: '/performance', permission: 'module.performance' },
  { prefix: '/finance', permission: 'module.finance' },
  { prefix: '/expenses', permission: 'module.expenses' },
  { prefix: '/metrics', permission: 'module.metrics' },
  { prefix: '/routine', permission: 'module.routine' },
  { prefix: '/online-ops', permission: 'module.onlineOps' },
  { prefix: '/ai-theme', permission: 'module.ai' },

  { prefix: '/management/clinic', permission: 'module.clinicSettings' },
  { prefix: '/settings', permission: 'module.clinicSettings' },
  { prefix: '/management/hr', permission: 'module.hrSettings' },
  { prefix: '/management/practice', permission: 'module.clinicSettings' },
  { prefix: '/management/charge-items', permission: 'module.chargeSettings' },
  { prefix: '/management/members', permission: 'module.memberSettings' },
  { prefix: '/management/records', permission: 'module.recordSettings' },
  { prefix: '/management/cases', permission: 'module.casePresentation' },
  { prefix: '/management/consents', permission: 'module.consentSettings' },
  { prefix: '/management/tags', permission: 'module.tagSettings' },
  { prefix: '/management/integrations', permission: 'module.integrationSettings' },
  { prefix: '/management/imaging-ai', permission: 'module.integrationSettings' },
  { prefix: '/management/assets', permission: 'module.imaging' },
  { prefix: '/management/data', permission: 'module.dataSettings' },
  { prefix: '/data', permission: 'module.dataSettings' },
  { prefix: '/management/security', permission: 'module.securitySettings' },
  { prefix: '/audit', permission: 'module.securitySettings' },
];

export function permissionForPath(pathname: string): PermissionKey | null {
  let match: PathPermissionRule | undefined;
  for (const rule of PATH_PERMISSION_RULES) {
    if (pathname !== rule.prefix && !pathname.startsWith(`${rule.prefix}/`)) continue;
    if (!match || rule.prefix.length > match.prefix.length) match = rule;
  }
  return match?.permission ?? null;
}

export const LANDING_PERMISSION_PATHS: Array<{ path: string; permission: PermissionKey }> = [
  { path: '/today', permission: 'module.today' },
  { path: '/schedule', permission: 'module.schedule' },
  { path: '/appointments', permission: 'module.appointments' },
  { path: '/patients', permission: 'module.patients' },
  { path: '/encounters', permission: 'module.encounters' },
  { path: '/follow-ups', permission: 'module.followUps' },
  { path: '/members', permission: 'module.members' },
  { path: '/assets', permission: 'module.imaging' },
  { path: '/reports', permission: 'module.reports' },
  { path: '/lab', permission: 'module.lab' },
  { path: '/lab/factories', permission: 'module.labFactories' },
  { path: '/lab/tasks', permission: 'module.labTasks' },
  { path: '/lab/costs', permission: 'module.labCosts' },
  { path: '/lab/projects', permission: 'module.labProjects' },
  { path: '/inventory', permission: 'module.inventory' },
  { path: '/inventory/stock', permission: 'module.inventoryStock' },
  { path: '/inventory/batches', permission: 'module.inventoryBatches' },
  { path: '/inventory/movements', permission: 'module.inventoryMovements' },
  { path: '/inventory/materials', permission: 'module.materials' },
  { path: '/disinfection', permission: 'module.disinfection' },
  { path: '/disinfection/records', permission: 'module.disinfectionRecords' },
  { path: '/disinfection/monitoring', permission: 'module.disinfectionMonitoring' },
  { path: '/disinfection/packs', permission: 'module.disinfectionPacks' },
  { path: '/disinfection/reports', permission: 'module.disinfectionReports' },
  { path: '/analytics', permission: 'module.analytics' },
  { path: '/performance', permission: 'module.performance' },
  { path: '/finance', permission: 'module.finance' },
  { path: '/expenses', permission: 'module.expenses' },
  { path: '/metrics', permission: 'module.metrics' },
  { path: '/routine', permission: 'module.routine' },
  { path: '/online-ops', permission: 'module.onlineOps' },
  { path: '/ai-theme', permission: 'module.ai' },
  { path: '/management/clinic', permission: 'module.clinicSettings' },
  { path: '/management/hr', permission: 'module.hrSettings' },
  { path: '/management/charge-items', permission: 'module.chargeSettings' },
  { path: '/management/members', permission: 'module.memberSettings' },
  { path: '/management/records', permission: 'module.recordSettings' },
  { path: '/management/cases', permission: 'module.casePresentation' },
  { path: '/management/consents', permission: 'module.consentSettings' },
  { path: '/management/tags', permission: 'module.tagSettings' },
  { path: '/management/integrations', permission: 'module.integrationSettings' },
  { path: '/management/data', permission: 'module.dataSettings' },
  { path: '/management/security', permission: 'module.securitySettings' },
];

export function firstAccessiblePath(user: Pick<User, 'role' | 'permissionOverrides'> | undefined | null): string | null {
  return LANDING_PERMISSION_PATHS.find((item) => hasPermission(user, item.permission))?.path ?? null;
}
