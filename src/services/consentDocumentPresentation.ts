/** 同意书阅读视图的轻量结构化解析；只用于展示，不回写或改变原始正文。 */

export interface ConsentPatientField {
  label: string;
  value: string;
  /** 字段在原始行内的位置，仅用于排序。 */
  order?: number;
}

export type ConsentDocumentBlock =
  | { type: 'heading'; text: string }
  | { type: 'clause'; number: string; text: string }
  | { type: 'paragraph'; text: string };

export interface ConsentDocumentViewModel {
  fields: ConsentPatientField[];
  blocks: ConsentDocumentBlock[];
  signatures: string[];
  wordCount: number;
}

const FIELD_LABELS = ['姓名', '性别', '出生日期', '病例编号', '诊断', '身份证号码'] as const;
const SIGNATURE_PATTERN = /(客户签名|患者签名|法定监护人|监护人|医师签名|医生签名|本人签名|授权代理人|与患者关系|签名日期|联系方式|日期)\s*[：:]/;
const SECTION_WORDS = /^(潜在风险和对策|患者知情选择|重要申明|重要声明|补充说明|健康维护|品质保障|治疗程序|疾病介绍和治疗建议|术后注意事项|注意事项|治疗目的|替代方案|风险与并发症)$/;

function compact(value: string) {
  return value.replace(/\s+/g, '');
}

function isMeaningfulPreamble(line: string) {
  const chineseCount = (line.match(/[\u4e00-\u9fa5]/g) ?? []).length;
  return line.length >= 24 && chineseCount >= 10;
}

function isDocumentStart(line: string) {
  return /姓名\s*[：:]|病例编号\s*[：:]|尊敬的(客户|患者|家长)|一[、.．]|正畸治疗中需了解/.test(line);
}

/** OCR 页眉常出现零散乱码；只在正文开始前隐藏明显短噪声，正文和原文视图不删除。 */
function trimOcrPreamble(lines: string[], title: string, isOcr: boolean) {
  if (!isOcr) return lines;
  const result: string[] = [];
  let started = false;
  for (const line of lines) {
    if (!started) {
      if (!isDocumentStart(line) && !isMeaningfulPreamble(line)) continue;
      started = true;
    }
    if (result.length < 6 && line.length <= title.length + 16 && compact(line).includes(compact(title))) continue;
    result.push(line);
  }
  return result.length ? result : lines;
}

function parseFields(line: string): ConsentPatientField[] {
  if (line.length > 220 || !FIELD_LABELS.some((label) => line.includes(label))) return [];
  const fields: ConsentPatientField[] = [];
  for (const label of FIELD_LABELS) {
    const match = line.match(new RegExp(`${label}\\s*[：:]\\s*([^]*?)(?=\\s*(?:${FIELD_LABELS.join('|')}|联系方式|日期|客户签名|医师签名)\\s*[：:]|$)`));
    if (!match) continue;
    const raw = match[1]?.trim() ?? '';
    // 模板中的下划线只是填写位；OCR 噪声不在这里当作患者资料展示。
    const value = /^[_－—\s]*$/.test(raw) ? '' : raw.replace(/^[_－—\s]+|[_－—\s]+$/g, '').slice(0, 40);
    fields.push({ label, value, order: match.index ?? 0 });
  }
  return fields;
}

function isSignatureLine(line: string) {
  return line.length <= 120 && SIGNATURE_PATTERN.test(line)
    && !/如果|如患者|请您|我已|本人已经|同意将/.test(line);
}

export function parseConsentDocument(
  content: string,
  options: { title: string; isOcr?: boolean },
): ConsentDocumentViewModel {
  const rawLines = content.replace(/\r\n?/g, '\n').split('\n').map((line) => line.trim()).filter(Boolean);
  const lines = trimOcrPreamble(rawLines, options.title, !!options.isOcr);
  const fields: ConsentPatientField[] = [];
  const signatures: string[] = [];
  const blocks: ConsentDocumentBlock[] = [];

  for (const line of lines) {
    const parsedFields = parseFields(line);
    if (parsedFields.length) {
      fields.push(...parsedFields);
      // OCR 常把联系方式、日期与患者基本信息排在同一行，拆出后半段签署信息。
      const signatureStart = line.search(/(客户签名|患者签名|医师签名|医生签名|联系方式|(?<!出生)日期)\s*[：:]?/);
      if (signatureStart >= 0) signatures.push(line.slice(signatureStart));
      continue;
    }
    if (isSignatureLine(line)) {
      signatures.push(line);
      continue;
    }
    if (line.length <= 38 && (
      /^[一二三四五六七八九十]+[、.．]\s*/.test(line)
      || /^\d{1,2}\s*[、.．]\s*[^，。；]{2,28}$/.test(line)
      || SECTION_WORDS.test(line.replace(/\s+/g, ''))
    )) {
      blocks.push({ type: 'heading', text: line });
      continue;
    }
    const clause = line.match(/^(\d{1,2})\s*[、.．]\s*(.+)$/);
    if (clause) {
      blocks.push({ type: 'clause', number: clause[1], text: clause[2] });
      continue;
    }
    blocks.push({ type: 'paragraph', text: line });
  }

  const uniqueFields = fields
    .filter((field, index) => fields.findIndex((item) => item.label === field.label) === index)
    .sort((a, b) => {
      const lineA = rawLines.findIndex((line) => line.includes(a.label));
      const lineB = rawLines.findIndex((line) => line.includes(b.label));
      return lineA - lineB || (a.order ?? 0) - (b.order ?? 0);
    });
  return {
    fields: uniqueFields,
    blocks,
    signatures,
    wordCount: content.replace(/\s+/g, '').length,
  };
}
