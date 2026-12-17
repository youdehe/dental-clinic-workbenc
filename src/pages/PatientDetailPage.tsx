import React, { useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  CalendarDays, CalendarPlus, Check, ChevronDown, ChevronRight, ChevronUp, Download, FileImage, FileText,
  Pencil, Plus, Printer, RotateCcw, ScanLine, Search, Settings2, Stethoscope, UsersRound, X,
} from 'lucide-react';
import { db } from '@/data/db';
import {
  ASSET_CATEGORY, ASSET_FILTER_TABS, ENCOUNTER_STATUS, EXAM_STATUS, EXAM_TYPE_LABELS,
  REPORT_STATUS, VISIT_TYPE_LABELS,
} from '@/domain/labels';
import {
  ageFromBirthDate, ageGroupTags, CHILD_TAG, dateKeyLocal, downloadBlob, formatBytes, formatDate, SENIOR_TAG, todayLocal,
} from '@/services/id';
import { formatMoneyFen } from '@/services/financeService';
import { buildFinancialLinkIndex, preferredCheckoutBillId } from '@/services/clinicalFinancialLinkService';
import { getNextAppointment, summarizeAppointmentStatuses } from '@/services/appointmentStatusService';
import { MEMBERSHIP_TAG_NAME, patientEffectiveTags } from '@/services/membershipTagService';
import { getAssetBlob, removeAsset } from '@/services/assetService';
import { useSession } from '@/services/session';
import { Badge, Button, EmptyState, Field, Modal, Notice, useToast } from '@/components/ui';
import { PatientFormModal } from '@/components/PatientFormModal';
import { AppointmentDrawer } from '@/components/AppointmentDrawer';
import { EncounterFormModal } from '@/components/EncounterFormModal';
import { RecordDrawer, printRecord } from '@/components/RecordDrawer';
import {
  RECORD_FIELD_KEYS, RECORD_FIELD_LABELS, RECORD_TEMPLATE_CATEGORIES, hasVisitRecordContent, saveRecordTemplate,
} from '@/services/recordSettingsService';
import { ConsultationPanel } from '@/components/ConsultationPanel';
import { FollowUpPanel } from '@/components/FollowUpPanel';
import { TreatmentRecordPanel } from '@/components/TreatmentRecordPanel';
import { TreatmentRecordDetailModal } from '@/components/TreatmentRecordDetailModal';
import { buildTreatmentRecordGroups } from '@/services/treatmentRecordService';
import { TreatmentPricingModal } from '@/components/TreatmentPricingModal';
import { CheckoutModal } from '@/pages/CheckoutPage';
import { ChargeManagementPanel } from '@/components/ChargeManagementPanel';
import { PatientTechConsumablePanel } from '@/components/PatientTechConsumablePanel';
import { MembershipPanel } from '@/components/MemberOperations';
import { OralExamPanel } from '@/components/OralExamPanel';
import { PeriodontalCreateModal } from '@/components/PeriodontalCreateModal';
import { DateTimePicker } from '@/components/DateTimePicker';
import {
  getRecentPatientIds, rememberRecentPatient, removeRecentPatient, updatePatientTags,
  updateEncounterStatus,
} from '@/services/patientService';
import { LAB_STATUS_LABELS, LAB_STATUS_TONES } from '@/services/labService';
import { labOrderDisplayName, labOrderItemTeeth, labOrderItems, labOrderQuantity } from '@/domain/labOrder';
import { LabOrderPipeline } from '@/components/LabOrderPipeline';
import { ensurePatientTag } from '@/services/patientTagService';
import { ensureFamilyRelationTypes, listFamilyRelations } from '@/services/familyRelationService';
import { AddFamilyRelationModal, EditFamilyRelationsModal, FamilyRelationTypeModal } from '@/components/FamilyRelationModals';
import type {
  ClinicalAsset, Encounter, LabOrder, Patient, RecordTextField,
} from '@/domain/types';
import { LabOrderFormModal } from '@/pages/LabOrdersPage';
import { AssetUploadModal } from '@/components/AssetUploadModal';
import { AssetGalleryCard } from '@/components/AssetGalleryCard';
import { AssetPreviewModal } from '@/components/AssetPreviewModal';
import { AssetViewer } from '@/components/AssetViewer';
import { PatientDisinfectionTrace } from '@/components/DisinfectionPackPanels';
import femaleAvatar from '@/assets/patient-female.png';
import maleAvatar from '@/assets/patient-male.png';

type DetailTab =
  | 'info' | 'membership' | 'visits' | 'consultations' | 'records' | 'oral-exam' | 'assets'
  | 'follow' | 'consumables' | 'treatments' | 'finance' | 'disinfection'
  | 'lab' | 'prescriptions';

const DETAIL_TABS: Array<{ id: DetailTab; label: string }> = [
  { id: 'info', label: '患者信息' },
  { id: 'membership', label: '会员管理' },
  { id: 'visits', label: '就诊记录' },
  { id: 'consultations', label: '咨询记录' },
  { id: 'records', label: '电子病历' },
  { id: 'oral-exam', label: '口腔检查' },
  { id: 'assets', label: '影像管理' },
  { id: 'follow', label: '回访记录' },
  { id: 'consumables', label: '技耗收费' },
  { id: 'treatments', label: '处置记录' },
  { id: 'disinfection', label: '消毒追溯' },
  { id: 'finance', label: '收费管理' },
  { id: 'lab', label: '技加工' },
  { id: 'prescriptions', label: '处方管理' },
];

const TAB_ALIASES: Record<string, DetailTab> = { timeline: 'records', perio: 'oral-exam', reports: 'records' };

function parseTab(value: string | null): DetailTab {
  if (DETAIL_TABS.some((item) => item.id === value)) return value as DetailTab;
  return (value && TAB_ALIASES[value]) || 'info';
}

