import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Camera, Download, Eye, FileText, Paperclip, Pencil, Plus, Trash2 } from 'lucide-react';
import {
  DISINFECTION_ATTACHMENT_LABELS,
  type DisinfectionAttachment,
  type DisinfectionAttachmentKind,
} from '@/domain/disinfection';
import { createId, formatBytes, formatDate } from '@/services/id';
import {
  downloadDisinfectionAttachment, getDisinfectionAttachmentUrl,
  MAX_DISINFECTION_ATTACHMENT_BYTES, updateDisinfectionAttachmentMetadata,
  type DisinfectionAttachmentOwnerType, type PendingDisinfectionAttachment,
} from '@/services/disinfectionAttachmentService';
import { useSession } from '@/services/session';
import { Button, Field, Modal, useToast } from '@/components/ui';
import { DateTimePicker } from '@/components/DateTimePicker';
import { WechatPickButton } from '@/components/WechatPickButton';

const IMAGE_ACCEPT = 'image/jpeg,image/png,image/webp,image/gif,.pdf,.txt,.csv,.json';
const ALL_KINDS = Object.keys(DISINFECTION_ATTACHMENT_LABELS) as DisinfectionAttachmentKind[];

export interface AttachmentOwner {
  type: DisinfectionAttachmentOwnerType;
  id: string;
}

function attachmentKinds(kinds: DisinfectionAttachmentKind[] | undefined, current?: DisinfectionAttachmentKind): DisinfectionAttachmentKind[] {
  const list = kinds?.length ? kinds : ALL_KINDS;
  return current && !list.includes(current) ? [current, ...list] : list;
}

export function PendingAttachmentPicker({ value, onChange, kinds = ['CYCLE_PRINTOUT', 'PHYSICAL_CHEMICAL', 'EXCEPTION_SCENE', 'EXCEPTION_REVIEW', 'RELEASE_EVIDENCE', 'OTHER'], label = '照片 / 原始凭证' }: {
  value: PendingDisinfectionAttachment[];
  onChange: (files: PendingDisinfectionAttachment[]) => void;
  kinds?: DisinfectionAttachmentKind[];
  label?: string;
}) {
  const { toast } = useToast();
  const galleryRef = useRef<HTMLInputElement>(null);
  const cameraRef = useRef<HTMLInputElement>(null);
  const [kind, setKind] = useState<DisinfectionAttachmentKind>(kinds[0]);
  useEffect(() => { if (!kinds.includes(kind)) setKind(kinds[0]); }, [kinds, kind]);

  const updateItem = (localId: string, patch: Partial<PendingDisinfectionAttachment>) => {
    onChange(value.map((item) => item.localId === localId ? { ...item, ...patch } : item));
  };

  const addFiles = (files: FileList | File[] | null) => {
    if (!files?.length) return;
    const accepted: PendingDisinfectionAttachment[] = [];
    for (const file of Array.from(files)) {
      if (file.size === 0) { toast(`${file.name} 是空文件`, 'error'); continue; }
      if (file.size > MAX_DISINFECTION_ATTACHMENT_BYTES) { toast(`${file.name} 超过 20 MB`, 'error'); continue; }
      if (value.some((item) => item.file.name === file.name && item.file.size === file.size && item.file.lastModified === file.lastModified)) continue;
      accepted.push({ file, kind, localId: createId('pending-file'), caption: '', capturedAt: '' });
    }
    if (accepted.length) onChange([...value, ...accepted]);
    if (galleryRef.current) galleryRef.current.value = '';
    if (cameraRef.current) cameraRef.current.value = '';
  };

  return <Field label={label} hint="每张照片可分别填写说明和拍摄 / 记录时间；单文件不超过 20 MB，原件随本机备份保存。" className="span-2 disinfection-attachment-field">
    <div className="disinfection-attachment-picker">
      <select className="select" value={kind} onChange={(event) => setKind(event.target.value as DisinfectionAttachmentKind)} aria-label="新照片默认凭证类型">
        {kinds.map((item) => <option key={item} value={item}>{DISINFECTION_ATTACHMENT_LABELS[item]}</option>)}
      </select>
      <Button size="sm" type="button" icon={<Camera size={14} />} onClick={() => cameraRef.current?.click()}>拍照</Button>
      <Button size="sm" type="button" variant="secondary" icon={<Paperclip size={14} />} onClick={() => galleryRef.current?.click()}>选择文件</Button>
      <WechatPickButton onPick={(picked) => addFiles(picked)} />
      <input ref={cameraRef} type="file" accept="image/*" capture="environment" className="native-file-input" aria-label="拍摄消毒凭证" onChange={(event) => addFiles(event.target.files)} />
      <input ref={galleryRef} type="file" multiple accept={IMAGE_ACCEPT} className="native-file-input" aria-label="选择消毒凭证文件" onChange={(event) => addFiles(event.target.files)} />
    </div>
    {!!value.length && <div className="disinfection-pending-files">
      {value.map((item) => {
        const localId = item.localId!;
        return <div className="disinfection-pending-file-editor" key={localId}>
          <div className="disinfection-pending-file-head">
            {item.file.type.startsWith('image/') ? <Eye size={14} /> : <FileText size={14} />}
            <span title={item.file.name}>{item.file.name}</span>
            <small>{formatBytes(item.file.size)}</small>
            <button type="button" aria-label={`移除 ${item.file.name}`} onClick={() => onChange(value.filter((file) => file.localId !== localId))}><Trash2 size={14} /></button>
          </div>
          <div className="disinfection-pending-file-meta">
            <label><span>凭证类型</span><select className="select" value={item.kind} onChange={(event) => updateItem(localId, { kind: event.target.value as DisinfectionAttachmentKind })}>{attachmentKinds(kinds, item.kind).map((kindOption) => <option key={kindOption} value={kindOption}>{DISINFECTION_ATTACHMENT_LABELS[kindOption]}</option>)}</select></label>
            <label><span>拍摄 / 记录时间</span><DateTimePicker trigger="input" showTime value={item.capturedAt ?? ''} onChange={(capturedAt) => updateItem(localId, { capturedAt })} placeholder="可不填" /></label>
          </div>
          <label className="disinfection-caption-input">
            <span>照片说明 / 备注</span>
            <textarea className="textarea" rows={2} maxLength={500} value={item.caption ?? ''} onChange={(event) => updateItem(localId, { caption: event.target.value })} placeholder="填写本张照片的锅次、试纸位置、指示卡情况、异常现象或核对结论…" />
            <small>{item.caption?.length ?? 0}/500</small>
          </label>
        </div>;
      })}
    </div>}
  </Field>;
}

