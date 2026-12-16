import React, { useEffect, useMemo, useRef, useState } from 'react';
import { RotateCcw, Search, ShieldCheck } from 'lucide-react';
import {
  ACTION_PERMISSIONS, MODULE_PERMISSIONS, roleHasPermission,
  type PermissionDefinition, type PermissionKey, type PermissionOverrides,
} from '@/domain/permissions';
import type { UserRole } from '@/domain/types';
import { ROLE_LABELS } from '@/domain/labels';
import { Button } from '@/components/ui';

interface PermissionGroup {
  title: string;
  keys: PermissionKey[];
}

const MODULE_GROUPS: PermissionGroup[] = [
  {
    title: '患者与日常',
    keys: ['module.today', 'module.schedule', 'module.appointments', 'module.patients', 'module.members', 'module.encounters', 'module.followUps', 'module.imaging', 'module.reports'],
  },
  {
    title: '技加工',
    keys: ['module.lab', 'module.labFactories', 'module.labTasks', 'module.labCosts', 'module.labProjects'],
  },
  {
    title: '库房',
    keys: ['module.inventory', 'module.inventoryStock', 'module.inventoryBatches', 'module.inventoryMovements', 'module.materials'],
  },
  {
    title: '消毒供应',
    keys: ['module.disinfection', 'module.disinfectionRecords', 'module.disinfectionMonitoring', 'module.disinfectionPacks', 'module.disinfectionReports'],
  },
  {
    title: '运营与 AI',
    keys: ['module.analytics', 'module.performance', 'module.finance', 'module.expenses', 'module.metrics', 'module.routine', 'module.onlineOps', 'module.ai'],
  },
  {
    title: '设置',
    keys: ['module.clinicSettings', 'module.hrSettings', 'module.practiceSettings', 'module.chargeSettings', 'module.memberSettings', 'module.recordSettings', 'module.consentSettings', 'module.tagSettings', 'module.integrationSettings', 'module.dataSettings', 'module.securitySettings'],
  },
];

const ACTION_GROUPS: PermissionGroup[] = [
  {
    title: '收费、会员与财税',
    keys: ['action.chargeCatalogManage', 'action.memberManage', 'action.chargeReverse', 'action.taxManage'],
  },
  {
    title: '患者与医疗文书',
    keys: ['action.patientDelete', 'action.assetDelete', 'action.reportSign', 'action.perioConfirm', 'action.perioVoidConfirmed', 'action.recordSettingsManage', 'action.tagManage'],
  },
  {
    title: '库房、消毒与加工',
    keys: ['action.materialManage', 'action.materialSync', 'action.disinfectionDeviceManage', 'action.disinfectionRelease', 'action.disinfectionCorrectReleased', 'action.disinfectionPackManage', 'action.labPriceManage'],
  },
  {
    title: '系统、数据与 AI',
    keys: ['action.clinicManage', 'action.staffManage', 'action.integrationManage', 'action.dataManage', 'action.aiAdmin', 'action.routineManage'],
  },
];

function effectiveAllowed(definition: PermissionDefinition, role: UserRole, value: PermissionOverrides): boolean {
  return value[definition.key] ?? roleHasPermission(role, definition.key);
}

function GroupCheckbox({ checked, indeterminate, label, disabled, onChange }: {
  checked: boolean;
  indeterminate: boolean;
  label: string;
  disabled: boolean;
  onChange: () => void;
}) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (ref.current) ref.current.indeterminate = indeterminate;
  }, [indeterminate]);
  return <input ref={ref} type="checkbox" checked={checked} disabled={disabled} aria-label={label} onChange={onChange} />;
}

function PermissionColumn({
  group, definitions, role, value, disabled, onSetAllowed, onResetGroup,
}: {
  group: PermissionGroup;
  definitions: PermissionDefinition[];
  role: UserRole;
  value: PermissionOverrides;
  disabled: boolean;
  onSetAllowed: (items: PermissionDefinition[], allowed: boolean) => void;
  onResetGroup: (items: PermissionDefinition[]) => void;
}) {
  const allowedCount = definitions.filter((item) => effectiveAllowed(item, role, value)).length;
  const allAllowed = allowedCount === definitions.length;
  const someAllowed = allowedCount > 0 && !allAllowed;
  const customCount = definitions.filter((item) => value[item.key] !== undefined).length;

  return <section className="staff-permission-column">
    <header className="staff-permission-column-head">
      <div className="staff-permission-column-title">
        <GroupCheckbox
          checked={allAllowed}
          indeterminate={someAllowed}
          label={`${group.title}全部允许`}
          disabled={disabled}
          onChange={() => onSetAllowed(definitions, !allAllowed)}
        />
        <strong>{group.title}</strong>
        <span>{allowedCount}/{definitions.length}</span>
      </div>
      {customCount > 0 && <button
        type="button"
        className="staff-permission-group-reset"
        title={`恢复“${group.title}”的角色默认`}
        aria-label={`恢复${group.title}角色默认`}
        disabled={disabled}
        onClick={() => onResetGroup(definitions)}
      ><RotateCcw size={12} /></button>}
    </header>
    <div className="staff-permission-column-list">
      {definitions.map((definition) => {
        const roleAllowed = roleHasPermission(role, definition.key);
        const allowed = effectiveAllowed(definition, role, value);
        const custom = value[definition.key] !== undefined;
        return <div
          key={definition.key}
          className={`staff-permission-check-row${custom ? ` is-custom ${allowed ? 'is-allow' : 'is-deny'}` : ''}`}
          title={`${definition.description ? `${definition.description}\n` : ''}角色默认：${roleAllowed ? '允许' : '禁止'}${custom ? '；当前为员工单独设置' : '；当前跟随角色'}`}
        >
          <label>
            <input
              type="checkbox"
              checked={allowed}
              disabled={disabled}
              aria-label={`${definition.label}权限`}
              onChange={(event) => onSetAllowed([definition], event.target.checked)}
            />
            <span>{definition.label}</span>
            {custom && <em>单独</em>}
          </label>
          {custom && <button
            type="button"
            className="staff-permission-item-reset"
            title="恢复这一项的角色默认"
            aria-label={`恢复${definition.label}角色默认`}
            disabled={disabled}
            onClick={() => onResetGroup([definition])}
          ><RotateCcw size={11} /></button>}
        </div>;
      })}
    </div>
  </section>;
}

