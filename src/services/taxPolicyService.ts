import { db } from '@/data/db';
import type { TaxPolicy, TaxPolicyRuleValues } from '@/domain/taxAnalysis';
import { baseFields, BusinessError, requireActor } from './repository';
import { hasPermission } from '@/domain/permissions';
import { createId, nowIso, sha256 } from './id';
import { recordAudit } from './audit';

/** 只允许公开官方政策域名；重定向后的最终地址也会再次校验。 */
export const OFFICIAL_POLICY_HOSTS = [
  'chinatax.gov.cn', 'mof.gov.cn', 'gov.cn', 'npc.gov.cn', 'moj.gov.cn', 'henan.chinatax.gov.cn',
];

export function isOfficialPolicyUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && OFFICIAL_POLICY_HOSTS.some((domain) => (
      url.hostname === domain || url.hostname.endsWith(`.${domain}`)
    )) && !url.username && !url.password;
  } catch { return false; }
}

type PolicySeed = Omit<TaxPolicy,
  'tenantId' | 'clinicId' | 'createdAt' | 'updatedAt' | 'syncVersion' | 'deletedAt'
  | 'status' | 'adoptedAt' | 'verificationMode'
> & {
  verificationMode?: TaxPolicy['verificationMode'];
};

const SEED_DATE = '2026-12-15T00:00:00.000Z';

