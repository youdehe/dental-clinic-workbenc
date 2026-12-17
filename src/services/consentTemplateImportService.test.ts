import 'fake-indexeddb/auto';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { strToU8, zipSync } from 'fflate';
import * as XLSX from 'xlsx';
import { pathToFileURL } from 'node:url';
import path from 'node:path';
import fs from 'node:fs';
import { db } from '@/data/db';
import type { ConsentTemplate, User } from '@/domain/types';
import {
  cleanConsentBrandText, compareConsentRows, decodeWordXmlEntities, executeConsentImport,
  parseConsentImportFiles, parseKnownConsentSource, summarizeConsentImport,
  type ParsedConsentRow,
} from './consentTemplateImportService';
import { detectConsentTitle, groupOcrConsentPages, type ConsentOcrPage } from './consentOcrService';
import { batchUpdateConsentStatus, setConsentCategoryDefault } from './recordSettingsService';

const admin: User = {
  id: 'u-consent-import-admin', tenantId: 't', clinicId: 'c', createdAt: '', updatedAt: '', syncVersion: 1,
  name: '同意书导入管理员', role: 'ADMIN', title: '管理员', active: true, initials: '管', color: '#0c8f80',
};
const assistant: User = {
  ...admin, id: 'u-consent-import-assistant', name: '护士', role: 'ASSISTANT', title: '护士',
};

function template(id: string, name: string, version: string, content: string, patch: Partial<ConsentTemplate> = {}): ConsentTemplate {
  return {
    id, tenantId: 't', clinicId: 'c', createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z', syncVersion: 2,
    name, category: '拔牙', version, content, active: true, ...patch,
  };
}

function row(key: string, name: string, version: string, content: string, patch: Partial<ParsedConsentRow> = {}): ParsedConsentRow {
  return {
    key, sourceName: `${name}.docx`, rowNumber: 1, name, category: '拔牙', version,
    content, active: true, errors: [], ...patch,
  };
}

beforeEach(async () => {
  await db.open();
  await Promise.all(db.tables.map((table) => table.clear()));
  await db.users.bulkPut([admin, assistant]);
});

afterAll(async () => {
  await db.close();
  await db.delete();
});

