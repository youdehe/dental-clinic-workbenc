import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  AlertTriangle, Ban, Bell, CalendarClock, CalendarDays, Check, CheckCircle2, ChevronDown, ChevronLeft, ChevronRight, ChevronUp,
  Clock3, Factory, FileText, GraduationCap, History, Images, ListTodo, Package, PhoneCall, Plus, Search, ShieldCheck, Sparkles, Stethoscope, UserPlus, Wallet, X,
} from 'lucide-react';
import { db } from '@/data/db';
import {
  followUpTypeLabel, FOLLOW_UP_STATUS, FOLLOW_UP_TYPE_LABELS, VISIT_TYPE_LABELS,
} from '@/domain/labels';
import type { Encounter, FollowUpStatus, FollowUpType } from '@/domain/types';
import { dateKeyLocal, formatDate, formatTime, nowIso, todayLocal } from '@/services/id';
import { hasSavedMedicalRecord, saveEncounter, undoEncounterStep, updateEncounterStatus } from '@/services/patientService';
import { isPendingAppointment, hasOtherPendingAppointment } from '@/services/appointmentStatusService';
import { patientEffectiveTags } from '@/services/membershipTagService';
import type { UndoEncounterStep } from '@/services/patientService';
import { formatMoneyFen } from '@/services/financeService';
import { formatFollowUpTime } from '@/services/followUpService';
import { buildFinancialLinkIndex, getEncounterFinancialSummary, preferredCheckoutBillId } from '@/services/clinicalFinancialLinkService';
import { isOpenException } from '@/services/disinfectionService';
import { DEFAULT_EXPIRY_WARN_DAYS, daysToExpiry } from '@/services/inventoryService';
import { buildLabProgressNotices } from '@/services/labNotificationService';
import { routineTaskState, summarizeRoutineBrief } from '@/services/routineService';
import { ROUTINE_CATEGORY_LABELS } from '@/domain/routine';
import { permissionForPath } from '@/domain/permissions';
import { useSession } from '@/services/session';
import {
  Badge, Button, ConfirmDialog, EmptyState, useToast,
} from '@/components/ui';
import { loadDemoCases } from '@/data/seed';
import { TreatmentPricingModal } from '@/components/TreatmentPricingModal';
import { CheckoutModal } from '@/pages/CheckoutPage';
import { AppointmentDrawer } from '@/components/AppointmentDrawer';
import { RecordDrawer } from '@/components/RecordDrawer';
import { DateTimePicker } from '@/components/DateTimePicker';
import femaleAvatar from '@/assets/patient-female.png';
import maleAvatar from '@/assets/patient-male.png';
import { DEFAULT_AI_PREFERENCES, type AiHomeShortcut, type AiPreferences } from '@/domain/aiAssistant';
import { getAiPreferences } from '@/services/aiAssistantService';
import { scheduleVisitDataIngest } from '@/services/visitDataIngestService';
import { CalendarPlus, UploadCloud, WalletCards } from 'lucide-react';

type QueueKind = 'VISITS' | 'FOLLOW_UPS';
type VisitFilter = 'ALL' | 'BOOKED' | 'ARRIVED' | 'IN_PROGRESS' | 'AWAITING_PAYMENT' | 'COMPLETED' | 'LEFT' | 'MISSING_RECORD' | 'UNPAID';
type FollowFilter = 'ALL' | FollowUpStatus;
type VisitTypeFilter = 'ALL' | 'NEW' | 'FOLLOW_UP';

const QUEUE_WIDTH_KEY = 'clinic.todayQueueWidth';
const QUEUE_DEFAULT_WIDTH = 184;
const QUEUE_MIN_WIDTH = 164;
const QUEUE_MAX_WIDTH = 320;

function clampQueueWidth(width: number): number {
  return Math.min(QUEUE_MAX_WIDTH, Math.max(QUEUE_MIN_WIDTH, Math.round(width)));
}

function readQueueWidth(): number {
  const stored = Number(localStorage.getItem(QUEUE_WIDTH_KEY));
  return Number.isFinite(stored) && stored > 0 ? clampQueueWidth(stored) : QUEUE_DEFAULT_WIDTH;
}

const VISIT_FILTERS: Array<{ key: VisitFilter; label: string }> = [
  { key: 'ALL', label: '全部' },
  { key: 'BOOKED', label: '预约未到' },
  { key: 'ARRIVED', label: '待分诊' },
  { key: 'IN_PROGRESS', label: '治疗中' },
  { key: 'AWAITING_PAYMENT', label: '待收费' },
  { key: 'COMPLETED', label: '已完成' },
  { key: 'LEFT', label: '已离店' },
  { key: 'MISSING_RECORD', label: '未写病历' },
  { key: 'UNPAID', label: '未收费' },
];

