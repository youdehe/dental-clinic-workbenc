import React, { useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  CheckCircle2, Cloud, Database, Download, FileJson, FileSpreadsheet, FileUp, HardDrive,
  RotateCcw, ShieldAlert, Sparkles, Trash2, Upload, X,
} from 'lucide-react';
import { db } from '@/data/db';
import {
  clearDemoDataset, DEMO_DATASET_KEY, loadDemoDataset,
} from '@/data/demoData';
import {
  createBackup, exportMigrationJson, inspectBackup, restoreBackup, type BackupInspection,
} from '@/services/backupService';
import {
  analyzeImport, commitImport, detectImportEntity, downloadImportTemplate, readCsvFile,
  IMPORT_DEFINITIONS, IMPORT_ORDER, type ImportEntity, type ImportPreview,
} from '@/services/importService';
import { formatBytes, formatDate } from '@/services/id';
import {
  analyzeLegacyImport, clearBusinessDataForLegacyImport, commitLegacyImport,
  detectLegacyKind, legacyKindForEntity, readLegacyWorkbook,
  type LegacyWorkbook,
} from '@/services/legacyClinicImportService';
import { useSession } from '@/services/session';
import { Badge, Button, Card, ConfirmDialog, Field, Modal, Notice, PageHeader, useToast } from '@/components/ui';

interface PendingImportFile {
  id: string;
  fileName: string;
  text: string;
  entity?: ImportEntity;
  autoDetected?: boolean;
  preview?: ImportPreview;
  error?: string;
  legacyWorkbook?: LegacyWorkbook;
  legacy?: boolean;
}

interface BatchImportSummary {
  created: number;
  updated: number;
  skipped: number;
  failed: Array<{ fileName: string; line: number; label: string; message: string }>;
  fileCount: number;
}