const POLICY_SEEDS: PolicySeed[] = [
  {
    id: 'vat-law', title: '中华人民共和国增值税法', documentNo: '中华人民共和国主席令第四十一号',
    issuer: '全国人民代表大会常务委员会', category: 'VAT', publishedAt: '2024-12-25', effectiveFrom: '2026-01-01',
    url: 'https://www.npc.gov.cn/c2/c30834/202412/t20241225_442038.html',
    summary: '规定增值税纳税人、征税范围、税率、免税项目及小规模纳税人标准。第九条明确小规模纳税人年应征增值税销售额标准为 500 万元。',
    official: true, verificationMode: 'CLAUSES',
    verificationMarkers: ['中华人民共和国增值税法', '年应征增值税销售额未超过五百万元'],
    rules: { smallScaleRollingStandardFen: 500_000_000 },
  },
  {
    id: 'vat-2026-10', title: '财政部 税务总局关于增值税法施行后增值税优惠政策衔接事项的公告',
    documentNo: '财政部 税务总局公告2026年第10号', issuer: '财政部、国家税务总局', category: 'VAT',
    publishedAt: '2026-01-31', effectiveFrom: '2026-01-01',
    url: 'https://fgk.chinatax.gov.cn/zcfgk/c102416/c5247434/content.html',
    summary: '明确 2026—2027 年小规模纳税人按月 10 万元、按季 30 万元起征点，部分 3% 应税交易减按 1%，以及医疗机构医疗服务免税等衔接政策。',
    official: true, verificationMode: 'CLAUSES',
    verificationMarkers: ['2026年第10号', '起征点为月销售额10万元', '医疗机构提供的医疗服务免征增值税'],
    rules: { monthlyVatThresholdFen: 10_000_000, quarterlyVatThresholdFen: 30_000_000, smallScaleLevyPercent: 1 },
  },
  {
    id: 'vat-threshold-qa-2026', title: '季度销售额刚好30万元，究竟可享受免税优惠，还是需按1%征收率全额缴纳增值税？',
    documentNo: '河南税务纳税咨询答复（2026-04-22）', issuer: '国家税务总局河南省税务局', category: 'VAT',
    publishedAt: '2026-04-22', url: 'https://henan.chinatax.gov.cn/2026/04-27/133150.html',
    summary: '依据增值税法及2026年第10号公告：销售额未达到起征点免征，达到起征点全额计算缴纳；季度销售额达到或超过30万元，在不考虑其他优惠时应全额计税。该答复同时引用国家税务总局公告2026年第4号的发票与放弃减免规则。',
    official: true, verificationMode: 'CLAUSES',
    verificationMarkers: ['季度销售额刚好30万', '达到起征点的，依照增值税法规定全额计算缴纳增值税', '国家税务总局公告2026年第4号'],
    rules: {},
  },
  {
    id: 'medical-vat-qa', title: '医疗机构提供的医疗服务免征增值税优惠政策适用问题即问即答',
    documentNo: '税务总局政策问答（2026-04-29）', issuer: '国家税务总局货物和劳务税司', category: 'MEDICAL',
    publishedAt: '2026-04-29', url: 'https://www.chinatax.gov.cn/chinatax/c102414/c5249370/content.html',
    summary: '列明主体、医疗服务价格和《全国医疗服务价格项目规范》等正面条件，以及主体不符、营利性美容医疗机构、价格或项目不符等负面清单。',
    official: true, verificationMode: 'CLAUSES',
    verificationMarkers: ['医疗机构提供的医疗服务免征增值税', '营利性美容医疗机构', '全国医疗服务价格项目规范'],
    rules: {},
  },
  {
    id: 'small-micro-2023-12', title: '财政部 税务总局关于进一步支持小微企业和个体工商户发展有关税费政策的公告',
    documentNo: '财政部 税务总局公告2023年第12号', issuer: '财政部、国家税务总局', category: 'INCOME',
    publishedAt: '2023-08-02', effectiveFrom: '2023-01-01', effectiveTo: '2027-12-31',
    url: 'https://fgk.chinatax.gov.cn/zcfgk/c102416/c5210453/content.html',
    summary: '个体工商户年应纳税所得额不超过 200 万元部分减半征收个人所得税；小型微利企业减按 25% 计入应纳税所得额、按 20% 税率缴纳企业所得税；符合条件的小规模纳税人、小型微利企业和个体工商户可享“六税两费”减半。',
    official: true, verificationMode: 'CLAUSES',
    verificationMarkers: ['2023年第12号', '不超过200万元的部分，减半征收个人所得税', '年度应纳税所得额不超过300万元'],
    rules: {
      individualHalfCapFen: 200_000_000, smallProfitIncomeCapFen: 300_000_000,
      smallProfitIncludedPercent: 25, smallProfitRatePercent: 20,
    },
  },
  {
    id: 'individual-iit-law', title: '中华人民共和国个人所得税法', documentNo: '中华人民共和国主席令第九号（2018年修正）',
    issuer: '全国人民代表大会常务委员会', category: 'INCOME', publishedAt: '2018-08-31', effectiveFrom: '2019-01-01',
    url: 'https://fgk.chinatax.gov.cn/zcfgk/c100009/c5193028/content.html',
    summary: '经营所得适用 5%—35% 超额累进税率；以每一纳税年度收入总额减除成本、费用以及损失后的余额为应纳税所得额。',
    official: true, verificationMode: 'CLAUSES',
    verificationMarkers: ['中华人民共和国个人所得税法', '经营所得，适用百分之五至百分之三十五的超额累进税率'],
    rules: {},
  },
  {
    id: 'eit-law', title: '中华人民共和国企业所得税法', documentNo: '中华人民共和国主席令第六十三号（2018年修正）',
    issuer: '全国人民代表大会常务委员会', category: 'INCOME', publishedAt: '2018-12-29',
    url: 'https://fgk.chinatax.gov.cn/zcfgk/c100009/c5193018/content.html',
    summary: '企业所得税法定税率为 25%；个人独资企业、合伙企业不适用本法。符合条件的小型微利企业另有优惠规定。',
    official: true, verificationMode: 'CLAUSES',
    verificationMarkers: ['中华人民共和国企业所得税法', '企业所得税的税率为25'],
    rules: { eitStatutoryRatePercent: 25 },
  },
  {
    id: 'eit-implementation', title: '中华人民共和国企业所得税法实施条例', documentNo: '国务院令第512号（2024年修订）',
    issuer: '国务院', category: 'DEDUCTION', publishedAt: '2024-12-06',
    url: 'https://fgk.chinatax.gov.cn/zcfgk/c100010/c5194417/content.html',
    summary: '规定业务招待费按发生额 60% 扣除且不超过当年销售（营业）收入 5‰，一般广告费和业务宣传费不超过当年销售收入 15%，职工福利费不超过工资薪金总额 14% 等扣除口径。',
    official: true, verificationMode: 'CLAUSES',
    verificationMarkers: ['中华人民共和国企业所得税法实施条例', '业务招待费支出', '职工福利费支出'],
    rules: { entertainmentDeductPercent: 60, entertainmentRevenueCapPermille: 5, advertisingDeductPercent: 15, welfareDeductPercent: 14 },
  },
];