export function AttachmentList({ attachments, users, emptyText = '尚未上传照片或凭证', owner, kinds, onMetadataSaved }: {
  attachments?: DisinfectionAttachment[];
  users?: Array<{ id: string; name: string }>;
  emptyText?: string;
  /** 传入后允许修改已保存照片的说明、类型和拍摄时间。 */
  owner?: AttachmentOwner;
  kinds?: DisinfectionAttachmentKind[];
  onMetadataSaved?: (attachment: DisinfectionAttachment) => void;
}) {
  const [items, setItems] = useState(attachments ?? []);
  const [previewId, setPreviewId] = useState<string>();
  const [editing, setEditing] = useState<{ attachment: DisinfectionAttachment; fromPreview: boolean }>();
  useEffect(() => { setItems(attachments ?? []); }, [attachments]);
  const preview = items.find((item) => item.id === previewId);

  const saved = (updated: DisinfectionAttachment, fromPreview: boolean) => {
    setItems((current) => current.map((item) => item.id === updated.id ? updated : item));
    onMetadataSaved?.(updated);
    setEditing(undefined);
    if (fromPreview) setPreviewId(updated.id);
  };

  if (!items.length) return <div className="disinfection-attachment-empty"><Paperclip size={15} />{emptyText}</div>;
  return <div className="disinfection-attachment-list">
    {items.map((item) => <AttachmentCard
      key={item.id}
      attachment={item}
      uploader={users?.find((user) => user.id === item.uploadedById)?.name}
      onPreview={() => setPreviewId(item.id)}
      onEdit={owner ? () => { setPreviewId(undefined); setEditing({ attachment: item, fromPreview: false }); } : undefined}
    />)}
    {preview && createPortal(<AttachmentPreview
      attachment={preview}
      uploader={users?.find((user) => user.id === preview.uploadedById)?.name}
      onClose={() => setPreviewId(undefined)}
      onEdit={owner ? () => setEditing({ attachment: preview, fromPreview: true }) : undefined}
    />, document.body)}
    {editing && owner && createPortal(<AttachmentMetadataModal
      attachment={editing.attachment}
      owner={owner}
      kinds={kinds}
      onClose={() => { const shouldPreview = editing.fromPreview; const original = editing.attachment; setEditing(undefined); if (shouldPreview) setPreviewId(original.id); }}
      onSaved={(updated) => saved(updated, editing.fromPreview)}
    />, document.body)}
  </div>;
}

