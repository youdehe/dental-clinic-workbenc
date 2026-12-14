import React, { useEffect, useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  CalendarDays, Check, ChevronDown, Pencil, Plus, Settings2, X,
} from 'lucide-react';
import { db } from '@/data/db';
import type { Patient } from '@/domain/types';
import { useSession } from '@/services/session';
import {
  findPatientDuplicates, savePatient, type PatientInput,
} from '@/services/patientService';
import { ageFromBirthDate, formatDate, nowIso, todayLocal } from '@/services/id';
import { useToast, Button, Modal, Notice } from './ui';
import { DateTimePicker } from './DateTimePicker';

type SaveAction = 'save' | 'enter' | 'appointment' | 'registration';
type PhoneRelation = '本人' | '家属' | '父母' | '子女' | '其他';

const SOURCE_OPTIONS = ['本机录入', '朋友介绍', '美团', '大众点评', '抖音', '高德地图', '小红书', '微信公众号', '老患者推荐', '线下活动', '其他'];
const OCCUPATION_OPTIONS = ['学生', '儿童', '上班族', '自由职业', '退休', '其他'];
const DEFAULT_GROUPS = ['会员', '种植', '正畸', 'A类', 'B类', 'C类', 'D类'];
const PHONE_RELATIONS: PhoneRelation[] = ['本人', '家属', '父母', '子女', '其他'];
const CHART_NO_KEY = 'clinic.patientChartNoSequence';

/** 生成与参考界面一致的病历号：TJHXS + 年月日(yyMMdd) + 5 位序号；保存时仍检查唯一性。 */
export async function suggestChartNo(): Promise<string> {
  const now = new Date();
  const yymmdd = `${String(now.getFullYear()).slice(2)}${String(now.getMonth() + 1).padStart(2, '0')}${String(now.getDate()).padStart(2, '0')}`;
  const prefix = `TJHXS${yymmdd}`;
  const stored = Number(localStorage.getItem(CHART_NO_KEY) ?? 0);
  let sequence = Number.isFinite(stored) && stored > 0 ? Math.floor(stored) : 0;
  const existing = await db.patients.filter((patient) => patient.chartNo.startsWith(prefix)).toArray();
  existing.forEach((patient) => {
    const suffix = patient.chartNo.slice(prefix.length);
    if (/^\d{5,}$/.test(suffix)) sequence = Math.max(sequence, Number(suffix));
  });
  do {
    sequence += 1;
  } while (existing.some((patient) => patient.chartNo === `${prefix}${String(sequence).padStart(5, '0')}`));
  try { localStorage.setItem(CHART_NO_KEY, String(sequence)); } catch { /* 无本地存储时仍可查库生成。 */ }
  return `${prefix}${String(sequence).padStart(5, '0')}`;
}