export function TodayPage() {
  const navigate = useNavigate();
  const { toast } = useToast();
  const { currentUser, can } = useSession();
  const today = todayLocal();
  const [queue, setQueue] = useState<QueueKind>('VISITS');
  const [visitStatus, setVisitStatus] = useState<VisitFilter>('ALL');
  const [followStatus, setFollowStatus] = useState<FollowFilter>('ALL');
  const [visitType, setVisitType] = useState<VisitTypeFilter>('ALL');
  const [followType, setFollowType] = useState<'ALL' | FollowUpType>('ALL');
  const [fromDate, setFromDate] = useState(today);
  const [toDate, setToDate] = useState(today);
  const [dentistId, setDentistId] = useState('ALL');
  const [keywordInput, setKeywordInput] = useState('');
  const [keyword, setKeyword] = useState('');
  const [updatingId, setUpdatingId] = useState('');
  const [cancelTarget, setCancelTarget] = useState<Encounter | null>(null);
  const [focusedVisitId, setFocusedVisitId] = useState<string | null>(null);
  const [pricing, setPricing] = useState<{ encounter: Encounter; mode: 'TREAT' | 'CHARGE' } | null>(null);
  const [checkoutBillId, setCheckoutBillId] = useState<string | null>(null);
  const [bookingDraft, setBookingDraft] = useState<{ patientId?: string; dentistId?: string } | null>(null);
  const [recordEncounter, setRecordEncounter] = useState<Encounter | null>(null);
  const [includeBooked, setIncludeBooked] = useState(true);
  const [includeRegistered, setIncludeRegistered] = useState(true);
  const [cancelling, setCancelling] = useState(false);
  const [queueWidth, setQueueWidth] = useState(readQueueWidth);
  const [queueDrag, setQueueDrag] = useState<{ startX: number; startWidth: number } | null>(null);
  const [aiPreferences, setAiPreferences] = useState<AiPreferences>(DEFAULT_AI_PREFERENCES);
  const [briefCollapsed, setBriefCollapsed] = useState(() => {
    try { return localStorage.getItem(`clinic.todayAiBriefCollapsed.${currentUser?.id ?? 'anonymous'}`) === '1'; } catch { return false; }
  });

  useEffect(() => {
    if (!currentUser) return;
    let active = true;
    try { setBriefCollapsed(localStorage.getItem(`clinic.todayAiBriefCollapsed.${currentUser.id}`) === '1'); } catch { /* 存储不可用时保留当前状态 */ }
    void getAiPreferences(currentUser.id).then((saved) => { if (active) setAiPreferences(saved); });
    const refresh = () => { void getAiPreferences(currentUser.id).then((saved) => { if (active) setAiPreferences(saved); }); };
    window.addEventListener('ai-preferences-updated', refresh);
    return () => { active = false; window.removeEventListener('ai-preferences-updated', refresh); };
  }, [currentUser?.id]);

  useEffect(() => {
    if (!queueDrag) return;
    let latestWidth = queueDrag.startWidth;
    const handlePointerMove = (event: PointerEvent) => {
      latestWidth = clampQueueWidth(queueDrag.startWidth + event.clientX - queueDrag.startX);
      setQueueWidth(latestWidth);
    };
    const stopDragging = () => {
      try { localStorage.setItem(QUEUE_WIDTH_KEY, String(latestWidth)); } catch { /* 存储不可用时仅保留本次宽度 */ }
      setQueueDrag(null);
    };
    window.addEventListener('pointermove', handlePointerMove);
    window.addEventListener('pointerup', stopDragging, { once: true });
    window.addEventListener('pointercancel', stopDragging, { once: true });
    document.body.classList.add('queue-resizing');
    return () => {
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('pointerup', stopDragging);
      window.removeEventListener('pointercancel', stopDragging);
      document.body.classList.remove('queue-resizing');
    };
  }, [queueDrag]);

  const saveQueueWidth = (width: number) => {
    const next = clampQueueWidth(width);
    setQueueWidth(next);
    try { localStorage.setItem(QUEUE_WIDTH_KEY, String(next)); } catch { /* 忽略持久化失败 */ }
  };

  const encounters = useLiveQuery(() => db.encounters.toArray(), [], []) ?? [];
  const patients = useLiveQuery(() => db.patients.toArray(), [], []) ?? [];
  const memberships = useLiveQuery(() => db.memberships.toArray(), [], []) ?? [];
  const users = useLiveQuery(() => db.users.toArray(), [], []) ?? [];
  const followUps = useLiveQuery(() => db.followUps.toArray(), [], []) ?? [];
  const finances = useLiveQuery(() => db.financeTransactions.toArray(), [], []) ?? [];
  const receivables = useLiveQuery(() => db.receivables.toArray(), [], []) ?? [];
  const disinfectionCycles = useLiveQuery(() => db.disinfectionCycles.toArray(), [], []) ?? [];
  const disinfectionOpenExceptions = disinfectionCycles.filter((cycle) => !cycle.deletedAt && isOpenException(cycle)).length;
  const disinfectionPendingRelease = disinfectionCycles.filter((cycle) => !cycle.deletedAt && cycle.releaseStatus === 'PENDING' && cycle.result === 'PASS' && !cycle.exceptionOpen && !cycle.quarantineReason).length;
  const routineTasks = useLiveQuery(() => db.routineTasks.toArray(), [], []) ?? [];
  const plannedTrainingCount = useLiveQuery(() => db.routineTrainings.filter((item) => !item.deletedAt && item.status === 'PLANNED').count(), [], 0);
  const routineBrief = useMemo(() => summarizeRoutineBrief(routineTasks, today), [routineTasks, today]);
  const pendingReportCount = useLiveQuery(() => db.reports.filter((report) => report.status === 'IN_REVIEW').count(), [], 0);
  const pendingAssetCount = useLiveQuery(() => db.assets.filter((asset) => asset.status === 'NEEDS_MATCH' && !asset.deletedAt).count(), [], 0);
  const alertInventoryItems = useLiveQuery(() => db.inventoryItems.filter((item) => item.active).toArray(), [], []);
  const alertInventoryBatches = useLiveQuery(() => db.inventoryBatches.filter((batch) => batch.status === 'ACTIVE' && batch.quantity > 0).toArray(), [], []);
  const labOrdersForAlerts = useLiveQuery(() => db.labOrders.toArray(), [], []) ?? [];
  const labFactoriesForAlerts = useLiveQuery(() => db.labFactories.toArray(), [], []) ?? [];

  const patientMap = new Map(patients.map((patient) => [patient.id, patient]));
  const membershipsByPatient = new Map<string, typeof memberships>();
  memberships.forEach((card) => {
    const list = membershipsByPatient.get(card.patientId) ?? [];
    list.push(card);
    membershipsByPatient.set(card.patientId, list);
  });
  const effectiveTagsForPatient = (patientId: string) => {
    const patient = patientMap.get(patientId);
    return patient ? patientEffectiveTags(patient, membershipsByPatient.get(patientId), today) : [];
  };
  const userMap = new Map(users.map((user) => [user.id, user.name]));
  const dentists = users.filter((user) => ['DENTIST', 'ADMIN'].includes(user.role) && user.active);

  const inSelectedRange = (day: string) => (!fromDate || day >= fromDate) && (!toDate || day <= toDate);
  // 顶部概览、左侧队列和下方日期筛选共用 fromDate/toDate，避免各卡片各算一天。
  const rangeEncounters = encounters.filter((encounter) => !encounter.deletedAt && inSelectedRange(dateKeyLocal(encounter.scheduledAt)));
  const activeInRange = rangeEncounters.filter((encounter) => encounter.status !== 'CANCELLED');
  const arrivedInRange = activeInRange.filter((encounter) => encounter.status !== 'BOOKED');
  const newPatientsInRange = patients.filter((patient) => !patient.deletedAt && patient.status !== 'MERGED' && inSelectedRange(dateKeyLocal(patient.createdAt)));
  // 随访计划的 dueDate 可能带时间（YYYY-MM-DDTHH:mm），统一按日期部分比较。
  const followUpsInRange = followUps.filter((follow) => !follow.deletedAt && inSelectedRange(follow.dueDate.slice(0, 10)) && follow.status !== 'CANCELLED');
  const pendingInRange = followUpsInRange.filter((follow) => ['PENDING', 'OVERDUE'].includes(follow.status));
  const doneInRange = followUpsInRange.filter((follow) => follow.status === 'DONE');
  const isSingleDay = !!fromDate && fromDate === toDate;
  const metricPeriod = isSingleDay ? (fromDate === today ? '今日' : '当日') : '区间';

  const financialIndex = useMemo(
    () => buildFinancialLinkIndex(receivables, finances, new Set(encounters.map((encounter) => encounter.id))),
    [receivables, finances, encounters],
  );
  // 病历圆点只表示本次就诊病历，不随完成状态、处置、预约主诉、牙周检查或影像报告改变。
  const recordEncounterIds = useMemo(
    () => new Set(encounters.filter(hasSavedMedicalRecord).map((encounter) => encounter.id)),
    [encounters],
  );

  const rangeIncome = finances.filter((item) => !item.deletedAt && item.status === 'ACTIVE' && item.type === 'INCOME' && item.cashEffect !== false && item.category !== 'MEMBERSHIP_RECHARGE' && inSelectedRange(dateKeyLocal(item.occurredAt)));
  const rangeIncomeFen = rangeIncome.reduce((sum, item) => sum + item.amountFen, 0);
  const rangeVoidCount = finances.filter((item) => !item.deletedAt && item.status === 'VOID' && item.type === 'INCOME' && inSelectedRange(dateKeyLocal(item.occurredAt))).length;
  const rangeValid = !!fromDate && !!toDate && fromDate <= toDate;
  // 顶部卡片沿用原变量名，数据统一使用上方日期区间结果。
  const newPatientsToday = newPatientsInRange;
  const activeToday = activeInRange;
  const arrivedToday = arrivedInRange;
  const todayFollowUps = followUpsInRange;
  const pendingFollowUps = pendingInRange;
  const doneFollowUps = doneInRange;
  const todayIncome = rangeIncome;
  const todayIncomeFen = rangeIncomeFen;
  const todayVoidCount = rangeVoidCount;

  const visitBase = encounters.filter((encounter) => {
    if (encounter.deletedAt) return false;
    const visitDate = dateKeyLocal(encounter.scheduledAt);
    if (fromDate && visitDate < fromDate) return false;
    if (toDate && visitDate > toDate) return false;
    if (dentistId !== 'ALL' && encounter.dentistId !== dentistId) return false;
    if (visitType === 'NEW' && encounter.visitType !== 'NEW') return false;
    if (visitType === 'FOLLOW_UP' && encounter.visitType === 'NEW') return false;
    if (encounter.status === 'CANCELLED') return false;
    if (!includeBooked && encounter.status === 'BOOKED') return false;
    if (!includeRegistered && encounter.status === 'ARRIVED') return false;
    return true;
  }).sort((a, b) => b.scheduledAt.localeCompare(a.scheduledAt));

  const hasArrived = (encounter: Encounter) => encounter.status !== 'BOOKED' && encounter.status !== 'CANCELLED';
  const isPaid = (encounter: Encounter) => getEncounterFinancialSummary(financialIndex, encounter).paid;
  const hasBill = (encounter: Encounter) => getEncounterFinancialSummary(financialIndex, encounter).hasReceivable;
  const matchesVisitStatus = (encounter: Encounter, status: VisitFilter) => {
    switch (status) {
      case 'ALL': return true;
      case 'LEFT': return !!encounter.leftAt;
      case 'MISSING_RECORD': return hasArrived(encounter) && !recordEncounterIds.has(encounter.id);
      case 'AWAITING_PAYMENT': return (!!encounter.treatment?.trim() || hasBill(encounter)) && !isPaid(encounter);
      case 'UNPAID': return hasArrived(encounter) && !isPaid(encounter);
      default: return encounter.status === status;
    }
  };
  const filteredVisits = visitBase.filter((encounter) => matchesVisitStatus(encounter, visitStatus));
  const focusedVisit = focusedVisitId ? filteredVisits.find((item) => item.id === focusedVisitId) ?? null : null;
  // 被点击的患者置顶放大展示，其余患者仍按原表格顺序缩小展示。
  const listedVisits = focusedVisit ? filteredVisits.filter((item) => item.id !== focusedVisit.id) : filteredVisits;
  /** 进入页面时默认展开第一位待接诊患者，一上来就是放大接诊视图；点“收起”后不再自动展开。 */
  const autoFocusDone = useRef(false);
  useEffect(() => {
    if (autoFocusDone.current || !filteredVisits.length) return;
    autoFocusDone.current = true;
    // 优先展开已到院、还没完成的患者，其次取第一条未完成的记录。
    const pending = filteredVisits.find((item) => hasArrived(item) && item.status !== 'COMPLETED' && item.status !== 'CANCELLED' && !item.leftAt)
      ?? filteredVisits.find((item) => item.status !== 'COMPLETED' && item.status !== 'CANCELLED' && !item.leftAt);
    setFocusedVisitId((pending ?? filteredVisits[0]).id);
  }, [filteredVisits]);
  const visitStatusCounts = Object.fromEntries(
    VISIT_FILTERS.map((filter) => [filter.key, visitBase.filter((encounter) => matchesVisitStatus(encounter, filter.key)).length]),
  ) as Record<VisitFilter, number>;
  const completedInRange = activeInRange.filter((encounter) => encounter.status === 'COMPLETED').length;
  const arrivedForProgress = activeInRange.filter((encounter) => encounter.status !== 'BOOKED').length;
  const visitProgress = arrivedForProgress ? Math.round((completedInRange / arrivedForProgress) * 100) : 0;
  const awaitingPaymentInRange = activeInRange.filter((encounter) => (!!encounter.treatment?.trim() || hasBill(encounter)) && !isPaid(encounter));
  const recordedInRange = arrivedInRange.filter((encounter) => recordEncounterIds.has(encounter.id)).length;
  const missingRecordInRange = arrivedInRange.length - recordedInRange;
  const arrivalRate = activeInRange.length ? Math.round((arrivedInRange.length / activeInRange.length) * 100) : 0;
  const recordRate = arrivedInRange.length ? Math.round((recordedInRange / arrivedInRange.length) * 100) : 0;
  const followCompletionRate = followUpsInRange.length ? Math.round((doneInRange.length / followUpsInRange.length) * 100) : 0;

  const filteredFollowUps = followUps.filter((follow) => {
    if (follow.deletedAt) return false;
    const dueDateKey = follow.dueDate.slice(0, 10);
    if (fromDate && dueDateKey < fromDate) return false;
    if (toDate && dueDateKey > toDate) return false;
    if (followType !== 'ALL' && follow.type !== followType) return false;
    if (followStatus !== 'ALL') {
      const overdue = follow.status === 'OVERDUE' || (follow.status === 'PENDING' && dueDateKey < today);
      if (followStatus === 'OVERDUE') { if (!overdue) return false; }
      else if (followStatus === 'PENDING') { if (!['PENDING', 'OVERDUE'].includes(follow.status)) return false; }
      else if (follow.status !== followStatus) return false;
    }
    if (!keyword.trim()) return true;
    const patient = patientMap.get(follow.patientId);
    const query = keyword.trim().toLowerCase();
    return [patient?.name, patient?.chartNo, patient?.phone, follow.note].some((value) => value?.toLowerCase().includes(query));
  }).sort((a, b) => a.dueDate.localeCompare(b.dueDate));

  const followOverview = followUps.filter((follow) => !follow.deletedAt && inSelectedRange(follow.dueDate.slice(0, 10)));
  const followOverdueCount = followOverview.filter((follow) => follow.status === 'OVERDUE' || (follow.status === 'PENDING' && follow.dueDate.slice(0, 10) < today)).length;
  const followStatusCounts: Record<FollowFilter, number> = {
    ALL: followOverview.length,
    PENDING: followOverview.filter((follow) => ['PENDING', 'OVERDUE'].includes(follow.status)).length,
    OVERDUE: followOverdueCount,
    DONE: followOverview.filter((follow) => follow.status === 'DONE').length,
    CANCELLED: followOverview.filter((follow) => follow.status === 'CANCELLED').length,
  };
  const overdueFollowCount = followStatusCounts.OVERDUE;
  const dueFollowUpAllCount = followUps.filter((follow) => !follow.deletedAt && ['PENDING', 'OVERDUE'].includes(follow.status)).length;
  const lowStockAllCount = alertInventoryItems.filter((item) => item.stock <= item.lowStockThreshold).length;
  const inventoryExpirySummary = useMemo(() => {
    const itemById = new Map(alertInventoryItems.map((item) => [item.id, item]));
    let nearExpiry = 0;
    let expired = 0;
    for (const batch of alertInventoryBatches) {
      const days = daysToExpiry(batch.expiryDate);
      if (days === undefined) continue;
      if (days < 0) { expired += 1; continue; }
      const item = itemById.get(batch.itemId);
      const warnDays = item?.expiryWarnDays && item.expiryWarnDays > 0 ? item.expiryWarnDays : DEFAULT_EXPIRY_WARN_DAYS;
      if (days <= warnDays) nearExpiry += 1;
    }
    return { nearExpiry, expired };
  }, [alertInventoryItems, alertInventoryBatches]);
  const labNoticeCount = useMemo(
    () => buildLabProgressNotices(labOrdersForAlerts, labFactoriesForAlerts, patients, today).length,
    [labOrdersForAlerts, labFactoriesForAlerts, patients, today],
  );
  const messageAlerts = [
    { key: 'follow', label: '待随访', count: dueFollowUpAllCount, tone: 'orange', icon: <PhoneCall size={13} />, path: '/follow-ups' },
    { key: 'report', label: '待审报表', count: pendingReportCount, tone: 'blue', icon: <FileText size={13} />, path: '/reports' },
    { key: 'asset', label: '待关联影像', count: pendingAssetCount, tone: 'blue', icon: <Images size={13} />, path: '/assets?patientId=UNMATCHED' },
    { key: 'stock', label: '低库存', count: lowStockAllCount, tone: 'orange', icon: <Package size={13} />, path: '/inventory/stock' },
    { key: 'near-expiry', label: '近效期', count: inventoryExpirySummary.nearExpiry, tone: 'orange', icon: <CalendarClock size={13} />, path: '/inventory/batches' },
    { key: 'expired', label: '已过期批次', count: inventoryExpirySummary.expired, tone: 'red', icon: <AlertTriangle size={13} />, path: '/inventory/batches' },
    { key: 'lab', label: '加工提醒', count: labNoticeCount, tone: 'purple', icon: <Factory size={13} />, path: '/lab?attention=1' },
    { key: 'disinfection', label: '消毒异常 / 待放行', count: disinfectionOpenExceptions + disinfectionPendingRelease, tone: disinfectionOpenExceptions ? 'red' : 'orange', icon: <ShieldCheck size={13} />, path: disinfectionOpenExceptions ? '/disinfection/records?exception=OPEN' : '/disinfection/records?release=PENDING' },
  ].filter((item) => {
    if (item.count <= 0) return false;
    const permission = permissionForPath(item.path.split('?')[0]);
    return !permission || can(permission);
  });

  const shiftRange = (direction: -1 | 1) => {
    const start = new Date(`${fromDate || toDate || today}T12:00:00`);
    const end = new Date(`${toDate || fromDate || today}T12:00:00`);
    if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) return;
    const days = fromDate && toDate && start <= end
      ? Math.round((end.getTime() - start.getTime()) / 86400000) + 1
      : 1;
    start.setDate(start.getDate() + direction * days);
    end.setDate(end.getDate() + direction * days);
    setFromDate(dateKeyLocal(start));
    setToDate(dateKeyLocal(end));
  };

  const loadDemo = async () => {
    const count = await loadDemoCases();
    toast(count ? `已载入 ${count} 位明确标识的演示患者` : '演示病例已存在，未重复载入', count ? 'success' : 'info');
  };

  const updateStatus = async (encounter: Encounter, status: 'ARRIVED' | 'IN_PROGRESS' | 'COMPLETED') => {
    if (!currentUser || updatingId) return;
    if (status === 'COMPLETED' && encounter.status !== 'COMPLETED'
      && !encounter.treatment?.trim() && !hasBill(encounter)) {
      toast('请先开具并保存处置项目，再完成本次就诊', 'info');
      return;
    }
    setUpdatingId(encounter.id);
    try {
      if (status === 'COMPLETED' && encounter.status === 'ARRIVED') {
        await updateEncounterStatus(encounter.id, 'IN_PROGRESS', currentUser.id);
      }
      await updateEncounterStatus(encounter.id, status, currentUser.id);
      toast(status === 'ARRIVED' ? '已到达并完成到院登记' : status === 'IN_PROGRESS' ? '已开始接诊 / 处置' : '本次就诊已完成');
    } catch (error) {
      const message = error instanceof Error ? error.message : '状态更新失败';
      toast(message, 'error');
    } finally {
      setUpdatingId('');
    }
  };

  const undoStep = async (encounter: Encounter, step: UndoEncounterStep) => {
    if (!currentUser || updatingId) return;
    setUpdatingId(encounter.id);
    try {
      await undoEncounterStep(encounter.id, step, currentUser.id);
      toast({
        ARRIVED: '已撤销到达登记',
        REGISTERED: '已撤销挂号',
        COMPLETED: '已撤销完成，恢复为接诊中',
        LEFT: '已撤销离店登记',
      }[step]);
    } catch (error) {
      toast(error instanceof Error ? error.message : '撤销失败', 'error');
    } finally {
      setUpdatingId('');
    }
  };

  const markRegistration = async (encounter: Encounter) => {
    if (!currentUser || updatingId || encounter.registeredAt) return;
    setUpdatingId(encounter.id);
    try {
      const timestamp = nowIso();
      if (encounter.status === 'BOOKED') {
        await saveEncounter({ ...encounter, status: 'ARRIVED', arrivedAt: timestamp, registeredAt: timestamp }, currentUser.id);
      } else {
        await saveEncounter({ ...encounter, registeredAt: timestamp }, currentUser.id);
      }
      toast('挂号时间已记录');
    } catch (error) {
      toast(error instanceof Error ? error.message : '挂号失败', 'error');
    } finally {
      setUpdatingId('');
    }
  };

  const markLeft = async (encounter: Encounter) => {
    if (!currentUser || updatingId || encounter.leftAt) return;
    if (!encounter.arrivedAt && !['ARRIVED', 'IN_PROGRESS', 'COMPLETED'].includes(encounter.status)) {
      toast('该患者尚未到院，不能登记离店', 'info');
      return;
    }
    setUpdatingId(encounter.id);
    try {
      const leftEncounter = await saveEncounter({ ...encounter, leftAt: nowIso() }, currentUser.id);
      const sourceCount = await scheduleVisitDataIngest(leftEncounter, currentUser.id).catch((error) => {
        console.error('离店后数据源调度失败', error);
        return 0;
      });
      toast(sourceCount ? `已记录患者离店；${sourceCount} 个数据源正在后台核对并读取` : '已记录患者离店');
    } catch (error) {
      toast(error instanceof Error ? error.message : '离店登记失败', 'error');
    } finally {
      setUpdatingId('');
    }
  };

  const cancelEncounter = async () => {
    if (!cancelTarget || !currentUser) return;
    setCancelling(true);
    try {
      await updateEncounterStatus(cancelTarget.id, 'CANCELLED', currentUser.id);
      toast('预约 / 就诊已取消，原记录和审计日志保留');
      setCancelTarget(null);
    } catch (error) {
      toast(error instanceof Error ? error.message : '取消失败', 'error');
    } finally {
      setCancelling(false);
    }
  };

  const openPayment = (encounter: Encounter, paid: boolean) => {
    const summary = getEncounterFinancialSummary(financialIndex, encounter);
    const billId = preferredCheckoutBillId(summary, financialIndex.billById);
    if (billId) {
      setCheckoutBillId(billId);
      return;
    }
    if (paid || summary.hasReceivable) {
      navigate(`/patients/${encounter.patientId}?tab=finance`);
      return;
    }
    setPricing({ encounter, mode: 'CHARGE' });
  };

  const openVisitPriority = (status: VisitFilter) => {
    setQueue('VISITS');
    setVisitStatus(status);
    setVisitType('ALL');
    setDentistId('ALL');
    setIncludeBooked(true);
    setIncludeRegistered(true);
  };

  const openFollowPriority = (status: FollowFilter) => {
    setQueue('FOLLOW_UPS');
    setFollowStatus(status);
    setFollowType('ALL');
    setKeyword('');
    setKeywordInput('');
  };

  const dateHeading = isSingleDay && fromDate === today
    ? '今日接诊工作台'
    : isSingleDay ? '当日接诊工作台' : '区间接诊工作台';
  const aiBriefItems = [
    activeInRange.filter((encounter) => encounter.status === 'BOOKED').length > 0
      ? `${activeInRange.filter((encounter) => encounter.status === 'BOOKED').length} 位预约待接待` : '',
    missingRecordInRange > 0 ? `${missingRecordInRange} 份病历待补齐` : '',
    awaitingPaymentInRange.length > 0 ? `${awaitingPaymentInRange.length} 笔费用待确认` : '',
    overdueFollowCount > 0 ? `${overdueFollowCount} 项回访已逾期` : pendingInRange.length > 0 ? `${pendingInRange.length} 项回访待完成` : '',
  ].filter(Boolean);
  const briefPeriod = isSingleDay && fromDate === today ? '今天' : '当前区间';
  const aiBriefText = aiBriefItems.length
    ? `${briefPeriod}优先处理：${aiBriefItems.slice(0, 3).join('、')}${aiBriefItems.length > 3 ? ' 等事项' : '。'}`
    : `${briefPeriod}暂无接诊堵点，可按预约顺序安排工作。`;
  const toggleAiBrief = () => {
    setBriefCollapsed((collapsed) => {
      try { localStorage.setItem(`clinic.todayAiBriefCollapsed.${currentUser?.id ?? 'anonymous'}`, collapsed ? '0' : '1'); } catch { /* 仅保留本次展开状态 */ }
      return !collapsed;
    });
  };
  // 顶栏、队列主操作区及随访工作台已有对应入口，不再重复展示快捷按钮。
  const visibleHomeShortcuts = aiPreferences.homeShortcuts.filter((shortcut) => !['newAppointment', 'newVisit', 'newPatient', 'newFollowUp'].includes(shortcut));

  return (
    <div className="today-page replica-today">
      <header className="today-command-header">
        <h1 className="sr-only">{dateHeading}</h1>
        <div className="today-heading-copy">
          {briefCollapsed ? (
            <button type="button" className="today-ai-brief-line" onClick={toggleAiBrief} aria-expanded="false" title="展开 AI 今日待办整理">
              <Sparkles size={11} /><span>AI 整理 · {isSingleDay ? fromDate === today ? '今日待办' : '当日待办' : '区间待办'}</span><i aria-hidden="true" /><ChevronDown size={12} />
            </button>
          ) : (
            <div className="today-ai-brief">
              <span className="today-ai-brief-label"><Sparkles size={12} />AI 整理</span>
              <p title={`${aiBriefText}（根据当前日期范围内的真实待办自动汇总）`}>{aiBriefText}</p>
              <button type="button" className="today-ai-brief-toggle" onClick={toggleAiBrief} aria-expanded="true" title="收起为一条细线">
                <span>收起</span><ChevronUp size={12} />
              </button>
            </div>
          )}
        </div>
      </header>

      <section className="replica-metrics" aria-label={`${metricPeriod}核心数据`}>
        {!aiPreferences.hiddenHomeMetrics.includes('newPatients') && <ReplicaMetric
          tone="teal" icon={<UserPlus size={19} />} label={`${metricPeriod}新建患者`} value={newPatientsInRange.length} unit="人"
          left={`系统建档 ${newPatientsInRange.filter((patient) => !patient.tags.includes('演示数据')).length}`} right="扫码建档 0"
          onClick={() => navigate(isSingleDay && fromDate === today ? '/patients?createdRange=TODAY' : `/patients?from=${fromDate}&to=${toDate}`)}
        />}
        {!aiPreferences.hiddenHomeMetrics.includes('appointments') && <ReplicaMetric
          tone="orange" icon={<CalendarDays size={19} />} label={`${metricPeriod}预约`} value={activeInRange.length} unit="人次"
          left={`已到院 ${arrivedInRange.length}`} right={`未到 ${activeInRange.filter((item) => item.status === 'BOOKED').length}`}
          progress={arrivalRate} progressLabel="到院率"
          onClick={() => navigate(`/appointments?date=${fromDate || today}`)}
        />}
        {!aiPreferences.hiddenHomeMetrics.includes('visits') && <ReplicaMetric
          tone="blue" icon={<Stethoscope size={19} />} label={`${metricPeriod}就诊`} value={arrivedInRange.length} unit="人次"
          left={`初诊 ${arrivedInRange.filter((item) => item.visitType === 'NEW').length}`} right={`复诊 ${arrivedInRange.filter((item) => item.visitType !== 'NEW').length}`}
          progress={visitProgress} progressLabel="完成率"
          onClick={() => openVisitPriority('ALL')}
        />}
        {!aiPreferences.hiddenHomeMetrics.includes('records') && <ReplicaMetric
          tone="yellow" icon={<FileText size={19} />} label={`${metricPeriod}病历数`} value={recordedInRange} unit="份"
          left={`未写 ${missingRecordInRange}`} right={`到院共 ${arrivedInRange.length}`}
          progress={recordRate} progressLabel="病历完成"
          onClick={() => openVisitPriority('MISSING_RECORD')}
        />}
        {!aiPreferences.hiddenHomeMetrics.includes('followUps') && <ReplicaMetric
          tone="green" icon={<PhoneCall size={19} />} label={`${metricPeriod}计划回访`} value={followUpsInRange.length} unit="人次"
          left={`未完成 ${pendingInRange.length}`} right={`已完成 ${doneInRange.length}`}
          progress={followCompletionRate} progressLabel="回访完成"
          onClick={() => openFollowPriority('ALL')}
        />}
        {!aiPreferences.hiddenHomeMetrics.includes('income') && <ReplicaMetric
          tone="teal" icon={<Wallet size={19} />} label={`${metricPeriod}收费`}
          value={rangeIncomeFen ? formatMoneyFen(rangeIncomeFen) : '0.00'} unit="元"
          left={`收费 ${rangeIncome.length} 笔`} right={`作废 ${rangeVoidCount} 笔`}
          onClick={() => navigate(`/finance?view=transactions&from=${fromDate}&to=${toDate}`)}
        />}
      </section>

      <section className={`today-brief-board${routineBrief.overdue ? ' has-overdue' : ''}`} aria-label="经营事项与消息提醒">
        <div className="today-routine-brief">
          <div className="today-routine-title">
            <span className="today-routine-icon"><ListTodo size={17} /></span>
            <div><strong>经营事项</strong><small>例行提醒 · 简略待办</small></div>
          </div>
          <div className="today-routine-stats">
            <button type="button" className={routineBrief.overdue ? 'is-danger' : ''} onClick={() => navigate('/routine?status=OVERDUE')}>
              <strong>{routineBrief.overdue}</strong><span>逾期</span>
            </button>
            <button type="button" onClick={() => navigate('/routine')}>
              <strong>{routineBrief.pending}</strong><span>待完成</span>
            </button>
            <button type="button" className={routineBrief.dueSoon ? 'is-warning' : ''} onClick={() => navigate('/routine?status=DUE_SOON')}>
              <strong>{routineBrief.dueSoon}</strong><span>临期</span>
            </button>
            <div className="today-routine-done"><strong>{routineBrief.doneToday}</strong><span>今日完成</span></div>
          </div>
          <div className="today-routine-tasks">
            {routineBrief.topTasks.map((task) => {
              const state = routineTaskState(task, today);
              return <button type="button" key={task.id} onClick={() => navigate(`/routine?taskId=${encodeURIComponent(task.id)}`)} title={`${ROUTINE_CATEGORY_LABELS[task.category]} · ${task.title}；截止 ${task.dueDate}；点击办理`}>
                <span className={`today-routine-dot is-${state.toLowerCase()}`} />
                <span className="today-routine-task-name">{task.title}</span>
                <em>{state === 'OVERDUE' ? `逾期至 ${task.dueDate}` : `${task.dueDate} 截止`}</em>
              </button>;
            })}
            {!routineBrief.topTasks.length && <div className="today-routine-empty"><CheckCircle2 size={14} />暂无待办理的例行事项</div>}
          </div>
          <div className="today-routine-links">
            <button type="button" onClick={() => navigate('/routine?tab=reports')}><FileText size={13} />报表{routineBrief.reportsPending > 0 ? ` ${routineBrief.reportsPending}` : ''}</button>
            <button type="button" onClick={() => navigate('/routine?tab=training')}><GraduationCap size={13} />培训{plannedTrainingCount > 0 ? ` ${plannedTrainingCount}` : ''}</button>
            <button type="button" className="today-routine-more" onClick={() => navigate('/routine')}>全部事项<ChevronRight size={13} /></button>
          </div>
        </div>

        <div className={`today-message-strip${messageAlerts.length ? '' : ' is-empty'}`} aria-label="消息通知摘要">
          <span className="today-message-title"><Bell size={14} /><strong>消息提醒</strong>{messageAlerts.length > 0 && <em>{messageAlerts.reduce((sum, item) => sum + item.count, 0)}</em>}</span>
          <div className="today-message-list">
            {messageAlerts.map((item) => <button
              type="button"
              key={item.key}
              className={`today-message-item tone-${item.tone}`}
              onClick={() => navigate(item.path)}
              title={`${item.label} ${item.count}，点击查看处理`}
            >
              {item.icon}<span>{item.label}</span><b>{item.count}</b>
            </button>)}
            {!messageAlerts.length && <span className="today-message-empty"><CheckCircle2 size={13} />暂无待处理消息</span>}
          </div>
        </div>
      </section>

      {visibleHomeShortcuts.length > 0 && <nav className="ai-home-shortcuts" aria-label="个人常用快捷入口">
        {visibleHomeShortcuts.map((shortcut) => {
          const config: Record<AiHomeShortcut, { label: string; icon: React.ReactNode; action: () => void }> = {
            newAppointment: { label: '新建预约', icon: <CalendarPlus size={14} />, action: () => setBookingDraft({}) },
            newVisit: { label: '新建就诊', icon: <Plus size={14} />, action: () => navigate('/encounters?new=1') },
            newPatient: { label: '新建患者', icon: <UserPlus size={14} />, action: () => navigate('/patients?new=1') },
            newFollowUp: { label: '新建随访', icon: <PhoneCall size={14} />, action: () => navigate('/follow-ups?new=1') },
            uploadAsset: { label: '上传影像', icon: <UploadCloud size={14} />, action: () => navigate('/assets?upload=1') },
            finance: { label: '财务分析', icon: <WalletCards size={14} />, action: () => navigate('/finance') },
          };
          const item = config[shortcut];
          return <button key={shortcut} type="button" className="ai-home-shortcut" onClick={item.action}>{item.icon}{item.label}</button>;
        })}
      </nav>}

      <section className={`replica-workbench${queueDrag ? ' is-resizing' : ''}`} style={{ '--queue-width': `${queueWidth}px` } as React.CSSProperties}>
        <aside className="replica-queue-switch" aria-label="业务队列">
          <div className="queue-switch-caption"><span>业务队列</span><small>{isSingleDay ? '当日' : '区间'}</small></div>
          <button type="button" className={`queue-nav-button${queue === 'VISITS' ? ' active' : ''}`} onClick={() => setQueue('VISITS')} aria-pressed={queue === 'VISITS'}>
            <span className="queue-nav-icon"><Stethoscope size={17} /></span>
            <span className="queue-nav-copy"><strong>{metricPeriod}就诊</strong><small>到院 · 处置 · 收费 · 病历</small></span>
          </button>
          <button type="button" className={`queue-nav-button${queue === 'FOLLOW_UPS' ? ' active' : ''}`} onClick={() => setQueue('FOLLOW_UPS')} aria-pressed={queue === 'FOLLOW_UPS'}>
            <span className="queue-nav-icon"><PhoneCall size={17} /></span>
            <span className="queue-nav-copy"><strong>{metricPeriod}回访</strong><small>回访计划与结果登记</small></span>
            {overdueFollowCount > 0 && <em className="queue-nav-badge is-danger">{overdueFollowCount}</em>}
          </button>
          <div className="queue-side-note"><Clock3 size={13} /><span>点击姓名查看档案<br />右侧圆点处理就诊流程</span></div>
          <div
            className="replica-queue-resizer"
            role="separator"
            aria-orientation="vertical"
            aria-label="调整业务队列宽度"
            aria-valuemin={QUEUE_MIN_WIDTH}
            aria-valuemax={QUEUE_MAX_WIDTH}
            aria-valuenow={queueWidth}
            title="拖动调整宽度，双击恢复默认"
            tabIndex={0}
            onPointerDown={(event) => {
              if (window.matchMedia('(max-width: 760px)').matches || event.button !== 0) return;
              event.preventDefault();
              setQueueDrag({ startX: event.clientX, startWidth: queueWidth });
            }}
            onDoubleClick={() => saveQueueWidth(QUEUE_DEFAULT_WIDTH)}
            onKeyDown={(event) => {
              if (event.key === 'ArrowLeft') { event.preventDefault(); saveQueueWidth(queueWidth - 12); }
              if (event.key === 'ArrowRight') { event.preventDefault(); saveQueueWidth(queueWidth + 12); }
              if (event.key === 'Home') { event.preventDefault(); saveQueueWidth(QUEUE_MIN_WIDTH); }
              if (event.key === 'End') { event.preventDefault(); saveQueueWidth(QUEUE_MAX_WIDTH); }
            }}
          ><span /></div>
        </aside>

        <div className="replica-queue-main">
          {queue === 'VISITS' ? <>
            <div className="replica-status-row">
              <div className="replica-status-tabs" role="tablist" aria-label="就诊流程筛选">
                {VISIT_FILTERS.map((filter, index) => <button
                  key={`${filter.key}-${index}`}
                  type="button"
                  role="tab"
                  aria-selected={visitStatus === filter.key}
                  className={visitStatus === filter.key ? 'active' : ''}
                  onClick={() => setVisitStatus(filter.key)}
                ><span>{filter.label}</span><em className={visitStatusCounts[filter.key] ? '' : 'is-zero'}>{visitStatusCounts[filter.key]}</em></button>)}
              </div>
              <div className="replica-create-actions">
                <Button size="sm" variant="primary" icon={<CalendarDays size={13} />} onClick={() => setBookingDraft({})}>创建预约</Button>
                <Button size="sm" variant="primary" icon={<Plus size={13} />} onClick={() => navigate(`/encounters?new=1${filteredVisits.length === 1 ? `&patientId=${encodeURIComponent(filteredVisits[0].patientId)}` : ''}`)}>新建就诊</Button>
              </div>
            </div>

            <div className="replica-filter-row">
              <div className="replica-type-tabs">
                {([['ALL', '全部'], ['NEW', '初诊'], ['FOLLOW_UP', '复诊']] as Array<[VisitTypeFilter, string]>).map(([value, label]) => <button key={value} type="button" className={visitType === value ? 'active' : ''} onClick={() => setVisitType(value)}>{label}</button>)}
              </div>
              <div className="replica-date-range">
                <button className="replica-date-step" type="button" aria-label="前一天" title="向前翻一个日期范围" onClick={() => shiftRange(-1)}><ChevronLeft size={15} /></button>
                <span className="replica-date-label">时间</span>
                <div className="replica-date-fields">
                  <DateTimePicker trigger="input" aria-label="开始日期" value={fromDate} max={toDate || undefined} onChange={setFromDate} />
                  <em>—</em>
                  <DateTimePicker trigger="input" aria-label="结束日期" value={toDate} min={fromDate || undefined} onChange={setToDate} />
                </div>
                <button className="replica-date-step" type="button" aria-label="后一天" title="向后翻一个日期范围" onClick={() => shiftRange(1)}><ChevronRight size={15} /></button>
              </div>
              <div className="replica-doctor-filter">
                <span>医生</span>
                <select aria-label="接诊医生" value={dentistId} onChange={(event) => setDentistId(event.target.value)}>
                  <option value="ALL">全部</option>
                  {dentists.map((user) => <option key={user.id} value={user.id}>{user.name}</option>)}
                </select>
              </div>
              <div className="replica-include-toggles" role="group" aria-label="记录包含范围">
                <span>显示</span>
                <button type="button" className={includeBooked ? 'active' : ''} aria-pressed={includeBooked} onClick={() => setIncludeBooked((value) => !value)} title="是否包含「预约未到」的就诊记录">预约未到</button>
                <button type="button" className={includeRegistered ? 'active' : ''} aria-pressed={includeRegistered} onClick={() => setIncludeRegistered((value) => !value)} title="是否包含「已挂号待接诊」的就诊记录">已挂号</button>
              </div>
            </div>

            {!rangeValid && <div className="replica-range-error">开始日期不能晚于结束日期，请调整日期范围。</div>}
            <div className="replica-table-scroll">
              <table className={`replica-table replica-visits-table${focusedVisit ? ' is-simplified' : ''}`}>
                <thead><tr>
                  <th>患者姓名</th><th className="visit-col-optional">病历号</th><th className="visit-col-optional">手机号</th><th className="visit-col-optional">就诊类型</th><th>预约项目</th><th>预约时间</th><th>医生</th><th>预约备注</th><th>就诊状态</th>
                  {/* 有患者被放大时，下方列表只作信息对照，流程操作统一在上方放大卡片里完成。 */}
                  {!focusedVisit && <><th>到达</th><th>挂号</th><th>处置</th><th>收费</th><th>病历</th><th>预约</th><th>完成</th><th>离店</th><th>删除</th></>}
                </tr></thead>
                <tbody>
                  {focusedVisit && (() => {
                    const patient = patientMap.get(focusedVisit.patientId);
                    const financial = getEncounterFinancialSummary(financialIndex, focusedVisit);
                    const recorded = recordEncounterIds.has(focusedVisit.id);
                    const cancelled = focusedVisit.status === 'CANCELLED';
                    const completed = focusedVisit.status === 'COMPLETED';
                    const arrived = !!focusedVisit.arrivedAt || hasArrived(focusedVisit);
                    const registered = !!focusedVisit.registeredAt;
                    const focusBusy = updatingId === focusedVisit.id;
                    return (
                      <tr className="visit-focus-row">
                        <td colSpan={6}>
                          <div className="visit-focus-card">
                            <div className="visit-focus-main">
                              <span className="visit-focus-flag">当前接诊</span>
                              {patient && (patient.avatar || patient.gender === 'FEMALE' || patient.gender === 'MALE') ? (
                                <img className="visit-focus-avatar" src={patient.avatar || (patient.gender === 'FEMALE' ? femaleAvatar : maleAvatar)} alt="" />
                              ) : (
                                <span className={`visit-focus-avatar visit-focus-avatar-text ${patient?.gender === 'FEMALE' ? 'female' : ''}`}>{patient?.name?.slice(-1) ?? '?'}</span>
                              )}
                              <div className="visit-focus-identity">
                                <button type="button" className="visit-focus-name" onClick={() => navigate(`/patients/${focusedVisit.patientId}`)} title="查看患者档案">
                                  {patient?.name ?? '未知患者'}
                                </button>
                                <span className="visit-focus-sub">
                                  <em>{patient?.chartNo ?? '—'}</em><i>·</i>
                                  <em>{patient?.phone || '未登记手机'}</em><i>·</i>
                                  <em>{VISIT_TYPE_LABELS[focusedVisit.visitType]}</em>
                                </span>
                                <span className="visit-focus-tags">
                                  {cancelled && <em className="is-muted">已取消</em>}
                                  {!cancelled && completed && <em className="is-done">已完成</em>}
                                  {!cancelled && !completed && <em className="is-info">{arrived ? '已到院' : '待到达'}</em>}
                                  {recorded ? <em className="is-done">病历已写</em> : <em className="is-pending">病历待写</em>}
                                  {financial.outstandingFen > 0 && <em className="is-danger">欠费 {formatMoneyFen(financial.outstandingFen)} 元</em>}
                                </span>
                              </div>
                              <dl className="visit-focus-meta">
                                <div><dt>预约项目</dt><dd title={focusedVisit.treatmentTags?.join('、') || focusedVisit.chiefComplaint || ''}>{focusedVisit.treatmentTags?.join('、') || focusedVisit.chiefComplaint || '未填写'}</dd></div>
                                <div><dt>预约时间</dt><dd>{appointmentPeriod(focusedVisit)}</dd></div>
                                <div><dt>医生</dt><dd>{userMap.get(focusedVisit.dentistId) || '未指定'}</dd></div>
                                <div><dt>备注</dt><dd title={focusedVisit.notes || ''}>{focusedVisit.notes || '—'}</dd></div>
                              </dl>
                            </div>
                            <div className="visit-focus-actions">
                              <Button size="sm" variant={arrived ? 'secondary' : 'primary'} disabled={focusBusy} title={arrived ? '撤销到达登记' : '登记到院，进入待接诊'} onClick={() => {
                                if (cancelled) { toast('该就诊已取消，不能登记到达', 'info'); return; }
                                if (arrived) undoStep(focusedVisit, 'ARRIVED');
                                else updateStatus(focusedVisit, 'ARRIVED');
                              }}>{arrived ? '撤销到达' : '到达'}</Button>
                              <Button size="sm" variant="secondary" disabled={focusBusy} title={registered ? '撤销挂号' : '挂号并进入接诊队列'} onClick={() => {
                                if (cancelled) { toast('该就诊已取消，不能挂号', 'info'); return; }
                                if (registered) undoStep(focusedVisit, 'REGISTERED');
                                else markRegistration(focusedVisit);
                              }}>{registered ? '撤销挂号' : '挂号'}</Button>
                              <Button size="sm" variant="primary" onClick={() => {
                                if (cancelled) { toast('该就诊已取消，不能书写病历', 'info'); return; }
                                setRecordEncounter(focusedVisit);
                              }}>{recorded ? '修改病历' : '写病历'}</Button>
                              <Button size="sm" variant="secondary" onClick={() => setPricing({ encounter: focusedVisit, mode: 'TREAT' })}>处置与收费</Button>
                              <Button size="sm" variant="secondary" onClick={() => openPayment(focusedVisit, financial.paid)}>{financial.outstandingFen > 0 ? '继续收款' : '收款'}</Button>
                              <button type="button" className="visit-focus-collapse" onClick={() => setFocusedVisitId(null)}>收起</button>
                            </div>
                          </div>
                        </td>
                      </tr>
                    );
                  })()}
                  {listedVisits.map((encounter) => {
                    const patient = patientMap.get(encounter.patientId);
                    const arrived = !!encounter.arrivedAt || hasArrived(encounter);
                    const registered = !!encounter.registeredAt;
                    const treating = encounter.status === 'IN_PROGRESS';
                    const hasTreatmentRecord = !!encounter.treatment?.trim();
                    const treated = hasTreatmentRecord
                      || (!!encounter.firstConsultAt && encounter.status === 'COMPLETED');
                    const financial = getEncounterFinancialSummary(financialIndex, encounter);
                    const hasCharge = financial.hasCharge;
                    const paid = financial.paid;
                    const billOutstanding = financial.outstandingFen;
                    const awaitingPayment = hasCharge && !paid;
                    const paymentLabel = billOutstanding > 0
                      ? `待收 ${formatMoneyFen(billOutstanding)} 元，前往继续收款`
                      : paid ? '已收费，查看患者收费管理' : '未关联收费，前往划价收费';
                    const recorded = recordEncounterIds.has(encounter.id);
                    const hasAppointment = isPendingAppointment(encounter) || hasOtherPendingAppointment(encounters, encounter);
                    const completed = encounter.status === 'COMPLETED';
                    const left = !!encounter.leftAt;
                    const cancelled = encounter.status === 'CANCELLED';
                    const statusLabel = cancelled ? '已取消'
                      : left ? '已离店'
                        : completed ? '已完成'
                          : awaitingPayment ? '待收费'
                            : paid && hasCharge ? '已收费'
                              : treating ? '接诊中'
                                : arrived ? '已到院' : '未到达';
                    const statusTone = cancelled || left ? 'cancelled'
                      : completed ? 'completed'
                        : awaitingPayment ? 'pending-payment'
                          : paid && hasCharge ? 'paid'
                            : treating ? 'in_progress'
                              : arrived ? 'arrived' : 'booked';
                    const busy = updatingId === encounter.id;
                    return (
                      <tr key={encounter.id} className={`${cancelled ? 'cancelled-row' : ''} visit-row-clickable`.trim()} onClick={(event) => {
                        if ((event.target as HTMLElement).closest('button, a, input, select')) return;
                        setFocusedVisitId(encounter.id);
                      }} title="点击该行，置顶放大查看并快速书写病历">
                        <td className="replica-patient-cell">
                          <div className="replica-patient-inner">
                          {patient && (patient.avatar || patient.gender === 'FEMALE' || patient.gender === 'MALE') ? (
                            <img className="replica-avatar replica-avatar-photo" src={patient.avatar || (patient.gender === 'FEMALE' ? femaleAvatar : maleAvatar)} alt="" />
                          ) : (
                            <span className={`replica-avatar ${patient?.gender === 'FEMALE' ? 'female' : ''}`}>{patient?.name?.slice(-1) ?? '?'}</span>
                          )}
                          <button type="button" onClick={(event) => { event.stopPropagation(); navigate(`/patients/${encounter.patientId}`); }}>{patient?.name ?? '未知患者'}</button>
                          <span className="replica-patient-tags">
                            {billOutstanding > 0 && <em className="replica-patient-tag arrears" title={`欠费 ${formatMoneyFen(billOutstanding)} 元，点击右侧收费继续收款`}>欠费</em>}
                            {hasAppointment && <em className="replica-patient-tag appointment" title="该患者已有待就诊预约">预约</em>}
                            {effectiveTagsForPatient(encounter.patientId).filter((tag) => tag !== '演示数据' && !(billOutstanding > 0 && tag === '欠费')).slice(0, 3).map((tag) => <em key={tag} className={`replica-patient-tag ${patientTagTone(tag)}`} title={tag === '会员' ? '当前有效会员卡' : tag}>{tag.slice(0, 1)}</em>)}
                            {patient && effectiveTagsForPatient(encounter.patientId).filter((tag) => tag !== '演示数据' && !(billOutstanding > 0 && tag === '欠费')).length > 3 && <em className="replica-patient-tag more" title={effectiveTagsForPatient(encounter.patientId).join('、')}>+{effectiveTagsForPatient(encounter.patientId).filter((tag) => tag !== '演示数据' && !(billOutstanding > 0 && tag === '欠费')).length - 3}</em>}
                          </span>
                          {patient?.tags.includes('演示数据') && <em className="demo-flag">演示</em>}
                          </div>
                        </td>
                        <td className="mono-cell visit-col-optional">{patient?.chartNo ?? '—'}</td>
                        <td className="replica-phone-cell visit-col-optional">{patient?.phone || '—'}</td>
                        <td className="visit-col-optional"><span className={`replica-visit-type visit-${encounter.visitType.toLowerCase()}`}>{VISIT_TYPE_LABELS[encounter.visitType]}</span></td>
                        <td><span className="replica-project" title={encounter.treatmentTags?.join('、') || encounter.chiefComplaint || '未填写预约项目'}>{encounter.treatmentTags?.join('、') || encounter.chiefComplaint || '—'}</span></td>
                        <td className="replica-time-cell">{appointmentPeriod(encounter)}</td>
                        <td>{userMap.get(encounter.dentistId) || '—'}</td>
                        <td><span className="replica-note-cell" title={encounter.notes || ''}>{encounter.notes || '—'}</span></td>
                        <td><span className={`replica-status-text status-${statusTone}`}>{statusLabel}</span></td>
                        {!focusedVisit && <>
                        <td className="flow-cell"><FlowDot label={arrived ? '撤销到达' : '到达'} done={arrived} disabled={busy} onClick={() => cancelled ? toast('该就诊已取消，不能撤销到达', 'info') : arrived ? undoStep(encounter, 'ARRIVED') : updateStatus(encounter, 'ARRIVED')} /></td>
                        <td className="flow-cell"><FlowDot label={registered ? '撤销挂号' : '挂号'} done={registered} current={arrived && !registered} disabled={busy} onClick={() => cancelled ? toast('该就诊已取消，不能撤销挂号', 'info') : registered ? undoStep(encounter, 'REGISTERED') : markRegistration(encounter)} /></td>
                        <td className="flow-cell"><FlowDot label={treated ? '已处置，查看患者处置记录' : '开始处置 / 划价'} done={treated} current={treating} disabled={busy} onClick={() => {
                          if (cancelled) { toast('该就诊已取消，不能开始处置', 'info'); return; }
                          if (treated) { navigate(`/patients/${encounter.patientId}?tab=treatments`); return; }
                          setPricing({ encounter, mode: 'TREAT' });
                        }} /></td>
                        <td className="flow-cell"><FlowDot label={paymentLabel} done={paid} warn={billOutstanding > 0} onClick={() => openPayment(encounter, paid)} /></td>
                        <td className="flow-cell"><FlowDot label={recorded ? '查看 / 补写病历' : '未写病历，前往填写'} done={recorded} onClick={() => {
                          if (cancelled) { toast('该就诊已取消，不能书写病历', 'info'); return; }
                          setRecordEncounter(encounter);
                        }} /></td>
                        <td className="flow-cell" onClick={(event) => event.stopPropagation()}><FlowDot label={hasAppointment ? '已有预约，查看预约安排' : '创建下次预约'} done={hasAppointment} appointment onClick={() => {
                          if (hasAppointment) { navigate(`/appointments?patientId=${encodeURIComponent(encounter.patientId)}`); return; }
                          setBookingDraft({ patientId: encounter.patientId, dentistId: encounter.dentistId });
                        }} /></td>
                        <td className="flow-cell" onClick={(event) => event.stopPropagation()}><FlowDot label={completed ? '撤销完成' : !encounter.treatment?.trim() && !financial.hasReceivable ? '请先开具并保存处置项目，再完成本次就诊' : '完成本次就诊'} done={completed} current={treating && (!!encounter.treatment?.trim() || financial.hasReceivable)} disabled={busy || (!completed && arrived && !encounter.treatment?.trim() && !financial.hasReceivable)} onClick={() => cancelled ? toast('该就诊已取消，不能撤销完成', 'info') : completed ? undoStep(encounter, 'COMPLETED') : !arrived ? toast('请先登记到达，再完成本次就诊', 'info') : updateStatus(encounter, 'COMPLETED')} /></td>
                        <td className="flow-cell"><FlowDot label={left ? '撤销离店' : '登记离店'} done={left} current={completed && !left} disabled={busy} onClick={() => cancelled ? toast('该就诊已取消，不能撤销离店', 'info') : left ? undoStep(encounter, 'LEFT') : markLeft(encounter)} /></td>
                        <td className="flow-cell delete-cell"><button type="button" aria-label="取消就诊" title={completed || cancelled ? '已完成或已取消的记录保留审计，不可再取消' : '取消就诊（保留记录）'} onClick={(event) => { event.stopPropagation(); if (completed || cancelled) { toast('已完成或已取消的记录保留审计，不能取消', 'info'); return; } setCancelTarget(encounter); }}><X size={14} strokeWidth={1.8} /></button></td>
                        </>}
                      </tr>
                    );
                  })}
                  {!filteredVisits.length && <tr><td colSpan={focusedVisit ? 6 : 18}>
                    <EmptyState compact icon={<CalendarDays size={25} />} title={visitBase.length ? '当前筛选条件下没有就诊记录' : '这个日期范围还没有就诊安排'} description={patients.length === 0 ? '可先建立患者档案，或载入明确标识的演示病例。' : '可调整日期、医生或就诊类型。'} action={patients.length === 0 ? <Button size="sm" onClick={loadDemo}>载入演示病例</Button> : <Button size="sm" variant="primary" onClick={() => navigate('/appointments?new=1')}>创建预约</Button>} />
                  </td></tr>}
                </tbody>
              </table>
            </div>
            <div className="replica-table-footer"><span>当前显示 <strong>{filteredVisits.length}</strong> / {visitBase.length} 条记录</span><span>{focusedVisit ? '放大卡片里可完成到达、挂号、写病历与处置收费；点“收起”恢复完整流程列' : '点击患者行可置顶放大，在放大卡片里完成到达、挂号、写病历与处置收费'}</span></div>
          </> : <>
            <div className="follow-overview-grid" aria-label="回访状态概览">
              {([
                { key: 'ALL', label: '全部计划', hint: '当前日期范围', icon: <History size={18} /> },
                { key: 'PENDING', label: '待随访', hint: '需要联系患者', icon: <Clock3 size={18} /> },
                { key: 'OVERDUE', label: '已逾期', hint: '优先处理', icon: <AlertTriangle size={18} /> },
                { key: 'DONE', label: '已完成', hint: '已登记回访结果', icon: <CheckCircle2 size={18} /> },
                { key: 'CANCELLED', label: '已取消', hint: '保留计划记录', icon: <Ban size={18} /> },
              ] as const).map((item) => <button
                type="button"
                key={item.key}
                className={`follow-overview-card follow-tone-${item.key.toLowerCase()}${followStatus === item.key ? ' active' : ''}`}
                aria-pressed={followStatus === item.key}
                onClick={() => setFollowStatus(item.key)}
              >
                <span className="follow-overview-icon">{item.icon}</span>
                <span className="follow-overview-copy"><span>{item.label}</span><small>{item.hint}</small></span>
                <strong>{followStatusCounts[item.key]}</strong>
              </button>)}
            </div>
            <div className="follow-list-toolbar">
              <div><strong>{followStatus === 'ALL' ? '回访计划' : FOLLOW_UP_STATUS[followStatus].label}</strong><span>{filteredFollowUps.length} 条记录</span></div>
              <Button size="sm" variant="primary" icon={<PhoneCall size={14} />} onClick={() => navigate('/follow-ups')}>进入随访工作台</Button>
            </div>
            <div className="replica-filter-row">
              <select className="select input-sm" aria-label="回访类型" value={followType} onChange={(event) => setFollowType(event.target.value as 'ALL' | FollowUpType)}>
                <option value="ALL">全部回访类型</option>
                {Object.entries(FOLLOW_UP_TYPE_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
              </select>
              <div className="replica-date-range">
                <button className="replica-date-step" type="button" aria-label="前一天" title="向前翻一个日期范围" onClick={() => shiftRange(-1)}><ChevronLeft size={15} /></button>
                <span className="replica-date-label">时间</span>
                <div className="replica-date-fields">
                  <DateTimePicker trigger="input" aria-label="回访开始日期" value={fromDate} max={toDate || undefined} onChange={setFromDate} />
                  <em>—</em>
                  <DateTimePicker trigger="input" aria-label="回访结束日期" value={toDate} min={fromDate || undefined} onChange={setToDate} />
                </div>
                <button className="replica-date-step" type="button" aria-label="后一天" title="向后翻一个日期范围" onClick={() => shiftRange(1)}><ChevronRight size={15} /></button>
              </div>
              <form className="replica-search" onSubmit={(event) => { event.preventDefault(); setKeyword(keywordInput); }}><Search size={13} /><input value={keywordInput} onChange={(event) => setKeywordInput(event.target.value)} placeholder="姓名/手机号/病历号" aria-label="搜索回访患者" /><button type="submit">查询</button></form>
            </div>
            <div className="follow-card-grid">
              {filteredFollowUps.map((follow) => {
                const patient = patientMap.get(follow.patientId);
                const dueLabel = formatFollowUpTime(follow.dueDate);
                const [dueDay, dueTime] = dueLabel.split(' ');
                const overdue = follow.status === 'OVERDUE' || (follow.status === 'PENDING' && dueDay < today);
                const overdueDays = overdue ? Math.max(0, Math.round((new Date(`${today}T00:00:00`).getTime() - new Date(`${dueDay}T00:00:00`).getTime()) / 86400000)) : 0;
                const statusLabel = overdue ? '已逾期' : FOLLOW_UP_STATUS[follow.status].label;
                const statusTone = overdue ? 'red' : FOLLOW_UP_STATUS[follow.status].tone;
                const followResult = follow.result || follow.cancelReason;
                const avatarPalette = ['#e3f4f1', '#e9f0fa', '#fcf0e2', '#f2ebfa', '#edf4e3'];
                const avatarBg = avatarPalette[(patient?.name.charCodeAt(0) ?? 0) % avatarPalette.length];
                return <article key={follow.id} className={`follow-record-card follow-record-${follow.status.toLowerCase()}${overdue ? ' is-overdue' : ''}`}>
                  <header className="follow-record-head">
                    <div className="follow-record-patient">
                      <span className="follow-record-avatar" style={{ background: avatarBg }}>{patient?.name?.slice(-2) ?? '?'}</span>
                      <div>
                        <button type="button" onClick={() => navigate(`/patients/${follow.patientId}`)}>{patient?.name ?? '未知患者'}</button>
                        <span>{patient?.chartNo || '未记录病历号'}<i>·</i>{patient?.phone || '未记录手机号'}</span>
                      </div>
                    </div>
                    <div className="follow-record-state">
                      <Badge tone={statusTone as never} dot>{statusLabel}</Badge>
                      {overdueDays > 0 && <small>已超过计划 {overdueDays} 天</small>}
                    </div>
                  </header>
                  <div className="follow-record-meta">
                    <span className={`follow-record-date${overdue ? ' overdue' : ''}`}><CalendarDays size={14} /><span>{dueDay}</span>{dueTime && <strong>{dueTime.slice(0, 5)}</strong>}</span>
                    <span className="follow-record-type">{followUpTypeLabel(follow)}</span>
                  </div>
                  <div className="follow-record-content">
                    <div className="follow-record-note">
                      <span>回访备注</span>
                      <p title={follow.note || ''}>{follow.note || '未填写回访备注，可在处理时补充沟通内容。'}</p>
                    </div>
                    {followResult ? <div className={`follow-record-result${follow.status === 'CANCELLED' ? ' cancelled' : ''}`}>
                      {follow.status === 'CANCELLED' ? <Ban size={15} /> : <CheckCircle2 size={15} />}
                      <div><strong>{follow.status === 'CANCELLED' ? '取消原因' : '本次回访结果'}</strong><p title={followResult}>{followResult}</p></div>
                    </div> : ['PENDING', 'OVERDUE'].includes(follow.status) && <div className="follow-record-next"><PhoneCall size={13} /><span>联系患者后，在随访工作台登记本次沟通结果。</span></div>}
                  </div>
                  <footer className="follow-record-foot">
                    <span>{follow.completedAt ? `完成于 ${formatDate(follow.completedAt, true)}` : `更新于 ${formatDate(follow.updatedAt, true)}`}</span>
                    <Button size="sm" variant={follow.status === 'PENDING' || overdue ? 'secondary' : 'ghost'} icon={<PhoneCall size={13} />} onClick={() => navigate('/follow-ups')}>{follow.status === 'PENDING' || overdue ? '处理回访' : '查看记录'}</Button>
                  </footer>
                </article>;
              })}
              {!filteredFollowUps.length && <div className="follow-empty-state"><EmptyState compact icon={<PhoneCall size={27} />} title="当前条件下没有回访计划" description="可调整状态、日期范围或搜索关键词。" action={<Button size="sm" onClick={() => navigate('/follow-ups')}>进入随访与提醒</Button>} /></div>}
            </div>
            <div className="replica-table-footer follow-list-footer"><span>共 {filteredFollowUps.length} 条回访计划</span><span>回访结果请在随访与提醒页登记</span></div>
          </>}
        </div>
      </section>

      <ConfirmDialog open={!!cancelTarget} title="取消本次就诊？" danger confirmText="确认取消" loading={cancelling} onClose={() => setCancelTarget(null)} onConfirm={cancelEncounter}>
        {cancelTarget && <p>将取消 <strong>{patientMap.get(cancelTarget.patientId)?.name ?? '该患者'}</strong> 的本次预约 / 就诊。原始记录和审计日志会保留，已完成或已取消的记录不能再次取消。</p>}
      </ConfirmDialog>

      <TreatmentPricingModal
        open={!!pricing}
        encounter={pricing?.encounter}
        mode={pricing?.mode}
        patient={pricing ? patientMap.get(pricing.encounter.patientId) : undefined}
        onClose={() => setPricing(null)}
        onCharged={(billId) => setCheckoutBillId(billId)}
      />
      <CheckoutModal billId={checkoutBillId} onClose={() => setCheckoutBillId(null)} />

      <AppointmentDrawer
        open={!!bookingDraft}
        patientId={bookingDraft?.patientId}
        initialDentistId={bookingDraft?.dentistId}
        onClose={() => setBookingDraft(null)}
        onSaved={() => setBookingDraft(null)}
      />

      <RecordDrawer
        open={!!recordEncounter}
        encounter={recordEncounter}
        patient={recordEncounter ? patientMap.get(recordEncounter.patientId) : undefined}
        onClose={() => setRecordEncounter(null)}
        onRequestTreatment={(saved) => setPricing({ encounter: saved, mode: 'TREAT' })}
      />
    </div>
  );
}

function ReplicaMetric({ tone, icon, label, value, unit, left, right, onClick, progress, progressLabel }: {
  tone: 'teal' | 'orange' | 'blue' | 'yellow' | 'green';
  icon: React.ReactNode; label: string; value: React.ReactNode; unit: string; left: string; right: string;
  onClick?: () => void;
  progress?: number;
  progressLabel?: string;
}) {
  const valueLength = String(value).length;
  const valueSize = valueLength > 10 ? ' is-very-long' : valueLength > 7 ? ' is-long' : '';
  const content = <>
    <div className="replica-metric-top">
      <span className="replica-metric-label">{label}</span>
      <span className="replica-metric-icon">{icon}</span>
    </div>
    <div className="replica-metric-main">
      <div className={`replica-metric-value${valueSize}`} title={String(value)}>{value}<small>{unit}</small></div>
    </div>
    {progress !== undefined ? <div
      className="replica-metric-progress"
      role="progressbar"
      aria-label={progressLabel}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={progress}
    >
      <span className="replica-progress-track"><i style={{ width: `${Math.max(0, Math.min(100, progress))}%` }} /></span>
      <span>{progressLabel}<b>{progress}%</b></span>
    </div> : null}
    <div className="replica-metric-foot"><span>{left}</span><span>{right}</span></div>
  </>;
  if (onClick) return <button type="button" className={`replica-metric metric-${tone} is-clickable`} onClick={onClick} title={`查看${label}相关记录`}>{content}</button>;
  return <article className={`replica-metric metric-${tone}`}>{content}</article>;
}

function FlowDot({ label, done, current, warn, appointment, disabled, onClick }: {
  label: string; done?: boolean; current?: boolean; warn?: boolean; appointment?: boolean; disabled?: boolean; onClick?: () => void;
}) {
  const state = done ? 'done' : warn ? 'warn' : current ? 'current' : 'todo';
  return <button
    type="button"
    className={`replica-flow-dot flow-${state}`}
    aria-label={label}
    title={label}
    disabled={disabled || !onClick}
    onClick={(event) => { event.stopPropagation(); onClick?.(); }}
  >
    {done || warn ? <Check size={15} strokeWidth={2.8} /> : <Plus size={14} strokeWidth={1.8} />}
  </button>;
}

function appointmentPeriod(encounter: Encounter): string {
  const start = new Date(encounter.scheduledAt);
  if (Number.isNaN(start.getTime())) return encounter.scheduledAt;
  const end = new Date(start.getTime() + (encounter.durationMinutes || 30) * 60_000);
  return `${formatDate(encounter.scheduledAt)} ${formatTime(start.toISOString())} ~ ${formatTime(end.toISOString())}`;
}

function patientTagTone(tag: string): string {
  if (/欠|费|红/.test(tag)) return 'tone-red';
  if (/儿|童|绿/.test(tag)) return 'tone-teal';
  if (/约|橙/.test(tag)) return 'tone-orange';
  if (/老|蓝/.test(tag)) return 'tone-blue';
  return 'tone-gray';
}
