import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useLiveQuery } from 'dexie-react-hooks';
import { ArrowRight, PackageCheck, Plus, RotateCcw, Search, ShieldX, UserRoundCheck } from 'lucide-react';
import { db } from '@/data/db';
import {
  DISINFECTION_PACK_STATUS_LABELS, localDateTimeInput,
  type DisinfectionCycle, type DisinfectionPack, type DisinfectionUsage,
} from '@/domain/disinfection';
import { useSession } from '@/services/session';
import { formatDate } from '@/services/id';
import {
  registerPackUsage, recallPack, restoreRecalledPack, savePack, scrapPack, voidPackUsage,
} from '@/services/disinfectionPackService';
import { appendPackAttachments, appendUsageAttachments } from '@/services/disinfectionAttachmentService';
import { Badge, Button, Card, EmptyState, Field, Modal, Notice, TableEmpty, useToast } from '@/components/ui';
import { DateTimePicker } from '@/components/DateTimePicker';
import { PatientSelect } from '@/components/PatientSelect';
import { AppendAttachments, AttachmentList, PendingAttachmentPicker } from './DisinfectionAttachments';
import type { PendingDisinfectionAttachment } from '@/services/disinfectionAttachmentService';

function packTone(status: DisinfectionPack['status']) {
  return status === 'AVAILABLE' ? 'green' : status === 'USED' ? 'blue' : status === 'RECALLED' ? 'red' : status === 'SCRAPPED' ? 'gray' : 'orange';
}

