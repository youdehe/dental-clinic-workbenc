import React from 'react';
import { Check, Download, Eye, UserRoundPlus } from 'lucide-react';
import type { ClinicalAsset, Patient } from '@/domain/types';
import { ASSET_CATEGORY } from '@/domain/labels';
import { formatBytes, formatDate } from '@/services/id';
import { AssetThumb } from '@/components/AssetThumb';
import { getScanViewerKind } from '@/services/scanArchiveService';

interface AssetGalleryCardProps {
  asset: ClinicalAsset;
  patient?: Patient;
  selectionMode?: boolean;
  selected?: boolean;
  showPatient?: boolean;
  onOpen: () => void;
  onToggleSelect?: () => void;
  onDownload: () => void;
  onMatch?: () => void;
}

export function AssetGalleryCard({
  asset, patient, selectionMode = false, selected = false, showPatient = true,
  onOpen, onToggleSelect, onDownload, onMatch,
}: AssetGalleryCardProps) {
  const open = () => selectionMode ? onToggleSelect?.() : onOpen();
  const scanKind = getScanViewerKind(asset);
  const scanLabel = scanKind === 'dicom' ? 'DICOM 序列' : scanKind === 'model' ? '3D 模型' : '';

  return <article className={`imaging-card${selected ? ' checked' : ''}${selectionMode ? ' selection-mode' : ''}`}>
    <div className="imaging-card-media">
      <button type="button" className="imaging-card-open" onClick={open} aria-label={`查看影像 ${asset.title}`}>
        <AssetThumb asset={asset} />
      </button>
      <span className="imaging-card-category">{ASSET_CATEGORY[asset.category]?.short ?? '其他'}</span>
      {selectionMode && <button
        type="button"
        className={`imaging-card-check${selected ? ' is-checked' : ''}`}
        onClick={onToggleSelect}
        aria-label={selected ? `取消选择 ${asset.title}` : `选择 ${asset.title}`}
        aria-pressed={selected}
      >{selected && <Check size={12} strokeWidth={3} />}</button>}
      {!selectionMode && <span className="imaging-card-hover-actions">
        <button type="button" onClick={onOpen} title="放大查看" aria-label="放大查看"><Eye size={15} /></button>
        <button type="button" onClick={onDownload} title="下载原件" aria-label="下载原件"><Download size={15} /></button>
        {!asset.patientId && onMatch && <button type="button" onClick={onMatch} title="关联患者" aria-label="关联患者"><UserRoundPlus size={15} /></button>}
      </span>}
      {asset.status === 'NEEDS_MATCH' && <span className="imaging-card-status">待关联</span>}
      {scanLabel && asset.status !== 'NEEDS_MATCH' && <span className="imaging-card-scan-kind">{scanLabel}</span>}
    </div>
    <div className="imaging-card-body">
      <button type="button" className="imaging-card-title" onClick={open} title={asset.title}>{asset.title}</button>
      {showPatient && <div className={`imaging-card-patient${!patient ? ' unmatched' : ''}`}>
        <span className="imaging-patient-dot">{patient?.name?.slice(-1) ?? '待'}</span>
        <span>{patient ? patient.name : '待关联患者'}</span>
        {patient?.chartNo && <em>{patient.chartNo}</em>}
      </div>}
      <div className="imaging-card-meta">
        <span>{formatDate(asset.examinedAt)}</span>
        <span title={asset.fileName}>{formatBytes(asset.size)}</span>
      </div>
    </div>
  </article>;
}
