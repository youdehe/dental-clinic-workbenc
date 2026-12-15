import React, { useEffect } from 'react';
import {
  ChevronLeft, ChevronRight, Download, ExternalLink, Link2, Trash2, UserRound,
} from 'lucide-react';
import type { ClinicalAsset, Patient } from '@/domain/types';
import { ASSET_CATEGORY } from '@/domain/labels';
import { formatBytes, formatDate } from '@/services/id';
import { Button, Modal } from '@/components/ui';
import { AssetViewer } from '@/components/AssetViewer';
import { getScanViewerKind } from '@/services/scanArchiveService';

interface AssetPreviewModalProps {
  asset?: ClinicalAsset;
  assets?: ClinicalAsset[];
  patient?: Patient;
  onClose: () => void;
  onNavigate?: (asset: ClinicalAsset) => void;
  onDownload: (asset: ClinicalAsset) => void;
  onRemove?: (asset: ClinicalAsset) => void;
  onMatch?: (asset: ClinicalAsset) => void;
  onOpenPatient?: (patientId: string) => void;
}

export function AssetPreviewModal({
  asset, assets = [], patient, onClose, onNavigate, onDownload, onRemove, onMatch, onOpenPatient,
}: AssetPreviewModalProps) {
  const currentIndex = asset ? assets.findIndex((item) => item.id === asset.id) : -1;
  const previous = currentIndex > 0 ? assets[currentIndex - 1] : undefined;
  const next = currentIndex >= 0 && currentIndex < assets.length - 1 ? assets[currentIndex + 1] : undefined;
  const scanKind = asset ? getScanViewerKind(asset) : 'unsupported';
  const isScanViewer = scanKind !== 'unsupported';
  const [infoOpen, setInfoOpen] = React.useState(false);
  React.useEffect(() => { setInfoOpen(false); }, [asset?.id]);

  useEffect(() => {
    if (!asset || !onNavigate || isScanViewer) return;
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target;
      if (target instanceof HTMLElement && (
        ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName) || target.isContentEditable
      )) return;
      if (event.key === 'ArrowLeft' && previous) {
        event.preventDefault();
        onNavigate(previous);
      } else if (event.key === 'ArrowRight' && next) {
        event.preventDefault();
        onNavigate(next);
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [asset, isScanViewer, next, onNavigate, previous]);

  return <Modal
    open={!!asset}
    onClose={onClose}
    title={asset?.title || '影像预览'}
    width={isScanViewer ? 1440 : 1180}
    className={`imaging-preview-modal${isScanViewer ? ' scan-preview-modal' : ''}`}
    bodyClassName="imaging-preview-modal-body"
    description={asset ? `${ASSET_CATEGORY[asset.category]?.label ?? '其他'} · ${formatDate(asset.examinedAt)}${currentIndex >= 0 && assets.length > 1 ? ` · ${currentIndex + 1} / ${assets.length}` : ''}` : undefined}
    footer={asset ? <>
      {onMatch && !asset.patientId && <Button icon={<Link2 size={14} />} onClick={() => onMatch(asset)}>关联患者</Button>}
      {onOpenPatient && asset.patientId && <Button icon={<UserRound size={14} />} onClick={() => onOpenPatient(asset.patientId!)}>患者档案</Button>}
      {onRemove && <Button variant="danger" icon={<Trash2 size={14} />} onClick={() => onRemove(asset)}>移除</Button>}
      <span className="imaging-preview-footer-spacer" />
      <Button icon={<Download size={14} />} onClick={() => onDownload(asset)}>下载原件</Button>
      <Button variant="primary" onClick={onClose}>关闭</Button>
    </> : undefined}
  >
    {asset && <div className={`imaging-preview-layout ${infoOpen ? 'is-info-open' : ''} ${scanKind === 'dicom' ? 'has-dicom' : ''} ${scanKind === 'model' ? 'has-model' : ''}`}>
      <div className="imaging-preview-stage">
        {!isScanViewer && previous && <button type="button" className="imaging-preview-nav prev" onClick={() => onNavigate?.(previous)} aria-label="上一项影像" title="上一项（←）"><ChevronLeft size={22} /></button>}
        <AssetViewer asset={asset} infoOpen={infoOpen} onToggleInfo={() => setInfoOpen((value) => !value)} />
        {!isScanViewer && next && <button type="button" className="imaging-preview-nav next" onClick={() => onNavigate?.(next)} aria-label="下一项影像" title="下一项（→）"><ChevronRight size={22} /></button>}
      </div>
      <aside className="imaging-preview-info" aria-hidden={scanKind === 'dicom' && !infoOpen}>
        <section>
          <h3>所属患者</h3>
          {patient ? <div className="imaging-preview-patient">
            <span>{patient.name.slice(-1)}</span>
            <div><strong>{patient.name}</strong><small>{patient.chartNo} · {patient.phone || '未填写手机号'}</small></div>
            {onOpenPatient && <button type="button" onClick={() => onOpenPatient(patient.id)} title="打开患者档案" aria-label="打开患者档案"><ExternalLink size={14} /></button>}
          </div> : <div className="imaging-preview-unmatched">
            <strong>尚未关联患者</strong>
            <span>关联后可在患者档案的影像管理中查看。</span>
            {onMatch && <Button size="sm" variant="primary" icon={<Link2 size={13} />} onClick={() => onMatch(asset)}>立即关联</Button>}
          </div>}
        </section>
        <dl className="imaging-preview-details">
          <div><dt>影像分类</dt><dd>{ASSET_CATEGORY[asset.category]?.label ?? asset.category}</dd></div>
          <div><dt>检查日期</dt><dd>{formatDate(asset.examinedAt)}</dd></div>
          <div><dt>文件大小</dt><dd>{formatBytes(asset.size)}</dd></div>
          <div><dt>来源</dt><dd>{asset.source || '未记录'}</dd></div>
          {asset.toothCodes && asset.toothCodes.length > 0 && <div><dt>相关牙位</dt><dd>{asset.toothCodes.join('、')}</dd></div>}
          <div><dt>文件名称</dt><dd className="break-all" title={asset.fileName}>{asset.fileName}</dd></div>
          {asset.note && <div><dt>备注</dt><dd className="imaging-preview-note">{asset.note}</dd></div>}
          <div><dt>文件校验</dt><dd className="imaging-preview-hash" title={asset.sha256}>SHA-256 {asset.sha256.slice(0, 16)}…</dd></div>
        </dl>
        <p className="imaging-preview-disclaimer">影像仅用于临床资料归档与查看，不提供自动诊断或测量结论。</p>
      </aside>
    </div>}
  </Modal>;
}