function AttachmentCard({ attachment, uploader, onPreview, onEdit }: { attachment: DisinfectionAttachment; uploader?: string; onPreview: () => void; onEdit?: () => void }) {
  const [url, setUrl] = useState('');
  const [missing, setMissing] = useState(false);
  const { toast } = useToast();
  useEffect(() => {
    let objectUrl = '';
    let active = true;
    if (attachment.mimeType.startsWith('image/')) {
      getDisinfectionAttachmentUrl(attachment).then((next) => {
        if (active) { objectUrl = next; setUrl(next); }
        else URL.revokeObjectURL(next);
      }).catch(() => { if (active) setMissing(true); });
    }
    return () => { active = false; if (objectUrl) URL.revokeObjectURL(objectUrl); };
  }, [attachment.blobId, attachment.mimeType]);

  return <div className="disinfection-attachment-card">
    <button type="button" className="disinfection-attachment-thumb" onClick={onPreview} title={`预览 ${attachment.fileName}`}>
      {url ? <img src={url} alt={attachment.caption || attachment.fileName} /> : missing ? <FileText size={22} /> : attachment.mimeType.startsWith('image/') ? <Eye size={20} /> : <FileText size={22} />}
    </button>
    <div className="disinfection-attachment-meta">
      <strong title={attachment.fileName}>{attachment.fileName}</strong>
      <span>{DISINFECTION_ATTACHMENT_LABELS[attachment.kind]} · {formatBytes(attachment.size)}</span>
      {attachment.caption ? <p className="disinfection-attachment-caption" title={attachment.caption}>{attachment.caption}</p> : <small className="disinfection-attachment-no-caption">未填写照片说明</small>}
      <small>{attachment.capturedAt ? `拍摄 / 记录 ${formatDate(attachment.capturedAt, true)} · ` : ''}{uploader ? `${uploader} · ` : ''}上传 {formatDate(attachment.uploadedAt, true)}</small>
    </div>
    <div className="disinfection-attachment-actions">
      <button type="button" aria-label="预览凭证" onClick={onPreview}><Eye size={14} /></button>
      {onEdit && <button type="button" aria-label="编辑照片说明" title="编辑类型、说明和拍摄时间" onClick={onEdit}><Pencil size={14} /></button>}
      <button type="button" aria-label="下载凭证" onClick={() => void downloadDisinfectionAttachment(attachment).catch((error) => toast(error.message, 'error'))}><Download size={14} /></button>
    </div>
  </div>;
}

function AttachmentPreview({ attachment, uploader, onClose, onEdit }: { attachment: DisinfectionAttachment; uploader?: string; onClose: () => void; onEdit?: () => void }) {
  const [url, setUrl] = useState('');
  const [error, setError] = useState('');
  const { toast } = useToast();
  useEffect(() => {
    let objectUrl = '';
    getDisinfectionAttachmentUrl(attachment).then((next) => { objectUrl = next; setUrl(next); }).catch((reason) => setError(reason instanceof Error ? reason.message : '无法读取凭证'));
    return () => { if (objectUrl) URL.revokeObjectURL(objectUrl); };
  }, [attachment]);
  return <Modal open onClose={onClose} title={attachment.fileName} width={900}
    footer={<>{onEdit && <Button icon={<Pencil size={14} />} onClick={onEdit}>编辑说明</Button>}<Button icon={<Download size={14} />} onClick={() => void downloadDisinfectionAttachment(attachment).catch((reason) => toast(reason.message, 'error'))}>下载原件</Button><Button variant="primary" onClick={onClose}>关闭</Button></>}>
    <div className="disinfection-attachment-preview">
      <div className="disinfection-attachment-preview-meta">{DISINFECTION_ATTACHMENT_LABELS[attachment.kind]} · {formatBytes(attachment.size)} · {uploader ? `${uploader} · ` : ''}上传于 {formatDate(attachment.uploadedAt, true)}</div>
      <div className="disinfection-attachment-preview-caption">
        <strong>照片说明 / 备注</strong>
        <p>{attachment.caption || '未填写说明，可点击“编辑说明”补充。'}</p>
        {attachment.capturedAt && <small>拍摄 / 记录时间：{formatDate(attachment.capturedAt, true)}</small>}
      </div>
      {error && <div className="text-red">{error}</div>}
      {!error && url && attachment.mimeType.startsWith('image/') && <img src={url} alt={attachment.caption || attachment.fileName} />}
      {!error && url && attachment.mimeType === 'application/pdf' && <iframe src={url} title={attachment.fileName} />}
      {!error && url && !attachment.mimeType.startsWith('image/') && attachment.mimeType !== 'application/pdf' && <TextPreview url={url} fileName={attachment.fileName} />}
      {!error && !url && <div className="disinfection-attachment-loading">正在读取本地原件…</div>}
    </div>
  </Modal>;
}

