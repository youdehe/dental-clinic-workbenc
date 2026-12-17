import { forwardRef, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { Check, ClipboardList, ImagePlus, Plus, X } from 'lucide-react';
import { db } from '@/data/db';
import type { LabOrderItem } from '@/domain/types';
import { createProjectMatcher, matchLabProject } from '@/domain/labProject';
import { CATEGORIES, isFdiToothCode } from '@/domain/labOrder';
import {
  LAB_COLOR_SUGGESTIONS, LAB_ITEM_IMAGE_LIMIT, LAB_ITEM_IMAGE_MAX_BYTES, LAB_ITEM_IMAGE_TYPES,
  LAB_MATERIAL_SUGGESTIONS, type LabOrderItemImageInput, type LabOrderItemInput,
} from '@/services/labService';
import { createId, nowIso } from '@/services/id';
import { Button, Field } from './ui';
import { WechatPickButton } from './WechatPickButton';
import { TOOTH_RANGES, ToothQuadrantChart, toothRangeCodes } from './ToothQuadrant';
import { LabOrderItemCards } from './LabOrderItemCards';
import { LabItemImageGallery } from './LabItemImages';

export interface LabOrderItemsEditorHandle {
  /** 整单保存时自动收入尚未点击“添加”的项目；校验失败返回 null。 */
  commit: () => LabOrderItemInput[] | null;
}

function blankItem(): LabOrderItemInput {
  return { id: createId('labitem'), category: CATEGORIES[0], itemName: '', quantity: 1 };
}

function itemTeeth(item: LabOrderItemInput): string[] {
  return item.toothCodes?.split(/[,，、;；\s]+/).filter(isFdiToothCode) ?? [];
}

async function loadImageElement(blob: Blob): Promise<{ image: HTMLImageElement; url: string }> {
  const url = URL.createObjectURL(blob);
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    return { image, url };
  } catch (error) {
    URL.revokeObjectURL(url);
    throw error;
  }
}

async function readImageSize(blob: Blob): Promise<{ width: number; height: number }> {
  const { image, url } = await loadImageElement(blob);
  URL.revokeObjectURL(url);
  return { width: image.naturalWidth, height: image.naturalHeight };
}

/** 大手机照片缩至最长边 2200px；小图尽量保留原图，避免线条和文字被反复压缩。 */
async function prepareLabItemImage(file: File): Promise<LabOrderItemImageInput> {
  if (!LAB_ITEM_IMAGE_TYPES.includes(file.type)) throw new Error(`${file.name} 不是 JPG、PNG 或 WebP 图片。`);
  if (file.size === 0) throw new Error(`${file.name} 是空文件。`);
  if (file.size > LAB_ITEM_IMAGE_MAX_BYTES) throw new Error(`${file.name} 超过 15 MB。`);
  const originalSize = await readImageSize(file);
  const { image, url } = await loadImageElement(file);
  let blob: Blob = file;
  let { width, height } = originalSize;
  if (file.size > 1.5 * 1024 * 1024 || Math.max(width, height) > 2200) {
    const scale = Math.min(1, 2200 / Math.max(width, height));
    width = Math.max(1, Math.round(width * scale));
    height = Math.max(1, Math.round(height * scale));
    try {
      const canvas = document.createElement('canvas');
      canvas.width = width; canvas.height = height;
      const context = canvas.getContext('2d');
      if (!context) throw new Error('当前浏览器无法处理这张图片，请换用 Chrome 或 Edge。');
      context.fillStyle = '#ffffff';
      context.fillRect(0, 0, width, height);
      context.drawImage(image, 0, 0, width, height);
      const compressed = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.86));
      if (compressed && compressed.size < file.size) {
        blob = compressed;
      } else {
        blob = file;
        width = originalSize.width; height = originalSize.height;
      }
    } finally {
      URL.revokeObjectURL(url);
    }
  } else {
    URL.revokeObjectURL(url);
  }
  const baseName = file.name.replace(/\.[^.]+$/, '') || '牙位图';
  return {
    id: createId('labimg'),
    blobId: createId('blob'),
    blob,
    fileName: blob === file ? file.name : `${baseName}.jpg`,
    mimeType: blob.type || 'image/jpeg',
    size: blob.size,
    width,
    height,
    createdAt: nowIso(),
  };
}

