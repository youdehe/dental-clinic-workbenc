import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import {
  Activity, BarChart3, Boxes, Building2, CalendarCheck2, CalendarClock, CalendarDays, CalendarRange, ClipboardCheck,
  ClipboardList, Database, Factory, FileCheck2, FileText, FolderOpen, Images, Layers, LayoutDashboard, ListChecks, Package, PackageCheck, ReceiptText,
  Search, Settings, ShieldCheck, Stethoscope, UserCog, UsersRound, Tag, Trophy, ArrowUpRight, ChevronDown, ChevronRight, ChartNoAxesCombined, ListTodo,
  WalletCards, Warehouse, Bell, CircleHelp, UserPlus, Minus, Plus, Smartphone, RefreshCw, AlertTriangle, CreditCard, Blocks, Sparkles, Globe2, Thermometer,
  PhoneCall, CheckCheck,
} from 'lucide-react';
import { useLiveQuery } from 'dexie-react-hooks';
import { CLINIC_ID, db } from '@/data/db';
import { buildLabProgressNotices, filterUnreadLabNotices, formatFactoryPhone, labOrderTargetPath, nextReadStateAfterOpening, type LabNoticeReadState, type LabProgressNotice } from '@/services/labNotificationService';
import { ROLE_LABELS, GENDER_LABELS } from '@/domain/labels';
import { permissionForPath } from '@/domain/permissions';
import { useSession } from '@/services/session';
import { DEFAULT_EXPIRY_WARN_DAYS, daysToExpiry } from '@/services/inventoryService';
import { routineTaskState } from '@/services/routineService';
import { todayLocal } from '@/services/id';
import { Button, useToast } from '@/components/ui';
import { QuickRegistrationModal } from '@/components/QuickRegistrationModal';
import type { Patient } from '@/domain/types';
import { PatientFormModal } from '@/components/PatientFormModal';
import { AiAssistant } from '@/components/AiAssistant';
import { importClinicalAsset } from '@/services/assetService';
import { WechatImagePicker } from '@/components/WechatImagePicker';
import { closeWechatPicker, getWechatPickerHandler, isWechatPickerOpen, openWechatPicker, subscribeWechatPicker } from '@/services/wechatPickerBus';

const UI_SCALE_MIN = 80;
const UI_SCALE_MAX = 120;
const UI_SCALE_STEP = 10;
const UI_SCALE_DEFAULT = 100;
const UI_SCALE_STORAGE_KEY = 'clinic.uiScale';

// 桌面版（Electron）通过 preload 注入的桥接能力：重新构建源码并刷新界面。
interface DesktopBridge {
  info: () => Promise<{ version: string; canSync: boolean; sourceDir: string; buildId?: string; syncLogFile?: string }>;
  sync: () => Promise<{ ok: boolean; message: string; buildId?: string; changed?: boolean; logFile?: string }>;
  reload: () => Promise<void>;
}

const PENDING_RELOAD_KEY = 'clinic.pendingBuildId';

function clampUiScale(scale: number) {
  const rounded = Math.round(scale / UI_SCALE_STEP) * UI_SCALE_STEP;
  return Math.min(UI_SCALE_MAX, Math.max(UI_SCALE_MIN, rounded));
}

interface NavItem {
  label: string;
  path: string;
  countKey?: string;
  aliases?: string[];
  /** 三级导航；仅在所属分组展开时显示。 */
  children?: NavItem[];
}

interface NavGroup {
  id: string;
  label: string;
  shortLabel: string;
  icon: React.ReactNode;
  basePath: string;
  aliases?: string[];
  items: NavItem[];
  /** 运营模块的三级菜单分组；其他模块保持原有扁平结构。 */
  sections?: Array<{ id: string; label: string; icon: React.ReactNode; items: NavItem[] }>;
}

const GROUPS: NavGroup[] = [
  { id: 'dashboard', label: '今日工作台', shortLabel: '工作台', icon: <LayoutDashboard size={20} />, basePath: '/today', items: [{ label: '今日概览', path: '/today' }] },
  {
    id: 'appointments', label: '预约看板', shortLabel: '预约看板', icon: <CalendarRange size={20} />, basePath: '/appointments',
    items: [{ label: '预约看板', path: '/appointments' }],
  },
  {
    id: 'patients', label: '患者', shortLabel: '患者', icon: <UsersRound size={20} />, basePath: '/patients',
    aliases: ['/perio'],
    items: [{ label: '患者中心', path: '/patients', aliases: ['/perio'] }],
  },
  {
    id: 'lab', label: '技加工', shortLabel: '技加工', icon: <Factory size={20} />, basePath: '/lab',
    items: [
      { label: '技加工总览', path: '/lab' },
      { label: '加工厂档案', path: '/lab/factories' },
      { label: '加工任务统计', path: '/lab/tasks' },
      { label: '项目与成本', path: '/lab/resources', aliases: ['/lab/costs', '/lab/projects'] },
      { label: '月度核对', path: '/lab/reconciliation' },
    ],
  },
  {
    id: 'inventory', label: '库房', shortLabel: '库房', icon: <Warehouse size={20} />, basePath: '/inventory',
    items: [
      { label: '可视化总览', path: '/inventory/overview' },
      { label: '库存台账', path: '/inventory/stock' },
      { label: '批次与效期', path: '/inventory/batches' },
      { label: '出入库流水', path: '/inventory/movements' },
      { label: '库房材料', path: '/inventory/materials' },
    ],
  },
  {
    id: 'disinfection', label: '消毒供应', shortLabel: '消毒', icon: <ShieldCheck size={20} />, basePath: '/disinfection',
    items: [
      { label: '消毒总览', path: '/disinfection' },
      { label: '消毒记录', path: '/disinfection/records' },
      { label: '监测与设备', path: '/disinfection/monitoring' },
      { label: '器械包追溯', path: '/disinfection/packs' },
      { label: '定期报告', path: '/disinfection/reports' },
    ],
  },
  {
    id: 'analysis', label: '运营', shortLabel: '运营', icon: <BarChart3 size={20} />, basePath: '/analytics',
    aliases: ['/metrics', '/finance', '/expenses', '/performance', '/online-ops', '/online-ops/douyin', '/online-ops/meituan', '/online-ops/amap', '/routine'],
    items: [],
    sections: [
      {
        id: 'analysis-data', label: '经营数据运营', icon: <ChartNoAxesCombined size={15} />,
        items: [
          { label: '运营概览', path: '/analytics' },
          { label: '绩效', path: '/performance' },
          {
            label: '财务分析', path: '/finance/overview', aliases: ['/finance'],
            children: [
              { label: '财务总览', path: '/finance/overview', aliases: ['/finance?view=overview'] },
              { label: '现金流量表', path: '/finance/cashflow' },
              { label: '资产负债分析', path: '/finance/balance' },
              { label: '财税分析', path: '/finance/tax' },
              { label: '收支流水', path: '/finance/ledger' },
            ],
          },
          { label: '运营支出', path: '/expenses' },
          { label: '指标与口径', path: '/metrics' },
        ],
      },
      {
        id: 'analysis-work', label: '经营事情', icon: <ListTodo size={15} />,
        items: [
          { label: '例行工作提醒', path: '/routine' },
          { label: '线上运营', path: '/online-ops', aliases: ['/online-ops/douyin', '/online-ops/meituan', '/online-ops/amap'] },
        ],
      },
    ],
  },
  {
    id: 'ai-theme', label: 'AI 助手', shortLabel: 'AI 助手', icon: <Sparkles size={20} />, basePath: '/ai-theme',
    items: [],
  },
  {
    id: 'management', label: '设置', shortLabel: '设置', icon: <Settings size={20} />, basePath: '/management/clinic',
    aliases: ['/management', '/management/hr', '/management/practice', '/management/records', '/management/tags', '/management/consents', '/management/integrations', '/management/imaging-ai', '/management/data', '/management/assets', '/management/security', '/management/charge-items', '/management/members', '/members', '/encounters', '/follow-ups', '/assets', '/reports', '/data', '/audit', '/settings'],
    items: [],
    sections: [
      {
        id: 'management-patient', label: '患者与就诊', icon: <UsersRound size={15} />,
        items: [
          { label: '会员中心', path: '/members' },
          { label: '就诊记录', path: '/encounters' },
          { label: '随访与提醒', path: '/follow-ups' },
          { label: '影像管理', path: '/assets', aliases: ['/management/assets'] },
          { label: '报告与沟通', path: '/reports' },
          { label: '病例展示', path: '/management/cases' },
        ],
      },
      {
        id: 'management-system', label: '系统设置', icon: <Settings size={15} />,
        items: [
      { label: '诊所信息', path: '/management/clinic', aliases: ['/settings', '/management/practice'] },
      { label: '人事管理', path: '/management/hr' },
      { label: '收费项目', path: '/management/charge-items' },
      { label: '会员管理', path: '/management/members' },
      { label: '病历设置', path: '/management/records' },
      { label: '影像 AI 分析', path: '/management/imaging-ai' },
      { label: '知情同意书', path: '/management/consents' },
      { label: '标签管理', path: '/management/tags' },
      { label: '模块与集成', path: '/management/integrations' },
      { label: '数据管理', path: '/management/data', aliases: ['/data'] },
          { label: '安全管理', path: '/management/security', aliases: ['/audit'] },
        ],
      },
    ],
  },
];

