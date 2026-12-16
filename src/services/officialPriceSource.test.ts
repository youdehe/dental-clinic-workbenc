import { describe, expect, it } from 'vitest';
import {
  isOfficialTianjinPriceUrl,
  parseOfficialNoticeDetail,
  parseOfficialNoticeList,
  TIANJIN_OFFICIAL_PRICE_LIST_URL,
} from './officialPriceSource';

const LIST_URL = TIANJIN_OFFICIAL_PRICE_LIST_URL;

describe('天津官方价格列表解析', () => {
  it('提取价格通知、规范化相对链接和日期，并排除药品耗材及无关政策', () => {
    const html = `<!doctype html><html><head><title>政策列表</title><script>window.__bad=1</script></head><body>
      <ul class="list">
        <li><a href="./202612/t20261215_1001.html">市医保局关于规范调整部分医疗服务项目价格的通知</a><span>2026-12-15</span></li>
        <li><a href="/xxgk/zcfg/ybjwj/202611/t20261120_1002.html">关于公布新增医疗服务价格项目及医保支付标准的通知</a><span>2026年11月20日</span></li>
        <li><a href="https://ylbz.tj.gov.cn/xxgk/zcfg/ybjwj/202610/t20261019_1003.html?from=list#content">关于医疗服务项目价格有关事项的通知</a><span>2026/10/19</span></li>
        <li><a href="https://ylbz.tj.gov.cn/xxgk/zcfg/ybjwj/202610/t20261019_1003.html?from=list">关于医疗服务项目价格有关事项的通知</a><span>2026-10-19</span></li>
        <li><a href="/drug/202612/t_drug.html">关于药品集中带量采购挂网结果的通知</a><span>2026-12-14</span></li>
        <li><a href="/consumable/202612/t_consumable.html">关于医用耗材挂网采购及配送工作的通知</a><span>2026-12-13</span></li>
        <li><a href="/news/202612/t_news.html">市医保局召开年终工作会议</a><span>2026-12-12</span></li>
        <li><a href="https://example.com/medical-price.html">关于医疗服务项目价格的外部链接</a><span>2026-12-11</span></li>
        <li><a href="http://ylbz.tj.gov.cn/http-price.html">关于医疗服务项目价格的非 HTTPS 链接</a><span>2026-12-10</span></li>
        <li><a href="javascript:alert(1)">关于医疗服务项目价格的脚本链接</a><span>2026-12-09</span></li>
        <li><a href="//ylbz.tj.gov.cn/protocol-relative.html">关于医疗服务价格的协议相对链接</a><span>2026-12-08</span></li>
      </ul>
      <img src="https://example.com/track.png" onerror="alert(1)">
    </body></html>`;

    const items = parseOfficialNoticeList(html, LIST_URL);
    expect(items).toHaveLength(4);
    expect(items[0]).toMatchObject({
      title: '市医保局关于规范调整部分医疗服务项目价格的通知',
      publishedAt: '2026-12-15',
      url: 'https://ylbz.tj.gov.cn/xxgk/zcfg/ybjwj/202612/t20261215_1001.html',
    });
    expect(items[0].sourceKey).toBe(items[0].url);
    expect(items[1]).toMatchObject({ publishedAt: '2026-11-20' });
    expect(items[2]).toMatchObject({
      publishedAt: '2026-10-19',
      url: 'https://ylbz.tj.gov.cn/xxgk/zcfg/ybjwj/202610/t20261019_1003.html?from=list',
    });
    expect(items[3].url).toBe('https://ylbz.tj.gov.cn/protocol-relative.html');
    expect(items.map((item) => item.title).join(' ')).not.toContain('药品');
    expect(items.map((item) => item.title).join(' ')).not.toContain('耗材');
  });

  it('支持表格和定义列表日期，且无日期时不猜测', () => {
    const html = `
      <table><tr><td><a href="t1.html">关于调整医疗服务价格的通知</a></td><td>2026-09-08</td></tr></table>
      <dl><dd><a href="t2.html">关于完善医保支付标准政策的通知</a> 2026年8月7日</dd></dl>
      <ul><li><a href="t3.html">关于医疗服务项目收费标准的通知</a></li></ul>`;
    const items = parseOfficialNoticeList(html, LIST_URL);
    expect(items).toHaveLength(3);
    expect(items[0].publishedAt).toBe('2026-09-08');
    expect(items[1].publishedAt).toBe('2026-08-07');
    expect(items[2].publishedAt).toBeUndefined();
  });

  it('最多返回30条并按规范化URL去重', () => {
    const entries = Array.from({ length: 35 }, (_, index) => (
      `<li><a href="/notice/${index + 1}.html">关于医疗服务项目价格的通知 ${index + 1}</a><span>2026-12-01</span></li>`
    )).join('');
    const items = parseOfficialNoticeList(`<ul>${entries}</ul>`, LIST_URL);
    expect(items).toHaveLength(30);
    expect(new Set(items.map((item) => item.sourceKey)).size).toBe(30);

    const duplicate = parseOfficialNoticeList(`
      <li><a href="/notice/1.html#A">关于医疗服务项目价格的通知</a></li>
      <li><a href="https://ylbz.tj.gov.cn/notice/1.html#B">关于医疗服务项目价格的通知（更新）</a></li>`, LIST_URL);
    expect(duplicate).toHaveLength(1);
    expect(duplicate[0].title).toContain('更新');
  });

  it('拒绝伪造子域、用户信息、异常端口和非官方 baseUrl', () => {
    expect(isOfficialTianjinPriceUrl('https://ylbz.tj.gov.cn/notice/1.html')).toBe(true);
    expect(isOfficialTianjinPriceUrl('https://sub.ylbz.tj.gov.cn/notice/1.pdf')).toBe(true);
    expect(isOfficialTianjinPriceUrl('https://ylbz.tj.gov.cn.evil.example/notice')).toBe(false);
    expect(isOfficialTianjinPriceUrl('https://evil.example/ylbz.tj.gov.cn')).toBe(false);
    expect(isOfficialTianjinPriceUrl('http://ylbz.tj.gov.cn/notice')).toBe(false);
    expect(isOfficialTianjinPriceUrl('https://user:pass@ylbz.tj.gov.cn/notice')).toBe(false);
    expect(isOfficialTianjinPriceUrl('https://ylbz.tj.gov.cn:8443/notice')).toBe(false);
    expect(isOfficialTianjinPriceUrl('javascript:alert(1)')).toBe(false);
    expect(parseOfficialNoticeList('<a href="/a.html">关于医疗服务价格的通知</a>', 'https://evil.example/list')).toEqual([]);
  });
});

