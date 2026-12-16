import { useEffect, useMemo, useState } from 'react';
import {
  CYCLE_RESULT_LABELS,
  DISINFECTION_DEVICE_LABELS,
  DISINFECTION_METHOD_LABELS,
  MONITORING_TYPE_LABELS,
  RELEASE_STATUS_LABELS,
  cycleTone,
  localDateTimeInput,
  monitoringTone,
  releaseTone,
  type CycleResult,
  type DisinfectionCycle,
  type DisinfectionDevice,
  type DisinfectionDeviceType,
  type DisinfectionKind,
  type DisinfectionMethod,
  type DisinfectionMonitoring,
  type DisinfectionConnectionMode,
  type IndicatorResult,
  type MonitoringResult,
  type MonitoringType,
} from '@/domain/disinfection';
import { formatDate } from '@/services/id';
import {
  handleCycleException, quarantineCycle, releaseCycle, saveCycle, saveDevice, saveMonitoring,
} from '@/services/disinfectionService';
import { useSession } from '@/services/session';
import { DateTimePicker } from '@/components/DateTimePicker';
import { Badge, Button, Field, Modal, Notice, useToast } from '@/components/ui';
import { AppendAttachments, AttachmentList, PendingAttachmentPicker } from './DisinfectionAttachments';
import { appendCycleAttachments, type PendingDisinfectionAttachment } from '@/services/disinfectionAttachmentService';
import { CycleTraceSummary } from './DisinfectionPackPanels';

const inputClass = 'input';

function numberValue(value: string): number | undefined {
  return value.trim() === '' ? undefined : Number(value);
}

