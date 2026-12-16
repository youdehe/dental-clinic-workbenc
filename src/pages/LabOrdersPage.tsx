import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { useNavigate, useSearchParams } from 'react-router-dom';
import {
  AlertTriangle, ArrowRight, CalendarClock, CalendarDays, CalendarPlus, Check, ChevronRight, ClipboardCheck, Clock3, Factory, FileText, Hospital, LayoutGrid,
  List, Minus, Pencil, Plus, RotateCcw, Search, Truck, UsersRound, X, XCircle,
} from 'lucide-react';
import { db } from '@/data/db';
import type { Encounter, LabDeliveryType, LabOrder, LabOrderItem, LabOrderStatus } from '@/domain/types';
import { labOrderDisplayName, labOrderItemTeeth, labOrderItems, labOrderQuantity } from '@/domain/labOrder';
import { Badge, Button, Card, EmptyState, Field, Modal, Metric, Notice, useToast } from '@/components/ui';
import { PatientSelect } from '@/components/PatientSelect';
import { AppointmentDrawer } from '@/components/AppointmentDrawer';
import { LabOrderItemCards } from '@/components/LabOrderItemCards';
import { LabOrderPipeline } from '@/components/LabOrderPipeline';
import { LabOrderItemsEditor, type LabOrderItemsEditorHandle } from '@/components/LabOrderItemsEditor';
import { LabDateValue, LabProgressRecordModal, type LabProgressRecordTarget } from '@/components/LabTaskAnalytics';
import { DateTimePicker } from '@/components/DateTimePicker';
import { useSession } from '@/services/session';
import { ENCOUNTER_STATUS } from '@/domain/labels';
import { dateKeyLocal, formatDate, todayLocal } from '@/services/id';
import {
  LAB_COLOR_SUGGESTIONS, LAB_DELIVERY_LABELS, LAB_MATERIAL_SUGGESTIONS,
  LAB_STATUS_FLOW, LAB_STATUS_LABELS, LAB_STATUS_TONES,
  addLabProgressNote, advanceLabOrder, cancelLabOrder, saveLabOrder,
} from '@/services/labService';
import { labProgressNoticeKind } from '@/services/labNotificationService';

const DELIVERY_TYPES = Object.entries(LAB_DELIVERY_LABELS) as Array<[LabDeliveryType, string]>;

function orderTeethText(order: LabOrder) {
  return labOrderItems(order).map(labOrderItemTeeth).filter(Boolean).join('；');
}

function orderItemValueText(order: LabOrder, field: 'shade' | 'material') {
  return [...new Set(labOrderItems(order).map((item) => item[field]).filter(Boolean))].join('、');
}

function orderDeliveryText(order: Pick<LabOrder, 'deliveryTypes'>) {
  return order.deliveryTypes?.map((type) => LAB_DELIVERY_LABELS[type]).filter(Boolean).join('、') || '';
}
const KANBAN_STATUSES: LabOrderStatus[] = ['DRAFT', 'SENT', 'IN_PRODUCTION', 'READY_FOR_TRY_IN', 'COMPLETED'];
const ACTIVE_STATUSES: LabOrderStatus[] = ['DRAFT', 'SENT', 'IN_PRODUCTION', 'READY_FOR_TRY_IN'];
const STEP_LABELS = ['待寄出', '已送出', '制作中', '待试戴', '已完成'];
const TRY_IN_TREATMENT_TAGS = ['试戴'];

// 流转示意：按加工单登记状态归纳所在环节，加工厂 → 运输 → 诊所。
const FLOW_STAGES: Array<{
  id: 'lab' | 'transit' | 'clinic';
  label: string;
  icon: React.ReactNode;
  hint: string;
  statuses: LabOrderStatus[];
}> = [
  { id: 'lab', label: '加工厂', icon: <Factory size={19} />, hint: '制作中，等待交付', statuses: ['IN_PRODUCTION'] },
  { id: 'transit', label: '运输', icon: <Truck size={19} />, hint: '已寄出，往返在途', statuses: ['SENT'] },
  { id: 'clinic', label: '诊所', icon: <Hospital size={19} />, hint: '待寄出与待试戴', statuses: ['DRAFT', 'READY_FOR_TRY_IN'] },
];

function dateOnly(value?: string) {
  return value ? value.slice(0, 10) : '';
}

function dueInfo(order: LabOrder, today: string) {
  if (!order.expectedAt || order.status === 'COMPLETED' || order.status === 'CANCELLED') return null;
  const expected = dateOnly(order.expectedAt);
  if (expected < today) return { tone: 'red' as const, label: `逾期 ${Math.max(1, Math.round((new Date(`${today}T12:00`).getTime() - new Date(`${expected}T12:00`).getTime()) / 86400000))} 天` };
  if (expected === today) return { tone: 'orange' as const, label: '今天到期' };
  const days = Math.round((new Date(`${expected}T12:00`).getTime() - new Date(`${today}T12:00`).getTime()) / 86400000);
  if (days <= 3) return { tone: 'orange' as const, label: `${days} 天后到期` };
  return null;
}