export function PatientFormModal({
  open, onClose, patient, onSaved, onContinue, showQuickActions = true,
}: {
  open: boolean;
  onClose: () => void;
  patient?: Patient | null;
  onSaved?: (patient: Patient) => void;
  /** 顶栏快速建档时隐藏“保存并进入/预约/挂号”，避免离开当前页面。 */
  showQuickActions?: boolean;
  /** 保存后继续预约或挂号；未提供时由调用方按默认行为处理。 */
  onContinue?: (patient: Patient, action: 'enter' | 'appointment' | 'registration') => void;
}) {
  const { currentUser, users } = useSession();
  const { toast } = useToast();
  const dentists = users.filter((user) => ['DENTIST', 'ADMIN'].includes(user.role));
  const [form, setForm] = useState<PatientInput>(emptyForm());
  const [ageInput, setAgeInput] = useState('');
  const [createdAt] = useState(nowIso());
  const [error, setError] = useState('');
  const [savingAction, setSavingAction] = useState<SaveAction | null>(null);
  const [duplicates, setDuplicates] = useState<Patient[]>([]);
  const [editingChartNo, setEditingChartNo] = useState(false);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [showSourceSettings, setShowSourceSettings] = useState(false);
  const [showGroupSettings, setShowGroupSettings] = useState(false);
  const [showOccupationSettings, setShowOccupationSettings] = useState(false);
  const [customSource, setCustomSource] = useState('');
  const [customGroup, setCustomGroup] = useState('');
  const [customOccupation, setCustomOccupation] = useState('');
  const [customGroups, setCustomGroups] = useState<string[]>([]);
  const [avatarBusy, setAvatarBusy] = useState(false);
  const uploadRef = useRef<HTMLInputElement>(null);
  const cameraRef = useRef<HTMLInputElement>(null);
  const chartNoRef = useRef<HTMLInputElement>(null);
  const sourceOptions = useLiveQuery(() => db.meta.get('patientSourceOptions'), [], undefined);
  const savedSources = readStringList(sourceOptions?.value);
  const tagOptions = useLiveQuery(() => db.meta.get('patientTagOptions'), [], undefined);
  // 标签下拉同时读取「设置 → 标签管理」启用中的标签字典与本机历史自定义标签。
  const tagDictionary = useLiveQuery(() => db.patientTags.filter((tag) => tag.active).toArray(), [], []) ?? [];
  const savedTags = [...new Set([...readStringList(tagOptions?.value), ...tagDictionary.map((tag) => tag.name)])];
  const occupationOptions = useLiveQuery(() => db.meta.get('patientOccupationOptions'), [], undefined);
  const savedOccupations = readStringList(occupationOptions?.value);
  const occupationChoices = [...new Set([...OCCUPATION_OPTIONS, ...savedOccupations, ...(form.occupation ? [form.occupation] : [])])];
  const groupOptions = [...new Set([...DEFAULT_GROUPS, ...customGroups, ...savedTags, ...(patient?.tags ?? []), ...(form.groupName ? [form.groupName] : [])])];
  const sourceChoices = [...new Set([...SOURCE_OPTIONS, ...savedSources, ...(form.sourceChannel ? [form.sourceChannel] : [])])];

  useEffect(() => {
    if (!open) return;
    let active = true;
    setError('');
    setDuplicates([]);
    setEditingChartNo(!!patient);
    setShowAdvanced(!!patient?.sourcePatientId || !!patient?.allergies || !!patient?.medicalHistory || !!patient?.notes);
    setShowSourceSettings(false);
    setShowGroupSettings(false);
    setShowOccupationSettings(false);
    setCustomSource('');
    setCustomGroup('');
    setCustomOccupation('');
    setCustomGroups(readCustomGroups());
    setCreatedAtForNew();
    if (patient) {
      setForm({
        id: patient.id, chartNo: patient.chartNo, name: patient.name, gender: patient.gender,
        birthDate: patient.birthDate, age: patient.age, idNumber: patient.idNumber,
        phone: patient.phone, phoneRelation: patient.phoneRelation ?? '本人',
        secondaryPhone: patient.secondaryPhone, secondaryPhoneRelation: patient.secondaryPhoneRelation ?? '本人',
        avatar: patient.avatar, sourceChannel: patient.sourceChannel ?? patient.source, source: patient.source,
        sourcePatientId: patient.sourcePatientId, primaryDentistId: patient.primaryDentistId,
        occupation: patient.occupation, groupName: patient.groupName ?? patient.tags.find((tag) => DEFAULT_GROUPS.includes(tag)),
        address: patient.address, allergies: patient.allergies, medicalHistory: patient.medicalHistory,
        notes: patient.notes, tags: patient.tags, expectedUpdatedAt: patient.updatedAt,
      });
      setAgeInput(patient.birthDate ? String(ageFromBirthDate(patient.birthDate, patient.age) ?? '') : patient.age !== undefined ? String(patient.age) : '');
    } else {
      setForm(emptyForm());
      setAgeInput('');
      void suggestChartNo().then((chartNo) => {
        if (active) setForm((current) => current.id ? current : { ...current, chartNo });
      });
    }
    return () => { active = false; };
    // 仅在弹窗打开或切换编辑对象时重置表单；避免编辑中因实时查询刷新而覆盖输入。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, patient?.id, currentUser?.id]);

  // 创建时间只用于展示；真正的 createdAt 由保存服务生成。
  const [displayCreatedAt, setDisplayCreatedAt] = useState(createdAt);
  function setCreatedAtForNew() { setDisplayCreatedAt(nowIso()); }

  useEffect(() => {
    if (editingChartNo) chartNoRef.current?.focus();
  }, [editingChartNo]);

  const update = <K extends keyof PatientInput>(key: K, value: PatientInput[K]) => {
    setForm((current) => ({ ...current, [key]: value }));
  };

  const updateBirthDate = (value: string) => {
    update('birthDate', value || undefined);
    if (value) {
      const calculated = ageFromBirthDate(value);
      setAgeInput(calculated === null ? '' : String(calculated));
    }
  };

  const updateAge = (value: string) => {
    if (!/^\d{0,3}$/.test(value)) return;
    setAgeInput(value);
    update('age', value === '' ? undefined : Number(value));
  };

  const checkDuplicates = async () => {
    if (form.id) return;
    if (!form.chartNo && !form.phone && !form.name) return;
    setDuplicates(await findPatientDuplicates(form));
  };

  const persistOption = async (key: 'patientSourceOptions' | 'patientTagOptions' | 'patientOccupationOptions', value: string) => {
    const meta = await db.meta.get(key);
    const values = [...new Set([...readStringList(meta?.value), value])].slice(-80);
    await db.meta.put({ key, value: JSON.stringify(values) });
  };

  const addSource = async () => {
    const value = customSource.trim();
    if (!value) return;
    await persistOption('patientSourceOptions', value);
    update('sourceChannel', value);
    setCustomSource('');
    setShowSourceSettings(false);
  };

  const addGroup = () => {
    const value = customGroup.trim();
    if (!value) return;
    const nextGroups = [...new Set([...customGroups, value])];
    setCustomGroups(nextGroups);
    writeCustomGroups(nextGroups);
    update('groupName', value);
    setCustomGroup('');
    setShowGroupSettings(false);
  };

  const addOccupation = async () => {
    const value = customOccupation.trim();
    if (!value) return;
    await persistOption('patientOccupationOptions', value);
    update('occupation', value);
    setCustomOccupation('');
    setShowOccupationSettings(false);
  };

  const processAvatar = async (file: File | undefined) => {
    if (!file) return;
    if (!file.type.startsWith('image/')) { setError('头像仅支持图片文件。'); return; }
    if (file.size > 12 * 1024 * 1024) { setError('头像图片不能超过 12 MB。'); return; }
    setAvatarBusy(true);
    setError('');
    try {
      const dataUrl = await resizeImage(file);
      update('avatar', dataUrl);
    } catch {
      setError('头像读取失败，请换一张清晰的 JPG 或 PNG 图片。');
    } finally {
      setAvatarBusy(false);
      if (uploadRef.current) uploadRef.current.value = '';
      if (cameraRef.current) cameraRef.current.value = '';
    }
  };

  const submit = async (action: SaveAction = 'save') => {
    if (!currentUser || savingAction) return;
    setSavingAction(action);
    setError('');
    try {
      const saved = await savePatient({
        ...form,
        chartNo: form.chartNo.trim(),
        name: form.name.trim(),
        age: form.birthDate ? undefined : ageInput === '' ? undefined : Number(ageInput),
      }, currentUser.id);
      toast(patient ? '患者资料已更新' : '患者档案已建立');
      onSaved?.(saved);
      if (action === 'enter') onContinue?.(saved, 'enter');
      if (action === 'appointment' || action === 'registration') onContinue?.(saved, action);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : '保存失败');
    } finally {
      setSavingAction(null);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={patient ? '编辑患者' : '新建患者'}
      description="录入基础信息，后续就诊与挂号将基于该患者档案"
      width={1120}
      className="patient-create-modal"
      headerClassName="patient-create-header"
      bodyClassName="patient-create-body"
      footerClassName="patient-create-footer"
      footer={<>
        <Button onClick={onClose} disabled={!!savingAction}>取消</Button>
        {showQuickActions && !patient && <Button loading={savingAction === 'enter'} disabled={!!savingAction && savingAction !== 'enter'} onClick={() => void submit('enter')}>保存并进入</Button>}
        {showQuickActions && !patient && <Button loading={savingAction === 'appointment'} disabled={!!savingAction && savingAction !== 'appointment'} onClick={() => void submit('appointment')}>保存并预约</Button>}
        {showQuickActions && !patient && <Button loading={savingAction === 'registration'} disabled={!!savingAction && savingAction !== 'registration'} onClick={() => void submit('registration')}>保存并挂号</Button>}
        <Button variant="primary" loading={savingAction === 'save'} disabled={!!savingAction && savingAction !== 'save'} onClick={() => void submit('save')}>{patient ? '保存修改' : '保存'}</Button>
      </>}
    >
      {error && <Notice tone="red">{error}</Notice>}
      {duplicates.length > 0 && (
        <div className="patient-duplicate-notice">
          <Notice tone="orange">
            发现 {duplicates.length} 条疑似重复档案：{duplicates.map((item) => `${item.name}（${item.chartNo}）`).join('、')}。请先核对，不要为同一患者重复建档；确认为不同患者时可继续保存。
          </Notice>
        </div>
      )}

      <section className="patient-form-section personal">
        <div className="patient-form-section-heading">
          <i />
          <h3>个人信息</h3>
          <span>（用于建立患者档案的基础信息）</span>
        </div>
        <div className="patient-personal-grid">
          <div className="patient-personal-fields">
            <div className="patient-form-grid">
              <label className="patient-form-field">
                <span className="patient-form-label">患者姓名 <b>必填</b></span>
                <input className="input" autoFocus value={form.name} onChange={(event) => update('name', event.target.value)} onBlur={checkDuplicates} placeholder="请输入" maxLength={60} />
              </label>
              <label className="patient-form-field">
                <span className="patient-form-label">病历号 <b>必填</b></span>
                <span className={`patient-chart-input ${editingChartNo ? 'editing' : ''}`}>
                  <input
                    ref={chartNoRef}
                    className="input"
                    value={form.chartNo}
                    readOnly={!editingChartNo}
                    onChange={(event) => update('chartNo', event.target.value)}
                    onBlur={checkDuplicates}
                    aria-label="病历号"
                  />
                  <button type="button" className="patient-input-icon" title={editingChartNo ? '完成病历号编辑' : '修改病历号'} aria-label={editingChartNo ? '完成病历号编辑' : '修改病历号'} onClick={() => setEditingChartNo((value) => !value)}>
                    {editingChartNo ? <Check size={15} /> : <Pencil size={15} />}
                  </button>
                  <button type="button" className="patient-input-icon" title="病历号填写说明" aria-label="病历号填写说明" onClick={() => toast('病历号默认自动生成；点击铅笔可使用门诊现有编号，保存时检查唯一性。', 'info')}><Settings2 size={15} /></button>
                </span>
              </label>

              <div className="patient-inline-pair">
                <div className="patient-form-field patient-gender-field">
                  <span className="patient-form-label">性别 <b>必填</b></span>
                  <div className="patient-gender-control" role="group" aria-label="性别">
                    <button type="button" className={form.gender === 'MALE' ? 'selected' : ''} aria-pressed={form.gender === 'MALE'} onClick={() => update('gender', 'MALE')}>男{form.gender === 'MALE' && <i />}</button>
                    <button type="button" className={form.gender === 'FEMALE' ? 'selected' : ''} aria-pressed={form.gender === 'FEMALE'} onClick={() => update('gender', 'FEMALE')}>女{form.gender === 'FEMALE' && <i />}</button>
                  </div>
                </div>
                <label className="patient-form-field">
                  <span className="patient-form-label">年龄</span>
                  <span className="patient-suffix-input">
                    <input className="input" inputMode="numeric" value={ageInput} onChange={(event) => updateAge(event.target.value)} placeholder="请输入" aria-label="年龄" />
                    <em>岁</em>
                  </span>
                </label>
              </div>

              <label className="patient-form-field">
                <span className="patient-form-label">出生日期</span>
                <span className="patient-date-input">
                  <DateTimePicker
                    trigger="input"
                    className="input"
                    value={form.birthDate ?? ''}
                    max={todayLocal()}
                    onChange={updateBirthDate}
                    placeholder="请选择出生日期"
                    aria-label="出生日期"
                  />
                  <CalendarDays size={16} aria-hidden="true" />
                </span>
              </label>

              <label className="patient-form-field">
                <span className="patient-form-label">证件号</span>
                <input className="input" value={form.idNumber ?? ''} onChange={(event) => update('idNumber', event.target.value)} placeholder="请输入" autoComplete="off" maxLength={40} />
              </label>
              <label className="patient-form-field">
                <span className="patient-form-label">创建时间</span>
                <span className="patient-date-input disabled">
                  <input className="input" value={formatDate(patient?.createdAt ?? displayCreatedAt, true)} readOnly aria-label="创建时间" />
                  <CalendarDays size={16} aria-hidden="true" />
                </span>
              </label>
            </div>
          </div>

          <div className="patient-avatar-field">
            <span className="patient-form-label">头像上传</span>
            <div className={`patient-avatar-drop ${form.avatar ? 'has-avatar' : ''}`}>
              {form.avatar ? <img src={form.avatar} alt="患者头像预览" /> : <span>{avatarBusy ? '正在处理…' : '暂无头像'}</span>}
              <div className="patient-avatar-actions">
                <Button size="sm" variant="secondary" disabled={avatarBusy} onClick={() => cameraRef.current?.click()}>拍照</Button>
                <Button size="sm" variant="secondary" disabled={avatarBusy} onClick={() => uploadRef.current?.click()}>上传</Button>
              </div>
              {form.avatar && <button type="button" className="patient-avatar-remove" onClick={() => update('avatar', undefined)} aria-label="移除头像" title="移除头像"><X size={13} /></button>}
              <input ref={uploadRef} type="file" accept="image/jpeg,image/png,image/webp" hidden onChange={(event) => void processAvatar(event.target.files?.[0])} />
              <input ref={cameraRef} type="file" accept="image/*" capture="user" hidden onChange={(event) => void processAvatar(event.target.files?.[0])} />
            </div>
          </div>
        </div>
      </section>

      <section className="patient-form-section contact">
        <div className="patient-form-section-heading">
          <i />
          <h3>联系方式</h3>
          <span>（确保手机号码准确，用于短信提醒随访等）</span>
        </div>
        <div className="patient-contact-grid">
          <div className="patient-form-field">
            <span className="patient-form-label">手机号 <b className="suggested">建议填写</b></span>
            <span className="patient-phone-input">
              <input className="input" value={form.phone ?? ''} onChange={(event) => update('phone', event.target.value)} onBlur={checkDuplicates} placeholder="请输入" inputMode="tel" maxLength={30} />
              <select aria-label="手机号归属" value={form.phoneRelation ?? '本人'} onChange={(event) => update('phoneRelation', event.target.value)}>
                {PHONE_RELATIONS.map((relation) => <option key={relation}>{relation}</option>)}
              </select>
              <button type="button" className="patient-input-icon" title="手机号填写说明" aria-label="手机号填写说明" onClick={() => toast('可填写患者本人或家属手机号，并在右侧选择归属。', 'info')}><Settings2 size={15} /></button>
            </span>
          </div>
          <div className="patient-form-field">
            <span className="patient-form-label">备用手机号</span>
            <span className="patient-phone-input">
              <input className="input" value={form.secondaryPhone ?? ''} onChange={(event) => update('secondaryPhone', event.target.value)} placeholder="请输入" inputMode="tel" maxLength={30} />
              <select aria-label="备用手机号归属" value={form.secondaryPhoneRelation ?? '本人'} onChange={(event) => update('secondaryPhoneRelation', event.target.value)}>
                {PHONE_RELATIONS.map((relation) => <option key={relation}>{relation}</option>)}
              </select>
            </span>
          </div>
        </div>
      </section>

      <section className="patient-form-section patient-extra-section">
        <div className="patient-form-section-heading">
          <i className="gray" />
          <h3>患者信息</h3>
          <span>（来源/地址及病历等补充信息）</span>
        </div>
        <div className="patient-info-grid">
          <div className="patient-form-field">
            <span className="patient-form-label">患者来源</span>
            <span className="patient-select-with-action">
              <select className="select" value={form.sourceChannel ?? ''} onChange={(event) => update('sourceChannel', event.target.value)}>
                <option value="">请选择</option>
                {sourceChoices.map((source) => <option key={source} value={source}>{source}</option>)}
              </select>
              <button type="button" className="patient-input-icon" aria-label="新增患者来源" title="新增患者来源" onClick={() => { setShowSourceSettings((value) => !value); setShowOccupationSettings(false); setShowGroupSettings(false); }}><Settings2 size={15} /></button>
            </span>
            {showSourceSettings && <span className="patient-inline-add"><input className="input input-sm" value={customSource} onChange={(event) => setCustomSource(event.target.value)} placeholder="输入新来源后回车" onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); void addSource(); } }} /><Button size="sm" variant="primary" onClick={() => void addSource()}>添加</Button></span>}
          </div>

          <div className="patient-form-field">
            <span className="patient-form-label">患者标签</span>
            <select
              className="select"
              value={(form.tags ?? []).find((tag) => tag !== '演示数据') ?? ''}
              onChange={(event) => { if (event.target.value) update('tags', [...new Set([...(form.tags ?? []), event.target.value])]); }}
            >
              <option value="">请选择</option>
              {(form.tags ?? []).filter((tag) => tag !== '演示数据').map((tag) => <option key={tag} value={tag}>{tag}</option>)}
              {savedTags.filter((tag) => !(form.tags ?? []).includes(tag)).map((tag) => <option key={tag} value={tag}>{tag}</option>)}
            </select>
            {(form.tags ?? []).filter((tag) => tag !== '演示数据').length > 0 && <span className="patient-selected-tags">{(form.tags ?? []).filter((tag) => tag !== '演示数据').map((tag) => <i key={tag}>{tag}<button type="button" aria-label={`移除标签 ${tag}`} onClick={() => update('tags', (form.tags ?? []).filter((item) => item !== tag))}><X size={10} /></button></i>)}</span>}
          </div>

          <div className="patient-form-field">
            <span className="patient-form-label">患者职业</span>
            <span className="patient-select-with-action">
              <select className="select" value={form.occupation ?? ''} onChange={(event) => update('occupation', event.target.value)}>
                <option value="">请选择</option>
                {occupationChoices.map((occupation) => <option key={occupation}>{occupation}</option>)}
              </select>
              <button type="button" className="patient-input-icon" aria-label="新增患者职业" title="新增患者职业" onClick={() => { setShowOccupationSettings((value) => !value); setShowSourceSettings(false); setShowGroupSettings(false); }}><Settings2 size={15} /></button>
            </span>
            {showOccupationSettings && <span className="patient-inline-add"><input className="input input-sm" value={customOccupation} onChange={(event) => setCustomOccupation(event.target.value)} placeholder="输入新职业后回车" onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); void addOccupation(); } }} /><Button size="sm" variant="primary" onClick={() => void addOccupation()}>添加</Button></span>}
          </div>

          <div className="patient-form-field">
            <span className="patient-form-label">患者分组</span>
            <span className="patient-select-with-action">
              <select className="select" value={form.groupName ?? ''} onChange={(event) => update('groupName', event.target.value)}>
                <option value="">请选择</option>
                {groupOptions.map((group) => <option key={group}>{group}</option>)}
              </select>
              <button type="button" className="patient-input-icon" aria-label="新增患者分组" title="新增患者分组" onClick={() => { setShowGroupSettings((value) => !value); setShowSourceSettings(false); setShowOccupationSettings(false); }}><Plus size={15} /></button>
            </span>
            {showGroupSettings && <span className="patient-inline-add"><input className="input input-sm" value={customGroup} onChange={(event) => setCustomGroup(event.target.value)} placeholder="输入新分组后回车" onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); addGroup(); } }} /><Button size="sm" variant="primary" onClick={addGroup}>添加</Button></span>}
          </div>

          <label className="patient-form-field">
            <span className="patient-form-label">主治医生</span>
            <select className="select" value={form.primaryDentistId ?? ''} onChange={(event) => update('primaryDentistId', event.target.value)}>
              <option value="">请选择主治医生</option>
              {dentists.map((user) => <option key={user.id} value={user.id}>{user.name}</option>)}
            </select>
          </label>

          <label className="patient-form-field patient-address-field">
            <span className="patient-form-label">联系地址</span>
            <input className="input" value={form.address ?? ''} onChange={(event) => update('address', event.target.value)} placeholder="请输入省市区、街道及门牌号" maxLength={180} />
          </label>
        </div>

        <button type="button" className="patient-advanced-toggle" onClick={() => setShowAdvanced((value) => !value)} aria-expanded={showAdvanced}>
          <ChevronDown size={13} style={{ transform: showAdvanced ? 'rotate(180deg)' : undefined }} />
          病历与迁移补充信息
          <span>（过敏史、病史、备注及旧系统编号）</span>
        </button>
        {showAdvanced && <div className="patient-advanced-grid">
          <label className="patient-form-field">
            <span className="patient-form-label">来源系统</span>
            <input className="input" value={form.source ?? ''} onChange={(event) => update('source', event.target.value)} placeholder="如 旧HIS / 本机录入" />
          </label>
          <label className="patient-form-field">
            <span className="patient-form-label">来源患者编号</span>
            <input className="input" value={form.sourcePatientId ?? ''} onChange={(event) => update('sourcePatientId', event.target.value)} placeholder="用于旧系统迁移幂等匹配" />
          </label>
          <label className="patient-form-field patient-full-field">
            <span className="patient-form-label">过敏史</span>
            <input className="input" value={form.allergies ?? ''} onChange={(event) => update('allergies', event.target.value)} placeholder="未知 / 患者否认 / 具体过敏原及反应" />
          </label>
          <label className="patient-form-field patient-full-field">
            <span className="patient-form-label">全身病史与用药</span>
            <textarea className="textarea" value={form.medicalHistory ?? ''} onChange={(event) => update('medicalHistory', event.target.value)} placeholder="记录核验时间与来源；不要从备注自动推断" />
          </label>
          <label className="patient-form-field patient-full-field">
            <span className="patient-form-label">患者备注</span>
            <textarea className="textarea" value={form.notes ?? ''} onChange={(event) => update('notes', event.target.value)} />
          </label>
        </div>}
      </section>
    </Modal>
  );
}