export function PatientDetailPage() {
  const { patientId = '' } = useParams();
  const navigate = useNavigate();
  const { toast } = useToast();
  const { currentUser } = useSession();
  const [params, setParams] = useSearchParams();
  const patient = useLiveQuery(() => db.patients.get(patientId), [patientId]);
  const users = useLiveQuery(() => db.users.toArray(), [], []) ?? [];
  const encounters = useLiveQuery(() => db.encounters.where('patientId').equals(patientId).reverse().sortBy('scheduledAt'), [patientId]) ?? [];
  const exams = useLiveQuery(() => db.exams.where('patientId').equals(patientId).reverse().sortBy('examinedAt'), [patientId]) ?? [];
  const assets = useLiveQuery(() => db.assets.where('patientId').equals(patientId).and((a) => !a.deletedAt).reverse().sortBy('examinedAt'), [patientId]) ?? [];
  const reports = useLiveQuery(() => db.reports.where('patientId').equals(patientId).reverse().sortBy('createdAt'), [patientId]) ?? [];
  const labOrders = useLiveQuery(() => db.labOrders.where('patientId').equals(patientId).reverse().sortBy('createdAt'), [patientId]) ?? [];
  // 流水线里的返工次数来自进度留痕，同一加工单可能多次返工。
  const labOrderKey = labOrders.map((order) => order.id).join('|');
  const labReworkCounts = useLiveQuery(async () => {
    const counts = new Map<string, number>();
    if (!labOrderKey) return counts;
    const events = await db.labProgressEvents.where('orderId').anyOf(labOrderKey.split('|')).filter((event) => event.action === 'REWORK').toArray();
    for (const event of events) counts.set(event.orderId, (counts.get(event.orderId) ?? 0) + 1);
    return counts;
  }, [labOrderKey], new Map<string, number>());
  const allPatients = useLiveQuery(() => db.patients.filter((item) => !item.deletedAt && item.status !== 'MERGED').toArray(), [], []) ?? [];
  const patientBills = useLiveQuery(() => db.receivables.where('patientId').equals(patientId).toArray(), [patientId]) ?? [];
  const membershipCards = useLiveQuery(() => db.memberships.where('patientId').equals(patientId).toArray(), [patientId]) ?? [];
  const familyRelations = useLiveQuery(() => listFamilyRelations(patientId), [patientId], []) ?? [];
  const familyPatients = useLiveQuery(() => db.patients.toArray(), [], []) ?? [];
  const familyPatientMap = useMemo(() => new Map(familyPatients.map((item) => [item.id, item])), [familyPatients]);

  // 标签字典与「设置 → 标签管理」共用 patientTags 表，改名、停用会同步影响这里。
  const tagDictionary = useLiveQuery(() => db.patientTags.orderBy('sortOrder').toArray(), [], []) ?? [];
  const creatorAudit = useLiveQuery(
    () => db.auditEvents.filter((event) => event.action === 'CREATE' && event.entityType === 'Patient' && event.entityId === patientId).first(),
    [patientId],
    undefined,
  );

  const returnTo = params.get('returnTo') || '/patients';
  const [tab, setTab] = useState<DetailTab>(() => parseTab(params.get('tab')));
  const [recentIds, setRecentIds] = useState<string[]>(() => getRecentPatientIds());
  const recentEncounters = useLiveQuery(
    () => recentIds.length ? db.encounters.where('patientId').anyOf(recentIds).toArray() : Promise.resolve([] as Encounter[]),
    [recentIds],
    [] as Encounter[],
  );
  const [editOpen, setEditOpen] = useState(false);
  const [familyAddOpen, setFamilyAddOpen] = useState(false);
  const [familyEditOpen, setFamilyEditOpen] = useState(false);
  const [familyTypesOpen, setFamilyTypesOpen] = useState(false);
  const [tagOpen, setTagOpen] = useState(false);
  const [tagDraft, setTagDraft] = useState<string[]>([]);
  const [tagInput, setTagInput] = useState('');
  const [tagSaving, setTagSaving] = useState(false);
  const [recordOpen, setRecordOpen] = useState(false);
  const [recordTarget, setRecordTarget] = useState<Encounter | null>(null);
  const [pricingOpen, setPricingOpen] = useState(false);
  const [pricingEncounter, setPricingEncounter] = useState<Encounter | null>(null);
  const [pricingMode, setPricingMode] = useState<'TREAT' | 'CHARGE'>('TREAT');
  const [treatmentDetailId, setTreatmentDetailId] = useState<string | null>(null);
  const [checkoutBillId, setCheckoutBillId] = useState<string | null>(null);
  const [encounterDraft, setEncounterDraft] = useState<{ patientId: string; registered: boolean } | null>(null);
  const [bookingPatientId, setBookingPatientId] = useState<string | null>(null);
  const [editingAppointment, setEditingAppointment] = useState<Encounter | null>(null);
  const [cancellingAppointment, setCancellingAppointment] = useState<Encounter | null>(null);
  const [appointmentSaving, setAppointmentSaving] = useState(false);
  const [perioOpen, setPerioOpen] = useState(false);
  const [labOpen, setLabOpen] = useState(false);
  const [labEditing, setLabEditing] = useState<LabOrder | null>(null);
  const [assetUploadOpen, setAssetUploadOpen] = useState(false);
  const [assetFilterTab, setAssetFilterTab] = useState('ALL');
  const [assetPreview, setAssetPreview] = useState<ClinicalAsset | null>(null);
  const [assetBatchMode, setAssetBatchMode] = useState<'download' | 'remove' | null>(null);
  const [assetBatchIds, setAssetBatchIds] = useState<Set<string>>(new Set());
  const [assetBatchMenuOpen, setAssetBatchMenuOpen] = useState(false);
  const [assetRemoveTarget, setAssetRemoveTarget] = useState<ClinicalAsset | null>(null);
  const [assetRemoveReason, setAssetRemoveReason] = useState('');
  const [assetRemoveOpen, setAssetRemoveOpen] = useState(false);
  const [recordExpanded, setRecordExpanded] = useState(false);
  const [recordIncludeVoided, setRecordIncludeVoided] = useState(false);
  const [recordDateFrom, setRecordDateFrom] = useState('');
  const [recordDateTo, setRecordDateTo] = useState('');
  const [recordFilter, setRecordFilter] = useState({ from: '', to: '' });
  const [visitIncludeCancelled, setVisitIncludeCancelled] = useState(false);
  const [visitCancelledOnly, setVisitCancelledOnly] = useState(false);
  const [visitDateFrom, setVisitDateFrom] = useState('');
  const [visitDateTo, setVisitDateTo] = useState('');
  const [visitFilter, setVisitFilter] = useState({ from: '', to: '' });
  const [collapsedVisitIds, setCollapsedVisitIds] = useState<Set<string>>(new Set());
  const [visitMenuId, setVisitMenuId] = useState('');
  const [recordMenuId, setRecordMenuId] = useState('');
  const [recordPreview, setRecordPreview] = useState<Encounter | null>(null);
  const [templateSource, setTemplateSource] = useState<Encounter | null>(null);
  const [templateName, setTemplateName] = useState('');
  const [templateCategory, setTemplateCategory] = useState('');
  const [templateSaving, setTemplateSaving] = useState(false);
  const recordTemplateTypes = useLiveQuery(() => db.recordTemplateTypes.orderBy('sortOrder').toArray(), [], []) ?? [];

  useEffect(() => {
    const requestedTab = params.get('tab');
    // 旧版患者页占位入口保留兼容：直接转到设置中的真实承接页面。
    if (requestedTab === 'ai') {
      navigate(`/management/imaging-ai?patientId=${encodeURIComponent(patientId)}`, { replace: true });
      return;
    }
    if (requestedTab === 'consents') {
      navigate('/management/consents', { replace: true });
      return;
    }
    setTab(parseTab(requestedTab));
  }, [params, navigate, patientId]);

  // 从技加工单“查看关联病历”进入：定位并打开对应就诊，消费一次参数后保留当前 Tab。
  const linkedEncounterId = params.get('encounterId');
  useEffect(() => {
    if (!linkedEncounterId || !patientId) return;
    const traceOnly = params.get('tab') === 'disinfection';
    let alive = true;
    void db.encounters.get(linkedEncounterId).then((target) => {
      if (!alive) return;
      if (target && target.patientId === patientId) {
        if (!traceOnly) {
          setRecordTarget(target);
          setRecordOpen(true);
        }
      } else {
        toast('关联病历不存在，或不属于当前患者。', 'error');
      }
      // 消毒追溯需要保留 encounterId 作为本次就诊筛选；其他入口仍消费一次并清理。
      if (!traceOnly || !target || target.patientId !== patientId) {
        const next = new URLSearchParams(window.location.search);
        next.delete('encounterId');
        setParams(next, { replace: true });
      }
    });
    return () => { alive = false; };
  }, [linkedEncounterId, patientId, params, setParams, toast]);

  useEffect(() => {
    if (!patient?.id) return;
    setRecentIds(rememberRecentPatient(patient.id));
  }, [patient?.id]);

  const recentPatients = useMemo(() => recentIds
    .map((id) => allPatients.find((item) => item.id === id))
    .filter((item): item is Patient => !!item), [recentIds, allPatients]);
  // 标签候选：标签管理中启用的标签 + 本门诊已使用过的标签；停用的标签不再作为候选。
  const tagColorMap = useMemo(() => new Map(tagDictionary.map((tag) => [tag.name, tag.color])), [tagDictionary]);
  const tagSuggestions = useMemo(() => {
    const presets = ['老年人', 'VIP', '会员', '高价值', '种植', '正畸', '牙周维护', '儿童口腔', '复诊', '外地患者'];
    const disabled = new Set(tagDictionary.filter((tag) => !tag.active).map((tag) => tag.name));
    const dictionary = tagDictionary.filter((tag) => tag.active).map((tag) => tag.name);
    const used = [...new Set(allPatients.flatMap((item) => item.tags))]
      .filter((tag) => tag !== '演示数据' && !disabled.has(tag));
    return [...new Set([...dictionary, ...used, ...presets])];
  }, [tagDictionary, allPatients]);
  const userMap = useMemo(() => new Map(users.map((user) => [user.id, user])), [users]);
  const firstVisitMap = useMemo(() => {
    const map = new Map<string, string>();
    recentEncounters.forEach((item: Encounter) => {
      if (item.status === 'CANCELLED') return;
      const previous = map.get(item.patientId);
      if (!previous || item.scheduledAt < previous) map.set(item.patientId, item.scheduledAt);
    });
    return map;
  }, [recentEncounters]);
  const dateFilteredVisits = encounters.filter((item) => {
    if (item.deletedAt) return false;
    const day = dateKeyLocal(item.scheduledAt);
    if (visitFilter.from && day < visitFilter.from) return false;
    if (visitFilter.to && day > visitFilter.to) return false;
    return true;
  });
  const visitStats = summarizeAppointmentStatuses(dateFilteredVisits);

  if (!patient) return <EmptyState title="患者不存在或已合并" description="请返回患者列表重新选择；合并记录保留交叉索引。" action={<Button onClick={() => navigate('/patients')}>返回患者中心</Button>} />;

  const currentEncounter = encounters.find((item) => item.status !== 'CANCELLED' && item.status !== 'BOOKED')
    ?? encounters.find((item) => item.status !== 'CANCELLED') ?? null;
  const treatmentGroups = buildTreatmentRecordGroups({ encounters, receivables: patientBills, users });
  const treatmentDetailGroup = treatmentGroups.find((group) => group.encounter.id === treatmentDetailId) ?? null;
  const openPricing = (encounter?: Encounter, intent: 'TREAT' | 'CHARGE' = 'TREAT') => {
    const target = encounter ?? currentEncounter;
    if (!target) { toast('该患者还没有就诊记录，请先挂号或新建预约后再划价收费。', 'info'); return; }
    if (intent === 'CHARGE') {
      const summary = treatmentGroups.find((group) => group.encounter.id === target.id);
      const billId = preferredCheckoutBillId(summary ? {
        billIds: summary.receivableIds,
        outstandingFen: summary.outstandingFen ?? 0,
      } : undefined);
      if (billId) { setCheckoutBillId(billId); return; }
      if (summary?.receivableIds.length) {
        toast('本次就诊的应收单已结清；如需补充处置，请点“处置”追加项目。', 'info');
        return;
      }
    }
    setPricingMode(intent);
    setPricingEncounter(target);
    setPricingOpen(true);
  };

  const changeTab = (next: DetailTab) => {
    setTab(next);
    const nextParams = new URLSearchParams(params);
    if (next === 'info') nextParams.delete('tab');
    else nextParams.set('tab', next);
    setParams(nextParams, { replace: true });
  };

  const openRecent = (id: string) => {
    if (id === patient.id) {
      changeTab('info');
      return;
    }
    navigate(`/patients/${id}`);
  };

  const removeRecent = (event: React.MouseEvent, id: string) => {
    event.stopPropagation();
    setRecentIds(removeRecentPatient(id));
  };

  const age = ageFromBirthDate(patient.birthDate, patient.age);
  // 年龄派生标签只用于展示：不写入患者标签库，年龄变化后自动更新。
  const autoTags = ageGroupTags(age);
  const effectivePatientTags = patientEffectiveTags(patient, membershipCards);
  const displayTags = [...new Set([...autoTags, ...effectivePatientTags.filter((tag) => tag !== '演示数据')])];
  const creator = userMap.get(patient.createdBy ?? creatorAudit?.actorId ?? '');
  // 与患者列表、今日工作台共用同一应收余额口径，包含未关联就诊的账单。
  const patientOutstandingFen = buildFinancialLinkIndex(patientBills).byPatient.get(patientId)?.outstandingFen ?? 0;
  const nextAppointment = getNextAppointment(encounters, patientId);
  const currentHistory = encounters.find((item) => item.chiefComplaint)?.chiefComplaint;
  const phoneRelation = patient.phoneRelation || '本人';
  const genderText = patient.gender === 'MALE' ? '男' : patient.gender === 'FEMALE' ? '女' : '未记录';

  const openBooking = () => setBookingPatientId(patient.id);
  const confirmCancelAppointment = async () => {
    if (!cancellingAppointment || !currentUser || appointmentSaving) return;
    setAppointmentSaving(true);
    try {
      await updateEncounterStatus(cancellingAppointment.id, 'CANCELLED', currentUser.id);
      toast('预约已取消，就诊记录已保留');
      setCancellingAppointment(null);
    } catch (error) {
      toast(error instanceof Error ? error.message : '取消预约失败', 'error');
    } finally {
      setAppointmentSaving(false);
    }
  };
  const openRegister = () => setEncounterDraft({ patientId: patient.id, registered: true });
  const notConnected = (label: string) => toast(`${label}尚未接入患者级业务数据，当前不会展示模拟记录。`, 'info');

  const openTagEditor = () => {
    setTagDraft(effectivePatientTags.filter((tag) => tag !== '演示数据'));
    setTagInput('');
    setTagOpen(true);
  };

  const toggleTag = (tag: string) => setTagDraft((current) =>
    current.includes(tag) ? current.filter((item) => item !== tag) : [...current, tag]);

  const addCustomTag = () => {
    const value = tagInput.trim();
    if (!value) return;
    if (value.length > 20) { toast('单个标签不能超过 20 个字符', 'error'); return; }
    setTagDraft((current) => current.includes(value) ? current : [...current, value]);
    setTagInput('');
  };

  const saveTags = async () => {
    if (!currentUser || tagSaving) return;
    setTagSaving(true);
    try {
      await updatePatientTags(patient.id, tagDraft, currentUser.id);
      // 新标签同步登记到「设置 → 标签管理」，两处共用同一份标签数据。
      const known = new Set(tagDictionary.map((tag) => tag.name));
      const missing = tagDraft.filter((tag) => tag !== '演示数据' && tag !== patient.groupName && !known.has(tag));
      let registered = 0;
      for (const name of missing) {
        try {
          await ensurePatientTag(name, currentUser.id);
          registered += 1;
        } catch {
          // 标签仍保存在患者档案上，不影响本次保存结果。
        }
      }
      toast(registered
        ? `患者标签已更新，${registered} 个新标签已加入「设置 → 标签管理」`
        : '患者标签已更新');
      setTagOpen(false);
    } catch (error) {
      toast(error instanceof Error ? error.message : '标签保存失败', 'error');
    } finally {
      setTagSaving(false);
    }
  };

  const recordEncounters = encounters.filter((item) => {
    if (item.status === 'CANCELLED' && !recordIncludeVoided) return false;
    const day = item.scheduledAt.slice(0, 10);
    if (recordFilter.from && day < recordFilter.from) return false;
    if (recordFilter.to && day > recordFilter.to) return false;
    return true;
  });
  const visitEncounters = dateFilteredVisits.filter((item) => {
    if (visitCancelledOnly) return item.status === 'CANCELLED';
    return item.status !== 'CANCELLED' || visitIncludeCancelled;
  });
  const visitAllExpanded = visitEncounters.length > 0 && visitEncounters.every((item) => !collapsedVisitIds.has(item.id));
  const toggleVisit = (id: string) => {
    setCollapsedVisitIds((previous) => {
      const next = new Set(previous);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };
  const toggleAllVisits = (expanded: boolean) => {
    setCollapsedVisitIds(expanded ? new Set() : new Set(visitEncounters.map((item) => item.id)));
  };
  const templateTypeNames = recordTemplateTypes.length
    ? recordTemplateTypes.map((item) => item.name)
    : RECORD_TEMPLATE_CATEGORIES;
  const startRecord = (target?: Encounter) => {
    const encounter = target
      ?? encounters.find((item) => item.status !== 'CANCELLED' && item.status !== 'BOOKED')
      ?? encounters.find((item) => item.status !== 'CANCELLED');
    if (!encounter) { toast('该患者还没有就诊记录，请先新建预约或挂号。', 'info'); return; }
    setRecordTarget(encounter);
    setRecordOpen(true);
  };
  const printEncounter = (encounter: Encounter) => {
    const values = Object.fromEntries(RECORD_FIELD_KEYS.map((key) => [key, encounter[key] ?? ''])) as Record<RecordTextField, string>;
    printRecord(patient, encounter, values, userMap.get(encounter.dentistId)?.name ?? '');
  };
  const openRecordTemplate = (encounter: Encounter) => {
    const visitLabel = VISIT_TYPE_LABELS[encounter.visitType];
    setTemplateSource(encounter);
    setTemplateName(`${formatDate(encounter.scheduledAt)} ${visitLabel}病历`);
    setTemplateCategory(templateTypeNames.includes(visitLabel) ? visitLabel : templateTypeNames[0] ?? '');
  };
  const saveEncounterTemplate = async () => {
    if (!templateSource || !currentUser) return;
    setTemplateSaving(true);
    try {
      const contents = Object.fromEntries(
        RECORD_FIELD_KEYS.map((key) => [key, templateSource[key]?.trim() || undefined]),
      ) as Record<RecordTextField, string | undefined>;
      await saveRecordTemplate({
        name: templateName, category: templateCategory, ...contents, active: true,
      }, currentUser.id);
      toast('已另存为病历模板');
      setTemplateSource(null);
    } catch (error) {
      toast(error instanceof Error ? error.message : '另存模板失败', 'error');
    } finally {
      setTemplateSaving(false);
    }
  };

  const assetFilterGroup = ASSET_FILTER_TABS.find((item) => item.id === assetFilterTab);
  const filteredAssets = assets.filter((asset) => !assetFilterGroup || assetFilterGroup.id === 'ALL' || assetFilterGroup.categories.includes(asset.category));
  const downloadAsset = async (asset: ClinicalAsset) => {
    const blob = await getAssetBlob(asset);
    if (!blob) { toast('原始文件不存在，请从备份恢复', 'error'); return; }
    downloadBlob(blob, asset.fileName);
  };
  const toggleAssetBatch = (id: string) => setAssetBatchIds((prev) => {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });
  const exitAssetBatch = () => { setAssetBatchMode(null); setAssetBatchIds(new Set()); };
  const runAssetBatchDownload = async () => {
    const targets = assets.filter((asset) => assetBatchIds.has(asset.id));
    if (!targets.length) { toast('请先勾选要下载的影像', 'info'); return; }
    let count = 0;
    for (const asset of targets) {
      const blob = await getAssetBlob(asset);
      if (blob) { downloadBlob(blob, asset.fileName); count += 1; }
    }
    toast(count === targets.length ? `已下载 ${count} 个文件` : `已下载 ${count} 个文件，${targets.length - count} 个原件缺失`, count === targets.length ? 'success' : 'info');
    exitAssetBatch();
  };
  const openAssetBatchRemove = () => {
    if (!assetBatchIds.size) { toast('请先勾选要移除的影像', 'info'); return; }
    setAssetRemoveTarget(null); setAssetRemoveReason(''); setAssetRemoveOpen(true);
  };
  const confirmAssetRemove = async () => {
    if (!assetRemoveReason.trim()) { toast('请填写移除原因', 'error'); return; }
    const targets = assetRemoveTarget ? [assetRemoveTarget] : assets.filter((asset) => assetBatchIds.has(asset.id));
    for (const asset of targets) await removeAsset(asset.id, assetRemoveReason, currentUser!.id);
    toast('影像已标记移除，原件与审计记录保留');
    setAssetRemoveOpen(false); setAssetRemoveTarget(null); setAssetRemoveReason('');
    setAssetPreview(null);
    exitAssetBatch();
  };

  return (
    <div className="patient-detail-page patient-profile-page">
      <div className="patient-profile-layout">
        <aside className="patient-recent-column">
          <div className="patient-recent-tabs">
            <button type="button" onClick={() => navigate(returnTo)}>患者分组</button>
            <button type="button" className="active">最近查看</button>
          </div>
          <div className="patient-recent-list">
            {recentPatients.map((recent) => {
              const recentAge = ageFromBirthDate(recent.birthDate, recent.age);
              const recentFirstVisit = firstVisitMap.get(recent.id);
              return (
                <article key={recent.id} className={`patient-recent-card ${recent.id === patient.id ? 'active' : ''}`}>
                  <button type="button" className="patient-recent-open" onClick={() => openRecent(recent.id)} aria-label={`查看 ${recent.name} 的档案`}>
                    <PatientAvatar patient={recent} size={50} />
                    <span className="patient-recent-card-body">
                      <span className="patient-recent-name">
                        <strong>{recent.name}</strong>
                        {recent.groupName && <i className="patient-mini-tag">{recent.groupName}</i>}
                      </span>
                      <span className="patient-recent-meta">
                        {recent.gender === 'FEMALE' ? '女' : recent.gender === 'MALE' ? '男' : '未记录'}
                        <em>|</em>{recentAge === null ? '无' : `${recentAge}岁`}<em>|</em>{recent.phone || '无电话'}
                      </span>
                    </span>
                  </button>
                  <button type="button" className="patient-recent-remove" aria-label={`从最近查看移除 ${recent.name}`} onClick={(event) => removeRecent(event, recent.id)}><X size={13} /></button>
                  <div className="patient-recent-first-visit">初诊时间：{recentFirstVisit ? formatDate(recentFirstVisit, true) : '暂无'}</div>
                  <div className="patient-recent-actions">
                    <button type="button" onClick={() => setEncounterDraft({ patientId: recent.id, registered: true })}>挂号</button>
                    <button type="button" onClick={() => setBookingPatientId(recent.id)}>预约</button>
                  </div>
                </article>
              );
            })}
            {recentPatients.length === 0 && <div className="patient-recent-empty"><UsersRound size={22} /><span>暂无最近查看患者</span></div>}
          </div>
        </aside>

        <main className="patient-profile-main">
          <section className="patient-summary-card">
            <div className="patient-summary-identity">
              <PatientAvatar patient={patient} size={68} />
              <div>
                <div className="patient-summary-name">
                  <h1>{patient.name}</h1>
                  <span className={`patient-gender-tag ${patient.gender === 'MALE' ? 'male' : 'female'}`}>{patient.gender === 'MALE' ? '男' : patient.gender === 'FEMALE' ? '女' : '?'}</span>
                  {nextAppointment && <span className="patient-status-tag appointment patient-appointment-tag" title={`下次预约 ${formatDate(nextAppointment.scheduledAt, true)}`}>预约</span>}
                  <button type="button" className="patient-name-plus" title="添加患者标签" aria-label="添加患者标签" onClick={openTagEditor}><Plus size={13} /></button>
                  {displayTags.map((tag) => {
                    const auto = autoTags.includes(tag) || tag === MEMBERSHIP_TAG_NAME;
                    const color = tagColorMap.get(tag) ?? (tag === CHILD_TAG ? '#3d7bd6' : tag === SENIOR_TAG ? '#b67524' : undefined);
                    const hint = tag === MEMBERSHIP_TAG_NAME
                      ? '系统标签：当前存在生效会员卡；到期、待生效或取消后自动移除'
                      : auto
                        ? `自动标签：按年龄 ${age} 岁判定（${tag === CHILD_TAG ? '小于 14 岁' : '60 岁及以上'}）`
                        : `患者标签：${tag}${color ? '' : '（未在标签管理中登记）'}`;
                    return (
                      <span
                        key={tag}
                        className={`patient-mini-tag${auto ? ' auto' : ''}`}
                        title={hint}
                        style={color ? { background: `${color}20`, color } : undefined}
                      >{tag}</span>
                    );
                  })}
                  {patient.tags.includes('演示数据') && <Badge tone="orange">演示数据</Badge>}
                </div>
                <div className="patient-summary-number-line">
                  <span>病历号：{patient.chartNo}</span>
                  <span>手机号：{patient.phone || '未记录'}</span>
                  <span>年龄：{age === null ? '' : `${age}岁`}</span>
                </div>
              </div>
            </div>

            <div className="patient-summary-meta">
              <div className="patient-summary-group"><span>分组：</span><strong>{patient.groupName || '未分组'}</strong><button type="button" title="编辑分组和档案" aria-label="编辑分组" onClick={() => setEditOpen(true)}><Plus size={12} /></button></div>
              <div><span>创建人：</span><strong title={creator?.name}>{creator?.name || '未记录'}</strong></div>
              <div><span>创建时间：</span><strong>{formatDate(patient.createdAt)}</strong></div>
              <div><span>欠费：</span><strong className={patientOutstandingFen > 0 ? 'patient-debt-amount' : undefined}>{patientOutstandingFen > 0 ? formatMoneyFen(patientOutstandingFen, true) : '无欠费'}</strong></div>
            </div>

            <div className="patient-summary-actions">
              <Button icon={<ScanLine size={15} />} onClick={() => notConnected('患者扫一扫')}>患者扫一扫</Button>
              <Button icon={<CalendarPlus size={15} />} onClick={openBooking}>新建预约</Button>
              <Button icon={<Pencil size={14} />} onClick={() => setEditOpen(true)}>编辑</Button>
            </div>
          </section>

          <div className="patient-profile-tabs-bar">
            <div className="patient-profile-tabs-row">
              <nav className="patient-profile-tabs" aria-label="患者业务分类">
                {DETAIL_TABS.map((item) => (
                  <button key={item.id} type="button" role="tab" aria-selected={tab === item.id} className={tab === item.id ? 'active' : ''} onClick={() => changeTab(item.id)}>
                    <span>{item.label}</span>
                  </button>
                ))}
              </nav>
              <button type="button" className="patient-profile-tab-settings" title="病历字段与模板设置" aria-label="病历字段与模板设置" onClick={() => navigate('/management/records')}><Settings2 size={16} /></button>
            </div>
            <div className="patient-profile-quick-links" aria-label="患者模块快捷入口">
              <button type="button" onClick={() => changeTab('follow')}>随访与提醒</button>
              <button type="button" onClick={() => setPerioOpen(true)}>牙周检查</button>
              <button type="button" onClick={() => changeTab('assets')}>影像与资料</button>
            </div>
          </div>

          {tab === 'info' && (
            <div className="patient-info-sections">
              <section className="profile-info-section">
                <SectionTitle title="基本信息" />
                <div className="patient-basic-grid">
                  <InfoLine label="患者名称" value={patient.name} />
                  <InfoLine label="性别" value={genderText} />
                  <InfoLine label="病历号" value={patient.chartNo} />
                  <InfoLine label="出生日期" value={patient.birthDate ? formatDate(patient.birthDate) : ''} />
                  <InfoLine label="年龄" value={age === null ? '' : `${age}岁`} />
                  <InfoLine label="证件" value={patient.idNumber || ''} />
                  <div className="patient-basic-avatar"><span>头像：</span><PatientAvatar patient={patient} size={82} /></div>
                </div>
              </section>

              <section className="profile-info-section">
                <SectionTitle title="联系方式" />
                <div className="patient-contact-grid">
                  <InfoLine label="手机号" value={patient.phone ? `（${phoneRelation}）${patient.phone}` : ''} />
                  <InfoLine label="备用手机号" value={patient.secondaryPhone ? `${patient.secondaryPhoneRelation ? `（${patient.secondaryPhoneRelation}）` : ''}${patient.secondaryPhone}` : ''} />
                </div>
              </section>

              <section className="profile-info-section">
                <SectionTitle title="患者信息" />
                <div className="patient-background-grid">
                  <InfoLine label="患者来源" value={patient.sourceChannel || patient.source || ''} />
                  <InfoLine label="患者标签" value={effectivePatientTags.join('、')} />
                  <InfoLine label="联系地址" value={patient.address || ''} />
                  <InfoLine label="患者职业" value={patient.occupation || ''} />
                </div>
                <div className="patient-history-lines">
                  <InfoLine label="现病史" value={currentHistory || ''} />
                  <InfoLine label="既往史" value={patient.medicalHistory || ''} />
                  <InfoLine label="过敏史" value={patient.allergies || ''} warning={!!patient.allergies} />
                  <InfoLine label="患者备注" value={patient.notes || ''} />
                </div>
              </section>

              <section className="profile-info-section patient-family-section">
                <SectionTitle title="亲友关系" />
                {familyRelations.length ? (
                  <div className="patient-family-table-wrap">
                    <table className="patient-family-table">
                      <thead><tr><th>关系</th><th>亲友</th><th>病历号</th><th>性别</th><th>手机号</th><th>备注</th></tr></thead>
                      <tbody>
                        {familyRelations.map((relation) => {
                          const relative = familyPatientMap.get(relation.relativePatientId);
                          return (
                            <tr key={relation.id}>
                              <td><span className="family-relation-name">{relation.relationName}</span></td>
                              <td>{relative ? <button type="button" className="family-patient-link" onClick={() => navigate(`/patients/${relative.id}`)}>{relative.name}</button> : '档案缺失'}</td>
                              <td className="family-mono">{relative?.chartNo || '—'}</td>
                              <td>{relative?.gender === 'MALE' ? '男' : relative?.gender === 'FEMALE' ? '女' : '—'}</td>
                              <td className="family-mono">{relative?.phone || '—'}</td>
                              <td className="family-note-cell" title={relation.note}>{relation.note || <span className="family-muted">—</span>}</td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                ) : (
                  <div className="patient-family-empty">暂无亲友关系，添加后可在双方患者档案中快速查看。</div>
                )}
                <div className="patient-family-actions">
                  <Button size="sm" onClick={() => setFamilyAddOpen(true)}>添加亲友关系</Button>
                  <Button size="sm" disabled={!familyRelations.length} onClick={() => setFamilyEditOpen(true)}>编辑亲友关系</Button>
                  <Button size="sm" variant="ghost" icon={<Settings2 size={14} />} aria-label="亲友关系设置" title="亲友关系设置" onClick={() => { void ensureFamilyRelationTypes().catch(() => undefined); setFamilyTypesOpen(true); }} />
                </div>
              </section>
            </div>
          )}

          {tab === 'visits' && (
            <section className="patient-tab-panel visit-history-panel">
              <div className="visit-history-toolbar">
                <div className="visit-history-toolbar-left">
                  <label className="emr-check">
                    <input
                      type="checkbox"
                      checked={visitAllExpanded}
                      ref={(input) => { if (input) input.indeterminate = visitEncounters.some((item) => collapsedVisitIds.has(item.id)) && visitEncounters.some((item) => !collapsedVisitIds.has(item.id)); }}
                      onChange={(event) => toggleAllVisits(event.target.checked)}
                    />
                    全部展开
                  </label>
                  <label className="emr-check visit-cancelled-check">
                    <input
                      type="checkbox"
                      checked={visitIncludeCancelled || visitCancelledOnly}
                      onChange={(event) => {
                        setVisitIncludeCancelled(event.target.checked);
                        setVisitCancelledOnly(false);
                      }}
                    />
                    包含已取消
                  </label>
                </div>
                <div className="visit-history-toolbar-right">
                  <div className={`visit-date-range${visitDateFrom || visitDateTo ? ' has-value' : ''}`} aria-label="就诊日期范围">
                    <CalendarDays size={15} className="visit-date-range-leading-icon" aria-hidden="true" />
                    <DateTimePicker
                      aria-label="就诊开始日期"
                      trigger="input"
                      className="visit-date-input"
                      placeholder="开始日期"
                      value={visitDateFrom}
                      max={visitDateTo || undefined}
                      onChange={(next) => setVisitDateFrom(next)}
                    />
                    <span className="visit-date-range-separator"><ChevronRight size={13} /></span>
                    <DateTimePicker
                      aria-label="就诊结束日期"
                      trigger="input"
                      className="visit-date-input"
                      placeholder="结束日期"
                      value={visitDateTo}
                      min={visitDateFrom || undefined}
                      onChange={(next) => setVisitDateTo(next)}
                    />
                    {(visitDateFrom || visitDateTo) && (
                      <button
                        type="button"
                        className="visit-date-range-clear"
                        aria-label="清空就诊日期范围"
                        title="清空日期"
                        onClick={() => {
                          setVisitDateFrom('');
                          setVisitDateTo('');
                          setVisitFilter({ from: '', to: '' });
                        }}
                      >
                        <X size={13} />
                      </button>
                    )}
                  </div>
                  <Button size="sm" variant="primary" icon={<Search size={14} />} onClick={() => setVisitFilter({ from: visitDateFrom, to: visitDateTo })}>查询</Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    className="visit-filter-reset"
                    icon={<RotateCcw size={13} />}
                    disabled={!visitDateFrom && !visitDateTo && !visitFilter.from && !visitFilter.to}
                    onClick={() => { setVisitDateFrom(''); setVisitDateTo(''); setVisitFilter({ from: '', to: '' }); }}
                  >重置</Button>
                </div>
              </div>

              <div className="visit-status-summary" aria-label="当前日期范围预约统计，取消不计入到院和完成">
                <div className="visit-status-summary-item">
                  <span>总预约</span><strong>{visitStats.total}</strong>
                </div>
                <div className="visit-status-summary-item">
                  <span>有效预约</span><strong>{visitStats.valid}</strong>
                </div>
                <div className="visit-status-summary-item">
                  <span>已到院</span><strong>{visitStats.arrived}</strong>
                </div>
                <div className="visit-status-summary-item">
                  <span>已完成</span><strong>{visitStats.completed}</strong>
                </div>
                <button
                  type="button"
                  className={`visit-status-summary-item is-cancelled${visitCancelledOnly ? ' is-active' : ''}`}
                  aria-pressed={visitCancelledOnly}
                  disabled={visitStats.cancelled === 0}
                  title={visitStats.cancelled ? '只看当前日期范围内已取消的预约' : '当前日期范围没有取消记录'}
                  onClick={() => {
                    setVisitCancelledOnly((current) => !current);
                    setVisitIncludeCancelled(true);
                  }}
                >
                  <span>已取消</span><strong>{visitStats.cancelled}</strong>
                </button>
                <span className="visit-status-summary-note">按原预约日期统计 · 取消不计入到院与完成</span>
              </div>

              {visitCancelledOnly && (
                <div className="visit-cancelled-filter-notice">
                  <span>正在只看已取消预约（{visitStats.cancelled}）</span>
                  <button type="button" onClick={() => { setVisitCancelledOnly(false); setVisitIncludeCancelled(true); }}>返回全部记录</button>
                </div>
              )}

              {visitEncounters.length === 0 ? (
                <EmptyState
                  compact
                  icon={<CalendarPlus size={26} strokeWidth={1.5} />}
                  title={visitCancelledOnly ? '当前范围没有取消记录' : visitStats.total > 0 ? '没有符合显示条件的记录' : '暂无就诊记录'}
                  description={visitCancelledOnly
                    ? '取消记录仍保留在统计中；可返回全部记录查看有效预约。'
                    : visitStats.total > 0
                      ? '当前隐藏了已取消预约，可勾选“包含已取消”或点击上方取消数量查看。'
                      : '当前日期范围内没有预约或挂号记录，可调整筛选条件或为患者新建预约。'}
                  action={<Button size="sm" variant="primary" icon={<Plus size={13} />} onClick={openBooking}>新建预约</Button>}
                />
              ) : (
                <div className="visit-history-list">
                  {visitEncounters.map((encounter) => {
                    const registered = !!encounter.registeredAt && ['BOOKED', 'ARRIVED'].includes(encounter.status);
                    const collapsed = collapsedVisitIds.has(encounter.id);
                    const status = ENCOUNTER_STATUS[encounter.status];
                    const canCancel = ['BOOKED', 'ARRIVED'].includes(encounter.status);
                    return (
                      <article className={`visit-history-card${collapsed ? ' is-collapsed' : ''}${encounter.status === 'CANCELLED' ? ' is-cancelled' : ''}`} key={encounter.id}>
                        <header className="visit-history-head">
                          <span className={`visit-kind-badge${registered ? ' is-registration' : ''}`}>{registered ? '挂号' : '就诊'}</span>
                          <div className="visit-history-summary">
                            <span>
                              {registered ? '到达时间' : '预约时间'}：
                              <strong>{formatDate(registered && encounter.arrivedAt ? encounter.arrivedAt : encounter.scheduledAt, true)}</strong>
                            </span>
                            <i />
                            <span>医生：<strong>{userMap.get(encounter.dentistId)?.name ?? '未指定'}</strong></span>
                            <i />
                            <span>就诊类型：<strong>{VISIT_TYPE_LABELS[encounter.visitType]}</strong></span>
                            <Badge tone={status.tone as never}>{encounter.status === 'COMPLETED' && encounter.leftAt ? '已离店' : status.label}</Badge>
                          </div>
                          <div className="visit-history-actions">
                            {canCancel && (
                              <>
                                <button type="button" onClick={() => setEditingAppointment(encounter)}>{registered ? '修改挂号' : '修改预约'}</button>
                                <i />
                                <button type="button" className="danger" onClick={() => setCancellingAppointment(encounter)}>{registered ? '取消挂号' : '取消预约'}</button>
                              </>
                            )}
                            <button type="button" onClick={() => setRecordTarget(encounter)}>查看病历</button>
                            <div className="visit-history-more">
                              <button type="button" aria-label={`更多就诊操作 ${formatDate(encounter.scheduledAt, true)}`} aria-expanded={visitMenuId === encounter.id} onClick={() => setVisitMenuId((id) => id === encounter.id ? '' : encounter.id)}>
                                更多 <ChevronDown size={12} />
                              </button>
                              {visitMenuId === encounter.id && (
                                <div className="visit-history-menu">
                                  <button type="button" onClick={() => { setVisitMenuId(''); setEditingAppointment(encounter); }}>编辑预约信息</button>
                                  <button type="button" onClick={() => { setVisitMenuId(''); setRecordTarget(encounter); }}>查看 / 编辑病历</button>
                                  <button type="button" onClick={() => { setVisitMenuId(''); changeTab('records'); }}>进入电子病历</button>
                                </div>
                              )}
                            </div>
                            <button
                              type="button"
                              className="visit-expand-button"
                              aria-label={`${collapsed ? '展开' : '收起'} ${formatDate(encounter.scheduledAt, true)} 的就诊详情`}
                              aria-expanded={!collapsed}
                              onClick={() => toggleVisit(encounter.id)}
                            >
                              {collapsed ? <ChevronDown size={15} /> : <ChevronUp size={15} />}
                            </button>
                          </div>
                        </header>
                        {!collapsed && (
                          <div className="visit-history-body">
                            <div className="visit-detail-row">
                              <div className="visit-detail-field visit-projects">
                                <span>预约项目：</span>
                                <p>{encounter.treatmentTags?.length ? encounter.treatmentTags.join('、') : '未选择项目'}</p>
                              </div>
                              <div className="visit-detail-field visit-booking-note">
                                <span>预约备注：</span>
                                <p>{encounter.notes || '无'}</p>
                              </div>
                              <div className="visit-detail-field">
                                <span>椅位：</span>
                                <p>{encounter.chair || '未安排'}</p>
                              </div>
                            </div>
                            <div className="visit-detail-row visit-clinical-row">
                              <div className="visit-detail-field visit-chief-complaint">
                                <span>主诉：</span>
                                <p>{encounter.chiefComplaint || '未填写'}</p>
                              </div>
                              <div className="visit-detail-field">
                                <span>到院：</span>
                                <p>{encounter.arrivedAt ? formatDate(encounter.arrivedAt, true) : '尚未到院'}</p>
                              </div>
                              <div className="visit-detail-field">
                                <span>时长：</span>
                                <p>{encounter.durationMinutes ?? 30} 分钟</p>
                              </div>
                            </div>
                            {encounter.status !== 'CANCELLED' && (
                              <div className="visit-record-link">
                                <button type="button" onClick={() => setRecordTarget(encounter)}>
                                  <FileText size={13} />
                                  {hasVisitRecordContent(encounter) ? '修改本次病历' : '填写本次病历'}
                                </button>
                              </div>
                            )}
                          </div>
                        )}
                      </article>
                    );
                  })}
                  <div className="visit-history-end"><span />到底了<span /></div>
                </div>
              )}
            </section>
          )}

          {tab === 'records' && (
            <section className="patient-tab-panel emr-panel">
              <div className="emr-toolbar">
                <div className="emr-toolbar-left">
                  <Button size="sm" variant="primary" icon={<Plus size={13} />} onClick={() => startRecord()}>新增病历</Button>
                  <Button size="sm" icon={<Stethoscope size={13} />} onClick={() => setPerioOpen(true)}>牙周检查</Button>
                  <label className="emr-check">
                    <input type="checkbox" checked={recordExpanded} onChange={(event) => setRecordExpanded(event.target.checked)} />
                    全部展开
                  </label>
                </div>
                <div className="emr-toolbar-right">
                  <label className="emr-check">
                    <input type="checkbox" checked={recordIncludeVoided} onChange={(event) => setRecordIncludeVoided(event.target.checked)} />
                    包含已作废病历
                  </label>
                  <div className="emr-date-range">
                    <span>就诊日期：</span>
                    <DateTimePicker aria-label="病历开始日期" trigger="input" value={recordDateFrom} onChange={(next) => setRecordDateFrom(next)} />
                    <em>-</em>
                    <DateTimePicker aria-label="病历结束日期" trigger="input" value={recordDateTo} onChange={(next) => setRecordDateTo(next)} />
                  </div>
                  <Button size="sm" variant="primary" onClick={() => setRecordFilter({ from: recordDateFrom, to: recordDateTo })}>查询</Button>
                  <Button size="sm" onClick={() => { setRecordDateFrom(''); setRecordDateTo(''); setRecordFilter({ from: '', to: '' }); }}>重置</Button>
                </div>
              </div>

              {recordEncounters.length === 0 ? (
                <EmptyState
                  compact
                  icon={<FileText size={26} strokeWidth={1.5} />}
                  title="暂无电子病历"
                  description="当前查询范围内没有就诊病历；可调整就诊日期后重新查询，或新增一次病历。"
                  action={<Button size="sm" variant="primary" icon={<Plus size={13} />} onClick={() => startRecord()}>新增病历</Button>}
                />
              ) : (
                <div className="emr-list">
                  {recordEncounters.map((item) => {
                    const fields = RECORD_FIELD_KEYS.filter((key) => item[key]?.trim());
                    return (
                      <article className={`emr-card${recordExpanded ? ' expanded' : ''}`} key={item.id}>
                        <header className="emr-card-head">
                          <div className="emr-card-meta">
                            <span>就诊日期: {formatDate(item.scheduledAt, true)}</span>
                            <i />
                            <span>医生: {userMap.get(item.dentistId)?.name || '未指定'}</span>
                            <i />
                            <span>就诊类型: {VISIT_TYPE_LABELS[item.visitType]}</span>
                            <Badge tone={ENCOUNTER_STATUS[item.status].tone as never}>{ENCOUNTER_STATUS[item.status].label}</Badge>
                          </div>
                          <div className="emr-card-actions">
                            <button type="button" disabled={!fields.length} title={fields.length ? '把本次病历内容另存为模板' : '本次病历暂无内容'} onClick={() => openRecordTemplate(item)}>另存模板</button>
                            <button type="button" onClick={() => setRecordPreview(item)}>查看/打印</button>
                            <button type="button" onClick={() => startRecord(item)}>编辑</button>
                            <div className="emr-card-more">
                              <button type="button" onClick={() => setRecordMenuId((id) => (id === item.id ? '' : item.id))}>更多 <ChevronDown size={11} /></button>
                              {recordMenuId === item.id && (
                                <div className="emr-card-menu">
                                  <button type="button" onClick={() => { setRecordMenuId(''); changeTab('visits'); }}>查看就诊记录</button>
                                  <button type="button" onClick={() => { setRecordMenuId(''); changeTab('assets'); }}>查看影像资料</button>
                                </div>
                              )}
                            </div>
                          </div>
                        </header>
                        <div className="emr-card-body">
                          {fields.length ? fields.map((key) => (
                            <div className="emr-field" key={key}>
                              <span className="emr-field-label">{RECORD_FIELD_LABELS[key]}：</span>
                              <p className="emr-field-text">{item[key]}</p>
                            </div>
                          )) : (
                            <div className="emr-card-blank">
                              本次就诊尚未书写病历内容。
                              <button type="button" onClick={() => startRecord(item)}>立即填写</button>
                            </div>
                          )}
                        </div>
                      </article>
                    );
                  })}
                </div>
              )}

              {(exams.length > 0 || reports.length > 0) && (
                <div className="emr-related">
                  <h3>检查与报告</h3>
                  <RecordList rows={[
                    ...exams.map((item) => ({
                      title: `牙周检查 ${item.examNo}`, meta: `${EXAM_TYPE_LABELS[item.type]} · ${item.examinedAt}`,
                      status: EXAM_STATUS[item.status], onClick: () => navigate(`/perio/${item.id}`),
                    })),
                    ...reports.map((item) => ({
                      title: `报告 · ${item.title}`, meta: `${item.reportNo} · ${REPORT_STATUS[item.status].label}`,
                      status: REPORT_STATUS[item.status], onClick: () => navigate(`/reports/${item.id}`),
                    })),
                  ]} empty="暂无检查与报告" />
                </div>
              )}
            </section>
          )}


          {tab === 'oral-exam' && (
            <OralExamPanel
              key={patient.id}
              patient={patient}
              encounters={encounters}
              exams={exams}
              receivables={patientBills}
              onOpenEncounter={(encounter) => { setRecordTarget(encounter); setRecordOpen(true); }}
            />
          )}

          {tab === 'assets' && (
            <div className="patient-assets-section">
              <div className="patient-assets-toolbar">
                <div className="patient-assets-actions">
                  <button type="button" className="patient-assets-btn primary" onClick={() => setAssetUploadOpen(true)}><Plus size={13} />影像上传</button>
                  <button type="button" className="patient-assets-btn capture" title="前往设置查看影像设备接入与文件导入方式" onClick={() => navigate('/management/integrations')}>影像采集 / 设备接入</button>
                  <div className="patient-assets-batch">
                    <button type="button" className="patient-assets-btn batch" onClick={() => setAssetBatchMenuOpen((open) => !open)}>批量操作 <ChevronDown size={12} /></button>
                    {assetBatchMenuOpen && (
                      <div className="patient-assets-batch-menu">
                        <button type="button" onClick={() => { setAssetBatchMenuOpen(false); setAssetBatchMode('download'); setAssetBatchIds(new Set()); }}>批量下载</button>
                        <button type="button" onClick={() => { setAssetBatchMenuOpen(false); setAssetBatchMode('remove'); setAssetBatchIds(new Set()); }}>批量移除</button>
                      </div>
                    )}
                  </div>
                  {assetBatchMode && (
                    <div className="patient-assets-batch-bar">
                      <span>已选 {assetBatchIds.size} 项</span>
                      <button type="button" onClick={assetBatchMode === 'download' ? runAssetBatchDownload : openAssetBatchRemove}>{assetBatchMode === 'download' ? '下载所选' : '移除所选'}</button>
                      <button type="button" onClick={exitAssetBatch}>退出批量</button>
                    </div>
                  )}
                </div>
                <div className="patient-assets-filter-tabs" role="tablist" aria-label="影像分类筛选">
                  {ASSET_FILTER_TABS.map((item) => (
                    <button key={item.id} type="button" role="tab" aria-selected={assetFilterTab === item.id} className={assetFilterTab === item.id ? 'active' : ''} onClick={() => setAssetFilterTab(item.id)}>{item.label}</button>
                  ))}
                </div>
              </div>
              <div className="patient-assets-panel">
                {filteredAssets.length ? (
                  <div className="patient-assets-grid imaging-grid">
                    {filteredAssets.map((asset) => (
                      <AssetGalleryCard
                        key={asset.id}
                        asset={asset}
                        patient={patient}
                        showPatient={false}
                        selectionMode={!!assetBatchMode}
                        selected={assetBatchIds.has(asset.id)}
                        onOpen={() => setAssetPreview(asset)}
                        onToggleSelect={() => toggleAssetBatch(asset.id)}
                        onDownload={() => void downloadAsset(asset)}
                      />
                    ))}
                  </div>
                ) : (
                  <div className="patient-assets-empty"><ScanLine size={38} strokeWidth={1.2} /><span>暂无数据</span></div>
                )}
              </div>
            </div>
          )}

          {tab === 'follow' && <FollowUpPanel patient={patient} />}

          {tab === 'treatments' && (
            <TreatmentRecordPanel
              encounters={encounters}
              receivables={patientBills}
              users={users}
              onAdd={() => openPricing()}
              onPriceEncounter={(encounter) => openPricing(encounter, 'TREAT')}
              onPriceCharge={(encounter) => openPricing(encounter, 'CHARGE')}
              onCheckout={(billId) => setCheckoutBillId(billId)}
              onViewDetail={(encounterId) => setTreatmentDetailId(encounterId)}
            />
          )}

          {tab === 'disinfection' && <PatientDisinfectionTrace patientId={patient.id} encounterId={linkedEncounterId ?? undefined} />}

          {tab === 'finance' && (
            <ChargeManagementPanel patientId={patient.id} onAddCharge={() => openPricing(undefined, 'CHARGE')} />
          )}

          {tab === 'lab' && (
            <RecordPanel
              title="技加工"
              description="该患者的义齿与技工加工单；在此新建或修改后会同步到技加工模块，无需跳转。"
              action={<Button size="sm" variant="primary" icon={<Plus size={13} />} onClick={() => { setLabEditing(null); setLabOpen(true); }}>新建技加工</Button>}
            >
              {labOrders.length ? <div className="patient-lab-list">
                {labOrders.map((order) => {
                  const teeth = labOrderItems(order).map(labOrderItemTeeth).filter(Boolean).join('；');
                  return <article className="patient-lab-card" key={order.id}>
                    <div className="patient-lab-card-head">
                      <button type="button" className="patient-lab-card-main" onClick={() => { setLabEditing(order); setLabOpen(true); }} aria-label={`编辑加工单 ${order.orderNo}`}>
                        <strong>{order.orderNo} · {order.labName}</strong>
                        <small>{[labOrderDisplayName(order), teeth && `牙位 ${teeth}`, `共 ${labOrderQuantity(order)} 件`, order.expectedAt && `预计 ${formatDate(order.expectedAt)}`].filter(Boolean).join(' · ')}</small>
                      </button>
                      <Badge tone={LAB_STATUS_TONES[order.status]}>{LAB_STATUS_LABELS[order.status]}</Badge>
                      <button type="button" className="patient-record-open" onClick={() => { setLabEditing(order); setLabOpen(true); }}>打开</button>
                    </div>
                    <LabOrderPipeline order={order} reworkCount={labReworkCounts.get(order.id) ?? 0} />
                  </article>;
                })}
              </div> : <EmptyState
                compact
                title="暂无技加工单"
                description="可直接在本页新建，保存后自动同步到技加工模块。"
                action={<Button size="sm" variant="primary" icon={<Plus size={13} />} onClick={() => { setLabEditing(null); setLabOpen(true); }}>新建技加工</Button>}
              />}
            </RecordPanel>
          )}

          {tab === 'membership' && <MembershipPanel patient={patient} onGoToFinance={() => changeTab('finance')} />}
          {tab === 'consultations' && <ConsultationPanel patient={patient} />}
          {tab === 'consumables' && (
            <PatientTechConsumablePanel
              patientId={patient.id}
              onAddCharge={() => openPricing(undefined, 'CHARGE')}
              onOpenFinance={() => changeTab('finance')}
            />
          )}
          {tab === 'prescriptions' && <UnavailablePanel title="处方管理" description="处方开具、药品配伍与签署功能尚未接入，当前不显示模拟处方。" />}
        </main>
      </div>

      <PatientFormModal open={editOpen} onClose={() => setEditOpen(false)} patient={patient} />
      <AddFamilyRelationModal open={familyAddOpen} onClose={() => setFamilyAddOpen(false)} patient={patient} />
      <EditFamilyRelationsModal open={familyEditOpen} onClose={() => setFamilyEditOpen(false)} patient={patient} onOpenPatient={(id) => navigate(`/patients/${id}`)} />
      <FamilyRelationTypeModal open={familyTypesOpen} onClose={() => setFamilyTypesOpen(false)} />
      <Modal
        open={tagOpen}
        onClose={() => setTagOpen(false)}
        title="患者标签"
        width={520}
        description={`维护 ${patient.name} 的「老年人」「VIP」等标签；候选标签来自「设置 → 标签管理」，保存后显示在姓名旁并可用于患者列表筛选。`}
        footer={<>
          <Button onClick={() => setTagOpen(false)}>取消</Button>
          <Button variant="primary" loading={tagSaving} onClick={() => void saveTags()}>保存标签</Button>
        </>}
      >
        <div className="patient-tag-editor">
          <div className="patient-tag-section-title">已选标签</div>
          <div className="patient-selected-tags">
            {tagDraft.length > 0
              ? tagDraft.map((tag) => {
                const color = tagColorMap.get(tag);
                return (
                  <i key={tag} className={tag === MEMBERSHIP_TAG_NAME ? 'system-membership-tag' : ''} title={tag === MEMBERSHIP_TAG_NAME ? '由有效会员卡自动维护，不能手工移除' : undefined} style={color ? { background: `${color}1f`, color } : undefined}>
                    {tag}
                    {tag === MEMBERSHIP_TAG_NAME
                      ? <span className="patient-system-tag-mark">自动</span>
                      : <button type="button" aria-label={`移除标签 ${tag}`} onClick={() => toggleTag(tag)}><X size={10} /></button>}
                  </i>
                );
              })
              : <span className="cell-secondary">尚未添加标签</span>}
          </div>
          <div className="patient-tag-section-title">点击添加</div>
          <div className="patient-tag-suggestions">
            {tagSuggestions.map((tag) => {
              const color = tagColorMap.get(tag);
              return (
                <button key={tag} type="button" className={tagDraft.includes(tag) ? 'active' : ''} disabled={tag === MEMBERSHIP_TAG_NAME} title={tag === MEMBERSHIP_TAG_NAME ? '开通有效会员卡后自动添加，到期或取消后自动移除' : undefined} onClick={() => toggleTag(tag)}>
                  {tag === MEMBERSHIP_TAG_NAME ? <span className="patient-system-tag-mark">自动</span> : tagDraft.includes(tag) ? <Check size={12} /> : <Plus size={12} />}
                  {color && <i className="patient-tag-dot" style={{ background: color }} />}
                  {tag}
                </button>
              );
            })}
          </div>
          <Field label="自定义标签" hint="如「老年人」「VIP」；回车或点添加，单个标签最多 20 个字符。">
            <div style={{ display: 'flex', gap: 8 }}>
              <input
                className="input"
                value={tagInput}
                onChange={(event) => setTagInput(event.target.value)}
                placeholder="输入标签名称"
                onKeyDown={(event) => {
                  if (event.key === 'Enter') { event.preventDefault(); addCustomTag(); }
                }}
              />
              <Button onClick={addCustomTag} disabled={!tagInput.trim()}>添加</Button>
            </div>
          </Field>
          <div className="patient-tag-dictionary-hint">
            标签字典与「设置 → 标签管理」共用同一份数据：新标签会自动登记到标签管理，在那里改名、停用或调整颜色会同步生效。
            <Button size="sm" variant="link" onClick={() => { setTagOpen(false); navigate('/management/tags'); }}>前往标签管理</Button>
          </div>
        </div>
      </Modal>
      <RecordDrawer
        open={recordOpen || !!recordTarget}
        patient={patient}
        encounter={recordTarget ?? currentEncounter}
        onClose={() => { setRecordOpen(false); setRecordTarget(null); }}
      />
      <TreatmentPricingModal
        open={pricingOpen}
        patient={patient}
        encounter={pricingEncounter ?? currentEncounter}
        mode={pricingMode}
        onClose={() => { setPricingOpen(false); setPricingEncounter(null); }}
        onCharged={(billId) => setCheckoutBillId(billId)}
      />
      <TreatmentRecordDetailModal
        group={treatmentDetailGroup}
        onClose={() => setTreatmentDetailId(null)}
        onPrice={(encounterId) => {
          const target = encounters.find((item) => item.id === encounterId);
          setTreatmentDetailId(null);
          if (target) openPricing(target, 'TREAT');
        }}
        onCheckout={(billId) => {
          setTreatmentDetailId(null);
          setCheckoutBillId(billId);
        }}
      />

      <CheckoutModal billId={checkoutBillId} onClose={() => setCheckoutBillId(null)} />
      <AppointmentDrawer
        open={!!bookingPatientId}
        onClose={() => setBookingPatientId(null)}
        patientId={bookingPatientId ?? undefined}
        onSaved={() => setBookingPatientId(null)}
      />
      <AppointmentDrawer
        open={!!editingAppointment}
        encounter={editingAppointment}
        onClose={() => setEditingAppointment(null)}
        onSaved={() => setEditingAppointment(null)}
      />
      <Modal
        open={!!cancellingAppointment}
        onClose={() => { if (!appointmentSaving) setCancellingAppointment(null); }}
        title="取消这次预约？"
        width={480}
        description={cancellingAppointment ? formatDate(cancellingAppointment.scheduledAt, true) : undefined}
        footer={<>
          <Button disabled={appointmentSaving} onClick={() => setCancellingAppointment(null)}>保留预约</Button>
          <Button variant="danger" loading={appointmentSaving} onClick={confirmCancelAppointment}>确认取消预约</Button>
        </>}
      >
        <p className="patient-cancel-appointment-tip">取消后，该记录会保留在就诊记录中并标记为“已取消”，患者的“预约”标签和流程勾选会同步移除。此操作不能直接撤销。</p>
      </Modal>
      <EncounterFormModal
        open={!!encounterDraft}
        onClose={() => setEncounterDraft(null)}
        patientId={encounterDraft?.patientId}
        initialStatus={encounterDraft?.registered ? 'ARRIVED' : 'BOOKED'}
        initialRegistered={encounterDraft?.registered}
        onSaved={(encounter) => setRecordTarget(encounter)}
      />
      <PeriodontalCreateModal open={perioOpen} onClose={() => setPerioOpen(false)} patientId={patient.id} encounterId={encounters[0]?.id} onCreated={(exam) => navigate(`/perio/${exam.id}`)} />
      <LabOrderFormModal
        open={labOpen}
        order={labEditing}
        presetPatientId={patient.id}
        onClose={() => setLabOpen(false)}
        onSaved={() => setLabOpen(false)}
      />
      <AssetUploadModal
        open={assetUploadOpen}
        onClose={() => setAssetUploadOpen(false)}
        presetPatientId={patient.id}
        onImported={(asset) => { setAssetFilterTab('ALL'); setAssetPreview(asset); }}
      />
      <AssetPreviewModal
        asset={assetPreview ?? undefined}
        assets={filteredAssets}
        patient={patient}
        onClose={() => setAssetPreview(null)}
        onNavigate={setAssetPreview}
        onDownload={(asset) => void downloadAsset(asset)}
        onRemove={(asset) => { setAssetPreview(null); setAssetRemoveTarget(asset); setAssetRemoveReason(''); setAssetRemoveOpen(true); }}
      />
      <Modal open={assetRemoveOpen} onClose={() => setAssetRemoveOpen(false)} title={assetRemoveTarget ? '移除影像' : '批量移除影像'} width={500}
        footer={<><Button onClick={() => setAssetRemoveOpen(false)}>取消</Button><Button variant="danger" onClick={confirmAssetRemove}>确认移除</Button></>}>
        <Notice tone="red">仅将影像标记为移除并从常规列表隐藏，原始文件和审计记录保留。请填写原因，避免误删医疗资料。</Notice>
        <div style={{ marginTop: 14 }}><Field label="移除原因" required><textarea className="textarea" value={assetRemoveReason} onChange={(e) => setAssetRemoveReason(e.target.value)} placeholder="如：患者身份确认错误 / 重复导入" /></Field></div>
      </Modal>
      <Modal
        open={!!recordPreview}
        onClose={() => setRecordPreview(null)}
        title="病历详情"
        width={720}
        description={recordPreview ? `${patient.name} · ${formatDate(recordPreview.scheduledAt, true)} · ${VISIT_TYPE_LABELS[recordPreview.visitType]}` : undefined}
        footer={<>
          <Button icon={<Printer size={13} />} onClick={() => recordPreview && printEncounter(recordPreview)}>打印</Button>
          <Button variant="primary" onClick={() => setRecordPreview(null)}>关闭</Button>
        </>}
      >
        {recordPreview && (
          <div className="emr-preview">
            {RECORD_FIELD_KEYS.filter((key) => recordPreview[key]?.trim()).map((key) => (
              <div className="emr-field" key={key}>
                <span className="emr-field-label">{RECORD_FIELD_LABELS[key]}：</span>
                <p className="emr-field-text">{recordPreview[key]}</p>
              </div>
            ))}
            {!RECORD_FIELD_KEYS.some((key) => recordPreview[key]?.trim()) && (
              <p className="emr-preview-blank">本次就诊尚未书写病历内容。</p>
            )}
          </div>
        )}
      </Modal>
      <Modal
        open={!!templateSource}
        onClose={() => setTemplateSource(null)}
        title="另存为病历模板"
        width={520}
        footer={<>
          <Button onClick={() => setTemplateSource(null)}>取消</Button>
          <Button variant="primary" loading={templateSaving} onClick={saveEncounterTemplate}>保存模板</Button>
        </>}
      >
        <div className="form-grid">
          <Field label="模板名称" required>
            <input className="input" value={templateName} maxLength={60} onChange={(event) => setTemplateName(event.target.value)} placeholder="如：复诊 · 洁治后医嘱" />
          </Field>
          <Field label="模板类型" required>
            <select className="select" value={templateCategory} onChange={(event) => setTemplateCategory(event.target.value)}>
              {templateTypeNames.map((name) => <option key={name} value={name}>{name}</option>)}
            </select>
          </Field>
        </div>
        <Notice tone="blue">仅把本次病历中已填写的内容保存为模板，可随时在「设置 → 病历设置」中修改或删除。</Notice>
      </Modal>
    </div>
  );
}

function PatientAvatar({ patient, size }: { patient: Patient; size: number }) {
  const fallback = patient.gender === 'MALE' ? maleAvatar : femaleAvatar;
  return <img className="patient-profile-avatar" src={patient.avatar || fallback} alt="" style={{ width: size, height: size }} />;
}

function SectionTitle({ title }: { title: string }) {
  return <div className="profile-section-title"><h2>{title}</h2><span /></div>;
}

function InfoLine({ label, value, warning = false }: { label: string; value: React.ReactNode; warning?: boolean }) {
  return <div className="profile-info-line"><span>{label}：</span><strong className={warning && value ? 'warning' : ''}>{value}</strong></div>;
}

function RecordPanel({ title, description, action, children }: { title: string; description: string; action?: React.ReactNode; children: React.ReactNode }) {
  return <section className="patient-tab-panel"><div className="patient-record-toolbar"><div><h2>{title}</h2><p>{description}</p></div>{action}</div>{children}</section>;
}

function UnavailablePanel({ title, description, action }: { title: string; description: string; action?: React.ReactNode }) {
  return <section className="patient-tab-panel"><RecordToolbar title={title} description={description} /><EmptyState compact title="暂无可展示的患者记录" action={action} /></section>;
}

function RecordToolbar({ title, description }: { title: string; description: string }) {
  return <div className="patient-record-toolbar"><div><h2>{title}</h2><p>{description}</p></div></div>;
}

type RecordRow = {
  title: string;
  meta: string;
  status: { label: string; tone: string };
  onClick: () => void;
  actions?: React.ReactNode;
};

function RecordList({ rows, empty, action }: { rows: RecordRow[]; empty: string; action?: React.ReactNode }) {
  if (!rows.length) return <EmptyState compact title={empty} action={action} />;
  return <div className="patient-record-list">{rows.map((row, index) => <div className="patient-record-row" key={`${row.title}-${index}`}>
    <button type="button" className="patient-record-row-main" onClick={row.onClick} aria-label={`打开就诊记录：${row.title}`}>
      <strong>{row.title}</strong><small>{row.meta}</small>
    </button>
    <Badge tone={row.status.tone as never}>{row.status.label}</Badge>
    <span className="patient-record-row-side">
      {row.actions ? <span className="patient-record-actions">{row.actions}</span> : <button type="button" className="patient-record-open" onClick={row.onClick}>打开</button>}
    </span>
  </div>)}</div>;
}


