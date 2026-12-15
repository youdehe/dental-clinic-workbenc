import { db } from '@/data/db';
import { AI_THEME_SETTINGS_META_KEY, normalizeChatCompletionsEndpoint, parseAiThemeSettings } from './aiThemeService';
import { BusinessError, requireActor } from './repository';
import { parseLabPriceVisionResponse, type LabPriceImportRow } from './labPriceImportService';

const REQUEST_TIMEOUT_MS = 90_000;
const MAX_IMAGE_BYTES = 15 * 1024 * 1024;
const MAX_IMAGE_EDGE = 2400;

const VISION_PROMPT = `你是口腔加工厂价格表识别助手。请只读取图片中真实存在的“产品 / 项目名称、单价、单位、备注”，输出一个 JSON 对象，不要输出 Markdown、解释或推理过程。
格式：{"rows":[{"itemName":"氧化锆全冠","priceYuan":"800.00","unit":"颗","note":"氧化锆","sourceRow":1,"confidence":"high"}]}
规则：
1. 每行对应一个产品，不要把表头、公司名称、电话、标题、分类标题当成产品。
2. 价格必须是图片中该行的人民币数字，不要计算折扣、不要推测缺失价格、不要把其他列的数字当单价。
3. 看不清、区间价、多规格共用一个价格或无法确认时，priceYuan 返回空字符串，confidence 设为 low，并在 issue 中用简短中文说明。
4. 单位看不清时返回“颗”，并将 confidence 设为 low；备注只取该行与材料、工艺、规格有关的内容。
5. sourceRow 填图片中从上到下的价格行序号（从 1 开始）；最多返回 500 行，不得增加图片中不存在的项目。`;

interface ImageDimensions {
  width: number;
  height: number;
}

function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error('图片无法读取，请重新选择清晰的 JPG / PNG / WebP 图片。'));
    image.src = url;
  });
}

async function fileToDataUrl(file: File): Promise<string> {
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) {
    throw new BusinessError('LAB_PRICE_IMAGE_FORMAT', '请选择 JPG、PNG 或 WebP 价格表图片。');
  }
  if (file.size > MAX_IMAGE_BYTES) throw new BusinessError('LAB_PRICE_IMAGE_SIZE', '单张图片不能超过 15MB。');
  const originalUrl = URL.createObjectURL(file);
  try {
    const image = await loadImage(originalUrl);
    const dimensions: ImageDimensions = { width: image.naturalWidth, height: image.naturalHeight };
    if (!dimensions.width || !dimensions.height) throw new Error('图片尺寸无效，请重新选择。');
    const scale = Math.min(1, MAX_IMAGE_EDGE / Math.max(dimensions.width, dimensions.height));
    const width = Math.max(1, Math.round(dimensions.width * scale));
    const height = Math.max(1, Math.round(dimensions.height * scale));
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext('2d');
    if (!context) {
      const reader = new FileReader();
      return await new Promise<string>((resolve, reject) => {
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = () => reject(new Error('图片读取失败，请重试。'));
        reader.readAsDataURL(file);
      });
    }
    context.fillStyle = '#ffffff';
    context.fillRect(0, 0, width, height);
    context.imageSmoothingEnabled = true;
    context.imageSmoothingQuality = 'high';
    context.drawImage(image, 0, 0, width, height);
    return canvas.toDataURL('image/jpeg', 0.88);
  } finally {
    URL.revokeObjectURL(originalUrl);
  }
}

async function readProvider(actorId: string) {
  await requireActor(actorId);
  const settings = parseAiThemeSettings((await db.meta.get(AI_THEME_SETTINGS_META_KEY))?.value);
  const provider = settings.provider;
  const endpoint = normalizeChatCompletionsEndpoint(provider.endpoint);
  if (!provider.model.trim()) throw new Error('请先在“AI 配置”中填写支持图片输入的模型名称。');
  if (!provider.apiKey && endpoint.startsWith('https://')) {
    throw new Error('尚未配置 AI Key。请由管理员在“AI 配置”中填写支持视觉识别的模型和密钥。');
  }
  return { ...provider, endpoint };
}

function responseText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content.map((part) => {
      if (typeof part === 'string') return part;
      if (part && typeof part === 'object' && typeof (part as { text?: unknown }).text === 'string') {
        return (part as { text: string }).text;
      }
      return '';
    }).join('');
  }
  return '';
}

export async function recognizeLabPriceImage(file: File, actorId: string): Promise<LabPriceImportRow[]> {
  const provider = await readProvider(actorId);
  const dataUrl = await fileToDataUrl(file);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const response = await fetch(provider.endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(provider.apiKey ? { Authorization: `Bearer ${provider.apiKey}` } : {}),
      },
      body: JSON.stringify({
        model: provider.model,
        messages: [{
          role: 'user',
          content: [
            { type: 'text', text: VISION_PROMPT },
            { type: 'image_url', image_url: { url: dataUrl, detail: 'high' } },
          ],
        }],
        temperature: 0.1,
        max_tokens: 8000,
        stream: false,
      }),
      signal: controller.signal,
    });
    if (!response.ok) {
      if (response.status === 400 || response.status === 404) {
        throw new Error('AI 服务拒绝了图片识别请求。请确认模型支持图片输入，并检查模型名称与接口地址。');
      }
      if (response.status === 401 || response.status === 403) throw new Error('AI 鉴权失败，请由管理员检查 API Key 和模型权限。');
      if (response.status === 429) throw new Error('AI 请求受限或额度不足，请稍后重试，或改用 Excel / 粘贴导入。');
      throw new Error(`AI 识别服务返回 HTTP ${response.status}，请稍后重试或改用文件导入。`);
    }
    const payload = await response.json() as { choices?: Array<{ message?: { content?: unknown } }> };
    const content = responseText(payload.choices?.[0]?.message?.content);
    if (!content.trim()) throw new Error('AI 没有返回识别内容，请重试或改用清晰图片 / 文件导入。');
    return parseLabPriceVisionResponse(content);
  } catch (error) {
    if (error instanceof Error && (
      error.message.startsWith('AI ')
      || error.message.includes('模型')
      || error.message.includes('API Key')
      || error.message.includes('HTTP')
    )) throw error;
    if (error instanceof DOMException && error.name === 'AbortError') {
      throw new Error('图片识别超过 90 秒，请改用更清晰的近景图片、拆分价格表，或使用 Excel 导入。');
    }
    throw new Error('无法连接 AI 识别服务，请检查网络、CORS 限制或本机模型服务；也可以改用 Excel / CSV 导入。');
  } finally {
    clearTimeout(timer);
  }
}