export function PacksView({ cycles, devices, users, initialCycleId, onOpenCycle }: {
  cycles: DisinfectionCycle[];
  devices: Array<{ id: string; name: string; code: string }>;
  users: Array<{ id: string; name: string }>;
  initialCycleId?: string;
  onOpenCycle: (cycle: DisinfectionCycle) => void;
}) {
  const { can } = useSession();
  const isAdmin = can('action.disinfectionPackManage');
  const navigate = useNavigate();
  const packs = useLiveQuery(() => db.disinfectionPacks.reverse().sortBy('packedAt'), [], []) ?? [];
  const usages = useLiveQuery(() => db.disinfectionUsages.toArray(), [], []) ?? [];
  const [keyword, setKeyword] = useState('');
  const [status, setStatus] = useState('ALL');
  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<DisinfectionPack>();
  const [usagePack, setUsagePack] = useState<DisinfectionPack>();
  const [detailPack, setDetailPack] = useState<DisinfectionPack>();
  const [reasonTarget, setReasonTarget] = useState<{ pack: DisinfectionPack; action: 'RECALL' | 'SCRAP' | 'RESTORE' }>();
  const [voidTarget, setVoidTarget] = useState<DisinfectionUsage>();
  const cycleMap = useMemo(() => new Map(cycles.map((item) => [item.id, item])), [cycles]);
  const activeUsageByPack = useMemo(() => new Map(usages.filter((item) => item.status === 'ACTIVE' && !item.deletedAt).map((item) => [item.packId, item])), [usages]);
  const filtered = packs.filter((pack) => {
    if (status !== 'ALL' && pack.status !== status) return false;
    const cycle = cycleMap.get(pack.cycleId);
    const haystack = `${pack.packNo} ${pack.name} ${cycle?.cycleNo ?? ''} ${pack.note ?? ''}`.toLowerCase();
    return !keyword.trim() || haystack.includes(keyword.trim().toLowerCase());
  });
  const openNew = () => { setEditing(undefined); setFormOpen(true); };

  return <>
    <Card>
      <div className="card-body disinfection-filter-card">
        <div className="disinfection-filter-row">
          <div className="search-box" style={{ flex: '1 1 260px' }}><Search size={15} /><input className="input" value={keyword} onChange={(event) => setKeyword(event.target.value)} placeholder="搜索包编号、名称、批次号或备注" aria-label="搜索器械包" /></div>
          <select className="select" value={status} onChange={(event) => setStatus(event.target.value)} aria-label="器械包状态筛选">
            <option value="ALL">全部状态</option>
            {Object.entries(DISINFECTION_PACK_STATUS_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
          <span className="disinfection-result-count">共 {filtered.length} 个包</span>
          <Button size="sm" variant="primary" icon={<Plus size={14} />} onClick={openNew}>打包登记</Button>
        </div>
        <Notice tone="gray">器械包必须关联真实灭菌批次。已放行批次的包自动转为可用；异常隔离会召回未使用包，已产生的患者使用记录仍保留供核查。</Notice>
      </div>
      <div className="card-body">
        {filtered.length ? <div className="disinfection-pack-grid">
          {filtered.map((pack) => {
            const cycle = cycleMap.get(pack.cycleId);
            const usage = activeUsageByPack.get(pack.id);
            return <article className="disinfection-pack-card" key={pack.id}>
              <div className="disinfection-pack-card-head">
                <span className="todo-icon"><PackageCheck size={17} /></span>
                <div><strong>{pack.packNo} · {pack.name}</strong><small>{cycle?.cycleNo ?? '批次已不存在'} · {formatDate(pack.packedAt, true)} · {users.find((user) => user.id === pack.packedById)?.name ?? '—'}</small></div>
                <Badge tone={packTone(pack.status)}>{DISINFECTION_PACK_STATUS_LABELS[pack.status]}</Badge>
              </div>
              <div className="disinfection-pack-card-meta">
                <span>失效日期：{pack.expiresAt || '未登记'}</span>
                <span>凭证：{pack.attachments?.length ?? 0} 份</span>
                {usage && <UsagePatient usage={usage} />}
                {pack.recallReason && <span className="text-red" title={pack.recallReason}>原因：{pack.recallReason}</span>}
              </div>
              <div className="disinfection-pack-card-actions">
                {cycle && <Button size="sm" variant="link" onClick={() => onOpenCycle(cycle)}>查看批次</Button>}
                <Button size="sm" variant="link" onClick={() => setDetailPack(pack)}>详情 / 凭证</Button>
                {pack.status === 'AVAILABLE' && <Button size="sm" variant="primary" icon={<UserRoundCheck size={13} />} onClick={() => setUsagePack(pack)}>登记使用</Button>}
                {pack.status === 'USED' && usage && <Button size="sm" variant="link" className="text-red" onClick={() => setVoidTarget(usage)}>撤销误用</Button>}
                {['PACKED', 'AVAILABLE'].includes(pack.status) && <Button size="sm" variant="link" onClick={() => setReasonTarget({ pack, action: 'RECALL' })}>召回 / 停用</Button>}
                {pack.status === 'RECALLED' && isAdmin && <Button size="sm" variant="link" icon={<RotateCcw size={13} />} onClick={() => setReasonTarget({ pack, action: 'RESTORE' })}>复查解除</Button>}
                {['PACKED', 'AVAILABLE', 'RECALLED'].includes(pack.status) && <Button size="sm" variant="link" onClick={() => setReasonTarget({ pack, action: 'SCRAP' })}>报废</Button>}
                {pack.status !== 'USED' && <Button size="sm" variant="link" onClick={() => { setEditing(pack); setFormOpen(true); }}>更正</Button>}
              </div>
            </article>;
          })}
        </div> : <EmptyState compact icon={<PackageCheck size={28} />} title={packs.length ? '没有符合条件的器械包' : '尚未登记器械包'} description="打包并关联已灭菌批次后，可登记患者使用并支持异常召回追溯。" action={<Button size="sm" variant="primary" onClick={openNew}>打包登记</Button>} />}
      </div>
    </Card>

    <Card style={{ marginTop: 13 }}>
      <div className="card-header"><div className="card-title"><UserRoundCheck size={16} />最近患者使用记录</div><Button variant="link" size="sm" onClick={() => navigate('/patients')}>到患者详情查看<ArrowRight size={13} /></Button></div>
      <div className="table-wrap"><table className="data-table">
        <thead><tr><th>器械包</th><th>患者 / 就诊</th><th>使用时间 / 登记人</th><th>状态</th><th>备注 / 撤销原因</th><th>操作</th></tr></thead>
        <tbody>{[...usages].sort((a, b) => b.usedAt.localeCompare(a.usedAt)).slice(0, 20).map((usage) => <UsageRow key={usage.id} usage={usage} packs={packs} onVoid={() => setVoidTarget(usage)} />)}</tbody>
      </table></div>
    </Card>

    {formOpen && <PackFormModal open pack={editing} cycles={cycles} initialCycleId={initialCycleId} onClose={() => setFormOpen(false)} />}
    {usagePack && <UsageFormModal pack={usagePack} onClose={() => setUsagePack(undefined)} />}
    {detailPack && <PackDetailModal pack={packs.find((item) => item.id === detailPack.id) ?? detailPack} users={users} onClose={() => setDetailPack(undefined)} />}
    {reasonTarget && <PackReasonModal target={reasonTarget} onClose={() => setReasonTarget(undefined)} />}
    {voidTarget && <VoidUsageModal usage={voidTarget} onClose={() => setVoidTarget(undefined)} />}
  </>;
}

function UsagePatient({ usage }: { usage: DisinfectionUsage }) {
  const patient = useLiveQuery(() => db.patients.get(usage.patientId), [usage.patientId]);
  return <span>患者：{patient?.name ?? usage.patientId.slice(-6)}</span>;
}

function UsageRow({ usage, packs, onVoid }: { usage: DisinfectionUsage; packs: DisinfectionPack[]; onVoid: () => void }) {
  const patient = useLiveQuery(() => db.patients.get(usage.patientId), [usage.patientId]);
  const encounter = useLiveQuery(() => db.encounters.get(usage.encounterId), [usage.encounterId]);
  const navigate = useNavigate();
  const pack = packs.find((item) => item.id === usage.packId);
  return <tr>
    <td><strong>{pack?.packNo ?? '未知包'}</strong><div className="cell-secondary">{pack?.name}</div></td>
    <td><button type="button" className="patient-link" onClick={() => navigate(`/patients/${usage.patientId}?tab=disinfection`)}>{patient?.name ?? '未知患者'}</button><div className="cell-secondary">{encounter ? formatDate(encounter.scheduledAt, true) : '就诊已删除或不存在'}</div></td>
    <td>{formatDate(usage.usedAt, true)}<div className="cell-secondary">登记人 {usage.usedById.slice(-6)}</div></td>
    <td><Badge tone={usage.status === 'ACTIVE' ? 'green' : 'gray'}>{usage.status === 'ACTIVE' ? '有效' : '已撤销'}</Badge></td>
    <td className="disinfection-note-cell" title={usage.voidReason ?? usage.note}>{usage.voidReason ?? usage.note ?? '—'}</td>
    <td>{usage.status === 'ACTIVE' && <Button size="sm" variant="link" onClick={onVoid}>撤销</Button>}<Button size="sm" variant="link" onClick={() => navigate(`/patients/${usage.patientId}?tab=disinfection`)}>追溯</Button></td>
  </tr>;
}

function PackFormModal({ open, pack, cycles, initialCycleId, onClose }: { open: boolean; pack?: DisinfectionPack; cycles: DisinfectionCycle[]; initialCycleId?: string; onClose: () => void }) {
  const { currentUser } = useSession();
  const { toast } = useToast();
  const [packNo, setPackNo] = useState('');
  const [name, setName] = useState('');
  const [cycleId, setCycleId] = useState('');
  const [packedAt, setPackedAt] = useState(localDateTimeInput());
  const [expiresAt, setExpiresAt] = useState('');
  const [note, setNote] = useState('');
  const [files, setFiles] = useState<PendingDisinfectionAttachment[]>([]);
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    if (!open) return;
    setPackNo(pack?.packNo ?? ''); setName(pack?.name ?? ''); setCycleId(pack?.cycleId ?? initialCycleId ?? cycles[0]?.id ?? '');
    setPackedAt(pack?.packedAt ?? localDateTimeInput()); setExpiresAt(pack?.expiresAt ?? ''); setNote(pack?.note ?? ''); setFiles([]);
  }, [open, pack?.id, initialCycleId]);
  const submit = async () => {
    if (!currentUser) return;
    setSaving(true);
    try {
      await savePack({ id: pack?.id, packNo, name, cycleId, packedAt, expiresAt, note, attachments: files }, currentUser.id);
      toast(pack ? '器械包信息已更正' : '器械包已登记'); onClose();
    } catch (error) { toast(error instanceof Error ? error.message : '保存失败', 'error'); }
    finally { setSaving(false); }
  };
  return <Modal open onClose={() => !saving && onClose()} title={pack ? `更正器械包 ${pack.packNo}` : '打包登记'} width={680}
    description="失效日期由操作员按包装材料、设备说明和门诊制度填写；系统不提供默认有效期。"
    footer={<><Button onClick={onClose} disabled={saving}>取消</Button><Button variant="primary" loading={saving} onClick={() => void submit()}>保存器械包</Button></>}>
    <div className="form-grid two-columns">
      <Field label="包编号 / 条码" required><input className="input" value={packNo} onChange={(event) => setPackNo(event.target.value)} placeholder="扫描或输入唯一包编号" /></Field>
      <Field label="包名称" required><input className="input" value={name} onChange={(event) => setName(event.target.value)} placeholder="如：口腔检查器械包、拔牙包" /></Field>
      <Field label="灭菌批次" required className="span-2"><select className="select" value={cycleId} onChange={(event) => setCycleId(event.target.value)}><option value="">请选择批次</option>{cycles.filter((cycle) => !cycle.deletedAt).map((cycle) => <option key={cycle.id} value={cycle.id}>{cycle.cycleNo} · {formatDate(cycle.startedAt, true)} · {cycle.result}</option>)}</select></Field>
      <Field label="打包时间" required><DateTimePicker trigger="input" showTime value={packedAt} onChange={setPackedAt} /></Field>
      <Field label="失效日期"><DateTimePicker trigger="input" value={expiresAt} onChange={setExpiresAt} /></Field>
      <Field label="备注" className="span-2"><textarea className="textarea" rows={2} value={note} onChange={(event) => setNote(event.target.value)} placeholder="包内器械、包装方式或核对说明" /></Field>
      <PendingAttachmentPicker value={files} onChange={setFiles} kinds={['PACKAGING', 'PACK_LABEL', 'PHYSICAL_CHEMICAL', 'OTHER']} label="包装、标识与指示卡照片" />
      {!!pack?.attachments?.length && <Field label="已保存凭证" className="span-2"><AttachmentList attachments={pack.attachments} owner={{ type: 'PACK', id: pack.id }} kinds={['PACKAGING', 'PACK_LABEL', 'PHYSICAL_CHEMICAL', 'OTHER']} /></Field>}
    </div>
  </Modal>;
}

