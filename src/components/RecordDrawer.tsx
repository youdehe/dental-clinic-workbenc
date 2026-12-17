import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  ChevronDown, ChevronRight, Factory, FileSignature, ImagePlus, Images, Plus, Quote, Search, Settings2, Sparkles, UserRound, X,
} from 'lucide-react';
import { CLINIC_ID, db } from '@/data/db';
import { VISIT_TYPE_LABELS } from '@/domain/labels';
import type {
  ClinicalAsset, Encounter, EncounterConsent, LabOrder, Patient, RecordTemplateCategory, RecordTextField, VisitType,
} from '@/domain/types';
import { labOrderDisplayName, labOrderQuantity } from '@/domain/labOrder';
import { openWechatPicker, closeWechatPicker } from '@/services/wechatPickerBus';
import { ageFromBirthDate, formatDate, nowIso, todayLocal } from '@/services/id';
import { saveEncounter } from '@/services/patientService';
import {
  RECORD_FIELD_KEYS, RECORD_FIELD_LABELS,
  RECORD_TEMPLATE_CATEGORIES, applyTemplateText, getRecordFieldSettings, saveRecordTemplate,
} from '@/services/recordSettingsService';
import { buildSuggestionIndex, detectSpecialties, getNextFieldPrefill } from '@/services/clinicalSuggestionService';
import { appendRecordSuggestion, recordContentSignature } from '@/services/recordQualityService';
import { SuggestingTextarea } from './SuggestingTextarea';
import { RecordQualityModal } from './RecordQualityModal';
import { getAssetObjectUrl, importClinicalAsset, linkAssetToRecordField } from '@/services/assetService';
import { useSession } from '@/services/session';
import { Badge, Button, ConfirmDialog, useToast } from '@/components/ui';
import { DateTimePicker } from '@/components/DateTimePicker';
import { LAB_STATUS_LABELS, LAB_STATUS_TONES } from '@/services/labService';
import { LabOrderFormModal } from '@/pages/LabOrdersPage';
import { EncounterConsentModal } from './EncounterConsentModal';
import { PatientFormModal } from './PatientFormModal';
import { TOOTH_RANGES, ToothQuadrantChart, ToothQuadrantMap, toothRangeCodes } from '@/components/ToothQuadrant';
import femaleAvatar from '@/assets/patient-female.png';
import maleAvatar from '@/assets/patient-male.png';

const FIELD_LIMIT = 500;

/** 病历字段按行维护：默认一行，点「+」追加一行，保存时按行合并为文本。 */
const toFieldLines = (text?: string): string[] => {
  const lines = (text ?? '').split('\n');
  return lines.length ? lines : [''];
};
const EMPTY_LINES = RECORD_FIELD_KEYS.reduce(
  (acc, key) => ({ ...acc, [key]: [''] }),
  {} as Record<RecordTextField, string[]>,
);

const TOOTH_PREFIX_RE = /^\s*([0-9]{2}[A-Za-z]*(?:\s*[、,，]\s*[0-9]{2}[A-Za-z]*)*)\s*[：:]\s*/;
const TOOTH_FIELDS: RecordTextField[] = ['oralExam', 'auxiliaryExam', 'diagnosis', 'treatmentPlan', 'treatment'];
/** 病历文本里的牙位前缀可带牙面字母，如「21B、26MO：」。 */
const splitToothTokens = (text?: string) => {
  const match = (text ?? '').match(TOOTH_PREFIX_RE);
  return match ? match[1].split(/[、,，\s]+/).filter(Boolean) : [];
};
const splitTeeth = (text?: string) => splitToothTokens(text).map((token) => token.replace(/\D/g, '')).filter(Boolean);
/** 从牙位前缀还原每颗牙的牙面标记（B/L/O/M/D）。 */
const splitToothMarks = (text?: string) => {
  const marks: Record<string, string[]> = {};
  splitToothTokens(text).forEach((token) => {
    const code = token.replace(/\D/g, '');
    const letters = (token.match(/[A-Za-z]+/)?.[0] ?? '').toUpperCase().split('').filter(Boolean);
    if (code && letters.length) marks[code] = letters;
  });
  return marks;
};

