import { useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { AlertTriangle, CheckCircle2, Download, FileUp, UploadCloud } from 'lucide-react';
import { db } from '@/data/db';
import type { DisinfectionDevice } from '@/domain/disinfection';
import { useSession } from '@/services/session';
import { downloadBlob, formatDate } from '@/services/id';
import { Badge, Button, Modal, Notice, useToast } from '@/components/ui';
import {
  commitDeviceImport, disinfectionCsvTemplate, disinfectionJsonTemplate,
  previewDeviceImport, type DeviceImportPreview,
} from '@/services/disinfectionDeviceImportService';

export function DeviceImportModal({ open, devices, deviceId, onClose, onImported }: {
  open: boolean;
  devices: DisinfectionDevice[];
  deviceId?: string;
  onClose: () => void;
  onImported?: () => void;
}) {
  const { currentUser } = useSession();
  const { toast } = useToast();
  const fileRef = useRef<HTMLInputElement>(null);
  const [selectedDeviceId, setSelectedDeviceId] = useState(deviceId ?? '');
  const [preview, setPreview] = useState<DeviceImportPreview>();
  const [loading, setLoading] = useState(false);
  const [committing, setCommitting] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState('');
  const imports = useLiveQuery(() => db.disinfectionImports.reverse().sortBy('createdAt'), [], []) ?? [];

  const reset = () => { setPreview(undefined); setError(''); setResult(''); if (fileRef.current) fileRef.current.value = ''; };
  const close = () => { if (loading || committing) return; reset(); onClose(); };

  const chooseFile = async (file?: File) => {
    if (!file || !currentUser) return;
    setLoading(true); setError(''); setResult('');
    try { setPreview(await previewDeviceImport(file, currentUser.id, selectedDeviceId || undefined)); }
    catch (reason) { setPreview(undefined); setError(reason instanceof Error ? reason.message : '文件解析失败'); }
    finally { setLoading(false); }
  };

  const commit = async () => {
    if (!preview || !currentUser) return;
    setCommitting(true);
    try {
      const response = await commitDeviceImport(preview, currentUser.id);
      const message = `已新增 ${response.createdCount} 条，重复跳过 ${response.skippedCount} 条，冲突未覆盖 ${response.conflictCount} 条`;
      setResult(message);
      toast(message);
      onImported?.();
      setPreview(undefined);
      if (fileRef.current) fileRef.current.value = '';
    } catch (reason) { toast(reason instanceof Error ? reason.message : '导入失败', 'error'); }
    finally { setCommitting(false); }
  };

  return <Modal open={open} onClose={close} title="导入消毒设备记录" width={900}
    description="标准 CSV / JSON 先预览、再写入；外部记录按设备和记录号幂等，不会自动覆盖人工更正或放行结论。"
    footer={<><Button onClick={close} disabled={committing}>关闭</Button><Button variant="primary" loading={committing} disabled={!preview || !!preview.errors.length || !preview.createdCount} onClick={() => void commit()}>确认写入 {preview?.createdCount ? `${preview.createdCount} 条` : ''}</Button></>}>
    <Notice tone="blue">导入只生成“待人工核对”的批次或监测。即使外部结果为 PASS，也不会自动放行；异常批次保持隔离，异常监测需关联批次后才会触发自动隔离。</Notice>
    <div className="disinfection-import-tools">
      <select className="select" value={selectedDeviceId} onChange={(event) => { setSelectedDeviceId(event.target.value); reset(); }}>
        <option value="">按文件中的设备编号匹配；找不到时使用此设备</option>
        {devices.map((item) => <option key={item.id} value={item.id}>{item.code} · {item.name}{item.externalDeviceId ? ` · ${item.externalDeviceId}` : ''}</option>)}
      </select>
      <Button size="sm" icon={<Download size={13} />} onClick={() => downloadBlob(new Blob([disinfectionCsvTemplate()], { type: 'text/csv;charset=utf-8' }), '消毒设备批次与监测导入模板.csv')}>下载 CSV 模板</Button>
      <Button size="sm" icon={<Download size={13} />} onClick={() => downloadBlob(new Blob([disinfectionJsonTemplate()], { type: 'application/json;charset=utf-8' }), '消毒设备导入模板.json')}>下载 JSON 模板</Button>
    </div>

    <button type="button" className="disinfection-import-drop" onClick={() => fileRef.current?.click()} disabled={loading || committing}>
      <UploadCloud size={26} />
      <strong>{loading ? '正在解析与校验…' : preview ? `已选择 ${preview.fileName}，点击可更换文件` : '选择设备导出的 CSV / JSON 文件'}</strong>
      <small>支持 UTF-8 / GBK 编码、CSV 逗号或标准模板字段；单文件最大 20 MB、最多 1000 行</small>
    </button>
    <input ref={fileRef} type="file" accept=".csv,.txt,.json" className="native-file-input" aria-label="选择消毒设备导入文件" onChange={(event) => void chooseFile(event.target.files?.[0])} />
    {error && <Notice tone="red">{error}</Notice>}
    {result && <Notice tone="green"><CheckCircle2 size={15} />{result}</Notice>}

    {preview && <>
      <div className="disinfection-import-summary">
        <div><strong>{preview.rows.length}</strong><span>总行数</span></div>
        <div className="green"><strong>{preview.createdCount}</strong><span>可新增</span></div>
        <div><strong>{preview.skippedCount}</strong><span>重复跳过</span></div>
        <div className={preview.errors.length || preview.conflictCount ? 'red' : ''}><strong>{preview.errors.length + preview.conflictCount}</strong><span>错误 / 冲突</span></div>
      </div>
      {!!preview.errors.length && <Notice tone="red"><AlertTriangle size={15} />存在 {preview.errors.length} 行错误，必须全部修正后才能写入；本批没有写入任何记录。</Notice>}
      <div className="table-wrap disinfection-import-preview-table">
        <table className="data-table">
          <thead><tr><th>行</th><th>类型 / 外部编号</th><th>设备</th><th>时间</th><th>结果</th><th>预览状态与说明</th></tr></thead>
          <tbody>{preview.rows.slice(0, 200).map((row) => <tr key={`${row.row}-${row.externalRecordId}`}>
            <td>{row.row}</td>
            <td>{row.entity === 'CYCLE' ? '批次' : '监测'}<div className="cell-secondary">{row.externalRecordId || '未填写'}</div></td>
            <td>{devices.find((item) => item.id === row.deviceId)?.code ?? '未匹配'}</td>
            <td>{formatDate(row.startedAt ?? row.sampledAt, true)}</td>
            <td><Badge tone={row.result === 'PASS' ? 'green' : row.result === 'FAIL' ? 'red' : 'orange'}>{row.result}</Badge></td>
            <td className={row.status === 'ERROR' || row.status === 'CONFLICT' ? 'text-red' : ''}>
              {row.status === 'CREATE' ? '可新增' : row.status === 'SKIP' ? '重复，将跳过' : row.status === 'CONFLICT' ? '内容冲突，不覆盖' : '校验失败'}
              {row.message && <div className="cell-secondary">{row.message}</div>}
            </td>
          </tr>)}</tbody>
        </table>
        {preview.rows.length > 200 && <div className="cell-secondary">仅预览前 200 行；写入和校验仍覆盖整个文件。</div>}
      </div>
    </>}

    {!!imports.length && <section className="disinfection-import-history">
      <h3>最近导入</h3>
      {imports.slice(0, 5).map((item) => <div key={item.id}>
        <FileUp size={14} />
        <span><strong>{item.fileName}</strong><small>{formatDate(item.createdAt, true)} · 新增 {item.createdCount} / 跳过 {item.skippedCount} / 冲突 {item.conflictCount}</small></span>
        <Badge tone={item.status === 'COMMITTED' ? 'green' : 'gray'}>{item.status === 'COMMITTED' ? '已写入' : item.status}</Badge>
      </div>)}
    </section>}
  </Modal>;
}
