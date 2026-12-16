import React, { useMemo, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { Download, Search, ShieldCheck } from 'lucide-react';
import { db } from '@/data/db';
import { formatDate } from '@/services/id';
import { exportAuditCsv } from '@/services/exportService';
import { Badge, Button, Card, Modal, PageHeader, TableEmpty } from '@/components/ui';
import { DateTimePicker } from '@/components/DateTimePicker';
import type { AuditEvent } from '@/domain/types';

const ENTITY_LABELS: Record<string, string> = {
  PatientFamilyRelation: '亲友关系',
  FamilyRelationType: '亲友关系称谓',
  DisinfectionDevice: '消毒设备',
  DisinfectionCycle: '消毒批次',
  DisinfectionMonitoring: '消毒监测',
  DisinfectionReport: '消毒报告',
  DisinfectionPack: '器械包',
  DisinfectionUsage: '器械包使用',
  DisinfectionCycleAttachment: '批次凭证',
  DisinfectionMonitoringAttachment: '监测凭证',
  DisinfectionPackAttachment: '器械包凭证',
  DisinfectionUsageAttachment: '使用凭证',
  DisinfectionAttachment: '凭证信息修改',
  DisinfectionDeviceImport: '设备记录导入',
  RoutineTask: '例行工作',
};

const ACTION_LABELS: Record<string, string> = {
  CREATE: '新建', UPDATE: '修改', VIEW: '查看', CONFIRM: '确认', REVISE: '修订', VOID: '作废',
  SUBMIT: '提交', SIGN: '签署', PUBLISH: '发布', REVOKE: '撤回', DELETE: '移除', EXPORT: '导出',
  IMPORT: '导入', RESTORE: '恢复', LOGIN: '登录',
};

export function AuditPage() {
  const [keyword, setKeyword] = useState('');
  const [action, setAction] = useState('ALL');
  const [entityType, setEntityType] = useState('ALL');
  const [selected, setSelected] = useState<AuditEvent>();
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const events = useLiveQuery(() => db.auditEvents.reverse().sortBy('createdAt'), [], []) ?? [];
  const users = useLiveQuery(() => db.users.toArray(), [], []) ?? [];
  const userMap = new Map(users.map((u) => [u.id, u.name]));
  const rangeError = !!dateFrom && !!dateTo && dateFrom > dateTo;
  const filtered = useMemo(() => events.filter((event) => {
    if (action !== 'ALL' && event.action !== action) return false;
    if (entityType !== 'ALL' && event.entityType !== entityType) return false;
    if (keyword && !`${event.summary}${event.entityId}${event.actorId}${event.requestId}`.toLowerCase().includes(keyword.toLowerCase())) return false;
    const createdAt = new Date(event.createdAt).getTime();
    if (dateFrom && createdAt < new Date(`${dateFrom}T00:00:00`).getTime()) return false;
    if (dateTo && createdAt > new Date(`${dateTo}T23:59:59.999`).getTime()) return false;
    return true;
  }), [events, action, entityType, keyword, dateFrom, dateTo]);

  return <>
    <PageHeader title="审计日志" description="关键业务新增、修改、确认、修订、作废、发布、导出与恢复均留痕。本地日志可被本机管理员通过备份恢复影响，云端将追加只读与防篡改存储。"
      actions={<Button icon={<Download size={15} />} disabled={!filtered.length} onClick={() => exportAuditCsv(filtered)}>导出当前日志</Button>} />
    <Card>
      <div className="card-body" style={{ paddingBottom: 13 }}><div className="toolbar">
        <div className="search-box" style={{ width: 300 }}><Search size={15} /><input className="input" value={keyword} onChange={(e) => setKeyword(e.target.value)} placeholder="摘要 / 对象 ID / 请求 ID" /></div>
        <select className="select filter-select" value={action} onChange={(e) => setAction(e.target.value)}><option value="ALL">全部动作</option>{Object.entries(ACTION_LABELS).map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select>
        <select className="select filter-select" value={entityType} onChange={(e) => setEntityType(e.target.value)}><option value="ALL">全部对象</option>{[...new Set(events.map((e) => e.entityType))].map((type) => <option key={type}>{type}</option>)}</select>
        <DateTimePicker className="input filter-select" trigger="input" value={dateFrom} max={dateTo || undefined} onChange={(next) => setDateFrom(next)} aria-label="开始日期" />
        <DateTimePicker className="input filter-select" trigger="input" value={dateTo} min={dateFrom || undefined} onChange={(next) => setDateTo(next)} aria-label="结束日期" />
        <Button onClick={() => { setKeyword(''); setAction('ALL'); setEntityType('ALL'); setDateFrom(''); setDateTo(''); }}>重置</Button>
        {rangeError && <span className="cell-secondary" style={{ color: '#ff4d4d' }}>开始日期不能晚于结束日期</span>}
        <div className="toolbar-spacer" /><span className="cell-secondary">{filtered.length} 条事件</span>
      </div></div>
      <table className="data-table">
        <thead><tr><th>时间</th><th>操作者</th><th>动作</th><th>对象</th><th>摘要</th><th>结果</th><th>来源</th><th>请求 ID</th></tr></thead>
        <tbody>{filtered.slice(0, 300).map((event) => <tr key={event.id} className="clickable" onClick={() => setSelected(event)}>
          <td style={{ whiteSpace: 'nowrap' }}>{formatDate(event.createdAt, true)}</td>
          <td>{userMap.get(event.actorId) ?? event.actorId}</td>
          <td><Badge tone={event.action === 'DELETE' || event.action === 'VOID' || event.action === 'REVOKE' ? 'red' : event.action === 'CONFIRM' || event.action === 'PUBLISH' ? 'green' : 'blue'}>{ACTION_LABELS[event.action] ?? event.action}</Badge></td>
          <td>{ENTITY_LABELS[event.entityType] ?? event.entityType}<div className="cell-secondary">{event.entityType} · {event.entityId.slice(0, 14)}…</div></td>
          <td style={{ maxWidth: 440 }}><div style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{event.summary}</div></td>
          <td>{event.result === 'SUCCESS' ? <Badge tone="green">成功</Badge> : <Badge tone="red">{event.result}</Badge>}</td>
          <td>{event.source}</td><td><code style={{ fontSize: 10 }}>{event.requestId.slice(0, 12)}</code></td>
        </tr>)}{!filtered.length && <TableEmpty colSpan={8} text="暂无审计事件" />}</tbody>
      </table>
      {filtered.length > 300 && <div className="table-summary">仅展示前 300 条，请导出 CSV 查看全部 {filtered.length} 条。</div>}
    </Card>
    <Modal open={!!selected} onClose={() => setSelected(undefined)} title="审计事件详情" width={760}
      footer={<Button onClick={() => setSelected(undefined)}>关闭</Button>}>
      {selected && <div>
        <dl className="definition-list">
          <div className="definition-row"><dt>事件 ID</dt><dd>{selected.id}</dd></div>
          <div className="definition-row"><dt>时间</dt><dd>{formatDate(selected.createdAt, true)}</dd></div>
          <div className="definition-row"><dt>操作者</dt><dd>{userMap.get(selected.actorId) ?? selected.actorId}</dd></div>
          <div className="definition-row"><dt>请求 ID</dt><dd>{selected.requestId}</dd></div>
          <div className="definition-row"><dt>摘要</dt><dd>{selected.summary}</dd></div>
        </dl>
        <h3 style={{ fontSize: 12, margin: '16px 0 7px' }}>变更前</h3>
        <pre className="audit-json">{selected.before ? JSON.stringify(selected.before, null, 2) : '无 / 未记录'}</pre>
        <h3 style={{ fontSize: 12, margin: '16px 0 7px' }}>变更后</h3>
        <pre className="audit-json">{selected.after ? JSON.stringify(selected.after, null, 2) : '无 / 未记录'}</pre>
      </div>}
    </Modal>
  </>;
}

export function AuditShield() { return <ShieldCheck size={16} />; }
