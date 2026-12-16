import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import { db } from '@/data/db';
import { parseExpenseReceiptText, storeExpenseReceipts, type PendingExpenseReceipt } from './expenseReceiptService';

describe('支出票据识别解析', () => {
  it('优先读取价税合计、交易日期、收款方、单号和支付方式', () => {
    const text = `
      增值税普通发票
      销售方名称：某某口腔医疗器械有限公司
      发票号码：12345678901234567890
      开票日期：2026年12月15日
      项目：一次性手套    金额：100.00
      税额：13.00
      价税合计（大写）：壹佰壹拾叁元整
      （小写）¥113.00
      微信支付
    `;
    const draft = parseExpenseReceiptText(text);
    expect(draft.amount).toBe('113.00');
    expect(draft.occurredAt).toBe('2026-12-15');
    expect(draft.counterparty).toContain('某某口腔医疗器械有限公司');
    expect(draft.referenceNo).toBe('12345678901234567890');
    expect(draft.category).toBe('MATERIAL');
    expect(draft.paymentMethod).toBe('WECHAT');
    expect(draft.warnings).not.toContain('未可靠识别合计/实付金额，请手动填写并核对票据总额');
  });

  it('只有明细行而没有合计时不猜测金额', () => {
    const draft = parseExpenseReceiptText('一次性手套 100.00\n口罩 50.00\n数量 10');
    expect(draft.amount).toBe('');
    expect(draft.warnings.join(' ')).toContain('未可靠识别合计/实付金额');
  });

  it('支持付款截图的实付金额和交易时间，缺失收款方时给出提醒', () => {
    const draft = parseExpenseReceiptText('微信支付凭证\n支付时间：2026-12-14 10:20:30\n实付金额 ¥2,680.50\n交易单号：4200001234202612140001');
    expect(draft).toMatchObject({ amount: '2680.50', occurredAt: '2026-12-14', paymentMethod: 'WECHAT' });
    expect(draft.referenceNo).toMatch(/^420000/);
    expect(draft.warnings.join(' ')).toContain('未识别收款方');
  });
});

describe('支出票据原件保存', () => {
  beforeEach(async () => {
    await db.fileBlobs.clear();
    await db.financeTransactions.clear();
  });

  it('保存图片 Blob 并返回可追溯的附件元数据', async () => {
    const file = new File(['receipt-image'], '收据.jpg', { type: 'image/jpeg' });
    const pending: PendingExpenseReceipt[] = [{
      localId: 'local-1', file, preview: '',
      draft: parseExpenseReceiptText('实付 ¥88.00'),
    }];
    const attachments = await storeExpenseReceipts(pending, 'u1');
    expect(attachments).toHaveLength(1);
    expect(attachments[0]).toMatchObject({ fileName: '收据.jpg', mimeType: 'image/jpeg', size: file.size, uploadedById: 'u1', recognizedBy: 'OCR' });
    const blob = await db.fileBlobs.get(attachments[0].blobId);
    expect(blob?.fileName).toBe('收据.jpg');
    expect(blob?.sha256).toBeTruthy();
  });

  it('拒绝非图片且不写入附件', async () => {
    const file = new File(['pdf'], '发票.pdf', { type: 'application/pdf' });
    await expect(storeExpenseReceipts([{ localId: 'p', file, preview: '' }], 'u1')).rejects.toThrow('不是图片');
    expect(await db.fileBlobs.count()).toBe(0);
  });
});