export function DeviceFormModal({ open, device, onClose, onSaved }: {
  open: boolean;
  device?: DisinfectionDevice;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { currentUser } = useSession();
  const { toast } = useToast();
  const [name, setName] = useState('');
  const [code, setCode] = useState('');
  const [type, setType] = useState<DisinfectionDeviceType>('AUTOCLAVE');
  const [model, setModel] = useState('');
  const [location, setLocation] = useState('');
  const [manufacturer, setManufacturer] = useState('');
  const [commissionDate, setCommissionDate] = useState('');
  const [nextMonitoringAt, setNextMonitoringAt] = useState('');
  const [active, setActive] = useState(true);
  const [connectionMode, setConnectionMode] = useState<DisinfectionConnectionMode>('MANUAL');
  const [externalDeviceId, setExternalDeviceId] = useState('');
  const [adapterId, setAdapterId] = useState('GENERIC_DEVICE_V1');
  const [note, setNote] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    setName(device?.name ?? '');
    setCode(device?.code ?? '');
    setType(device?.type ?? 'AUTOCLAVE');
    setModel(device?.model ?? '');
    setLocation(device?.location ?? '');
    setManufacturer(device?.manufacturer ?? '');
    setCommissionDate(device?.commissionDate ?? '');
    setNextMonitoringAt(device?.nextMonitoringAt ?? '');
    setActive(device?.active ?? true);
    setConnectionMode(device?.connectionMode ?? 'MANUAL');
    setExternalDeviceId(device?.externalDeviceId ?? '');
    setAdapterId(device?.adapterId ?? 'GENERIC_DEVICE_V1');
    setNote(device?.note ?? '');
  }, [open, device?.id]);

  const submit = async () => {
    if (!currentUser) return;
    setSaving(true);
    try {
      await saveDevice({ id: device?.id, name, code, type, model, location, manufacturer, commissionDate, nextMonitoringAt, active, note, connectionMode, externalDeviceId, adapterId }, currentUser.id);
      toast(device ? '设备档案已更新' : '消毒设备已建档');
      onSaved();
      onClose();
    } catch (error) {
      toast(error instanceof Error ? error.message : '保存设备失败', 'error');
    } finally { setSaving(false); }
  };

  return <Modal open={open} onClose={() => !saving && onClose()} title={device ? '编辑消毒设备' : '新增消毒设备'} width={680}
    description="设备编号需唯一；下次监测日期按门诊制度和设备要求填写。"
    footer={<><Button onClick={onClose} disabled={saving}>取消</Button><Button variant="primary" loading={saving} onClick={() => void submit()}>保存设备</Button></>}>
    <div className="form-grid two-columns">
      <Field label="设备名称" required><input className={inputClass} value={name} onChange={(e) => setName(e.target.value)} placeholder="如：一号压力蒸汽灭菌器" /></Field>
      <Field label="设备编号" required hint="用于批次追溯，保存后仍可更正但需保持唯一"><input className={inputClass} value={code} onChange={(e) => setCode(e.target.value)} placeholder="如：MJ-01" /></Field>
      <Field label="设备类型"><select className="select" value={type} onChange={(e) => setType(e.target.value as DisinfectionDeviceType)}>{Object.entries(DISINFECTION_DEVICE_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></Field>
      <Field label="规格 / 型号"><input className={inputClass} value={model} onChange={(e) => setModel(e.target.value)} /></Field>
      <Field label="存放位置"><input className={inputClass} value={location} onChange={(e) => setLocation(e.target.value)} placeholder="如：消毒供应室" /></Field>
      <Field label="生产企业"><input className={inputClass} value={manufacturer} onChange={(e) => setManufacturer(e.target.value)} /></Field>
      <Field label="启用日期"><DateTimePicker trigger="input" value={commissionDate} onChange={setCommissionDate} /></Field>
      <Field label="下次监测日期" hint="仅作到期提醒，不自动判定监测是否合格"><DateTimePicker trigger="input" value={nextMonitoringAt} onChange={setNextMonitoringAt} /></Field>
      <Field label="设备状态"><select className="select" value={active ? 'ACTIVE' : 'INACTIVE'} onChange={(e) => setActive(e.target.value === 'ACTIVE')}><option value="ACTIVE">使用中</option><option value="INACTIVE">已停用</option></select></Field>
      <Field label="数据接入方式"><select className="select" value={connectionMode} onChange={(e) => setConnectionMode(e.target.value as DisinfectionConnectionMode)}><option value="MANUAL">人工登记</option><option value="FILE_IMPORT">CSV / JSON 文件导入</option><option value="API">第三方接口（需厂商联调）</option></select></Field>
      <Field label="第三方设备编号" hint="厂商通信地址、序列号或设备 ID；没有可留空"><input className={inputClass} value={externalDeviceId} onChange={(e) => setExternalDeviceId(e.target.value)} placeholder="用于匹配导入记录，不等同于内部编号" /></Field>
      <Field label="适配器标识" hint="通用导入固定为 GENERIC_DEVICE_V1；厂商适配器就绪后按文档选择"><input className={inputClass} value={adapterId} onChange={(e) => setAdapterId(e.target.value)} disabled={connectionMode === 'MANUAL'} /></Field>
      {connectionMode === 'API' && <div className="span-2"><Notice tone="orange">这里仅保存绑定意图和外部编号，不代表已连接。在线读取需厂商接口文档、授权、字段映射及联调；未取得资料前请使用标准文件导入。</Notice></div>}
      <Field label="备注" className="span-2"><textarea className="textarea" rows={3} value={note} onChange={(e) => setNote(e.target.value)} placeholder="设备操作规程、维护要求等" /></Field>
    </div>
  </Modal>;
}

export function CycleFormModal({ open, devices, cycle, defaultDeviceId, onClose, onSaved }: {
  open: boolean;
  devices: DisinfectionDevice[];
  cycle?: DisinfectionCycle;
  defaultDeviceId?: string;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { currentUser } = useSession();
  const { toast } = useToast();
  const activeDevices = devices.filter((item) => item.active || item.id === cycle?.deviceId);
  const [deviceId, setDeviceId] = useState('');
  const [kind, setKind] = useState<DisinfectionKind>('STERILIZATION');
  const [method, setMethod] = useState<DisinfectionMethod>('STEAM');
  const [startedAt, setStartedAt] = useState(localDateTimeInput());
  const [completedAt, setCompletedAt] = useState('');
  const [loadDescription, setLoadDescription] = useState('');
  const [instrumentCount, setInstrumentCount] = useState('');
  const [temperatureC, setTemperatureC] = useState('');
  const [durationMinutes, setDurationMinutes] = useState('');
  const [physicalResult, setPhysicalResult] = useState<'' | IndicatorResult>('');
  const [chemicalResult, setChemicalResult] = useState<'' | IndicatorResult>('');
  const [result, setResult] = useState<CycleResult>('PENDING');
  const [exceptionNote, setExceptionNote] = useState('');
  const [note, setNote] = useState('');
  const [attachments, setAttachments] = useState<PendingDisinfectionAttachment[]>([]);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    setDeviceId(cycle?.deviceId ?? defaultDeviceId ?? activeDevices[0]?.id ?? '');
    setKind(cycle?.kind ?? 'STERILIZATION');
    setMethod(cycle?.method ?? 'STEAM');
    setStartedAt(cycle?.startedAt ?? localDateTimeInput());
    setCompletedAt(cycle?.completedAt ?? '');
    setLoadDescription(cycle?.loadDescription ?? '');
    setInstrumentCount(cycle?.instrumentCount?.toString() ?? '');
    setTemperatureC(cycle?.temperatureC?.toString() ?? '');
    setDurationMinutes(cycle?.durationMinutes?.toString() ?? '');
    setPhysicalResult(cycle?.physicalResult ?? '');
    setChemicalResult(cycle?.chemicalResult ?? '');
    setResult(cycle?.result ?? 'PENDING');
    setExceptionNote(cycle?.exceptionNote ?? '');
    setNote(cycle?.note ?? '');
    setAttachments([]);
    // 仅在弹窗打开或切换记录时初始化，避免设备实时查询覆盖输入。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, cycle?.id, defaultDeviceId]);

  const submit = async () => {
    if (!currentUser) return;
    setSaving(true);
    try {
      await saveCycle({
        id: cycle?.id, deviceId, kind, method, startedAt, completedAt,
        loadDescription, instrumentCount: numberValue(instrumentCount),
        temperatureC: numberValue(temperatureC), durationMinutes: numberValue(durationMinutes),
        physicalResult: physicalResult || undefined, chemicalResult: chemicalResult || undefined,
        result, exceptionNote, note, attachments,
      }, currentUser.id);
      toast(cycle ? '批次记录已更正并留痕' : '消毒批次已登记');
      onSaved();
      onClose();
    } catch (error) {
      toast(error instanceof Error ? error.message : '保存批次失败', 'error');
    } finally { setSaving(false); }
  };

  return <Modal open={open} onClose={() => !saving && onClose()} title={cycle ? `更正批次 ${cycle.cycleNo}` : '登记消毒 / 灭菌批次'} width={760}
    description="时间、温度、数量及监测结果按设备打印记录和实际核对结果填写；未填写的项目不参与统计。"
    footer={<><Button onClick={onClose} disabled={saving}>取消</Button><Button variant="primary" loading={saving} onClick={() => void submit()}>保存批次</Button></>}>
    {!activeDevices.length && <Notice tone="orange">尚无可用设备。请先关闭本窗口，在「监测与设备」中新增设备档案。</Notice>}
    <div className="form-grid two-columns">
      <Field label="设备" required><select className="select" value={deviceId} onChange={(e) => setDeviceId(e.target.value)}><option value="">请选择设备</option>{activeDevices.map((item) => <option key={item.id} value={item.id}>{item.code} · {item.name}</option>)}</select></Field>
      <Field label="业务类型"><select className="select" value={kind} onChange={(e) => setKind(e.target.value as DisinfectionKind)}><option value="STERILIZATION">灭菌</option><option value="DISINFECTION">消毒 / 清洗</option></select></Field>
      <Field label="处理方式"><select className="select" value={method} onChange={(e) => setMethod(e.target.value as DisinfectionMethod)}>{Object.entries(DISINFECTION_METHOD_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></Field>
      <Field label="运行时长（分钟）"><input className={inputClass} type="number" min="0" value={durationMinutes} onChange={(e) => setDurationMinutes(e.target.value)} /></Field>
      <Field label="开始时间" required><DateTimePicker trigger="input" showTime value={startedAt} onChange={setStartedAt} /></Field>
      <Field label="完成时间"><DateTimePicker trigger="input" showTime value={completedAt} onChange={setCompletedAt} /></Field>
      <Field label="装载内容" className="span-2"><input className={inputClass} value={loadDescription} onChange={(e) => setLoadDescription(e.target.value)} placeholder="如：口腔检查器械包、手机、拔牙器械" /></Field>
      <Field label="登记器械数量" hint="按门诊追溯口径填写件 / 包，报告沿用“件”汇总"><input className={inputClass} type="number" min="0" value={instrumentCount} onChange={(e) => setInstrumentCount(e.target.value)} /></Field>
      <Field label="运行温度（℃）"><input className={inputClass} type="number" step="0.1" value={temperatureC} onChange={(e) => setTemperatureC(e.target.value)} /></Field>
      <Field label="物理监测"><select className="select" value={physicalResult} onChange={(e) => setPhysicalResult(e.target.value as '' | IndicatorResult)}><option value="">未登记</option><option value="PASS">合格</option><option value="FAIL">异常</option></select></Field>
      <Field label="化学监测"><select className="select" value={chemicalResult} onChange={(e) => setChemicalResult(e.target.value as '' | IndicatorResult)}><option value="">未登记</option><option value="PASS">合格</option><option value="FAIL">异常</option></select></Field>
      <Field label="批次结果" required><select className="select" value={result} onChange={(e) => setResult(e.target.value as CycleResult)}>{Object.entries(CYCLE_RESULT_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></Field>
      {result === 'FAIL' && <Field label="异常情况" required className="span-2"><textarea className="textarea" rows={3} value={exceptionNote} onChange={(e) => setExceptionNote(e.target.value)} placeholder="记录异常现象、设备报错、涉及批次或器械范围" /></Field>}
      <Field label="备注" className="span-2"><textarea className="textarea" rows={2} value={note} onChange={(e) => setNote(e.target.value)} /></Field>
      <PendingAttachmentPicker value={attachments} onChange={setAttachments} />
      {!!cycle?.attachments?.length && <Field label="已保存凭证" className="span-2"><AttachmentList attachments={cycle.attachments} owner={{ type: 'CYCLE', id: cycle.id }} onMetadataSaved={() => onSaved?.()} /></Field>}
    </div>
  </Modal>;
}

export function MonitoringFormModal({ open, devices, cycles, monitoring, defaultDeviceId, onClose, onSaved }: {
  open: boolean;
  devices: DisinfectionDevice[];
  cycles: DisinfectionCycle[];
  monitoring?: DisinfectionMonitoring;
  defaultDeviceId?: string;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { currentUser } = useSession();
  const { toast } = useToast();
  const [deviceId, setDeviceId] = useState('');
  const [cycleId, setCycleId] = useState('');
  const [type, setType] = useState<MonitoringType>('BIOLOGICAL');
  const [sampledAt, setSampledAt] = useState(localDateTimeInput());
  const [result, setResult] = useState<MonitoringResult>('PENDING');
  const [lotNo, setLotNo] = useState('');
  const [note, setNote] = useState('');
  const [nextMonitoringAt, setNextMonitoringAt] = useState('');
  const [attachments, setAttachments] = useState<PendingDisinfectionAttachment[]>([]);
  const [saving, setSaving] = useState(false);
  const deviceCycles = useMemo(() => cycles.filter((item) => item.deviceId === deviceId).slice(0, 100), [cycles, deviceId]);

  useEffect(() => {
    if (!open) return;
    setDeviceId(monitoring?.deviceId ?? defaultDeviceId ?? devices[0]?.id ?? '');
    setCycleId(monitoring?.cycleId ?? '');
    setType(monitoring?.type ?? 'BIOLOGICAL');
    setSampledAt(monitoring?.sampledAt ?? localDateTimeInput());
    setResult(monitoring?.result ?? 'PENDING');
    setLotNo(monitoring?.lotNo ?? '');
    setNote(monitoring?.note ?? '');
    setNextMonitoringAt(devices.find((item) => item.id === (monitoring?.deviceId ?? defaultDeviceId))?.nextMonitoringAt ?? '');
    setAttachments([]);
    // 仅在打开、切换编辑记录或默认设备时初始化，避免实时查询刷新清空正在输入的内容。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, monitoring?.id, defaultDeviceId]);

  const submit = async () => {
    if (!currentUser) return;
    setSaving(true);
    try {
      await saveMonitoring({ id: monitoring?.id, deviceId, cycleId, type, sampledAt, result, lotNo, note, nextMonitoringAt, attachments }, currentUser.id);
      toast(result === 'FAIL' && cycleId ? '异常监测已登记，关联批次已自动隔离' : '监测记录已保存');
      onSaved();
      onClose();
    } catch (error) {
      toast(error instanceof Error ? error.message : '保存监测失败', 'error');
    } finally { setSaving(false); }
  };

  return <Modal open={open} onClose={() => !saving && onClose()} title="登记消毒监测" width={650}
    description="生物监测需等待培养结果时可先登记“待结果”；异常结果关联批次后会自动隔离。"
    footer={<><Button onClick={onClose} disabled={saving}>取消</Button><Button variant="primary" loading={saving} onClick={() => void submit()}>保存监测</Button></>}>
    <div className="form-grid two-columns">
      <Field label="监测类型"><select className="select" value={type} onChange={(e) => setType(e.target.value as MonitoringType)}>{Object.entries(MONITORING_TYPE_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></Field>
      <Field label="监测结果"><select className="select" value={result} onChange={(e) => setResult(e.target.value as MonitoringResult)}>{Object.entries(MONITORING_RESULT_OPTIONS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></Field>
      <Field label="设备" required><select className="select" value={deviceId} onChange={(e) => { setDeviceId(e.target.value); setCycleId(''); }}><option value="">请选择设备</option>{devices.map((item) => <option key={item.id} value={item.id}>{item.code} · {item.name}</option>)}</select></Field>
      <Field label="关联批次" hint="可不关联；异常监测只有关联批次时才能自动隔离"><select className="select" value={cycleId} onChange={(e) => setCycleId(e.target.value)}><option value="">不指定批次</option>{deviceCycles.map((item) => <option key={item.id} value={item.id}>{item.cycleNo} · {formatDate(item.startedAt, true)}</option>)}</select></Field>
      <Field label="采样 / 测试时间" required><DateTimePicker trigger="input" showTime value={sampledAt} onChange={setSampledAt} /></Field>
      <Field label="批号 / 试纸 / 培养批号"><input className={inputClass} value={lotNo} onChange={(e) => setLotNo(e.target.value)} /></Field>
      <Field label="设备下次监测日期" hint="仅在本次明确保存时更新；不会根据合格结果自动顺延"><DateTimePicker trigger="input" value={nextMonitoringAt} onChange={setNextMonitoringAt} /></Field>
      <Field label="备注" className="span-2"><textarea className="textarea" rows={3} value={note} onChange={(e) => setNote(e.target.value)} placeholder="培养结果、测试纸编号、设备打印单编号或复查说明" /></Field>
      <PendingAttachmentPicker value={attachments} onChange={setAttachments} kinds={['MONITORING_RESULT', 'PHYSICAL_CHEMICAL', 'EXCEPTION_REVIEW', 'OTHER']} label="监测结果照片 / 原始凭证" />
      {!!monitoring?.attachments?.length && <Field label="已保存凭证" className="span-2"><AttachmentList attachments={monitoring.attachments} owner={{ type: 'MONITORING', id: monitoring.id }} kinds={['MONITORING_RESULT', 'PHYSICAL_CHEMICAL', 'EXCEPTION_REVIEW', 'OTHER']} onMetadataSaved={() => onSaved?.()} /></Field>}
    </div>
  </Modal>;
}

const MONITORING_RESULT_OPTIONS = { PENDING: '待结果', PASS: '合格', FAIL: '异常' } as const;

export function CycleDetailModal({ cycle, devices, users, onClose, onChanged, onGoPacks }: {
  cycle?: DisinfectionCycle;
  devices: DisinfectionDevice[];
  users: Array<{ id: string; name: string }>;
  onClose: () => void;
  onChanged: () => void;
  onGoPacks?: () => void;
}) {
  const { currentUser, can } = useSession();
  const canRelease = can('action.disinfectionRelease');
  const { toast } = useToast();
  const [actionNote, setActionNote] = useState('');
  const [releaseNote, setReleaseNote] = useState('');
  const [quarantineReason, setQuarantineReason] = useState('');
  const [actionFiles, setActionFiles] = useState<PendingDisinfectionAttachment[]>([]);
  const [releaseFiles, setReleaseFiles] = useState<PendingDisinfectionAttachment[]>([]);
  const [quarantineFiles, setQuarantineFiles] = useState<PendingDisinfectionAttachment[]>([]);
  const [busy, setBusy] = useState(false);
  useEffect(() => { setActionNote(''); setReleaseNote(''); setQuarantineReason(''); setActionFiles([]); setReleaseFiles([]); setQuarantineFiles([]); }, [cycle?.id]);
  if (!cycle) return null;
  const device = devices.find((item) => item.id === cycle.deviceId);
  const operator = (id?: string) => users.find((item) => item.id === id)?.name ?? '—';
  const run = async (operation: () => Promise<void>, success: string) => {
    if (!currentUser) return;
    setBusy(true);
    try { await operation(); toast(success); onChanged(); onClose(); }
    catch (error) { toast(error instanceof Error ? error.message : '操作失败', 'error'); }
    finally { setBusy(false); }
  };

  return <Modal open onClose={() => !busy && onClose()} title={`批次详情 · ${cycle.cycleNo}`} width={720}
    footer={<Button onClick={onClose} disabled={busy}>关闭</Button>}>
    <div className="disinfection-detail-head">
      <Badge tone={cycleTone(cycle.result)}>{CYCLE_RESULT_LABELS[cycle.result]}</Badge>
      <Badge tone={releaseTone(cycle.releaseStatus)}>{RELEASE_STATUS_LABELS[cycle.releaseStatus]}</Badge>
      <span>{device?.code} · {device?.name ?? '未知设备'}</span>
    </div>
    {cycle.importedNeedsReview && <Notice tone="orange">该批次来自设备文件导入，原始结果尚待人工核对。导入不会自动判定合格或放行。</Notice>}
    <dl className="disinfection-detail-grid">
      <div><dt>开始时间</dt><dd>{formatDate(cycle.startedAt, true)}</dd></div>
      <div><dt>完成时间</dt><dd>{formatDate(cycle.completedAt, true)}</dd></div>
      <div><dt>处理方式</dt><dd>{DISINFECTION_METHOD_LABELS[cycle.method]}</dd></div>
      <div><dt>登记人</dt><dd>{operator(cycle.operatorId)}</dd></div>
      <div><dt>器械数量</dt><dd>{cycle.instrumentCount ?? '未登记'}</dd></div>
      <div><dt>温度 / 时长</dt><dd>{cycle.temperatureC ?? '—'} ℃ / {cycle.durationMinutes ?? '—'} 分钟</dd></div>
      <div><dt>物理监测</dt><dd>{cycle.physicalResult === 'PASS' ? '合格' : cycle.physicalResult === 'FAIL' ? '异常' : '未登记'}</dd></div>
      <div><dt>化学监测</dt><dd>{cycle.chemicalResult === 'PASS' ? '合格' : cycle.chemicalResult === 'FAIL' ? '异常' : '未登记'}</dd></div>
      <div className="span-2"><dt>装载内容</dt><dd>{cycle.loadDescription || '—'}</dd></div>
      <div className="span-2"><dt>异常情况</dt><dd className="pre-wrap">{cycle.exceptionNote || '—'}</dd></div>
      <div className="span-2"><dt>处理与复查措施</dt><dd className="pre-wrap">{cycle.actionNote || '尚未登记处理措施'}</dd></div>
      <div className="span-2"><dt>放行核对</dt><dd className="pre-wrap">{cycle.releaseNote || '尚未放行'}{cycle.releasedAt ? `\n${operator(cycle.releasedById)} · ${formatDate(cycle.releasedAt, true)}` : ''}</dd></div>
      {cycle.note && <div className="span-2"><dt>备注</dt><dd className="pre-wrap">{cycle.note}</dd></div>}
    </dl>

    <section className="disinfection-flow-section">
      <div className="disinfection-section-title"><h3>照片与原始凭证</h3><AppendAttachments onAppend={async (files) => { if (!currentUser) return; await appendCycleAttachments(cycle.id, files, currentUser.id); onChanged(); }} /></div>
      <AttachmentList attachments={cycle.attachments} users={users} owner={{ type: 'CYCLE', id: cycle.id }} onMetadataSaved={onChanged} />
    </section>

    <CycleTraceSummary cycleId={cycle.id} onGoPacks={onGoPacks ? () => { onClose(); onGoPacks(); } : undefined} />

    {(cycle.result === 'FAIL' || cycle.exceptionOpen || cycle.quarantineReason) && cycle.releaseStatus !== 'RELEASED' && <section className="disinfection-flow-section">
      <h3>异常处理 / 召回记录</h3>
      <Notice tone="orange">保存处理措施不会自动解除隔离。完成召回、整改和复查后，由管理员通过“更正”将批次结果改为合格并清除异常状态，再填写放行依据。</Notice>
      {cycle.handledAt && <p className="cell-secondary">最近处理：{operator(cycle.handledById)} · {formatDate(cycle.handledAt, true)}</p>}
      <textarea className="textarea" rows={3} value={actionNote} onChange={(e) => setActionNote(e.target.value)} placeholder="填写已采取的停用、召回、重新清洗灭菌、复查或设备维修措施；保存后仍保持隔离" />
      <PendingAttachmentPicker value={actionFiles} onChange={setActionFiles} kinds={['EXCEPTION_SCENE', 'EXCEPTION_REVIEW', 'CYCLE_PRINTOUT', 'OTHER']} label="异常处理 / 复查照片" />
      <Button size="sm" variant="secondary" loading={busy} disabled={!actionNote.trim()} onClick={() => void run(() => handleCycleException(cycle.id, actionNote, currentUser!.id, actionFiles), '处理措施已留痕，批次仍保持隔离')}>保存处理措施</Button>
    </section>}

    {canRelease && cycle.result === 'PASS' && !cycle.exceptionOpen && !cycle.quarantineReason && cycle.releaseStatus !== 'RELEASED' && <section className="disinfection-flow-section">
      <h3>复查并放行</h3>
      <Notice tone="blue">放行前请核对设备打印记录、物理 / 化学监测及关联监测结果。异常批次还须先完成处理和复查。</Notice>
      <textarea className="textarea" rows={2} value={releaseNote} onChange={(e) => setReleaseNote(e.target.value)} placeholder="放行依据、核对人或复查说明" />
      <PendingAttachmentPicker value={releaseFiles} onChange={setReleaseFiles} kinds={['RELEASE_EVIDENCE', 'CYCLE_PRINTOUT', 'PHYSICAL_CHEMICAL', 'OTHER']} label="放行核对凭证" />
      <Button size="sm" variant="primary" loading={busy} disabled={!releaseNote.trim()} onClick={() => void run(() => releaseCycle(cycle.id, releaseNote, currentUser!.id, releaseFiles), '批次已放行并记录审计')}>确认放行</Button>
    </section>}

    {cycle.releaseStatus !== 'QUARANTINED' && <section className="disinfection-flow-section">
      <h3>再次隔离</h3>
      <input className={inputClass} value={quarantineReason} onChange={(e) => setQuarantineReason(e.target.value)} placeholder="填写暂停放行或召回原因" />
      <PendingAttachmentPicker value={quarantineFiles} onChange={setQuarantineFiles} kinds={['EXCEPTION_SCENE', 'PACK_LABEL', 'OTHER']} label="隔离 / 召回凭证" />
      <Button size="sm" variant="danger" loading={busy} disabled={!quarantineReason.trim()} onClick={() => void run(() => quarantineCycle(cycle.id, quarantineReason, currentUser!.id, quarantineFiles), '批次已隔离并留痕')}>隔离 / 召回</Button>
    </section>}
  </Modal>;
}

export function monitoringResultBadge(result: DisinfectionMonitoring['result']) {
  return <Badge tone={monitoringTone(result)}>{result === 'PASS' ? '合格' : result === 'FAIL' ? '异常' : '待结果'}</Badge>;
}
