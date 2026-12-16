import type {
  RoutineAttachment, RoutineCategory, RoutineFrequency, RoutineTask, RoutineTaskTemplate, RoutineTraining,
} from '@/domain/routine';
import { db } from '@/data/db';
import { createId, nowIso, sha256 } from './id';
import { baseFields, BusinessError, requireActor, requirePermission } from './repository';
import { recordAudit } from './audit';

const DAY_MS = 86_400_000;
const MAX_ATTACHMENT_BYTES = 20 * 1024 * 1024;

export const ROUTINE_PERIOD_FREQUENCIES: RoutineFrequency[] = ['DAILY', 'WEEKLY', 'MONTHLY', 'QUARTERLY', 'YEARLY'];

export interface RoutinePeriod {
  periodKey: string;
  periodStart: string;
  periodEnd: string;
  dueDate: string;
}

export interface RoutineTemplateInput {
  name: string;
  category: RoutineCategory;
  frequency: Exclude<RoutineFrequency, 'ONCE'>;
  dueOffsetDays: number;
  leadDays: number;
  assigneeId?: string;
  instructions?: string;
  requiredEvidence: boolean;
  active: boolean;
}

export interface RoutineTaskCompletion {
  result: string;
  exceptionReason?: string;
  completedDate: string;
  attachments?: File[];
  disinfectionLink?: RoutineTask['disinfectionLink'];
}

function parseDate(value: string): Date {
  const [year, month, day] = value.slice(0, 10).split('-').map(Number);
  return new Date(year, month - 1, day, 12, 0, 0, 0);
}