function UsageFormModal({ pack, onClose }: { pack: DisinfectionPack; onClose: () => void }) {
  const { currentUser } = useSession();
  const { toast } = useToast();
  const [patientId, setPatientId] = useState('');
  const [encounterId, setEncounterId] = useState('');
  const [usedAt, setUsedAt] = useState(localDateTimeInput());
  const [note, setNote] = useState('');
  const [files, setFiles] = useState<PendingDisinfectionAttachment[]>([]);
  const [saving, setSaving] = useState(false);
  const encounters = useLiveQuery(async () => patientId ? (await db.encounters.where('patientId').equals(patientId).toArray()).filter((item) => !item.deletedAt && item.status !== 'CANCELLED').sort((a, b) => b.scheduledAt.localeCompare(a.scheduledAt)).slice(0, 80) : [], [patientId], []);
  const submit = async () => {
    if (!currentUser) return;
    setSaving(true);
    try {
      await registerPackUsage({ packId: pack.id, patientId, encounterId, usedAt, note, attachments: files }, currentUser.id);
      toast(`器械包 ${pack.packNo} 使用已登记`); onClose();
    } catch (error) { toast(error instanceof Error ? error.message : '登记失败', 'error'); }
    finally { setSaving(false); }
  };
  return <Modal open onClose={() => !saving && onClose()} title={`登记使用 · ${pack.packNo}`} width={650}
    description={`${pack.name}；仅可用于与所选患者匹配的有效就诊。此操作不会自动生成收费或诊断。`}
    footer={<><Button onClick={onClose} disabled={saving}>取消</Button><Button variant="primary" loading={saving} disabled={!patientId || !encounterId} onClick={() => void submit()}>确认使用登记</Button></>}>
    <Notice tone="blue">请按实际使用的包逐件扫描登记。未登记不代表未使用；异常批次的患者范围只能依据这些已登记记录核查。</Notice>
    <div className="form-grid two-columns">
      <Field label="患者" required className="span-2"><PatientSelect value={patientId} onChange={(value) => { setPatientId(value ?? ''); setEncounterId(''); }} /></Field>
      <Field label="就诊" required className="span-2"><select className="select" value={encounterId} disabled={!patientId} onChange={(event) => setEncounterId(event.target.value)}><option value="">请选择本次就诊</option>{(encounters ?? []).map((item) => <option key={item.id} value={item.id}>{formatDate(item.scheduledAt, true)} · {item.visitType} · {item.status}</option>)}</select></Field>
      <Field label="实际使用时间" required className="span-2"><DateTimePicker trigger="input" showTime value={usedAt} max={localDateTimeInput()} onChange={setUsedAt} /></Field>
      <Field label="使用备注" className="span-2"><textarea className="textarea" rows={2} value={note} onChange={(event) => setNote(event.target.value)} placeholder="治疗项目、使用牙位或核对说明（可选）" /></Field>
      <PendingAttachmentPicker value={files} onChange={setFiles} kinds={['USAGE_EVIDENCE', 'PACK_LABEL', 'OTHER']} label="使用 / 包条码凭证" />
    </div>
  </Modal>;
}

