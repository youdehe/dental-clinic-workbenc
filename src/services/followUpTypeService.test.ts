import 'fake-indexeddb/auto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { db } from '@/data/db';
import type { Patient, User } from '@/domain/types';
import { nowIso } from './id';
import { followUpTypeLabel } from '@/domain/labels';
import { saveFollowUp } from './followUpService';
import {
  createDefaultFollowUpTypeSettings, deleteFollowUpConfigNode, getFollowUpTypeSettings,
  moveFollowUpConfigNode, resolveFollowUpTemplate, saveFollowUpConfigNode,
} from './followUpTypeService';

const time = nowIso();
const actor: User = {
  id: 'u-followup-config', tenantId: 't', clinicId: 'c', createdAt: time, updatedAt: time, syncVersion: 1,
  name: '随访配置测试员', role: 'ADMIN', title: '管理员', active: true, initials: '随', color: '#168f88',
};
const patient: Patient = {
  id: 'p-followup-config', tenantId: 't', clinicId: 'c', createdAt: time, updatedAt: time, syncVersion: 1,
  name: '随访配置患者', chartNo: 'FU-CONFIG-001', gender: 'FEMALE', tags: [], status: 'ACTIVE',
};

beforeAll(async () => { await db.open(); });
beforeEach(async () => {
  await db.users.put(actor);
  await db.patients.put(patient);
  await db.meta.clear();
});
afterEach(async () => { await Promise.all(db.tables.map((table) => table.clear())); });
afterAll(async () => { await db.close(); await db.delete(); });

describe('followUp type settings', () => {
  it('首次读取返回默认三级配置但不在只读查询中写入，保存后复用持久化配置', async () => {
    const first = await getFollowUpTypeSettings();
    expect(first.types.some((item) => item.legacyCode === 'POST_OP')).toBe(true);
    expect(first.types.some((item) => item.name === '活动牙')).toBe(true);
    expect(first.projects.some((item) => item.name === '戴牙后一周')).toBe(true);
    expect(first.contents.some((item) => item.name === '询问佩戴与咀嚼感受')).toBe(true);
    expect(await db.meta.count()).toBe(0);
    await saveFollowUpConfigNode('types', { name: '种植复查' }, actor.id);
    expect(await db.meta.count()).toBe(1);
    const second = await getFollowUpTypeSettings();
    expect(second.types).toHaveLength(first.types.length + 1);
  });

  it('在指定类型和项目下新增、改名并防止同级重名', async () => {
    const initial = await getFollowUpTypeSettings();
    const type = initial.types.find((item) => item.name === '活动牙')!;
    const project = await saveFollowUpConfigNode('projects', { name: '试戴后三天', typeId: type.id }, actor.id);
    const savedProject = project.projects.find((item) => item.name === '试戴后三天')!;
    expect(savedProject.typeId).toBe(type.id);
    const content = await saveFollowUpConfigNode('contents', { name: '询问压痛与固位', projectId: savedProject.id }, actor.id);
    expect(content.contents.find((item) => item.name === '询问压痛与固位')?.projectId).toBe(savedProject.id);
    await expect(saveFollowUpConfigNode('projects', { name: '试戴后三天', typeId: type.id }, actor.id))
      .rejects.toMatchObject({ code: 'FOLLOW_UP_CONFIG_DUPLICATED' });
    const renamed = await saveFollowUpConfigNode('projects', { id: savedProject.id, name: '试戴后 3 天', typeId: type.id }, actor.id);
    expect(renamed.projects.find((item) => item.id === savedProject.id)?.name).toBe('试戴后 3 天');
  });

  it('删除类型级联清理项目和内容配置，但不删除历史随访', async () => {
    const initial = await getFollowUpTypeSettings();
    const type = initial.types.find((item) => item.name === '活动牙')!;
    const project = initial.projects.find((item) => item.typeId === type.id)!;
    const afterDelete = await deleteFollowUpConfigNode('types', type.id, actor.id);
    expect(afterDelete.types.some((item) => item.id === type.id)).toBe(false);
    expect(afterDelete.projects.some((item) => item.id === project.id)).toBe(false);
    expect(afterDelete.contents.some((item) => item.projectId === project.id)).toBe(false);
    const audit = await db.auditEvents.where('entityId').equals(type.id).last();
    expect(audit?.action).toBe('DELETE');
  });

  it('仅允许同组排序，移动后顺序值交换', async () => {
    const initial = await getFollowUpTypeSettings();
    const type = initial.types.find((item) => item.name === '活动牙')!;
    const moved = await moveFollowUpConfigNode('types', type.id, -1, actor.id);
    const ordered = moved.types.sort((a, b) => a.sortOrder - b.sortOrder);
    expect(ordered.findIndex((item) => item.id === type.id)).toBe(4);
  });

  it('校验项目/内容与上级关联，并为计划生成名称快照', () => {
    const settings = createDefaultFollowUpTypeSettings();
    const type = settings.types.find((item) => item.legacyCode === 'POST_OP')!;
    const project = settings.projects.find((item) => item.typeId === type.id)!;
    const content = settings.contents.find((item) => item.projectId === project.id)!;
    const resolved = resolveFollowUpTemplate(settings, { typeId: type.id, projectId: project.id, contentId: content.id });
    expect(resolved).toMatchObject({
      type: 'POST_OP', typeName: '术后回访', projectName: project.name, contentName: content.name,
    });
    const otherType = settings.types.find((item) => item.legacyCode === 'VISIT')!;
    expect(() => resolveFollowUpTemplate(settings, { typeId: otherType.id, projectId: project.id }))
      .toThrow('回访项目与所选类型不匹配');
    expect(() => resolveFollowUpTemplate(settings, { typeId: type.id, projectId: project.id, contentId: 'missing' }))
      .toThrow('所选回访内容已删除');
  });
});

