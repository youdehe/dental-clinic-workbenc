import { describe, expect, it } from 'vitest';
import { parseConsentDocument } from './consentDocumentPresentation';

describe('consentDocumentPresentation', () => {
  it('分离患者基本信息、治疗条款与签署信息，不丢弃原文行', () => {
    const raw = [
      '牙世佳口腔 页眉噪声',
      '拔牙知情同意书',
      '姓名：____ 性别：____ 出生日期：____',
      '病例编号：____ 身份证号码：____ 诊断：____',
      '尊敬的患者在进行牙齿拔除前请注意：',
      '潜在风险和对策',
      '1. 对局麻药是否过敏（口是，口否）',
      '2. 是否有其他药物过敏史',
      '客户签名（监护人）：________ 联系方式：________ 日期：________',
      '医师签名：________ 日期：________',
    ].join('\n');
    const model = parseConsentDocument(raw, { title: '拔牙知情同意书', isOcr: true });
    expect(model.fields.map((field) => field.label)).toEqual(['姓名', '性别', '出生日期', '病例编号', '身份证号码', '诊断']);
    expect(model.blocks.some((block) => block.type === 'heading' && block.text === '潜在风险和对策')).toBe(true);
    // 第 2 条较短，按排版规则显示为小节标题；两条原文都必须保留。
    expect(model.blocks.filter((block) => block.type === 'clause')).toHaveLength(1);
    expect(model.blocks.some((block) => block.text.includes('是否有其他药物过敏史'))).toBe(true);
    expect(model.signatures.join('\n')).toContain('客户签名');
    expect(model.signatures.join('\n')).toContain('联系方式');
    expect(model.signatures.join('\n')).toContain('医师签名');
  });

  it('非 OCR 文本不做页眉噪声删除，保留原始段落', () => {
    const raw = '机构名称\n第一条风险告知\n患者签字：________';
    const model = parseConsentDocument(raw, { title: '治疗同意书' });
    expect(model.blocks.some((block) => block.type === 'paragraph' && block.text === '机构名称')).toBe(true);
  });
});