/** 一张加工单中的多项目录入：选牙位 → 填当前修复体 → 添加 → 下方小牙位卡片。 */
export const LabOrderItemsEditor = forwardRef<LabOrderItemsEditorHandle, {
  initialItems: LabOrderItem[];
  /** 新建加工单时从病历带入的牙位，仅作为默认值，用户仍可修改或清空。 */
  initialTeeth?: string[];
}>(function LabOrderItemsEditor({ initialItems, initialTeeth }, ref) {
  const [items, setItems] = useState<LabOrderItemInput[]>(initialItems);
  const [draft, setDraft] = useState<LabOrderItemInput>(blankItem);
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState('');
  const [imageProcessing, setImageProcessing] = useState(false);
  const projects = useLiveQuery(() => db.labProjects.filter((project) => project.active).toArray(), [], []) ?? [];
  const projectMatcher = useMemo(() => createProjectMatcher(projects), [projects]);
  const itemNameRef = useRef<HTMLInputElement>(null);
  const imageInputRef = useRef<HTMLInputElement>(null);
  const imageProcessingRef = useRef(false);
  const editorRef = useRef<HTMLElement>(null);

  useEffect(() => {
    setItems(initialItems);
    // 新建单据时把病历牙位带入当前项目，已录入项目或编辑历史单时不覆盖。
    const seededTeeth = initialItems.length ? [] : (initialTeeth ?? []);
    setDraft({ ...blankItem(), toothCodes: seededTeeth.length ? seededTeeth.join('、') : undefined });
    setEditing(false);
    setError('');
    // 牙位以拼接值作为依赖，避免调用方每次渲染传入新数组导致重置。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialItems, initialTeeth?.join('、')]);

  const patch = (values: Partial<LabOrderItemInput>) => {
    setDraft((current) => ({ ...current, ...values }));
    if (error) setError('');
  };

  const selectProject = (projectId: string) => {
    const project = projects.find((item) => item.id === projectId);
    if (!project) { patch({ projectId: undefined }); return; }
    setDraft((current) => ({
      ...current,
      projectId: project.id,
      itemName: project.name,
      category: project.category,
      material: current.material || project.defaultMaterial,
    }));
    if (error) setError('');
  };

  const matchProjectName = (value: string) => {
    const matched = matchLabProject(projectMatcher, value);
    setDraft((current) => ({
      ...current,
      itemName: value,
      projectId: matched?.id,
      category: matched?.category ?? current.category,
      material: current.material || matched?.defaultMaterial,
    }));
    if (error) setError('');
  };

  const resetDraft = () => {
    setDraft(blankItem());
    setEditing(false);
    setError('');
  };

  const commit = (): LabOrderItemInput[] | null => {
    if (imageProcessing) {
      setError('图片正在处理，请稍候再保存。');
      return null;
    }
    const editingExisting = editing || items.some((item) => item.id === draft.id);
    const untouched = !editingExisting
      && !draft.itemName.trim() && !draft.toothCodes && !draft.toothRange
      && !draft.shade && !draft.material && !draft.designRequirement && !draft.note
      && !draft.images?.length && draft.quantity === 1;
    if (untouched) {
      if (!items.length) setError('请至少添加一个加工项目。');
      else setError('');
      return items.length ? items : null;
    }
    if (!draft.itemName.trim()) {
      setError('请填写当前加工项目，例如 11、12 氧化锆全冠或 26 活动支架。');
      itemNameRef.current?.focus();
      return null;
    }
    if (!Number.isInteger(draft.quantity) || draft.quantity < 1 || draft.quantity > 999) {
      setError('当前项目数量需为 1–999 的整数。');
      return null;
    }
    const current: LabOrderItemInput = {
      ...draft,
      itemName: draft.itemName.trim(),
      toothCodes: itemTeeth(draft).join('、') || undefined,
      images: draft.images?.length ? draft.images : undefined,
    };
    const next = editingExisting
      ? items.map((item) => item.id === current.id ? current : item)
      : [...items, current];
    setItems(next);
    resetDraft();
    return next;
  };

  useImperativeHandle(ref, () => ({ commit }));

  const addOrUpdate = () => {
    const next = commit();
    if (next) editorRef.current?.querySelector('.lab-order-item-list')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  };

  const updateTeeth = (update: (teeth: string[]) => string[]) => {
    // 使用函数式更新：快速连续点选多个牙位时，不能基于同一份旧状态覆盖前一次选择。
    setDraft((current) => ({ ...current, toothCodes: update(itemTeeth(current)).join('、') || undefined }));
    if (error) setError('');
  };

  const toggleTooth = (code: string) => {
    updateTeeth((teeth) => teeth.includes(code) ? teeth.filter((item) => item !== code) : [...teeth, code]);
  };

  const applyRange = (prefixes: string[]) => {
    const codes = toothRangeCodes({ prefixes });
    updateTeeth((teeth) => {
      const allSelected = codes.every((code) => teeth.includes(code));
      return allSelected
        ? teeth.filter((code) => !codes.includes(code))
        : [...new Set([...teeth, ...codes])];
    });
  };

  const addImages = async (fileList: FileList | File[]) => {
    const files = Array.from(fileList);
    if (!files.length || imageProcessingRef.current) return;
    imageProcessingRef.current = true;
    const remaining = LAB_ITEM_IMAGE_LIMIT - (draft.images?.length ?? 0);
    if (remaining <= 0) {
      setError(`每个加工项目最多上传 ${LAB_ITEM_IMAGE_LIMIT} 张图片。`);
      imageProcessingRef.current = false;
      return;
    }
    if (files.length > remaining) {
      setError(`当前项目还可添加 ${remaining} 张图片（最多 ${LAB_ITEM_IMAGE_LIMIT} 张）。`);
      imageProcessingRef.current = false;
      return;
    }
    setImageProcessing(true);
    setError('');
    try {
      const prepared: LabOrderItemImageInput[] = [];
      for (const file of files) prepared.push(await prepareLabItemImage(file));
      setDraft((current) => {
        const existing = current.images ?? [];
        if (existing.length + prepared.length > LAB_ITEM_IMAGE_LIMIT) {
          setError(`每个加工项目最多上传 ${LAB_ITEM_IMAGE_LIMIT} 张图片，请移除部分图片后再试。`);
          return current;
        }
        return { ...current, images: [...existing, ...prepared] };
      });
    } catch (imageError) {
      setError(imageError instanceof Error ? imageError.message : '图片读取失败，请重新选择。');
    } finally {
      imageProcessingRef.current = false;
      setImageProcessing(false);
      if (imageInputRef.current) imageInputRef.current.value = '';
    }
  };

  const editItem = (item: LabOrderItemInput) => {
    setDraft({ ...item });
    setEditing(true);
    setError('');
    editorRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    window.setTimeout(() => itemNameRef.current?.focus(), 250);
  };

  const removeItem = (item: LabOrderItemInput) => {
    setItems((current) => current.filter((row) => row.id !== item.id));
    if (draft.id === item.id) resetDraft();
  };

  const teeth = itemTeeth(draft);

  return <section className="lab-form-section lab-items-section" ref={editorRef}>
    <input
      ref={imageInputRef}
      type="file"
      className="native-file-input"
      accept="image/jpeg,image/png,image/webp"
      multiple
      aria-label="选择当前加工项目的牙位图或照片"
      onChange={(event) => { void addImages(event.target.files ?? []); }}
    />
    <header className="lab-form-section-head">
      <ClipboardList size={14} /><strong>加工项目</strong><span>可添加多项；每项独立牙位、类型、材料、颜色和备注</span>
      <b className="lab-items-count">{items.length} 项</b>
    </header>

    <div className="lab-item-workspace">
      <div className="form-grid lab-item-basic-grid">
        <Field label="当前加工项目" required className="span-2">
          <input
            ref={itemNameRef}
            className="input"
            list="lab-order-project-options"
            value={draft.itemName}
            onChange={(event) => matchProjectName(event.target.value)}
            onBlur={() => {
              const matched = matchLabProject(projectMatcher, draft.itemName, draft.projectId);
              if (matched && matched.id !== draft.projectId) patch({ projectId: matched.id, category: matched.category });
            }}
            placeholder="选择或输入项目，如：爱尔创全瓷冠、钢托支架；可另填牙位"
          />
          <datalist id="lab-order-project-options">
            {projects.map((project) => <option key={project.id} value={project.name}>{project.category}{project.defaultMaterial ? ` · ${project.defaultMaterial}` : ''}</option>)}
          </datalist>
          {draft.projectId && <span className="field-hint">已关联项目库；牙位请在下方单独填写，不影响成本按项目归组。</span>}
        </Field>
        <Field label="关联项目库">
          <select className="select" value={draft.projectId ?? ''} onChange={(event) => selectProject(event.target.value)}>
            <option value="">不指定 / 手动输入</option>
            {projects.map((project) => <option key={project.id} value={project.id}>{project.name}</option>)}
          </select>
        </Field>
        <Field label="加工类型">
          <select className="select" value={draft.category} onChange={(event) => patch({ category: event.target.value })}>
            {CATEGORIES.map((value) => <option key={value}>{value}</option>)}
          </select>
        </Field>
        <Field label="数量" required>
          <div className="lab-form-stepper">
            <button type="button" aria-label="减少当前项目数量" disabled={draft.quantity <= 1} onClick={() => patch({ quantity: Math.max(1, draft.quantity - 1) })}><Plus size={13} className="lab-rotate-45" /></button>
            <input className="input" type="number" min={1} max={999} step={1} value={draft.quantity} onChange={(event) => patch({ quantity: event.target.value === '' ? 0 : Number(event.target.value) })} />
            <button type="button" aria-label="增加当前项目数量" disabled={draft.quantity >= 999} onClick={() => patch({ quantity: Math.min(999, draft.quantity + 1) })}><Plus size={13} /></button>
          </div>
        </Field>
        <Field label="材料">
          <input className="input" list="lab-item-material-options" value={draft.material ?? ''} onChange={(event) => patch({ material: event.target.value })} placeholder="如：氧化锆、钴铬合金" />
          <datalist id="lab-item-material-options">{LAB_MATERIAL_SUGGESTIONS.map((value) => <option key={value} value={value} />)}</datalist>
        </Field>
        <Field label="颜色 / 色号">
          <input className="input" list="lab-item-color-options" value={draft.shade ?? ''} onChange={(event) => patch({ shade: event.target.value })} placeholder="如：A2、BL2" />
          <datalist id="lab-item-color-options">{LAB_COLOR_SUGGESTIONS.map((value) => <option key={value} value={value} />)}</datalist>
        </Field>
        <Field label="牙位范围 / 补充说明" className="span-2">
          <input className="input" value={draft.toothRange ?? ''} onChange={(event) => patch({ toothRange: event.target.value })} placeholder="如：34–46、全口；无逐颗牙位时填写" />
        </Field>
        <Field label="设计要求">
          <textarea className="textarea" rows={2} value={draft.designRequirement ?? ''} onChange={(event) => patch({ designRequirement: event.target.value })} placeholder="咬合、邻接、边缘、就位道等要求" />
        </Field>
        <Field label="项目备注">
          <textarea className="textarea" rows={2} value={draft.note ?? ''} onChange={(event) => patch({ note: event.target.value })} placeholder="该牙位 / 修复体的其他说明（选填）" />
        </Field>
      </div>

      <div className="lab-tooth-column">
        <Field label="当前项目牙位图" className="lab-tooth-field" hint={teeth.length ? `已选 ${teeth.length} 颗：${teeth.slice().sort((a, b) => Number(a) - Number(b)).join('、')}` : '点选牙位；乳牙、恒牙均可，也可仅填写范围'}>
          <div className="lab-tooth-picker">
            <div className="lab-tooth-quick">
              {TOOTH_RANGES.map((range) => <button key={range.label} type="button" onClick={() => applyRange(range.prefixes)}>{range.label}</button>)}
              <button type="button" className="is-clear" disabled={!teeth.length} onClick={() => patch({ toothCodes: '' })}>清空</button>
            </div>
            <ToothQuadrantChart value={teeth} onToggle={toggleTooth} className="lab-tooth-chart" />
          </div>
        </Field>
        <div className="field lab-item-image-field">
          <span className="field-label">牙位图 / 照片附件 <small>选填，最多 {LAB_ITEM_IMAGE_LIMIT} 张</small></span>
          <div
            className={`lab-item-upload${imageProcessing ? ' is-processing' : ''}`}
            role="button"
            tabIndex={0}
            aria-label="上传牙位图、模型照片或设计截图"
            aria-disabled={imageProcessing}
            onClick={() => { if (!imageProcessing) imageInputRef.current?.click(); }}
            onKeyDown={(event) => { if ((event.key === 'Enter' || event.key === ' ') && !imageProcessing) { event.preventDefault(); imageInputRef.current?.click(); } }}
            onDragOver={(event) => { event.preventDefault(); event.currentTarget.classList.add('is-dragging'); }}
            onDragLeave={(event) => event.currentTarget.classList.remove('is-dragging')}
            onDrop={(event) => { event.preventDefault(); event.currentTarget.classList.remove('is-dragging'); if (!imageProcessing) void addImages(event.dataTransfer.files); }}
          >
            <ImagePlus size={17} />
            <span>{imageProcessing ? '正在处理图片…' : '点击或拖入牙位图 / 照片'}</span>
            <small>JPG、PNG、WebP；自动压缩，仅存本机</small>
          </div>
          <div className="lab-item-wechat-pick">
            <WechatPickButton disabled={imageProcessing} title="从微信文件传输助手选择牙位图、模型照片或设计截图" onPick={addImages} />
          </div>
          <LabItemImageGallery
            images={draft.images}
            editable
            onRemove={(imageId) => patch({ images: draft.images?.filter((image) => image.id !== imageId) })}
          />
        </div>
      </div>
    </div>

    {error && <div className="lab-item-editor-error">{error}</div>}
    <div className="lab-item-add-row">
      <span>{editing ? '正在修改下方项目，保存后更新。' : '添加后可继续选择其他牙位，录入下一种修复体。'}</span>
      {editing && <Button size="sm" onClick={resetDraft}><X size={13} />取消编辑</Button>}
      <Button size="sm" variant="primary" icon={editing ? <Check size={14} /> : <Plus size={14} />} onClick={addOrUpdate}>
        {editing ? '保存项目修改' : '添加到加工单'}
      </Button>
    </div>

    <div className="lab-items-divider"><span>已添加项目 · {items.length} 项 / 共 {items.reduce((sum, item) => sum + item.quantity, 0)} 件</span></div>
    <LabOrderItemCards items={items} editingId={editing ? draft.id : undefined} onEdit={editItem} onRemove={removeItem} />
  </section>;
});
