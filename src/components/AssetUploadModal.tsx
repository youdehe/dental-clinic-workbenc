import React, { useEffect, useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { FileText, UploadCloud } from 'lucide-react';
import { db } from '@/data/db';
import { ASSET_CATEGORY } from '@/domain/labels';
import type { AssetCategory, Encounter } from '@/domain/types';
import { importClinicalAsset } from '@/services/assetService';
import { formatBytes, formatDate, todayLocal } from '@/services/id';
import { useSession } from '@/services/session';
import { Button, Field, Modal, Notice, useToast } from '@/components/ui';
import { PatientSelect } from '@/components/PatientSelect';
import { DateTimePicker } from '@/components/DateTimePicker';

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
    for (let index = 0; index < files.length; index += 1) {
      const file = files[index];
      setUploadProgress(`正在导入 ${index + 1}/${files.length}：${file.name}`);
      try {
        await importClinicalAsset({ file, patientId, encounterId, category, title: files.length === 1 ? title : '', examinedAt, source, note }, currentUser!.id);
        success += 1;
      } catch (error) { errors.push(`${file.name}：${error instanceof Error ? error.message : '导入失败'}`); }
    }
    setUploading(false); setUploadProgress('');
    if (success) toast(`已归档 ${success} 个文件${errors.length ? `，${errors.length} 个未导入` : ''}`, errors.length ? 'info' : 'success');
    if (errors.length) toast(errors.join('；'), 'error');
    if (success && !errors.length) { setFiles([]); onClose(); }
  };

  return <>
    <input ref={fileInput} type="file" multiple aria-label="选择要导入的文件" className="native-file-input" onChange={(e) => setFiles(Array.from(e.target.files ?? []))} />
    <Modal open={open} onClose={() => !uploading && onClose()} title="导入影像与临床资料" width={700}
      description="支持图片、STL/PLY/OBJ、PDF、DICOM 与 ZIP 原件；单文件最大 2 GB。DICOM/ZIP 当前仅归档，不做诊断解析。"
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
            <div><strong>点击选择或拖入文件</strong><span>文件直接写入本机数据库，不会上传到外部服务器</span></div>
          </div>
          {files.length > 0 && <div className="selected-files">{files.map((file) => <div key={`${file.name}-${file.size}`}><FileText size={14} /><span>{file.name}</span><small>{formatBytes(file.size)}</small></div>)}</div>}
        </div>
        {uploadProgress && <div className="span-2"><Notice tone="blue">{uploadProgress}</Notice></div>}
      </div>
    </Modal>
  </>;
}