function PackDetailModal({ pack, users, onClose }: { pack: DisinfectionPack; users: Array<{ id: string; name: string }>; onClose: () => void }) {
  const { currentUser } = useSession();
  const usages = useLiveQuery(() => db.disinfectionUsages.where('packId').equals(pack.id).toArray(), [pack.id], []);
  return <Modal open onClose={onClose} title={`器械包 · ${pack.packNo}`} width={720} footer={<Button onClick={onClose}>关闭</Button>}>
    <div className="disinfection-detail-head"><Badge tone={packTone(pack.status)}>{DISINFECTION_PACK_STATUS_LABELS[pack.status]}</Badge><span>{pack.name}</span></div>
    <dl className="disinfection-detail-grid">
      <div><dt>打包时间 / 打包人</dt><dd>{formatDate(pack.packedAt, true)} · {users.find((user) => user.id === pack.packedById)?.name ?? '—'}</dd></div>
      <div><dt>失效日期</dt><dd>{pack.expiresAt || '未登记'}</dd></div>
      <div className="span-2"><dt>备注</dt><dd>{pack.note || '—'}</dd></div>
      {pack.recallReason && <div className="span-2"><dt>召回 / 停用原因</dt><dd className="text-red pre-wrap">{pack.recallReason}</dd></div>}
      {pack.scrapReason && <div className="span-2"><dt>报废原因</dt><dd>{pack.scrapReason}</dd></div>}
    </dl>
    <section className="disinfection-flow-section">
      <div className="disinfection-section-title"><h3>包装与使用凭证</h3>{currentUser && <AppendAttachments onAppend={async (files) => { await appendPackAttachments(pack.id, files, currentUser.id); }} kinds={['PACKAGING', 'PACK_LABEL', 'USAGE_EVIDENCE', 'OTHER']} />}</div>
      <AttachmentList attachments={pack.attachments} users={users} owner={{ type: 'PACK', id: pack.id }} kinds={['PACKAGING', 'PACK_LABEL', 'USAGE_EVIDENCE', 'OTHER']} />
    </section>
    <section className="disinfection-flow-section"><h3>使用与撤销历史</h3>{(usages ?? []).map((usage) => <div key={usage.id} className="disinfection-usage-history-item">
      <div className="disinfection-patient-trace-row" style={{ width: '100%' }}><UsagePatient usage={usage} /><div><strong>{formatDate(usage.usedAt, true)}</strong><small>{usage.note || '无备注'}</small></div><Badge tone={usage.status === 'ACTIVE' ? 'green' : 'gray'}>{usage.status === 'ACTIVE' ? '有效' : '已撤销'}</Badge><span>{usage.voidReason || '—'}</span></div>
      <div className="disinfection-usage-attachments"><AttachmentList attachments={usage.attachments} users={users} emptyText="本次使用登记暂无照片" owner={{ type: 'USAGE', id: usage.id }} kinds={['USAGE_EVIDENCE', 'PACK_LABEL', 'OTHER']} />
        {currentUser && <AppendAttachments compact kinds={['USAGE_EVIDENCE', 'PACK_LABEL', 'OTHER']} onAppend={(files) => appendUsageAttachments(usage.id, files, currentUser.id)} />}
      </div>
    </div>)}{!(usages ?? []).length && <div className="cell-secondary">暂无患者使用登记。</div>}</section>
  </Modal>;
}

