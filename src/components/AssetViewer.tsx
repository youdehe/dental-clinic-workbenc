import React, { useEffect, useState } from 'react';
import {
  FileArchive, FileText, RotateCcw, ScanLine, ZoomIn, ZoomOut,
} from 'lucide-react';
import type { ClinicalAsset } from '@/domain/types';
import { getAssetBlob } from '@/services/assetService';
import { getAssetMediaKind } from '@/services/imagingGalleryService';
import { EmptyState } from '@/components/ui';
import { ModelPreview } from '@/components/ModelPreview';

export function AssetViewer({ asset }: { asset: ClinicalAsset }) {
  const kind = getAssetMediaKind(asset);

  if (kind === 'image') return <ImageAssetViewer asset={asset} />;
  if (kind === 'model') return <ModelPreview asset={asset} />;
  if (kind === 'pdf') return <PdfViewer asset={asset} />;

  return <EmptyState
    icon={kind === 'dicom' ? <ScanLine size={30} /> : kind === 'archive' ? <FileArchive size={30} /> : <FileText size={30} />}
    title="此格式保留原件，暂不支持浏览器内诊断阅片"
    description={kind === 'dicom'
      ? 'DICOM / CBCT 需使用具备相应资质与诊断能力的专业软件。当前仅做归档、患者关联和原件下载，不提供三维重建或测量结论。'
      : kind === 'archive'
        ? '压缩包仅用于归档与原件迁移，请下载并解压后使用对应专业软件打开。'
        : '可下载原始文件后使用对应专业软件打开。'}
  />;
}

function ImageAssetViewer({ asset }: { asset: ClinicalAsset }) {
  const [url, setUrl] = useState<string>();
  const [error, setError] = useState('');
  const [zoom, setZoom] = useState(1);
  const [rotation, setRotation] = useState(0);

  useEffect(() => {
    let objectUrl: string | undefined;
    let alive = true;
    setUrl(undefined);
    setError('');
    setZoom(1);
    setRotation(0);

    getAssetBlob(asset).then((blob) => {
      if (!alive) return;
      if (!blob) throw new Error('原始文件不存在，请从备份恢复');
      objectUrl = URL.createObjectURL(blob);
      setUrl(objectUrl);
    }).catch((err: unknown) => {
      if (alive) setError(err instanceof Error ? err.message : '影像读取失败');
    });

    return () => {
      alive = false;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [asset]);

  const reset = () => { setZoom(1); setRotation(0); };

  return <div className="asset-image-viewer">
    <div className="imaging-image-stage">
      {url && !error
        ? <img
            src={url}
            alt={asset.title}
            style={{ transform: `scale(${zoom}) rotate(${rotation}deg)` }}
            onError={() => setError('浏览器无法解析这张图片，请下载原件查看')}
          />
        : <span className="imaging-viewer-status">{error || '正在读取原图…'}</span>}
    </div>
    <div className="imaging-viewer-tools" role="group" aria-label="影像缩放与旋转">
      <button type="button" onClick={() => setZoom((value) => Math.max(0.25, Number((value - 0.25).toFixed(2))))} disabled={!url || zoom <= 0.25} title="缩小" aria-label="缩小影像"><ZoomOut size={16} /></button>
      <span>{Math.round(zoom * 100)}%</span>
      <button type="button" onClick={() => setZoom((value) => Math.min(5, Number((value + 0.25).toFixed(2))))} disabled={!url || zoom >= 5} title="放大" aria-label="放大影像"><ZoomIn size={16} /></button>
      <i />
      <button type="button" onClick={() => setRotation((value) => (value + 90) % 360)} disabled={!url} title="顺时针旋转 90°" aria-label="旋转影像"><RotateCcw size={16} /></button>
      <button type="button" onClick={reset} disabled={!url || (zoom === 1 && rotation === 0)} title="恢复适应窗口" aria-label="重置影像视图">适应</button>
    </div>
  </div>;
}

function PdfViewer({ asset }: { asset: ClinicalAsset }) {
  const [url, setUrl] = useState<string>();
  const [error, setError] = useState('');

  useEffect(() => {
    let objectUrl: string | undefined;
    let alive = true;
    setUrl(undefined);
    setError('');
    getAssetBlob(asset).then((blob) => {
      if (!alive) return;
      if (!blob) throw new Error('原始 PDF 不存在，请从备份恢复');
      objectUrl = URL.createObjectURL(blob);
      setUrl(objectUrl);
    }).catch((err: unknown) => {
      if (alive) setError(err instanceof Error ? err.message : 'PDF 读取失败');
    });
    return () => {
      alive = false;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [asset]);

  if (error) return <EmptyState icon={<FileText size={30} />} title="PDF 暂不可预览" description={error} />;
  return url
    ? <iframe title={asset.title} src={url} className="pdf-viewer" />
    : <div className="imaging-file-loading">正在读取 PDF…</div>;
}
