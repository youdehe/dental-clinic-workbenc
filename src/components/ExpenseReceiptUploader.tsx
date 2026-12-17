import React, { useRef, useState } from 'react';
import { Camera, CheckCircle2, Download, FileImage, LoaderCircle, ScanText, Trash2 } from 'lucide-react';
import type { FinanceReceiptAttachment } from '@/domain/types';
import { formatDate, formatBytes } from '@/services/id';
import {
  downloadExpenseReceipt, getExpenseReceiptUrl, makeExpenseReceiptPreview, recognizeExpenseReceipt,
  validateExpenseImage, type ExpenseReceiptDraft, type PendingExpenseReceipt,
} from '@/services/expenseReceiptService';
import { createId } from '@/services/id';
import { Button, useToast } from '@/components/ui';
import { WechatPickButton } from '@/components/WechatPickButton';

const MAX_RECEIPTS = 6;

export function ExpenseReceiptList({ receipts }: { receipts: FinanceReceiptAttachment[] }) {
  const { toast } = useToast();
  const [preview, setPreview] = useState<FinanceReceiptAttachment>();
  const [url, setUrl] = useState('');
  React.useEffect(() => {
    if (!preview) { setUrl(''); return; }
    let objectUrl = '';
    let active = true;
    void getExpenseReceiptUrl(preview).then((next) => {
      if (active) { objectUrl = next; setUrl(next); } else URL.revokeObjectURL(next);
    }).catch((error) => toast(error instanceof Error ? error.message : '无法读取原图', 'error'));
    return () => { active = false; if (objectUrl) URL.revokeObjectURL(objectUrl); };
  }, [preview, toast]);
  if (!receipts.length) return <div className="expense-receipt-empty"><FileImage size={18} />该笔支出尚未上传票据。可在编辑支出时补充照片。</div>;
  return <>
    <div className="expense-receipt-view-grid">
      {receipts.map((file) => <article key={file.id}>
        <button type="button" onClick={() => setPreview(file)}><FileImage size={28} /><span>查看原图</span></button>
        <div><strong title={file.fileName}>{file.fileName}</strong><small>{formatBytes(file.size)} · {formatDate(file.uploadedAt, true)}</small></div>
        <button type="button" className="expense-receipt-download" aria-label={`下载 ${file.fileName}`} onClick={() => void downloadExpenseReceipt(file).catch((error) => toast(error.message, 'error'))}><Download size={15} /></button>
      </article>)}
    </div>
    {preview && <div className="expense-receipt-preview-backdrop" role="dialog" aria-modal="true" onClick={() => setPreview(undefined)}>
      <div className="expense-receipt-preview" onClick={(event) => event.stopPropagation()}>
        <header><strong>{preview.fileName}</strong><button type="button" aria-label="关闭预览" onClick={() => setPreview(undefined)}>×</button></header>
        {url ? <img src={url} alt={preview.fileName} /> : <div>正在读取本地原图…</div>}
        <footer><Button size="sm" icon={<Download size={14} />} onClick={() => void downloadExpenseReceipt(preview).catch((error) => toast(error.message, 'error'))}>下载原件</Button><Button size="sm" variant="primary" onClick={() => setPreview(undefined)}>关闭</Button></footer>
      </div>
    </div>}
  </>;
}