export async function ensureTaxPolicies(): Promise<void> {
  const existingIds = new Set(await db.taxPolicies.toCollection().primaryKeys());
  const missing = POLICY_SEEDS.filter((seed) => !existingIds.has(seed.id));
  if (!missing.length) return;
  const timestamp = nowIso();
  await db.taxPolicies.bulkPut(missing.map((seed) => ({
    ...seed,
    ...baseFields(),
    id: seed.id,
    verificationMode: seed.verificationMode ?? 'CLAUSES',
    status: 'UNVERIFIED' as const,
    adoptedAt: SEED_DATE,
    createdAt: timestamp,
    updatedAt: timestamp,
  })));
}

export function policySearchUrl(query = '医疗机构 医疗服务 增值税') {
  return `https://www.chinatax.gov.cn/search5/html/searchResult.html?siteCode=bm29000002&searchWord=${encodeURIComponent(query)}`;
}

interface DesktopPolicyBridge {
  fetchOfficialPolicy?: (url: string) => Promise<{ ok: boolean; finalUrl?: string; html?: string; error?: string }>;
}

async function fetchPolicyHtml(url: string): Promise<{ finalUrl: string; html: string }> {
  if (!isOfficialPolicyUrl(url)) throw new Error('仅允许访问税务总局、财政部、中国政府网、全国人大或司法部的 HTTPS 官方政策页面。');
  const bridge = (window as unknown as { clinicDesktop?: DesktopPolicyBridge }).clinicDesktop?.fetchOfficialPolicy;
  if (bridge) {
    const result = await bridge(url);
    if (!result.ok || !result.html || !result.finalUrl) throw new Error(result.error || '桌面端未能读取官方政策页面。');
    if (!isOfficialPolicyUrl(result.finalUrl)) throw new Error('页面跳转到了非官方允许域名，已停止读取。');
    if (result.html.length > 3_000_000) throw new Error('政策页面超过 3 MB，已停止解析；请打开官方原文核对。');
    return { finalUrl: result.finalUrl, html: result.html };
  }
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), 18_000);
  try {
    const response = await fetch(url, { signal: controller.signal, headers: { Accept: 'text/html' } });
    if (!response.ok) throw new Error(`官方网站返回 HTTP ${response.status}`);
    const finalUrl = response.url || url;
    if (!isOfficialPolicyUrl(finalUrl)) throw new Error('页面跳转到了非官方允许域名，已停止读取。');
    const html = await response.text();
    if (html.length > 3_000_000) throw new Error('政策页面超过 3 MB，已停止解析；请打开官方原文核对。');
    return { finalUrl, html };
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') throw new Error('连接官方网站超时，请稍后重试或打开原文核对。');
    if (error instanceof TypeError) throw new Error('浏览器因跨域限制未能读取官方页面。可使用桌面版更新，或点击原文手动核对；原有政策未改变。');
    throw error;
  } finally { window.clearTimeout(timer); }
}

/** 不依赖 DOM 的正文提取，便于测试；只做文本核对，不执行页面脚本。 */
export function htmlToPolicyText(html: string): string {
  return html
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(?:script|style|noscript)\b[\s\S]*?<\/(?:script|style|noscript)>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;|&#160;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/[　\s]+/g, ' ')
    .trim();
}

function compact(value: string) {
  return value.replace(/[\s　]/g, '').replaceAll('％', '%');
}

function numberInWan(value: string): number {
  return Math.round(Number(value) * 1_000_000);
}

const CHINESE_DIGITS: Record<string, number> = { 零: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };

/** 将“五百万”“三百万”等常见中文金额转换为分；无法识别时返回 NaN，触发人工复核。 */
function chineseAmountToFen(value: string): number {
  let total = 0;
  let section = 0;
  let digit = 0;
  for (const char of value) {
    if (char in CHINESE_DIGITS) { digit = CHINESE_DIGITS[char]; continue; }
    const unit = { 十: 10, 百: 100, 千: 1000 }[char as '十' | '百' | '千'];
    if (unit) { section += (digit || 1) * unit; digit = 0; continue; }
    if (char === '万') { total += (section + digit) * 10_000; section = 0; digit = 0; continue; }
    if (char === '亿') { total = (total + section + digit) * 100_000_000; section = 0; digit = 0; }
  }
  const yuan = (total + section + digit);
  return Number.isFinite(yuan) && yuan > 0 ? Math.round(yuan * 100) : Number.NaN;
}

const RULE_EXTRACTORS: Record<keyof TaxPolicyRuleValues, RegExp[]> = {
  monthlyVatThresholdFen: [/以一个月为一个计税期间的，起征点为月销售额\s*(\d+(?:\.\d+)?)\s*万元/],
  quarterlyVatThresholdFen: [/以一个季度为一个计税期间的，起征点为季度销售额\s*(\d+(?:\.\d+)?)\s*万元/],
  smallScaleRollingStandardFen: [/年应征增值税销售额未超过\s*(\d+(?:\.\d+)?)\s*万元/, /年应征增值税销售额未超过([零一二三四五六七八九十百千万亿两]+)元/],
  smallScaleLevyPercent: [/依照\s*3%\s*征收率减按\s*(\d+(?:\.\d+)?)\s*%/],
  smallProfitIncomeCapFen: [/同时符合年度应纳税所得额不超过\s*(\d+(?:\.\d+)?)\s*万元/, /小型微利企业[^。]{0,260}年度应纳税所得额不超过\s*(\d+(?:\.\d+)?)\s*万元/],
  smallProfitIncludedPercent: [/减按\s*(\d+(?:\.\d+)?)\s*%\s*计算应纳税所得额，按\s*(\d+(?:\.\d+)?)\s*%\s*的税率/],
  smallProfitRatePercent: [/减按\s*(\d+(?:\.\d+)?)\s*%\s*计算应纳税所得额，按\s*(\d+(?:\.\d+)?)\s*%\s*的税率/],
  individualHalfCapFen: [/个体工商户年应纳税所得额不超过\s*(\d+(?:\.\d+)?)\s*万元的部分，减半征收/],
  entertainmentDeductPercent: [/业务招待费支出，按照发生额的\s*(\d+(?:\.\d+)?)\s*%\s*扣除/],
  entertainmentRevenueCapPermille: [/业务招待费支出[\s\S]{0,240}?最高不得超过当年销售\s*[（(]\s*营业\s*[）)]\s*收入的\s*(\d+(?:\.\d+)?)\s*‰/],
  advertisingDeductPercent: [/广告费和业务宣传费支出[\s\S]{0,240}?不超过当年销售\s*[（(]\s*营业\s*[）)]\s*收入\s*(\d+(?:\.\d+)?)\s*%/],
  welfareDeductPercent: [/职工福利费支出，不超过工资薪金总额\s*(\d+(?:\.\d+)?)\s*%/],
  eitStatutoryRatePercent: [/企业所得税的税率为\s*(\d+(?:\.\d+)?)\s*%/],
};