function PackReasonModal({ target, onClose }: { target: { pack: DisinfectionPack; action: 'RECALL' | 'SCRAP' | 'RESTORE' }; onClose: () => void }) {
  const { currentUser } = useSession();
  const { toast } = useToast();
  const [reason, setReason] = useState('');
  const [saving, setSaving] = useState(false);
  const labels = { RECALL: '召回 / 停用', SCRAP: '报废', RESTORE: '复查解除召回' };
  const submit = async () => {
    if (!currentUser) return;
    setSaving(true);
    try {
      if (target.action === 'RECALL') await recallPack(target.pack.id, reason, currentUser.id);
      else if (target.action === 'SCRAP') await scrapPack(target.pack.id, reason, currentUser.id);
      else await restoreRecalledPack(target.pack.id, reason, currentUser.id);
      toast(`${labels[target.action]}已记录并留痕`); onClose();
    } catch (error) { toast(error instanceof Error ? error.message : '操作失败', 'error'); }
    finally { setSaving(false); }
  };
  return <Modal open onClose={() => !saving && onClose()} title={`${labels[target.action]} · ${target.pack.packNo}`} width={500}
    footer={<><Button onClick={onClose} disabled={saving}>取消</Button><Button variant={target.action === 'RESTORE' ? 'primary' : 'danger'} loading={saving} onClick={() => void submit()}>确认{labels[target.action]}</Button></>}>
    {target.action === 'RECALL' && <Notice tone="orange">仅召回尚未使用的包。已有患者使用记录不会删除，需在批次异常中单独核查。</Notice>}
    {target.action === 'RESTORE' && <Notice tone="blue">解除召回前必须确认所属批次已完成异常复查并处于放行状态。</Notice>}
    <Field label={target.action === 'RESTORE' ? '复查依据（必填）' : '原因（必填）'} required><textarea className="textarea" rows={4} value={reason} onChange={(event) => setReason(event.target.value)} /></Field>
  </Modal>;
}

