import { describe, expect, it } from 'vitest';
import type { LabProject } from './types';
import { createProjectMatcher, matchLabProject, projectSearchNames } from './labProject';

const projects: LabProject[] = [
  { id: 'p1', name: '爱尔创全瓷冠', aliases: ['爱尔创', '爱尔创氧化锆'], category: '固定修复', defaultUnit: '颗', active: true, sortOrder: 1, tenantId: 't', clinicId: 'c', createdAt: '', updatedAt: '', syncVersion: 1 },
  { id: 'p2', name: '钢托支架', aliases: ['钢托', '钴铬支架'], category: '活动修复', defaultUnit: '副', active: true, sortOrder: 2, tenantId: 't', clinicId: 'c', createdAt: '', updatedAt: '', syncVersion: 1 },
];

describe('加工项目匹配', () => {
  const matcher = createProjectMatcher(projects);
  it('识别品牌别名、标点和牙位前缀，不改写原项目文本', () => {
    expect(matchLabProject(matcher, '爱尔创')?.id).toBe('p1');
    expect(matchLabProject(matcher, '11、21 爱尔创氧化锆全冠')?.id).toBe('p1');
    expect(matchLabProject(matcher, '下颌 钢托支架')?.id).toBe('p2');
    expect(projectSearchNames('16 氧化锆全冠')).toContain('氧化锆全冠');
  });
  it('显式 projectId 优先；未知名称不强行归类', () => {
    expect(matchLabProject(matcher, '任意文字', 'p2')?.id).toBe('p2');
    expect(matchLabProject(matcher, '完全自定义特殊加工')).toBeUndefined();
  });
});