/** 只提取该政策已定义的规则；关键规则找不到时返回错误，绝不以默认值冒充新抓取结果。 */
export function extractPolicyRules(policy: TaxPolicy, text: string): { rules: TaxPolicyRuleValues; missing: string[] } {
  const rules: TaxPolicyRuleValues = {};
  const missing: string[] = [];
  const body = compact(text);
  for (const key of Object.keys(policy.rules)) {
    const patterns = RULE_EXTRACTORS[key];
    if (!patterns) { missing.push(key); continue; }
    let matched = false;
    for (const pattern of patterns) {
      const match = pattern.exec(body);
      if (!match) continue;
      if (key === 'smallScaleRollingStandardFen' && /[零一二三四五六七八九十百千万亿两]/.test(match[1])) {
        rules[key] = chineseAmountToFen(match[1]);
      } else if (key.endsWith('Fen')) rules[key] = numberInWan(match[1]);
      else if (key === 'smallProfitRatePercent') rules[key] = Number(match[2]);
      else rules[key] = Number(match[1]);
      matched = true;
      break;
    }
    if (!matched) missing.push(key);
  }
  return { rules, missing };
}

export function verifyPolicyMarkers(policy: TaxPolicy, text: string): boolean {
  if (policy.verificationMode === 'LINK_ONLY') return true;
  const body = compact(text);
  const matched = policy.verificationMarkers.filter((marker) => body.includes(compact(marker))).length;
  return matched >= Math.min(2, policy.verificationMarkers.length);
}

export interface PolicyCheckResult {
  policyId: string;
  ok: boolean;
  changed: boolean;
  pendingAdoption: boolean;
  message: string;
}