export function StaffPermissionsEditor({
  role, value, onChange, disabled = false, initialTab = 'modules',
}: {
  role: UserRole;
  value: PermissionOverrides;
  onChange: (next: PermissionOverrides) => void;
  disabled?: boolean;
  initialTab?: 'modules' | 'actions';
}) {
  const [tab, setTab] = useState<'modules' | 'actions'>(initialTab);
  const [keyword, setKeyword] = useState('');
  const [customOnly, setCustomOnly] = useState(false);
  const customCount = Object.values(value).filter((item) => typeof item === 'boolean').length;
  const normalizedKeyword = keyword.trim().toLowerCase();

  const matches = (item: PermissionDefinition) => {
    if (customOnly && value[item.key] === undefined) return false;
    if (!normalizedKeyword) return true;
    return `${item.label} ${item.description ?? ''}`.toLowerCase().includes(normalizedKeyword);
  };

  const buildGroups = (groups: PermissionGroup[], allDefinitions: PermissionDefinition[]) => groups.map((group) => ({
    ...group,
    items: group.keys
      .map((key) => allDefinitions.find((item) => item.key === key))
      .filter((item): item is PermissionDefinition => !!item && matches(item)),
  })).filter((group) => group.items.length);

  const moduleGroups = useMemo(() => buildGroups(MODULE_GROUPS, MODULE_PERMISSIONS), [value, customOnly, normalizedKeyword]);
  const actionGroups = useMemo(() => buildGroups(ACTION_GROUPS, ACTION_PERMISSIONS), [value, customOnly, normalizedKeyword]);
  const visibleGroups = tab === 'modules' ? moduleGroups : actionGroups;
  const visibleCount = visibleGroups.reduce((sum, group) => sum + group.items.length, 0);

  const setAllowed = (items: PermissionDefinition[], allowed: boolean) => {
    if (disabled) return;
    const next = { ...value };
    for (const item of items) {
      if (allowed === roleHasPermission(role, item.key)) delete next[item.key];
      else next[item.key] = allowed;
    }
    onChange(next);
  };

  const resetItems = (items: PermissionDefinition[]) => {
    if (disabled) return;
    const next = { ...value };
    for (const item of items) delete next[item.key];
    onChange(next);
  };

  return <section className="staff-permissions">
    <div className="staff-permissions-head">
      <div>
        <strong><ShieldCheck size={15} />员工权限</strong>
        <span>{ROLE_LABELS[role]} · 已单独设置 <b>{customCount}</b> 项</span>
      </div>
      <Button size="sm" variant="ghost" icon={<RotateCcw size={13} />} disabled={disabled || !customCount} onClick={() => onChange({})}>全部恢复角色默认</Button>
    </div>
    <div className="staff-permissions-tabs">
      <button type="button" className={tab === 'modules' ? 'active' : ''} onClick={() => setTab('modules')}>功能模块</button>
      <button type="button" className={tab === 'actions' ? 'active' : ''} onClick={() => setTab('actions')}>敏感操作</button>
      <label className="staff-permission-search"><Search size={13} /><input value={keyword} onChange={(event) => setKeyword(event.target.value)} placeholder="搜索权限" aria-label="搜索权限" /></label>
      <label className="checkbox-line"><input type="checkbox" checked={customOnly} onChange={(event) => setCustomOnly(event.target.checked)} />只看单独设置</label>
    </div>
    <div className="staff-permission-guide">
      <span>勾选表示允许，取消表示禁止；列首复选框可整栏选择。</span>
      <span><i className="staff-permission-legend-dot" />“单独”表示已覆盖角色默认，点右侧 <RotateCcw size={10} /> 可恢复。</span>
    </div>
    {disabled && <div className="cell-secondary staff-permission-readonly">仅查看。只有门诊管理员可以修改员工权限。</div>}
    <div className={`staff-permission-columns${tab === 'actions' ? ' is-actions' : ''}`}>
      {visibleGroups.map((group) => <PermissionColumn
        key={group.title}
        group={group}
        definitions={group.items}
        role={role}
        value={value}
        disabled={disabled}
        onSetAllowed={setAllowed}
        onResetGroup={resetItems}
      />)}
      {!visibleCount && <div className="staff-permissions-empty">没有符合筛选条件的权限项。</div>}
    </div>
  </section>;
}