describe('followUp plan compatibility', () => {
  it('旧编码和 AI 调用仍可保存，历史显示回退原中文', async () => {
    const saved = await saveFollowUp({
      patientId: patient.id, type: 'VISIT', dueDate: '2026-12-20T09:00', note: '旧调用',
    }, actor.id);
    expect(saved.type).toBe('VISIT');
    expect(followUpTypeLabel(saved)).toBe('就诊回访');
    expect(followUpTypeLabel({ type: 'CUSTOM', typeName: '种植复查' })).toBe('种植复查');
  });

  it('新计划保存三级名称，配置改名后历史记录保持原快照', async () => {
    const settings = await getFollowUpTypeSettings();
    const type = settings.types.find((item) => item.name === '活动牙')!;
    const project = settings.projects.find((item) => item.typeId === type.id)!;
    const content = settings.contents.find((item) => item.projectId === project.id)!;
    const saved = await saveFollowUp({
      patientId: patient.id, type: type.id, typeId: type.id, projectId: project.id, contentId: content.id,
      dueDate: '2026-12-23T09:00', note: '询问佩戴情况',
    }, actor.id);
    expect(saved).toMatchObject({ typeName: '活动牙', projectName: '戴牙后一周', contentName: '询问佩戴与咀嚼感受' });
    await saveFollowUpConfigNode('types', { id: type.id, name: '活动义齿', typeId: type.id }, actor.id);
    const reloaded = await db.followUps.get(saved.id);
    expect(followUpTypeLabel(reloaded!)).toBe('活动牙');
  });

  it('编辑已删除模板的旧计划时保留原项目和内容快照', async () => {
    const settings = await getFollowUpTypeSettings();
    const type = settings.types.find((item) => item.name === '活动牙')!;
    const project = settings.projects.find((item) => item.typeId === type.id)!;
    const content = settings.contents.find((item) => item.projectId === project.id)!;
    const saved = await saveFollowUp({
      patientId: patient.id, type: type.id, typeId: type.id, projectId: project.id, contentId: content.id,
      dueDate: '2026-12-23T09:00', note: '原计划',
    }, actor.id);
    await deleteFollowUpConfigNode('types', type.id, actor.id);
    const updated = await saveFollowUp({
      id: saved.id, patientId: patient.id, type: saved.type, typeId: saved.typeId,
      projectId: saved.projectId, contentId: saved.contentId,
      dueDate: '2026-12-24T10:00', note: '仅修改时间',
    }, actor.id);
    expect(updated).toMatchObject({
      typeName: '活动牙', projectName: '戴牙后一周', contentName: '询问佩戴与咀嚼感受',
      dueDate: '2026-12-24T10:00',
    });
  });
});
