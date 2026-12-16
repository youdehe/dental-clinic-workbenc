import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  CalendarClock, CalendarDays, ChevronDown, ChevronLeft, ChevronRight,
  Download, History, LoaderCircle, Plus, Search, Tags,
  ShieldAlert, Tag, UsersRound, X,
} from 'lucide-react';
import femaleAvatar from '@/assets/patient-female.png';
import maleAvatar from '@/assets/patient-male.png';
import { getAiPreferences } from '@/services/aiAssistantService';
import { db } from '@/data/db';
import { ageFromBirthDate, dateKeyLocal, formatDate, todayLocal } from '@/services/id';
import { GENDER_LABELS } from '@/domain/labels';
import { Button, ConfirmDialog, EmptyState, Field, Modal, useToast } from '@/components/ui';
import { PatientFormModal } from '@/components/PatientFormModal';
import { AppointmentDrawer } from '@/components/AppointmentDrawer';
import { QuickRegistrationModal } from '@/components/QuickRegistrationModal';
import { TreatmentPricingModal } from '@/components/TreatmentPricingModal';
import { CheckoutModal } from '@/pages/CheckoutPage';
import { RecordDrawer } from '@/components/RecordDrawer';
import { DateTimePicker } from '@/components/DateTimePicker';
import { exportPatientsCsv } from '@/services/exportService';
import { addPatientsToTagGroup, archivePatient, getRecentPatientIds, rememberRecentPatient, removeRecentPatient } from '@/services/patientService';
import { getNextAppointment } from '@/services/appointmentStatusService';
import { patientEffectiveTags } from '@/services/membershipTagService';
import { buildFinancialLinkIndex, preferredCheckoutBillId } from '@/services/clinicalFinancialLinkService';
import { useSession } from '@/services/session';
import type { Encounter, Patient } from '@/domain/types';

type GroupKey = string;
type CreatedRange = 'ALL' | 'TODAY' | '7' | '30';

const REFERENCE_TAG_GROUPS = ['会员', '种植', '正畸', 'A类', 'B类', 'C类', 'D类', '活动'];
const CUSTOM_GROUPS_KEY = 'clinic.patientCustomGroups';
const FILTER_PARAM_KEYS = ['q', 'group', 'gender', 'createdRange', 'from', 'to', 'arrears', 'page', 'pageSize'] as const;

function readCustomGroups(): string[] {
  try {
    const value = JSON.parse(localStorage.getItem(CUSTOM_GROUPS_KEY) ?? '[]');
    return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string' && !!item.trim()).slice(0, 50) : [];
  } catch {
    return [];
  }
}

