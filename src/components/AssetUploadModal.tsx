import React, { useEffect, useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { FolderOpen, FileText, UploadCloud, Images } from 'lucide-react';
import { db } from '@/data/db';
import { ASSET_CATEGORY } from '@/domain/labels';
import type { AssetCategory, ClinicalAsset, Encounter } from '@/domain/types';
import { importClinicalAsset } from '@/services/assetService';
import { formatBytes, formatDate, todayLocal } from '@/services/id';
import { useSession } from '@/services/session';
import { Button, Field, Modal, Notice, useToast } from '@/components/ui';
import { PatientSelect } from '@/components/PatientSelect';
import { DateTimePicker } from '@/components/DateTimePicker';
import { detectDicomSelection, detectModelSelection, detectVendorScanSelection, packageDicomFiles, packageModelFiles, packageVendorScanFiles } from '@/services/scanArchiveService';
import { openWechatPicker, closeWechatPicker } from '@/services/wechatPickerBus';

const IMPORT_FILE_ACCEPT = 'image/*,.pdf,.dcm,.dicom,.ima,.stl,.ply,.obj,.glb,.gltf,.beb,.zip';

interface AssetUploadModalProps {
  open: boolean;
  onClose: () => void;
  presetPatientId?: string;
  presetEncounterId?: string;
  onImported?: (asset: ClinicalAsset) => void;
}

export function AssetUploadModal({ open, onClose, presetPatientId, presetEncounterId, onImported }: AssetUploadModalProps) {
  const { currentUser } = useSession();
  const { toast } = useToast();
  const fileInput = useRef<HTMLInputElement>(null);
  const folderInput = useRef<HTMLInputElement>(null);
  const detectionSequence = useRef(0);
  const categoryManuallyChanged = useRef(false);
  const [category, setCategory] = useState<AssetCategory>('INTRAORAL_CAMERA');
  const [patientId, setPatientId] = useState<string | undefined>(presetPatientId);
  const [encounterId, setEncounterId] = useState<string | undefined>(presetEncounterId);
  const [examinedAt, setExaminedAt] = useState(todayLocal());
  const [title, setTitle] = useState('');
  const [source, setSource] = useState('');
  const [note, setNote] = useState('');
  const [files, setFiles] = useState<File[]>([]);
  const [uploading, setUploading] = useState(false);
  const [detecting, setDetecting] = useState(false);
  const [uploadProgress, setUploadProgress] = useState('');
  // 复用全局微信选择器：同一个内嵌页面，登录一次后无需重复扫码。

  const encounters = useLiveQuery<Encounter[]>(async () => (patientId ? db.encounters.where('patientId').equals(patientId).toArray() : []), [patientId]) ?? [];

  useEffect(() => {
    if (!open) {
      detectionSequence.current += 1;
      return;
    }
    detectionSequence.current += 1;
    categoryManuallyChanged.current = false;
    setCategory('INTRAORAL_CAMERA');
    setPatientId(presetPatientId);
    setEncounterId(presetEncounterId);
    setExaminedAt(todayLocal());
    setFiles([]); setTitle(''); setNote(''); setUploadProgress('');
    setUploading(false); setDetecting(false);
  }, [open, presetPatientId, presetEncounterId]);

  const selectFiles = async (selected: File[]) => {
    const sequence = ++detectionSequence.current;
    setFiles(selected);
    setUploadProgress('');
    if (!categoryManuallyChanged.current) setCategory('INTRAORAL_CAMERA');
    if (!selected.length) { setDetecting(false); return; }
    setDetecting(true);
    try {
      const detection = await detectDicomSelection(selected);
      if (sequence !== detectionSequence.current) return;
      if (detection.isDicom && !categoryManuallyChanged.current) {
        setCategory('CBCT');
        setUploadProgress('已识别标准 DICOM / CT 数据，将使用内置阅片器打开。');
        return;
      }
      const model = await detectModelSelection(selected);
      if (sequence !== detectionSequence.current) return;
      if (model.isModel && !categoryManuallyChanged.current) {
        setCategory('SCAN');
        setUploadProgress(`已识别通用口扫模型（${model.modelCount} 个网格文件），导入后可直接旋转、缩放并切换上下颌视角。`);
        return;
      }
      const vendorScan = await detectVendorScanSelection(selected);
      if (sequence !== detectionSequence.current) return;
      if (vendorScan.isVendorScan && !categoryManuallyChanged.current) {
        setCategory('SCAN');
        setUploadProgress(`已识别口扫工程包（${vendorScan.segmentCount} 段私有网格），将完整归档并尝试按通用模型方式打开。`);
      }
    } catch {
      // 无法预读时仍允许导入；正式索引会给出标准 DICOM 识别结果。
    } finally {
      if (sequence === detectionSequence.current) setDetecting(false);
    }
  };

  const removeFile = (index: number) => {
    void selectFiles(files.filter((_, current) => current !== index));
  };

  const submitUpload = async () => {
    if (!files.length) { toast('请先选择至少一个文件', 'error'); return; }
    if (detecting) { toast('正在识别影像格式，请稍候', 'info'); return; }
    setUploading(true);
    let success = 0;
    const imported: ClinicalAsset[] = [];
    const errors: string[] = [];
    let importFiles = files;
    try {
      setUploadProgress('正在整理口扫工程包与 DICOM 序列…');
      const scanPackaged = await packageVendorScanFiles(files);
      const modelPackaged = await packageModelFiles(scanPackaged);
      importFiles = await packageDicomFiles(modelPackaged);
    } catch (error) {
      toast(error instanceof Error ? `影像归档整理失败：${error.message}` : '影像归档整理失败', 'error');
      setUploading(false); setUploadProgress('');
      return;
    }
    for (let index = 0; index < importFiles.length; index += 1) {
      const file = importFiles[index];
      setUploadProgress(`正在导入 ${index + 1}/${importFiles.length}：${file.name}`);
      try {
        const asset = await importClinicalAsset({ file, patientId, encounterId, category, title: files.length === 1 && importFiles.length === 1 ? title : '', examinedAt, source, note }, currentUser!.id);
        imported.push(asset);
        success += 1;
      } catch (error) { errors.push(`${file.name}：${error instanceof Error ? error.message : '导入失败'}`); }
    }
    setUploading(false); setUploadProgress('');
    if (success) toast(`已归档 ${success} 个文件${errors.length ? `，${errors.length} 个未导入` : ''}`, errors.length ? 'info' : 'success');
    if (errors.length) toast(errors.join('；'), 'error');
    if (success && !errors.length) {
      setFiles([]);
      onClose();
      if (imported.length === 1 && importFiles.length === 1) onImported?.(imported[0]);
    }
  };

  return <>
    <input ref={fileInput} type="file" multiple accept={IMPORT_FILE_ACCEPT} aria-label="选择要导入的文件" className="native-file-input" onChange={(e) => { void selectFiles(Array.from(e.target.files ?? [])); e.target.value = ''; }} />
    <input ref={folderInput} type="file" multiple aria-label="选择 DICOM 序列文件夹" className="native-file-input" {...({ webkitdirectory: '', directory: '' } as Record<string, string>)} onChange={(e) => { void selectFiles(Array.from(e.target.files ?? [])); e.target.value = ''; }} />
    <Modal open={open} onClose={() => !uploading && onClose()} title="导入影像与临床资料" width={700}
      description="支持图片、标准 DICOM 序列、STL/PLY/OBJ/GLB/glTF、PDF、ZIP 与口扫工程包；单文件最大 2 GB。上传后自动识别格式：CBCT 可逐层查看，通用口扫模型可旋转、缩放、切换上下颌与咬合视角。"
      footer={<><Button disabled={uploading} onClick={onClose}>取消</Button><Button variant="primary" loading={uploading} disabled={detecting} onClick={submitUpload}>{detecting ? '正在识别格式…' : '开始导入'}</Button></>}>
      <div className="form-grid">
        <Field label="所属患者" hint="未确定患者时可先进入待关联队列，之后人工核对">
          <PatientSelect value={patientId} onChange={(id) => { setPatientId(id); setEncounterId(undefined); }} allowEmpty />
        </Field>
        <Field label="资料分类" required><select className="select" value={category} onChange={(e) => { categoryManuallyChanged.current = true; setCategory(e.target.value as AssetCategory); }}>{Object.entries(ASSET_CATEGORY).map(([key, item]) => <option key={key} value={key}>{item.label}</option>)}</select></Field>
        {patientId && <Field label="关联就诊"><select className="select" value={encounterId ?? ''} onChange={(e) => setEncounterId(e.target.value || undefined)}><option value="">仅关联患者</option>{encounters.map((e) => <option key={e.id} value={e.id}>{formatDate(e.scheduledAt, true)} · {e.status}</option>)}</select></Field>}
        <Field label="检查 / 拍摄日期" required><DateTimePicker trigger="input" className="input" value={examinedAt} onChange={(next) => setExaminedAt(next)} /></Field>
        <Field label="资料标题" className="span-2"><input className="input" value={title} onChange={(e) => setTitle(e.target.value)} placeholder={files.length > 1 ? '多文件导入时使用各文件名作为标题' : '如：16 牙根尖片 / 术前口内照'} disabled={files.length > 1} /></Field>
        <Field label="来源设备 / 软件"><input className="input" value={source} onChange={(e) => setSource(e.target.value)} placeholder="如 口扫仪 / 全景机 / 微信接收" /></Field>
        <Field label="备注"><input className="input" value={note} onChange={(e) => setNote(e.target.value)} /></Field>
        <div className="span-2">
          <div className="upload-dropzone" role="button" tabIndex={0} onClick={() => fileInput.current?.click()} onKeyDown={(e) => e.key === 'Enter' && fileInput.current?.click()}
            onDragOver={(e) => e.preventDefault()} onDrop={(e) => { e.preventDefault(); void selectFiles(Array.from(e.dataTransfer.files)); }}>
            <UploadCloud size={30} strokeWidth={1.4} />
            <div><strong>点击选择或拖入文件</strong><span>{category === 'CBCT' ? '已按 DICOM / CBCT 识别；多层数据导入后可直接逐层阅片' : category === 'SCAN' ? '已按口扫资料处理；将自动查找 ZIP 内的 STL/PLY/OBJ/GLB 模型并合并展示' : 'CBCT 与口扫压缩包均会自动识别；无需选择设备品牌或专用模板'}</span></div>
          </div>
          <div className="dicom-folder-picker">
            <Button size="sm" icon={<FolderOpen size={13} />} onClick={() => folderInput.current?.click()}>选择 DICOM 序列 / 口扫工程文件夹</Button>
            <Button size="sm" variant="ghost" icon={<Images size={13} />} onClick={() => openWechatPicker(async (picked) => {
              // 先加入待导入列表，点“开始导入”并成功归档后才移走微信原文件。
              await selectFiles([...files, ...picked]);
              closeWechatPicker();
            })}>微信选图</Button>
            <span>适用于设备导出的整个序列或口扫工程目录，选择后自动识别并合并归档；微信图片导入成功后原文件会移入回收站。</span>
          </div>
          {files.length > 0 && <div className="selected-files">{files.slice(0, 100).map((file, index) => <div key={`${file.webkitRelativePath || file.name}-${file.size}-${index}`}><FileText size={14} /><span title={file.webkitRelativePath || file.name}>{file.webkitRelativePath || file.name}</span><small>{formatBytes(file.size)}</small><button type="button" aria-label={`移除 ${file.name}`} disabled={uploading} onClick={() => removeFile(index)}>×</button></div>)}{files.length > 100 && <small>另有 {files.length - 100} 个文件，将作为同一个 DICOM 序列整理。</small>}</div>}
        </div>
        {uploadProgress && <div className="span-2"><Notice tone="blue">{uploadProgress}</Notice></div>}
      </div>
    </Modal>
  </>;
}
