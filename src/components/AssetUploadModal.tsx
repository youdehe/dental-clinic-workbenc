import React, { useEffect, useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { FolderOpen, FileText, UploadCloud } from 'lucide-react';
import { db } from '@/data/db';
import { ASSET_CATEGORY } from '@/domain/labels';
import type { AssetCategory, Encounter } from '@/domain/types';
import { importClinicalAsset } from '@/services/assetService';
import { formatBytes, formatDate, todayLocal } from '@/services/id';
import { useSession } from '@/services/session';
import { Button, Field, Modal, Notice, useToast } from '@/components/ui';
import { PatientSelect } from '@/components/PatientSelect';
import { DateTimePicker } from '@/components/DateTimePicker';
import { packageDicomFiles } from '@/services/scanArchiveService';

interface AssetUploadModalProps {
  open: boolean;
  onClose: () => void;
  presetPatientId?: string;
  presetEncounterId?: string;
}

export function AssetUploadModal({ open, onClose, presetPatientId, presetEncounterId }: AssetUploadModalProps) {
  const { currentUser } = useSession();
  const { toast } = useToast();
  const fileInput = useRef<HTMLInputElement>(null);
  const folderInput = useRef<HTMLInputElement>(null);
  const [category, setCategory] = useState<AssetCategory>('INTRAORAL_CAMERA');
  const [patientId, setPatientId] = useState<string | undefined>(presetPatientId);
  const [encounterId, setEncounterId] = useState<string | undefined>(presetEncounterId);
  const [examinedAt, setExaminedAt] = useState(todayLocal());
  const [title, setTitle] = useState('');
  const [source, setSource] = useState('');
  const [note, setNote] = useState('');
  const [files, setFiles] = useState<File[]>([]);
  const [uploading, setUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState('');

  const encounters = useLiveQuery<Encounter[]>(async () => (patientId ? db.encounters.where('patientId').equals(patientId).toArray() : []), [patientId]) ?? [];

  useEffect(() => {
    if (!open) return;
    setPatientId(presetPatientId);
    setEncounterId(presetEncounterId);
    setExaminedAt(todayLocal());
    setFiles([]); setTitle(''); setNote(''); setUploadProgress('');
    setUploading(false);
  }, [open, presetPatientId, presetEncounterId]);

  const submitUpload = async () => {
    if (!files.length) { toast('请先选择至少一个文件', 'error'); return; }
    setUploading(true);
    let success = 0;
    const errors: string[] = [];
    let importFiles = files;
    try {
      setUploadProgress('正在整理 DICOM 序列…');
      importFiles = await packageDicomFiles(files);
    } catch (error) {
      toast(error instanceof Error ? `DICOM 序列整理失败：${error.message}` : 'DICOM 序列整理失败', 'error');
      setUploading(false); setUploadProgress('');
      return;
    }
    for (let index = 0; index < importFiles.length; index += 1) {
      const file = importFiles[index];
      setUploadProgress(`正在导入 ${index + 1}/${importFiles.length}：${file.name}`);
      try {
        await importClinicalAsset({ file, patientId, encounterId, category, title: files.length === 1 && importFiles.length === 1 ? title : '', examinedAt, source, note }, currentUser!.id);
        success += 1;
      } catch (error) { errors.push(`${file.name}：${error instanceof Error ? error.message : '导入失败'}`); }
    }
    setUploading(false); setUploadProgress('');
    if (success) toast(`已归档 ${success} 个文件${errors.length ? `，${errors.length} 个未导入` : ''}`, errors.length ? 'info' : 'success');
    if (errors.length) toast(errors.join('；'), 'error');
    if (success && !errors.length) { setFiles([]); onClose(); }
  };

  return <>
    <input ref={fileInput} type="file" multiple accept={ASSET_CATEGORY[category].accept} aria-label="选择要导入的文件" className="native-file-input" onChange={(e) => { setFiles(Array.from(e.target.files ?? [])); e.target.value = ''; }} />
    <input ref={folderInput} type="file" multiple aria-label="选择 DICOM 序列文件夹" className="native-file-input" {...({ webkitdirectory: '', directory: '' } as Record<string, string>)} onChange={(e) => { setFiles(Array.from(e.target.files ?? [])); e.target.value = ''; }} />
    <Modal open={open} onClose={() => !uploading && onClose()} title="导入影像与临床资料" width={700}
      description="支持图片、标准 DICOM 序列、STL/PLY/OBJ/GLB/glTF、PDF 与 ZIP；单文件最大 2 GB。CBCT 可逐层查看，口扫可三维旋转；私有格式保留原件。"
      footer={<><Button disabled={uploading} onClick={onClose}>取消</Button><Button variant="primary" loading={uploading} onClick={submitUpload}>开始导入</Button></>}>
      <div className="form-grid">
        <Field label="所属患者" hint="未确定患者时可先进入待关联队列，之后人工核对">
          <PatientSelect value={patientId} onChange={(id) => { setPatientId(id); setEncounterId(undefined); }} allowEmpty />
        </Field>
        <Field label="资料分类" required><select className="select" value={category} onChange={(e) => setCategory(e.target.value as AssetCategory)}>{Object.entries(ASSET_CATEGORY).map(([key, item]) => <option key={key} value={key}>{item.label}</option>)}</select></Field>
        {patientId && <Field label="关联就诊"><select className="select" value={encounterId ?? ''} onChange={(e) => setEncounterId(e.target.value || undefined)}><option value="">仅关联患者</option>{encounters.map((e) => <option key={e.id} value={e.id}>{formatDate(e.scheduledAt, true)} · {e.status}</option>)}</select></Field>}
        <Field label="检查 / 拍摄日期" required><DateTimePicker trigger="input" className="input" value={examinedAt} onChange={(next) => setExaminedAt(next)} /></Field>
        <Field label="资料标题" className="span-2"><input className="input" value={title} onChange={(e) => setTitle(e.target.value)} placeholder={files.length > 1 ? '多文件导入时使用各文件名作为标题' : '如：16 牙根尖片 / 术前口内照'} disabled={files.length > 1} /></Field>
        <Field label="来源设备 / 软件"><input className="input" value={source} onChange={(e) => setSource(e.target.value)} placeholder="如 口扫仪 / 全景机 / 微信接收" /></Field>
        <Field label="备注"><input className="input" value={note} onChange={(e) => setNote(e.target.value)} /></Field>
        <div className="span-2">
          <div className="upload-dropzone" role="button" tabIndex={0} onClick={() => fileInput.current?.click()} onKeyDown={(e) => e.key === 'Enter' && fileInput.current?.click()}
            onDragOver={(e) => e.preventDefault()} onDrop={(e) => { e.preventDefault(); setFiles(Array.from(e.dataTransfer.files)); }}>
            <UploadCloud size={30} strokeWidth={1.4} />
            <div><strong>点击选择或拖入文件</strong><span>{category === 'CBCT' ? '多层 DICOM 可一次全选，导入时自动合并为一个序列资料' : category === 'SCAN' ? '可选择多个模型，或包含模型与关联材质的 ZIP' : '文件直接写入本机数据库，不会上传到外部服务器'}</span></div>
          </div>
          {category === 'CBCT' && <div className="dicom-folder-picker">
            <Button size="sm" icon={<FolderOpen size={13} />} onClick={() => folderInput.current?.click()}>选择 DICOM 序列文件夹</Button>
            <span>适用于设备导出的整个序列目录；请勿选择患者其他无关资料。</span>
          </div>}
          {files.length > 0 && <div className="selected-files">{files.map((file, index) => <div key={`${file.webkitRelativePath || file.name}-${file.size}-${index}`}><FileText size={14} /><span title={file.webkitRelativePath || file.name}>{file.webkitRelativePath || file.name}</span><small>{formatBytes(file.size)}</small><button type="button" aria-label={`移除 ${file.name}`} disabled={uploading} onClick={() => setFiles((previous) => previous.filter((_, i) => i !== index))}>×</button></div>)}</div>}
        </div>
        {uploadProgress && <div className="span-2"><Notice tone="blue">{uploadProgress}</Notice></div>}
      </div>
    </Modal>
  </>;
}