export function PatientsPage() {
  const navigate = useNavigate();
  const { currentUser, can } = useSession();
  const canDeletePatient = can('action.patientDelete');
  const { toast } = useToast();
  const [params, setParams] = useSearchParams();
  const globalQuery = params.get('q') ?? '';
  const [keyword, setKeyword] = useState(globalQuery);
  const [searchInput, setSearchInput] = useState(globalQuery);
  const [gender, setGender] = useState(params.get('gender') || 'ALL');
  const requestedRange = params.get('createdRange') || 'ALL';
  const [createdRange, setCreatedRange] = useState<CreatedRange>(['ALL', 'TODAY', '7', '30'].includes(requestedRange) ? requestedRange as CreatedRange : 'ALL');
  const [createdFrom, setCreatedFrom] = useState(params.get('from') || '');
  const [createdTo, setCreatedTo] = useState(params.get('to') || '');
  const [showMoreFilters, setShowMoreFilters] = useState(!['', 'ALL'].includes(params.get('gender') || ''));
  const [showSmartGroups, setShowSmartGroups] = useState(false);
  const [arrearsOnly, setArrearsOnly] = useState(params.get('arrears') === '1');
  const [batchMenuOpen, setBatchMenuOpen] = useState(false);
  const batchMenuRef = useRef<HTMLDivElement>(null);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [jumpPage, setJumpPage] = useState('');
  const [group, setGroup] = useState<GroupKey>(params.get('group') || 'all');
  const [page, setPage] = useState(Math.max(1, Number(params.get('page')) || 1));
  const [pageSize, setPageSize] = useState([20, 50, 100].includes(Number(params.get('pageSize'))) ? Number(params.get('pageSize')) : 20);
  const [customGroups, setCustomGroups] = useState<string[]>(readCustomGroups);
  const [groupModalOpen, setGroupModalOpen] = useState(false);
  const [groupName, setGroupName] = useState('');
  const [groupSaving, setGroupSaving] = useState(false);
  const filterSignature = [
    params.get('q') ?? '', params.get('group') ?? '', params.get('gender') ?? '',
    params.get('createdRange') ?? '', params.get('from') ?? '', params.get('to') ?? '',
    params.get('arrears') ?? '',
  ].join('|');
  const previousFilterSignature = useRef(filterSignature);
  const [formOpen, setFormOpen] = useState(false);
  const [bookingPatient, setBookingPatient] = useState<Patient | null>(null);
  const [recordPatient, setRecordPatient] = useState<{ patient: Patient; encounter: Encounter } | null>(null);
  const [pricingPatient, setPricingPatient] = useState<{ patient: Patient; encounter: Encounter; mode: 'TREAT' | 'CHARGE' } | null>(null);
  const [checkoutBillId, setCheckoutBillId] = useState<string | null>(null);
  const [registerPatient, setRegisterPatient] = useState<Patient | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<Patient | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [recentIds, setRecentIds] = useState<string[]>(() => getRecentPatientIds());

  const patientQuery = useLiveQuery(() => db.patients.filter((p) => !p.deletedAt && p.status !== 'MERGED').toArray(), [], undefined);
  const patients = patientQuery ?? [];
  const recentPatients = useMemo(() => recentIds
    .map((id) => patients.find((patient) => patient.id === id))
    .filter((patient): patient is Patient => !!patient), [recentIds, patients]);
  const encounters = useLiveQuery(() => db.encounters.toArray(), [], []) ?? [];
  const memberships = useLiveQuery(() => db.memberships.toArray(), [], []) ?? [];
  const users = useLiveQuery(() => db.users.toArray(), [], []) ?? [];
  const creatorAudits = useLiveQuery(() => db.auditEvents
    .filter((event) => event.action === 'CREATE' && event.entityType === 'Patient')
    .toArray(), [], []) ?? [];
  const followUps = useLiveQuery(() => db.followUps.filter((follow) => ['PENDING', 'OVERDUE'].includes(follow.status)).toArray(), [], []) ?? [];
  const receivables = useLiveQuery(() => db.receivables.toArray(), [], []) ?? [];
  const financialIndex = useMemo(() => buildFinancialLinkIndex(receivables), [receivables]);
  const firstVisitAtByPatient = useMemo(() => {
    const firstVisit = new Map<string, string>();
    encounters.forEach((encounter) => {
      if (encounter.deletedAt || !['ARRIVED', 'IN_PROGRESS', 'COMPLETED'].includes(encounter.status)) return;
      const visitedAt = encounter.arrivedAt ?? encounter.scheduledAt;
      const current = firstVisit.get(encounter.patientId);
      if (!current || visitedAt < current) firstVisit.set(encounter.patientId, visitedAt);
    });
    return firstVisit;
  }, [encounters]);
  const lastVisitAtByPatient = useMemo(() => {
    const lastVisit = new Map<string, string>();
    encounters.forEach((encounter) => {
      if (encounter.deletedAt || !['ARRIVED', 'IN_PROGRESS', 'COMPLETED'].includes(encounter.status)) return;
      const visitedAt = encounter.completedAt ?? encounter.arrivedAt ?? encounter.scheduledAt;
      const current = lastVisit.get(encounter.patientId);
      if (!current || visitedAt > current) lastVisit.set(encounter.patientId, visitedAt);
    });
    return lastVisit;
  }, [encounters]);
  const today = todayLocal();
  const membershipsByPatient = useMemo(() => {
    const map = new Map<string, typeof memberships>();
    memberships.forEach((card) => {
      const list = map.get(card.patientId) ?? [];
      list.push(card);
      map.set(card.patientId, list);
    });
    return map;
  }, [memberships]);
  const effectiveTagsByPatient = useMemo(() => new Map(patients.map((patient) => [
    patient.id,
    patientEffectiveTags(patient, membershipsByPatient.get(patient.id), today),
  ])), [patients, membershipsByPatient, today]);
  const nextAppointmentAtByPatient = useMemo(() => {
    const nextAppointment = new Map<string, string>();
    patients.forEach((patient) => {
      const next = getNextAppointment(encounters, patient.id, today);
      if (next) nextAppointment.set(patient.id, next.scheduledAt);
    });
    return nextAppointment;
  }, [encounters, patients, today]);
  const latestEncounterByPatient = useMemo(() => {
    const latest = new Map<string, Encounter>();
    encounters.forEach((encounter) => {
      if (encounter.deletedAt || encounter.status === 'CANCELLED') return;
      const current = latest.get(encounter.patientId);
      // 优先取已到院的就诊，避免把尚未到店的预约当作本次病历。
      const ranked = encounter.status !== 'BOOKED';
      const currentRanked = current ? current.status !== 'BOOKED' : false;
      if (!current || (ranked && !currentRanked) || (ranked === currentRanked && encounter.scheduledAt > current.scheduledAt)) {
        latest.set(encounter.patientId, encounter);
      }
    });
    return latest;
  }, [encounters]);
  const creatorNameByPatient = useMemo(() => {
    const names = new Map<string, string>();
    const userNames = new Map(users.map((user) => [user.id, user.name]));
    const auditCreator = new Map(creatorAudits.map((event) => [event.entityId, event.actorId]));
    patients.forEach((patient) => {
      const actorId = patient.createdBy ?? auditCreator.get(patient.id);
      if (actorId && userNames.has(actorId)) names.set(patient.id, userNames.get(actorId)!);
    });
    return names;
  }, [users, creatorAudits, patients]);

  useEffect(() => {
    if (params.get('new') === '1') {
      setFormOpen(true);
      params.delete('new');
      setParams(params, { replace: true });
    }
  }, [params, setParams]);

  // 个人默认筛选只用于“无任何筛选条件”的直接进入；外部下钻和明确搜索始终优先。
  useEffect(() => {
    if (!currentUser || params.toString()) return;
    let active = true;
    void getAiPreferences(currentUser.id).then((preferences) => {
      if (!active) return;
      const filters = preferences.defaultFilters.patient;
      const defaults = new URLSearchParams();
      if (filters.q) defaults.set('q', filters.q);
      if (filters.gender && filters.gender !== 'ALL') defaults.set('gender', filters.gender);
      if (filters.createdRange && filters.createdRange !== 'ALL') defaults.set('createdRange', filters.createdRange);
      if (filters.arrears) defaults.set('arrears', '1');
      if ([...defaults.keys()].length) setParams(defaults, { replace: true });
    });
    return () => { active = false; };
  }, [currentUser?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    setKeyword(globalQuery);
    setSearchInput(globalQuery);
    setGender(params.get('gender') || 'ALL');
    const nextRange = params.get('createdRange') || 'ALL';
    setCreatedRange(['ALL', 'TODAY', '7', '30'].includes(nextRange) ? nextRange as CreatedRange : 'ALL');
    setCreatedFrom(params.get('from') || '');
    setCreatedTo(params.get('to') || '');
    setGroup(params.get('group') || 'all');
    setArrearsOnly(params.get('arrears') === '1');
    setPage(Math.max(1, Number(params.get('page')) || 1));
    const nextSize = Number(params.get('pageSize'));
    setPageSize([20, 50, 100].includes(nextSize) ? nextSize : 20);
    if (previousFilterSignature.current !== filterSignature) {
      setSelectedIds([]);
      previousFilterSignature.current = filterSignature;
    }
    // 地址是已应用筛选条件的来源；page/pageSize 单独变化时保留跨页勾选。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [params, filterSignature]);

  const dateRangeInvalid = !!createdFrom && !!createdTo && createdFrom > createdTo;
  const hasActiveFilters = !!keyword.trim() || gender !== 'ALL' || createdRange !== 'ALL' || !!createdFrom || !!createdTo || group !== 'all' || arrearsOnly;
  const hasPendingSearch = searchInput !== keyword;

  useEffect(() => {
    if (!batchMenuOpen) return;
    const closeOnOutsideClick = (event: MouseEvent) => {
      if (!batchMenuRef.current?.contains(event.target as Node)) setBatchMenuOpen(false);
    };
    document.addEventListener('mousedown', closeOnOutsideClick);
    return () => document.removeEventListener('mousedown', closeOnOutsideClick);
  }, [batchMenuOpen]);

  const syncListUrl = (next: {
    keyword?: string; gender?: string; createdRange?: CreatedRange; from?: string; to?: string;
    group?: string; arrears?: boolean; page?: number; pageSize?: number;
  }) => {
    const values = {
      q: next.keyword ?? keyword,
      gender: next.gender ?? gender,
      createdRange: next.createdRange ?? createdRange,
      from: next.from ?? createdFrom,
      to: next.to ?? createdTo,
      group: next.group ?? group,
      arrears: next.arrears ?? arrearsOnly,
      page: next.page ?? page,
      pageSize: next.pageSize ?? pageSize,
    };
    const nextParams = new URLSearchParams(params);
    FILTER_PARAM_KEYS.forEach((key) => nextParams.delete(key));
    if (values.q.trim()) nextParams.set('q', values.q.trim());
    if (values.gender !== 'ALL') nextParams.set('gender', values.gender);
    if (values.createdRange !== 'ALL') nextParams.set('createdRange', values.createdRange);
    if (values.from) nextParams.set('from', values.from);
    if (values.to) nextParams.set('to', values.to);
    if (values.group !== 'all') nextParams.set('group', values.group);
    if (values.arrears) nextParams.set('arrears', '1');
    if (values.page > 1) nextParams.set('page', String(values.page));
    if (values.pageSize !== 20) nextParams.set('pageSize', String(values.pageSize));
    setParams(nextParams, { replace: true });
  };

  const openPatient = (patientId: string, tab?: string) => {
    setRecentIds(rememberRecentPatient(patientId));
    const returnTo = `/patients${params.toString() ? `?${params.toString()}` : ''}`;
    const detailParams = new URLSearchParams();
    if (tab) detailParams.set('tab', tab);
    detailParams.set('returnTo', returnTo);
    navigate(`/patients/${patientId}?${detailParams.toString()}`);
  };

  const removeRecent = (patientId: string) => {
    setRecentIds(removeRecentPatient(patientId));
  };

  const todayPatientIds = useMemo(() => new Set(encounters
    .filter((encounter) => encounter.status !== 'CANCELLED' && dateKeyLocal(encounter.scheduledAt) === today)
    .map((encounter) => encounter.patientId)), [encounters, today]);
  const followPatientIds = useMemo(() => new Set(followUps
    .filter((follow) => follow.status === 'OVERDUE' || follow.dueDate <= today)
    .map((follow) => follow.patientId)), [followUps, today]);

  const availableTagGroups = useMemo(() => [...new Set([
    ...REFERENCE_TAG_GROUPS,
    ...customGroups,
    ...[...effectiveTagsByPatient.values()].flat(),
  ])].filter((tag) => tag && tag !== '演示数据').slice(0, 80), [effectiveTagsByPatient, customGroups]);

  const groupCounts: Record<string, number> = {
    all: patients.length,
    recent: recentIds.filter((id) => patients.some((patient) => patient.id === id)).length,
    today: todayPatientIds.size,
    follow: followPatientIds.size,
    attention: patients.filter((patient) => patient.allergies || patient.medicalHistory).length,
    demo: patients.filter((patient) => patient.tags.includes('演示数据')).length,
  };
  availableTagGroups.forEach((tag) => {
    groupCounts[`tag:${tag}`] = patients.filter((patient) => effectiveTagsByPatient.get(patient.id)?.includes(tag)).length;
  });

  const filtered = useMemo(() => {
    const query = keyword.trim().toLowerCase();
    const recentOrder = new Map(recentIds.map((id, index) => [id, index]));
    const from = createdRange === '7' || createdRange === '30'
      ? new Date(Date.now() - Number(createdRange) * 86_400_000)
      : null;

    return patients.filter((patient) => {
      if (arrearsOnly && !(financialIndex.byPatient.get(patient.id)?.hasOutstanding ?? false)) return false;
      if (group === 'recent' && !recentOrder.has(patient.id)) return false;
      if (group === 'today' && !todayPatientIds.has(patient.id)) return false;
      if (group === 'follow' && !followPatientIds.has(patient.id)) return false;
      if (group === 'attention' && !patient.allergies && !patient.medicalHistory) return false;
      if (group === 'demo' && !patient.tags.includes('演示数据')) return false;
      if (group.startsWith('tag:') && !effectiveTagsByPatient.get(patient.id)?.includes(group.slice(4))) return false;
      if (gender !== 'ALL' && patient.gender !== gender) return false;
      if (createdRange === 'TODAY' && dateKeyLocal(patient.createdAt) !== today) return false;
      if (from && new Date(patient.createdAt).getTime() < from.getTime()) return false;
      const createdDate = dateKeyLocal(patient.createdAt);
      if (createdFrom && createdDate < createdFrom) return false;
      if (createdTo && createdDate > createdTo) return false;
      if (query) {
        const matched = [patient.name, patient.chartNo, patient.phone, patient.sourcePatientId, patient.notes]
          .some((value) => value?.toLowerCase().includes(query));
        if (!matched) return false;
      }
      return true;
    }).sort((a, b) => {
      if (group === 'recent') return (recentOrder.get(a.id) ?? 999) - (recentOrder.get(b.id) ?? 999);
      const lastVisitA = lastVisitAtByPatient.get(a.id) ?? a.lastVisitAt;
      const lastVisitB = lastVisitAtByPatient.get(b.id) ?? b.lastVisitAt;
      return (lastVisitB ?? b.createdAt).localeCompare(lastVisitA ?? a.createdAt);
    });
  }, [patients, keyword, gender, createdRange, createdFrom, createdTo, group, arrearsOnly, recentIds, today, todayPatientIds, followPatientIds, financialIndex, lastVisitAtByPatient, effectiveTagsByPatient]);
  const groupLabel = group === 'recent' ? '最近查看' : group === 'all' ? '全部患者' : group.startsWith('tag:') ? group.slice(4) : ({ today: '今日预约', follow: '待复诊 / 随访', attention: '健康提示', demo: '演示数据' } as Record<string, string>)[group] ?? '患者分组';

  const totalPages = Math.max(1, Math.ceil(filtered.length / pageSize));
  const currentPage = Math.min(page, totalPages);
  const visible = dateRangeInvalid ? [] : filtered.slice((currentPage - 1) * pageSize, currentPage * pageSize);
  const resetPage = () => setPage(1);
  const changePage = (target: number) => {
    const next = Math.min(Math.max(1, target), totalPages);
    setPage(next);
    syncListUrl({ page: next });
  };
  const changeGroup = (next: string) => {
    setGroup(next);
    setPage(1);
    setSelectedIds([]);
    syncListUrl({ group: next, page: 1 });
  };
  const applySearch = () => {
    if (dateRangeInvalid) return;
    setKeyword(searchInput);
    setPage(1);
    setSelectedIds([]);
    syncListUrl({ keyword: searchInput, page: 1 });
  };
  const clearSearch = () => {
    setSearchInput('');
    setKeyword('');
    setPage(1);
    setSelectedIds([]);
    syncListUrl({ keyword: '', page: 1 });
  };
  const groupItems: Array<{ key: GroupKey; label: string; icon: React.ReactNode; hint?: string }> = [
    ...availableTagGroups.map((tag) => ({ key: `tag:${tag}`, label: tag, icon: <span className="patient-group-grip" aria-hidden="true">≡</span> })),
  ];
  const smartGroupItems: Array<{ key: GroupKey; label: string; icon: React.ReactNode; hint?: string }> = [
    { key: 'today', label: '今日预约', icon: <CalendarDays size={15} /> },
    { key: 'follow', label: '待复诊 / 随访', icon: <CalendarClock size={15} />, hint: '已到期' },
    { key: 'attention', label: '健康提示', icon: <ShieldAlert size={15} />, hint: '过敏或病史' },
    { key: 'demo', label: '演示数据', icon: <Tag size={15} /> },
  ];

  const resetFilters = (includeGroup = true) => {
    setKeyword('');
    setSearchInput('');
    setGender('ALL');
    setCreatedRange('ALL');
    setCreatedFrom('');
    setCreatedTo('');
    setArrearsOnly(false);
    if (includeGroup) setGroup('all');
    setPage(1);
    setSelectedIds([]);
    const nextGroup = includeGroup ? 'all' : group;
    syncListUrl({ keyword: '', gender: 'ALL', createdRange: 'ALL', from: '', to: '', group: nextGroup, arrears: false, page: 1 });
  };

  const changeCreatedRange = (next: CreatedRange) => {
    setCreatedRange(next);
    setPage(1);
    setSelectedIds([]);
    syncListUrl({ createdRange: next, page: 1 });
  };
  useEffect(() => {
    if (patientQuery !== undefined && !dateRangeInvalid && page > totalPages) changePage(totalPages);
    // 数据删除、筛选结果减少或外部页码无效时收敛页码；首次读取前不得清空地址。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [patientQuery, page, totalPages, dateRangeInvalid]);

  const changeCreatedDate = (side: 'from' | 'to', value: string) => {
    const nextFrom = side === 'from' ? value : createdFrom;
    const nextTo = side === 'to' ? value : createdTo;
    setCreatedFrom(nextFrom);
    setCreatedTo(nextTo);
    setCreatedRange('ALL');
    if (!nextFrom || !nextTo || nextFrom <= nextTo) {
      setPage(1);
      setSelectedIds([]);
      syncListUrl({ createdRange: 'ALL', from: nextFrom, to: nextTo, page: 1 });
    }
  };

  const openBooking = (patient: Patient) => {
    setBookingPatient(patient);
  };
  const openRecord = (patient: Patient) => {
    const encounter = latestEncounterByPatient.get(patient.id);
    if (!encounter) { toast('该患者还没有就诊记录，请先挂号或新建预约后再书写病历。', 'info'); return; }
    setRecordPatient({ patient, encounter });
  };
  const openPricing = (patient: Patient, mode: 'TREAT' | 'CHARGE') => {
    const encounter = latestEncounterByPatient.get(patient.id);
    if (!encounter) {
      if (mode === 'CHARGE') {
        // 没有就诊记录时仍进入患者收费页，可查看历史账单；新增收费会明确提示先挂号。
        navigate(`/patients/${patient.id}?tab=finance`);
        return;
      }
      toast('该患者还没有就诊记录，请先挂号或新建预约后再处置。', 'info');
      return;
    }
    if (mode === 'CHARGE') {
      const summary = financialIndex.byEncounter.get(encounter.id);
      const billId = preferredCheckoutBillId(summary, financialIndex.billById);
      if (billId) { setCheckoutBillId(billId); return; }
      if (summary?.hasReceivable) {
        toast('本次就诊的应收单已结清；如需补充处置，请点“处置”追加项目。', 'info');
        return;
      }
    }
    setPricingPatient({ patient, encounter, mode });
  };
  const allVisibleSelected = visible.length > 0 && visible.every((patient) => selectedIds.includes(patient.id));
  const toggleVisible = () => {
    const visibleIds = visible.map((patient) => patient.id);
    setSelectedIds((current) => allVisibleSelected
      ? current.filter((id) => !visibleIds.includes(id))
      : [...new Set([...current, ...visibleIds])]);
  };
  const selectedPatients = filtered.filter((patient) => selectedIds.includes(patient.id));
  const allFilteredSelected = filtered.length > 0 && filtered.every((patient) => selectedIds.includes(patient.id));
  const toggleAllFiltered = () => {
    setSelectedIds(allFilteredSelected ? [] : filtered.map((patient) => patient.id));
  };
  const applyJumpPage = () => {
    const target = Number(jumpPage);
    if (Number.isInteger(target) && target >= 1 && target <= totalPages) changePage(target);
    else if (jumpPage) toast(`请输入 1 到 ${totalPages} 之间的页码`, 'error');
    setJumpPage('');
  };
  const persistCustomGroups = (next: string[]) => {
    setCustomGroups(next);
    try { localStorage.setItem(CUSTOM_GROUPS_KEY, JSON.stringify(next)); } catch { /* 隐私模式下仅本次会话有效。 */ }
  };
  const openGroupModal = () => {
    setGroupName('');
    setGroupModalOpen(true);
  };
  const saveToGroup = async (tag?: string) => {
    if (!currentUser) return;
    const finalTag = (tag ?? groupName).trim();
    if (!finalTag) {
      toast('请选择或填写分组名称', 'error');
      return;
    }
    if (finalTag.length > 30) {
      toast('分组名称不能超过 30 个字符', 'error');
      return;
    }
    const ids = selectedPatients.map((patient) => patient.id);
    setGroupSaving(true);
    try {
      const updated = await addPatientsToTagGroup(ids, finalTag, currentUser.id);
      if (!customGroups.includes(finalTag)) persistCustomGroups([...customGroups, finalTag]);
      toast(ids.length ? (updated ? `已将 ${updated} 位患者加入「${finalTag}」` : `所选患者已在「${finalTag}」中`) : `已创建空分组「${finalTag}」，可勾选患者后加入`);
      setGroupModalOpen(false);
      setSelectedIds([]);
      changeGroup(`tag:${finalTag}`);
    } catch (error) {
      toast(error instanceof Error ? error.message : '分组保存失败', 'error');
    } finally {
      setGroupSaving(false);
    }
  };
  const confirmArchive = async () => {
    if (!deleteTarget || !currentUser) return;
    setDeleting(true);
    try {
      await archivePatient(deleteTarget.id, currentUser.id);
      setRecentIds(removeRecentPatient(deleteTarget.id));
      setSelectedIds((current) => current.filter((id) => id !== deleteTarget.id));
      toast(`已从患者列表删除 ${deleteTarget.name}，历史病历与财务记录已保留`);
      setDeleteTarget(null);
    } catch (error) {
      toast(error instanceof Error ? error.message : '删除失败', 'error');
    } finally {
      setDeleting(false);
    }
  };

  return (
    <div className="patient-list-page">
      <h1 className="sr-only">患者中心</h1>
      <p className="sr-only">共 {patients.length} 位有效档案，门诊编号在本门诊唯一。</p>

      <div className="patient-workspace">
        <aside className="card patient-group-panel">
          <div className="patient-group-tabs">
            <button type="button" className={group !== 'recent' ? 'active' : ''} onClick={() => changeGroup('all')}>患者分组</button>
            <button type="button" className={group === 'recent' ? 'active' : ''} onClick={() => changeGroup('recent')}>最近查看</button>
          </div>
          {group === 'recent' ? (
            <>
              <div className="patient-recent-list patient-list-recent" aria-label="最近查看的患者">
                {recentPatients.map((recent) => {
                  const recentAge = ageFromBirthDate(recent.birthDate);
                  const firstVisitAt = firstVisitAtByPatient.get(recent.id);
                  return (
                    <div key={recent.id} className="patient-recent-item patient-recent-card">
                      <button type="button" className="patient-recent-open" onClick={() => openPatient(recent.id)} aria-label={`查看 ${recent.name} 的档案`}>
                        <span className="patient-recent-name">
                          <img className="avatar patient-recent-avatar" src={recent.avatar ?? (recent.gender === 'FEMALE' ? femaleAvatar : maleAvatar)} alt="" />
                          <strong>{recent.name}</strong>
                          {nextAppointmentAtByPatient.has(recent.id) && <em className="patient-recent-appointment" title={`下次预约 ${formatDate(nextAppointmentAtByPatient.get(recent.id), true)}`}>预约</em>}
                          {recent.tags.slice(0, 2).map((tag) => <em key={tag}>{tag}</em>)}
                          {recent.tags.length > 2 && <em title={recent.tags.slice(2).join('、')}>+{recent.tags.length - 2}</em>}
                        </span>
                        <span className="patient-recent-meta">{recent.gender === 'FEMALE' ? '女' : recent.gender === 'MALE' ? '男' : '未知'}{recentAge !== null ? ` | ${recentAge}岁` : ''} | {recent.phone || '无电话'}</span>
                        <span className="patient-recent-date">初诊时间：{firstVisitAt ? formatDate(firstVisitAt, true) : '暂无就诊'}</span>
                      </button>
                      <button type="button" className="patient-recent-remove" aria-label={`从最近查看移除 ${recent.name}`} title="仅移除查看记录" onClick={() => removeRecent(recent.id)}><X size={13} /></button>
                      <div className="patient-recent-actions">
                        <Button size="sm" variant="secondary" onClick={() => setRegisterPatient(recent)}>挂号</Button>
                        <Button size="sm" variant="secondary" onClick={() => openBooking(recent)}>预约</Button>
                      </div>
                    </div>
                  );
                })}
                {recentPatients.length === 0 && (
                  <div className="patient-recent-empty">
                    <History size={22} />
                    <strong>暂无最近查看患者</strong>
                    <span>打开任意患者档案后，会在这里显示。</span>
                    <Button size="sm" variant="secondary" onClick={() => changeGroup('all')}>查看全部患者</Button>
                  </div>
                )}
              </div>
              <div className="patient-group-foot">
                <History size={13} /><span>按最近打开档案排序，最多保留 12 位；移除记录不会删除患者。</span>
              </div>
            </>
          ) : (
            <>
              <button type="button" className="patient-new-group" onClick={openGroupModal} title="将已勾选患者加入新分组">
                <Plus size={14} /><span>新建分组</span>
              </button>
              <div className="patient-group-list">
                <button type="button" className={`patient-group-item ${group === 'all' ? 'active' : ''}`} onClick={() => changeGroup('all')}>
                  <UsersRound size={15} /><span>全部患者</span><small>{groupCounts.all}人</small>
                </button>
                {groupItems.map((item) => (
                  <button key={item.key} type="button" className={`patient-group-item ${group === item.key ? 'active' : ''}`} onClick={() => changeGroup(item.key)} title={item.hint}>
                    {item.icon}<span>{item.label}</span><small>{groupCounts[item.key]}人</small>
                  </button>
                ))}
                <button type="button" className="patient-smart-group-toggle" onClick={() => setShowSmartGroups((value) => !value)} aria-expanded={showSmartGroups}>
                  <ChevronDown size={12} style={{ transform: showSmartGroups ? 'rotate(180deg)' : undefined }} />智能提醒分组
                </button>
                {showSmartGroups && smartGroupItems.map((item) => (
                  <button key={item.key} type="button" className={`patient-group-item patient-smart-group ${group === item.key ? 'active' : ''}`} onClick={() => changeGroup(item.key)} title={item.hint}>
                    {item.icon}<span>{item.label}</span><small>{groupCounts[item.key]}人</small>
                  </button>
                ))}
              </div>
              <div className="patient-group-foot">
                <History size={13} /><span>“最近查看”仅保存在当前浏览器，最多保留 12 位。</span>
              </div>
            </>
          )}
        </aside>

        <section className="card patient-list-card">
          <div className="patient-list-toolbar">
            <div className="patient-operation-row">
              <div className="patient-create-wrap">
                <Button variant="primary" size="sm" icon={<Plus size={16} />} onClick={() => setFormOpen(true)}>新建患者</Button>
              </div>
              <div className="patient-filter-tabs patient-arrears-tabs" role="group" aria-label="患者欠费筛选">
                <button type="button" className={!arrearsOnly ? 'active' : ''} onClick={() => { setArrearsOnly(false); setPage(1); setSelectedIds([]); syncListUrl({ arrears: false, page: 1 }); }}>全部</button>
                <button type="button" className={arrearsOnly ? 'active' : ''} onClick={() => { setArrearsOnly(true); setPage(1); setSelectedIds([]); syncListUrl({ arrears: true, page: 1 }); }} title="按有效应收单的未收余额筛选，包含未关联就诊的账单">欠费{financialIndex.activeBills.length > 0 ? ` ${[...financialIndex.byPatient.values()].filter((item) => item.hasOutstanding).length}` : ''}</button>
              </div>
              <div className="patient-date-filters">
                <select className="select select-sm" value={createdRange} onChange={(event) => changeCreatedRange(event.target.value as CreatedRange)} aria-label="创建时间筛选">
                  <option value="ALL">创建时间</option>
                  <option value="TODAY">今天创建</option>
                  <option value="7">近 7 天创建</option>
                  <option value="30">近 30 天创建</option>
                </select>
                <div className="patient-date-range">
                  <DateTimePicker trigger="input" className="input input-sm patient-date-input" placeholder="开始时间" max={createdTo || undefined} value={createdFrom} onChange={(next) => changeCreatedDate('from', next)} aria-label="创建开始日期" />
                  <span>—</span>
                  <DateTimePicker trigger="input" className="input input-sm patient-date-input" placeholder="结束时间" min={createdFrom || undefined} value={createdTo} onChange={(next) => changeCreatedDate('to', next)} aria-label="创建结束日期" />
                  <CalendarDays size={16} />
                </div>
              </div>
              <div className="patient-list-search">
                <Search size={16} />
                <input className="input input-sm" value={searchInput} onChange={(event) => setSearchInput(event.target.value)} onKeyDown={(event) => { if (event.key === 'Enter') applySearch(); }} placeholder="姓名/病历号/手机号/拼音" aria-label="搜索患者" />
                {searchInput && <button type="button" className="patient-search-clear" onClick={clearSearch} aria-label="清空搜索"><X size={12} /></button>}
              </div>
              <div className="patient-query-actions">
                <Button variant="secondary" size="sm" className="patient-query-button" disabled={dateRangeInvalid} onClick={applySearch}>查询</Button>
                <Button variant="secondary" size="sm" className="patient-reset-button" onClick={() => resetFilters()}>重置</Button>
              </div>
              <div className="patient-batch-menu" ref={batchMenuRef}>
                <Button variant="secondary" size="sm" className="patient-batch-trigger" aria-expanded={batchMenuOpen} onClick={() => setBatchMenuOpen((value) => !value)}>批量操作<ChevronDown size={13} /></Button>
                {batchMenuOpen && (
                  <div className="patient-batch-dropdown">
                    <button type="button" disabled={!filtered.length} onClick={() => { toggleAllFiltered(); }}>{allFilteredSelected ? '取消全选当前结果' : `选择全部 ${filtered.length} 位`}</button>
                    <button type="button" disabled={!selectedPatients.length} onClick={() => { setBatchMenuOpen(false); openGroupModal(); }}><Tags size={14} />加入分组</button>
                    <button type="button" disabled={!selectedPatients.length} onClick={() => { exportPatientsCsv(selectedPatients); setBatchMenuOpen(false); }}><Download size={14} />导出所选</button>
                    <button type="button" disabled={!filtered.length || dateRangeInvalid} onClick={() => { exportPatientsCsv(filtered); setBatchMenuOpen(false); }}><Download size={14} />导出当前筛选（{filtered.length}）</button>
                    {selectedIds.length > 0 && <button type="button" onClick={() => { setSelectedIds([]); setBatchMenuOpen(false); }}>清空选择</button>}
                  </div>
                )}
              </div>
              <Button variant="secondary" size="sm" className="patient-more-filter-button" aria-expanded={showMoreFilters} onClick={() => setShowMoreFilters((value) => !value)}>高级筛选</Button>
            </div>
            {showMoreFilters && (
              <div className="patient-extra-filters">
                <label>性别
                  <select className="select select-sm" value={gender} onChange={(event) => { setGender(event.target.value); setPage(1); setSelectedIds([]); syncListUrl({ gender: event.target.value, page: 1 }); }} aria-label="性别筛选">
                    <option value="ALL">全部性别</option>
                    <option value="MALE">男</option>
                    <option value="FEMALE">女</option>
                    <option value="UNKNOWN">未记录</option>
                  </select>
                </label>
                <span className="patient-list-result-count">{groupLabel} · {filtered.length} 人{hasPendingSearch ? ' · 关键词尚未查询' : ''}</span>
              </div>
            )}
            {(hasActiveFilters || dateRangeInvalid) && (
              <div className="patient-active-filters" aria-live="polite">
                <span>当前筛选</span>
                {keyword && <button type="button" onClick={clearSearch}>关键词：{keyword}<X size={11} /></button>}
                {group !== 'all' && <button type="button" onClick={() => changeGroup('all')}>分组：{groupLabel}<X size={11} /></button>}
                {arrearsOnly && <button type="button" onClick={() => { setArrearsOnly(false); syncListUrl({ arrears: false }); }}>仅看有未收余额<X size={11} /></button>}
                {createdRange !== 'ALL' && <button type="button" onClick={() => changeCreatedRange('ALL')}>创建时间：{createdRange === 'TODAY' ? '今天' : `近 ${createdRange} 天`}<X size={11} /></button>}
                {(createdFrom || createdTo) && <button type="button" onClick={() => { setCreatedFrom(''); setCreatedTo(''); syncListUrl({ from: '', to: '' }); }}>创建日期：{createdFrom || '不限'} 至 {createdTo || '不限'}<X size={11} /></button>}
                {gender !== 'ALL' && <button type="button" onClick={() => { setGender('ALL'); syncListUrl({ gender: 'ALL' }); }}>性别：{GENDER_LABELS[gender as Patient['gender']]}<X size={11} /></button>}
                <button type="button" className="patient-clear-all" onClick={() => resetFilters()}>清空全部</button>
              </div>
            )}
            {dateRangeInvalid && <div className="patient-filter-error" role="alert">开始日期不能晚于结束日期，请调整日期区间。</div>}
          </div>

          {patientQuery === undefined ? (
            <div className="patient-list-loading" role="status"><LoaderCircle size={22} className="spin" /><span>正在读取患者档案…</span></div>
          ) : dateRangeInvalid ? (
            <EmptyState icon={<CalendarDays size={28} />} title="请先修正创建日期" description="开始日期不能晚于结束日期。" action={<Button variant="primary" onClick={() => { setCreatedFrom(''); setCreatedTo(''); syncListUrl({ from: '', to: '' }); }}>清空日期条件</Button>} />
          ) : visible.length === 0 ? (
            <EmptyState
              icon={group === 'recent' ? <History size={28} /> : <UsersRound size={28} />}
              title={arrearsOnly ? '没有欠费患者' : patients.length ? '没有符合当前条件的患者' : '还没有患者档案'}
              description={arrearsOnly ? '所有有效应收单均已结清，或当前还没有应收账单。作废和已删除账单不计入欠费。' : group === 'recent' ? '打开任意患者档案后，会在这里显示最近查看记录。' : patients.length ? `「${groupLabel}」下没有匹配记录，可清空筛选或切换到全部患者。` : '新建第一位患者，或从旧系统整理标准模板导入。'}
              action={arrearsOnly || (!patients.length ? false : hasActiveFilters)
                ? <Button variant="primary" onClick={() => resetFilters()}>查看全部患者</Button>
                : !patients.length ? <Button variant="primary" onClick={() => setFormOpen(true)}>新建患者</Button> : <Button onClick={() => changeGroup('all')}>查看全部患者</Button>}
            />
          ) : (
            <>
              <div className="patient-table-wrap">
                <table className="data-table patient-table">
                  <thead><tr>
                    <th className="patient-check-column"><input type="checkbox" aria-label="选择当前页全部患者" checked={allVisibleSelected} onChange={toggleVisible} /></th>
                    <th className="patient-name-heading">姓名</th>
                    <th className="patient-created-heading">创建时间</th>
                    <th className="patient-chart-heading">病历号</th>
                    <th className="patient-phone-heading">手机号</th>
                    <th className="patient-age-heading">年龄</th>
                    <th>初诊时间</th>
                    <th>上次就诊时间</th>
                    <th>下次预约时间</th>
                    <th className="patient-creator-heading">创建人</th>
                    <th className="patient-notes-heading">备注</th>
                    <th className="patient-actions-heading">操作</th>
                  </tr></thead>
                  <tbody>
                    {visible.map((patient) => {
                      const age = ageFromBirthDate(patient.birthDate, patient.age);
                      const firstVisitAt = firstVisitAtByPatient.get(patient.id);
                      const lastVisitAt = lastVisitAtByPatient.get(patient.id) ?? patient.lastVisitAt;
                      const nextAppointmentAt = nextAppointmentAtByPatient.get(patient.id);
                      const outstandingFen = financialIndex.byPatient.get(patient.id)?.outstandingFen ?? 0;
                      const allergyText = patient.allergies?.trim() ?? '';
                      const allergyWarning = /^(未知|未核实)/.test(allergyText)
                        ? { label: '过敏待核实', title: allergyText, tone: 'pending' }
                        : allergyText && !/^(无|否认|未发现|未见)/.test(allergyText)
                          ? { label: '过敏', title: allergyText, tone: 'health' }
                          : null;
                      const nameTags = [
                        ...(outstandingFen > 0 ? [{ key: 'arrears', label: '欠费', title: `未收余额 ${(outstandingFen / 100).toFixed(2)} 元，点击查看患者收费`, tone: 'arrears' }] : []),
                        ...(allergyWarning ? [{ key: 'allergy', ...allergyWarning }] : []),
                        ...(nextAppointmentAt ? [{ key: 'appointment', label: '预约', title: `下次预约 ${formatDate(nextAppointmentAt, true)}`, tone: 'appointment' }] : []),
                        ...(patient.tags.includes('演示数据') ? [{ key: 'demo', label: '演示', title: '演示数据', tone: 'demo' }] : []),
                        ...(effectiveTagsByPatient.get(patient.id) ?? []).filter((tag) => tag !== '演示数据').map((tag) => ({ key: `tag-${tag}`, label: tag, title: tag === '会员' ? '系统标签：当前有效会员卡；到期或取消后自动移除' : tag, tone: 'group' })),
                      ];
                      const visibleNameTags = nameTags.slice(0, 2);
                      const hiddenNameTags = nameTags.slice(2);
                      return (
                        <tr key={patient.id} className={`clickable ${selectedIds.includes(patient.id) ? 'selected' : ''}`} onClick={() => openPatient(patient.id)}>
                          <td className="patient-check-column" onClick={(event) => event.stopPropagation()}>
                            <input type="checkbox" aria-label={`选择患者 ${patient.name}`} checked={selectedIds.includes(patient.id)} onChange={() => setSelectedIds((current) => current.includes(patient.id) ? current.filter((id) => id !== patient.id) : [...current, patient.id])} />
                          </td>
                          <td className="patient-name-cell-wrap">
                            <div className="patient-name-cell">
                              <img className="patient-default-avatar" src={patient.avatar ?? (patient.gender === 'FEMALE' ? femaleAvatar : maleAvatar)} alt="" />
                              <div className="patient-name-content">
                                <button className="patient-link" onClick={(event) => { event.stopPropagation(); openPatient(patient.id); }} title={patient.name}>{patient.name}</button>
                                {visibleNameTags.length > 0 && (
                                  <div className="patient-name-tags">
                                    {visibleNameTags.map((tag) => tag.key === 'arrears' ? (
                                      <button key={tag.key} type="button" className={`patient-name-tag ${tag.tone}`} title={`${tag.title}，点击查看患者收费`} onClick={(event) => { event.stopPropagation(); navigate(`/patients/${patient.id}?tab=finance`); }}>{tag.label}</button>
                                    ) : (
                                      <span key={tag.key} className={`patient-name-tag ${tag.tone}`} title={tag.title}>{tag.label}</span>
                                    ))}
                                    {hiddenNameTags.length > 0 && <span className="patient-name-tag more" title={hiddenNameTags.map((tag) => tag.title).join('、')}>+{hiddenNameTags.length}</span>}
                                  </div>
                                )}
                              </div>
                            </div>
                          </td>
                          <td className="patient-nowrap patient-date-cell" title={formatDate(patient.createdAt, true)}>{formatDate(patient.createdAt)}</td>
                          <td className="patient-chart-cell"><span className="patient-chart-no" title={patient.sourcePatientId ? `来源号 ${patient.sourcePatientId}` : patient.chartNo}>{patient.chartNo}</span></td>
                          <td className="patient-nowrap patient-phone-cell">{patient.phone || ''}</td>
                          <td className="patient-age-cell">{age !== null ? `${age}岁` : ''}</td>
                          <td className="patient-nowrap patient-date-cell" title={firstVisitAt ? formatDate(firstVisitAt, true) : ''}>{firstVisitAt ? formatDate(firstVisitAt) : ''}</td>
                          <td className="patient-nowrap patient-date-cell" title={lastVisitAt ? formatDate(lastVisitAt, true) : ''}>{lastVisitAt ? formatDate(lastVisitAt) : ''}</td>
                          <td className="patient-nowrap patient-date-cell" title={nextAppointmentAt ? formatDate(nextAppointmentAt, true) : ''}>{nextAppointmentAt ? formatDate(nextAppointmentAt) : ''}</td>
                          <td className="patient-creator-cell" title={creatorNameByPatient.get(patient.id) ?? ''}>{creatorNameByPatient.get(patient.id) ?? ''}</td>
                          <td className="patient-notes-cell" title={patient.notes ?? ''}>{patient.notes ?? ''}</td>
                          <td className="cell-actions patient-row-actions" onClick={(event) => event.stopPropagation()}>
                            <button type="button" className="patient-row-action primary" onClick={() => openBooking(patient)}>预约</button>
                            <button type="button" className="patient-row-action" onClick={() => setRegisterPatient(patient)}>挂号</button>
                            <button type="button" className="patient-row-action" onClick={() => openRecord(patient)}>病历</button>
                            <button type="button" className="patient-row-action" onClick={() => openPricing(patient, 'TREAT')}>处置</button>
                            <button type="button" className="patient-row-action" onClick={() => openPricing(patient, 'CHARGE')}>收费</button>
                            <button type="button" className="patient-row-delete" aria-label={`从列表删除 ${patient.name}`} title={canDeletePatient ? '从列表删除并保留历史记录' : '当前员工无删除患者档案的权限'} aria-disabled={!canDeletePatient} onClick={() => { if (!canDeletePatient) { toast('当前员工无删除患者档案的权限；历史病历和财务记录会继续保留。', 'info'); return; } setDeleteTarget(patient); }}>删除</button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              <div className="table-summary patient-table-footer">
                <span className="patient-footer-selected">已选中{selectedPatients.length}位患者{selectedIds.length !== selectedPatients.length ? `（另有 ${selectedIds.length - selectedPatients.length} 位不在当前结果）` : ''}{hasPendingSearch ? ' · 关键词尚未查询' : ''}</span>
                <div className="patient-pagination-wrap">
                  <span className="patient-total-count">共{filtered.length}位患者</span>
                  <div className="pagination">
                    <button className="pagination-arrow" disabled={currentPage <= 1} onClick={() => changePage(currentPage - 1)} aria-label="上一页"><ChevronLeft size={16} /></button>
                    {pageNumbers(totalPages, currentPage).map((item, index) => item === '...'
                      ? <span key={`ellipsis-${index}`} className="pagination-ellipsis">…</span>
                      : <button key={item} className={item === currentPage ? 'active' : ''} onClick={() => changePage(item)}>{item}</button>)}
                    <button className="pagination-arrow" disabled={currentPage >= totalPages} onClick={() => changePage(currentPage + 1)} aria-label="下一页"><ChevronRight size={16} /></button>
                  </div>
                  <select className="select patient-page-size" value={pageSize} onChange={(event) => { const nextSize = Number(event.target.value); setPageSize(nextSize); setPage(1); setSelectedIds([]); syncListUrl({ pageSize: nextSize, page: 1 }); }} aria-label="每页患者数">
                    {[20, 50, 100].map((size) => <option key={size} value={size}>{size} 条/页</option>)}
                  </select>
                  <label className="patient-jump-page">跳至<input value={jumpPage} inputMode="numeric" onChange={(event) => setJumpPage(event.target.value.replace(/\D/g, ''))} onKeyDown={(event) => { if (event.key === 'Enter') applyJumpPage(); }} onBlur={applyJumpPage} aria-label="跳转页码" />页</label>
                </div>
              </div>
            </>
          )}
        </section>
      </div>

      <PatientFormModal
        open={formOpen}
        onClose={() => setFormOpen(false)}
        onSaved={(patient) => setRecentIds(rememberRecentPatient(patient.id))}
        onContinue={(patient, action) => {
          if (action === 'enter') openPatient(patient.id);
          else if (action === 'registration') { setFormOpen(false); setRegisterPatient(patient); }
          else openBooking(patient);
        }}
      />
      <QuickRegistrationModal
        open={!!registerPatient}
        patient={registerPatient}
        onClose={() => setRegisterPatient(null)}
        onDone={(encounter) => openPatient(encounter.patientId)}
      />
      <AppointmentDrawer
        open={!!bookingPatient}
        onClose={() => setBookingPatient(null)}
        patientId={bookingPatient?.id}
      />
      <TreatmentPricingModal
        open={!!pricingPatient}
        patient={pricingPatient?.patient}
        encounter={pricingPatient?.encounter}
        mode={pricingPatient?.mode}
        onClose={() => setPricingPatient(null)}
        onCharged={(billId) => setCheckoutBillId(billId)}
      />
      <CheckoutModal billId={checkoutBillId} onClose={() => setCheckoutBillId(null)} />
      <RecordDrawer
        open={!!recordPatient}
        patient={recordPatient?.patient}
        encounter={recordPatient?.encounter}
        onClose={() => setRecordPatient(null)}
      />
      <Modal
        open={groupModalOpen}
        title="加入患者分组"
        description={`将当前勾选的 ${selectedPatients.length} 位患者加入同一分组；分组以患者标签保存，可在其他患者资料中继续维护。`}
        onClose={() => { if (!groupSaving) setGroupModalOpen(false); }}
        footer={<>
          <Button onClick={() => setGroupModalOpen(false)} disabled={groupSaving}>取消</Button>
          <Button variant="primary" loading={groupSaving} onClick={() => saveToGroup()}>保存分组</Button>
        </>}
      >
        <Field label="选择已有分组">
          <div className="patient-group-picker">
            {availableTagGroups.map((tag) => (
              <button key={tag} type="button" onClick={() => saveToGroup(tag)} disabled={groupSaving}>{tag}</button>
            ))}
          </div>
        </Field>
        <Field label="或新建分组" hint="最多 30 个字符；保存后会写入所选患者的标签和审计。">
          <input className="input" value={groupName} maxLength={30} onChange={(event) => setGroupName(event.target.value)} onKeyDown={(event) => { if (event.key === 'Enter') saveToGroup(); }} placeholder="例如：家庭患者、种植复查、活动客户" autoFocus />
        </Field>
      </Modal>
      <ConfirmDialog
        open={!!deleteTarget}
        title="从患者列表删除？"
        confirmText="确认删除"
        danger
        loading={deleting}
        onClose={() => { if (!deleting) setDeleteTarget(null); }}
        onConfirm={confirmArchive}
      >
        <p>即将删除 <strong>{deleteTarget?.name}</strong>（{deleteTarget?.chartNo}）的列表档案。</p>
        <p>删除后无法再从患者列表或新建预约中选择，但已有就诊、病历、影像和财务记录仍会保留。此操作会写入审计；如需恢复，请由技术人员从本机备份处理。</p>
      </ConfirmDialog>
    </div>
  );
}

function pageNumbers(total: number, current: number): Array<number | '...'> {
  if (total <= 7) return Array.from({ length: total }, (_, index) => index + 1);
  const pages = new Set([1, total, current - 1, current, current + 1].filter((page) => page >= 1 && page <= total));
  const sorted = [...pages].sort((a, b) => a - b);
  const result: Array<number | '...'> = [];
  sorted.forEach((page, index) => {
    if (index > 0 && page - sorted[index - 1] > 1) result.push('...');
    result.push(page);
  });
  return result;
}
