import { describe, expect, it } from 'vitest';
import type { TaxPolicy } from '@/domain/taxAnalysis';
import {
  extractPolicyRules, htmlToPolicyText, isOfficialPolicyUrl, verifyPolicyMarkers,
} from './taxPolicyService';

const policy = (patch: Partial<TaxPolicy> = {}): TaxPolicy => ({
  id: 'vat', tenantId: 't', clinicId: 'c', createdAt: '', updatedAt: '', syncVersion: 1,
  title: '测试政策', documentNo: '2026年第10号', issuer: '税务总局', category: 'VAT',
  url: 'https://fgk.chinatax.gov.cn/test', summary: '', official: true,
  verificationMode: 'CLAUSES', verificationMarkers: ['2026年第10号', '起征点为月销售额10万元'],
  rules: { monthlyVatThresholdFen: 10_000_000, quarterlyVatThresholdFen: 30_000_000, smallScaleLevyPercent: 1 },
  status: 'VERIFIED', ...patch,
});

describe('政策来源与正文解析', () => {
  it('只接受允许域名的官方HTTPS链接', () => {
    expect(isOfficialPolicyUrl('https://www.chinatax.gov.cn/chinatax/test.html')).toBe(true);
    expect(isOfficialPolicyUrl('https://fgk.chinatax.gov.cn/zcfgk/test')).toBe(true);
    expect(isOfficialPolicyUrl('https://example.com/chinatax.gov.cn')).toBe(false);
    expect(isOfficialPolicyUrl('http://www.gov.cn/test')).toBe(false);
    expect(isOfficialPolicyUrl('https://www.gov.cn.evil.example/test')).toBe(false);
  });

  it('去除脚本和标签，提取起征点、征收率与医疗免税定位词', () => {
    const html = `<html><script>var x=1</script><style>.a{}</style><body><h1>2026年第10号</h1>
      <p>以一个月为一个计税期间的，起征点为月销售额10万元。以一个季度为一个计税期间的，起征点为季度销售额30万元。</p>
      <p>依照3%征收率减按1%征收率征收增值税。</p>
      <p>医疗机构提供的医疗服务免征增值税，营利性美容医疗机构除外。</p></body></html>`;
    const text = htmlToPolicyText(html);
    expect(text).not.toContain('var x');
    expect(text).toContain('2026年第10号');
    expect(verifyPolicyMarkers(policy(), text)).toBe(true);
    const extracted = extractPolicyRules(policy(), text);
    expect(extracted.missing).toEqual([]);
    expect(extracted.rules.monthlyVatThresholdFen).toBe(10_000_000);
    expect(extracted.rules.quarterlyVatThresholdFen).toBe(30_000_000);
    expect(extracted.rules.smallScaleLevyPercent).toBe(1);
  });

  it('关键条款缺失时明确失败，不返回默认规则或猜测值', () => {
    const text = '2026年第10号 这是一份网页改版后的目录，没有具体条款。';
    const extracted = extractPolicyRules(policy(), text);
    expect(extracted.missing.length).toBe(3);
    expect(extracted.rules.monthlyVatThresholdFen).toBeUndefined();
    expect(verifyPolicyMarkers(policy(), text)).toBe(false);
  });

  it('收入扣除限额按原文数值提取', () => {
    const eit = policy({
      rules: { entertainmentDeductPercent: 60, entertainmentRevenueCapPermille: 5, advertisingDeductPercent: 15, welfareDeductPercent: 14 },
    });
    const text = '第四十三条 企业发生的与生产经营活动有关的业务招待费支出，按照发生额的60%扣除，但最高不得超过当年销售（营业）收入的5‰。第四十四条 广告费和业务宣传费支出，不超过当年销售（营业）收入15%的部分准予扣除。第四十条 职工福利费支出，不超过工资薪金总额14%的部分准予扣除。';
    const result = extractPolicyRules(eit, text);
    expect(result.missing).toEqual([]);
    expect(result.rules).toMatchObject({ entertainmentDeductPercent: 60, entertainmentRevenueCapPermille: 5, advertisingDeductPercent: 15, welfareDeductPercent: 14 });
  });
});
