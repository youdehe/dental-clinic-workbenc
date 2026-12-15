import * as XLSX from 'xlsx';
import { describe, expect, it } from 'vitest';
import {
  normalizeImportPrice, parseLabPriceText, parseLabPriceVisionResponse,
  priceRowsToParsed, readLabPriceWorkbook, validatePriceImportRows,
} from './labPriceImportService';

function workbookFile(rows: unknown[][], name = '工厂价格表.xlsx') {
  const sheet = XLSX.utils.aoa_to_sheet(rows);
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, sheet, '加工价目');
  const data = XLSX.write(workbook, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer;
  return new File([data], name, { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
}

describe('加工厂价格表文件解析', () => {
  it('识别常见表头、价格符号、单位、备注和原始行号', async () => {
    const file = workbookFile([
      ['华艺义齿 2026 年加工价格'],
      ['序号', '加工项目', '加工厂单价（元/颗）', '计价单位', '工艺说明'],
      [1, '氧化锆全冠', '¥1,200.00', '颗', '含饰面'],
      [2, '隐形保持器', 150, '副', ''],
      ['', '', '', '', ''],
    ]);
    const result = await readLabPriceWorkbook(file);
    expect(result.sheetName).toBe('加工价目');
    expect(result.rows).toHaveLength(2);
    expect(result.rows[0]).toMatchObject({
      itemName: '氧化锆全冠', priceYuan: '1200.00', unit: '颗', note: '含饰面', sourceRow: 3,
    });
    expect(priceRowsToParsed(result.rows)[0]).toMatchObject({ unitPriceFen: 120000 });
  });

  it('兼容无表头及带序号的价格表，忽略无法确认的价格而不猜 0 元', async () => {
    const file = workbookFile([
      [1, '钴铬烤瓷冠', 260, '颗'],
      [2, '纯钛支架', '面议', '副'],
      ['氧化锆全瓷冠', 800, '颗', ''],
    ], '无表头价格.xlsx');
    const result = await readLabPriceWorkbook(file);
    expect(result.rows).toHaveLength(3);
    expect(result.rows[0]).toMatchObject({ itemName: '钴铬烤瓷冠', priceYuan: '260', sourceRow: 1 });
    expect(result.rows[1]).toMatchObject({ itemName: '纯钛支架', priceYuan: '' });
    expect(result.rows[1].issue).toContain('单价');
    expect(result.rows[2]).toMatchObject({ itemName: '氧化锆全瓷冠', priceYuan: '800' });
    const gap = workbookFile([['全冠', 800, '', '含饰面'], ['保持器', 150, '隐形']], '空单位.xlsx');
    const parsedGap = await readLabPriceWorkbook(gap);
    expect(parsedGap.rows[0]).toMatchObject({ unit: '颗', note: '含饰面' });
    expect(parsedGap.rows[1]).toMatchObject({ unit: '颗', note: '隐形' });
  });

  it('拒绝非价格表文件、缺少产品/单价列及多价格列的文件', async () => {
    await expect(readLabPriceWorkbook(new File(['test'], '说明.txt'))).rejects.toThrow('.xlsx');
    const file = workbookFile([['产品名称', '联系方式'], ['全冠', '123456']]);
    await expect(readLabPriceWorkbook(file)).rejects.toThrow('单价');
    const multiple = workbookFile([['产品名称', '普通单价', '种植单价'], ['全冠', 300, 800]]);
    await expect(readLabPriceWorkbook(multiple)).rejects.toThrow('多个价格列');
    const withNote = workbookFile([['产品名称', '加工单价', '价格说明'], ['全冠', 300, '含饰面']]);
    const noted = await readLabPriceWorkbook(withNote);
    expect(noted.rows[0]).toMatchObject({ priceYuan: '300', note: '含饰面' });
  });

  it('正确读取无 BOM 的 UTF-8 中文 CSV，不乱码、不丢失表头', async () => {
    const csv = '产品名称,加工单价,单位,备注\n氧化锆全冠,800.00,颗,多层\n';
    const file = new File([new TextEncoder().encode(csv)], '中文价格.csv', { type: 'text/csv' });
    const result = await readLabPriceWorkbook(file);
    expect(result.rows).toHaveLength(1);
    expect(result.rows[0]).toMatchObject({ itemName: '氧化锆全冠', priceYuan: '800.00', note: '多层' });
  });
});

describe('价格文本与 AI 识别结果校验', () => {
  it('粘贴文本沿用产品、价格、单位、备注顺序并保留行号', () => {
    const rows = parseLabPriceText('产品名称,单价,单位\n烤瓷牙,300,颗\n氧化锆,800,颗,多层');
    expect(rows).toHaveLength(2);
    expect(rows[1]).toMatchObject({ itemName: '氧化锆', priceYuan: '800', note: '多层', sourceRow: 3 });
  });

  it('AI 只接受结构化价格行，低置信度和空价格需要人工处理', () => {
    const rows = parseLabPriceVisionResponse(JSON.stringify({
      rows: [
        { itemName: '全瓷冠', priceYuan: '800.00', unit: '颗', confidence: 'high', sourceRow: 2 },
        { itemName: '活动义齿', priceYuan: '', unit: '副', confidence: 'low', issue: '区间价无法确认' },
        { itemName: '普通冠', priceYuan: '面议', confidence: 'low' },
      ],
    }));
    expect(rows).toHaveLength(3);
    expect(rows[0].issue).toBeUndefined();
    expect(rows[1].issue).toContain('单价');
    expect(rows[1].warning).toContain('把握较低');
    expect(rows[1].note).toContain('区间价');
    expect(rows[2].issue).toContain('单价');
  });

  it('AI 被 Markdown 代码块包裹时仍可解析，非 JSON 返回明确失败', () => {
    const rows = parseLabPriceVisionResponse('```json\n[{"itemName":"保持器","priceYuan":"150"}]\n```');
    expect(rows[0]).toMatchObject({ unit: '颗' });
    expect(() => parseLabPriceVisionResponse('无法识别')).toThrow('无法解析');
  });

  it('同批重名在编辑后标出，修正后解除；金额转换不接受非法值', () => {
    const rows = parseLabPriceText('全冠,300\n全冠,320');
    let validated = validatePriceImportRows(rows);
    expect(validated[1].issue).toContain('重复');
    validated = validatePriceImportRows(validated.map((row, index) => index === 1 ? { ...row, itemName: '全冠（氧化锆）' } : row));
    expect(validated.every((row) => !row.issue)).toBe(true);
    expect(normalizeImportPrice('1,280.50元/颗')).toBe('1280.50');
    expect(normalizeImportPrice('300-500')).toBe('');
  });
});
