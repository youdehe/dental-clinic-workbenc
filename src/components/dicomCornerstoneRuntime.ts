import type { DicomSlice } from '@/services/scanArchiveService';
import { getDicomMetadataModules } from '@/services/dicomVolumeGeometry';

let cornerstoneReady: Promise<typeof import('@cornerstonejs/core')> | undefined;
let dicomLoader: any;
let zipRequestSequence = 0;
let metadataProviderRegistered = false;
export const zipRequests = new Map<string, (uri: string, imageId: string) => Promise<ArrayBuffer>>();
export const dicomSliceMetadata = new Map<string, ReturnType<typeof getDicomMetadataModules>>();

interface ZipImageLoadRecord {
  imageId: string;
  url: string;
  dataSetPromise: Promise<unknown>;
  imageLoadObject: any;
  decacheCalled: boolean;
  dataSetReleased: boolean;
}
const zipImageLoadRecords = new Map<string, ZipImageLoadRecord>();

export function createZipRequestPrefix(): string {
  return `ct${++zipRequestSequence}-`;
}

export function registerDicomSliceMetadata(imageId: string, slice: DicomSlice) {
  if (!slice.imageOrientationPatient || !slice.imagePositionPatient || !slice.pixelSpacing) return;
  dicomSliceMetadata.set(imageId, getDicomMetadataModules(slice));
}

export function releaseDicomSliceMetadata(imageIds: Iterable<string>) {
  for (const imageId of imageIds) dicomSliceMetadata.delete(imageId);
}

/** 卸载时兜底：正常 decache 优先；同步解码异常导致 promise pending 时直接释放已就绪数据集。 */
export function releaseZipImageDataSets(core: typeof import('@cornerstonejs/core') | undefined, imageIds: Iterable<string>) {
  for (const imageId of imageIds) {
    const record = zipImageLoadRecords.get(imageId);
    if (!record || record.decacheCalled) {
      zipImageLoadRecords.delete(imageId);
      continue;
    }
    const unloadDataSet = () => {
      if (record.decacheCalled || record.dataSetReleased) return;
      record.dataSetReleased = true;
      try { dicomLoader?.wadouri?.dataSetCacheManager?.unload(record.url); } catch { /* 数据集尚未缓存 */ }
    };
    void record.dataSetPromise.then(() => {
      // loadImageFromPromise 成功后会挂 decache；若没有，说明后续同步解码流程中断。
      if (!record.decacheCalled && !record.imageLoadObject.decache) unloadDataSet();
    }, () => undefined);
    const cleanupImage = () => {
      if (!record.decacheCalled) {
        try {
          core?.cache.removeImageLoadObject(imageId, { force: true });
        } catch {
          try { record.imageLoadObject.decache?.(); } catch { /* 尚未取得数据集，无需 unload */ }
        }
      }
      unloadDataSet();
      zipImageLoadRecords.delete(imageId);
    };
    void Promise.resolve(record.imageLoadObject.promise).then(cleanupImage, cleanupImage);
  }
}

export function getDicomLoader() {
  return dicomLoader;
}

export async function initCornerstone() {
  if (!cornerstoneReady) {
    cornerstoneReady = (async () => {
      const [core, loader] = await Promise.all([
        import('@cornerstonejs/core'),
        import('@cornerstonejs/dicom-image-loader'),
      ]);
      await core.init({ debug: { statsOverlay: false, fidelityIndicatorDebug: false }, rendering: { useCPURendering: false } });
      dicomLoader = loader.default;
      loader.default.init({
        useLegacyMetadataProvider: true,
        maxWebWorkers: Math.min(4, Math.max(1, (navigator.hardwareConcurrency || 4) - 1)),
      });
      if (!metadataProviderRegistered) {
        core.metaData.addProvider((type: string, imageId?: string) => {
          if (typeof imageId !== 'string') return undefined;
          return dicomSliceMetadata.get(imageId)?.[type as keyof ReturnType<typeof getDicomMetadataModules>];
        }, 100);
        metadataProviderRegistered = true;
      }
      const anyLoader = loader.default as any;
      if (!anyLoader.__clinicZipRegistered) {
        // 只在本机内存中按 ID 取 ZIP 条目；不会发起 HTTP 请求。
        const wadouri = anyLoader.wadouri;
        core.registerImageLoader('cliniczip', (imageId: string) => {
          const parsed = wadouri.parseImageId(imageId);
          const read = zipRequests.get(parsed.url);
          if (!read) return { promise: Promise.reject(new Error('影像读取句柄已释放，请重新打开序列')) };
          const dataSetPromise = wadouri.dataSetCacheManager.load(
            parsed.url,
            () => read(parsed.url, imageId),
            imageId,
          );
          const imageLoadObject = wadouri.loadImageFromPromise(
            dataSetPromise,
            imageId,
            parsed.pixelDataFrame ?? 0,
            parsed.url,
            {},
          );
          const record: ZipImageLoadRecord = {
            imageId, url: parsed.url, dataSetPromise, imageLoadObject,
            decacheCalled: false, dataSetReleased: false,
          };
          let originalDecache: (() => void) | undefined;
          // wadouri 在 dataSetPromise 成功后才赋值 decache，因此必须拦截后续 setter。
          Object.defineProperty(imageLoadObject, 'decache', {
            configurable: true,
            enumerable: true,
            get() {
              return originalDecache ? () => {
                record.decacheCalled = true;
                originalDecache!.apply(imageLoadObject);
              } : undefined;
            },
            set(value: (() => void) | undefined) { originalDecache = value; },
          });
          zipImageLoadRecords.set(imageId, record);
          return imageLoadObject;
        });
        anyLoader.__clinicZipRegistered = true;
      }
      return core;
    })().catch((error) => {
      cornerstoneReady = undefined;
      throw error;
    });
  }
  return cornerstoneReady;
}