function emptyForm(): PatientInput {
  return { chartNo: '', name: '', gender: 'MALE', source: '本机录入', phoneRelation: '本人', secondaryPhoneRelation: '本人', tags: [] };
}

function readStringList(value: string | undefined): string[] {
  if (!value) return [];
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string') : [];
  } catch {
    return [];
  }
}

function readCustomGroups(): string[] {
  try {
    const parsed = JSON.parse(localStorage.getItem('clinic.patientCustomGroups') ?? '[]');
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string') : [];
  } catch { return []; }
}

function writeCustomGroups(groups: string[]) {
  try { localStorage.setItem('clinic.patientCustomGroups', JSON.stringify(groups)); } catch { /* 忽略本机偏好写入失败。 */ }
}

async function resizeImage(file: File): Promise<string> {
  const bitmap = await createImageBitmap(file);
  const maxSize = 480;
  const scale = Math.min(1, maxSize / Math.max(bitmap.width, bitmap.height));
  const width = Math.max(1, Math.round(bitmap.width * scale));
  const height = Math.max(1, Math.round(bitmap.height * scale));
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d');
  if (!context) throw new Error('canvas unavailable');
  context.drawImage(bitmap, 0, 0, width, height);
  bitmap.close();
  return canvas.toDataURL('image/jpeg', 0.82);
}
