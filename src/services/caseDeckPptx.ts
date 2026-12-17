import PptxGenJS from 'pptxgenjs';
import type { ClinicalAsset } from '@/domain/types';
import { formatDate } from './id';
import { getAssetBlob } from './assetService';
import { enabledSlides, type CaseDeckModel, type CaseDeckSlide, type CaseDeckStat, type CaseDeckTextBlock } from './caseDeckService';

/**
 * 病例演讲 PPT 渲染。
 * 采用临床病例讨论常用的版式：封面 → 概览 → 病史 / 检查 / 诊断 / 计划 → 治疗过程表 → 影像页 → 前后对比 → 总结 → 讨论。
 * 导出内容全部来自编辑后的 deck 模型与本机影像，不写入虚构结论。
 */

const FONT = 'Microsoft YaHei';
const W = 13.333;
const H = 7.5;
const M = 0.72;

const COLOR = {
  brand: '1F7A66',
  deep: '143B36',
  soft: 'E7F3EF',
  line: 'D9E7E1',
  text: '233A32',
  muted: '75897F',
  panel: 'F7FBF9',
  bg: 'FFFFFF',
};

export interface DeckImage {
  dataUrl: string;
  width: number;
  height: number;
}

async function loadImageElement(blob: Blob): Promise<HTMLImageElement | undefined> {
  const url = URL.createObjectURL(blob);
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    return image;
  } catch {
    return undefined;
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** 只嵌入浏览器可解码的图片影像，并按最长边压缩，避免 PPT 体积失控。 */
export async function loadDeckImage(asset: ClinicalAsset, maxSize = 1500): Promise<DeckImage | undefined> {
  if (!asset.mimeType.startsWith('image/')) return undefined;
  const blob = await getAssetBlob(asset);
  if (!blob) return undefined;
  const image = await loadImageElement(blob);
  if (!image || !image.width || !image.height) return undefined;
  const scale = Math.min(1, maxSize / Math.max(image.width, image.height));
  const width = Math.max(1, Math.round(image.width * scale));
  const height = Math.max(1, Math.round(image.height * scale));
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d');
  if (!context) return undefined;
  context.fillStyle = '#ffffff';
  context.fillRect(0, 0, width, height);
  context.drawImage(image, 0, 0, width, height);
  return { dataUrl: canvas.toDataURL('image/jpeg', 0.88), width, height };
}

function clipped(text: string, max: number): string {
  const clean = (text ?? '').replace(/\r/g, '');
  return clean.length > max ? `${clean.slice(0, max)}…` : clean;
}

function createPresentation(deck: CaseDeckModel) {
  const pptx = new PptxGenJS();
  pptx.layout = 'LAYOUT_16x9';
  pptx.author = deck.presenter;
  pptx.company = deck.organization;
  pptx.title = deck.title;
  pptx.subject = `${deck.topicLabel}病例展示`;
  return pptx;
}

function renderCover(pptx: PptxGenJS, deck: CaseDeckModel) {
  const s = pptx.addSlide();
  s.background = { color: COLOR.bg };
  s.addShape(pptx.ShapeType.rect, { x: 0, y: 0, w: 0.34, h: H, fill: { color: COLOR.deep }, line: { color: COLOR.deep, width: 0 } });
  s.addShape(pptx.ShapeType.roundRect, { x: W - 4.6, y: -1.3, w: 4.4, h: 4.4, fill: { color: COLOR.soft }, line: { color: COLOR.soft, width: 0 }, rectRadius: 0.32 });
  s.addShape(pptx.ShapeType.roundRect, { x: W - 3.3, y: 1.5, w: 3.1, h: 3.1, fill: { color: 'F3F9F6' }, line: { color: COLOR.line, width: 1 }, rectRadius: 0.24 });
  s.addShape(pptx.ShapeType.roundRect, { x: 1.0, y: 1.22, w: 2.4, h: 0.42, fill: { color: COLOR.soft }, line: { color: COLOR.soft, width: 0 }, rectRadius: 0.21 });
  s.addText(`${deck.topicLabel}病例分享`, { x: 1.0, y: 1.22, w: 2.4, h: 0.42, fontSize: 11, bold: true, color: COLOR.brand, align: 'center', valign: 'middle', fontFace: FONT });
  s.addText(deck.title, { x: 1.0, y: 1.92, w: 9.4, h: 1.7, fontSize: 40, bold: true, color: COLOR.deep, fontFace: FONT, fit: 'shrink', valign: 'top', margin: 0 });
  s.addText(deck.subtitle, { x: 1.0, y: 3.7, w: 9.4, h: 0.4, fontSize: 15, color: COLOR.muted, fontFace: FONT, margin: 0 });
  s.addShape(pptx.ShapeType.rect, { x: 1.0, y: 4.32, w: 1.6, h: 0.055, fill: { color: COLOR.brand }, line: { color: COLOR.brand, width: 0 } });
  s.addText(deck.slides[0]?.blocks[0]?.text ?? '', { x: 1.0, y: 4.6, w: 9.4, h: 0.42, fontSize: 16, color: COLOR.text, fontFace: FONT, margin: 0 });
  s.addText(`${deck.presenter}　｜　${deck.organization}`, { x: 1.0, y: 6.2, w: 8.4, h: 0.34, fontSize: 13, bold: true, color: COLOR.deep, fontFace: FONT, margin: 0 });
  s.addText(deck.presentationDate, { x: 1.0, y: 6.58, w: 8.4, h: 0.3, fontSize: 11, color: COLOR.muted, fontFace: FONT, margin: 0 });
  s.addText('仅供临床病例讨论 · 患者信息按设置脱敏', { x: W - 5.0, y: H - 0.62, w: 4.3, h: 0.3, fontSize: 9, color: COLOR.muted, align: 'right', fontFace: FONT, margin: 0 });
}

interface SlideChrome {
  subtitleBottom: number;
}

function contentSlide(pptx: PptxGenJS, deck: CaseDeckModel, slide: CaseDeckSlide, index: number, total: number): { slide: PptxGenJS.Slide; chrome: SlideChrome } {
  const s = pptx.addSlide();
  s.background = { color: COLOR.bg };
  s.addShape(pptx.ShapeType.rect, { x: 0, y: 0, w: W, h: 0.14, fill: { color: COLOR.brand }, line: { color: COLOR.brand, width: 0 } });
  s.addText(`${deck.topicLabel}病例展示`, { x: M, y: 0.28, w: 5, h: 0.28, fontSize: 10, color: COLOR.muted, fontFace: FONT, margin: 0 });
  s.addText(deck.organization, { x: W - M - 4, y: 0.28, w: 4, h: 0.28, fontSize: 10, color: COLOR.muted, align: 'right', fontFace: FONT, margin: 0 });
  s.addText(clipped(slide.title, 40), { x: M, y: 0.6, w: W - M * 2, h: 0.66, fontSize: 26, bold: true, color: COLOR.deep, fontFace: FONT, fit: 'shrink', valign: 'middle', margin: 0 });
  s.addShape(pptx.ShapeType.rect, { x: M, y: 1.32, w: 1.05, h: 0.055, fill: { color: COLOR.brand }, line: { color: COLOR.brand, width: 0 } });
  let subtitleBottom = 1.42;
  if (slide.subtitle) {
    s.addText(clipped(slide.subtitle, 90), { x: M, y: 1.42, w: W - M * 2, h: 0.3, fontSize: 10, color: COLOR.muted, fontFace: FONT, margin: 0 });
    subtitleBottom = 1.76;
  }
  s.addText('本资料仅用于临床病例讨论；空白表示尚未登记，不作为疗效结论。', { x: M, y: H - 0.48, w: W - M * 2 - 1.2, h: 0.3, fontSize: 8.5, color: COLOR.muted, fontFace: FONT, margin: 0 });
  s.addText(`${index + 1} / ${total}`, { x: W - M - 1, y: H - 0.48, w: 1, h: 0.3, fontSize: 8.5, color: COLOR.muted, align: 'right', fontFace: FONT, margin: 0 });
  return { slide: s, chrome: { subtitleBottom } };
}

function renderBlocks(s: PptxGenJS.Slide, blocks: CaseDeckTextBlock[], area: { x: number; y: number; w: number; h: number }, baseFontSize = 13) {
  const items = blocks.filter((block) => block.text.trim() || block.label.trim());
  if (!items.length) return;
  const heights = items.map((block) => {
    const lines = Math.max(1, Math.ceil(clipped(block.text, 1000).length / 42));
    return 0.3 + lines * (baseFontSize >= 14 ? 0.34 : 0.3) + 0.16;
  });
  const totalHeight = heights.reduce((sum, value) => sum + value, 0);
  const scale = totalHeight > area.h ? area.h / totalHeight : 1;
  const fontSize = scale < 0.82 ? Math.max(9.5, baseFontSize - 2) : baseFontSize;
  let y = area.y;
  items.forEach((block, i) => {
    const height = heights[i] * scale;
    const rich: PptxGenJS.TextProps[] = [];
    if (block.label) {
      rich.push({ text: `${block.label}\n`, options: { fontSize: Math.max(9, fontSize - 3), bold: true, color: COLOR.brand, fontFace: FONT } });
    }
    rich.push({
      text: block.text ? clipped(block.text, 900) : '（未记录）',
      options: { fontSize: block.text ? fontSize : Math.max(9, fontSize - 2), color: block.text ? COLOR.text : COLOR.muted, fontFace: FONT },
    });
    s.addText(rich, { x: area.x, y, w: area.w, h: height, valign: 'top', lineSpacingMultiple: 1.32, fit: 'shrink', margin: 0 });
    y += height;
  });
}

function renderStatCards(s: PptxGenJS.Slide, stats: CaseDeckStat[], top: number): number {
  if (!stats.length) return top;
  const gap = 0.22;
  const width = (W - M * 2 - gap * (stats.length - 1)) / stats.length;
  stats.forEach((stat, index) => {
    const x = M + index * (width + gap);
    s.addShape('roundRect', { x, y: top, w: width, h: 1.05, fill: { color: COLOR.panel }, line: { color: COLOR.line, width: 1 }, rectRadius: 0.06 });
    s.addText([
      { text: stat.value, options: { fontSize: 22, bold: true, color: COLOR.deep, fontFace: FONT } },
      ...(stat.unit ? [{ text: ` ${stat.unit}`, options: { fontSize: 10.5, color: COLOR.muted, fontFace: FONT } }] : []),
    ], { x: x + 0.18, y: top + 0.12, w: width - 0.36, h: 0.48, valign: 'middle', margin: 0 });
    s.addText(stat.label, { x: x + 0.18, y: top + 0.62, w: width - 0.36, h: 0.3, fontSize: 9.5, color: COLOR.muted, fontFace: FONT, margin: 0 });
  });
  return top + 1.05;
}

function renderTimeline(s: PptxGenJS.Slide, slide: CaseDeckSlide, top: number) {
  if (!slide.table) return;
  const header = slide.table.headers.map((text) => ({
    text,
    options: { bold: true, color: COLOR.deep, fill: { color: COLOR.soft }, fontSize: 10.5, fontFace: FONT },
  }));
  const body = slide.table.rows.map((row) => row.map((text) => ({
    text, options: { fontSize: 9.5, color: COLOR.text, fontFace: FONT },
  })));
  s.addTable([header, ...body], {
    x: M, y: top, w: W - M * 2,
    colW: [1.45, 1.3, 4.45, 4.65],
    border: { type: 'solid', color: COLOR.line, pt: 0.75 },
    fontFace: FONT,
    valign: 'middle',
    margin: 0.07,
    autoPage: false,
  });
}

function renderPlaceholder(s: PptxGenJS.Slide, text: string, x: number, y: number, w: number, h: number) {
  s.addShape('roundRect', { x, y, w, h, fill: { color: COLOR.panel }, line: { color: COLOR.line, width: 1, dashType: 'dash' }, rectRadius: 0.06 });
  s.addText(text, { x: x + 0.3, y: y + h / 2 - 0.35, w: w - 0.6, h: 0.7, fontSize: 11, color: COLOR.muted, align: 'center', valign: 'middle', fontFace: FONT, fit: 'shrink' });
}

function renderComparison(s: PptxGenJS.Slide, slide: CaseDeckSlide, top: number, images: Map<string, DeckImage>) {
  const gap = 0.3;
  const width = (W - M * 2 - gap) / 2;
  const height = H - 0.7 - top;
  [0, 1].forEach((index) => {
    const x = M + index * (width + gap);
    s.addShape('roundRect', { x, y: top, w: width, h: height, fill: { color: COLOR.panel }, line: { color: COLOR.line, width: 1 }, rectRadius: 0.06 });
    s.addShape('roundRect', { x: x + 0.18, y: top + 0.16, w: 1.62, h: 0.34, fill: { color: index === 0 ? COLOR.muted : COLOR.brand }, line: { color: index === 0 ? COLOR.muted : COLOR.brand, width: 0 }, rectRadius: 0.17 });
    s.addText(index === 0 ? 'A · 术前 / 对照' : 'B · 术后 / 复查', { x: x + 0.18, y: top + 0.16, w: 1.62, h: 0.34, fontSize: 9.5, bold: true, color: 'FFFFFF', align: 'center', valign: 'middle', fontFace: FONT, margin: 0 });
    const boxX = x + 0.18;
    const boxY = top + 0.62;
    const boxW = width - 0.36;
    const boxH = height - 1.34;
    const assetId = slide.assetIds[index];
    const image = assetId ? images.get(assetId) : undefined;
    if (image) {
      s.addImage({ data: image.dataUrl, x: boxX, y: boxY, w: boxW, h: boxH, sizing: { type: 'contain', w: boxW, h: boxH } });
    } else {
      renderPlaceholder(s, '该侧暂无可用影像', boxX, boxY, boxW, boxH);
    }
    s.addText(clipped(slide.blocks[index]?.text ?? '未选择影像', 60), { x: boxX, y: top + height - 0.66, w: boxW, h: 0.52, fontSize: 9.5, color: COLOR.muted, fontFace: FONT, fit: 'shrink', margin: 0 });
  });
}

function renderImageGrid(s: PptxGenJS.Slide, slide: CaseDeckSlide, top: number, images: Map<string, DeckImage>, assets: Map<string, ClinicalAsset>) {
  const ids = slide.assetIds.slice(0, 4);
  if (!ids.length) {
    renderPlaceholder(s, slide.emptyHint || '暂无可嵌入的图片影像', M, top, W - M * 2, 3.4);
    return;
  }
  const gap = 0.26;
  const cellW = (W - M * 2 - gap) / 2;
  const cellH = (H - 0.75 - top - gap) / 2;
  ids.forEach((id, index) => {
    const col = index % 2;
    const row = Math.floor(index / 2);
    const x = M + col * (cellW + gap);
    const y = top + row * (cellH + gap);
    s.addShape('roundRect', { x, y, w: cellW, h: cellH, fill: { color: COLOR.panel }, line: { color: COLOR.line, width: 1 }, rectRadius: 0.05 });
    const image = images.get(id);
    const asset = assets.get(id);
    const imageH = cellH - 0.42;
    if (image) {
      s.addImage({ data: image.dataUrl, x: x + 0.12, y: y + 0.1, w: cellW - 0.24, h: imageH, sizing: { type: 'contain', w: cellW - 0.24, h: imageH } });
    } else {
      renderPlaceholder(s, '影像文件无法嵌入', x + 0.12, y + 0.1, cellW - 0.24, imageH);
    }
    const caption = asset ? `${formatDate(asset.examinedAt)}｜${asset.title}` : '未命名影像';
    s.addText(clipped(caption, 46), { x: x + 0.14, y: y + cellH - 0.32, w: cellW - 0.28, h: 0.26, fontSize: 9, color: COLOR.muted, fontFace: FONT, margin: 0 });
  });
}

function renderSlide(
  pptx: PptxGenJS,
  deck: CaseDeckModel,
  slide: CaseDeckSlide,
  index: number,
  total: number,
  images: Map<string, DeckImage>,
  assets: Map<string, ClinicalAsset>,
) {
  const { slide: s, chrome } = contentSlide(pptx, deck, slide, index, total);
  const top = chrome.subtitleBottom + 0.18;
  const contentHeight = H - 0.68 - top;
  switch (slide.kind) {
    case 'overview': {
      const afterStats = renderStatCards(s, slide.stats ?? [], top);
      renderBlocks(s, slide.blocks, { x: M, y: afterStats + 0.26, w: W - M * 2, h: H - 0.75 - (afterStats + 0.26) }, 12.5);
      break;
    }
    case 'stats': {
      const afterStats = renderStatCards(s, slide.stats ?? [], top);
      renderBlocks(s, slide.blocks, { x: M, y: afterStats + 0.26, w: W - M * 2, h: H - 0.75 - (afterStats + 0.26) }, 12.5);
      break;
    }
    case 'timeline':
      renderTimeline(s, slide, top);
      break;
    case 'comparison':
      renderComparison(s, slide, top, images);
      break;
    case 'images':
      renderImageGrid(s, slide, top, images, assets);
      break;
    case 'closing':
      renderBlocks(s, slide.blocks, { x: M, y: top, w: W - M * 2, h: contentHeight }, 13.5);
      break;
    default: {
      const filled = slide.blocks.some((block) => block.text.trim());
      if (!filled) {
        renderPlaceholder(s, slide.emptyHint || '本页暂无记录内容', M, top, W - M * 2, Math.min(3, contentHeight));
      } else {
        renderBlocks(s, slide.blocks, { x: M, y: top, w: W - M * 2, h: contentHeight }, 13);
      }
      break;
    }
  }
}

export async function exportCaseDeckPptx(input: {
  deck: CaseDeckModel;
  assets: ClinicalAsset[];
  fileName: string;
}): Promise<{ blob: Blob; fileName: string }> {
  const { deck, assets } = input;
  const slides = enabledSlides(deck);
  const assetMap = new Map(assets.map((asset) => [asset.id, asset]));
  const usedIds = new Set(slides.flatMap((slide) => slide.assetIds));
  const images = new Map<string, DeckImage>();
  for (const id of usedIds) {
    const asset = assetMap.get(id);
    if (!asset) continue;
    const image = await loadDeckImage(asset);
    if (image) images.set(id, image);
  }
  const pptx = createPresentation(deck);
  slides.forEach((slide, index) => {
    if (slide.kind === 'cover') {
      renderCover(pptx, deck);
      return;
    }
    renderSlide(pptx, deck, slide, index, slides.length, images, assetMap);
  });
  const blob = await pptx.write({ outputType: 'blob', compression: true }) as Blob;
  return { blob, fileName: input.fileName };
}
