import { useEffect, useState } from 'react';
import { Download, Image as ImageIcon, X } from 'lucide-react';
import { db } from '@/data/db';
import type { LabOrderItemImage } from '@/domain/types';
import { downloadBlob } from '@/services/id';

export type LabItemImageDraft = LabOrderItemImage & { blob?: Blob; previewUrl?: string };
export type LabOrderItemView = Omit<import('@/domain/types').LabOrderItem, 'images'> & { images?: LabItemImageDraft[] };

/** 已保存图片从 fileBlobs 读取；新选图片直接使用当前表单生成的对象地址。 */
export function useLabItemImageUrl(image: LabItemImageDraft): string | undefined {
  const [url, setUrl] = useState(image.previewUrl);
  const isLocal = Boolean(image.blob || image.previewUrl);

  useEffect(() => {
    let active = true;
    let objectUrl: string | undefined;
    if (image.previewUrl) {
      setUrl(image.previewUrl);
      return () => { active = false; };
    }
    if (image.blob) {
      objectUrl = URL.createObjectURL(image.blob);
      setUrl(objectUrl);
      return () => { active = false; if (objectUrl) URL.revokeObjectURL(objectUrl); };
    }
    setUrl(undefined);
    void db.fileBlobs.get(image.blobId).then((file) => {
      if (!active || !file) return;
      objectUrl = URL.createObjectURL(file.blob);
      setUrl(objectUrl);
    });
    return () => { active = false; if (objectUrl) URL.revokeObjectURL(objectUrl); };
  }, [image.blob, image.blobId, image.previewUrl]);

  return url;
}

export function LabItemImageThumb({ image, onOpen, onRemove }: {
  image: LabItemImageDraft;
  onOpen?: () => void;
  onRemove?: () => void;
}) {
  const url = useLabItemImageUrl(image);
  return <div className="lab-item-image-thumb">
    <button type="button" className="lab-item-image-open" onClick={onOpen} disabled={!url} title={url ? `查看 ${image.fileName}` : '图片文件不存在'}>
      {url ? <img src={url} alt={image.fileName} /> : <span><ImageIcon size={18} />图片不可用</span>}
    </button>
    {onRemove && <button type="button" className="lab-item-image-remove" onClick={onRemove} aria-label={`移除图片 ${image.fileName}`} title="从当前项目移除"><X size={12} /></button>}
  </div>;
}

export function LabItemImageGallery({ images, editable = false, onRemove, compact = false }: {
  images?: LabItemImageDraft[];
  editable?: boolean;
  onRemove?: (imageId: string) => void;
  compact?: boolean;
}) {
  const [activeId, setActiveId] = useState<string | null>(null);
  const activeImage = images?.find((image) => image.id === activeId);
  const activeUrl = useLabItemImageUrl(activeImage ?? { id: '', blobId: '', fileName: '', mimeType: '', size: 0, createdAt: '' });

  useEffect(() => {
    if (!activeImage) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { event.stopPropagation(); setActiveId(null); }
      if (event.key === 'ArrowRight' && images?.length) {
        const index = images.findIndex((image) => image.id === activeImage.id);
        setActiveId(images[(index + 1) % images.length].id);
      }
      if (event.key === 'ArrowLeft' && images?.length) {
        const index = images.findIndex((image) => image.id === activeImage.id);
        setActiveId(images[(index - 1 + images.length) % images.length].id);
      }
    };
    document.addEventListener('keydown', onKey, true);
    return () => document.removeEventListener('keydown', onKey, true);
  }, [activeImage, images]);

  if (!images?.length) return null;
  return <div className={`lab-item-image-gallery${compact ? ' is-compact' : ''}`}>
    {images.map((image) => <LabItemImageThumb
      key={image.id}
      image={image}
      onOpen={() => setActiveId(image.id)}
      onRemove={editable && onRemove ? () => onRemove(image.id) : undefined}
    />)}
    {activeImage && <div className="lab-image-lightbox" role="dialog" aria-modal="true" aria-label={activeImage.fileName} onMouseDown={(event) => { if (event.target === event.currentTarget) setActiveId(null); }}>
      <div className="lab-image-lightbox-head">
        <div><strong>{activeImage.fileName}</strong><span>{images.findIndex((image) => image.id === activeImage.id) + 1} / {images.length}</span></div>
        <div>
          <button type="button" onClick={async () => {
            const file = await db.fileBlobs.get(activeImage.blobId);
            const blob = activeImage.blob ?? file?.blob;
            if (blob) downloadBlob(blob, activeImage.fileName);
          }}><Download size={15} />下载</button>
          <button type="button" aria-label="关闭图片预览" onClick={() => setActiveId(null)}><X size={18} /></button>
        </div>
      </div>
      <div className="lab-image-lightbox-body">
        {activeUrl ? <img src={activeUrl} alt={activeImage.fileName} /> : <p>图片文件不存在，可能尚未随备份恢复。</p>}
      </div>
    </div>}
  </div>;
}