function toInputDateTime(value?: string) {
  const date = value ? new Date(value) : new Date();
  if (Number.isNaN(date.getTime())) return '';
  const pad = (input: number) => String(input).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function escapeHtml(value?: string) {
  return (value ?? '').replace(/[&<>"]/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[char] as string));
}

function rowHasContent(item: Record<string, string | undefined>) {
  return RECORD_FIELD_KEYS.some((key) => item[key]?.trim());
}

export function RecordDrawer({
  open, patient, encounter, onClose, onSaved, onRequestTreatment,
}: {
  open: boolean;
  patient?: Patient;
  encounter?: Encounter | null;
  onClose: () => void;
  onSaved?: (encounter: Encounter) => void;
  /** 病历保存并关闭后，询问是否继续开具处置与收费。 */
  onRequestTreatment?: (encounter: Encounter) => void;
}) {
  const navigate = useNavigate();
  const { currentUser, users, can } = useSession();
  const { toast } = useToast();
  const clinic = useLiveQuery(() => db.clinics.get(CLINIC_ID), []);
  const templates = useLiveQuery(() => db.recordTemplates.filter((item) => item.active).toArray(), [], []) ?? [];
  const phrases = useLiveQuery(() => db.recordPhrases.filter((item) => item.active).toArray(), [], []) ?? [];
  const templateTypes = useLiveQuery(() => db.recordTemplateTypes.orderBy('sortOrder').toArray(), [], []) ?? [];
  const templateTypeNames = templateTypes.length ? templateTypes.map((item) => item.name) : RECORD_TEMPLATE_CATEGORIES;
  const history = useLiveQuery(
    () => patient ? db.encounters.where('patientId').equals(patient.id).toArray() : Promise.resolve([] as Encounter[]),
    [patient?.id],
    [] as Encounter[],
  );
  const assets = useLiveQuery(
    () => encounter
      ? db.assets.where('encounterId').equals(encounter.id)
        .and((item) => !item.deletedAt && item.mimeType.startsWith('image/'))
        .toArray()
      : Promise.resolve([] as ClinicalAsset[]),
    [encounter?.id],
    [] as ClinicalAsset[],
  );
  // 只读取明确关联本次就诊的加工单；仅关联患者的旧单不会混入本次病历。
  const linkedLabOrders = useLiveQuery(
    () => encounter
      ? db.labOrders.where('encounterId').equals(encounter.id).reverse().sortBy('createdAt')
      : Promise.resolve([] as LabOrder[]),
    [encounter?.id],
    [] as LabOrder[],
  );
  const encounterConsents = useLiveQuery(
    () => encounter
      ? db.encounterConsents.where('encounterId').equals(encounter.id).reverse().sortBy('printedAt')
      : Promise.resolve([] as EncounterConsent[]),
    [encounter?.id],
    [] as EncounterConsent[],
  );

  const [fieldLines, setFieldLines] = useState<Record<RecordTextField, string[]>>(EMPTY_LINES);
  const [visitType, setVisitType] = useState<VisitType>('FOLLOW_UP');
  const [visitedAt, setVisitedAt] = useState('');
  const [dentistId, setDentistId] = useState('');
  const [nurseId, setNurseId] = useState('');
  const [sideTab, setSideTab] = useState<'history' | 'ai'>('history');
  const [keyword, setKeyword] = useState('');
  const [openHistoryId, setOpenHistoryId] = useState('');
  const [previews, setPreviews] = useState<Array<{ id: string; url: string; name: string }>>([]);
  const [toothPicker, setToothPicker] = useState<{ field: RecordTextField; line: number; x: number; y: number } | null>(null);
  /** 牙位按「字段#行」维护，保证多行输入的每一行都能独立选牙位。 */
  const [toothMap, setToothMap] = useState<Record<string, string[]>>({});
  /** 每颗牙选中的牙面（B/L/O/M/D），随牙位一起写进病历的牙位前缀。 */
  const [toothMarks, setToothMarks] = useState<Record<string, string[]>>({});
  const [templateModal, setTemplateModal] = useState(false);
  const [templateName, setTemplateName] = useState('');
  const [templateCategory, setTemplateCategory] = useState<RecordTemplateCategory>('');
  const [addLabAfterSave, setAddLabAfterSave] = useState(false);
  const [labFormOpen, setLabFormOpen] = useState(false);
  const [labEditing, setLabEditing] = useState<LabOrder | null>(null);
  const [labReturnAction, setLabReturnAction] = useState<'none' | 'close-record'>('none');
  const [consentModalOpen, setConsentModalOpen] = useState(false);
  const [patientFormOpen, setPatientFormOpen] = useState(false);
  /** 病历保存后的后续动作确认：是否继续开具处置与收费，以及是否还需补建加工单。 */
  const [afterSavePrompt, setAfterSavePrompt] = useState<{ encounter: Encounter; pendingLab: boolean } | null>(null);
  const [activeConsent, setActiveConsent] = useState<EncounterConsent | null>(null);
  const [saving, setSaving] = useState(false);
  const [qualityOpen, setQualityOpen] = useState(false);
  const [qualitySession, setQualitySession] = useState(0);
  const [reviewedSignature, setReviewedSignature] = useState('');
  const [uploading, setUploading] = useState(false);
  // 复用全局微信选择器：同一个内嵌页面，登录一次后无需重复扫码。
  /** 当前展开“关联已有影像”的辅助检查行号；null 表示全部收起。 */
  const [auxPickerOpen, setAuxPickerOpen] = useState<number | null>(null);
  const [auxUploadLine, setAuxUploadLine] = useState(0);
  const fileRef = useRef<HTMLInputElement>(null);
  const auxFileRef = useRef<HTMLInputElement>(null);

  const fieldSettings = getRecordFieldSettings(clinic, visitType);
  const visibleFieldKeys = RECORD_FIELD_KEYS.filter((key) => fieldSettings.fields[key].visible);
  const dentists = users.filter((user) => ['DENTIST', 'ADMIN'].includes(user.role) && user.active);
  const nurses = users.filter((user) => user.role === 'ASSISTANT' && user.active);
  const doctorName = users.find((user) => user.id === dentistId)?.name ?? '';
  const isAdmin = can('action.recordSettingsManage');

  /** 汇总本次病历各牙位行已选牙位，新建加工单时自动带入。 */
  const recordTeeth = useMemo(() => {
    const set = new Set<string>();
    TOOTH_FIELDS.forEach((field) => {
      (fieldLines[field] ?? []).forEach((_, index) => {
        (toothMap[`${field}#${index}`] ?? []).forEach((code) => set.add(code));
      });
    });
    return [...set].sort((a, b) => Number(a) - Number(b));
  }, [fieldLines, toothMap]);

  /** 多行输入合并为病历文本：去掉空行，保证保存内容与该字段逐行对应。 */
  const values = useMemo<Record<RecordTextField, string>>(
    () => RECORD_FIELD_KEYS.reduce((acc, key) => {
      acc[key] = (fieldLines[key] ?? [])
        .map((line) => line.trimEnd())
        .filter((line) => line.trim())
        .join('\n');
      return acc;
    }, {} as Record<RecordTextField, string>),
    [fieldLines],
  );

  useEffect(() => {
    if (!open) return;
    setFieldLines({
      chiefComplaint: toFieldLines(encounter?.chiefComplaint),
      presentIllness: toFieldLines(encounter?.presentIllness),
      pastHistory: toFieldLines(encounter?.pastHistory),
      allergies: toFieldLines(encounter?.allergies),
      oralExam: toFieldLines(encounter?.oralExam),
      auxiliaryExam: toFieldLines(encounter?.auxiliaryExam),
      diagnosis: toFieldLines(encounter?.diagnosis),
      treatmentPlan: toFieldLines(encounter?.treatmentPlan),
      treatment: toFieldLines(encounter?.treatment),
      orders: toFieldLines(encounter?.orders),
      notes: toFieldLines(encounter?.notes),
    });
    setAuxPickerOpen(null);
    setAuxUploadLine(0);
    setVisitType(encounter?.visitType ?? 'FOLLOW_UP');
    setVisitedAt(toInputDateTime(encounter?.scheduledAt));
    setDentistId(encounter?.dentistId ?? dentists[0]?.id ?? '');
    setNurseId(encounter?.nurseId ?? '');
    setSideTab('history');
    setKeyword('');
    setOpenHistoryId('');
    setToothPicker(null);
    setToothMap(TOOTH_FIELDS.reduce((acc, field) => {
      toFieldLines(encounter?.[field]).forEach((line, index) => {
        acc[`${field}#${index}`] = splitTeeth(line);
      });
      return acc;
    }, {} as Record<string, string[]>));
    setToothMarks(TOOTH_FIELDS.reduce((acc, field) => ({ ...acc, ...splitToothMarks(encounter?.[field]) }), {} as Record<string, string[]>));
    setTemplateModal(false);
    setQualityOpen(false);
    setQualitySession((before) => before + 1);
    setReviewedSignature(encounter?.recordReviewSignature ?? '');
    setAddLabAfterSave(false);
    setLabFormOpen(false);
    setLabEditing(null);
    setLabReturnAction('none');
    setConsentModalOpen(false);
    setActiveConsent(null);
    // 打开时仅按当前就诊快照初始化，编辑过程中的输入不再被外部刷新覆盖。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, encounter?.id]);

  useEffect(() => {
    let alive = true;
    const created: string[] = [];
    Promise.all(assets.map(async (asset) => {
      const url = await getAssetObjectUrl(asset);
      if (!url) return null;
      created.push(url);
      return { id: asset.id, url, name: asset.fileName };
    })).then((list) => {
      if (alive) setPreviews(list.filter((item): item is { id: string; url: string; name: string } => !!item));
    });
    return () => {
      alive = false;
      created.forEach((url) => URL.revokeObjectURL(url));
    };
  }, [assets]);

  useEffect(() => {
    if (!toothPicker) return;
    const close = (event: MouseEvent) => {
      if (!(event.target as HTMLElement).closest('.tq-pop') && !(event.target as HTMLElement).closest('.tq-map')) {
        setToothPicker(null);
      }
    };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [toothPicker]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !templateModal && !labFormOpen && !qualityOpen && !consentModalOpen && !patientFormOpen && !afterSavePrompt) onClose();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [open, templateModal, labFormOpen, qualityOpen, consentModalOpen, patientFormOpen, afterSavePrompt, onClose]);

  const suggestionIndex = useMemo(() => buildSuggestionIndex({ templates, phrases }), [templates, phrases]);
  const allRecordText = RECORD_FIELD_KEYS.map((key) => values[key]).join('\n');
  const detectedSpecialties = useMemo(() => detectSpecialties(allRecordText), [allRecordText]);
  const specialtyKeys = useMemo(() => detectedSpecialties.map((item) => item.key), [detectedSpecialties]);

  /**
   * 顺序预填：对每个空字段，用它之前已填写的病历内容生成一段建议。
   * 以当前聚焦字段为准，即使后面的字段已有旧内容，也不会跳过医生正在补写的现病史/既往史。
   */
  const prefillByField = useMemo(() => {
    const result: Partial<Record<RecordTextField, string>> = {};
    visibleFieldKeys.forEach((field, index) => {
      if (values[field].trim() || index === 0) return;
      const previousText = visibleFieldKeys.slice(0, index).map((key) => values[key]).filter(Boolean).join('\n');
      if (!previousText.trim()) return;
      const candidate = getNextFieldPrefill(suggestionIndex, { field, previousText, specialties: specialtyKeys });
      if (candidate) result[field] = candidate.content;
    });
    return result;
  }, [visibleFieldKeys, values, suggestionIndex, specialtyKeys]);

  const focusField = (field: RecordTextField) => {
    window.setTimeout(() => {
      const node = document.querySelector<HTMLTextAreaElement>(`[data-record-field="${field}"]`);
      if (!node) return;
      node.scrollIntoView({ block: 'center', behavior: 'smooth' });
      node.focus();
      const end = node.value.length;
      node.setSelectionRange(end, end);
    }, 60);
  };

  const acceptPrefillAndAdvance = (field: RecordTextField) => {
    const index = visibleFieldKeys.indexOf(field);
    const nextEmpty = visibleFieldKeys.slice(index + 1).find((key) => !values[key].trim());
    if (nextEmpty) focusField(nextEmpty);
  };

  const historyRecords = useMemo(() => history
    .filter((item) => item.id !== encounter?.id && rowHasContent(item as unknown as Record<string, string | undefined>))
    .filter((item) => {
      const query = keyword.trim().toLowerCase();
      if (!query) return true;
      return RECORD_FIELD_KEYS.some((key) => item[key]?.toLowerCase().includes(query));
    })
    .sort((a, b) => b.scheduledAt.localeCompare(a.scheduledAt))
    .slice(0, 20), [history, encounter?.id, keyword]);

  if (!open) return null;

  const setField = (key: RecordTextField, index: number, value: string) => {
    setFieldLines((before) => {
      const lines = [...(before[key] ?? [''])];
      while (lines.length <= index) lines.push('');
      lines[index] = value;
      return { ...before, [key]: lines };
    });
  };

  /** 字段右侧「+」：在字段内新增一行输入，不触发牙位选择。 */
  const addFieldLine = (key: RecordTextField) => {
    setFieldLines((before) => ({ ...before, [key]: [...(before[key] ?? ['']), ''] }));
  };

  const removeFieldLine = (key: RecordTextField, index: number) => {
    const current = fieldLines[key] ?? [''];
    if (current.length <= 1) return;
    const lines = current.filter((_, lineIndex) => lineIndex !== index);
    setFieldLines((before) => ({ ...before, [key]: lines.length ? lines : [''] }));
    setToothMap((teethBefore) => {
      const next: Record<string, string[]> = {};
      lines.forEach((_, lineIndex) => {
        const oldIndex = lineIndex >= index ? lineIndex + 1 : lineIndex;
        next[`${key}#${lineIndex}`] = teethBefore[`${key}#${oldIndex}`] ?? [];
      });
      Object.entries(teethBefore).forEach(([mapKey, value]) => {
        if (!mapKey.startsWith(`${key}#`)) next[mapKey] = value;
      });
      return next;
    });
    // 辅助检查行删除后：本行影像回到“已有影像”，后续行影像序号前移，避免关联错位。
    if (key === 'auxiliaryExam' && currentUser) {
      void reindexAuxiliaryAssets(index, currentUser.id);
    }
    setAuxPickerOpen((open) => (open === index ? null : open));
    if (toothPicker?.field === key && toothPicker.line === index) setToothPicker(null);
  };

  const hasContent = RECORD_FIELD_KEYS.some((key) => values[key].trim());
  const currentSignature = recordContentSignature(values);
  const reviewStale = !!reviewedSignature && reviewedSignature !== currentSignature;
  const isReviewed = !!reviewedSignature && !reviewStale;

  const mergeText = (key: RecordTextField, content?: string) => {
    if (!content?.trim()) return false;
    const applied = applyTemplateText(content, { patientName: patient?.name, date: todayLocal(), dentistName: doctorName });
    setFieldLines((before) => ({
      ...before,
      [key]: [...(before[key] ?? ['']).filter((line) => line.trim()), ...applied.split('\n')],
    }));
    return true;
  };

  const openToothPicker = (key: RecordTextField, line: number, target: HTMLButtonElement) => {
    const rect = target.getBoundingClientRect();
    setToothPicker((before) => before?.field === key && before.line === line ? null : {
      field: key,
      line,
      x: Math.max(8, Math.min(rect.left, window.innerWidth - 500)),
      y: Math.min(rect.bottom + 6, Math.max(8, window.innerHeight - 340)),
    });
  };

  const applyTeeth = (field: RecordTextField, line: number, teeth: string[]) => {
    const sorted = [...new Set(teeth)].sort((a, b) => Number(a) - Number(b));
    setToothMap((before) => ({ ...before, [`${field}#${line}`]: sorted }));
    setFieldLines((before) => {
      const lines = [...(before[field] ?? [''])];
      const target = line < lines.length ? line : 0;
      const rest = (lines[target] ?? '').replace(TOOTH_PREFIX_RE, '');
      const tokens = sorted.map((code) => `${code}${(toothMarks[code] ?? []).join('')}`);
      const prefix = tokens.length ? `${tokens.join('、')}：` : '';
      lines[target] = `${prefix}${rest}`;
      return { ...before, [field]: lines };
    });
  };

  /** 点选牙位只更新牙位图，不写病历文本；写入发生在点「同步牙位」时。 */
  const markTeeth = (field: RecordTextField, line: number, teeth: string[]) => {
    const sorted = [...new Set(teeth)].sort((a, b) => Number(a) - Number(b));
    setToothMap((before) => ({ ...before, [`${field}#${line}`]: sorted }));
  };

  /** 同步牙位：把当前行的牙位一次性写入全部可带牙位的病历字段（口腔检查、辅助检查、诊断、治疗方案、处置）。 */
  const syncTeethAcrossFields = () => {
    if (!toothPicker) return;
    const teeth = toothMap[`${toothPicker.field}#${toothPicker.line}`] ?? [];
    TOOTH_FIELDS
      .filter((field) => visibleFieldKeys.includes(field))
      .forEach((field) => applyTeeth(field, toothPicker.line, teeth));
    setToothPicker(null);
  };

  /** 保存当前病历正文；直接添加入口也复用它，避免加工单关联尚未保存的内容。 */
  const saveRecord = async (review = false): Promise<Encounter | null> => {
    if (!currentUser) return null;
    if (!encounter) {
      toast('请先为该患者建立本次就诊，再书写病历。', 'info');
      return null;
    }
    if (!hasContent) {
      toast('请至少填写一项病历内容后再保存。', 'error');
      return null;
    }
    setSaving(true);
    try {
      const start = new Date(visitedAt);
      const signature = recordContentSignature(values);
      const preserveReview = !review && !!reviewedSignature && reviewedSignature === signature;
      const saved = await saveEncounter({
        ...encounter,
        dentistId: dentistId || encounter.dentistId,
        nurseId: nurseId || undefined,
        visitType,
        scheduledAt: Number.isNaN(start.getTime()) ? encounter.scheduledAt : start.toISOString(),
        ...values,
        // 只有点击病历抽屉的保存 / 保存并打印，才更新病历保存状态。
        recordWrittenAt: nowIso(),
        recordHasContent: hasContent,
        // 未改正文的普通保存保留原审核；正文变化后需重新审核。
        recordReviewedAt: review ? nowIso() : preserveReview ? undefined : '',
        recordReviewedBy: review ? currentUser.id : preserveReview ? undefined : '',
        recordReviewSignature: review ? signature : preserveReview ? undefined : '',
      }, currentUser.id);
      if (review) setReviewedSignature(signature);
      else if (!preserveReview) setReviewedSignature('');
      toast(review ? '病历已完成规范核对并保存' : '病历已保存');
      onSaved?.(saved);
      return saved;
    } catch (error) {
      toast(error instanceof Error ? error.message : '病历保存失败', 'error');
      return null;
    } finally {
      setSaving(false);
    }
  };

  /** 打开加工单弹窗；病历已保存，取消加工单不会丢失病历。 */
  const openLabAfterSave = () => {
    setLabEditing(null);
    setLabReturnAction('close-record');
    setLabFormOpen(true);
  };

  /**
   * 病历保存后的统一后续动作：先询问是否继续开具处置与收费；
   * 勾选“保存后添加加工单”时，选择“暂不处置”会接着打开加工单，避免跳过用户勾选的步骤。
   */
  const finishAfterSave = (saved: Encounter) => {
    if (onRequestTreatment) {
      setAfterSavePrompt({ encounter: saved, pendingLab: addLabAfterSave });
      return;
    }
    if (addLabAfterSave) {
      openLabAfterSave();
      return;
    }
    onClose();
  };

  const persist = async (print: boolean) => {
    const saved = await saveRecord();
    if (!saved) return;
    if (print) printRecord(patient, saved, values, doctorName);
    finishAfterSave(saved);
  };

  const uploadImages = async (files: FileList | File[] | null) => {
    if (!files?.length || !currentUser || !encounter || !patient) return;
    setUploading(true);
    try {
      let done = 0;
      for (const file of Array.from(files)) {
        try {
          await importClinicalAsset({
            file, patientId: patient.id, encounterId: encounter.id,
            category: 'INTRAORAL_PHOTO', examinedAt: todayLocal(),
          }, currentUser.id);
          done += 1;
        } catch (error) {
          toast(`${file.name}：${error instanceof Error ? error.message : '上传失败'}`, 'error');
        }
      }
      if (done) toast(`已上传 ${done} 张影像并绑定本次就诊`);
    } finally {
      setUploading(false);
      if (fileRef.current) fileRef.current.value = '';
    }
  };

  /** 辅助检查影像按行关联：recordField 形如 auxiliaryExam#0，旧数据 auxiliaryExam 视为第 1 行。 */
  const previewMap = new Map(previews.map((item) => [item.id, item]));
  const previewOfAsset = (asset: ClinicalAsset) => previewMap.get(asset.id);
  const auxFieldKey = (line: number) => `auxiliaryExam#${line}`;
  const auxiliaryPreviewsByLine = (line: number) => assets
    .filter((asset) => asset.recordField === auxFieldKey(line) || (line === 0 && asset.recordField === 'auxiliaryExam'))
    .map(previewOfAsset)
    .filter((item): item is { id: string; url: string; name: string } => !!item);
  const otherPreviews = assets
    .filter((asset) => !asset.recordField?.startsWith('auxiliaryExam'))
    .map(previewOfAsset)
    .filter((item): item is { id: string; url: string; name: string } => !!item);

  const uploadAuxiliaryImages = async (files: FileList | File[] | null, line: number) => {
    if (!files?.length || !currentUser || !encounter || !patient) return;
    setUploading(true);
    try {
      let done = 0;
      for (const file of Array.from(files)) {
        await importClinicalAsset({
          file, patientId: patient.id, encounterId: encounter.id,
          category: 'INTRAORAL_PHOTO', examinedAt: todayLocal(), recordField: auxFieldKey(line),
        }, currentUser.id);
        done += 1;
      }
      toast(`已关联 ${done} 张影像到辅助检查第 ${line + 1} 行`);
    } catch (error) {
      toast(error instanceof Error ? error.message : '影像关联失败', 'error');
    } finally {
      setUploading(false);
      if (auxFileRef.current) auxFileRef.current.value = '';
    }
  };

  const toggleAuxiliaryImage = async (assetId: string, line: number, linked: boolean) => {
    if (!currentUser) return;
    try {
      await linkAssetToRecordField(assetId, linked ? undefined : auxFieldKey(line), currentUser.id);
    } catch (error) {
      toast(error instanceof Error ? error.message : '影像关联失败', 'error');
    }
  };

  /** 删除辅助检查行后重排影像行号：被删行取消关联，其后的行依次前移。 */
  const reindexAuxiliaryAssets = async (removedLine: number, actorId: string) => {
    try {
      for (const asset of assets) {
        const match = /^auxiliaryExam(?:#(\d+))?$/.exec(asset.recordField ?? '');
        if (!match) continue;
        const line = match[1] === undefined ? 0 : Number(match[1]);
        if (line === removedLine) {
          // 第 1 行同时兼容旧数据的 auxiliaryExam 标记。
          await linkAssetToRecordField(asset.id, undefined, actorId);
        } else if (line > removedLine) {
          await linkAssetToRecordField(asset.id, auxFieldKey(line - 1), actorId);
        }
      }
    } catch (error) {
      toast(error instanceof Error ? error.message : '影像行号整理失败', 'error');
    }
  };

  const saveAsTemplate = async () => {
    if (!currentUser) return;
    setSaving(true);
    try {
      await saveRecordTemplate({
        name: templateName.trim(), category: templateCategory || templateTypeNames[0] || '', active: true, ...values,
      }, currentUser.id);
      toast('已另存为病历模板');
      setTemplateModal(false);
      setTemplateName('');
    } catch (error) {
      toast(error instanceof Error ? error.message : '模板保存失败', 'error');
    } finally {
      setSaving(false);
    }
  };

  const openNewLabOrder = async () => {
    if (!encounter || !patient) {
      toast('请先建立本次就诊并选择患者，再添加加工单。', 'info');
      return;
    }
    // 有未保存正文时先保存；空白病历不阻塞仅关联本次就诊的加工单录入。
    if (hasContent) {
      const saved = await saveRecord();
      if (!saved) return;
    }
    setLabEditing(null);
    setLabReturnAction('none');
    setLabFormOpen(true);
  };

  const age = patient ? ageFromBirthDate(patient.birthDate, patient.age) : null;
  const patientTags = [
    history.filter((item) => ['ARRIVED', 'IN_PROGRESS', 'COMPLETED'].includes(item.status)).length > 1
      ? { label: '老', tone: 'old', title: '老患者' } : null,
    history.some((item) => item.status === 'BOOKED' && new Date(item.scheduledAt).getTime() > Date.now())
      ? { label: '约', tone: 'booked', title: '有预约' } : null,
    assets.length ? { label: '影', tone: 'image', title: '本次就诊有影像' } : null,
    patient?.allergies ? { label: '注', tone: 'warn', title: patient.allergies } : null,
  ].filter((item): item is { label: string; tone: string; title: string } => !!item);

  return (
    <div className="record-overlay" role="dialog" aria-modal="true" aria-label="病历书写">
      <div className="record-panel">
        <header className="record-head">
          <strong>{encounter ? '新增病历' : '病历书写'}</strong>
          <button type="button" className="record-close" aria-label="关闭病历" onClick={onClose}><X size={18} /></button>
        </header>

        <div className="record-patient">
          <img className="record-avatar" src={patient?.avatar || (patient?.gender === 'FEMALE' ? femaleAvatar : maleAvatar)} alt="" />
          <b className="record-patient-name">{patient?.name ?? '未选择患者'}</b>
          <span className="record-patient-tags">
            {patientTags.map((tag) => <em key={tag.label} className={`tag-${tag.tone}`} title={tag.title}>{tag.label}</em>)}
          </span>
          <span className="record-meta">病历号：{patient?.chartNo ?? '—'}</span>
          <span className="record-meta">手机号：{patient?.phone || '—'}</span>
          <span className="record-meta">出生日期：{patient?.birthDate ? formatDate(patient.birthDate) : '未记录'}{age === null ? '' : ` · ${age}岁`}</span>
          {patient && <button type="button" className="record-field-setting" onClick={() => setPatientFormOpen(true)} title="补充过敏史、既往病史、备注等基础信息">
            <UserRound size={12} />基础信息
          </button>}
          <button type="button" className="record-field-setting" onClick={() => { onClose(); navigate('/management/records'); }}>
            <Settings2 size={12} />栏位设置
          </button>
        </div>

        <div className="record-visit-row">
          <span className="record-visit-field"><label><i>*</i>就诊类型</label>
            <select value={visitType} onChange={(event) => setVisitType(event.target.value as VisitType)}>
              {(Object.keys(VISIT_TYPE_LABELS) as VisitType[]).map((value) => <option key={value} value={value}>{VISIT_TYPE_LABELS[value]}</option>)}
            </select>
          </span>
          <span className="record-visit-field"><label><i>*</i>就诊日期</label>
            <DateTimePicker trigger="input" value={visitedAt} showTime onChange={(next) => setVisitedAt(next)} />
          </span>
          <span className="record-visit-field"><label><i>*</i>医生</label>
            <select value={dentistId} onChange={(event) => setDentistId(event.target.value)}>
              {dentists.map((user) => <option key={user.id} value={user.id}>{user.name}</option>)}
            </select>
          </span>
          <button type="button" className="record-visit-gear" aria-label="病历字段设置" title="病历字段设置" onClick={() => { onClose(); navigate('/management/records'); }}><Settings2 size={15} /></button>
          <span className="record-visit-break" aria-hidden="true" />
          <span className="record-visit-field"><label>护士</label>
            <select value={nurseId} onChange={(event) => setNurseId(event.target.value)}>
              <option value="">请选择</option>
              {nurses.map((user) => <option key={user.id} value={user.id}>{user.name}</option>)}
            </select>
          </span>
          <span className="record-visit-lab">
            <label className="record-lab-check">
              <input
                type="checkbox"
                checked={addLabAfterSave}
                disabled={!encounter}
                onChange={(event) => setAddLabAfterSave(event.target.checked)}
              />
              <span>保存后添加加工单</span>
            </label>
            <Button
              size="sm"
              variant="secondary"
              icon={<Plus size={13} />}
              disabled={!encounter || !patient || saving}
              onClick={() => void openNewLabOrder()}
            >{saving ? '保存病历中…' : '添加加工单'}</Button>
            <Button
              size="sm"
              variant="secondary"
              icon={<FileSignature size={13} />}
              disabled={!encounter}
              onClick={() => { setActiveConsent(null); setConsentModalOpen(true); }}
            >添加知情同意书</Button>
          </span>
        </div>

        <div className="record-body">
          <section className="record-form-scroll">
            <div className="record-specialty-bar">
              <span className="record-specialty-icon"><Sparkles size={13} /></span>
              <span className="record-specialty-label">识别专科</span>
              {detectedSpecialties.length ? <span className="record-specialty-tags">
                {detectedSpecialties.slice(0, 5).map((item) => <em key={item.key}>{item.label}</em>)}
              </span> : <span className="record-specialty-empty">书写后自动识别，可同时识别多个专科</span>}
              <span className="record-specialty-tip">输入时弹出短语，↑↓ 选择、Enter 填入</span>
            </div>
            <div className="record-form">
              {visibleFieldKeys.map((key) => {
                const toothRow = TOOTH_FIELDS.includes(key);
                const lines = fieldLines[key] ?? [''];
                return <div className={`record-row${toothRow ? ' is-tooth' : ''}`} key={key}>
                  <label className="record-row-label">{RECORD_FIELD_LABELS[key]}</label>
                  <div className="record-field-main">
                    {lines.map((text, index) => {
                      const otherLength = lines.reduce((sum, line, i) => (i === index ? sum : sum + line.length), 0);
                      return <div className="record-field-item" key={index}>
                        <div className="record-field-line">
                        {toothRow && <ToothQuadrantMap
                          teeth={toothMap[`${key}#${index}`] ?? []}
                          marks={toothMarks}
                          title={`为${RECORD_FIELD_LABELS[key]}第${index + 1}行选择牙位；选中后需点「同步牙位」才写入病历`}
                          onClick={(event) => openToothPicker(key, index, event.currentTarget)}
                        />}
                        <div className="record-textarea-wrap">
                          <SuggestingTextarea
                            field={key}
                            className="record-textarea"
                            value={text}
                            onChange={(next) => setField(key, index, next)}
                            index={suggestionIndex}
                            specialties={specialtyKeys}
                            maxLength={Math.max(20, FIELD_LIMIT - otherLength)}
                            ariaLabel={index === 0 ? RECORD_FIELD_LABELS[key] : `${RECORD_FIELD_LABELS[key]}第${index + 1}行`}
                            placeholder="请输入，输入关键词可联想常用短语"
                            nextFieldPrefill={index === 0 ? prefillByField[key] : undefined}
                            onPrefillAccepted={() => acceptPrefillAndAdvance(key)}
                          />
                        </div>
                        {index === 0
                          ? <button
                            type="button"
                            className="record-plus"
                            title="新增一行"
                            aria-label={`为${RECORD_FIELD_LABELS[key]}新增一行`}
                            onClick={() => addFieldLine(key)}
                          >+</button>
                          : <button
                            type="button"
                            className="record-line-remove"
                            title="删除这一行（本行关联影像不会删除）"
                            aria-label={`删除${RECORD_FIELD_LABELS[key]}第${index + 1}行`}
                            onClick={() => removeFieldLine(key, index)}
                          ><X size={12} /></button>}
                      </div>
                      {key === 'auxiliaryExam' && <div className="record-aux-media">
                        {auxiliaryPreviewsByLine(index).length > 0 && <div className="record-photo-strip">
                          {auxiliaryPreviewsByLine(index).map((item) => <span className="record-aux-photo" key={item.id}>
                            <img src={item.url} alt={item.name} title={item.name} />
                            <button
                              type="button"
                              title="取消与本行影像的关联"
                              aria-label={`取消关联 ${item.name}`}
                              onClick={() => void toggleAuxiliaryImage(item.id, index, true)}
                            ><X size={10} /></button>
                          </span>)}
                        </div>}
                        <div className="record-aux-actions">
                          <button
                            type="button"
                            className="record-aux-button"
                            disabled={!encounter || uploading}
                            onClick={() => { setAuxUploadLine(index); auxFileRef.current?.click(); }}
                          >
                            <ImagePlus size={13} />{uploading && auxUploadLine === index ? '上传中…' : '上传影像'}
                          </button>
                          <button
                            type="button"
                            className="record-aux-button record-aux-wechat"
                            disabled={!encounter || uploading}
                            title="从微信文件传输助手接收影像，归档后关联到本行辅助检查"
                            onClick={() => openWechatPicker(async (picked) => {
                              closeWechatPicker();
                              await uploadAuxiliaryImages(picked, index);
                            })}
                          ><Images size={13} />微信选图</button>
                          <button
                            type="button"
                            className="record-aux-button"
                            disabled={!encounter || !otherPreviews.length}
                            onClick={() => setAuxPickerOpen((open) => open === index ? null : index)}
                          >关联已有影像</button>
                          <span className="record-aux-hint">关联后可在本行直接查看对应片子</span>
                        </div>
                        {auxPickerOpen === index && <div className="record-aux-picker">
                          <p>选择本次就诊已有影像，关联到辅助检查第 {index + 1} 行</p>
                          <div className="record-photo-strip">
                            {otherPreviews.map((item) => <button
                              key={item.id}
                              type="button"
                              className="record-aux-pick"
                              title={item.name}
                              onClick={() => void toggleAuxiliaryImage(item.id, index, false)}
                            ><img src={item.url} alt={item.name} /></button>)}
                          </div>
                        </div>}
                      </div>}
                    </div>;
                    })}
                    <input
                      ref={auxFileRef}
                      type="file"
                      accept="image/*"
                      multiple
                      hidden
                      onChange={(event) => void uploadAuxiliaryImages(event.target.files, auxUploadLine)}
                    />
                    <span className="record-counter">{values[key].length} / {FIELD_LIMIT}</span>
                  </div>
                </div>;
              })}

              <div className="record-row record-image-row">
                <label className="record-row-label">影像</label>
                <div className="record-row-input">
                  <button type="button" className="record-upload" onClick={() => fileRef.current?.click()} disabled={uploading || !encounter}>
                    <ImagePlus size={18} />
                    <span>{uploading ? '上传中…' : '上传照片'}</span>
                  </button>
                  <button type="button" className="record-upload record-upload-wechat" onClick={() => openWechatPicker(async (picked) => {
                    closeWechatPicker();
                    await uploadImages(picked);
                  })} disabled={uploading || !encounter} title="从微信文件传输助手接收图片，归档后从待选照片里移除">
                    <Images size={18} />
                    <span>微信选图</span>
                  </button>
                  <input ref={fileRef} type="file" accept="image/*" multiple hidden onChange={(event) => void uploadImages(event.target.files)} />
                  {!!previews.length && <div className="record-photo-strip">
                    {previews.slice(0, 8).map((item) => <img key={item.id} src={item.url} alt={item.name} title={item.name} />)}
                    {previews.length > 8 && <span className="record-photo-more">+{previews.length - 8}</span>}
                  </div>}
                </div>
              </div>

              {linkedLabOrders.length > 0 && <div className="record-row record-lab-row">
                <label className="record-row-label">加工单</label>
                <div className="record-lab-content">
                  <div className="record-lab-list">
                    {linkedLabOrders.map((order) => <div className="record-lab-item" key={order.id}>
                      <span className="record-lab-icon"><Factory size={15} /></span>
                      <div className="record-lab-main">
                        <div>
                          <button type="button" className="record-lab-no" onClick={() => { setLabEditing(order); setLabReturnAction('none'); setLabFormOpen(true); }}>{order.orderNo}</button>
                          <Badge tone={LAB_STATUS_TONES[order.status]}>{LAB_STATUS_LABELS[order.status]}</Badge>
                        </div>
                        <p>{labOrderDisplayName(order)} · {order.labName} · 共 {labOrderQuantity(order)} 件{order.expectedAt ? ` · 预计 ${formatDate(order.expectedAt)}` : ''}</p>
                      </div>
                      {!['COMPLETED', 'CANCELLED'].includes(order.status) && <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => { setLabEditing(order); setLabReturnAction('none'); setLabFormOpen(true); }}
                      >编辑</Button>}
                    </div>)}
                  </div>
                </div>
              </div>}
              {encounterConsents.length > 0 && <div className="record-row record-consent-row">
                <label className="record-row-label">知情同意书</label>
                <div className="record-consent-list">
                  {encounterConsents.map((item) => <button
                    type="button"
                    key={item.id}
                    className="record-consent-item"
                    onClick={() => { setActiveConsent(item); setConsentModalOpen(true); }}
                  >
                    <FileSignature size={15} />
                    <span><strong>{item.templateName}</strong><small>打印于 {formatDate(item.printedAt, true)} · {item.assetIds.length ? `已关联 ${item.assetIds.length} 张签署照片` : '待上传签署照片'}</small></span>
                  </button>)}
                </div>
              </div>}
            </div>
          </section>

          <aside className="record-side">
            <div className="record-side-tabs">
              <button type="button" className={sideTab === 'history' ? 'active' : ''} onClick={() => setSideTab('history')}>历史病历</button>
              <button type="button" className={`record-ai-tab${sideTab === 'ai' ? ' active' : ''}`} onClick={() => setSideTab('ai')}>AI病历<Sparkles size={11} /></button>
            </div>

            {sideTab !== 'ai' && <div className="record-side-search">
              <Search size={13} />
              <input value={keyword} onChange={(event) => setKeyword(event.target.value)} placeholder="搜索历史病历" aria-label="搜索历史病历" />
            </div>}

            <div className="record-side-scroll">
              {sideTab === 'history' && (historyRecords.length ? historyRecords.map((item) => {
                const expanded = openHistoryId === item.id;
                return <div className={`record-template-item${expanded ? ' expanded' : ''}`} key={item.id}>
                  <div className="record-template-title">
                    <button type="button" className="record-template-name" onClick={() => setOpenHistoryId(expanded ? '' : item.id)}>
                      {expanded ? <ChevronDown size={11} /> : <ChevronRight size={11} />}
                      <span>{formatDate(item.scheduledAt, true)}</span>
                    </button>
                    <span className="record-history-doctor">{users.find((user) => user.id === item.dentistId)?.name ?? '—'}</span>
                  </div>
                  {expanded && RECORD_FIELD_KEYS.filter((key) => item[key]?.trim()).map((key) => (
                    <div className="record-template-line" key={key}>
                      <span className="record-template-field">{RECORD_FIELD_LABELS[key]}：</span>
                      <p>{item[key]}</p>
                      <button type="button" className="record-cite" onClick={() => {
                        if (mergeText(key, item[key])) toast(`已引用到「${RECORD_FIELD_LABELS[key]}」`);
                      }}><Quote size={11} />引用</button>
                    </div>
                  ))}
                </div>;
              }) : <div className="record-side-empty">该患者还没有历史病历内容。</div>)}

              {sideTab === 'ai' && <div className="record-ai-panel">
                <Sparkles size={20} />
                <strong>AI 病历生成尚未接入</strong>
                <p>AI 助手不能自动书写或签署病历，也不会生成模拟病历。书写时可直接使用输入框的专科联想短语，或引用该患者的历史病历。</p>
                <Button size="sm" variant="secondary" onClick={() => { onClose(); navigate('/ai-theme'); }}>前往 AI 助手设置</Button>
              </div>}
            </div>
          </aside>
        </div>

        <footer className="record-foot">
          <span className={`record-foot-hint${isReviewed ? ' reviewed' : reviewStale ? ' review-stale' : ''}`}>
            {encounter
              ? isReviewed ? '✓ 本次病历已完成规范核对' : reviewStale ? '病历内容已修改，需重新规范核对' : `关联就诊 ${formatDate(encounter.scheduledAt, true)}`
              : '当前患者还没有本次就诊记录'}
          </span>
          <div className="record-foot-actions">
            <button type="button" className="record-btn" onClick={onClose}>取消</button>
            <button type="button" className="record-btn" disabled={!hasContent || !isAdmin || saving} title={isAdmin ? '把当前内容另存为病历模板' : '仅门诊管理员可维护模板'} onClick={() => { setTemplateModal(true); setTemplateName(''); setTemplateCategory(visitType === 'NEW' ? '初诊' : '复诊'); }}>另存为模板</button>
            <button type="button" className="record-btn" disabled={saving || !encounter} onClick={() => void persist(true)}>保存并打印</button>
            <button type="button" className="record-btn" disabled={saving || !encounter} onClick={() => void persist(false)}>保存草稿</button>
            <button type="button" className="record-btn record-btn-primary" disabled={saving || !encounter || !hasContent} onClick={() => setQualityOpen(true)}>规范检查并完成</button>
          </div>
        </footer>
      </div>

      <RecordQualityModal
        open={qualityOpen}
        values={values}
        visitType={visitType}
        visibleFields={visibleFieldKeys}
        requiredFields={RECORD_FIELD_KEYS.filter((key) => fieldSettings.fields[key].visible && fieldSettings.fields[key].requiredOnComplete)}
        specialties={specialtyKeys}
        reviewKey={`${encounter?.id ?? 'new'}:${qualitySession}`}
        saving={saving}
        onClose={() => setQualityOpen(false)}
        onApply={(field, suggestion) => setFieldLines((before) => {
          const lines = [...(before[field] ?? [''])];
          lines[0] = appendRecordSuggestion(lines[0] ?? '', suggestion);
          return { ...before, [field]: lines };
        })}
        onLocate={(field) => {
          setQualityOpen(false);
          requestAnimationFrame(() => {
            const node = document.querySelector<HTMLTextAreaElement>(`[data-record-field="${field}"]`);
            node?.scrollIntoView({ behavior: 'smooth', block: 'center' });
            node?.focus();
          });
        }}
        onConfirm={async () => {
          const saved = await saveRecord(true);
          if (saved) {
            setQualityOpen(false);
            finishAfterSave(saved);
          }
        }}
      />

      {toothPicker && <ToothPopover
        x={toothPicker.x}
        y={toothPicker.y}
        value={toothMap[`${toothPicker.field}#${toothPicker.line}`] ?? []}
        marks={toothMarks}
        onToggleMark={(code, letter) => setToothMarks((before) => {
          const current = before[code] ?? [];
          const next = current.includes(letter) ? current.filter((item) => item !== letter) : [...current, letter];
          return { ...before, [code]: next };
        })}
        onChange={(teeth) => markTeeth(toothPicker.field, toothPicker.line, teeth)}
        onSync={syncTeethAcrossFields}
        onClose={() => setToothPicker(null)}
      />}

      <LabOrderFormModal
        open={labFormOpen}
        order={labEditing}
        presetPatientId={patient?.id}
        presetEncounterId={encounter?.id}
        presetDentistId={dentistId || encounter?.dentistId}
        presetTeeth={recordTeeth}
        backdropClassName="record-lab-backdrop"
        onClose={() => {
          setLabFormOpen(false);
          setLabEditing(null);
          if (labReturnAction === 'close-record') onClose();
          setLabReturnAction('none');
        }}
        onSaved={() => {
          setLabFormOpen(false);
          setLabEditing(null);
          setAddLabAfterSave(false);
          if (labReturnAction === 'close-record') onClose();
          setLabReturnAction('none');
        }}
      />

      <EncounterConsentModal
        open={consentModalOpen}
        onClose={() => { setConsentModalOpen(false); setActiveConsent(null); }}
        encounterId={encounter?.id}
        patient={patient}
        clinicName={clinic?.shortName || clinic?.name || '本门诊'}
        clinicalContext={[values.diagnosis, values.treatmentPlan, values.treatment, values.orders].filter(Boolean).join('\n')}
        consent={activeConsent ? encounterConsents.find((item) => item.id === activeConsent.id) ?? activeConsent : null}
      />

      {patient && <PatientFormModal
        open={patientFormOpen}
        patient={patient}
        showQuickActions={false}
        onClose={() => setPatientFormOpen(false)}
        onSaved={() => setPatientFormOpen(false)}
      />}

      {afterSavePrompt && <ConfirmDialog
        open
        title="病历已保存，是否前往处置与收费？"
        confirmText="前往处置与收费"
        onClose={() => {
          const pending = afterSavePrompt;
          setAfterSavePrompt(null);
          if (pending.pendingLab) openLabAfterSave();
          else onClose();
        }}
        onConfirm={() => {
          const target = afterSavePrompt;
          setAfterSavePrompt(null);
          onClose();
          onRequestTreatment?.(target.encounter);
        }}
      >
        <p>
          病历已保存。是否为 <strong>{patient?.name ?? '该患者'}</strong> 本次就诊继续开具处置项目？
          可以先把处置项目保存下来，再到前台收款。
        </p>
        {afterSavePrompt.pendingLab
          ? <p>本次已勾选“保存后添加加工单”，点“取消”会先打开加工单。</p>
          : <p>点“取消”将直接关闭病历，稍后可在今日接诊里再开具处置。</p>}
      </ConfirmDialog>}

      {templateModal && <div className="record-mini-backdrop" role="dialog" aria-modal="true" aria-label="另存为模板">
        <div className="record-mini">
          <header><strong>另存为病历模板</strong><button type="button" aria-label="关闭" onClick={() => setTemplateModal(false)}><X size={16} /></button></header>
          <label>模板名称<input value={templateName} maxLength={60} onChange={(event) => setTemplateName(event.target.value)} placeholder="如：复诊常规检查与告知" /></label>
          <label>模板分类<select value={templateCategory || templateTypeNames[0] || ''} onChange={(event) => setTemplateCategory(event.target.value)}>
            {templateTypeNames.map((item) => <option key={item} value={item}>{item}</option>)}
          </select></label>
          <footer>
            <button type="button" className="record-btn" onClick={() => setTemplateModal(false)}>取消</button>
            <button type="button" className="record-btn record-btn-primary" disabled={saving || !templateName.trim()} onClick={() => void saveAsTemplate()}>保存模板</button>
          </footer>
        </div>
      </div>}
    </div>
  );
}

function ToothPopover({ x, y, value, marks, onChange, onToggleMark, onSync, onClose }: {
  x: number; y: number; value: string[]; marks: Record<string, string[]>;
  onChange: (teeth: string[]) => void; onToggleMark: (code: string, letter: string) => void;
  onSync: () => void; onClose: () => void;
}) {
  const [activeRange, setActiveRange] = useState('');
  const [lastTooth, setLastTooth] = useState('');
  /** 只有当前牙位仍处于选中状态时，牙面标记才按该牙位显示；换牙或取消选中后自动置灰。 */
  const activeTooth = value.includes(lastTooth) ? lastTooth : value.length === 1 ? value[0] : '';
  const activeMarks = activeTooth ? marks[activeTooth] ?? [] : [];
  const toggle = (code: string) => {
    setActiveRange('');
    setLastTooth(value.includes(code) ? '' : code);
    onChange(value.includes(code) ? value.filter((item) => item !== code) : [...value, code]);
  };
  const toggleMark = (letter: string) => {
    if (!activeTooth) return;
    onToggleMark(activeTooth, letter);
  };
  const applyRange = (range: typeof TOOTH_RANGES[number]) => {
    const codes = toothRangeCodes(range);
    const same = codes.length === value.length && codes.every((code) => value.includes(code));
    setActiveRange(same ? '' : range.label);
    setLastTooth('');
    onChange(same ? [] : codes);
  };
  return <div className="tq-pop" style={{ left: x, top: y }}>
    <div className="tq-pop-head">
      <span>选择牙位</span>
      <small>十字左半为患者右侧、右半为患者左侧；先点牙位再点 B/L/O/M/D 标记牙面</small>
      <button type="button" onClick={onClose} aria-label="关闭牙位盘"><X size={13} /></button>
    </div>
    <div className="tq-pop-tabs">
      {TOOTH_RANGES.map((range) => <button
        key={range.label}
        type="button"
        className={activeRange === range.label ? 'active' : ''}
        onClick={() => applyRange(range)}
      >{range.label}</button>)}
    </div>
    <ToothQuadrantChart value={value} marks={marks} onToggle={toggle} />
    <div className="tq-pop-foot">
      <div className="tq-pop-region">
        <span>区域：</span>
        {[['B', '颊面'], ['L', '舌面'], ['O', '咬合面'], ['M', '近中'], ['D', '远中']].map(([letter, name]) => (
          <button
            key={letter}
            type="button"
            className={activeMarks.includes(letter) ? 'active' : ''}
            title={activeTooth ? `为牙位 ${activeTooth} 标记${name}` : '先点选一个牙位，再点牙面标记'}
            onClick={() => toggleMark(letter)}
          >{letter}</button>
        ))}
      </div>
      <span className="tq-pop-hint">已选 {value.length} 颗</span>
      <button type="button" onClick={() => { onChange([]); setActiveRange(''); setLastTooth(''); }}>清除</button>
      <button
        type="button"
        className="record-btn-primary"
        title="把已选牙位同步写入口腔检查、辅助检查、诊断、治疗方案与处置"
        onClick={onSync}
      >同步牙位</button>
    </div>
  </div>;
}

export function printRecord(
  patient: Patient | undefined,
  encounter: Encounter,
  values: Record<RecordTextField, string>,
  doctorName: string,
) {
  const rows = RECORD_FIELD_KEYS
    .filter((key) => values[key].trim())
    .map((key) => `<tr><th>${escapeHtml(RECORD_FIELD_LABELS[key])}</th><td>${escapeHtml(values[key]).replace(/\n/g, '<br/>')}</td></tr>`)
    .join('');
  const html = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"/><title>${escapeHtml(patient?.name)} 病历</title>
  <style>
    body{font-family:-apple-system,"PingFang SC","Microsoft YaHei",sans-serif;color:#22313a;padding:28px 34px;}
    h1{font-size:20px;margin:0 0 6px;}
    .meta{font-size:12px;color:#5c6b7a;margin-bottom:18px;line-height:1.9;}
    table{width:100%;border-collapse:collapse;font-size:13px;}
    th{width:110px;text-align:left;vertical-align:top;padding:9px 12px;border:1px solid #dfe6e9;background:#f7f9fa;font-weight:600;}
    td{padding:9px 12px;border:1px solid #dfe6e9;line-height:1.8;}
    .sign{display:flex;justify-content:space-between;margin-top:30px;font-size:12px;color:#4a5d67;}
  </style></head><body>
  <h1>${escapeHtml(patient?.name)} · 电子病历</h1>
  <div class="meta">病历号：${escapeHtml(patient?.chartNo)}　|　就诊时间：${escapeHtml(formatDate(encounter.scheduledAt, true))}　|　医生：${escapeHtml(doctorName)}</div>
  <table>${rows || '<tr><td>本次病历暂无内容</td></tr>'}</table>
  <div class="sign"><span>医生签名：______________</span><span>打印时间：${escapeHtml(formatDate(new Date().toISOString(), true))}</span></div>
  </body></html>`;
  const frame = document.createElement('iframe');
  frame.style.position = 'fixed';
  frame.style.right = '0';
  frame.style.bottom = '0';
  frame.style.width = '0';
  frame.style.height = '0';
  frame.style.border = '0';
  document.body.appendChild(frame);
  const doc = frame.contentDocument;
  if (!doc) { frame.remove(); return; }
  doc.open();
  doc.write(html);
  doc.close();
  frame.contentWindow?.focus();
  frame.contentWindow?.print();
  window.setTimeout(() => frame.remove(), 1500);
}