export function ExpenseReceiptUploader({
  existing = [], pending, onChange, onApply, onBusyChange,
}: {
  existing?: FinanceReceiptAttachment[];
  pending: PendingExpenseReceipt[];
  onChange: (files: PendingExpenseReceipt[]) => void;
  onApply: (draft: ExpenseReceiptDraft) => void;
  onBusyChange?: (localId: string) => void;
}) {
  const galleryRef = useRef<HTMLInputElement>(null);
  const cameraRef = useRef<HTMLInputElement>(null);
  const { toast } = useToast();
  const [busyId, setBusyId] = useState('');

  const recognize = async (item: PendingExpenseReceipt, source = pending): Promise<PendingExpenseReceipt[]> => {
    setBusyId(item.localId); onBusyChange?.(item.localId);
    let current = source.map((entry) => entry.localId === item.localId ? { ...entry, recognizing: true, error: undefined } : entry);
    onChange(current);
    try {
      const draft = await recognizeExpenseReceipt(item.file);
      current = current.map((entry) => entry.localId === item.localId ? { ...entry, recognizing: false, draft } : entry);
    } catch (error) {
      const message = error instanceof Error ? error.message : '识别失败，可手动填写支出并保存照片';
      current = current.map((entry) => entry.localId === item.localId ? { ...entry, recognizing: false, error: message } : entry);
    } finally {
      setBusyId(''); onBusyChange?.('');
    }
    onChange(current);
    return current;
  };

  const addFiles = async (files: FileList | File[] | null) => {
    if (!files?.length) return;
    const additions: PendingExpenseReceipt[] = [];
    for (const file of Array.from(files)) {
      try {
        validateExpenseImage(file);
        if (existing.length + pending.length + additions.length >= MAX_RECEIPTS) {
          toast(`每笔支出最多保存 ${MAX_RECEIPTS} 张票据`, 'error');
          break;
        }
        if (pending.some((item) => item.file.name === file.name && item.file.size === file.size && item.file.lastModified === file.lastModified)) continue;
        additions.push({ localId: createId('pending-receipt'), file, preview: await makeExpenseReceiptPreview(file) });
      } catch (error) {
        toast(error instanceof Error ? error.message : '图片读取失败', 'error');
      }
    }
    if (additions.length) {
      let next = [...pending, ...additions];
      onChange(next);
      // 逐张识别，避免多个 OCR Worker 同时占用大量内存；始终基于最新列表更新。
      for (const item of additions) next = await recognize(item, next);
    }
    if (galleryRef.current) galleryRef.current.value = '';
    if (cameraRef.current) cameraRef.current.value = '';
  };

  return <div className="expense-receipt-uploader">
    <div className="expense-receipt-actions">
      <Button size="sm" type="button" variant="secondary" icon={<Camera size={14} />} onClick={() => cameraRef.current?.click()}>拍照识别</Button>
      <Button size="sm" type="button" variant="ghost" icon={<FileImage size={14} />} onClick={() => galleryRef.current?.click()}>选择票据照片</Button>
      <WechatPickButton variant="primary" onPick={addFiles} title="从微信文件传输助手选择票据照片并自动识别" />
      <span>支持 JPG / PNG / WebP，单张≤15MB；最多 {MAX_RECEIPTS} 张。识别结果需核对，原图随支出保存。</span>
      <input ref={cameraRef} type="file" accept="image/*" capture="environment" className="native-file-input" aria-label="拍摄支出票据" onChange={(event) => void addFiles(event.target.files)} />
      <input ref={galleryRef} type="file" multiple accept="image/jpeg,image/png,image/webp" className="native-file-input" aria-label="选择支出票据照片" onChange={(event) => void addFiles(event.target.files)} />
    </div>

    {!!existing.length && <div className="expense-receipt-saved-list">
      {existing.map((file) => <div className="expense-receipt-saved" key={file.id}>
        <FileImage size={15} />
        <div><strong title={file.fileName}>{file.fileName}</strong><span>{formatBytes(file.size)} · {formatDate(file.uploadedAt, true)}</span></div>
        <button type="button" aria-label={`下载 ${file.fileName}`} onClick={() => void downloadExpenseReceipt(file).catch((error) => toast(error.message, 'error'))}><Download size={14} /></button>
      </div>)}
    </div>}

    {!!pending.length && <div className="expense-receipt-pending-list">
      {pending.map((item) => <article className="expense-receipt-pending" key={item.localId}>
        <img src={item.preview} alt={item.file.name} />
        <div className="expense-receipt-pending-body">
          <header><strong title={item.file.name}>{item.file.name}</strong><small>{formatBytes(item.file.size)}</small>
            <button type="button" aria-label={`移除 ${item.file.name}`} onClick={() => onChange(pending.filter((file) => file.localId !== item.localId))}><Trash2 size={14} /></button>
          </header>
          {item.recognizing && <div className="expense-receipt-status"><LoaderCircle size={14} className="is-spinning" />正在识别金额、日期和收款方，请稍候…</div>}
          {item.error && <div className="expense-receipt-status is-error">{item.error}<button type="button" onClick={() => void recognize(item)}>重新识别</button></div>}
          {item.draft && <div className="expense-receipt-result">
            <div className="expense-receipt-result-title"><CheckCircle2 size={14} /><span>{item.draft.recognizedBy === 'VISION' ? 'AI 视觉识别' : '本地 OCR'}完成，请对照原图核对</span></div>
            <div className="expense-receipt-fields">
              <span>金额 <b>{item.draft.amount || '未识别'}{item.draft.amount ? ' 元' : ''}</b></span>
              <span>日期 <b>{item.draft.occurredAt || '未识别'}</b></span>
              <span>收款方 <b title={item.draft.counterparty}>{item.draft.counterparty || '未识别'}</b></span>
              {item.draft.referenceNo && <span>单号 <b>{item.draft.referenceNo}</b></span>}
            </div>
            {!!item.draft.warnings.length && <ul>{item.draft.warnings.slice(0, 3).map((warning) => <li key={warning}>{warning}</li>)}</ul>}
            <div className="expense-receipt-result-actions">
              <Button size="sm" variant="primary" icon={<ScanText size={13} />} onClick={() => onApply(item.draft!)}>填入表单</Button>
              <Button size="sm" variant="link" onClick={() => void recognize(item)} disabled={!!busyId}>重新识别</Button>
            </div>
          </div>}
        </div>
      </article>)}
    </div>}
  </div>;
}