function VoidUsageModal({ usage, onClose }: { usage: DisinfectionUsage; onClose: () => void }) {
  const { currentUser } = useSession();
  const { toast } = useToast();
  const [reason, setReason] = useState('');
  const [saving, setSaving] = useState(false);
  const submit = async () => {
    if (!currentUser) return;
    setSaving(true);
    try { await voidPackUsage(usage.id, reason, currentUser.id); toast('原使用登记已标记撤销并保留审计'); onClose(); }
    catch (error) { toast(error instanceof Error ? error.message : '撤销失败', 'error'); }
    finally { setSaving(false); }
  };
  return <Modal open onClose={() => !saving && onClose()} title="撤销器械包使用登记" width={500}
    footer={<><Button onClick={onClose} disabled={saving}>取消</Button><Button variant="danger" loading={saving} onClick={() => void submit()}>确认撤销</Button></>}>
    <Notice tone="orange">适用于误扫、选错患者或就诊。原记录不会物理删除；撤销后可重新登记，所有变更保留审计。</Notice>
    <Field label="撤销原因" required><textarea className="textarea" rows={4} value={reason} onChange={(event) => setReason(event.target.value)} placeholder="说明误扫或选错的具体情况" /></Field>
  </Modal>;
}

export function CycleTraceSummary({ cycleId, onGoPacks }: { cycleId: string; onGoPacks?: () => void }) {
  const packs = useLiveQuery(() => db.disinfectionPacks.where('cycleId').equals(cycleId).toArray(), [cycleId], []) ?? [];
  const usages = useLiveQuery(() => db.disinfectionUsages.where('cycleId').equals(cycleId).toArray(), [cycleId], []) ?? [];
  const activeUsages = usages.filter((usage) => usage.status === 'ACTIVE' && !usage.deletedAt);
  return <section className="disinfection-flow-section">
    <div className="disinfection-section-title"><h3>器械包与患者使用</h3>{onGoPacks && <Button size="sm" variant="link" onClick={onGoPacks}>前往器械包追溯<ArrowRight size={13} /></Button>}</div>
    <div className="cell-secondary">本批次登记 {packs.length} 个器械包，{activeUsages.length} 条有效患者使用记录。已撤销记录不计入有效使用。</div>
    {activeUsages.length > 0 && <div className="table-wrap"><table className="data-table">
      <thead><tr><th>患者</th><th>器械包</th><th>使用时间</th><th>状态</th></tr></thead>
      <tbody>{activeUsages.map((usage) => <CycleUsageRow key={usage.id} usage={usage} pack={packs.find((pack) => pack.id === usage.packId)} />)}</tbody>
    </table></div>}
    {!packs.length && <div className="disinfection-attachment-empty"><PackageCheck size={15} />本批次尚未打包登记；如需患者级召回追溯，请在“器械包追溯”中登记。</div>}
  </section>;
}