const PRIMARY_NAV: Array<{ id: string; label: string; icon: React.ReactNode; path?: string; match: string[]; badge?: string; adminOnly?: boolean }> = [
  { id: 'today', label: '工作台', icon: <LayoutDashboard size={18} />, path: '/today', match: ['/today'] },
  { id: 'schedule', label: '排班', icon: <CalendarClock size={18} />, path: '/schedule', match: ['/schedule'] },
  { id: 'appointments', label: '预约', icon: <CalendarRange size={18} />, path: '/appointments', match: ['/appointments'] },
  { id: 'patients', label: '患者', icon: <UsersRound size={18} />, path: '/patients', match: ['/patients', '/perio'] },
  { id: 'inventory', label: '库房', icon: <Package size={18} />, path: '/inventory', match: ['/inventory'], badge: 'inventory' },
  { id: 'disinfection', label: '消毒', icon: <ShieldCheck size={18} />, path: '/disinfection', match: ['/disinfection'] },
  { id: 'analytics', label: '运营', icon: <BarChart3 size={18} />, path: '/analytics', match: ['/analytics', '/metrics', '/finance', '/expenses', '/performance', '/online-ops', '/routine'] },
  { id: 'lab', label: '技加工', icon: <Factory size={18} />, path: '/lab', match: ['/lab'], badge: 'lab' },
  { id: 'ai-theme', label: 'AI 助手', icon: <Sparkles size={18} />, path: '/ai-theme', match: ['/ai-theme'] },
  { id: 'management', label: '设置', icon: <Settings size={18} />, path: '/management/clinic', match: ['/management', '/settings', '/data', '/audit'] },
];

const ITEM_ICONS: Record<string, React.ReactNode> = {
  '/patients': <UsersRound size={15} />,
  '/members': <CreditCard size={15} />,
  '/appointments': <CalendarRange size={15} />,
  '/encounters': <CalendarDays size={15} />,
  '/follow-ups': <CalendarDays size={15} />,
  '/assets': <Images size={15} />,
  '/management/assets': <Images size={15} />,
  '/management/imaging-ai': <Sparkles size={15} />,
  '/reports': <FileText size={15} />,
  '/inventory/overview': <LayoutDashboard size={15} />,
  '/inventory/stock': <Boxes size={15} />,
  '/inventory/batches': <Layers size={15} />,
  '/inventory/movements': <ClipboardCheck size={15} />,
  '/lab': <Factory size={15} />,
  '/lab/factories': <Building2 size={15} />,
  '/lab/tasks': <ListChecks size={15} />,
  '/lab/resources': <Boxes size={15} />,
  '/lab/reconciliation': <ClipboardCheck size={15} />,
  '/finance': <ReceiptText size={15} />,
  '/finance/overview': <ReceiptText size={15} />,
  '/expenses': <ArrowUpRight size={15} />,
  '/performance': <Trophy size={15} />,
  '/online-ops': <Globe2 size={15} />,
  '/routine': <ListTodo size={15} />,
  '/analytics': <WalletCards size={15} />,
  '/metrics': <BarChart3 size={15} />,
  '/data': <Database size={15} />,
  '/audit': <ClipboardList size={15} />,
  '/settings': <Settings size={15} />,
  '/management/clinic': <Building2 size={15} />,
  '/management/hr': <UserCog size={15} />,
  '/management/practice': <Settings size={15} />,
  '/management/charge-items': <ReceiptText size={15} />,
  '/management/members': <CreditCard size={15} />,
  '/inventory/materials': <Boxes size={15} />,
  '/disinfection': <ShieldCheck size={15} />,
  '/disinfection/records': <ClipboardCheck size={15} />,
  '/disinfection/monitoring': <Thermometer size={15} />,
  '/disinfection/packs': <PackageCheck size={15} />,
  '/disinfection/reports': <FileCheck2 size={15} />,
  '/management/records': <FileText size={15} />,
  '/management/cases': <Stethoscope size={15} />,
  '/management/consents': <FileCheck2 size={15} />,
  '/management/tags': <Tag size={15} />,
  '/management/integrations': <Blocks size={15} />,
  '/ai-theme': <Sparkles size={15} />,
  '/management/data': <Database size={15} />,
  '/management/security': <ShieldCheck size={15} />,
};