function AttachmentMetadataModal({ attachment, owner, kinds, onClose, onSaved }: {
  attachment: DisinfectionAttachment;
  owner: AttachmentOwner;
  kinds?: DisinfectionAttachmentKind[];
  onClose: () => void;
  onSaved: (attachment: DisinfectionAttachment) => void;
}) {
  const { currentUser } = useSession();
  const { toast } = useToast();
  const [kind, setKind] = useState(attachment.kind);
  const [caption, setCaption] = useState(attachment.caption ?? '');
  const [capturedAt, setCapturedAt] = useState(attachment.capturedAt ?? '');
  const [saving, setSaving] = useState(false);
  const submit = async () => {
    if (!currentUser) return;
    setSaving(true);
    try {
      const updated = await updateDisinfectionAttachmentMetadata(owner.type, owner.id, attachment.id, { kind, caption, capturedAt }, currentUser.id);
      toast('照片说明已保存');
      onSaved(updated);
    } catch (error) { toast(error instanceof Error ? error.message : '说明保存失败', 'error'); }
    finally { setSaving(false); }
  };
  return <Modal open onClose={() => !saving && onClose()} title="编辑凭证信息" width={600}
    description={attachment.fileName}
    footer={<><Button onClick={onClose} disabled={saving}>取消</Button><Button variant="primary" loading={saving} onClick={() => void submit()}>保存说明</Button></>}>
      <div className="form-grid two-columns">
        <Field label="凭证类型"><select className="select" value={kind} onChange={(event) => setKind(event.target.value as DisinfectionAttachmentKind)}>{attachmentKinds(kinds, attachment.kind).map((item) => <option key={item} value={item}>{DISINFECTION_ATTACHMENT_LABELS[item]}</option>)}</select></Field>
        <Field label="拍摄 / 记录时间" hint="可不填；未填写时只展示上传时间。"><DateTimePicker trigger="input" showTime value={capturedAt} onChange={setCapturedAt} placeholder="选择实际拍摄或记录时间" /></Field>
        <Field label="照片说明 / 备注" className="span-2" hint={`${caption.length}/500 字；原始文件、上传人和上传时间不会被修改。`}>
          <textarea className="textarea" rows={5} maxLength={500} value={caption} onChange={(event) => setCaption(event.target.value)} placeholder="例如：第 3 锅，包外指示卡变色正常；生物监测培养批号及观察结果；异常位置和复查情况…" />
        </Field>
      </div>
    </Modal>;
}

function TextPreview({ url, fileName }: { url: string; fileName: string }) {
  const [text, setText] = useState('');
  const [error, setError] = useState('');
  useEffect(() => {
    if (!/\.(txt|csv|json)$/i.test(fileName)) return;
    fetch(url).then((response) => response.text()).then(setText).catch(() => setError('文本读取失败，请下载原件查看。'));
  }, [url, fileName]);
  if (error) return <div className="text-red">{error}</div>;
  if (text) return <pre className="disinfection-text-preview">{text.slice(0, 300_000)}</pre>;
  return <div className="disinfection-attachment-loading">该文件类型请下载后使用原厂软件打开。</div>;
}

/** 已保存记录的追加凭证入口；不提供无审计删除。 */
export function AppendAttachments({ onAppend, kinds, compact = false }: {
  onAppend: (files: PendingDisinfectionAttachment[]) => Promise<unknown>;
  kinds?: DisinfectionAttachmentKind[];
  compact?: boolean;
}) {
  const { currentUser } = useSession();
  const { toast } = useToast();
  const [open, setOpen] = useState(false);
  const [files, setFiles] = useState<PendingDisinfectionAttachment[]>([]);
  const [saving, setSaving] = useState(false);
  const submit = async () => {
    if (!files.length || !currentUser) return;
    setSaving(true);
    try { await onAppend(files); toast(`已追加 ${files.length} 份凭证`); setFiles([]); setOpen(false); }
    catch (error) { toast(error instanceof Error ? error.message : '凭证保存失败', 'error'); }
    finally { setSaving(false); }
  };
  return <>
    <Button size="sm" variant={compact ? 'ghost' : 'secondary'} icon={<Plus size={13} />} onClick={() => setOpen(true)}>追加照片 / 凭证</Button>
    {open && createPortal(<Modal open onClose={() => !saving && setOpen(false)} title="追加消毒凭证" width={680}
      footer={<><Button onClick={() => setOpen(false)} disabled={saving}>取消</Button><Button variant="primary" loading={saving} disabled={!files.length} onClick={() => void submit()}>保存凭证</Button></>}>
      <PendingAttachmentPicker value={files} onChange={setFiles} kinds={kinds} />
      <div className="cell-secondary">保存后仍可补充或修改每张照片的说明；已保存凭证不能在界面中直接删除，所有修改均记录操作人和时间。</div>
    </Modal>, document.body)}
  </>;
}

export function AttachmentIconButton({ count, onClick }: { count: number; onClick: () => void }) {
  return <button type="button" className="disinfection-attachment-count" onClick={onClick} title="查看凭证">
    <Paperclip size={13} />{count || 0}
  </button>;
}