function CycleUsageRow({ usage, pack }: { usage: DisinfectionUsage; pack?: DisinfectionPack }) {
  const patient = useLiveQuery(() => db.patients.get(usage.patientId), [usage.patientId]);
  return <tr><td>{patient?.name ?? '未知患者'}</td><td>{pack?.packNo ?? '未知包'} · {pack?.name ?? ''}</td><td>{formatDate(usage.usedAt, true)}</td><td><Badge tone="green">有效</Badge></td></tr>;
}

export function PatientDisinfectionTrace({ patientId, encounterId }: { patientId: string; encounterId?: string }) {
  const navigate = useNavigate();
  const usages = useLiveQuery(() => db.disinfectionUsages.where('patientId').equals(patientId).reverse().sortBy('usedAt'), [patientId], []) ?? [];
  const packs = useLiveQuery(() => db.disinfectionPacks.toArray(), [], []) ?? [];
  const cycles = useLiveQuery(() => db.disinfectionCycles.toArray(), [], []) ?? [];
  const devices = useLiveQuery(() => db.disinfectionDevices.toArray(), [], []) ?? [];
  const visible = encounterId ? usages.filter((usage) => usage.encounterId === encounterId) : usages;
  if (!visible.length) return <Card><div className="card-header"><div className="card-title"><ShieldX size={16} />消毒追溯</div></div><div className="card-body"><TableEmpty colSpan={1} text={encounterId ? '本次就诊暂无器械包使用登记' : '该患者暂无器械包使用登记；未登记不代表未使用'} /></div></Card>;
  return <div className="disinfection-patient-trace">
    <Notice tone="gray">以下为已登记的器械包使用关系。异常批次可据此定位患者；是否需要召回、复查或联系患者由门诊按院感制度评估，系统不自动生成诊断或联系患者。</Notice>
    {visible.map((usage) => {
      const pack = packs.find((item) => item.id === usage.packId);
      const cycle = cycles.find((item) => item.id === usage.cycleId);
      const device = devices.find((item) => item.id === usage.deviceId);
      return <article className="disinfection-patient-trace-row" key={usage.id}>
        <div><strong>{pack?.packNo ?? '未知包'} · {pack?.name ?? '—'}</strong><small>{usage.status === 'VOIDED' ? `已撤销：${usage.voidReason}` : usage.note || '有效使用登记'}</small></div>
        <div><strong>{cycle?.cycleNo ?? '批次缺失'}</strong><small>{device?.name ?? '未知设备'} · 灭菌 {cycle ? formatDate(cycle.startedAt, true) : '—'}</small></div>
        <div><strong>使用 {formatDate(usage.usedAt, true)}</strong><small>失效日期 {pack?.expiresAt || '未登记'} · {cycle?.releaseStatus === 'RELEASED' ? '批次已放行' : '批次未放行 / 已变更'}</small></div>
        <div><Badge tone={usage.status === 'ACTIVE' ? cycle?.releaseStatus === 'RELEASED' ? 'green' : 'red' : 'gray'}>{usage.status === 'VOIDED' ? '登记已撤销' : cycle?.releaseStatus === 'QUARANTINED' ? '批次隔离，需核查' : '有效登记'}</Badge><Button size="sm" variant="link" onClick={() => navigate('/disinfection/packs')}>消毒追溯</Button></div>
      </article>;
    })}
  </div>;
}
