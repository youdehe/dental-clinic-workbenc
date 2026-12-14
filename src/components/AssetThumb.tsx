import React, { useEffect, useRef, useState } from 'react';
import {
  FileArchive, FileImage, FileText, ImageOff, LoaderCircle, ScanLine,
} from 'lucide-react';
import type { ClinicalAsset } from '@/domain/types';
import { getAssetBlob } from '@/services/assetService';
import { getAssetMediaKind } from '@/services/imagingGalleryService';

export function AssetThumb({ asset }: { asset: ClinicalAsset }) {
  const hostRef = useRef<HTMLSpanElement>(null);
  const [visible, setVisible] = useState(false);
  const [url, setUrl] = useState<string>();
  const [failed, setFailed] = useState(false);
  const kind = getAssetMediaKind(asset);
  const isImage = kind === 'image';

  useEffect(() => {
    const node = hostRef.current;
    if (!node || !isImage) return;
    if (typeof IntersectionObserver === 'undefined') {
      setVisible(true);
      return;
    }
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) {
        setVisible(true);
        observer.disconnect();
      }
    }, { rootMargin: '180px' });
    observer.observe(node);
    return () => observer.disconnect();
  }, [isImage]);

  useEffect(() => {
    if (!isImage || !visible) return;
    let objectUrl: string | undefined;
    let alive = true;
    getAssetBlob(asset).then((blob) => {
      if (!alive) return;
      if (!blob) { setFailed(true); return; }
      objectUrl = URL.createObjectURL(blob);
      setUrl(objectUrl);
    }).catch(() => {
      if (alive) setFailed(true);
    });
    return () => {
      alive = false;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [asset, isImage, visible]);

  return <span className="imaging-thumb" ref={hostRef}>
    {url && !failed
      ? <img src={url} alt="" loading="lazy" decoding="async" onError={() => setFailed(true)} />
      : <span className="imaging-thumb-fallback">
          {isImage && !failed
            ? (visible ? <LoaderCircle size={22} className="spin" /> : <FileImage size={24} />)
            : failed ? <ImageOff size={24} /> : kind === 'dicom' ? <ScanLine size={25} /> : kind === 'archive' ? <FileArchive size={25} /> : <FileText size={25} />}
        </span>}
  </span>;
}