export function dateKey(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

export function addCalendarDays(value: string, days: number): string {
  const date = parseDate(value);
  date.setDate(date.getDate() + days);
  return dateKey(date);
}

export function daysBetween(from: string, to: string): number {
  return Math.round((parseDate(to).getTime() - parseDate(from).getTime()) / DAY_MS);
}

function startOfWeek(date: Date): Date {
  const result = new Date(date);
  result.setDate(result.getDate() - ((result.getDay() + 6) % 7));
  return result;
}

function quarterStart(month: number): number {
  return Math.floor(month / 3) * 3;
}

/** 所有周期均按本地自然日；周一开始，季度按自然季度。dueOffsetDays 可为次月偏移。 */
export function getRoutinePeriod(frequency: RoutineFrequency, referenceDate: string, dueOffsetDays = 0): RoutinePeriod {
  const date = parseDate(referenceDate);
  let start: Date;
  let end: Date;
  let key: string;
  if (frequency === 'DAILY' || frequency === 'ONCE') {
    start = new Date(date); end = new Date(date); key = dateKey(date);
  } else if (frequency === 'WEEKLY') {
    start = startOfWeek(date);
    end = new Date(start); end.setDate(end.getDate() + 6);
    key = `${dateKey(start)}_W`;
  } else if (frequency === 'MONTHLY') {
    start = new Date(date.getFullYear(), date.getMonth(), 1, 12);
    end = new Date(date.getFullYear(), date.getMonth() + 1, 0, 12);
    key = `${start.getFullYear()}-${String(start.getMonth() + 1).padStart(2, '0')}`;
  } else if (frequency === 'QUARTERLY') {
    const month = quarterStart(date.getMonth());
    start = new Date(date.getFullYear(), month, 1, 12);
    end = new Date(date.getFullYear(), month + 3, 0, 12);
    key = `${start.getFullYear()}-Q${Math.floor(month / 3) + 1}`;
  } else {
    start = new Date(date.getFullYear(), 0, 1, 12);
    end = new Date(date.getFullYear(), 11, 31, 12);
    key = String(start.getFullYear());
  }
  return {
    periodKey: key,
    periodStart: dateKey(start),
    periodEnd: dateKey(end),
    dueDate: addCalendarDays(dateKey(end), dueOffsetDays),
  };
}

/** 生成从参考日向前若干个周期，保证逾期事项不会因跨周期而消失。 */
export function getRecentRoutinePeriods(frequency: RoutineFrequency, today: string, count: number, dueOffsetDays = 0): RoutinePeriod[] {
  const current = getRoutinePeriod(frequency, today, dueOffsetDays);
  const anchor = parseDate(current.periodStart);
  const periods: RoutinePeriod[] = [];
  for (let index = 0; index < count; index += 1) {
    const date = new Date(anchor);
    if (frequency === 'DAILY') date.setDate(date.getDate() - index);
    else if (frequency === 'WEEKLY') date.setDate(date.getDate() - index * 7);
    else if (frequency === 'MONTHLY') date.setMonth(date.getMonth() - index);
    else if (frequency === 'QUARTERLY') date.setMonth(date.getMonth() - index * 3);
    else date.setFullYear(date.getFullYear() - index);
    periods.push(getRoutinePeriod(frequency, dateKey(date), dueOffsetDays));
  }
  return periods;
}

export function routineTaskState(task: RoutineTask, today: string): 'DONE' | 'SKIPPED' | 'OVERDUE' | 'DUE_SOON' | 'PENDING' {
  if (task.status === 'DONE') return 'DONE';
  if (task.status === 'SKIPPED') return 'SKIPPED';
  if (task.dueDate < today) return 'OVERDUE';
  if (task.dueDate <= addCalendarDays(today, task.leadDays ?? 7)) return 'DUE_SOON';
  return 'PENDING';
}

export interface RoutineBriefSummary {
  overdue: number;
  pending: number;
  dueSoon: number;
  doneToday: number;
  reportsPending: number;
  topTasks: RoutineTask[];
}

/** 工作台只展示摘要和最重要的几条；完整筛选、办理与档案在例行工作页。 */
export function summarizeRoutineBrief(tasks: RoutineTask[], today: string): RoutineBriefSummary {
  const active = tasks.filter((task) => !task.deletedAt);
  const pending = active.filter((task) => task.status === 'PENDING');
  const withState = pending.map((task) => ({ task, state: routineTaskState(task, today) }));
  const rank = { OVERDUE: 0, DUE_SOON: 1, PENDING: 2 } as Record<string, number>;
  withState.sort((left, right) => (
    rank[left.state] - rank[right.state]
    || left.task.dueDate.localeCompare(right.task.dueDate)
    || left.task.title.localeCompare(right.task.title, 'zh-CN')
  ));
  return {
    overdue: withState.filter((item) => item.state === 'OVERDUE').length,
    pending: pending.length,
    dueSoon: withState.filter((item) => item.state === 'DUE_SOON').length,
    doneToday: active.filter((task) => task.status === 'DONE' && task.completedDate === today).length,
    reportsPending: pending.filter((task) => task.category === 'REPORT').length,
    topTasks: withState.slice(0, 3).map((item) => item.task),
  };
}

export const DEFAULT_ROUTINE_TEMPLATES: Array<Pick<RoutineTaskTemplate, 'name' | 'category' | 'frequency' | 'dueOffsetDays' | 'leadDays' | 'instructions' | 'requiredEvidence'>> = [
  { name: '诊疗区域清洁消毒记录', category: 'INFECTION', frequency: 'DAILY', dueOffsetDays: 0, leadDays: 1, instructions: '按门诊院感制度记录诊室、牙椅台面、接触表面清洁消毒及异常处理；消毒剂名称、浓度/时间和执行人应可追溯。', requiredEvidence: false },
  { name: '器械清洗、打包与灭菌记录', category: 'INFECTION', frequency: 'DAILY', dueOffsetDays: 0, leadDays: 1, instructions: '核对清洗、包装、灭菌批次、物理/化学监测及放行情况；不合格批次按制度召回、停用并上报。', requiredEvidence: true },
  { name: '手卫生与防护用品检查', category: 'INFECTION', frequency: 'WEEKLY', dueOffsetDays: 0, leadDays: 2, instructions: '检查手卫生设施、手套、口罩、防护用品有效期与消耗情况，发现缺口及时补充。', requiredEvidence: false },
  { name: '生物监测及结果归档', category: 'INFECTION', frequency: 'WEEKLY', dueOffsetDays: 0, leadDays: 3, instructions: '按当地院感要求和灭菌器类型确定监测频率；及时登记生物监测批次、结果、阳性处置和复测，不以本模板代替规范。', requiredEvidence: true },
  { name: '医疗废物交接与暂存检查', category: 'WASTE_WATER', frequency: 'DAILY', dueOffsetDays: 0, leadDays: 1, instructions: '核对分类、包装、标识、重量/数量、交接时间、去向和双方签名；异常泄漏、破损按制度处置。', requiredEvidence: true },
  { name: '污水处理设施运行与余氯记录', category: 'WASTE_WATER', frequency: 'DAILY', dueOffsetDays: 0, leadDays: 1, instructions: '按当地监管要求记录设备运行、消毒药剂、余氯/相关检测及异常维修；无相应设施时在模板中停用。', requiredEvidence: true },
  { name: '废水/污水检测报告与台账归档', category: 'WASTE_WATER', frequency: 'QUARTERLY', dueOffsetDays: 10, leadDays: 15, instructions: '归档有资质机构或当地要求的检测报告，核对采样日期、项目、结果和整改记录；具体频次以排污许可/当地要求为准。', requiredEvidence: true },
  { name: '消防、用电与应急通道检查', category: 'SAFETY', frequency: 'MONTHLY', dueOffsetDays: 0, leadDays: 5, instructions: '检查灭火器有效期、应急照明、疏散通道、插座与大功率设备；隐患明确责任人和整改期限。', requiredEvidence: false },
  { name: '口腔综合治疗台与设备维护', category: 'EQUIPMENT', frequency: 'WEEKLY', dueOffsetDays: 0, leadDays: 2, instructions: '按设备说明书检查水路、气路、吸引、照明及异常声响；需要专业保养或维修的留存单据。', requiredEvidence: false },
  { name: '员工院感与岗位培训', category: 'TRAINING', frequency: 'MONTHLY', dueOffsetDays: 0, leadDays: 7, instructions: '制定主题、参训人员、签到、考核和补训安排；培训档案可在“员工培训”页按员工维护。', requiredEvidence: true },
  { name: '月度运营与医疗质量报表', category: 'REPORT', frequency: 'MONTHLY', dueOffsetDays: 5, leadDays: 7, instructions: '核对就诊、初复诊、收入应收、耗材、加工、随访和质量数据；写清统计区间、异常说明及复核人。可从运营分析导出/截图归档。', requiredEvidence: true },
  { name: '月度库存与效期盘点', category: 'REPORT', frequency: 'MONTHLY', dueOffsetDays: 0, leadDays: 5, instructions: '盘点耗材、药品/应急物资和批次效期，记录盘盈盘亏、报损与补货；由复核人签字。', requiredEvidence: true },
  { name: '季度院感自查与整改复盘', category: 'INFECTION', frequency: 'QUARTERLY', dueOffsetDays: 5, leadDays: 10, instructions: '汇总消毒灭菌、医疗废物、污水、职业暴露和培训检查，形成问题、责任人、期限和复查结果。', requiredEvidence: true },
  { name: '年度证照、校验与人员档案核查', category: 'SAFETY', frequency: 'YEARLY', dueOffsetDays: 0, leadDays: 30, instructions: '按当地卫生健康、市场监管、消防等要求核对机构证照、校验、人员执业与培训档案；到期事项以主管部门通知为准。', requiredEvidence: true },
  { name: '年度设备保养与检测计划', category: 'EQUIPMENT', frequency: 'YEARLY', dueOffsetDays: 0, leadDays: 30, instructions: '汇总牙椅、灭菌器、影像、消防和污水处理等设备的检定、校准、保养及应急维修计划。', requiredEvidence: true },
];

/** 首次进入只创建建议模板；用户停用/修改后不重新覆盖。 */
export async function ensureRoutineTemplates(actorId?: string): Promise<void> {
  await db.transaction('rw', db.routineTaskTemplates, async () => {
    if (await db.routineTaskTemplates.count() > 0) return;
    const timestamp = nowIso();
    const rows: RoutineTaskTemplate[] = DEFAULT_ROUTINE_TEMPLATES.map((item, index) => ({
      ...baseFields(), id: `routine-default-${index + 1}`, ...item,
      active: true, builtin: true, createdBy: actorId, updatedBy: actorId,
      createdAt: timestamp, updatedAt: timestamp,
    }));
    await db.routineTaskTemplates.bulkAdd(rows);
  });
}

export async function saveRoutineTemplate(input: RoutineTemplateInput, actorId: string, id?: string): Promise<RoutineTaskTemplate> {
  await requirePermission(actorId, 'action.routineManage', '仅门诊管理员或被单独授权的员工可以维护周期工作模板。');
  const name = input.name.trim();
  if (!name) throw new BusinessError('NAME_REQUIRED', '请填写工作事项名称。');
  if (!Number.isInteger(input.dueOffsetDays) || input.dueOffsetDays < -31 || input.dueOffsetDays > 60) {
    throw new BusinessError('DUE_OFFSET_INVALID', '截止日偏移需为 -31 至 60 的整数。');
  }
  if (!Number.isInteger(input.leadDays) || input.leadDays < 0 || input.leadDays > 90) {
    throw new BusinessError('LEAD_DAYS_INVALID', '提前提醒天数需为 0–90 的整数。');
  }
  const before = id ? await db.routineTaskTemplates.get(id) : undefined;
  const timestamp = nowIso();
  const saved: RoutineTaskTemplate = {
    ...(before ?? baseFields()),
    name,
    category: input.category,
    frequency: input.frequency,
    dueOffsetDays: input.dueOffsetDays,
    leadDays: input.leadDays,
    assigneeId: input.assigneeId || undefined,
    instructions: input.instructions?.trim() || undefined,
    requiredEvidence: input.requiredEvidence,
    active: input.active,
    updatedAt: timestamp,
    updatedBy: actorId,
    syncVersion: (before?.syncVersion ?? 0) + 1,
  };
  await db.routineTaskTemplates.put(saved);
  await recordAudit({ actorId, action: id ? 'UPDATE' : 'CREATE', entityType: 'RoutineTaskTemplate', entityId: saved.id, summary: `${id ? '修改' : '新增'}例行工作模板：${saved.name}`, before, after: saved });
  return saved;
}

/** 为每个启用模板生成当前期；dedupeKey 防止重复生成。旧的未完成实例会保留并自然逾期。 */
export async function ensureRoutineTaskInstances(today: string): Promise<number> {
  return db.transaction('rw', db.routineTaskTemplates, db.routineTasks, async () => {
    const templates = await db.routineTaskTemplates.filter((item) => !item.deletedAt && item.active).toArray();
    if (!templates.length) return 0;
    const existing = await db.routineTasks.toArray();
    const keys = new Set(existing.map((item) => item.dedupeKey));
    const additions: RoutineTask[] = [];
    const timestamp = nowIso();
    for (const template of templates) {
      const periods = [getRoutinePeriod(template.frequency, today, template.dueOffsetDays)];
      for (const period of periods) {
        const dedupeKey = `${template.id}:${period.periodKey}`;
        if (keys.has(dedupeKey)) continue;
        keys.add(dedupeKey);
        additions.push({
          ...baseFields(),
          templateId: template.id,
          dedupeKey,
          title: template.name,
          category: template.category,
          frequency: template.frequency,
          periodKey: period.periodKey,
          periodStart: period.periodStart,
          periodEnd: period.periodEnd,
          dueDate: period.dueDate,
          leadDays: template.leadDays,
          assigneeId: template.assigneeId,
          instructions: template.instructions,
          requiredEvidence: template.requiredEvidence,
          status: 'PENDING',
          attachments: [],
          createdAt: timestamp,
          updatedAt: timestamp,
        });
      }
    }
    if (additions.length) await db.routineTasks.bulkAdd(additions);
    return additions.length;
  });
}

async function storeAttachments(files: File[] | undefined, actorId: string): Promise<RoutineAttachment[]> {
  const result: RoutineAttachment[] = [];
  for (const file of files ?? []) {
    if (file.size === 0) throw new BusinessError('EMPTY_FILE', `附件 ${file.name} 为空文件。`);
    if (file.size > MAX_ATTACHMENT_BYTES) throw new BusinessError('FILE_TOO_LARGE', `附件 ${file.name} 超过 20 MB。`);
    const sha = await sha256(file);
    const blobId = createId('routine-blob');
    const uploadedAt = nowIso();
    await db.fileBlobs.add({ id: blobId, blob: file, fileName: file.name, sha256: sha, createdAt: uploadedAt });
    result.push({ id: createId('att'), blobId, fileName: file.name, mimeType: file.type || 'application/octet-stream', size: file.size, uploadedAt });
  }
  void actorId;
  return result;
}

export async function completeRoutineTask(taskId: string, input: RoutineTaskCompletion, actorId: string): Promise<void> {
  const actor = await requireActor(actorId);
  const task = await db.routineTasks.get(taskId);
  if (!task || task.deletedAt) throw new BusinessError('TASK_NOT_FOUND', '例行工作记录不存在。');
  if (!input.completedDate || input.completedDate > dateKey(new Date())) throw new BusinessError('DATE_INVALID', '实际完成日期不能晚于今天。');
  if (task.requiredEvidence && !input.result.trim() && !(input.attachments?.length)) {
    throw new BusinessError('EVIDENCE_REQUIRED', '该事项要求填写结果说明或上传凭证后才能完成。');
  }
  if (!input.result.trim() && !(input.attachments?.length)) throw new BusinessError('RESULT_REQUIRED', '请填写执行结果、异常说明或上传附件。');
  const attachments = await storeAttachments(input.attachments, actorId);
  const timestamp = nowIso();
  const updated: RoutineTask = {
    ...task,
    status: 'DONE',
    result: input.result.trim() || '已上传执行凭证',
    exceptionReason: input.exceptionReason?.trim() || undefined,
    completedBy: actorId,
    completedDate: input.completedDate,
    completedAt: timestamp,
    closedAt: timestamp,
    attachments: [...(task.attachments ?? []), ...attachments],
    disinfectionLink: input.disinfectionLink ?? task.disinfectionLink,
    updatedAt: timestamp,
    syncVersion: task.syncVersion + 1,
  };
  await db.routineTasks.put(updated);
  await recordAudit({ actorId, action: 'CONFIRM', entityType: 'RoutineTask', entityId: task.id, summary: `完成例行工作：${task.title}`, before: task, after: updated });
}

export async function skipRoutineTask(taskId: string, reason: string, actorId: string): Promise<void> {
  await requireActor(actorId);
  if (!reason.trim()) throw new BusinessError('REASON_REQUIRED', '标记不适用或跳过必须填写原因。');
  const task = await db.routineTasks.get(taskId);
  if (!task) throw new BusinessError('TASK_NOT_FOUND', '例行工作记录不存在。');
  const timestamp = nowIso();
  const updated: RoutineTask = {
    ...task, status: 'SKIPPED', exceptionReason: reason.trim(), completedBy: actorId,
    completedDate: dateKey(new Date()), closedAt: timestamp, updatedAt: timestamp, syncVersion: task.syncVersion + 1,
  };
  await db.routineTasks.put(updated);
  await recordAudit({ actorId, action: 'UPDATE', entityType: 'RoutineTask', entityId: task.id, summary: `跳过例行工作：${task.title}；原因：${reason.trim()}`, before: task, after: updated });
}

export async function reopenRoutineTask(taskId: string, reason: string, actorId: string): Promise<void> {
  await requireActor(actorId);
  if (!reason.trim()) throw new BusinessError('REASON_REQUIRED', '重新打开已关闭事项必须填写原因。');
  const task = await db.routineTasks.get(taskId);
  if (!task) throw new BusinessError('TASK_NOT_FOUND', '例行工作记录不存在。');
  const updated: RoutineTask = {
    ...task, status: 'PENDING', exceptionReason: undefined, completedBy: undefined, completedAt: undefined,
    completedDate: undefined, closedAt: undefined, result: undefined, updatedAt: nowIso(), syncVersion: task.syncVersion + 1,
  };
  await db.routineTasks.put(updated);
  await recordAudit({ actorId, action: 'REVISE', entityType: 'RoutineTask', entityId: task.id, summary: `重新打开例行工作：${task.title}；原因：${reason.trim()}`, before: task, after: updated });
}

export async function downloadRoutineAttachment(attachment: RoutineAttachment): Promise<void> {
  const blob = await db.fileBlobs.get(attachment.blobId);
  if (!blob) throw new BusinessError('FILE_MISSING', '附件原件不存在，请从备份恢复后重试。');
  const url = URL.createObjectURL(blob.blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = attachment.fileName;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export async function saveRoutineTraining(input: {
  id?: string; employeeId: string; title: string; plannedDate: string; trainer?: string;
  hours?: number; content?: string; nextDueDate?: string;
}, actorId: string): Promise<RoutineTraining> {
  await requireActor(actorId);
  if (!input.employeeId) throw new BusinessError('EMPLOYEE_REQUIRED', '请选择受训员工。');
  if (!input.title.trim()) throw new BusinessError('TITLE_REQUIRED', '请填写培训主题。');
  if (!input.plannedDate) throw new BusinessError('DATE_REQUIRED', '请选择计划日期。');
  const before = input.id ? await db.routineTrainings.get(input.id) : undefined;
  const timestamp = nowIso();
  const saved: RoutineTraining = {
    ...(before ?? baseFields()),
    employeeId: input.employeeId,
    title: input.title.trim(),
    category: 'TRAINING',
    plannedDate: input.plannedDate,
    trainer: input.trainer?.trim() || undefined,
    hours: input.hours,
    content: input.content?.trim() || undefined,
    nextDueDate: input.nextDueDate || undefined,
    status: before?.status ?? 'PLANNED',
    attachments: before?.attachments ?? [],
    updatedAt: timestamp,
    syncVersion: (before?.syncVersion ?? 0) + 1,
  };
  await db.routineTrainings.put(saved);
  await recordAudit({ actorId, action: input.id ? 'UPDATE' : 'CREATE', entityType: 'RoutineTraining', entityId: saved.id, summary: `${input.id ? '修改' : '制定'}培训计划：${saved.title}`, before, after: saved });
  return saved;
}

export async function completeRoutineTraining(id: string, input: { completedDate: string; result: string; certificateNo?: string; nextDueDate?: string; files?: File[] }, actorId: string): Promise<void> {
  await requireActor(actorId);
  const training = await db.routineTrainings.get(id);
  if (!training) throw new BusinessError('TRAINING_NOT_FOUND', '培训档案不存在。');
  if (!input.completedDate) throw new BusinessError('DATE_REQUIRED', '请选择实际完成日期。');
  const attachments = await storeAttachments(input.files, actorId);
  const updated: RoutineTraining = {
    ...training, status: 'COMPLETED', completedDate: input.completedDate,
    result: input.result.trim() || '已完成培训', certificateNo: input.certificateNo?.trim() || undefined,
    nextDueDate: input.nextDueDate || undefined,
    attachments: [...training.attachments, ...attachments], updatedAt: nowIso(), syncVersion: training.syncVersion + 1,
  };
  await db.routineTrainings.put(updated);
  await recordAudit({ actorId, action: 'CONFIRM', entityType: 'RoutineTraining', entityId: id, summary: `完成培训并归档：${training.title}`, before: training, after: updated });
}
