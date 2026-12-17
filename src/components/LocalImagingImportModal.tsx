import { useEffect, useMemo, useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  AlertTriangle, CheckCircle2, FileImage, FolderOpen, FolderSearch, UserPlus, UsersRound,
} from 'lucide-react';
import { db } from '@/data/db';
import type { AssetCategory, Patient } from '@/domain/types';
import { ASSET_CATEGORY } from '@/domain/labels';
import { useSession } from '@/services/session';
import { formatBytes, formatDate } from '@/services/id';
import {
  confirmLocalImagingImport, getRelativePath, inspectLocalImagingFiles,
  type EncounterLinkMode, type LocalImageCandidate, type LocalImportResult,
  type LocalImagingProvider, type PatientLinkMode,
} from '@/services/localImagingImportService';
import { Badge, Button, Field, Modal, Notice, useToast } from '@/components/ui';
import { DateTimePicker } from '@/components/DateTimePicker';
import { PatientSelect } from '@/components/PatientSelect';
import { WechatPickButton } from '@/components/WechatPickButton';

export function LocalImagingImportModal({ open, provider, onClose, onDone }: {
  open: boolean;
  provider: LocalImagingProvider;
  onClose: () => void;
  onDone?: (result: LocalImportResult) => void;
}) {
  const { currentUser, users } = useSession();
  const { toast } = useToast();
  const fileRef = useRef<HTMLInputElement>(null);
  const folderRef = useRef<HTMLInputElement>(null);
  const patients = useLiveQuery(() => db.patients.toArray(), [], []) ?? [];
  const dentists = users.filter((user) => ['DENTIST', 'ADMIN'].includes(user.role) && user.active);
  const providerName = provider === 'FUSSEN' ? '飞森牙片宝' : '其他影像设备';
  const [rows, setRows] = useState<LocalImageCandidate[]>([]);
  const [scanning, setScanning] = useState(false);
  const [importing, setImporting] = useState(false);
  const [autoCreatePatients, setAutoCreatePatients] = useState(false);
  const [encounterMode, setEncounterMode] = useState<EncounterLinkMode>('MATCH_EXISTING');
  const [dentistId, setDentistId] = useState('');
  const [scheduledAt, setScheduledAt] = useState('');
  const [visitType, setVisitType] = useState<'NEW' | 'FOLLOW_UP' | 'EMERGENCY' | 'HYGIENE'>('FOLLOW_UP');
  const [result, setResult] = useState<LocalImportResult>();

  useEffect(() => {
    if (!open) return;
    setRows([]); setResult(undefined); setScanning(false); setImporting(false);
    setAutoCreatePatients(false); setEncounterMode('MATCH_EXISTING');
    setDentistId(dentists[0]?.id ?? '');
    const next = new Date(Date.now() + 30 * 60_000);
    next.setSeconds(0, 0);
    const pad = (value: number) => String(value).padStart(2, '0');
    setScheduledAt(`${next.getFullYear()}-${pad(next.getMonth() + 1)}-${pad(next.getDate())}T${pad(next.getHours())}:${pad(next.getMinutes())}`);
    // 仅在打开时初始化，避免患者实时查询或医生列表变化重置表单。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, provider]);

  useEffect(() => {
    if (!autoCreatePatients) return;
    setRows((current) => current.map((row) => row.include && row.mode === 'UNLINKED' && row.recognizedName?.trim()
      ? { ...row, mode: 'NEW', newName: row.recognizedName.trim() }
      : row));
  }, [autoCreatePatients]);

  const selectedCount = rows.filter((row) => row.include).length;
  const needsAttention = rows.filter((row) => row.include && (row.mode === 'NEW' || !row.patientId || row.issue || row.matchedPatientIds.length > 1)).length;
  const patientMap = useMemo(() => new Map(patients.map((patient) => [patient.id, patient])), [patients]);

  const addFiles = async (files: File[]) => {
    if (!files.length) return;
    setScanning(true);
    setResult(undefined);
    try {
      const inspected = await inspectLocalImagingFiles(files, patients);
      const prepared = autoCreatePatients ? inspected.map((row) => row.mode === 'UNLINKED' && row.recognizedName?.trim()
        ? { ...row, mode: 'NEW' as const, newName: row.recognizedName.trim() }
        : row) : inspected;
      setRows((current) => {
        const known = new Set(current.map((row) => `${row.file.name}:${row.file.size}:${row.file.lastModified}`));
        return [...current, ...prepared.filter((row) => !known.has(`${row.file.name}:${row.file.size}:${row.file.lastModified}`))];
      });
      toast(`已识别 ${inspected.length} 个文件，请核对患者关联后再导入`, 'info');
    } catch (error) {
      toast(error instanceof Error ? error.message : '识别本地影像失败', 'error');
    } finally { setScanning(false); }
  };

  const updateRow = (id: string, patch: Partial<LocalImageCandidate>) => {
    setRows((current) => current.map((row) => row.id === id ? { ...row, ...patch } : row));
  };

  const chooseMode = (row: LocalImageCandidate, mode: PatientLinkMode) => {
    updateRow(row.id, {
      mode,
      patientId: mode === 'EXISTING' && row.matchedPatientIds.length === 1 ? row.matchedPatientIds[0] : undefined,
      issue: undefined,
    });
  };

  const submit = async () => {
    if (!currentUser) return;
    if (!selectedCount) { toast('请至少选择一个可导入文件', 'error'); return; }
    if (rows.some((row) => row.include && row.mode === 'EXISTING' && !row.patientId)) {
      toast('仍有文件未选择具体患者，请处理标红行或改为暂不关联', 'error');
      return;
    }
    if (rows.some((row) => row.include && row.mode === 'NEW' && !autoCreatePatients)) {
      toast('有行选择了新建患者，请勾选“未匹配姓名自动建档”，或改为关联现有 / 暂不关联', 'error');
      return;
    }
    if (encounterMode === 'CREATE' && !dentistId) { toast('新建就诊单前请选择接诊医生', 'error'); return; }
    setImporting(true);
    try {
      const response = await confirmLocalImagingImport(rows, {
        providerName, autoCreatePatients, encounterMode, dentistId, scheduledAt, visitType,
      }, currentUser.id);
      setResult(response);
      if (response.imported) {
        toast(`导入完成：${response.imported} 个文件${response.skipped ? `，重复跳过 ${response.skipped}` : ''}${response.failed ? `，失败 ${response.failed}` : ''}`, response.failed ? 'error' : 'success');
        onDone?.(response);
      } else {
        toast('没有文件被导入，请查看失败原因', 'error');
      }
    } catch (error) {
      toast(error instanceof Error ? error.message : '导入失败', 'error');
    } finally { setImporting(false); }
  };

  return <Modal open={open} onClose={() => !importing && onClose()} width={1120}
    title={`${providerName} · 本地影像接入`}
    description="选择设备导出的文件或整个患者影像目录。先识别和核对，再写入患者影像档案；不会直接连接或读取设备私有数据库。"
    footer={result
      ? <><Button onClick={onClose}>关闭</Button><Button variant="primary" onClick={() => { setResult(undefined); setRows([]); }}>继续导入</Button></>
      : <><Button onClick={onClose} disabled={importing}>取消</Button><Button variant="primary" loading={importing || scanning} disabled={!rows.length || !selectedCount} onClick={() => void submit()}>确认导入 {selectedCount ? `(${selectedCount})` : ''}</Button></>}
  >
    <input ref={fileRef} type="file" multiple accept=".jpg,.jpeg,.png,.bmp,.gif,.webp,.tif,.tiff,.dcm,.dicom" className="native-file-input" onChange={(e) => { void addFiles(Array.from(e.target.files ?? [])); e.target.value = ''; }} />
    <input ref={folderRef} type="file" multiple className="native-file-input" {...({ webkitdirectory: '', directory: '' } as Record<string, string>)} onChange={(e) => { void addFiles(Array.from(e.target.files ?? [])); e.target.value = ''; }} />

    <Notice tone="blue">支持 DICOM、JPG、BMP、PNG、TIFF 等导出文件，可读取标准 DICOM 患者标签及目录 / 文件名中的姓名。唯一同名才会自动选中；重名、编号冲突或信息不一致必须人工确认。</Notice>

    <div className="local-imaging-actions">
      <Button icon={<FolderOpen size={15} />} loading={scanning} onClick={() => fileRef.current?.click()}>选择影像文件</Button>
      <Button icon={<FolderSearch size={15} />} disabled={scanning} onClick={() => folderRef.current?.click()}>选择整个导出目录</Button>
      <WechatPickButton size="md" variant="primary" disabled={scanning} title="从微信文件传输助手选择影像照片并识别归档" onPick={addFiles} />
      <span>文件只在本机浏览器中解析和保存，不上传到第三方。</span>
    </div>

    {!result && <>
      <div className="local-imaging-options">
        <label><input type="checkbox" checked={autoCreatePatients} onChange={(e) => setAutoCreatePatients(e.target.checked)} /><span><strong>未匹配姓名自动建档</strong><small>默认关闭；开启后仅建姓名、编号和来源，仍需前台补全资料。</small></span></label>
        <Field label="就诊 / 建单方式">
          <select className="select" value={encounterMode} onChange={(e) => setEncounterMode(e.target.value as EncounterLinkMode)}>
            <option value="NONE">不关联就诊单</option>
            <option value="MATCH_EXISTING">仅关联当日唯一就诊（推荐）</option>
            <option value="CREATE">为本次导入患者新建就诊单</option>
          </select>
        </Field>
        {encounterMode === 'CREATE' && <>
          <Field label="接诊医生" required><select className="select" value={dentistId} onChange={(e) => setDentistId(e.target.value)}><option value="">请选择</option>{dentists.map((user) => <option key={user.id} value={user.id}>{user.name}</option>)}</select></Field>
          <Field label="预约 / 就诊时间" required><DateTimePicker trigger="input" showTime value={scheduledAt} onChange={setScheduledAt} /></Field>
          <Field label="就诊类型"><select className="select" value={visitType} onChange={(e) => setVisitType(e.target.value as typeof visitType)}><option value="FOLLOW_UP">复诊</option><option value="NEW">初诊</option><option value="EMERGENCY">急诊</option><option value="HYGIENE">牙周复查</option></select></Field>
        </>}
      </div>
      {encounterMode === 'CREATE' && <Notice tone="orange">新建单状态为“已预约”，不会自动挂号、到院、完成病历、处置或收费。同一患者在本批多个文件只建一张单。</Notice>}

      {!!rows.length && <div className="local-imaging-review-head">
        <div><strong>识别预览</strong><span>共 {rows.length} 个文件，已选 {selectedCount} 个{needsAttention ? `，${needsAttention} 行需核对` : ''}</span></div>
        <Button size="sm" variant="ghost" onClick={() => setRows([])}>清空列表</Button>
      </div>}

      <div className="local-imaging-table-wrap">
        <table className="data-table local-imaging-table">
          <thead><tr><th>导入</th><th>文件 / 路径</th><th>识别信息</th><th>患者关联</th><th>资料日期</th><th>分类</th></tr></thead>
          <tbody>{rows.map((row) => {
            const selectedPatient = row.patientId ? patientMap.get(row.patientId) : undefined;
            return <tr key={row.id} className={!row.include ? 'excluded' : row.issue ? 'needs-attention' : ''}>
              <td><input type="checkbox" aria-label={`导入 ${row.file.name}`} checked={row.include} onChange={(e) => updateRow(row.id, { include: e.target.checked })} /></td>
              <td><div className="local-imaging-file"><FileImage size={16} /><span><strong title={row.file.name}>{row.file.name}</strong><small title={row.relativePath}>{getRelativePath(row.file)}</small><em>{formatBytes(row.file.size)}</em></span></div></td>
              <td>
                <strong>{row.recognizedName || '未识别姓名'}</strong>
                {row.recognizedCode && <div className="cell-secondary">编号：{row.recognizedCode}</div>}
                <div className="cell-secondary">{row.recognition === 'DICOM' ? 'DICOM 元数据' : row.recognition === 'PATH' ? '目录匹配' : row.recognition === 'FILENAME' ? '文件名识别' : '无患者信息'}</div>
                {row.issue && <div className="local-imaging-warning"><AlertTriangle size={12} />{row.issue}</div>}
              </td>
              <td className="local-imaging-patient-cell">
                <select className="select" value={row.mode} onChange={(e) => chooseMode(row, e.target.value as PatientLinkMode)} aria-label={`${row.file.name} 关联方式`}>
                  <option value="EXISTING">关联现有患者</option>
                  <option value="NEW">新建患者</option>
                  <option value="UNLINKED">暂不关联</option>
                </select>
                {row.mode === 'EXISTING' && (row.matchedPatientIds.length > 1 ? <select className="select" value={row.patientId ?? ''} onChange={(e) => updateRow(row.id, { patientId: e.target.value || undefined, issue: undefined })} aria-label={`${row.file.name} 选择重名患者`}><option value="">请选择具体患者</option>{row.matchedPatientIds.map((id) => { const candidate = patientMap.get(id); return <option key={id} value={id}>{candidate?.name} · {candidate?.chartNo} · {candidate?.phone || '无手机号'}</option>; })}</select> : <PatientSelect value={row.patientId} onChange={(patientId) => updateRow(row.id, { patientId, issue: undefined })} allowEmpty placeholder="选择患者" listOnEmpty={false} />)}
                {row.mode === 'NEW' && <input className="input" value={row.newName} onChange={(e) => updateRow(row.id, { newName: e.target.value })} placeholder="新患者姓名" aria-label={`${row.file.name} 新患者姓名`} />}
                {row.mode === 'EXISTING' && selectedPatient && <span className="local-imaging-match"><CheckCircle2 size={12} />{selectedPatient.name} · {selectedPatient.chartNo}</span>}
                {row.mode === 'NEW' && !autoCreatePatients && <small className="text-red">需勾选上方“未匹配姓名自动建档”，否则该行会失败</small>}
              </td>
              <td><DateTimePicker trigger="input" value={row.examinedAt.slice(0, 10)} onChange={(examinedAt) => updateRow(row.id, { examinedAt })} /></td>
              <td><select className="select" value={row.category} onChange={(e) => updateRow(row.id, { category: e.target.value as AssetCategory })}>{(['PERIAPICAL', 'PANORAMIC', 'CEPHALOGRAM', 'CBCT', 'INTRAORAL_CAMERA', 'SCAN', 'OTHER'] as AssetCategory[]).map((key) => <option key={key} value={key}>{ASSET_CATEGORY[key].label}</option>)}</select></td>
            </tr>;
          })}</tbody>
        </table>
      </div>
    </>}

    {result && <div className="local-imaging-result">
      <div className="local-imaging-result-icon"><CheckCircle2 size={30} /></div>
      <h3>本地影像导入完成</h3>
      <div className="metric-grid four">
        <div className="metric"><div className="metric-label">成功归档</div><div className="metric-value">{result.imported}</div></div>
        <div className="metric"><div className="metric-label">重复跳过</div><div className="metric-value">{result.skipped}</div></div>
        <div className="metric"><div className="metric-label">失败</div><div className="metric-value text-red">{result.failed}</div></div>
        <div className="metric"><div className="metric-label">新建患者 / 就诊单</div><div className="metric-value">{result.patientsCreated} / {result.encountersCreated}</div></div>
      </div>
      {!!result.errors.length && <div className="local-imaging-errors">{result.errors.map((error) => <p key={error}>{error}</p>)}</div>}
      <p className="cell-secondary">可前往患者影像管理或待关联资料核对原件。导入不会自动生成诊断、病历或收费。</p>
    </div>}
  </Modal>;
}