export function AppShell({ children }: { children: React.ReactNode }) {
  const navigate = useNavigate();
  const location = useLocation();
  const { currentUser, users, setCurrentUserId, can } = useSession();
  const { toast } = useToast();
  const desktopApi = (window as unknown as { clinicDesktop?: DesktopBridge }).clinicDesktop;
  const [syncing, setSyncing] = useState(false);
  const [syncDetail, setSyncDetail] = useState('');
  const syncLockRef = useRef(false);
  const [search, setSearch] = useState('');
  const [searchFocused, setSearchFocused] = useState(false);
  const searchWrapRef = useRef<HTMLFormElement>(null);
  const alertsRef = useRef<HTMLDivElement>(null);
  const [alertsOpen, setAlertsOpen] = useState(false);
  const [wechatPickerOpen, setWechatPickerOpen] = useState(false);
  // 微信选择器由全局单例驱动：病历、影像上传等入口共用同一个内嵌页面，不必重复扫码。
  useEffect(() => subscribeWechatPicker(() => setWechatPickerOpen(isWechatPickerOpen())), []);
  const [patientFormOpen, setPatientFormOpen] = useState(false);
  const [registerPatient, setRegisterPatient] = useState<Patient | null>(null);
  const [uiScale, setUiScale] = useState(() => {
    const stored = Number(localStorage.getItem(UI_SCALE_STORAGE_KEY));
    return Number.isFinite(stored) && stored ? clampUiScale(stored) : UI_SCALE_DEFAULT;
  });
  const pendingReports = useLiveQuery(() => db.reports.filter((r) => r.status === 'IN_REVIEW').count(), [], 0);
  const pendingAssets = useLiveQuery(() => db.assets.filter((a) => a.status === 'NEEDS_MATCH' && !a.deletedAt).count(), [], 0);
  const dueFollowUps = useLiveQuery(() => db.followUps.filter((f) => ['PENDING', 'OVERDUE'].includes(f.status)).count(), [], 0);
  const financeTransactionCount = useLiveQuery(() => db.financeTransactions.count(), [], 0);
  const routineTasksForAlerts = useLiveQuery(() => db.routineTasks.toArray(), [], []);
  const routineToday = todayLocal();
  const routineOverdueCount = routineTasksForAlerts.filter((task) => routineTaskState(task, routineToday) === 'OVERDUE').length;
  const routineDueCount = routineTasksForAlerts.filter((task) => ['OVERDUE', 'DUE_SOON'].includes(routineTaskState(task, routineToday))).length;
  const lowStockCount = useLiveQuery(() => db.inventoryItems.filter((item) => item.active && item.stock <= item.lowStockThreshold).count(), [], 0);
  const inventoryItems = useLiveQuery(() => db.inventoryItems.filter((item) => item.active && !item.deletedAt).toArray(), [], []);
  const inventoryBatches = useLiveQuery(() => db.inventoryBatches.filter((batch) => batch.status === 'ACTIVE' && batch.quantity > 0).toArray(), [], []);
  const inventoryMovementCount = useLiveQuery(() => db.inventoryMovements.count(), [], 0);
  // 库存预警与效期预警统一在顶栏铃铛中提示。
  const inventoryExpiry = useMemo(() => {
    const itemById = new Map((inventoryItems ?? []).map((item) => [item.id, item]));
    let nearExpiry = 0;
    let expired = 0;
    (inventoryBatches ?? []).forEach((batch) => {
      const item = itemById.get(batch.itemId);
      const days = daysToExpiry(batch.expiryDate);
      if (days === undefined) return;
      if (days < 0) { expired += 1; return; }
      const warnDays = item?.expiryWarnDays && item.expiryWarnDays > 0 ? item.expiryWarnDays : DEFAULT_EXPIRY_WARN_DAYS;
      if (days <= warnDays) nearExpiry += 1;
    });
    return { nearExpiry, expired };
  }, [inventoryItems, inventoryBatches]);
  const inventoryAlertCount = lowStockCount + inventoryExpiry.nearExpiry + inventoryExpiry.expired;
  const activeLabOrders = useLiveQuery(() => db.labOrders.filter((order) => ['DRAFT', 'SENT', 'IN_PRODUCTION', 'READY_FOR_TRY_IN'].includes(order.status)).count(), [], 0);
  const labOrdersForAlerts = useLiveQuery(() => db.labOrders.toArray(), [], []) ?? [];
  const labFactoriesForAlerts = useLiveQuery(() => db.labFactories.toArray(), [], []) ?? [];
  const patientsForAlerts = useLiveQuery(() => db.patients.toArray(), [], []) ?? [];
  const [labReadState, setLabReadState] = useState<LabNoticeReadState>({});
  const [noticeToday, setNoticeToday] = useState(todayLocal());
  const labReadStorageKey = `clinic.labNoticeRead.${currentUser?.id ?? 'anonymous'}`;
  const labNotices = useMemo(
    () => buildLabProgressNotices(labOrdersForAlerts, labFactoriesForAlerts, patientsForAlerts, noticeToday),
    [labOrdersForAlerts, labFactoriesForAlerts, patientsForAlerts, noticeToday],
  );
  const unreadLabNotices = useMemo(() => filterUnreadLabNotices(labNotices, labReadState, noticeToday), [labNotices, labReadState, noticeToday]);
  const unreadLabNoticeCount = unreadLabNotices.length;
  const otherAlertCount = dueFollowUps + inventoryAlertCount + routineDueCount;
  const totalAlertCount = otherAlertCount + unreadLabNoticeCount;

  useEffect(() => {
    const refreshNoticeDay = () => setNoticeToday(todayLocal());
    const timer = window.setInterval(refreshNoticeDay, 60_000);
    window.addEventListener('focus', refreshNoticeDay);
    document.addEventListener('visibilitychange', refreshNoticeDay);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', refreshNoticeDay);
      document.removeEventListener('visibilitychange', refreshNoticeDay);
    };
  }, []);

  useEffect(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(labReadStorageKey) ?? '{}') as LabNoticeReadState;
      setLabReadState(saved && typeof saved === 'object' ? saved : {});
    } catch { setLabReadState({}); }
  }, [labReadStorageKey]);

  const persistLabReadState = (next: LabNoticeReadState) => {
    setLabReadState(next);
    try { localStorage.setItem(labReadStorageKey, JSON.stringify(next)); } catch { /* 存储不可用时仅保留本次会话 */ }
  };

  const markAllLabNoticesRead = () => {
    persistLabReadState(nextReadStateAfterOpening(labNotices, labReadState, noticeToday));
  };

  const openLabNotice = (notice: LabProgressNotice) => {
    persistLabReadState(nextReadStateAfterOpening([notice], labReadState, noticeToday));
    setAlertsOpen(false);
    navigate(labOrderTargetPath(notice.orderId));
  };

  const clinic = useLiveQuery(() => db.clinics.get(CLINIC_ID), []);
  const pathMatches = (prefix: string) => location.pathname === prefix || location.pathname.startsWith(`${prefix}/`);
  const activeGroup = GROUPS.find((group) => [group.basePath, ...(group.aliases ?? [])].some(pathMatches)) ?? GROUPS[0];
  const canAccessPath = (path: string) => {
    const permission = permissionForPath(path);
    return !permission || can(permission);
  };
  const firstAccessiblePathForGroup = (group: NavGroup): string | null => [
    group.basePath,
    ...group.items.flatMap((item) => [item.path, ...(item.children?.map((child) => child.path) ?? [])]),
    ...(group.sections ?? []).flatMap((section) => section.items.flatMap((item) => [item.path, ...(item.children?.map((child) => child.path) ?? [])])),
  ].find((path) => canAccessPath(path)) ?? null;
  const canAccessNavGroup = (group: NavGroup) => !!firstAccessiblePathForGroup(group);
  const canViewPatients = can('module.patients');
  const isToday = pathMatches('/today');
  const isPatientList = location.pathname === '/patients';
  const isPatientProfile = /^\/patients\/[^/]+/.test(location.pathname);
  const activePrimary = activeGroup.id === 'management'
    ? 'management'
    : PRIMARY_NAV.find((item) => item.match.some(pathMatches))?.id ?? 'today';
  const subnavItems = (activeGroup.sections?.flatMap((section) => section.items) ?? activeGroup.items).filter((item) => canAccessPath(item.path));
  const accessibleSubnavPaths = subnavItems.flatMap((item) => [item.path, ...(item.aliases ?? []), ...(item.children?.flatMap((child) => [child.path, ...(child.aliases ?? [])]) ?? [])]);
  const hasExactMenuMatch = accessibleSubnavPaths.includes(location.pathname);
  const hasVerticalSubnav = ['analysis', 'management', 'lab', 'inventory', 'disinfection'].includes(activeGroup.id) && subnavItems.length > 1;
  const [expandedSections, setExpandedSections] = useState<Record<string, boolean>>(() => {
    try {
      const saved = JSON.parse(localStorage.getItem('clinic.analysisNavSections') ?? '{}') as Record<string, boolean>;
      return { 'analysis-data': true, 'analysis-work': true, ...saved };
    } catch { return { 'analysis-data': true, 'analysis-work': true }; }
  });
  const [collapsedNavParents, setCollapsedNavParents] = useState<Record<string, boolean>>(() => {
    try {
      return JSON.parse(localStorage.getItem('clinic.analysisNavParents') ?? '{}') as Record<string, boolean>;
    } catch { return {}; }
  });
  const toggleNavSection = (id: string) => {
    setExpandedSections((previous) => {
      const next = { ...previous, [id]: previous[id] === false };
      try { localStorage.setItem('clinic.analysisNavSections', JSON.stringify(next)); } catch { /* 存储不可用时仅保留本次会话 */ }
      return next;
    });
  };
  const toggleNavParent = (path: string) => {
    setCollapsedNavParents((previous) => {
      const next = { ...previous, [path]: !previous[path] };
      try { localStorage.setItem('clinic.analysisNavParents', JSON.stringify(next)); } catch { /* 存储不可用时仅保留本次会话 */ }
      return next;
    });
  };

  useEffect(() => {
    if (!activeGroup.sections) return;
    const activeSection = activeGroup.sections.find((section) => section.items.some((item) => {
      const paths = [item.path, ...(item.aliases ?? []), ...(item.children?.flatMap((child) => [child.path, ...(child.aliases ?? [])]) ?? [])];
      return paths.includes(location.pathname) || paths.some((path) => !path.includes('?') && pathMatches(path));
    }));
    if (activeSection) {
      setExpandedSections((previous) => previous[activeSection.id] === false
        ? { ...previous, [activeSection.id]: true }
        : previous);
    }
  }, [location.pathname, activeGroup]);

  useEffect(() => {
    if (!location.pathname.startsWith('/finance')) return;
    setCollapsedNavParents((previous) => {
      if (!previous['/finance/overview']) return previous;
      const next = { ...previous, '/finance/overview': false };
      try { localStorage.setItem('clinic.analysisNavParents', JSON.stringify(next)); } catch { /* 仅本次会话展开 */ }
      return next;
    });
  }, [location.pathname]);

  useEffect(() => {
    setSearch('');
    setSearchFocused(false);
    setAlertsOpen(false);
  }, [location.pathname]);

  // 搜索框下拉：按姓名 / 病历号 / 手机号实时匹配在册患者。
  const searchKeyword = search.trim().toLowerCase();
  const matchedPatients = useLiveQuery(async () => {
    if (!canViewPatients || !searchKeyword) return [] as Patient[];
    const items = await db.patients.filter((patient) => !patient.deletedAt && patient.status !== 'MERGED' && (
      (patient.name ?? '').toLowerCase().includes(searchKeyword) ||
      (patient.chartNo ?? '').toLowerCase().includes(searchKeyword) ||
      (patient.phone ?? '').includes(searchKeyword)
    )).toArray();
    return items.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));
  }, [searchKeyword, canViewPatients], [] as Patient[]) ?? [];

  useEffect(() => {
    if (!searchFocused) return;
    const closeOnOutsideClick = (event: MouseEvent) => {
      if (!searchWrapRef.current?.contains(event.target as Node)) setSearchFocused(false);
    };
    document.addEventListener('mousedown', closeOnOutsideClick);
    return () => document.removeEventListener('mousedown', closeOnOutsideClick);
  }, [searchFocused]);

  useEffect(() => {
    if (!alertsOpen) return;
    const closeOnOutsideClick = (event: MouseEvent) => {
      if (!alertsRef.current?.contains(event.target as Node)) setAlertsOpen(false);
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setAlertsOpen(false);
    };
    document.addEventListener('mousedown', closeOnOutsideClick);
    document.addEventListener('keydown', closeOnEscape);
    return () => {
      document.removeEventListener('mousedown', closeOnOutsideClick);
      document.removeEventListener('keydown', closeOnEscape);
    };
  }, [alertsOpen]);

  useEffect(() => {
    document.documentElement.style.zoom = String(uiScale / 100);
    localStorage.setItem(UI_SCALE_STORAGE_KEY, String(uiScale));
    return () => { document.documentElement.style.zoom = ''; };
  }, [uiScale]);

  // 启动后核对上一次“更新并重启界面”是否真的加载了目标构建。
  useEffect(() => {
    if (!desktopApi?.info) return;
    let cancelled = false;
    void (async () => {
      try {
        const pendingBuildId = sessionStorage.getItem(PENDING_RELOAD_KEY);
        const info = await desktopApi.info();
        if (cancelled) return;
        if (pendingBuildId) {
          sessionStorage.removeItem(PENDING_RELOAD_KEY);
          if (info.buildId !== pendingBuildId) {
            toast('新版本已构建，但当前窗口仍加载旧界面。请完全退出软件后重新打开；本地数据不受影响。', 'error', 10000);
          } else {
            toast('更新完成，当前已是最新界面。', 'success', 4200);
          }
        }
      } catch {
        // 启动信息仅用于更新确认，不影响业务页面。
      }
    })();
    return () => { cancelled = true; };
  }, [desktopApi, toast]);

  // 桌面版「更新」：完整构建并校验后再切换版本，本地 IndexedDB 数据不受影响。
  const syncLatest = async () => {
    if (!desktopApi || syncLockRef.current) return;
    syncLockRef.current = true;
    setSyncing(true);
    setSyncDetail('正在检查源码与运行环境');
    let reloading = false;
    const progressTimer = window.setTimeout(() => setSyncDetail('正在执行类型检查与界面构建，通常需要 20–60 秒，请勿重复点击'), 2500);
    try {
      const result = await desktopApi.sync();
      if (result.ok) {
        if (result.buildId) sessionStorage.setItem(PENDING_RELOAD_KEY, result.buildId);
        reloading = true;
        setSyncDetail('构建校验通过，正在刷新');
        toast(result.message, 'success', 2600);
        window.setTimeout(() => {
          void desktopApi.reload().catch((error) => {
            reloading = false;
            syncLockRef.current = false;
            setSyncing(false);
            setSyncDetail('');
            toast(`界面刷新失败，请按 Ctrl+R 手动重新加载：${error instanceof Error ? error.message : '未知错误'}`, 'error', 10000);
          });
        }, 650);
      } else {
        setSyncDetail('');
        toast(result.message, 'error', 12000);
        if (result.logFile) console.error('桌面端更新失败，日志：', result.logFile);
      }
    } catch (error) {
      setSyncDetail('');
      toast(error instanceof Error ? error.message : '同步失败，请查看同步日志', 'error', 12000);
    } finally {
      window.clearTimeout(progressTimer);
      if (!reloading) {
        syncLockRef.current = false;
        setSyncing(false);
      }
    }
  };

  const groupBadge = (id: string) => {
    if (id === 'inventory') return lowStockCount;
    if (id === 'lab') return activeLabOrders;
    return 0;
  };

  const countFor = (path: string) => {
    if (path === '/reports') return pendingReports;
    if (path === '/assets' || path === '/management/assets') return pendingAssets;
    if (path === '/inventory/overview' || path === '/inventory/stock') return inventoryItems?.length ?? 0;
    if (path === '/inventory/batches') return inventoryBatches?.length ?? 0;
    if (path === '/inventory/movements') return inventoryMovementCount;
    if (path === '/lab') return activeLabOrders;
    if (path === '/follow-ups') return dueFollowUps;
    return undefined;
  };

  const submitSearch = (event: React.FormEvent) => {
    event.preventDefault();
    if (!canViewPatients) return;
    const query = search.trim();
    if (!query) {
      navigate('/patients');
      return;
    }
    navigate(`/patients?q=${encodeURIComponent(query)}`);
  };

  return (
    <div className={`app-shell ${isPatientList ? 'patient-list-shell' : ''}`}>
      <nav className="primary-nav" aria-label="主导航">
        <div className="brand" title={clinic?.shortName || clinic?.name || '本门诊'}>
          <span className={`brand-mark${clinic?.logoDataUrl ? ' has-logo' : ''}`}>
            {clinic?.logoDataUrl
              ? <img src={clinic.logoDataUrl} alt={`${clinic.shortName || clinic.name || '诊所'} Logo`} />
              : <Activity size={21} strokeWidth={2.2} />}
          </span>
          <div className="brand-name">口腔工作台</div>
          <div className="brand-sub">CLINIC OS</div>
        </div>
        <div className="primary-nav-items">
          {PRIMARY_NAV.filter((item) => {
            const group = GROUPS.find((candidate) => candidate.id === item.id);
            return group ? canAccessNavGroup(group) : !!item.path && canAccessPath(item.path);
          }).map((item) => {
            const group = GROUPS.find((candidate) => candidate.id === item.id);
            const active = activePrimary === item.id;
            const targetPath = group ? firstAccessiblePathForGroup(group) : item.path;
            const badge = item.badge === 'inventory' ? lowStockCount : item.badge === 'lab' ? activeLabOrders : 0;
            if (!item.path) {
              return <button key={item.id} type="button" className="primary-nav-item unavailable" disabled title={`${item.label}未接入当前本地工作台`}>
                <span className="primary-nav-icon">{item.icon}</span><span className="primary-nav-label">{item.label}</span>
              </button>;
            }
            return (
              <button
                key={item.id}
                className={`primary-nav-item ${active ? 'active' : ''}`}
                onClick={() => navigate(targetPath!)}
                title={item.label}
                aria-current={active ? 'page' : undefined}
              >
                <span className="primary-nav-icon">{item.icon}</span>
                <span className="primary-nav-label">{item.label}</span>
                {!!badge && <i className="nav-badge" title={`${badge} 项待处理`}>{badge > 99 ? '99+' : badge}</i>}
              </button>
            );
          })}
        </div>
        <div className="primary-nav-bottom">
          <button className="primary-nav-item menu-search-button" disabled={!canViewPatients} onClick={() => { navigate('/patients'); window.setTimeout(() => document.querySelector<HTMLInputElement>('.patient-list-search input')?.focus(), 120); }}>
            <Search size={19} /><span>搜索菜单</span>
          </button>
          <button className="primary-nav-item local-security-button" disabled={!can('module.dataSettings')} onClick={() => navigate('/management/data')} title={can('module.dataSettings') ? '数据仅保存在本机，前往备份与迁移' : '当前员工无数据管理权限'}>
            <ShieldCheck size={17} /><span>本地安全</span>
          </button>
        </div>
      </nav>

      <div className="workspace">
        <header className="topbar">
          <div className="topbar-clinic">
            <span className={`clinic-mini-avatar${clinic?.logoDataUrl ? ' has-logo' : ''}`}>
              {clinic?.logoDataUrl
                ? <img src={clinic.logoDataUrl} alt="" />
                : (clinic?.shortName || clinic?.name || '本').slice(0, 1)}
            </span>
            <div className="topbar-clinic-name">
              <strong>{clinic?.shortName || clinic?.name || '本门诊'}</strong>
              {!!clinic?.shortName && clinic.shortName !== clinic.name && (
                <span title={clinic.name}>{clinic.name}</span>
              )}
            </div>
            <div className="clinic-zoom-controls" aria-label="系统显示比例">
              <button type="button" onClick={() => setUiScale((scale) => clampUiScale(scale - UI_SCALE_STEP))} disabled={uiScale <= UI_SCALE_MIN} aria-label="缩小系统字体和界面"><Minus size={14} /></button>
              <button type="button" className="clinic-zoom-reset" onClick={() => setUiScale(UI_SCALE_DEFAULT)} title="恢复100%" aria-label="恢复100%显示">{uiScale}%</button>
              <button type="button" onClick={() => setUiScale((scale) => clampUiScale(scale + UI_SCALE_STEP))} disabled={uiScale >= UI_SCALE_MAX} aria-label="放大系统字体和界面"><Plus size={14} /></button>
            </div>
          </div>
          <div className="topbar-search-actions">
            <form className={`global-search${canViewPatients ? '' : ' is-disabled'}`} role="search" onSubmit={submitSearch} ref={searchWrapRef}>
              <Search size={18} />
              <input
                value={search}
                onChange={(event) => { setSearch(event.target.value); setSearchFocused(true); }}
                onFocus={() => setSearchFocused(true)}
                onKeyDown={(event) => {
                  if (event.key === 'Escape') {
                    setSearchFocused(false);
                    event.currentTarget.blur();
                  }
                }}
                placeholder={canViewPatients ? '搜索姓名/病历号/手机号/拼音' : '当前员工无患者查询权限'}
                disabled={!canViewPatients}
                aria-label="全局搜索患者"
                aria-expanded={searchFocused && !!searchKeyword}
                autoComplete="off"
              />
              {searchFocused && !!searchKeyword && (
                <div className="global-search-menu" aria-label="患者搜索结果">
                  <div className="global-search-menu-head">找到 {matchedPatients.length} 个患者</div>
                  {matchedPatients.length === 0 ? (
                    <div className="global-search-menu-empty">没有匹配</div>
                  ) : (
                    <>
                      <div className="global-search-menu-list">
                        {matchedPatients.slice(0, 6).map((patient) => (
                          <button
                            key={patient.id}
                            type="button"
                            className="global-search-menu-item"
                            onClick={() => { setSearchFocused(false); navigate(`/patients/${patient.id}`); }}
                          >
                            <span className="global-search-menu-avatar">{patient.name.slice(-1)}</span>
                            <span className="global-search-menu-main">
                              <strong>{patient.name}</strong>
                              <em>{GENDER_LABELS[patient.gender]} · {patient.phone || '未填写手机号'}</em>
                            </span>
                            <span className="global-search-menu-chart">{patient.chartNo}</span>
                          </button>
                        ))}
                      </div>
                      {matchedPatients.length > 6 && (
                        <button
                          type="button"
                          className="global-search-menu-all"
                          onClick={() => { setSearchFocused(false); navigate(`/patients?q=${encodeURIComponent(search.trim())}`); }}
                        >
                          查看全部 {matchedPatients.length} 个结果
                        </button>
                      )}
                    </>
                  )}
                </div>
              )}
            </form>
            <Button variant="secondary" size="sm" className="topbar-new-patient" icon={<UserPlus size={16} />} disabled={!canViewPatients} title={canViewPatients ? '新建患者' : '当前员工没有患者中心访问权限'} onClick={() => setPatientFormOpen(true)}>新建患者</Button>
          </div>
          <div className="topbar-right">
            {desktopApi && (
              <div className="topbar-update-wrap">
                <button
                  type="button"
                  className="topbar-text-action topbar-update"
                  aria-label={syncing ? '正在检查并更新界面' : '更新到最新界面'}
                  aria-describedby={syncing && syncDetail ? 'desktop-sync-detail' : undefined}
                  title={syncing ? syncDetail || '正在构建并校验最新界面…' : '重新构建并加载最新界面；不是数据云同步，本地病历数据不受影响'}
                  disabled={syncing}
                  onClick={() => void syncLatest()}
                >
                  <RefreshCw size={20} className={syncing ? 'spin' : undefined} />
                  <span>{syncing ? '更新中' : '更新'}</span>
                </button>
                {syncing && syncDetail && <div id="desktop-sync-detail" className="topbar-sync-detail" role="status">{syncDetail}</div>}
              </div>
            )}
            {can('module.ai') && <AiAssistant />}
            <button
              type="button"
              className="topbar-text-action topbar-wechat"
              aria-label="影像对接：用微信文件传输助手接收手机照片"
              title="打开微信文件传输助手：扫码登录后，手机发来的照片会自动进入待选照片，勾选即可归档到影像管理；关闭窗口不会退出登录"
              onClick={() => openWechatPicker()}
            ><Images size={20} /><span>影像对接</span></button>
            <button type="button" className="topbar-text-action topbar-help" aria-label="帮助中心" title={can('module.metrics') ? '指标与口径' : '当前员工无指标与口径页面权限'} disabled={!can('module.metrics')} onClick={() => navigate('/metrics')}><CircleHelp size={21} /><span>帮助中心</span></button>
            <button type="button" className="topbar-text-action topbar-miniprogram" aria-label="小程序尚未接入" title={can('module.dataSettings') ? '云端小程序尚未接入当前本地工作台' : '当前员工无数据管理权限'} disabled={!can('module.dataSettings')} onClick={() => navigate('/management/data')}><Smartphone size={20} /><span>小程序</span></button>
            <div className="topbar-notify" ref={alertsRef}>
              <button
                type="button"
                className="topbar-text-action topbar-message"
                aria-label={`消息通知，${unreadLabNoticeCount} 条加工催办未读`}
                aria-expanded={alertsOpen}
                title="加工催办、随访与库存效期预警"
                onClick={() => setAlertsOpen((open) => !open)}
              >
                <Bell size={21} />
                {totalAlertCount > 0 && <i />}
                {unreadLabNoticeCount > 0 && <b className="topbar-notify-count">{unreadLabNoticeCount > 99 ? '99+' : unreadLabNoticeCount}</b>}
                <span>消息通知</span>
              </button>
              {alertsOpen && (
                <div className="topbar-alerts" role="dialog" aria-label="消息通知与预警">
                  <div className="topbar-alerts-head">
                    <div><strong>消息通知</strong><span>{otherAlertCount + labNotices.length} 项待处理 · {unreadLabNoticeCount} 条加工催办未读</span></div>
                    {labNotices.length > 0 && <button type="button" className="topbar-mark-read" onClick={markAllLabNoticesRead} title="仅将加工提醒标记为今日已读，不代表已处理"><CheckCheck size={13} />全部已读</button>}
                  </div>
                  <div className="topbar-alert-group topbar-lab-alerts">
                    <div className="topbar-alert-title"><span>加工进展催办</span>{unreadLabNoticeCount > 0 && <em>{unreadLabNoticeCount} 条未读</em>}</div>
                    {labNotices.length ? labNotices.slice(0, 6).map((notice) => {
                      const unread = labReadState[notice.id] !== noticeToday;
                      const phone = formatFactoryPhone(notice.factoryPhone);
                      return <article key={notice.id} className={`topbar-lab-notice severity-${notice.severity}${unread ? ' is-unread' : ' is-read'}`}>
                        <button type="button" className="topbar-lab-notice-main" onClick={() => openLabNotice(notice)}>
                          <span className={`topbar-alert-icon${notice.severity === 'red' ? ' is-red' : notice.severity === 'orange' ? ' is-orange' : ' is-purple'}`}>
                            {notice.kind === 'TRY_IN' ? <CalendarClock size={15} /> : <Factory size={15} />}
                          </span>
                          <span className="topbar-lab-notice-copy">
                            <strong>{notice.title}{unread && <i />}</strong>
                            <em>{notice.detail}</em>
                            <small>{notice.orderNo} · {notice.quantity} 件{notice.dueLabel ? ` · 交期 ${notice.dueLabel}` : ''}</small>
                          </span>
                          <ChevronRight size={13} className="topbar-lab-notice-arrow" />
                        </button>
                        <span className="topbar-lab-notice-actions">
                          {notice.kind !== 'TRY_IN' && (phone
                            ? <a href={`tel:${phone.replace(/[^\d+]/g, '')}`} onClick={() => persistLabReadState(nextReadStateAfterOpening([notice], labReadState, noticeToday))} title={`拨打 ${notice.factoryName}：${phone}`}><PhoneCall size={12} />{phone}</a>
                            : <button type="button" onClick={() => { setAlertsOpen(false); navigate('/lab/factories'); }} title="先在加工厂档案补充联系电话"><PhoneCall size={12} />补工厂电话</button>)}
                          <button type="button" onClick={() => openLabNotice(notice)}>查看加工单<ChevronRight size={12} /></button>
                        </span>
                      </article>;
                    }) : <div className="topbar-lab-empty"><Factory size={14} /><span>暂无临期、逾期或待试戴加工提醒</span></div>}
                    {labNotices.length > 6 && <button type="button" className="topbar-lab-more" onClick={() => { setAlertsOpen(false); navigate('/lab?attention=1'); }}>还有 {labNotices.length - 6} 条，进入技加工总览查看</button>}
                  </div>
                  <div className="topbar-alert-group">
                    <div className="topbar-alert-title">随访提醒</div>
                    <button type="button" className="topbar-alert-row" onClick={() => { setAlertsOpen(false); navigate('/follow-ups'); }}>
                      <span className={`topbar-alert-icon${dueFollowUps ? ' is-orange' : ''}`}><CalendarClock size={15} /></span>
                      <div>
                        <strong>待随访 {dueFollowUps} 条</strong>
                        <em>含逾期随访，点击进入随访工作台</em>
                      </div>
                    </button>
                  </div>
                  <div className="topbar-alert-group">
                    <div className="topbar-alert-title">例行工作</div>
                    <button type="button" className="topbar-alert-row" onClick={() => { setAlertsOpen(false); navigate('/routine?status=OVERDUE'); }}>
                      <span className={`topbar-alert-icon${routineOverdueCount ? ' is-red' : ''}`}><ClipboardCheck size={15} /></span>
                      <div><strong>已逾期 {routineOverdueCount} 项</strong><em>消毒、污水、培训、报表等待办，点击核查</em></div>
                    </button>
                    <button type="button" className="topbar-alert-row" onClick={() => { setAlertsOpen(false); navigate('/routine'); }}>
                      <span className="topbar-alert-icon is-orange"><CalendarCheck2 size={15} /></span>
                      <div><strong>提前提醒内 {routineDueCount} 项</strong><em>含已逾期；按各事项提前提醒天数统计</em></div>
                    </button>
                  </div>
                  <div className="topbar-alert-group">
                    <div className="topbar-alert-title">库存预警</div>
                    <button type="button" className="topbar-alert-row" onClick={() => { setAlertsOpen(false); navigate('/inventory/stock'); }}>
                      <span className={`topbar-alert-icon${lowStockCount ? ' is-orange' : ''}`}><Package size={15} /></span>
                      <div>
                        <strong>低库存 {lowStockCount} 种</strong>
                        <em>库存低于或等于补货下限</em>
                      </div>
                    </button>
                    <button type="button" className="topbar-alert-row" onClick={() => { setAlertsOpen(false); navigate('/inventory/batches'); }}>
                      <span className={`topbar-alert-icon${inventoryExpiry.nearExpiry ? ' is-orange' : ''}`}><CalendarClock size={15} /></span>
                      <div>
                        <strong>近效期批次 {inventoryExpiry.nearExpiry} 批</strong>
                        <em>已进入效期预警天数，建议优先使用或退换</em>
                      </div>
                    </button>
                    <button type="button" className="topbar-alert-row" onClick={() => { setAlertsOpen(false); navigate('/inventory/batches'); }}>
                      <span className={`topbar-alert-icon${inventoryExpiry.expired ? ' is-red' : ''}`}><AlertTriangle size={15} /></span>
                      <div>
                        <strong>已过期批次 {inventoryExpiry.expired} 批</strong>
                        <em>过期产品不得出库，请及时登记报损</em>
                      </div>
                    </button>
                  </div>
                  {otherAlertCount === 0 && labNotices.length === 0 && <div className="topbar-alerts-empty">暂无待处理提醒</div>}
                  <div className="topbar-alerts-foot">
                    <button type="button" onClick={() => { setAlertsOpen(false); navigate('/routine'); }}>例行工作</button>
                    <button type="button" onClick={() => { setAlertsOpen(false); navigate('/inventory/overview'); }}>打开库房总览</button>
                    <button type="button" onClick={() => { setAlertsOpen(false); navigate('/follow-ups'); }}>查看随访</button>
                    <button type="button" onClick={() => { setAlertsOpen(false); navigate('/lab'); }}>技加工总览</button>
                  </div>
                </div>
              )}
            </div>
            {!isPatientList && <span className="local-notice"><span className="local-dot" />自动保存</span>}
            <div className="actor-switch">
              <span className="actor-avatar" style={{ background: currentUser?.color ?? '#64748b' }}>{currentUser?.initials ?? '员'}</span>
              <select
                aria-label="切换当前操作员工"
                value={currentUser?.id ?? ''}
                onChange={(event) => setCurrentUserId(event.target.value)}
              >
                {users.map((user) => <option key={user.id} value={user.id}>{user.name} · {ROLE_LABELS[user.role]}</option>)}
              </select>
            </div>
          </div>
        </header>

        <div className={`workspace-body ${hasVerticalSubnav ? 'vertical-module-nav' : ''}${location.pathname === '/lab' || ['/lab/resources', '/lab/reconciliation'].some((path) => location.pathname.startsWith(path)) ? ' lab-mobile-topnav' : ''}`}>
          {!isToday && !isPatientProfile && subnavItems.length > 1 && (
            <nav className={`module-subnav ${hasVerticalSubnav ? 'is-vertical' : ''}`} aria-label={`${activeGroup.label}子菜单`}>
              <span className="module-subnav-title">{activeGroup.label}</span>
              <div className={`module-subnav-items${activeGroup.sections ? ' has-sections' : ''}`}>
                {activeGroup.sections ? activeGroup.sections.map((section) => {
                  const sectionItems = section.items.filter((item) => canAccessPath(item.path));
                  if (!sectionItems.length) return null;
                  const expanded = expandedSections[section.id] !== false;
                  const sectionActive = section.items.some((item) => [item.path, ...(item.aliases ?? [])].includes(location.pathname)
                    || [item.path, ...(item.aliases ?? [])].some(pathMatches));
                  return <section key={section.id} className={`subnav-section${expanded ? ' is-expanded' : ' is-collapsed'}${sectionActive ? ' has-active' : ''}`}>
                    <button
                      type="button" className="subnav-section-toggle"
                      aria-expanded={expanded} aria-controls={`subnav-section-${section.id}`}
                      onClick={() => toggleNavSection(section.id)}
                    >
                      {section.icon}<span>{section.label}</span>
                      {expanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                    </button>
                    {expanded && <div className="subnav-section-items" id={`subnav-section-${section.id}`}>
                      {sectionItems.map((item) => {
                        const itemPaths = [item.path, ...(item.aliases ?? []), ...(item.children?.flatMap((child) => [child.path, ...(child.aliases ?? [])]) ?? [])];
                        const active = hasExactMenuMatch ? itemPaths.includes(location.pathname) : itemPaths.some((path) => !path.includes('?') && pathMatches(path));
                        const count = countFor(item.path);
                        const children = item.children?.filter((child) => canAccessPath(child.path)) ?? [];
                        const parentCollapsed = collapsedNavParents[item.path] === true;
                        const childCount = item.path === '/finance/ledger' ? financeTransactionCount : undefined;
                        return <div key={item.path} className={`subnav-parent${children.length ? ' has-children' : ''}${active ? ' has-active-child' : ''}`}>
                          <div className="subnav-parent-row">
                            <button type="button" className={`subnav-leaf subnav-parent-link${active ? ' active' : ''}`} onClick={() => navigate(children[0]?.path ?? item.path)} aria-current={active && !children.length ? 'page' : undefined}>
                              {ITEM_ICONS[item.path]}<span>{item.label}</span>
                              {!!count && <i>{count > 99 ? '99+' : count}</i>}
                            </button>
                            {children.length > 0 && <button
                              type="button" className="subnav-parent-toggle" aria-label={`${parentCollapsed ? '展开' : '收起'}${item.label}三级菜单`}
                              aria-expanded={!parentCollapsed} aria-controls={`subnav-children-${item.path.replaceAll('/', '-')}`}
                              onClick={() => toggleNavParent(item.path)}
                            >{parentCollapsed ? <ChevronRight size={13} /> : <ChevronDown size={13} />}</button>}
                          </div>
                          {children.length > 0 && !parentCollapsed && <div className="subnav-children" id={`subnav-children-${item.path.replaceAll('/', '-')}`}>
                            {children.map((child) => {
                              const childPaths = [child.path, ...(child.aliases ?? [])];
                              const childActive = hasExactMenuMatch
                                ? childPaths.some((path) => path === location.pathname)
                                : childPaths.some((path) => !path.includes('?') && pathMatches(path));
                              return <button key={child.path} type="button" className={`subnav-child${childActive ? ' active' : ''}`} onClick={() => navigate(child.path)} aria-current={childActive ? 'page' : undefined}>
                                <span className="subnav-child-dot" aria-hidden="true" /><span>{child.label}</span>
                                {child.path === '/finance/ledger' && !!childCount && <i>{childCount > 99 ? '99+' : childCount}</i>}
                              </button>;
                            })}
                          </div>}
                        </div>;
                      })}
                    </div>}
                  </section>;
                }) : subnavItems.map((item) => {
                  // 有完全匹配的菜单项时只高亮它，避免 /lab 同时吞掉 /lab/factories。
                  const itemPaths = [item.path, ...(item.aliases ?? [])];
                  const hasExactMatch = subnavItems.some((other) => [other.path, ...(other.aliases ?? [])].includes(location.pathname));
                  const active = hasExactMatch ? itemPaths.includes(location.pathname) : itemPaths.some(pathMatches);
                  const count = countFor(item.path);
                  return (
                    <button key={item.path} type="button" className={active ? 'active' : ''} onClick={() => navigate(item.path)} aria-current={active ? 'page' : undefined}>
                      {ITEM_ICONS[item.path]}<span>{item.label}</span>
                      {!!count && <i>{count > 99 ? '99+' : count}</i>}
                    </button>
                  );
                })}
              </div>
            </nav>
          )}

          <main className={`content ${location.pathname.includes('/perio/') ? 'flush' : ''} ${isToday ? 'today-content' : ''}`}>{children}</main>
        </div>
      </div>
      <PatientFormModal
        open={patientFormOpen}
        onClose={() => setPatientFormOpen(false)}
        onContinue={(saved, action) => {
          if (action === 'enter') {
            navigate(`/patients/${saved.id}`);
            return;
          }
          if (action === 'registration') {
            setRegisterPatient(saved);
            return;
          }
          navigate(`/appointments?new=1&patientId=${saved.id}`);
        }}
      />
      <QuickRegistrationModal
        open={!!registerPatient}
        patient={registerPatient}
        onClose={() => setRegisterPatient(null)}
        onDone={() => navigate('/today')}
      />
      <WechatImagePicker
        open={wechatPickerOpen}
        onClose={() => { closeWechatPicker(); setWechatPickerOpen(false); }}
        title="影像对接 · 微信文件传输助手"
        onPick={async (files) => {
          const handler = getWechatPickerHandler();
          if (handler) { await handler(files); return; }
          if (!currentUser) return;
          let done = 0;
          let failed = 0;
          for (const file of files) {
            try {
              // 顶栏入口尚未绑定患者：先进入“待关联患者”的影像队列，之后在影像管理中关联。
              await importClinicalAsset({
                file, category: 'INTRAORAL_PHOTO', examinedAt: todayLocal(), source: '微信文件传输助手',
              }, currentUser.id);
              done += 1;
            } catch {
              failed += 1;
            }
          }
          if (done) toast(`已归档 ${done} 张图片到影像管理（待关联患者）；可在影像管理中补挂患者。`, 'success', 5200);
          if (failed) toast(`${failed} 张图片导入失败，请重新读取后再试。`, 'error', 6000);
        }}
      />
    </div>
  );
}