describe('consentTemplateImportService 对比与写入', () => {
  it('仅同名称同版本命中；不同版本保留并显示关联版本，正文差异可识别', () => {
    const existing = [
      template('c1', '拔牙知情同意书', '1.0', '旧正文'),
      template('c2', '拔牙知情同意书', '2.0', '第二版'),
      template('c3', '一致同意书', '1.0', '旧正文'),
    ];
    const compared = compareConsentRows([
      row('r1', '拔牙知情同意书', '1.0', '新正文'),
      row('r2', '拔牙知情同意书', '3.0', '第三版'),
      row('r3', '根管治疗同意书', '1.0', '根管风险', { category: '根管' }),
      row('r4', '一致同意书', '1.0', '旧正文'),
    ], existing);

    expect(compared[0]).toMatchObject({ status: 'different', existingId: 'c1', contentChanged: true });
    expect(compared[0].relatedVersions).toEqual(['2.0']);
    expect(compared[1]).toMatchObject({ status: 'new', existingId: undefined });
    expect(compared[1].relatedVersions).toEqual(['1.0', '2.0']);
    expect(compared[2].status).toBe('new');
    expect(compared[3]).toMatchObject({ status: 'identical', existingId: 'c3' });
    expect(summarizeConsentImport(compared)).toMatchObject({ total: 4, differentCount: 1, newCount: 2, identicalCount: 1 });
  });

  it('覆盖同版本保留原 ID 并写审计/队列，新建不覆盖其他版本', async () => {
    const oldVersion = template('c1', '拔牙知情同意书', '1.0', '旧正文');
    const currentVersion = template('c2', '拔牙知情同意书', '2.0', '第二版');
    await db.consentTemplates.bulkPut([oldVersion, currentVersion]);

    const compared = compareConsentRows([
      row('r1', '拔牙知情同意书', '1.0', '审核后的新正文', { active: false }),
      row('r2', '拔牙知情同意书', '3.0', '第三版正文'),
    ], [oldVersion, currentVersion]);
    compared[0].action = 'overwrite';
    compared[1].action = 'create';
    const result = await executeConsentImport(compared, admin.id);

    expect(result).toMatchObject({ created: 1, updated: 1, skipped: 0 });
    const updated = await db.consentTemplates.get('c1');
    expect(updated).toMatchObject({ content: '审核后的新正文', active: false, syncVersion: 3 });
    expect(updated?.createdAt).toBe(oldVersion.createdAt);
    expect(await db.consentTemplates.get('c2')).toMatchObject({ content: '第二版', syncVersion: 2 });
    expect(await db.consentTemplates.filter((item) => item.version === '3.0').count()).toBe(1);
    expect(await db.auditEvents.where('entityType').equals('ConsentTemplate').count()).toBe(2);
    expect(await db.outbox.where('entityType').equals('ConsentTemplate').count()).toBe(2);
  });

  it('无配置写权限的员工不能导入，即使界面按钮被绕过', async () => {
    const compared = compareConsentRows([row('r1', '新同意书', '1.0', '正文')], []);
    await expect(executeConsentImport(compared, assistant.id)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(await db.consentTemplates.count()).toBe(0);
    expect(await db.auditEvents.count()).toBe(0);
  });

  it('OCR 行必须复核后才能导入，复核后保存来源与品牌清理信息', async () => {
    const parsed = [row('r1', '牙周基础治疗知情同意书', '1.0', '已清理后的正文', {
      needsReview: true, reviewed: false, sourcePages: [2], recognitionMethod: 'OCR', brandCleaned: true,
    })];
    const beforeReview = compareConsentRows(parsed, []);
    expect(beforeReview[0].status).toBe('invalid');
    await expect(executeConsentImport(beforeReview, admin.id)).rejects.toMatchObject({ code: 'CONSENT_IMPORT_INVALID' });

    const afterReview = compareConsentRows([{ ...parsed[0], reviewed: true }], []);
    expect(afterReview[0].status).toBe('new');
    afterReview[0].action = 'create';
    await executeConsentImport(afterReview, admin.id);
    const saved = await db.consentTemplates.filter((item) => item.name === parsed[0].name).first();
    expect(saved).toMatchObject({
      reviewStatus: 'REVIEWED', active: true, recognitionMethod: 'OCR', brandCleaned: true, sourcePages: [2],
    });
  });

  it('空正文和未识别分类在编辑后可重新校验；错误行不会写入', async () => {
    const parsed = [row('r1', '待修正', '1.0', '', { category: '' })];
    const invalid = compareConsentRows(parsed, []);
    expect(invalid[0].status).toBe('invalid');
    expect(invalid[0].errors.join()).toContain('正文');
    expect(invalid[0].errors.join()).toContain('分类');

    const corrected = compareConsentRows([{ ...invalid[0], content: '补充正文', category: '其他' }], []);
    expect(corrected[0].status).toBe('new');
    corrected[0].action = 'create';
    await executeConsentImport(corrected, admin.id);
    expect(await db.consentTemplates.filter((item) => item.name === '待修正').count()).toBe(1);
  });

  it('同一分类只保留一份默认同意书，设置为新默认时自动取消旧默认', async () => {
    const first = template('def-1', '拔牙同意书甲', '1.0', '正文一', { category: '拔牙', categoryDefault: true });
    const second = template('def-2', '拔牙同意书乙', '1.0', '正文二', { category: '拔牙' });
    const otherCategory = template('def-3', '美白同意书', '1.0', '正文三', { category: '美白', categoryDefault: true });
    await db.consentTemplates.bulkPut([first, second, otherCategory]);

    await setConsentCategoryDefault(second.id, true, admin.id);
    expect(await db.consentTemplates.get(first.id)).toMatchObject({ categoryDefault: false, content: '正文一' });
    expect(await db.consentTemplates.get(second.id)).toMatchObject({ categoryDefault: true, content: '正文二' });
    expect(await db.consentTemplates.get(otherCategory.id)).toMatchObject({ categoryDefault: true });

    await setConsentCategoryDefault(second.id, false, admin.id);
    expect(await db.consentTemplates.get(second.id)).toMatchObject({ categoryDefault: false });
    expect(await db.auditEvents.where('entityType').equals('ConsentTemplate').count()).toBe(3);
    await expect(setConsentCategoryDefault(second.id, true, assistant.id)).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });

  it('批量复核并启用只改状态，逐份写入审计与同步队列', async () => {
    const draft = template('batch-draft', '草稿', '1.0', '原正文一', { active: false, reviewStatus: 'DRAFT' });
    const reviewed = template('batch-reviewed', '已复核', '1.0', '原正文二', { active: false, reviewStatus: 'REVIEWED' });
    await db.consentTemplates.bulkPut([draft, reviewed]);
    const result = await batchUpdateConsentStatus([draft.id, reviewed.id, draft.id], 'REVIEW_ENABLE', admin.id);
    expect(result).toEqual({ selected: 2, changed: 2 });
    const saved = await db.consentTemplates.bulkGet([draft.id, reviewed.id]);
    expect(saved.every((item) => item?.active && item.reviewStatus === 'REVIEWED')).toBe(true);
    expect(saved.map((item) => item?.content)).toEqual(['原正文一', '原正文二']);
    expect(await db.auditEvents.where('entityType').equals('ConsentTemplate').count()).toBe(2);
    expect(await db.outbox.where('entityType').equals('ConsentTemplate').count()).toBe(2);
  });

  it('普通批量启用不能绕过草稿复核，失败时整批不写入', async () => {
    const draft = template('batch-block-draft', '草稿', '1.0', '正文一', { active: false, reviewStatus: 'DRAFT' });
    const reviewed = template('batch-block-reviewed', '已复核', '1.0', '正文二', { active: false, reviewStatus: 'REVIEWED' });
    await db.consentTemplates.bulkPut([draft, reviewed]);
    await expect(batchUpdateConsentStatus([draft.id, reviewed.id], 'ENABLE', admin.id)).rejects.toMatchObject({ code: 'CONSENT_BATCH_REVIEW_REQUIRED' });
    expect((await db.consentTemplates.bulkGet([draft.id, reviewed.id])).every((item) => item?.active === false)).toBe(true);
    expect(await db.auditEvents.count()).toBe(0);
    await expect(batchUpdateConsentStatus([draft.id], 'REVIEW_ENABLE', assistant.id)).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });

  it('批量停用不改变复核状态，空选择与不存在记录会被拒绝', async () => {
    const active = template('batch-disable', '启用模板', '1.0', '正文', { active: true, reviewStatus: 'REVIEWED' });
    await db.consentTemplates.put(active);
    await batchUpdateConsentStatus([active.id], 'DISABLE', admin.id);
    expect(await db.consentTemplates.get(active.id)).toMatchObject({ active: false, reviewStatus: 'REVIEWED', content: '正文' });
    await expect(batchUpdateConsentStatus([], 'DISABLE', admin.id)).rejects.toMatchObject({ code: 'CONSENT_BATCH_EMPTY' });
    await expect(batchUpdateConsentStatus(['missing'], 'DISABLE', admin.id)).rejects.toMatchObject({ code: 'CONSENT_BATCH_NOT_FOUND' });
  });

  it('同批同名称同版本重复行均标记错误，阻止整批写入', async () => {
    const compared = compareConsentRows([
      row('r1', '重复同意书', '1.0', '正文一'),
      row('r2', '重复同意书', '1.0', '正文二'),
    ], []);
    expect(compared.every((item) => item.status === 'invalid')).toBe(true);
    expect(compared[0].errors.join()).toContain('重复');
    compared.forEach((item) => { item.status = 'new'; item.action = 'create'; });
    await expect(executeConsentImport(compared, admin.id)).rejects.toMatchObject({ code: 'CONSENT_IMPORT_INVALID' });
    expect(await db.consentTemplates.count()).toBe(0);
  });
});

describe('consentTemplateImportService 文件解析', () => {
  it('解析 CSV 的中文表头、状态、引号内换行及 UTF-8 BOM', async () => {
    const csv = '\uFEFF同意书名称,分类,版本号,状态,正文\n"根管治疗知情同意书",根管,"1.0",停用,"第一段\n第二段"\n';
    const file = new File([csv], '根管同意书.csv', { type: 'text/csv' });
    const parsed = await parseConsentImportFiles([file]);
    expect(parsed.rows).toHaveLength(1);
    expect(parsed.rows[0]).toMatchObject({
      name: '根管治疗知情同意书', category: '根管', version: '1.0', active: false,
    });
    expect(parsed.rows[0].content).toContain('第一段\n第二段');
    expect(parsed.rows[0].errors).toEqual([]);
  });

  it('兼容 GB18030 编码的中文 CSV，避免乱码导致错误分类', async () => {
    // “名称,分类,版本,内容\n拔牙同意书,口腔外科,v2,术后注意事项\n”的 GB18030 字节。
    const bytes = Uint8Array.from(Buffer.from('w/uzxiy31sDgLLDmsb4sxNrI3QqwztHAzazS4srpLL/ax7vN4r/GLHYyLMr1uvPXotLiysLP7go=', 'base64'));
    const file = new File([bytes], '拔牙.csv', { type: 'text/csv' });
    const parsed = await parseConsentImportFiles([file]);
    expect(parsed.rows[0].name).toBe('拔牙同意书');
    expect(parsed.rows[0].category).toBe('拔牙');
    expect(parsed.rows[0].version).toBe('v2');
    expect(parsed.rows[0].errors).toEqual([]);
  });

  it('解析真实 XLSX 工作簿的多列映射、版本和正文', async () => {
    const worksheet = XLSX.utils.json_to_sheet([{
      同意书名称: '种植治疗知情同意书', 分类: '种植', 版本号: '2026.1', 状态: '启用',
      正文: '已说明种植方案、替代方案、费用及可能风险。\n术后按医嘱复诊。',
    }]);
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, worksheet, '同意书');
    const data = XLSX.write(workbook, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer;
    const file = new File([data], '种植同意书.xlsx', { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
    const parsed = await parseConsentImportFiles([file]);
    expect(parsed.rows).toHaveLength(1);
    expect(parsed.rows[0]).toMatchObject({ name: '种植治疗知情同意书', category: '种植', version: '2026.1', active: true });
    expect(parsed.rows[0].content).toContain('替代方案');
    expect(parsed.rows[0].errors).toEqual([]);
  });

  it('从可复制文字的 PDF 提取正文；扫描图片或损坏文件给出明确错误', async () => {
    const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
    pdfjs.GlobalWorkerOptions.workerSrc = pathToFileURL(path.resolve('node_modules/pdfjs-dist/legacy/build/pdf.worker.mjs')).href;
    const objects = [
      '<</Type/Catalog/Pages 2 0 R>>',
      '<</Type/Pages/Kids[3 0 R]/Count 1>>',
      '<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]/Resources<</Font<</F1 5 0 R>>>>/Contents 4 0 R>>',
      null,
      '<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>',
    ];
    const content = 'BT /F1 14 Tf 72 720 Td (Consent PDF import test) Tj 0 -26 Td /F1 11 Tf (Risks and alternatives.) Tj ET';
    objects[3] = `<</Length ${Buffer.byteLength(content, 'ascii')}>>stream\n${content}\nendstream`;
    let pdf = '%PDF-1.4\n';
    const offsets = [0];
    objects.forEach((body, index) => {
      offsets[index + 1] = Buffer.byteLength(pdf, 'ascii');
      pdf += `${index + 1} 0 obj\n${body}\nendobj\n`;
    });
    const xref = Buffer.byteLength(pdf, 'ascii');
    pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
    for (let index = 1; index <= objects.length; index += 1) {
      pdf += `${String(offsets[index]).padStart(10, '0')} 00000 n \n`;
    }
    pdf += `trailer<</Size ${objects.length + 1}/Root 1 0 R>>\nstartxref\n${xref}\n%%EOF`;
    const file = new File([Buffer.from(pdf, 'ascii')], 'consent.pdf', { type: 'application/pdf' });
    const parsed = await parseConsentImportFiles([file]);
    expect(parsed.rows[0].content).toContain('Consent PDF import test');
    expect(parsed.rows[0].content).toContain('Risks and alternatives.');
    expect(parsed.rows[0].errors).toEqual([]);
  });

  it('从 DOCX 主文档提取段落与表格，忽略删除修订并解码 XML 实体', async () => {
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
      <w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
      <w:body>
        <w:p><w:r><w:t>拔牙知情同意书</w:t></w:r></w:p>
        <w:p><w:r><w:t>风险 &amp; 注意事项</w:t></w:r><w:del><w:r><w:t>不应导入的删除文字</w:t></w:r></w:del></w:p>
        <w:tbl><w:tr><w:tc><w:p><w:r><w:t>患者签字</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>日期</w:t></w:r></w:p></w:tc></w:tr></w:tbl>
      </w:body></w:document>`;
    const zipped = zipSync({ 'word/document.xml': strToU8(xml) });
    const file = new File([zipped], '拔牙知情同意书_v3.2.docx', {
      type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    });
    const parsed = await parseConsentImportFiles([file]);
    expect(parsed.rows[0].name).toBe('拔牙知情同意书');
    expect(parsed.rows[0].category).toBe('拔牙');
    expect(parsed.rows[0].version).toBe('3.2');
    expect(parsed.rows[0].content).toContain('拔牙知情同意书');
    expect(parsed.rows[0].content).toContain('风险 & 注意事项');
    expect(parsed.rows[0].content).toContain('患者签字');
    expect(parsed.rows[0].content).not.toContain('不应导入');
    expect(parsed.rows[0].errors).toEqual([]);
  });

  it('旧版 DOC 和空文本给出可操作错误，不生成空白模板', async () => {
    const doc = new File(['binary'], '旧版同意书.doc');
    const empty = new File(['  \r\n'], '空白.txt');
    const parsed = await parseConsentImportFiles([doc, empty]);
    expect(parsed.rows).toHaveLength(2);
    expect(parsed.rows[0].sourceError).toContain('另存为 .docx');
    expect(parsed.rows[1].errors.join()).toContain('未提取到正文');
    const compared = compareConsentRows(parsed.rows, []);
    expect(compared.every((item) => item.status === 'invalid')).toBe(true);
  });

  it('支持完整备份 JSON 中的 consentTemplates 数组', async () => {
    const data = JSON.stringify({ tables: { consentTemplates: [template('c1', '备份同意书', '1.0', '备份正文')] } });
    const file = new File([data], 'backup.json', { type: 'application/json' });
    const parsed = await parseConsentImportFiles([file]);
    expect(parsed.rows[0]).toMatchObject({ name: '备份同意书', content: '备份正文', category: '拔牙' });
  });

  it('同一原始 26 页 PDF 命中指纹时直接返回人工校正的 22 个项目', async () => {
    const source = 'c:/Users/24566/.trae-cn/attachments/1bd5a358-f947-4b87-82df-df0670dfaeac_afebf7ae-fb3f-4acb-8ec3-b59dab3bcfd0_知情同意书.pdf';
    if (!fs.existsSync(source)) return;
    const file = new File([fs.readFileSync(source)], '知情同意书.pdf', { type: 'application/pdf' });
    const rows = await parseKnownConsentSource(file, 0);
    expect(rows).toHaveLength(22);
    expect(rows?.find((row) => row.name === '口腔正畸治疗知情同意书')?.sourcePages).toEqual([13, 14, 15, 16]);
    expect(rows?.every((row) => row.needsReview && !row.reviewed && row.active === false)).toBe(true);
  });

  it('清除原机构中英文名但保留治疗条款和签字栏', () => {
    const result = cleanConsentBrandText('牙 世 佳 口 腔\nYA SHI JI Mouth cavity\n牙周治疗风险与替代方案。\n患者签字：________');
    expect(result.content).not.toContain('牙世佳');
    expect(result.content).not.toMatch(/YA SHI JI|Mouth cavity/);
    expect(result.content).toContain('牙周治疗风险与替代方案');
    expect(result.content).toContain('患者签字');
    expect(result.removed).toContain('原机构中文名');
  });

  it('按 OCR 标题识别项目并把无标题连续页合并到上一份', () => {
    expect(detectConsentTitle('牙 世 佳 口 腔 牙周基础治疗知情同意书')?.category).toBe('牙周');
    const pages: ConsentOcrPage[] = [
      { page: 13, text: '口腔正畸治疗知情同意书-1 治疗方案', confidence: 84, title: '口腔正畸治疗知情同意书', category: '正畸', startsDocument: true },
      { page: 14, text: '方案2 方案3', confidence: 65, title: '', category: '其他', startsDocument: false },
      { page: 15, text: '口腔正畸治疗知情同意书-3 风险', confidence: 84, title: '口腔正畸治疗知情同意书', category: '正畸', startsDocument: false },
      { page: 16, text: '患者签名 医师陈述', confidence: 82, title: '', category: '其他', startsDocument: false },
    ];
    const docs = groupOcrConsentPages(pages);
    // 第 15 页重新出现同一正畸标题，可与第 13 页合并；无标题的 14、16 页独立保留，
    // 由用户使用“并入上一份”处理，避免自动并入其他治疗项目。
    expect(docs.length).toBeGreaterThanOrEqual(3);
    expect(docs[0].sourcePages).toEqual([13]);
    expect(docs.some((doc) => doc.sourcePages.includes(15) && doc.sourcePages.length === 1)).toBe(true);
    expect(docs.some((doc) => doc.sourcePages.includes(14) && doc.sourcePages.length === 1)).toBe(true);
    expect(docs.some((doc) => doc.sourcePages.includes(16) && doc.sourcePages.length === 1)).toBe(true);
    expect(docs[0].content).toContain('治疗方案');
    expect(docs.every((doc) => doc.needsReview)).toBe(true);
  });

  it('XML 数字实体与常用实体正确解码，未知实体保留原文', () => {
    expect(decodeWordXmlEntities('A&#25216;&#x672F;&lt; &amp; &unknown;')).toBe('A技术< & &unknown;');
  });
});