describe('天津官方通知详情解析', () => {
  const detailUrl = 'https://ylbz.tj.gov.cn/xxgk/zcfg/ybjwj/202610/t20261019_7636106.html';

  it('提取官方PDF和表格附件、去重，并仅从可靠句式提取执行日期', () => {
    const html = `<html><body>
      <h1>关于医疗服务项目价格的通知</h1>
      <p>本通知自2026年10月20日起执行，请遵照落实。</p>
      <a href="./附件1.pdf" title="价格通知.pdf">附件1：通知正文</a>
      <a href="/files/price.XLSX">附件2：价格表</a>
      <a href="/files/mapping.xls">附件3：项目映射</a>
      <a href="/files/standards.csv">附件4：支付标准</a>
      <a href="/files/price.XLSX#page=2">重复价格表</a>
      <a href="https://example.com/untrusted.xlsx">非官方表格</a>
      <a href="http://ylbz.tj.gov.cn/insecure.pdf">非 HTTPS PDF</a>
      <a href="javascript:alert(1)">脚本附件</a>
    </body></html>`;
    const detail = parseOfficialNoticeDetail(html, detailUrl);
    expect(detail.executionDate).toBe('2026-10-20');
    expect(detail.attachments).toHaveLength(4);
    expect(detail.attachments.map((item) => item.fileType)).toEqual(['PDF', 'XLSX', 'XLS', 'CSV']);
    expect(detail.attachments[0]).toMatchObject({
      name: '附件1：通知正文',
      url: 'https://ylbz.tj.gov.cn/xxgk/zcfg/ybjwj/202610/%E9%99%84%E4%BB%B61.pdf',
      fileType: 'PDF',
    });
    expect(detail.attachments.every((item) => isOfficialTianjinPriceUrl(item.url))).toBe(true);
  });

  it('发布日期、施行措辞、无效日期或多个冲突日期不会被猜成执行日期', () => {
    expect(parseOfficialNoticeDetail('<p>发布日期：2026-10-19</p>', detailUrl).executionDate).toBeUndefined();
    expect(parseOfficialNoticeDetail('<p>自2026年10月20日起施行。</p>', detailUrl).executionDate).toBeUndefined();
    expect(parseOfficialNoticeDetail('<p>自2026年2月30日起执行。</p>', detailUrl).executionDate).toBeUndefined();
    expect(parseOfficialNoticeDetail(
      '<p>自2026年10月20日起执行。另一文件自2026年11月1日起执行。</p>',
      detailUrl,
    ).executionDate).toBeUndefined();
    expect(parseOfficialNoticeDetail(
      '<p>自2026年10月20日起执行。再次强调自2026年10月20日起执行。</p>',
      detailUrl,
    ).executionDate).toBe('2026-10-20');
  });

  it('附件最多30个，非官方 baseUrl 不解析', () => {
    const links = Array.from({ length: 35 }, (_, index) => (
      `<a href="/files/${index + 1}.pdf">附件 ${index + 1}</a>`
    )).join('');
    expect(parseOfficialNoticeDetail(links, detailUrl).attachments).toHaveLength(30);
    expect(parseOfficialNoticeDetail('<a href="/a.xlsx">表格</a>', 'https://evil.example/notice').attachments).toEqual([]);
  });
});