export function DataPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const { currentUser, can } = useSession();
  const canManageData = can('action.dataManage');
  const { toast } = useToast();
  const fileRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState('');
  const [progress, setProgress] = useState('');
  const [inspection, setInspection] = useState<BackupInspection>();
  const [restoreMode, setRestoreMode] = useState<'REPLACE' | 'MERGE'>('REPLACE');
  const [confirmText, setConfirmText] = useState('');
  const [restoreOpen, setRestoreOpen] = useState(false);
  const meta = useLiveQuery(() => db.meta.toArray(), [], []) ?? [];
  const demoLoaded = meta.some((item) => item.key === DEMO_DATASET_KEY);
  const [demoClearOpen, setDemoClearOpen] = useState(false);
  const counts = useLiveQuery(async () => ({
    patients: await db.patients.count(), encounters: await db.encounters.count(),
    exams: await db.exams.count(), assets: await db.assets.count(), reports: await db.reports.count(),
    followUps: await db.followUps.count(), inventoryItems: await db.inventoryItems.count(),
    inventoryMovements: await db.inventoryMovements.count(), inventoryBatches: await db.inventoryBatches.count(), labOrders: await db.labOrders.count(),
    labProgressEvents: await db.labProgressEvents.count(), labFactories: await db.labFactories.count(), financeTransactions: await db.financeTransactions.count(),
    recordTemplates: await db.recordTemplates.count(), recordPhrases: await db.recordPhrases.count(), consentTemplates: await db.consentTemplates.count(),
    audit: await db.auditEvents.count(), outbox: await db.outbox.count(), blobs: await db.fileBlobs.count(),
  }), [], { patients: 0, encounters: 0, exams: 0, assets: 0, reports: 0, followUps: 0, inventoryItems: 0, inventoryMovements: 0, inventoryBatches: 0, labOrders: 0, labProgressEvents: 0, labFactories: 0, financeTransactions: 0, recordTemplates: 0, recordPhrases: 0, consentTemplates: 0, audit: 0, outbox: 0, blobs: 0 });
  const [storageEstimate, setStorageEstimate] = useState<{ usage?: number; quota?: number }>({});
  const importFileRef = useRef<HTMLInputElement>(null);
  const [importOpen, setImportOpen] = useState(false);
  const [importTemplate, setImportTemplate] = useState<ImportEntity>('PATIENT');
  const [dragActive, setDragActive] = useState(false);
  const [importFiles, setImportFiles] = useState<PendingImportFile[]>([]);
  const [importSummary, setImportSummary] = useState<BatchImportSummary>();
  const [replaceBusinessData, setReplaceBusinessData] = useState(false);
  const [backupPass, setBackupPass] = useState('');
  React.useEffect(() => {
    navigator.storage?.estimate?.().then(setStorageEstimate).catch(() => undefined);
  }, [counts.blobs]);

  const backup = async () => {
    const pass = backupPass.trim();
    if (pass && pass.length < 6) { toast('备份口令至少 6 位', 'error'); return; }
    if (!canManageData) { toast('当前员工没有数据备份权限。', 'error'); return; }
    setBusy('backup');
    try {
      await createBackup(currentUser!.id, (p) => setProgress(`${p.stage}${p.total ? `（${p.current}/${p.total}）` : ''}`), pass || undefined);
      toast(pass ? '已生成加密备份并开始下载' : '完整备份已生成并开始下载，未加密的备份请自行妥善保管');
    }
    catch (error) { toast(error instanceof Error ? error.message : '备份失败', 'error'); }
    finally { setBusy(''); setProgress(''); }
  };

  const chooseFile = async (file?: File) => {
    if (!file) return;
    if (!canManageData) { toast('当前员工没有恢复备份权限。', 'error'); return; }
    setBusy('inspect');
    try {
      const result = await inspectBackup(file, backupPass.trim() || undefined);
      setInspection(result); setRestoreOpen(true); setConfirmText(''); setRestoreMode('REPLACE');
    } catch (error) { toast(error instanceof Error ? error.message : '备份校验失败', 'error'); }
    finally { setBusy(''); if (fileRef.current) fileRef.current.value = ''; }
  };

  const restore = async () => {
    if (!inspection) return;
    if (!canManageData) { toast('当前员工没有恢复备份权限。', 'error'); return; }
    if (restoreMode === 'REPLACE' && confirmText !== '恢复并替换') { toast('请输入确认文字', 'error'); return; }
    setBusy('restore');
    try {
      await restoreBackup(inspection, currentUser!.id, restoreMode);
      toast(restoreMode === 'REPLACE' ? '备份已完整恢复，页面将重新加载' : '备份已合并，正在重新加载');
      setRestoreOpen(false);
      setTimeout(() => window.location.reload(), 1200);
    } catch (error) { toast(error instanceof Error ? error.message : '恢复失败', 'error'); }
    finally { setBusy(''); }
  };

  const exportJson = async () => {
    if (!canManageData) { toast('当前员工没有导出迁移数据权限。', 'error'); return; }
    setBusy('json');
    try { await exportMigrationJson(currentUser!.id); toast('云端迁移 JSON 已导出（不含原始文件）'); }
    catch (error) { toast(error instanceof Error ? error.message : '导出失败', 'error'); }
    finally { setBusy(''); }
  };

  const loadDemo = async () => {
    if (!canManageData) { toast('当前员工没有写入测试数据的权限。', 'error'); return; }
    setBusy('demo');
    try {
      const result = await loadDemoDataset();
      toast(result.alreadyLoaded
        ? '测试数据已存在，可先清除后再载入'
        : `已载入测试数据：患者 ${result.patients} 位、就诊 ${result.encounters} 条、牙周检查 ${result.exams} 份、收费 ${result.finance} 笔、库房物资 ${result.inventoryItems} 项、技加工单 ${result.labOrders} 张、随访 ${result.followUps} 条`);
    } catch (error) { toast(error instanceof Error ? error.message : '测试数据载入失败', 'error'); }
    finally { setBusy(''); }
  };

  const clearDemo = async () => {
    if (!canManageData) { toast('当前员工没有清除测试数据的权限。', 'error'); return; }
    setBusy('demo-clear');
    try {
      await clearDemoDataset();
      setDemoClearOpen(false);
      toast('测试数据已清除，其他本机数据不受影响');
    } catch (error) { toast(error instanceof Error ? error.message : '清除测试数据失败', 'error'); }
    finally { setBusy(''); }
  };

  const lastRestored = meta.find((m) => m.key === 'lastRestoredAt')?.value;

  const openImport = () => {
    if (!canManageData) { toast('当前员工没有批量导入数据权限。', 'error'); return; }
    setImportOpen(true);
    setImportFiles([]);
    setImportSummary(undefined);
    setDragActive(false);
  };

  useEffect(() => {
    if (searchParams.get('import') !== '1') return;
    openImport();
    const next = new URLSearchParams(searchParams);
    next.delete('import');
    setSearchParams(next, { replace: true });
    // 只响应入口携带的 import 参数，避免其他查询条件变化时重复重置导入状态。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchParams, setSearchParams]);

  async function buildImportFile(file: File): Promise<PendingImportFile> {
    const id = `${file.name}-${file.size}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    try {
      if (/\.(xlsx|xls)$/i.test(file.name)) {
        const workbook = await readLegacyWorkbook(file);
        const kind = detectLegacyKind(workbook);
        const entity = kind as ImportEntity | undefined;
        if (!entity) return { id, fileName: file.name, text: '', legacy: true, legacyWorkbook: workbook, error: '未能识别旧系统工作表，请手动选择导入类型。' };
        const preview = await analyzeLegacyImport(entity, workbook, file.name);
        return { id, fileName: file.name, text: '', entity, autoDetected: true, preview, legacy: true, legacyWorkbook: workbook };
      }
      const text = await readCsvFile(file);
      const entity = detectImportEntity(text) ?? undefined;
      if (!entity) {
        return { id, fileName: file.name, text, error: '未能按表头识别类型，请在列表中手动选择后继续。' };
      }
      const preview = await analyzeImport(entity, text, file.name);
      return { id, fileName: file.name, text, entity, autoDetected: true, preview };
    } catch (error) {
      return { id, fileName: file.name, text: '', error: error instanceof Error ? error.message : '读取文件失败' };
    }
  }

  async function chooseImportFiles(list?: FileList) {
    if (!list?.length) return;
    setBusy('import-parse');
    setImportSummary(undefined);
    try {
      const built = await Promise.all(Array.from(list).map((file) => buildImportFile(file)));
      setImportFiles((previous) => {
        const seen = new Set(previous.map((file) => `${file.fileName}:${file.legacyWorkbook?.sheets.length ?? 0}:${file.text.length}`));
        const next = [...previous];
        for (const file of built) {
          const key = `${file.fileName}:${file.legacyWorkbook?.sheets.length ?? 0}:${file.text.length}`;
          if (seen.has(key)) continue;
          seen.add(key);
          next.push(file);
        }
        return next;
      });
    } finally {
      setBusy('');
      setProgress('');
      if (importFileRef.current) importFileRef.current.value = '';
    }
  }

  function handleImportDrop(event: React.DragEvent<HTMLDivElement>) {
    event.preventDefault();
    setDragActive(false);
    void chooseImportFiles(event.dataTransfer.files);
  }

  async function changeImportFileEntity(id: string, entity: ImportEntity) {
    const target = importFiles.find((file) => file.id === id);
    if (!target || (!target.text && !target.legacyWorkbook)) return;
    setBusy('import-parse');
    try {
      const preview = target.legacy && target.legacyWorkbook
        ? await analyzeLegacyImport(entity, target.legacyWorkbook, target.fileName)
        : await analyzeImport(entity, target.text, target.fileName);
      setImportFiles((previous) => previous.map((file) => file.id === id
        ? { ...file, entity, autoDetected: false, preview, error: undefined }
        : file));
    } finally {
      setBusy('');
    }
  }

  function removeImportFile(id: string) {
    setImportFiles((previous) => previous.filter((file) => file.id !== id));
  }

  async function runImport() {
    if (!currentUser || !importFiles.length) return;
    if (!canManageData) { toast('当前员工没有批量导入数据权限。', 'error'); return; }
    if (replaceBusinessData && !window.confirm('将先下载完整备份，然后清空现有患者、就诊、收费、回访、加工等业务记录。是否继续？')) return;
    setBusy('import-commit');
    setImportSummary(undefined);
    const summary: BatchImportSummary = { created: 0, updated: 0, skipped: 0, failed: [], fileCount: importFiles.length };
    const fileStamp = (fileName: string) => fileName.match(/(\d{14})(?=\.xlsx?$)/i)?.[1] ?? '';
    const ordered = [...importFiles].sort((left, right) =>
      IMPORT_ORDER.indexOf(left.entity ?? 'PATIENT') - IMPORT_ORDER.indexOf(right.entity ?? 'PATIENT')
      || fileStamp(left.fileName).localeCompare(fileStamp(right.fileName)));
    const refreshed = new Map<string, PendingImportFile>();
    try {
      if (replaceBusinessData) {
        setProgress('正在导出替换前完整备份');
        await createBackup(currentUser.id, (progress) => setProgress(`替换前备份：${progress.stage}`));
        setProgress('正在清空现有业务数据');
        await clearBusinessDataForLegacyImport(currentUser.id);
      }
      for (const file of ordered) {
        if (!file.entity) continue;
        setProgress(`正在导入 ${file.fileName}`);
        try {
          // 每份文件在写入前重新校验，确保前面的患者档案已落库，依赖行不会误判为缺失。
          const preview = file.legacy && file.legacyWorkbook
            ? await analyzeLegacyImport(file.entity, file.legacyWorkbook, file.fileName)
            : await analyzeImport(file.entity, file.text, file.fileName);
          const result = file.legacy
            ? await commitLegacyImport(preview, currentUser.id)
            : await commitImport(preview, currentUser.id);
          summary.created += result.created;
          summary.updated += result.updated ?? 0;
          summary.skipped += result.skipped;
          result.failed.forEach((failure) => summary.failed.push({ fileName: file.fileName, ...failure }));
          refreshed.set(file.id, {
            ...file,
            preview: file.legacy && file.legacyWorkbook
              ? await analyzeLegacyImport(file.entity, file.legacyWorkbook, file.fileName)
              : await analyzeImport(file.entity, file.text, file.fileName),
          });
        } catch (error) {
          summary.failed.push({
            fileName: file.fileName,
            line: 0,
            label: '整份文件',
            message: error instanceof Error ? error.message : '导入失败',
          });
        }
      }
      setImportFiles((previous) => previous.map((file) => refreshed.get(file.id) ?? file));
      setImportSummary(summary);
      toast(`批量导入完成：新增 ${summary.created} 行，跳过 ${summary.skipped} 行`);
    } finally {
      setBusy('');
      setProgress('');
    }
  }

  const pendingTotal = importFiles.reduce((total, file) => {
    const rows = file.preview?.rows ?? [];
    return {
      rows: total.rows + rows.length,
      newRows: total.newRows + rows.filter((row) => row.status === 'NEW').length,
      updateRows: total.updateRows + rows.filter((row) => row.status === 'UPDATE').length,
      skipRows: total.skipRows + rows.filter((row) => row.status === 'SKIP').length,
      errorRows: total.errorRows + rows.filter((row) => row.status === 'ERROR').length,
    };
  }, { rows: 0, newRows: 0, updateRows: 0, skipRows: 0, errorRows: 0 });

  return <>
    <PageHeader title="备份与迁移" description="本地优先不等于只有本地：统一 ID、版本、更新时间、审计和同步队列，为后续服务器部署保留迁移边界。"
      actions={<Badge tone="green" dot>数据库连接正常</Badge>} />
    <Notice tone="orange" icon={<ShieldAlert size={16} />}>
      浏览器清理缓存、卸载浏览器、更换电脑或磁盘损坏都可能导致数据丢失。请每天或每次大批量录入后导出完整备份，并将备份包加密保存到门诊受控位置；备份包含敏感病历，不要发送到公共群聊。
    </Notice>

    <div className="data-action-grid">
      <Card className="data-action-card">
        <div className="data-action-icon"><Download size={24} /></div>
        <h3>完整备份</h3><p>包含全部业务记录、版本、审计、同步队列和原始文件，带 SHA-256 校验清单。填写口令后备份包将使用 AES-256-GCM 加密。</p>
        <input className="input" type="password" value={backupPass} onChange={(e) => setBackupPass(e.target.value)}
          placeholder="备份口令（可选，至少 6 位，恢复时需输入同一口令）" aria-label="备份口令" autoComplete="new-password"
          style={{ marginBottom: 8 }} />
        <Button variant="primary" loading={busy === 'backup'} disabled={!canManageData} onClick={backup}>导出完整备份</Button>
        {progress && <div className="cell-secondary" style={{ marginTop: 8 }}>{progress}</div>}
      </Card>
      <Card className="data-action-card">
        <div className="data-action-icon orange"><RotateCcw size={24} /></div>
        <h3>从备份恢复</h3><p>先校验格式、版本与文件哈希。支持完整替换和按主键增量合并；加密备份需在上方填写同一口令。替换前请再次备份当前数据。</p>
        <Button loading={busy === 'inspect'} disabled={!canManageData} icon={<Upload size={14} />} onClick={() => fileRef.current?.click()}>选择备份包</Button>
        <input ref={fileRef} type="file" accept=".zip,.clinicbak" aria-label="选择要恢复的备份包" className="native-file-input" onChange={(e) => void chooseFile(e.target.files?.[0])} />
        {lastRestored && <div className="cell-secondary" style={{ marginTop: 8 }}>上次恢复：{formatDate(lastRestored, true)}</div>}
      </Card>
      <Card className="data-action-card">
        <div className="data-action-icon purple"><FileJson size={24} /></div>
        <h3>云端迁移数据</h3><p>导出标准业务 JSON，用于后续服务器导入；原始文件需另行通过对象存储或迁移工具上传。</p>
        <Button loading={busy === 'json'} disabled={!canManageData} onClick={exportJson}>导出迁移 JSON</Button>
      </Card>
      <Card className="data-action-card">
        <div className="data-action-icon blue"><FileUp size={24} /></div>
        <h3>数据导入</h3>
        <p>支持旧门诊系统 Excel 与 CSV，多文件自动识别患者、就诊、病历、收费、回访、技加工、物资和加工厂，先预览校验再批量写入。</p>
        <Button icon={<FileSpreadsheet size={14} />} disabled={!canManageData} onClick={openImport}>打开批量导入</Button>
      </Card>
      <Card className="data-action-card">
        <div className="data-action-icon orange"><Sparkles size={24} /></div>
        <h3>测试数据</h3>
        <p>一键写入带「演示数据」标记的患者、预约、病历、牙周检查、收费、库房、技加工与随访，便于试用各模块；可随时清除。</p>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <Button variant="primary" loading={busy === 'demo'} disabled={!canManageData} onClick={() => void loadDemo()}>载入测试数据</Button>
          {demoLoaded && <Button loading={busy === 'demo-clear'} disabled={!canManageData} icon={<Trash2 size={14} />} onClick={() => setDemoClearOpen(true)}>清除</Button>}
        </div>
        {demoLoaded && <div className="cell-secondary" style={{ marginTop: 8 }}>已载入测试数据，清除后可重新载入。</div>}
      </Card>
    </div>

    <div className="dashboard-grid">
      <Card>
        <div className="card-header"><div className="card-title">本机数据规模</div><HardDrive size={16} color="#8a96a5" /></div>
        <div className="card-body">
          <div className="data-count-grid">
            <Count label="患者" value={counts.patients} /><Count label="就诊" value={counts.encounters} /><Count label="牙周检查" value={counts.exams} />
            <Count label="影像 / 资料" value={counts.assets} /><Count label="报告" value={counts.reports} /><Count label="随访" value={counts.followUps} />
            <Count label="库房物资" value={counts.inventoryItems} /><Count label="库存流水" value={counts.inventoryMovements} /><Count label="批次库存" value={counts.inventoryBatches} />
            <Count label="技加工单" value={counts.labOrders} /><Count label="加工进度" value={counts.labProgressEvents} /><Count label="加工厂档案" value={counts.labFactories} />
            <Count label="财务流水" value={counts.financeTransactions} />
            <Count label="病历模板" value={counts.recordTemplates} /><Count label="病历词条" value={counts.recordPhrases} /><Count label="同意书模板" value={counts.consentTemplates} />
            <Count label="审计事件" value={counts.audit} /><Count label="原始文件 Blob" value={counts.blobs} /><Count label="待同步队列" value={counts.outbox} />
          </div>
          {!!storageEstimate.usage && <div style={{ marginTop: 16 }}>
            <div className="cell-secondary">浏览器站点存储估算：{formatBytes(storageEstimate.usage)} / 配额 {formatBytes(storageEstimate.quota ?? 0)}</div>
            <div className="storage-progress"><span style={{ width: `${Math.min(100, (storageEstimate.usage / Math.max(1, storageEstimate.quota ?? 1)) * 100)}%` }} /></div>
          </div>}
        </div>
      </Card>
      <Card>
        <div className="card-header"><div className="card-title">后续云端部署边界</div><Cloud size={17} color="#1677ff" /></div>
        <div className="card-body">
          <ol className="cloud-steps">
            <li><span>1</span><div><strong>保留本地运行</strong><p>当前无需服务器和登录，适合单台门诊电脑试用与历史数据整理。</p></div></li>
            <li><span>2</span><div><strong>增加 API 与对象存储</strong><p>将 Dexie 表映射到服务端 PostgreSQL，原始文件迁入私有对象存储，接入员工身份与权限。</p></div></li>
            <li><span>3</span><div><strong>启用同步与冲突处理</strong><p>按 syncVersion / updatedAt 推送 outbox，服务端做事务、幂等、并发校验与审计；不是简单把浏览器数据库公开。</p></div></li>
            <li><span>4</span><div><strong>再开放患者端与多门店</strong><p>报告发布、患者授权、消息触达、多门店数据隔离必须在云端鉴权和备案合规完成后启用。</p></div></li>
          </ol>
          {!canManageData && <Notice tone="gray">当前员工没有备份、恢复、导入与迁移数据的权限；如需操作，请由管理员在人事管理中单独授权。</Notice>}
        </div>
      </Card>
    </div>

    <Modal open={restoreOpen} onClose={() => setRestoreOpen(false)} title="确认恢复备份" width={650}
      description={inspection ? `备份导出时间：${formatDate(inspection.manifest.exportedAt, true)} · 格式 v${inspection.manifest.formatVersion}` : ''}
      footer={<><Button onClick={() => setRestoreOpen(false)}>取消</Button><Button variant={restoreMode === 'REPLACE' ? 'danger' : 'primary'} loading={busy === 'restore'} onClick={restore}>开始恢复</Button></>}>
      {inspection && <div>
        <Notice tone="green" icon={<CheckCircle2 size={16} />}>备份清单、数据库哈希与 {inspection.manifest.files.length} 个原始文件均已通过完整性校验。</Notice>
        <div className="restore-counts">{Object.entries(inspection.manifest.counts).filter(([, count]) => Number(count) > 0).map(([table, count]) => <span key={table}>{table}<strong>{count}</strong></span>)}</div>
        <div className="form-grid" style={{ marginTop: 16 }}>
          <label className={`restore-mode ${restoreMode === 'REPLACE' ? 'active danger' : ''}`}><input type="radio" checked={restoreMode === 'REPLACE'} onChange={() => setRestoreMode('REPLACE')} /><div><strong>完整替换（时间点恢复）</strong><p>{restoreMode === 'REPLACE' ? '清空当前数据库与文件后恢复。请先导出当前备份。' : '清空当前全部数据，恢复到备份时状态。'}</p></div></label>
          <label className={`restore-mode ${restoreMode === 'MERGE' ? 'active' : ''}`}><input type="radio" checked={restoreMode === 'MERGE'} onChange={() => setRestoreMode('MERGE')} /><div><strong>增量合并（保留现有记录）</strong><p>仅补入不存在的主键，不覆盖已有记录；不能替代完整回滚。</p></div></label>
        </div>
        {restoreMode === 'REPLACE' && <div style={{ marginTop: 15 }}>
          <Notice tone="red">此操作会替换当前本机全部数据。请输入“恢复并替换”以确认。</Notice>
          <Field label="确认文字" required><input className="input" value={confirmText} onChange={(e) => setConfirmText(e.target.value)} placeholder="恢复并替换" /></Field>
        </div>}
      </div>}
    </Modal>

    <Modal
      open={importOpen}
      onClose={() => setImportOpen(false)}
      title="批量数据导入"
      width={880}
      description="支持旧门诊系统 Excel（患者 / 就诊 / 病历 / 收费 / 回访 / 技加工）及原有 CSV；自动识别中文表头、收费明细与业务主键。"
      footer={<>
        <Button onClick={() => setImportOpen(false)}>关闭</Button>
        {importSummary && (
          <Button onClick={() => { setImportFiles([]); setImportSummary(undefined); }}>继续导入</Button>
        )}
        {importFiles.length > 0 && !importSummary && (
          <Button
            variant="primary"
            loading={busy === 'import-commit'}
            disabled={!canManageData || (!pendingTotal.newRows && !pendingTotal.updateRows)}
            onClick={() => void runImport()}
          >开始导入 {pendingTotal.newRows + pendingTotal.updateRows} 行</Button>
        )}
      </>}
    >
      <div
        className={`import-dropzone ${dragActive ? 'active' : ''}`}
        role="button"
        tabIndex={0}
        aria-label="拖入或点击选择 Excel 或 CSV 文件"
        onClick={() => importFileRef.current?.click()}
        onKeyDown={(event) => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            importFileRef.current?.click();
          }
        }}
        onDragOver={(event) => { event.preventDefault(); setDragActive(true); }}
        onDragLeave={() => setDragActive(false)}
        onDrop={handleImportDrop}
      >
        <FileSpreadsheet size={24} />
        <div>
          <strong>{busy === 'import-parse' ? '正在解析文件…' : '把 Excel / CSV 拖到这里，或点击选择文件'}</strong>
          <p>支持旧门诊系统患者、就诊、病历、收费（含明细）、回访、技加工记录；可一次选择两批快照，自动按时间顺序更新。</p>
        </div>
      </div>
      <input
        ref={importFileRef}
        type="file"
        accept=".xlsx,.xls,.csv,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.ms-excel"
        multiple
        aria-label="选择要导入的 Excel 或 CSV 文件，可多选"
        className="native-file-input"
        onChange={(event) => void chooseImportFiles(event.target.files ?? undefined)}
      />

      <div className="import-template-row">
        <span className="cell-secondary">导入模板：</span>
        <select className="select" value={importTemplate} onChange={(event) => setImportTemplate(event.target.value as ImportEntity)} aria-label="模板类型">
          {Object.values(IMPORT_DEFINITIONS).map((definition) => (
            <option key={definition.entity} value={definition.entity}>{definition.label}</option>
          ))}
        </select>
        <Button size="sm" variant="ghost" icon={<Download size={13} />} onClick={() => downloadImportTemplate(importTemplate)}>下载模板</Button>
        {importFiles.length > 0 && (
          <Button size="sm" variant="link" onClick={() => { setImportFiles([]); setImportSummary(undefined); }}>清空列表</Button>
        )}
      </div>

      <Notice tone="gray">
        多文件按「患者 → 就诊 → 病历 → 回访 → 收费 → 技加工」顺序写入。旧系统 Excel 按病历号、收费单号、就诊时间等源业务键幂等新增或更新；相同快照重复导入会跳过。
        作废收费保留原单与备注，不计为有效收入；无病历号的收费保留为散客流水。
      </Notice>

      {importFiles.some((file) => file.legacy) && (
        <label className="restore-mode danger" style={{ marginTop: 12 }}>
          <input type="checkbox" checked={replaceBusinessData} onChange={(event) => setReplaceBusinessData(event.target.checked)} />
          <div><strong>导入前备份并替换全部业务数据</strong><p>清空现有患者、就诊、病历、收费、回访、加工、库存等业务记录；保留员工、诊所、收费项目、加工厂、模板和标签设置。点击导入后会先下载完整备份，备份失败则不清理。</p></div>
        </label>
      )}

      {busy === 'import-commit' && progress && <div className="cell-secondary">{progress}</div>}

      {importSummary && (
        <Notice tone={importSummary.failed.length ? 'orange' : 'green'} icon={<CheckCircle2 size={16} />}>
          批量导入完成：{importSummary.fileCount} 个文件，新增 <strong>{importSummary.created}</strong> 行，更新 {importSummary.updated} 行，跳过 {importSummary.skipped} 行，失败 {importSummary.failed.length} 行。
          {importSummary.failed.length > 0 && (
            <ul className="import-failed-list">
              {importSummary.failed.slice(0, 10).map((item) => (
                <li key={`${item.fileName}-${item.line}-${item.label}`}>
                  {item.fileName}{item.line ? ` 第 ${item.line} 行` : ''} {item.label}：{item.message}
                </li>
              ))}
            </ul>
          )}
        </Notice>
      )}

      {importFiles.length > 0 && (
        <>
          <div className="restore-counts">
            <span>文件<strong>{importFiles.length}</strong></span>
            <span>可新增<strong>{pendingTotal.newRows}</strong></span>
            <span>更新<strong>{pendingTotal.updateRows}</strong></span>
            <span>自动跳过<strong>{pendingTotal.skipRows}</strong></span>
            <span>需修正<strong>{pendingTotal.errorRows}</strong></span>
          </div>
          <div className="table-wrap import-file-list">
            <table className="data-table">
              <thead><tr><th>文件</th><th>导入类型</th><th className="number-cell">行数</th><th>状态</th><th>操作</th></tr></thead>
              <tbody>
                {importFiles.map((file) => {
                  const rows = file.preview?.rows ?? [];
                  const newRows = rows.filter((row) => row.status === 'NEW').length;
                  const updateRows = rows.filter((row) => row.status === 'UPDATE').length;
                  const skipRows = rows.filter((row) => row.status === 'SKIP').length;
                  const errorRows = rows.filter((row) => row.status === 'ERROR').length;
                  return (
                    <tr key={file.id}>
                      <td>
                        {file.fileName}
                        {file.error && <div className="cell-secondary">{file.error}</div>}
                        {!!file.preview?.headerErrors.length && (
                          <div className="cell-secondary">{file.preview.headerErrors.join(' ')}</div>
                        )}
                      </td>
                      <td>
                        <select
                          className="select"
                          value={file.entity ?? ''}
                          aria-label={`${file.fileName} 导入类型`}
                          onChange={(event) => {
                            if (event.target.value) void changeImportFileEntity(file.id, event.target.value as ImportEntity);
                          }}
                        >
                          <option value="">请选择类型</option>
                          {Object.values(IMPORT_DEFINITIONS).map((definition) => (
                            <option key={definition.entity} value={definition.entity}>{definition.label}</option>
                          ))}
                        </select>
                        {file.autoDetected && <div className="cell-secondary">按表头自动识别</div>}
                      </td>
                      <td className="number-cell">{rows.length || '—'}</td>
                      <td>
                        {file.error
                          ? <Badge tone="red">需处理</Badge>
                          : <Badge tone={errorRows ? 'orange' : 'green'}>新增 {newRows} / 更新 {updateRows} / 跳过 {skipRows} / 修正 {errorRows}</Badge>}
                      </td>
                      <td>
                        <Button size="sm" variant="ghost" icon={<X size={13} />} onClick={() => removeImportFile(file.id)}>移除</Button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <div className="table-wrap import-preview">
            <table className="data-table">
              <thead><tr><th>文件</th><th>行号</th><th>内容</th><th>状态</th><th>说明</th></tr></thead>
              <tbody>
                {importFiles
                  .flatMap((file) => (file.preview?.rows ?? []).map((row) => ({ file, row })))
                  .slice(0, 80)
                  .map(({ file, row }) => (
                    <tr key={`${file.id}-${row.line}`}>
                      <td className="cell-secondary">{file.fileName}</td>
                      <td className="mono">{row.line}</td>
                      <td>{row.label}</td>
                      <td>
                        <Badge tone={row.status === 'NEW' || row.status === 'UPDATE' ? 'green' : row.status === 'SKIP' ? 'gray' : 'red'}>
                          {row.status === 'NEW' ? '将新增' : row.status === 'UPDATE' ? '将更新' : row.status === 'SKIP' ? '跳过' : '需修正'}
                        </Badge>
                      </td>
                      <td>{row.messages.join('；') || '—'}</td>
                    </tr>
                  ))}
              </tbody>
            </table>
          </div>
          {pendingTotal.rows > 80 && (
            <div className="cell-secondary">预览仅显示前 80 行，共 {pendingTotal.rows} 行；导入时会处理全部行。</div>
          )}
        </>
      )}
    </Modal>

    <ConfirmDialog
      open={demoClearOpen}
      title="清除测试数据"
      confirmText="清除测试数据"
      danger
      loading={busy === 'demo-clear'}
      onConfirm={() => void clearDemo()}
      onClose={() => setDemoClearOpen(false)}
    >
      将删除本机所有带「演示数据」标记的患者及关联的就诊、牙周检查、报告、随访、库房、技加工、收费与咨询记录；门诊自行录入的其他数据不受影响。
    </ConfirmDialog>
  </>;
}

function Count({ label, value }: { label: string; value: number }) {
  return <div><span>{label}</span><strong>{value}</strong></div>;
}

export function DataIcon() { return <Database size={16} />; }
