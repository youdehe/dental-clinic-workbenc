import { useEffect, useMemo, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { ChevronDown, ChevronLeft, ChevronRight, Plus } from 'lucide-react';
import { db } from '@/data/db';
import type { FollowUp, FollowUpType, Patient } from '@/domain/types';
import { FOLLOW_UP_TYPE_LABELS } from '@/domain/labels';
import { useSession } from '@/services/session';
import {
  cancelFollowUp, completeFollowUp, deleteFollowUp, formatFollowUpTime, normalizeLocalDateTime, saveFollowUp,
} from '@/services/followUpService';
import { Field, Modal, useToast } from '@/components/ui';
import { DateTimePicker } from '@/components/DateTimePicker';

const TYPE_OPTIONS: FollowUpType[] = ['POST_OP', 'VISIT', 'PERIODONTAL', 'MATERIAL', 'REPORT'];
const TYPE_SHORT: Record<FollowUpType, string> = {
  POST_OP: '术后回访',
  VISIT: '就诊回访',
  PERIODONTAL: '牙周复查',
  MATERIAL: '资料回访',
  REPORT: '报告沟通',
};

type StatusFilter = 'ALL' | 'PENDING' | 'DONE' | 'CANCELLED';

const STATUS_OPTIONS: Array<{ value: StatusFilter; label: string }> = [
  { value: 'ALL', label: '全部' },
  { value: 'PENDING', label: '未回访' },
  { value: 'DONE', label: '已回访' },
  { value: 'CANCELLED', label: '已取消' },
];

function nowLocalInput(): string {
  const date = new Date();
  date.setSeconds(0, 0);
  const offset = date.getTimezoneOffset() * 60000;
  return new Date(date.getTime() - offset).toISOString().slice(0, 16);
}

function effectiveStatus(item: FollowUp): 'PENDING' | 'DONE' | 'CANCELLED' {
  if (item.status === 'DONE') return 'DONE';
  if (item.status === 'CANCELLED') return 'CANCELLED';
  return 'PENDING';
}

function statusText(item: FollowUp): string {
  const status = effectiveStatus(item);
  if (status === 'DONE') return '已回访';
  if (status === 'CANCELLED') return '已取消';
  return '未回访';
}

export function FollowUpPanel({ patient }: { patient: Patient }) {
  const { currentUser } = useSession();
  const { toast } = useToast();
  const followUps = useLiveQuery(
    () => db.followUps.where('patientId').equals(patient.id).and((item) => !item.deletedAt).toArray(),
    [patient.id],
    [] as FollowUp[],
  ) ?? [];
  const users = useLiveQuery(() => db.users.toArray(), [], []) ?? [];

  const [statusDraft, setStatusDraft] = useState<StatusFilter>('ALL');
  const [typeDraft, setTypeDraft] = useState<'ALL' | FollowUpType>('ALL');
  const [assigneeDraft, setAssigneeDraft] = useState('ALL');
  const [filters, setFilters] = useState<{ status: StatusFilter; type: 'ALL' | FollowUpType; assignee: string }>({
    status: 'ALL', type: 'ALL', assignee: 'ALL',
  });
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const [menuId, setMenuId] = useState<string | null>(null);

  const [editTarget, setEditTarget] = useState<FollowUp | null>(null);
  const [editOpen, setEditOpen] = useState(false);
  const [dueAt, setDueAt] = useState('');
  const [type, setType] = useState<FollowUpType>('POST_OP');
  const [assigneeId, setAssigneeId] = useState('');
  const [note, setNote] = useState('');
  const [saving, setSaving] = useState(false);

  const [executeTarget, setExecuteTarget] = useState<FollowUp | null>(null);
  const [actualAt, setActualAt] = useState('');
  const [actualById, setActualById] = useState('');
  const [result, setResult] = useState('');
  const [cancelTarget, setCancelTarget] = useState<FollowUp | null>(null);
  const [cancelReason, setCancelReason] = useState('');
  const [deleteTarget, setDeleteTarget] = useState<FollowUp | null>(null);

  const filtered = useMemo(() => followUps.filter((item) => {
    if (filters.status !== 'ALL' && effectiveStatus(item) !== filters.status) return false;
    if (filters.type !== 'ALL' && item.type !== filters.type) return false;
    if (filters.assignee !== 'ALL' && item.assigneeId !== filters.assignee) return false;
    return true;
  }).sort((a, b) => b.dueDate.localeCompare(a.dueDate)), [followUps, filters]);

  const total = filtered.length;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const safePage = Math.min(page, totalPages);
  const pageRows = filtered.slice((safePage - 1) * pageSize, safePage * pageSize);

  useEffect(() => { setPage(1); setMenuId(null); }, [patient.id]);
  useEffect(() => { if (page > totalPages) setPage(totalPages); }, [page, totalPages]);
  useEffect(() => {
    if (!menuId) return;
    const closeMenu = (event: MouseEvent) => {
      if (!(event.target as HTMLElement).closest('.fu-more-wrap')) setMenuId(null);
    };
    document.addEventListener('mousedown', closeMenu);
    return () => document.removeEventListener('mousedown', closeMenu);
  }, [menuId]);

  const applyFilters = () => {
    setFilters({ status: statusDraft, type: typeDraft, assignee: assigneeDraft });
    setPage(1);
  };
  const resetFilters = () => {
    setStatusDraft('ALL');
    setTypeDraft('ALL');
    setAssigneeDraft('ALL');
    setFilters({ status: 'ALL', type: 'ALL', assignee: 'ALL' });
    setPage(1);
  };

  const openCreate = () => {
    setEditTarget(null);
    setDueAt(nowLocalInput());
    setType('POST_OP');
    setAssigneeId(currentUser?.id ?? '');
    setNote('');
    setEditOpen(true);
  };

  const openEdit = (item: FollowUp) => {
    setEditTarget(item);
    setDueAt(normalizeLocalDateTime(item.dueDate));
    setType(item.type);
    setAssigneeId(item.assigneeId ?? '');
    setNote(item.note ?? '');
    setEditOpen(true);
    setMenuId(null);
  };

  const savePlan = async () => {
    if (!currentUser?.id) { toast('请先选择当前员工账号。', 'error'); return; }
    if (!dueAt) { toast('请选择计划回访时间。', 'error'); return; }
    if (!note.trim()) { toast('请填写回访内容。', 'error'); return; }
    setSaving(true);
    try {
      await saveFollowUp({
        id: editTarget?.id,
        patientId: patient.id,
        encounterId: editTarget?.encounterId,
        examId: editTarget?.examId,
        dueDate: dueAt,
        type,
        assigneeId: assigneeId || undefined,
        note: note.trim(),
      }, currentUser.id);
      toast(editTarget ? '回访计划已更新。' : '回访计划已创建。', 'success');
      setEditOpen(false);
    } catch (error) {
      toast(error instanceof Error ? error.message : '保存失败。', 'error');
    } finally {
      setSaving(false);
    }
  };

  const submitResult = async () => {
    if (!executeTarget || !currentUser?.id) return;
    if (!result.trim()) { toast('请填写回访结果。', 'error'); return; }
    setSaving(true);
    try {
      await completeFollowUp(executeTarget.id, result, currentUser.id, undefined, actualAt, actualById);
      toast('回访已完成。', 'success');
      setExecuteTarget(null);
      setResult('');
    } catch (error) {
      toast(error instanceof Error ? error.message : '提交失败。', 'error');
    } finally {
      setSaving(false);
    }
  };

  const submitCancel = async () => {
    if (!cancelTarget || !currentUser?.id) return;
    if (!cancelReason.trim()) { toast('请填写取消原因。', 'error'); return; }
    setSaving(true);
    try {
      await cancelFollowUp(cancelTarget.id, cancelReason, currentUser.id);
      toast('回访已取消。', 'success');
      setCancelTarget(null);
      setCancelReason('');
    } catch (error) {
      toast(error instanceof Error ? error.message : '取消失败。', 'error');
    } finally {
      setSaving(false);
    }
  };

  const submitDelete = async () => {
    if (!deleteTarget || !currentUser?.id) return;
    setSaving(true);
    try {
      await deleteFollowUp(deleteTarget.id, currentUser.id);
      toast('回访记录已删除。', 'success');
      setDeleteTarget(null);
    } catch (error) {
      toast(error instanceof Error ? error.message : '删除失败。', 'error');
    } finally {
      setSaving(false);
    }
  };

  return (
    <section className="fu-panel">
      <div className="fu-toolbar">
        <button type="button" className="fu-btn fu-btn-primary" onClick={openCreate}>
          <Plus size={14} />新增回访
        </button>
        <div className="fu-filters">
          <label className="fu-filter">
            <span>回访状态：</span>
            <span className="fu-select-wrap">
              <select value={statusDraft} onChange={(event) => setStatusDraft(event.target.value as StatusFilter)}>
                {STATUS_OPTIONS.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
              </select>
              <ChevronDown size={13} />
            </span>
          </label>
          <label className="fu-filter">
            <span>回访类型：</span>
            <span className="fu-select-wrap">
              <select value={typeDraft} onChange={(event) => setTypeDraft(event.target.value as 'ALL' | FollowUpType)}>
                <option value="ALL">全部</option>
                {TYPE_OPTIONS.map((value) => <option key={value} value={value}>{TYPE_SHORT[value]}</option>)}
              </select>
              <ChevronDown size={13} />
            </span>
          </label>
          <label className="fu-filter">
            <span>计划回访人：</span>
            <span className="fu-select-wrap">
              <select value={assigneeDraft} onChange={(event) => setAssigneeDraft(event.target.value)}>
                <option value="ALL">全部</option>
                {users.map((user) => <option key={user.id} value={user.id}>{user.name}</option>)}
              </select>
              <ChevronDown size={13} />
            </span>
          </label>
          <button type="button" className="fu-btn fu-btn-primary" onClick={applyFilters}>查询</button>
          <button type="button" className="fu-btn fu-btn-reset" onClick={resetFilters}>重置</button>
        </div>
      </div>

      <div className="fu-table-scroll" onScroll={() => setMenuId(null)}>
        <table className="fu-table">
          <thead>
            <tr>
              <th className="fu-col-plan">计划回访时间</th>
              <th className="fu-col-status">回访状态</th>
              <th className="fu-col-type">回访类型</th>
              <th className="fu-col-person">计划回访人</th>
              <th className="fu-col-content">回访内容</th>
              <th className="fu-col-actual">实际回访时间</th>
              <th className="fu-col-result">回访结果</th>
              <th className="fu-col-person">实际回访人</th>
              <th className="fu-col-ops">操作</th>
            </tr>
          </thead>
          <tbody>
            {pageRows.map((item) => {
              const status = statusText(item);
              const planner = users.find((user) => user.id === item.assigneeId)?.name;
              const actualUser = users.find((user) => user.id === item.completedById)?.name;
              const pending = effectiveStatus(item) === 'PENDING';
              return (
                <tr key={item.id}>
                  <td className="fu-nowrap">{formatFollowUpTime(item.dueDate)}</td>
                  <td>
                    <span className={`fu-status is-${effectiveStatus(item).toLowerCase()}`}>
                      {status}
                    </span>
                  </td>
                  <td className="fu-nowrap">{TYPE_SHORT[item.type] ?? FOLLOW_UP_TYPE_LABELS[item.type]}</td>
                  <td className="fu-nowrap fu-ellipsis" title={planner}>{planner || ''}</td>
                  <td className="fu-content-cell" title={item.note}>{item.note || ''}</td>
                  <td className="fu-nowrap">{formatFollowUpTime(item.completedAt)}</td>
                  <td className="fu-ellipsis fu-result-cell" title={item.result || item.cancelReason}>
                    {item.result || item.cancelReason || ''}
                  </td>
                  <td className="fu-nowrap fu-ellipsis" title={actualUser}>{actualUser || ''}</td>
                  <td className={`fu-ops ${menuId === item.id ? 'is-menu-open' : ''}`}>
                    <div className="fu-ops-inner">
                      {pending && (
                        <button type="button" className="fu-op-btn fu-op-exec" onClick={() => {
                          setExecuteTarget(item);
                          setActualAt(nowLocalInput());
                          setActualById(currentUser?.id ?? item.assigneeId ?? '');
                          setResult('');
                        }}>执行</button>
                      )}
                      {item.status !== 'DONE' && (
                        <button type="button" className="fu-op-btn" onClick={() => openEdit(item)}>编辑</button>
                      )}
                      <span className="fu-more-wrap">
                        <button type="button" className="fu-more-btn" onClick={() => setMenuId(menuId === item.id ? null : item.id)}>
                          更多<ChevronDown size={12} />
                        </button>
                        {menuId === item.id && (
                          <span className="fu-more-menu">
                            {pending && <button type="button" onClick={() => {
                              setCancelTarget(item);
                              setCancelReason('');
                              setMenuId(null);
                            }}>取消回访</button>}
                            <button type="button" className="is-danger" onClick={() => {
                              setDeleteTarget(item);
                              setMenuId(null);
                            }}>删除记录</button>
                          </span>
                        )}
                      </span>
                    </div>
                  </td>
                </tr>
              );
            })}
            {pageRows.length === 0 && (
              <tr><td colSpan={9} className="fu-empty">暂无回访记录</td></tr>
            )}
          </tbody>
        </table>
      </div>

      <div className="fu-pager">
        <span className="fu-total">共 {total} 条</span>
        <button type="button" className="fu-page-btn" aria-label="上一页" disabled={safePage <= 1} onClick={() => setPage(safePage - 1)}>
          <ChevronLeft size={14} />
        </button>
        {Array.from({ length: totalPages }, (_, index) => index + 1)
          .filter((number) => totalPages <= 7 || number === 1 || number === totalPages || Math.abs(number - safePage) <= 1)
          .map((number, index, list) => (
            <span key={number} className="fu-page-number-wrap">
              {index > 0 && list[index - 1] !== number - 1 && <span className="fu-page-ellipsis">…</span>}
              <button type="button" className={`fu-page-btn fu-page-number ${number === safePage ? 'is-active' : ''}`} onClick={() => setPage(number)}>{number}</button>
            </span>
          ))}
        <button type="button" className="fu-page-btn" aria-label="下一页" disabled={safePage >= totalPages} onClick={() => setPage(safePage + 1)}>
          <ChevronRight size={14} />
        </button>
        <span className="fu-page-size">
          <select value={pageSize} onChange={(event) => { setPageSize(Number(event.target.value)); setPage(1); }}>
            <option value={10}>10 条/页</option>
            <option value={20}>20 条/页</option>
            <option value={50}>50 条/页</option>
          </select>
          <ChevronDown size={13} />
        </span>
      </div>

      <Modal
        open={editOpen}
        onClose={() => setEditOpen(false)}
        title={editTarget ? '编辑回访' : '新增回访'}
        width={560}
        footer={<>
          <button type="button" className="fu-btn" onClick={() => setEditOpen(false)}>取消</button>
          <button type="button" className="fu-btn fu-btn-primary" disabled={saving} onClick={savePlan}>{saving ? '保存中…' : '保存'}</button>
        </>}
      >
        <div className="fu-form">
          <Field label="计划回访时间" required>
            <DateTimePicker trigger="input" className="input" value={dueAt} showTime onChange={(next) => setDueAt(next)} />
          </Field>
          <Field label="回访类型">
            <select className="select" value={type} onChange={(event) => setType(event.target.value as FollowUpType)}>
              {TYPE_OPTIONS.map((value) => <option key={value} value={value}>{TYPE_SHORT[value]}</option>)}
            </select>
          </Field>
          <Field label="计划回访人">
            <select className="select" value={assigneeId} onChange={(event) => setAssigneeId(event.target.value)}>
              <option value="">未分配</option>
              {users.map((user) => <option key={user.id} value={user.id}>{user.name}</option>)}
            </select>
          </Field>
          <Field label="回访内容" required className="span-2">
            <textarea className="textarea" rows={4} value={note} maxLength={500} placeholder="如：有问题问感受，没问题提示注意事项" onChange={(event) => setNote(event.target.value)} />
          </Field>
        </div>
      </Modal>

      <Modal
        open={!!executeTarget}
        onClose={() => setExecuteTarget(null)}
        title="执行回访"
        width={540}
        footer={<>
          <button type="button" className="fu-btn" onClick={() => setExecuteTarget(null)}>取消</button>
          <button type="button" className="fu-btn fu-btn-primary" disabled={saving} onClick={submitResult}>{saving ? '提交中…' : '完成回访'}</button>
        </>}
      >
        {executeTarget && (
          <div className="fu-execute-meta">
            <span>计划时间：{formatFollowUpTime(executeTarget.dueDate)}</span>
            <span>回访内容：{executeTarget.note || '-'}</span>
          </div>
        )}
        <div className="fu-form">
          <Field label="实际回访时间" required>
            <DateTimePicker trigger="input" className="input" value={actualAt} showTime onChange={(next) => setActualAt(next)} />
          </Field>
          <Field label="实际回访人">
            <select className="select" value={actualById} onChange={(event) => setActualById(event.target.value)}>
              <option value="">未选择</option>
              {users.map((user) => <option key={user.id} value={user.id}>{user.name}</option>)}
            </select>
          </Field>
          <Field label="回访结果" required className="span-2">
            <textarea className="textarea" rows={4} value={result} maxLength={500} placeholder="记录是否接通、患者反馈、预约到院等客观结果" onChange={(event) => setResult(event.target.value)} />
          </Field>
        </div>
      </Modal>

      <Modal
        open={!!cancelTarget}
        onClose={() => setCancelTarget(null)}
        title="取消回访"
        width={480}
        footer={<>
          <button type="button" className="fu-btn" onClick={() => setCancelTarget(null)}>返回</button>
          <button type="button" className="fu-btn fu-btn-danger" disabled={saving} onClick={submitCancel}>确认取消</button>
        </>}
      >
        <Field label="取消原因" required>
          <textarea className="textarea" rows={3} value={cancelReason} placeholder="取消后记录保留，原因可追溯" onChange={(event) => setCancelReason(event.target.value)} />
        </Field>
      </Modal>

      <Modal
        open={!!deleteTarget}
        onClose={() => setDeleteTarget(null)}
        title="删除回访记录"
        width={440}
        footer={<>
          <button type="button" className="fu-btn" onClick={() => setDeleteTarget(null)}>取消</button>
          <button type="button" className="fu-btn fu-btn-danger" disabled={saving} onClick={submitDelete}>确认删除</button>
        </>}
      >
        <p className="fu-confirm-text">确定删除这条回访记录吗？删除后列表不再显示，操作会保留在审计日志中。</p>
      </Modal>
    </section>
  );
}