export async function checkOnePolicy(actorId: string, policy: TaxPolicy): Promise<PolicyCheckResult> {
  const checkedAt = nowIso();
  try {
    const { html } = await fetchPolicyHtml(policy.url);
    const text = htmlToPolicyText(html);
    if (text.length < 200 || !verifyPolicyMarkers(policy, text)) {
      throw new Error('已打开页面，但未找到该文件的标题、文号或关键条款。可能是网页改版或链接已失效；为避免误更新，未采用任何内容。');
    }
    const extracted = extractPolicyRules(policy, text);
    if (extracted.missing.length) {
      throw new Error(`关键条款无法定位（${extracted.missing.join(', ')}）。请打开原文人工核对；本次未覆盖原规则。`);
    }
    const hash = await sha256(new Blob([text]));
    const previousHash = policy.contentSha256;
    const textChanged = !!previousHash && previousHash !== hash;
    const rulesChanged = Object.entries(extracted.rules).some(([key, value]) => policy.rules[key] !== value);
    const pendingAdoption = textChanged || rulesChanged;
    const next: TaxPolicy = {
      ...policy,
      status: pendingAdoption ? 'UPDATE_AVAILABLE' : 'VERIFIED',
      contentSha256: previousHash ? policy.contentSha256 : hash,
      pendingSha256: pendingAdoption ? hash : undefined,
      proposedRules: rulesChanged ? extracted.rules : pendingAdoption ? extracted.rules : undefined,
      lastCheckedAt: checkedAt,
      lastSuccessfulAt: checkedAt,
      lastObservedAt: checkedAt,
      lastError: undefined,
      updatedAt: checkedAt,
      syncVersion: policy.syncVersion + 1,
    };
    // 首次成功只建立正文指纹；若内置值与原文提取值不同，仍要求人工确认采用。
    if (!previousHash && !rulesChanged) next.contentSha256 = hash;
    await db.taxPolicies.put(next);
    return {
      policyId: policy.id, ok: true, changed: pendingAdoption, pendingAdoption,
      message: pendingAdoption
        ? rulesChanged ? '检测到关键标准可能变化，请查看新旧值并确认是否采用。' : '原文正文有变化，关键数值未变；请查看原文后确认核对。'
        : previousHash ? '已核对官方原文，正文与关键规则未检测到变化。' : '已首次完成本机原文核对并建立正文指纹。',
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : '政策更新失败';
    await db.taxPolicies.put({
      ...policy,
      // 已发现的待采用规则不能因随后一次网络失败而丢失；旧规则同样保持不变。
      status: policy.status === 'UPDATE_AVAILABLE' ? 'UPDATE_AVAILABLE' : 'CHECK_FAILED',
      lastCheckedAt: checkedAt, lastError: message,
      updatedAt: checkedAt, syncVersion: policy.syncVersion + 1,
    });
    return { policyId: policy.id, ok: false, changed: false, pendingAdoption: false, message };
  }
}

export async function checkPolicyUpdates(actorId: string, policyIds?: string[]): Promise<PolicyCheckResult[]> {
  const actor = await requireActor(actorId);
  if (!hasPermission(actor, 'action.taxManage')) throw new BusinessError('FORBIDDEN', '当前员工无权更新税务政策依据。');
  await ensureTaxPolicies();
  const all = await db.taxPolicies.toArray();
  const targets = policyIds ? all.filter((policy) => policyIds.includes(policy.id)) : all;
  const results: PolicyCheckResult[] = [];
  // 低频率、串行读取公开页面，避免给官方站点造成请求压力。
  for (const policy of targets) results.push(await checkOnePolicy(actorId, policy));
  await recordAudit({
    actorId, action: 'UPDATE', entityType: 'TaxPolicy', entityId: policyIds?.join(',') || 'all',
    summary: `检查 ${targets.length} 项税务依据：成功 ${results.filter((item) => item.ok).length} 项，待复核 ${results.filter((item) => item.pendingAdoption).length} 项，失败 ${results.filter((item) => !item.ok).length} 项`,
    metadata: { success: results.filter((item) => item.ok).length, failed: results.filter((item) => !item.ok).length },
  });
  return results;
}

export async function adoptPolicyUpdate(actorId: string, policyId: string): Promise<void> {
  const actor = await requireActor(actorId);
  if (!hasPermission(actor, 'action.taxManage')) throw new BusinessError('FORBIDDEN', '当前员工无权采用税务政策更新。');
  const policy = await db.taxPolicies.get(policyId);
  if (!policy) throw new Error('政策依据不存在。');
  if (policy.status !== 'UPDATE_AVAILABLE') throw new Error('当前没有待确认的更新。');
  const timestamp = nowIso();
  const before = policy.rules;
  await db.taxPolicies.put({
    ...policy,
    rules: { ...policy.rules, ...(policy.proposedRules ?? {}) },
    contentSha256: policy.pendingSha256 ?? policy.contentSha256,
    proposedRules: undefined,
    pendingSha256: undefined,
    status: 'VERIFIED',
    adoptedAt: timestamp,
    lastSuccessfulAt: timestamp,
    updatedAt: timestamp,
    syncVersion: policy.syncVersion + 1,
  });
  await recordAudit({
    actorId, action: 'CONFIRM', entityType: 'TaxPolicy', entityId: policyId,
    summary: `确认采用税务依据更新：${policy.title}`, before, after: policy.proposedRules ?? {},
  });
}

export async function addOfficialPolicyLink(actorId: string, url: string, title: string): Promise<TaxPolicy> {
  const actor = await requireActor(actorId);
  if (!hasPermission(actor, 'action.taxManage')) throw new BusinessError('FORBIDDEN', '当前员工无权收录税务政策链接。');
  if (!isOfficialPolicyUrl(url)) throw new Error('请填写允许的官方 HTTPS 原文链接（税务总局、财政部、中国政府网、全国人大或司法部）。');
  const cleanTitle = title.trim();
  if (!cleanTitle) throw new Error('请填写政策标题，便于后续识别。');
  const existing = await db.taxPolicies.filter((policy) => policy.url === url).first();
  if (existing) throw new Error('该官方链接已在依据库中。');
  const timestamp = nowIso();
  const policy: TaxPolicy = {
    ...baseFields(), id: createId('taxp'), title: cleanTitle, documentNo: '人工收录（待核对文号）',
    issuer: '官方网站（待核对）', category: 'OTHER', url, summary: '由用户主动收录的官方原文；仅做链接与正文变化核对，不自动提取或采用税率。',
    official: true, verificationMode: 'LINK_ONLY', verificationMarkers: [], rules: {},
    status: 'UNVERIFIED', updatedAt: timestamp,
  };
  await db.taxPolicies.put(policy);
  await recordAudit({ actorId, action: 'CREATE', entityType: 'TaxPolicy', entityId: policy.id, summary: `收录官方税务政策链接：${cleanTitle}` });
  return policy;
}