export function LabOrdersPage({ detailOrderId, onDetailClose }: {
  /** 统计页可只挂载详情弹窗；不传时显示完整技加工总览。 */
  detailOrderId?: string;
  onDetailClose?: () => void;
} = {}) {
  const detailMode = detailOrderId !== undefined;
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const { currentUser } = useSession();
  const { toast } = useToast();
  const orders = useLiveQuery(() => db.labOrders.reverse().sortBy('createdAt'), [], []) ?? [];
  const patients = useLiveQuery(() => db.patients.toArray(), [], []) ?? [];
  const users = useLiveQuery(() => db.users.toArray(), [], []) ?? [];
  const [linkedEncounter, setLinkedEncounter] = useState<Encounter | null>(null);
  const [recordLoading, setRecordLoading] = useState(false);
  const [view, setView] = useState<'board' | 'list'>('board');
  const [keyword, setKeyword] = useState('');
  const [labFilter, setLabFilter] = useState('ALL');
  const [overdueOnly, setOverdueOnly] = useState(false);
  const [dueSoonOnly, setDueSoonOnly] = useState(false);
  const [attentionOnly, setAttentionOnly] = useState(false);
  const [activeOnly, setActiveOnly] = useState(false);
  const [statusFilter, setStatusFilter] = useState<'ALL' | LabOrderStatus>('ALL');
  const [stageStatuses, setStageStatuses] = useState<LabOrderStatus[] | null>(null);
  const [showCancelled, setShowCancelled] = useState(false);
  const [activeStage, setActiveStage] = useState<string | null>(null);
  const kanbanScrollRef = useRef<HTMLDivElement>(null);
  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<LabOrder | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [cancelOpen, setCancelOpen] = useState(false);
  const [cancelReason, setCancelReason] = useState('');
  const [progressNote, setProgressNote] = useState('');
  const [progressRecord, setProgressRecord] = useState<LabProgressRecordTarget | null>(null);
  const [tryInAppointmentTarget, setTryInAppointmentTarget] = useState<{ order: LabOrder; encounter?: Encounter } | null>(null);

  useEffect(() => {
    if (detailMode) setSelectedId(detailOrderId);
  }, [detailMode, detailOrderId]);

  // 铃铛通知通过 ?orderId= 直达；打开后移除参数，避免关闭详情时重复弹出。
  useEffect(() => {
    const targetOrderId = searchParams.get('orderId');
    if (!targetOrderId || !orders.some((order) => order.id === targetOrderId)) return;
    setSelectedId(targetOrderId);
    setProgressRecord(null);
    setCancelOpen(false);
    setCancelReason('');
    setProgressNote('');
    const next = new URLSearchParams(searchParams);
    next.delete('orderId');
    setSearchParams(next, { replace: true });
  }, [searchParams, orders, setSearchParams]);

  // “还有 N 条”进入统一关注列表：逾期、临期和已收到待试戴。
  useEffect(() => {
    if (detailMode || searchParams.get('attention') !== '1') return;
    setKeyword(''); setLabFilter('ALL'); setOverdueOnly(false); setDueSoonOnly(false); setAttentionOnly(true);
    setActiveOnly(false); setStatusFilter('ALL'); setStageStatuses(null); setActiveStage(null); setShowCancelled(false);
    setView('list');
    const next = new URLSearchParams(searchParams);
    next.delete('attention');
    setSearchParams(next, { replace: true });
  }, [detailMode, searchParams, setSearchParams]);

  const today = todayLocal();
  const patientMap = useMemo(() => new Map(patients.map((patient) => [patient.id, patient])), [patients]);
  const userMap = useMemo(() => new Map(users.map((user) => [user.id, user])), [users]);
  const labs = useMemo(() => [...new Set(orders.map((order) => order.labName))].sort(), [orders]);

  const filtered = useMemo(() => {
    const query = keyword.trim().toLowerCase();
    return orders.filter((order) => {
      if (!showCancelled && statusFilter !== 'CANCELLED' && order.status === 'CANCELLED') return false;
      if (statusFilter !== 'ALL' && order.status !== statusFilter) return false;
      if (stageStatuses && !stageStatuses.includes(order.status)) return false;
      if (activeOnly && !ACTIVE_STATUSES.includes(order.status)) return false;
      if (labFilter !== 'ALL' && order.labName !== labFilter) return false;
      if (overdueOnly && dueInfo(order, today)?.tone !== 'red') return false;
      if (dueSoonOnly && dueInfo(order, today)?.tone !== 'orange') return false;
      if (attentionOnly && !labProgressNoticeKind(order, today)) return false;
      if (query) {
        const patient = order.patientId ? patientMap.get(order.patientId) : undefined;
        const itemHaystack = labOrderItems(order).flatMap((item) => [item.itemName, item.category, item.toothCodes, item.toothRange, item.shade, item.material, item.designRequirement, item.note]);
        const haystack = [order.orderNo, order.itemName, order.labName, ...itemHaystack, patient?.name, patient?.chartNo]
          .filter(Boolean).join(' ').toLowerCase();
        if (!haystack.includes(query)) return false;
      }
      return true;
    });
  }, [orders, showCancelled, statusFilter, stageStatuses, activeOnly, labFilter, overdueOnly, dueSoonOnly, attentionOnly, keyword, patientMap, today]);

  const activeOrders = orders.filter((order) => ACTIVE_STATUSES.includes(order.status));
  const overdueCount = activeOrders.filter((order) => dueInfo(order, today)?.tone === 'red').length;
  const dueSoonCount = activeOrders.filter((order) => {
    const info = dueInfo(order, today);
    return info?.tone === 'orange';
  }).length;
  const readyCount = orders.filter((order) => order.status === 'READY_FOR_TRY_IN').length;
  const completedCount = orders.filter((order) => order.status === 'COMPLETED').length;
  const stageCount = (statuses: LabOrderStatus[]) => orders.filter((order) => statuses.includes(order.status)).length;
  const selectedOrder = orders.find((order) => order.id === selectedId);

  useEffect(() => {
    let alive = true;
    const encounterId = selectedOrder?.encounterId;
    setLinkedEncounter(null);
    if (!encounterId) return () => { alive = false; };
    void db.encounters.get(encounterId).then((encounter) => {
      if (alive) setLinkedEncounter(encounter ?? null);
    });
    return () => { alive = false; };
  }, [selectedOrder?.id, selectedOrder?.encounterId]);

  const progressEvents = useLiveQuery(
    () => selectedId ? db.labProgressEvents.where('orderId').equals(selectedId).toArray() : [],
    [selectedId], [],
  ) ?? [];
  const labAppointments = useLiveQuery(
    () => db.encounters.filter((encounter) => !encounter.deletedAt && !!encounter.labOrderId).toArray(),
    [], [],
  ) ?? [];
  const tryInAppointmentMap = useMemo(() => {
    const map = new Map<string, Encounter>();
    for (const encounter of labAppointments) {
      const orderId = encounter.labOrderId!;
      const current = map.get(orderId);
      const rank = (item: Encounter) => item.status === 'CANCELLED' ? 0 : item.status === 'COMPLETED' ? 1 : 2;
      if (!current || rank(encounter) > rank(current) || (rank(encounter) === rank(current) && encounter.scheduledAt > current.scheduledAt)) {
        map.set(orderId, encounter);
      }
    }
    return map;
  }, [labAppointments]);
  const sortedEvents = [...progressEvents].sort((a, b) => b.occurredAt.localeCompare(a.occurredAt) || b.createdAt.localeCompare(a.createdAt));
  const factorySignedAt = progressEvents
    .filter((event) => event.action === 'FACTORY_SIGNED')
    .sort((a, b) => a.occurredAt.localeCompare(b.occurredAt))[0]?.occurredAt;
  const reworkEventCount = progressEvents.filter((event) => event.action === 'REWORK').length;
  const reworkTotal = Math.max(reworkEventCount, selectedOrder?.rework ? 1 : 0);

  const openCreate = () => { setEditing(null); setFormOpen(true); setProgressRecord(null); };
  const openEdit = (order: LabOrder) => {
    setEditing(order);
    setSelectedId(null);
    setCancelOpen(false);
    setCancelReason('');
    setProgressNote('');
    setProgressRecord(null);
    setFormOpen(true);
  };

  const openTryInAppointment = (order: LabOrder) => {
    const existing = tryInAppointmentMap.get(order.id)
      ?? (order.tryInEncounterId ? labAppointments.find((item) => item.id === order.tryInEncounterId) : undefined);
    setTryInAppointmentTarget({
      order,
      encounter: existing && existing.status !== 'CANCELLED' ? existing : undefined,
    });
  };

  const advance = async (order: LabOrder, note?: string) => {
    if (!currentUser) return;
    setBusyId(order.id);
    try {
      const updated = await advanceLabOrder(order.id, currentUser.id, note);
      const flow = LAB_STATUS_FLOW.find((item) => item.next === updated.status);
      toast(` ${updated.orderNo} 已更新为${LAB_STATUS_LABELS[updated.status]}${flow ? `：${flow.actionLabel}` : ''}`);
      setProgressNote('');
      if (updated.status === 'READY_FOR_TRY_IN') {
        const existing = tryInAppointmentMap.get(updated.id);
        setTryInAppointmentTarget({ order: updated, encounter: existing?.status !== 'CANCELLED' ? existing : undefined });
      }
    } catch (error) {
      toast(error instanceof Error ? error.message : '进度更新失败', 'error');
    } finally {
      setBusyId(null);
    }
  };

  const confirmCancel = async () => {
    if (!selectedOrder || !currentUser) return;
    setBusyId(selectedOrder.id);
    try {
      await cancelLabOrder(selectedOrder.id, currentUser.id, cancelReason);
      toast('加工单已取消，原进度记录保留');
      setCancelOpen(false);
      setCancelReason('');
    } catch (error) {
      toast(error instanceof Error ? error.message : '取消失败', 'error');
    } finally {
      setBusyId(null);
    }
  };

  const openLinkedRecord = async (order: LabOrder) => {
    if (!order.encounterId) {
      toast('这张加工单尚未关联具体病历。', 'info');
      return;
    }
    setRecordLoading(true);
    try {
      const encounter = linkedEncounter?.id === order.encounterId
        ? linkedEncounter
        : await db.encounters.get(order.encounterId);
      if (!encounter) throw new Error('关联的就诊病历不存在，可能已被移除。');
      if (!order.patientId) throw new Error('关联病历缺少患者信息，无法打开。');
      navigate(`/patients/${order.patientId}?tab=records&encounterId=${encodeURIComponent(order.encounterId)}`);
      closeDetail();
    } catch (error) {
      toast(error instanceof Error ? error.message : '无法打开关联病历', 'error');
    } finally {
      setRecordLoading(false);
    }
  };

  const closeDetail = () => {
    setSelectedId(null);
    setCancelOpen(false);
    setCancelReason('');
    setProgressNote('');
    setProgressRecord(null);
    onDetailClose?.();
  };

  const openDetail = (order: LabOrder) => {
    setSelectedId(order.id);
    setProgressRecord(null);
    setCancelOpen(false);
    setCancelReason('');
    setProgressNote('');
  };

  const saveNote = async () => {
    if (!selectedOrder || !currentUser || !progressNote.trim()) return;
    setBusyId(selectedOrder.id);
    try {
      await addLabProgressNote(selectedOrder.id, currentUser.id, progressNote);
      toast('进度备注已添加到操作记录');
      setProgressNote('');
    } catch (error) {
      toast(error instanceof Error ? error.message : '备注保存失败', 'error');
    } finally {
      setBusyId(null);
    }
  };

  const hasActiveFilters = !!keyword.trim() || labFilter !== 'ALL' || overdueOnly || dueSoonOnly || attentionOnly || activeOnly || showCancelled || statusFilter !== 'ALL' || !!stageStatuses;
  const resetFilters = () => {
    setKeyword(''); setLabFilter('ALL'); setOverdueOnly(false); setDueSoonOnly(false); setAttentionOnly(false); setActiveOnly(false); setShowCancelled(false);
    setStatusFilter('ALL'); setStageStatuses(null); setActiveStage(null);
  };

  const focusStatusColumn = (status: LabOrderStatus) => {
    window.setTimeout(() => {
      const column = kanbanScrollRef.current?.querySelector<HTMLElement>(`.lab-status-${status.toLowerCase()}`);
      column?.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'center' });
      column?.classList.add('is-highlighted');
      window.setTimeout(() => column?.classList.remove('is-highlighted'), 1300);
    }, 100);
  };

  const applyStageFilter = (stageId: string, statuses: LabOrderStatus[]) => {
    if (activeStage === stageId) {
      setActiveStage(null);
      setStageStatuses(null);
      return;
    }
    setKeyword(''); setLabFilter('ALL'); setOverdueOnly(false); setDueSoonOnly(false); setAttentionOnly(false); setActiveOnly(false);
    setShowCancelled(false); setStatusFilter('ALL');
    setActiveStage(stageId);
    setStageStatuses(statuses);
    setView('board');
    const firstStatus = statuses[0];
    if (firstStatus) focusStatusColumn(firstStatus);
  };

  const applyMetricFilter = (kind: 'ACTIVE' | 'OVERDUE' | 'DUE_SOON' | 'READY') => {
    setKeyword('');
    setLabFilter('ALL');
    setShowCancelled(false);
    setActiveStage(null);
    setStageStatuses(null);
    setAttentionOnly(false);
    setActiveOnly(kind === 'ACTIVE');
    if (kind === 'READY') {
      setOverdueOnly(false);
      setDueSoonOnly(false);
      setStatusFilter('ALL');
      setView('board');
      focusStatusColumn('READY_FOR_TRY_IN');
      return;
    }
    setStatusFilter('ALL');
    setOverdueOnly(kind === 'OVERDUE');
    if (kind !== 'OVERDUE') setOverdueOnly(false);
    if (kind === 'DUE_SOON') {
      // 临期没有独立状态，使用关键词之外的日期快捷筛选。
      setDueSoonOnly(true);
    } else {
      setDueSoonOnly(false);
    }
    if (kind === 'ACTIVE') setStatusFilter('ALL');
    setView(kind === 'ACTIVE' ? 'board' : 'list');
  };

  return (
    <>
      {!detailMode && <div className="page lab-page lab-overview-compact">
      <h1 className="sr-only">技加工总览</h1>
      <Card className="lab-toolbar-card">
        <div className="lab-toolbar">
          <div className="lab-toolbar-filters">
            <div className="search-input lab-search">
              <Search size={15} />
              <input className="input" value={keyword} onChange={(event) => setKeyword(event.target.value)} placeholder="搜索单号、患者、项目或牙位" aria-label="搜索加工单" />
              {keyword && <button type="button" className="lab-search-clear" aria-label="清空搜索" onClick={() => setKeyword('')}><X size={13} /></button>}
            </div>
            <select className="select" value={labFilter} onChange={(event) => setLabFilter(event.target.value)} aria-label="加工所筛选">
              <option value="ALL">全部加工所</option>
              {labs.map((lab) => <option key={lab} value={lab}>{lab}</option>)}
            </select>
            <select className="select lab-status-filter" value={statusFilter} onChange={(event) => {
              const next = event.target.value as 'ALL' | LabOrderStatus;
              setStatusFilter(next); setStageStatuses(null); setActiveStage(null); setActiveOnly(false); setAttentionOnly(false);
              if (next === 'CANCELLED') setShowCancelled(true);
            }} aria-label="加工状态筛选">
              <option value="ALL">全部状态</option>
              {KANBAN_STATUSES.map((status) => <option key={status} value={status}>{LAB_STATUS_LABELS[status]}</option>)}
              <option value="CANCELLED">已取消</option>
            </select>
          </div>
          <div className="lab-toolbar-options">
            <label className={`lab-check-chip${overdueOnly ? ' is-active' : ''}`}><input type="checkbox" checked={overdueOnly} onChange={(event) => { setOverdueOnly(event.target.checked); setAttentionOnly(false); if (event.target.checked) { setDueSoonOnly(false); setActiveOnly(false); } }} /><AlertTriangle size={13} />仅看逾期</label>
            <label className={`lab-check-chip${showCancelled || statusFilter === 'CANCELLED' ? ' is-active' : ''}`}><input type="checkbox" checked={showCancelled || statusFilter === 'CANCELLED'} onChange={(event) => { setShowCancelled(event.target.checked); if (!event.target.checked && statusFilter === 'CANCELLED') setStatusFilter('ALL'); }} />含已取消</label>
            <Button variant="ghost" size="sm" onClick={resetFilters} disabled={!hasActiveFilters}>重置</Button>
          </div>
          <div className="lab-toolbar-actions">
            <div className="lab-view-switch" role="group" aria-label="加工单显示方式">
              <button type="button" className={view === 'board' ? 'active' : ''} aria-pressed={view === 'board'} onClick={() => setView('board')}><LayoutGrid size={13} />进度看板</button>
              <button type="button" className={view === 'list' ? 'active' : ''} aria-pressed={view === 'list'} onClick={() => setView('list')}><List size={13} />列表</button>
            </div>
            <Button variant="primary" size="sm" icon={<Plus size={14} />} onClick={openCreate}>新建加工单</Button>
          </div>
        </div>
      </Card>

      <Card className="lab-flow-card">
        <div className="lab-flow">
          {FLOW_STAGES.map((stage, index) => (
            <React.Fragment key={stage.id}>
              {index > 0 && <span className="lab-flow-connector" aria-hidden="true"><ArrowRight size={15} /></span>}
              <button type="button" className={`lab-flow-stage is-${stage.id}${activeStage === stage.id ? ' is-active' : ''}`} title={`筛选${stage.label}相关加工单，再次点击取消`} aria-pressed={activeStage === stage.id} onClick={() => applyStageFilter(stage.id, stage.statuses)}>
                <span className="lab-flow-icon">{stage.icon}</span>
                <div className="lab-flow-main">
                  <strong>{stage.label}</strong>
                  <span>{stage.hint}</span>
                </div>
                <div className="lab-flow-count"><b>{stageCount(stage.statuses)}</b><em>单</em></div>
              </button>
            </React.Fragment>
          ))}
        </div>
        <p className="lab-flow-note">
          <span>环节按加工单登记状态归纳，仅反映本店操作留痕，不代表物流实时轨迹。</span>
          <span className="lab-flow-done"><Check size={12} />已完成 {completedCount} 单</span>
        </p>
      </Card>

      <div className="metric-grid metric-grid-4">
        <Metric label="加工中" value={activeOrders.length} unit="单" hint="点击查看待寄出至待试戴" active={activeOnly} onClick={() => applyMetricFilter('ACTIVE')} />
        <Metric label="已逾期" value={overdueCount} unit="单" tone={overdueCount ? 'red' : 'green'} hint="点击只看逾期未完成" active={overdueOnly} onClick={() => applyMetricFilter('OVERDUE')} />
        <Metric label="临期 / 今天到期" value={dueSoonCount} unit="单" tone={dueSoonCount ? 'orange' : 'green'} hint="点击查看未来 3 天及今天到期" active={dueSoonOnly} onClick={() => applyMetricFilter('DUE_SOON')} />
        <Metric label="待试戴" value={readyCount} unit="单" tone={readyCount ? 'purple' : 'gray'} hint="点击定位到看板待试戴列" onClick={() => applyMetricFilter('READY')} />
      </div>

      {(hasActiveFilters || filtered.length !== orders.filter((order) => order.status !== 'CANCELLED').length) && <div className="lab-filter-summary" role="status">
        <span>当前显示 <strong>{filtered.length}</strong> / {orders.length} 张加工单</span>
        {activeStage && <em>{FLOW_STAGES.find((stage) => stage.id === activeStage)?.label}环节</em>}
        {activeOnly && <em>加工中</em>}
        {attentionOnly && <em>通知关注：逾期 / 临期 / 待试戴</em>}
        {overdueOnly && <em>已逾期</em>}
        {dueSoonOnly && <em>临期 / 今天到期</em>}
        {statusFilter !== 'ALL' && <em>{statusFilter === 'CANCELLED' ? '已取消' : LAB_STATUS_LABELS[statusFilter]}</em>}
        {labFilter !== 'ALL' && <em>{labFilter}</em>}
        {keyword.trim() && <em>搜索：{keyword.trim()}</em>}
        <button type="button" onClick={resetFilters}>清除筛选<X size={12} /></button>
      </div>}

      {overdueCount > 0 && (
        <Notice tone="orange" icon={<AlertTriangle size={16} />}>
          <strong>{overdueCount} 张加工单已超过预计交付日期。</strong>
          请与加工所确认后更新进度。
          <button className="notice-link" onClick={() => applyMetricFilter('OVERDUE')}>只看逾期</button>
        </Notice>
      )}

      {filtered.length === 0 ? (
        <Card>
          <EmptyState
            icon={<Factory size={30} />}
            title={orders.length ? '没有符合条件的加工单' : '还没有技加工单'}
            description={orders.length ? '请调整加工所、关键词或逾期筛选。' : '新建第一张加工单，记录加工项目、牙位、色号和预计交期，再逐步更新寄出、制作、试戴与完成状态。'}
            action={!orders.length ? <Button variant="primary" icon={<Plus size={14} />} onClick={openCreate}>新建加工单</Button> : undefined}
          />
        </Card>
      ) : view === 'board' ? (
        <div className="lab-kanban-scroll" ref={kanbanScrollRef}>
          <div className="lab-kanban" style={{ minWidth: showCancelled ? 1230 : 1010 }}>
            {KANBAN_STATUSES.map((status) => {
              const items = filtered.filter((order) => order.status === status);
              const flow = LAB_STATUS_FLOW.find((item) => item.status === status);
              return (
                <section key={status} className={`lab-kanban-column lab-status-${status.toLowerCase()}`}>
                  <header>
                    <span className="lab-column-dot" />
                    <strong>{LAB_STATUS_LABELS[status]}</strong>
                    <span>{items.length}</span>
                  </header>
                  <div className="lab-kanban-body">
                    {items.map((order) => {
                      const patient = order.patientId ? patientMap.get(order.patientId) : undefined;
                      const due = dueInfo(order, today);
                      return (
                        <article
                          key={order.id}
                          className="lab-order-card"
                          role="button"
                          tabIndex={0}
                          aria-label={`查看加工单 ${order.orderNo} 详情`}
                          onClick={() => openDetail(order)}
                          onKeyDown={(event) => {
                            if (event.key === 'Enter' || event.key === ' ') {
                              event.preventDefault();
                              openDetail(order);
                            }
                          }}
                        >
                          <div className="lab-order-card-top">
                            <span className="lab-order-no">{order.orderNo}</span>
                            {due && <Badge tone={due.tone}>{due.label}</Badge>}
                          </div>
                          <h3>{labOrderDisplayName(order)}</h3>
                          <div className="lab-order-patient">{patient?.name || '未关联患者'}{patient?.chartNo ? ` · ${patient.chartNo}` : ''}</div>
                          <div className="lab-order-meta">
                            <span>{order.labName}</span>
                            <span>共 {labOrderQuantity(order)} 件</span>
                          </div>
                          {(orderTeethText(order) || orderItemValueText(order, 'shade') || orderItemValueText(order, 'material')) && <div className="lab-order-tags">{orderTeethText(order) && <span>牙位 {orderTeethText(order)}</span>}{orderItemValueText(order, 'shade') && <span>色号 {orderItemValueText(order, 'shade')}</span>}{orderItemValueText(order, 'material') && <span>{orderItemValueText(order, 'material')}</span>}</div>}
                          <div className={`lab-order-due${order.expectedAt ? '' : ' is-missing'}`}><CalendarDays size={12} /><span>预计</span><LabDateValue value={order.expectedAt} missing="未填交期" /></div>
                          {order.status === 'READY_FOR_TRY_IN' && (() => {
                            const appointment = tryInAppointmentMap.get(order.id);
                            return <button type="button" className={`lab-tryin-appointment${appointment && appointment.status !== 'CANCELLED' ? ' is-booked' : ''}`} onClick={(event) => { event.stopPropagation(); openTryInAppointment(order); }}>
                              <CalendarClock size={13} />
                              <span>{appointment && appointment.status !== 'CANCELLED' ? <><LabDateValue value={appointment.scheduledAt} withTime /> · {ENCOUNTER_STATUS[appointment.status]?.label ?? appointment.status}</> : appointment?.status === 'CANCELLED' ? '预约已取消 · 重新预约试戴' : '预约患者到院试戴'}</span>
                            </button>;
                          })()}
                          {flow && <Button
                            size="sm"
                            variant={status === 'DRAFT' ? 'primary' : 'ghost'}
                            className="lab-advance-button"
                            loading={busyId === order.id}
                            onClick={(event) => { event.stopPropagation(); void advance(order); }}
                          >
                            {flow.actionLabel}<ArrowRight size={12} />
                          </Button>}
                          {status === 'COMPLETED' && <div className="lab-completed-mark"><Check size={13} /><span>已完成</span>{order.completedAt && <><span aria-hidden="true">·</span><LabDateValue value={order.completedAt} /></>}</div>}
                          <button type="button" className="lab-order-detail-link" onClick={(event) => { event.stopPropagation(); openDetail(order); }}>查看详情<ChevronRight size={12} /></button>
                        </article>
                      );
                    })}
                    {items.length === 0 && <div className="lab-column-empty"><span>{activeStage || statusFilter !== 'ALL' || overdueOnly || dueSoonOnly ? '当前筛选下暂无单据' : '暂无加工单'}</span>{!hasActiveFilters && status === 'DRAFT' && <button type="button" onClick={openCreate}><Plus size={12} />新建加工单</button>}</div>}
                  </div>
                </section>
              );
            })}
            {showCancelled && (
              <section className="lab-kanban-column lab-status-cancelled">
                <header><span className="lab-column-dot" /><strong>已取消</strong><span>{filtered.filter((order) => order.status === 'CANCELLED').length}</span></header>
                <div className="lab-kanban-body">
                  {filtered.filter((order) => order.status === 'CANCELLED').map((order) => (
                    <article key={order.id} className="lab-order-card cancelled" onClick={() => openDetail(order)}>
                      <span className="lab-order-no">{order.orderNo}</span><h3>{labOrderDisplayName(order)}</h3>
                      <div className="lab-order-patient">{order.patientId ? patientMap.get(order.patientId)?.name || '患者不存在' : '未关联患者'}</div>
                      <div className="lab-cancel-reason">{order.cancelReason || '未填写原因'}</div>
                    </article>
                  ))}
                </div>
              </section>
            )}
          </div>
        </div>
      ) : (
        <Card className="lab-table-card">
          <div className="table-wrap">
            <table className="data-table lab-table">
              <thead><tr><th>加工单号</th><th>患者</th><th>加工项目</th><th>加工所</th><th>数量 / 牙位 / 色号</th><th>预计交期</th><th>当前进度</th><th>操作</th></tr></thead>
              <tbody>
                {filtered.map((order) => {
                  const patient = order.patientId ? patientMap.get(order.patientId) : undefined;
                  const flow = LAB_STATUS_FLOW.find((item) => item.status === order.status);
                  const due = dueInfo(order, today);
                  const currentStep = KANBAN_STATUSES.indexOf(order.status);
                  return (
                    <tr key={order.id} className={order.status === 'CANCELLED' ? 'row-inactive' : ''}>
                      <td><button className="table-primary-link mono" onClick={() => openDetail(order)}>{order.orderNo}</button><div className="cell-secondary lab-order-created"><LabDateValue value={order.createdAt} /> 建单</div></td>
                      <td>{patient ? <button className="table-primary-link" onClick={() => navigate(`/patients/${patient.id}`)}>{patient.name}</button> : '未关联'}<div className="cell-secondary">{patient?.chartNo || '待关联患者'}</div></td>
                      <td><strong>{labOrderDisplayName(order)}</strong><div className="cell-secondary">{labOrderItems(order).map((item) => item.category).filter((value, index, all) => all.indexOf(value) === index).join(' / ')}</div></td>
                      <td>{order.labName}<div className="cell-secondary">{order.labContact || '未留联系方式'}</div></td>
                      <td>共 {labOrderQuantity(order)} 件<div className="cell-secondary">{labOrderItems(order).map((item) => [item.itemName, labOrderItemTeeth(item) && `牙位 ${labOrderItemTeeth(item)}`, item.shade && `色号 ${item.shade}`, item.material].filter(Boolean).join(' · ')).join('；') || '未填牙位/材料/色号'}</div></td>
                      <td className="lab-nowrap"><LabDateValue value={order.expectedAt} missing="未填写" />{due && <div><Badge tone={due.tone}>{due.label}</Badge></div>}</td>
                      <td className="lab-progress-cell">
                        {order.status === 'CANCELLED' ? <Badge tone="gray">已取消</Badge> : <>
                          <Badge tone={LAB_STATUS_TONES[order.status]}>{LAB_STATUS_LABELS[order.status]}</Badge>
                          <div className="lab-mini-progress" aria-label={`进度：${LAB_STATUS_LABELS[order.status]}`}>
                            {STEP_LABELS.map((label, index) => <i key={label} className={index <= currentStep ? 'reached' : ''} title={label} />)}
                          </div>
                        </>}
                      </td>
                      <td><div className="table-actions">
                        {flow && <Button size="sm" variant="primary" loading={busyId === order.id} onClick={() => void advance(order)}>{flow.actionLabel}</Button>}
                        {order.status === 'READY_FOR_TRY_IN' && <Button size="sm" variant={tryInAppointmentMap.get(order.id) ? 'ghost' : 'secondary'} icon={<CalendarPlus size={13} />} onClick={() => openTryInAppointment(order)}>{tryInAppointmentMap.get(order.id) ? '查看 / 改期' : '预约试戴'}</Button>}
                        {!['COMPLETED', 'CANCELLED'].includes(order.status) && <Button size="sm" variant="ghost" icon={<Pencil size={13} />} onClick={() => openEdit(order)}>编辑</Button>}
                        <Button size="sm" variant="link" onClick={() => openDetail(order)}>详情</Button>
                      </div></td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <div className="table-summary"><span>显示 {filtered.length} 张加工单 · 共 {orders.length} 张</span><span>进度按实际操作时间记录，不代表物流轨迹</span></div>
        </Card>
      )}
      </div>}

      <LabOrderFormModal
        open={formOpen}
        order={editing}
        onClose={() => {
          setFormOpen(false);
          // 统计页只挂载详情层；取消编辑后同步移除该层，保证同一单可再次打开。
          if (detailMode) closeDetail();
        }}
        onSaved={(order) => { setFormOpen(false); setSelectedId(order.id); }}
      />

      <LabProgressRecordModal target={progressRecord} onClose={() => setProgressRecord(null)} />

      <AppointmentDrawer
        open={!!tryInAppointmentTarget}
        onClose={() => setTryInAppointmentTarget(null)}
        encounter={tryInAppointmentTarget?.encounter ?? null}
        patientId={tryInAppointmentTarget?.order.patientId}
        labOrderId={tryInAppointmentTarget?.order.id}
        labOrderNo={tryInAppointmentTarget?.order.orderNo}
        initialDentistId={tryInAppointmentTarget?.order.dentistId}
        initialVisitType="FOLLOW_UP"
        initialDurationMinutes={30}
        initialTreatmentTags={TRY_IN_TREATMENT_TAGS}
        initialNotes={tryInAppointmentTarget ? `加工单 ${tryInAppointmentTarget.order.orderNo} · ${labOrderDisplayName(tryInAppointmentTarget.order)}` : undefined}
        onSaved={(encounter) => {
          toast(`试戴预约已保存：${formatDate(encounter.scheduledAt, true)}`);
          setTryInAppointmentTarget(null);
        }}
      />

      <Modal
        open={!!selectedOrder && !progressRecord && !tryInAppointmentTarget}
        onClose={closeDetail}
        title={selectedOrder ? `${selectedOrder.orderNo} · ${labOrderDisplayName(selectedOrder)}` : '加工单详情'}
        description={selectedOrder ? `${selectedOrder.labName} · ${labOrderItems(selectedOrder).length} 个项目 · 共 ${labOrderQuantity(selectedOrder)} 件` : undefined}
        width={780}
        footer={selectedOrder ? <>
          {!['COMPLETED', 'CANCELLED'].includes(selectedOrder.status) && <Button className="lab-cancel-button" onClick={() => setCancelOpen((open) => !open)}><XCircle size={14} />取消加工单</Button>}
          {selectedOrder.encounterId && <Button icon={<FileText size={14} />} loading={recordLoading} onClick={() => void openLinkedRecord(selectedOrder)}>查看关联病历</Button>}
          {!['COMPLETED', 'CANCELLED'].includes(selectedOrder.status) && <Button icon={<Pencil size={14} />} onClick={() => openEdit(selectedOrder)}>编辑</Button>}
          <Button onClick={closeDetail}>关闭</Button>
          {LAB_STATUS_FLOW.some((flow) => flow.status === selectedOrder.status) && <Button
            variant="primary"
            loading={busyId === selectedOrder.id}
            onClick={() => { const flow = LAB_STATUS_FLOW.find((item) => item.status === selectedOrder.status); if (flow) void advance(selectedOrder, progressNote); }}
          >
            {LAB_STATUS_FLOW.find((item) => item.status === selectedOrder.status)?.actionLabel}
          </Button>}
        </> : null}
      >
        {selectedOrder && <div className="lab-detail">
          {cancelOpen && <div className="lab-cancel-panel">
            <strong>确认取消这张加工单？</strong>
            <p>取消后不能继续推进或直接恢复，原进度记录保留。若只是暂停，请先添加备注，不要取消。</p>
            <Field label="取消原因" required><textarea className="textarea" rows={2} value={cancelReason} onChange={(event) => setCancelReason(event.target.value)} placeholder="如：患者取消修复方案、加工单信息错误需重开" /></Field>
            <div className="lab-cancel-actions"><Button size="sm" onClick={() => setCancelOpen(false)}>保留加工单</Button><Button size="sm" variant="danger" loading={busyId === selectedOrder.id} onClick={() => void confirmCancel()}>确认取消</Button></div>
          </div>}

          <div className="lab-detail-status-line">
            <Badge tone={LAB_STATUS_TONES[selectedOrder.status]}>{LAB_STATUS_LABELS[selectedOrder.status]}</Badge>
            {dueInfo(selectedOrder, today) && <Badge tone={dueInfo(selectedOrder, today)!.tone}>{dueInfo(selectedOrder, today)!.label}</Badge>}
            <span className="lab-detail-created">建单 <LabDateValue value={selectedOrder.createdAt} withTime /></span>
          </div>

          {selectedOrder.status !== 'CANCELLED' ? (
            <LabOrderPipeline order={selectedOrder} reworkCount={reworkEventCount} large />
          ) : <Notice tone="gray">该加工单已取消：{selectedOrder.cancelReason || '未填写原因'}。取消时间 <LabDateValue value={selectedOrder.cancelledAt} withTime />。</Notice>}

          <div className="lab-detail-facts">
            <div><span>患者</span><strong>{selectedOrder.patientId ? patientMap.get(selectedOrder.patientId)?.name || '患者不存在' : '未关联'}</strong></div>
            <div><span>门诊号</span><strong>{selectedOrder.patientId ? patientMap.get(selectedOrder.patientId)?.chartNo || '—' : '—'}</strong></div>
            <div><span>关联病历 / 就诊</span><strong>{selectedOrder.encounterId ? linkedEncounter ? <span className="lab-date-fact"><LabDateValue value={linkedEncounter.scheduledAt} withTime /><span>{linkedEncounter.recordWrittenAt ? ' · 已书写病历' : ' · 就诊已关联'}</span></span> : '本次就诊已关联' : '未关联具体病历'}</strong></div>
            <div><span>负责医生</span><strong>{userMap.get(selectedOrder.dentistId ?? '')?.name || '未指定'}</strong></div>
            <div><span>加工所</span><strong>{selectedOrder.labName}</strong></div>
            <div><span>联系方式</span><strong>{selectedOrder.labContact || '未记录'}</strong></div>
            <div><span>预计交期</span><strong><LabDateValue value={selectedOrder.expectedAt} missing="未填写" /></strong></div>
            <div><span>发货形式</span><strong>{orderDeliveryText(selectedOrder) || '未记录'}</strong></div>
            <div><span>项目数量</span><strong>{labOrderItems(selectedOrder).length} 项 / 共 {labOrderQuantity(selectedOrder)} 件</strong></div>
            <div><span>是否返工</span><strong>{reworkTotal ? `${reworkTotal} 次` : '无返工登记'}</strong></div>
            <div><span>寄出时间</span><strong><LabDateValue value={selectedOrder.sentAt} withTime /></strong></div>
            <div><span>加工厂签收</span><strong><LabDateValue value={factorySignedAt} withTime /></strong></div>
            <div><span>诊所收回时间</span><strong><LabDateValue value={selectedOrder.receivedAt} withTime /></strong></div>
            <div><span>完成时间</span><strong><LabDateValue value={selectedOrder.completedAt} withTime /></strong></div>
            <div className="lab-tryin-fact"><span>试戴预约</span><strong>{(() => {
              const appointment = tryInAppointmentMap.get(selectedOrder.id);
              if (!appointment) return '尚未预约';
              return <span className="lab-date-fact"><LabDateValue value={appointment.scheduledAt} withTime /><span> · {ENCOUNTER_STATUS[appointment.status]?.label ?? appointment.status}</span></span>;
            })()}</strong></div>
          </div>
          {selectedOrder.status === 'READY_FOR_TRY_IN' && <div className="lab-tryin-banner">
            <div className="lab-tryin-banner-icon"><CalendarPlus size={19} /></div>
            <div><strong>{tryInAppointmentMap.get(selectedOrder.id) ? '试戴预约已登记' : '修复体已到店，预约患者试戴'}</strong><span>{tryInAppointmentMap.get(selectedOrder.id) ? '可打开预约修改时间、医生或备注；预约不会自动完成加工单。' : '选择到院时间，预约会自动关联该患者、医生和加工单。'}</span></div>
            <Button size="sm" variant="primary" icon={<CalendarClock size={14} />} onClick={() => openTryInAppointment(selectedOrder)}>{tryInAppointmentMap.get(selectedOrder.id) ? '查看 / 改期' : '预约试戴'}</Button>
          </div>}
          <div className="lab-detail-items-head"><strong>加工项目明细</strong><span>每项独立牙位、材料、颜色与制作要求</span></div>
          <LabOrderItemCards items={labOrderItems(selectedOrder)} />
          {selectedOrder.reworkReason && <div className="lab-detail-note lab-rework-detail"><span>返工原因 / 调整内容</span><p>{selectedOrder.reworkReason}</p></div>}
          {selectedOrder.note && <div className="lab-detail-note"><span>跟进备注</span><p>{selectedOrder.note}</p></div>}

          {selectedOrder.sentAt && selectedOrder.status !== 'CANCELLED' && <div className="lab-quality-actions">
            <span>实际节点补登</span>
            <Button size="sm" icon={<ClipboardCheck size={13} />} onClick={() => setProgressRecord({ order: selectedOrder, type: 'FACTORY_SIGNED' })}>登记厂签</Button>
            <Button size="sm" icon={<RotateCcw size={13} />} onClick={() => setProgressRecord({ order: selectedOrder, type: 'REWORK' })}>登记返工</Button>
          </div>}

          {ACTIVE_STATUSES.includes(selectedOrder.status) && <div className="lab-progress-note">
            <Field label="进度备注（可选）" hint="可单独保存物流、返工或沟通记录；点击右下角下一状态按钮时，也会一并保存本条备注。">
              <textarea className="textarea" rows={2} value={progressNote} onChange={(event) => setProgressNote(event.target.value)} placeholder="填写快递单号、返工说明、试戴结果等需要留痕的信息" />
            </Field>
            <div className="lab-note-actions"><Button size="sm" loading={busyId === selectedOrder.id} disabled={!progressNote.trim()} onClick={() => void saveNote()}>仅保存备注</Button></div>
          </div>}

          <div className="lab-history">
            <h3><Clock3 size={14} />进度记录 <span>{sortedEvents.length}</span></h3>
            {sortedEvents.length ? sortedEvents.map((event) => (
              <div className="lab-history-item" key={event.id}>
                <span className="lab-history-dot" />
                <div>
                  <div className="lab-history-title">{progressActionLabel(event.action, event.fromStatus, event.toStatus)}</div>
                  <div className="lab-history-meta"><LabDateValue value={event.occurredAt} withTime /> · {userMap.get(event.operatorId)?.name || '已停用/未知员工'}</div>
                  {event.note && <p>{event.note}</p>}
                </div>
              </div>
            )) : <div className="cell-secondary">暂无进度记录</div>}
          </div>
        </div>}
      </Modal>
    </>
  );
}

function progressActionLabel(action: string, from?: LabOrderStatus, to?: LabOrderStatus) {
  if (action === 'CREATED') return '建立加工单';
  if (action === 'FACTORY_SIGNED') return '登记加工厂签收';
  if (action === 'REWORK') return '登记返工';
  if (action === 'NOTE') return '添加进度备注';
  if (action === 'CANCELLED') return `取消加工单${from ? `（原状态：${LAB_STATUS_LABELS[from]}）` : ''}`;
  return from && to ? `${LAB_STATUS_LABELS[from]} → ${LAB_STATUS_LABELS[to]}` : '进度更新';
}

export function LabOrderFormModal({
  open, order, presetPatientId, presetEncounterId, presetDentistId, presetTeeth, backdropClassName, onClose, onSaved,
}: {
  open: boolean;
  order: LabOrder | null;
  backdropClassName?: string;
  /** 从病历新建加工单时，自动带入病历中各牙位行的选择，仍可修改。 */
  presetTeeth?: string[];
  /** 在患者详情页新建时直接带入该患者，避免二次选择 */
  presetPatientId?: string;
  /** 从电子病历进入时锁定本次就诊，确保加工单与病历使用同一条就诊关联。 */
  presetEncounterId?: string;
  /** 病历中尚未保存的负责医生也可直接带入加工单。 */
  presetDentistId?: string;
  onClose: () => void;
  onSaved: (order: LabOrder) => void;
}) {
  const { currentUser } = useSession();
  const { toast } = useToast();
  const [patientId, setPatientId] = useState<string | undefined>();
  const [encounterId, setEncounterId] = useState<string | undefined>();
  const [dentistId, setDentistId] = useState<string | undefined>();
  const [labName, setLabName] = useState('');
  const [labContact, setLabContact] = useState('');
  const [deliveryTypes, setDeliveryTypes] = useState<LabDeliveryType[]>([]);
  const [rework, setRework] = useState(false);
  const [reworkReason, setReworkReason] = useState('');
  const [expectedAt, setExpectedAt] = useState('');
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const [initialItems, setInitialItems] = useState<LabOrderItem[]>([]);
  const [fieldErrors, setFieldErrors] = useState<{ labName?: string; reworkReason?: string }>({});
  const [saving, setSaving] = useState(false);
  const labNameRef = useRef<HTMLInputElement>(null);
  const itemsEditorRef = useRef<LabOrderItemsEditorHandle>(null);
  const reworkReasonRef = useRef<HTMLTextAreaElement>(null);
  const reworkEvents = useLiveQuery(
    () => order?.id ? db.labProgressEvents.where('orderId').equals(order.id).filter((event) => event.action === 'REWORK').toArray() : [],
    [order?.id], [],
  ) ?? [];
  const hasReworkHistory = reworkEvents.length > 0 || Boolean(order?.rework);
  const users = useLiveQuery(() => db.users.toArray(), [], []) ?? [];
  const activeFactories = useLiveQuery(() => db.labFactories.filter((factory) => factory.active).toArray(), [], []) ?? [];
  const encounters = useLiveQuery(() => patientId ? db.encounters.where('patientId').equals(patientId).reverse().sortBy('scheduledAt') : [], [patientId], []) ?? [];

  useEffect(() => {
    if (!open) return;
    setPatientId(order?.patientId ?? presetPatientId);
    setEncounterId(order?.encounterId ?? presetEncounterId);
    setDentistId(order?.dentistId ?? presetDentistId ?? (currentUser && ['DENTIST', 'ADMIN'].includes(currentUser.role) ? currentUser.id : undefined));
    setLabName(order?.labName ?? '');
    setLabContact(order?.labContact ?? '');
    setInitialItems(order ? labOrderItems(order) : []);
    setDeliveryTypes(order?.deliveryTypes ?? []);
    setRework(Boolean(order?.rework));
    setReworkReason(order?.reworkReason ?? '');
    setExpectedAt(order?.expectedAt ? dateOnly(order.expectedAt) : '');
    setNote(order?.note ?? '');
    setError('');
    setFieldErrors({});
    // 仅打开或切换单据时初始化；会话恢复和实时查询更新不能清空未保存的项目与图片。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, order?.id, presetPatientId, presetEncounterId, presetDentistId]);

  useEffect(() => {
    if (!open || order || presetDentistId) return;
    const defaultDentist = currentUser && ['DENTIST', 'ADMIN'].includes(currentUser.role) ? currentUser.id : undefined;
    if (defaultDentist) setDentistId((current) => current ?? defaultDentist);
  }, [open, order, currentUser, presetDentistId]);

  // 逐项校验，命中第一个错误时直接把焦点移到对应输入框。
  const validate = () => {
    const next: typeof fieldErrors = {};
    if (!labName.trim()) next.labName = '请填写加工所或技工室名称';
    if (rework && !reworkReason.trim() && !hasReworkHistory) next.reworkReason = '请填写返工原因或设计调整要求';
    setFieldErrors(next);
    if (next.labName) labNameRef.current?.focus();
    else if (next.reworkReason) reworkReasonRef.current?.focus();
    return Object.keys(next).length === 0;
  };

  const submit = async () => {
    if (saving || !validate()) return;
    const items = itemsEditorRef.current?.commit();
    if (!items?.length) return;
    setSaving(true); setError('');
    try {
      const saved = await saveLabOrder({
        id: order?.id, patientId, encounterId, dentistId,
        labName, labContact, items, deliveryTypes,
        rework: rework || hasReworkHistory, reworkReason,
        expectedAt: expectedAt || undefined, note,
      }, currentUser!.id);
      toast(order
        ? '加工单已更新'
        : presetEncounterId
          ? '加工单已建立并关联本次病历'
          : '加工单已建立，可在进度看板确认送出');
      onSaved(saved);
    } catch (submitError) {
      setError(submitError instanceof Error ? submitError.message : '保存失败');
    } finally {
      setSaving(false);
    }
  };

  const setExpectedInDays = (days: number) => {
    const date = new Date(`${todayLocal()}T12:00`);
    date.setDate(date.getDate() + days);
    setExpectedAt(dateKeyLocal(date));
  };

  return <Modal
    open={open}
    onClose={onClose}
    title={order ? `编辑 ${order.orderNo}` : presetEncounterId ? '添加加工单' : '新建技加工单'}
    description={presetEncounterId
      ? `加工单将自动关联本次患者、就诊与电子病历${presetTeeth?.length ? `；牙位已按病历自动带入（${presetTeeth.join('、')}），可直接修改` : ''}；保存后可在病历底部和技加工模块查看。`
      : '带 * 为必填项；患者可暂不关联，后续在就诊或资料核对时补充。'}
    width={940}
    className="lab-order-modal"
    backdropClassName={backdropClassName}
    footer={<>
      <span className="lab-form-footer-hint"><em>*</em> 为必填项 · Ctrl / ⌘ + Enter 快速保存</span>
      <Button onClick={onClose}>取消</Button>
      <Button variant="primary" loading={saving} onClick={() => void submit()}>{order ? '保存修改' : '建立加工单'}</Button>
    </>}
  >
    <div
      className="lab-order-form"
      onKeyDown={(event) => {
        if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') { event.preventDefault(); void submit(); }
      }}
    >
      {error && <Notice tone="red">{error}</Notice>}

      <section className="lab-form-section">
        <header className="lab-form-section-head">
          <UsersRound size={14} /><strong>患者与归属</strong><span>可暂不关联患者</span>
        </header>
        <div className="form-grid lab-patient-grid">
          <Field label="关联患者" hint={presetEncounterId ? '由本次电子病历自动带入' : undefined}>
            <PatientSelect value={patientId} disabled={!!presetEncounterId} onChange={(value) => { setPatientId(value); setEncounterId(undefined); }} allowEmpty listOnEmpty={false} />
          </Field>
          <Field label="负责医生">
            <select className="select" value={dentistId ?? ''} onChange={(event) => setDentistId(event.target.value || undefined)}><option value="">未指定</option>{users.filter((user) => ['DENTIST', 'ADMIN'].includes(user.role)).map((user) => <option key={user.id} value={user.id}>{user.name}</option>)}</select>
          </Field>
          {patientId && <Field label="关联就诊（可选）" className="span-2" hint={presetEncounterId ? '已锁定为本次病历对应的就诊' : undefined}>
            <select className="select" value={encounterId ?? ''} disabled={!!presetEncounterId} onChange={(event) => setEncounterId(event.target.value || undefined)}>
              <option value="">不关联具体就诊</option>
              {encounters.map((encounter) => <option key={encounter.id} value={encounter.id}>{formatDate(encounter.scheduledAt, true)}</option>)}
            </select>
          </Field>}
        </div>
      </section>

      <section className="lab-form-section">
        <header className="lab-form-section-head">
          <Factory size={14} /><strong>加工所与发送资料</strong><span>整张加工单共用；每个修复体在下方逐项添加</span>
        </header>
        <div className="form-grid lab-content-grid">
          <Field label="加工所" required error={fieldErrors.labName} hint={activeFactories.length ? '可选择已建档加工厂，也可直接输入新名称' : undefined}>
            <input
              ref={labNameRef}
              className="input"
              list="lab-factory-options"
              value={labName}
              onChange={(event) => { setLabName(event.target.value); if (fieldErrors.labName) setFieldErrors((prev) => ({ ...prev, labName: undefined })); }}
              onBlur={() => setFieldErrors((prev) => ({ ...prev, labName: labName.trim() ? undefined : '请填写加工所或技工室名称' }))}
              placeholder="加工所 / 技工室名称"
            />
            <datalist id="lab-factory-options">
              {activeFactories.map((factory) => <option key={factory.id} value={factory.name} />)}
            </datalist>
          </Field>
          <Field label="联系方式">
            <input className="input" value={labContact} onChange={(event) => setLabContact(event.target.value)} placeholder="联系人、电话或微信（选填）" />
          </Field>
          <Field label="发货形式" hint="可多选：模型、口扫数据等">
            <div className="lab-delivery-options">
              {DELIVERY_TYPES.map(([value, label]) => <button
                key={value}
                type="button"
                aria-pressed={deliveryTypes.includes(value)}
                className={deliveryTypes.includes(value) ? 'active' : ''}
                onClick={() => setDeliveryTypes((current) => current.includes(value) ? current.filter((item) => item !== value) : [...new Set([...current, value])])}
              >
                {deliveryTypes.includes(value) && <Check size={11} />}{label}
              </button>)}
            </div>
          </Field>
        </div>
      </section>

      <LabOrderItemsEditor
        key={order?.id ?? `new-${open ? 'open' : 'closed'}`}
        ref={itemsEditorRef}
        initialItems={initialItems}
        initialTeeth={presetTeeth}
      />

      <section className="lab-form-section">
        <header className="lab-form-section-head">
          <RotateCcw size={14} /><strong>整单返工状态</strong><span>返工进度与任务统计按整张加工单留痕</span>
        </header>
        <div className="form-grid">
          <Field label="是否返工 / 重做" className="span-3">
            <div className="lab-rework-control">
              <button
                type="button"
                role="switch"
                aria-checked={rework || hasReworkHistory}
                disabled={hasReworkHistory}
                className={`lab-rework-switch${rework || hasReworkHistory ? ' active' : ''}`}
                onClick={() => {
                  const next = !rework;
                  setRework(next);
                  if (!next) setReworkReason('');
                  if (fieldErrors.reworkReason) setFieldErrors((prev) => ({ ...prev, reworkReason: undefined }));
                }}
              >
                <RotateCcw size={14} />
                {hasReworkHistory ? `已有返工记录${reworkEvents.length ? ` · ${reworkEvents.length} 次` : ''}` : rework ? '本单为返工 / 重做单' : '首次加工单'}
              </button>
              {hasReworkHistory && <span>历史返工不可改为“否”；后续请在加工单详情中“登记返工”，次数会进入任务统计。</span>}
            </div>
          </Field>
          {(rework || hasReworkHistory) && <Field label="返工原因 / 调整内容" className="span-3" required={rework && !hasReworkHistory} error={fieldErrors.reworkReason}>
            <textarea
              ref={reworkReasonRef}
              className="textarea"
              rows={2}
              value={reworkReason}
              onChange={(event) => { setReworkReason(event.target.value); if (fieldErrors.reworkReason) setFieldErrors((prev) => ({ ...prev, reworkReason: undefined })); }}
              placeholder={hasReworkHistory ? '可补充本次返工的原因或处理结果；不填则保留已有原因与进度记录' : '请填写返工原因、需修改的位置及重新制作要求'}
            />
          </Field>}
        </div>
      </section>

      <section className="lab-form-section">
        <header className="lab-form-section-head">
          <CalendarDays size={14} /><strong>交付与跟进</strong><span>交期用于逾期与临期提醒</span>
        </header>
        <div className="form-grid">
          <Field label="预计交付日期">
            <div className="lab-form-date">
              <DateTimePicker className="input" trigger="input" value={expectedAt} onChange={(next) => setExpectedAt(next)} />
              <div className="lab-form-date-quick">
                {[3, 7, 14].map((days) => (
                  <button key={days} type="button" onClick={() => setExpectedInDays(days)}>{days} 天后</button>
                ))}
                {expectedAt && <button type="button" className="is-clear" onClick={() => setExpectedAt('')}>清除</button>}
              </div>
            </div>
          </Field>
          <Field label="跟进备注" className="span-2">
            <input className="input" value={note} onChange={(event) => setNote(event.target.value)} placeholder="快递单号、沟通结果等其他备注（设计要求请填上方专用栏）" />
          </Field>
        </div>
      </section>
    </div>
  </Modal>;
}

export default LabOrdersPage;
