import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import { db } from '@/data/db';
import { getRoutinePeriod, getRecentRoutinePeriods, routineTaskState, summarizeRoutineBrief, ensureRoutineTemplates, ensureRoutineTaskInstances, completeRoutineTask, skipRoutineTask, saveRoutineTraining, completeRoutineTraining } from './routineService';
import type { RoutineTask } from '@/domain/routine';

const actor = {
  id: 'u-admin', name: '管理员', role: 'ADMIN', active: true,
} as never;

beforeEach(async () => {
  await db.routineTasks.clear();
  await db.routineTaskTemplates.clear();
  await db.routineTrainings.clear();
  await db.auditEvents.clear();
  await db.users.clear();
  await db.users.put(actor);
});

describe('例行工作周期', () => {
  it('计算周、月、季度、年度及次月截止日，跨年保持正确', () => {
    expect(getRoutinePeriod('WEEKLY', '2026-12-15')).toMatchObject({ periodStart: '2026-12-14', periodEnd: '2026-12-20', dueDate: '2026-12-20', periodKey: '2026-12-14_W' });
    expect(getRoutinePeriod('MONTHLY', '2026-12-15', 5)).toMatchObject({ periodStart: '2026-12-01', periodEnd: '2026-12-31', dueDate: '2027-01-05', periodKey: '2026-12' });
    expect(getRoutinePeriod('QUARTERLY', '2026-12-15', 10)).toMatchObject({ periodStart: '2026-10-01', periodEnd: '2026-12-31', dueDate: '2027-01-10', periodKey: '2026-Q4' });
    expect(getRoutinePeriod('YEARLY', '2026-12-15', 30)).toMatchObject({ periodStart: '2026-01-01', periodEnd: '2026-12-31', dueDate: '2027-01-30', periodKey: '2026' });
    expect(getRecentRoutinePeriods('MONTHLY', '2027-01-10', 3, 5).map((item) => item.periodKey)).toEqual(['2027-01', '2026-12', '2026-11']);
  });

  it('逾期、临期和已完成状态互斥，按模板提前天数提醒', () => {
    const base = { status: 'PENDING', leadDays: 3 } as RoutineTask;
    expect(routineTaskState({ ...base, dueDate: '2026-12-14' }, '2026-12-15')).toBe('OVERDUE');
    expect(routineTaskState({ ...base, dueDate: '2026-12-18' }, '2026-12-15')).toBe('DUE_SOON');
    expect(routineTaskState({ ...base, dueDate: '2026-12-20' }, '2026-12-15')).toBe('PENDING');
    expect(routineTaskState({ ...base, status: 'DONE', dueDate: '2026-12-01' }, '2026-12-15')).toBe('DONE');
    expect(routineTaskState({ ...base, status: 'SKIPPED', dueDate: '2026-12-01' }, '2026-12-15')).toBe('SKIPPED');
  });
});

describe('工作台例行摘要', () => {
  it('优先列逾期事项，统计待办、临期、报表和今日完成，最多展示三条', () => {
    const base = { status: 'PENDING', category: 'REPORT', leadDays: 3 } as RoutineTask;
    const tasks: RoutineTask[] = [
      { ...base, id: 'future', title: '未来事项', dueDate: '2026-12-30' },
      { ...base, id: 'overdue-1', title: '逾期事项一', dueDate: '2026-12-10' },
      { ...base, id: 'overdue-2', title: '逾期事项二', dueDate: '2026-12-11' },
      { ...base, id: 'soon', title: '临期事项', dueDate: '2026-12-17' },
      { ...base, id: 'done', status: 'DONE', completedDate: '2026-12-15', dueDate: '2026-12-15' },
      { ...base, id: 'skipped', status: 'SKIPPED', dueDate: '2026-12-10' },
    ];
    const summary = summarizeRoutineBrief(tasks, '2026-12-15');
    expect(summary).toMatchObject({ overdue: 2, pending: 4, dueSoon: 1, doneToday: 1, reportsPending: 4 });
    expect(summary.topTasks.map((task) => task.id)).toEqual(['overdue-1', 'overdue-2', 'soon']);
    expect(summarizeRoutineBrief([], '2026-12-15').topTasks).toEqual([]);
  });
});

describe('例行任务持久化', () => {
  it('模板只初始化一次，重复生成不覆盖已完成记录', async () => {
    await ensureRoutineTemplates('u-admin');
    expect(await db.routineTaskTemplates.count()).toBeGreaterThan(10);
    await ensureRoutineTemplates('u-admin');
    expect(await db.routineTaskTemplates.count()).toBeGreaterThan(10);

    await ensureRoutineTaskInstances('2026-12-15');
    const firstCount = await db.routineTasks.count();
    expect(firstCount).toBeGreaterThan(0);
    const report = await db.routineTasks.where('category').equals('REPORT').first();
    expect(report).toBeTruthy();
    await completeRoutineTask(report!.id, { result: '已填写并复核', completedDate: '2026-12-15' }, 'u-admin');

    await ensureRoutineTaskInstances('2026-12-15');
    expect(await db.routineTasks.count()).toBe(firstCount);
    const reopened = await db.routineTasks.get(report!.id);
    expect(reopened).toMatchObject({ status: 'DONE', result: '已填写并复核', completedBy: 'u-admin' });
  });

  it('需要凭证的事项不能空结果完成；跳过必须填写原因', async () => {
    await ensureRoutineTemplates('u-admin');
    await ensureRoutineTaskInstances('2026-12-15');
    const biological = await db.routineTasks.filter((task) => task.title.includes('生物监测')).first();
    await expect(completeRoutineTask(biological!.id, { result: '', completedDate: '2026-12-15' }, 'u-admin')).rejects.toThrow('结果说明或上传凭证');
    await expect(skipRoutineTask(biological!.id, '', 'u-admin')).rejects.toThrow('原因');
    await skipRoutineTask(biological!.id, '测试：本周期设备停用', 'u-admin');
    expect((await db.routineTasks.get(biological!.id))?.status).toBe('SKIPPED');
  });

  it('保存培训计划并完成归档', async () => {
    const training = await saveRoutineTraining({ employeeId: 'u-admin', title: '医疗废物交接培训', plannedDate: '2026-12-15', hours: 2 }, 'u-admin');
    await completeRoutineTraining(training.id, { completedDate: '2026-12-15', result: '考核合格', certificateNo: 'C-001' }, 'u-admin');
    expect(await db.routineTrainings.get(training.id)).toMatchObject({ status: 'COMPLETED', completedDate: '2026-12-15', result: '考核合格', certificateNo: 'C-001' });
  });
});
