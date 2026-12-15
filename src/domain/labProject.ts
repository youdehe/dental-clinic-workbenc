import type { LabProject } from './types';

export const LAB_PROJECT_CATEGORIES = ['固定修复', '活动修复', '种植修复', '正畸装置', '其他加工'] as const;

export const LAB_PROJECT_UNITS = ['颗', '件', '副', '套', '例', '次', '盒', '支'];

/** 可编辑的常见项目起点，不代表任何加工厂的真实价格或统一工艺。 */
export const DEFAULT_LAB_PROJECTS: Array<Pick<LabProject, 'name' | 'category' | 'aliases' | 'defaultUnit' | 'defaultMaterial' | 'sortOrder' | 'description'>> = [
  { name: '爱尔创全瓷冠', category: '固定修复', aliases: ['爱尔创', '爱尔创全瓷', '爱尔创氧化锆', '爱尔创锆冠'], defaultUnit: '颗', defaultMaterial: '氧化锆', sortOrder: 10, description: '常见国产氧化锆全瓷修复项目，可按工厂报价区分具体系列。' },
  { name: '精美锆全瓷冠', category: '固定修复', aliases: ['精美锆', '精美', '精美氧化锆'], defaultUnit: '颗', defaultMaterial: '氧化锆', sortOrder: 20 },
  { name: '蒂美克斯全瓷冠', category: '固定修复', aliases: ['蒂美克斯', '蒂美克斯锆', 'DMAX'], defaultUnit: '颗', defaultMaterial: '氧化锆', sortOrder: 30 },
  { name: '氧化锆全瓷冠', category: '固定修复', aliases: ['全瓷冠', '全瓷牙', '氧化锆冠', '锆冠', '全氧化锆冠'], defaultUnit: '颗', defaultMaterial: '氧化锆', sortOrder: 40 },
  { name: '玻璃陶瓷冠', category: '固定修复', aliases: ['铸瓷冠', 'E.max', 'emax', '蓝瓷冠'], defaultUnit: '颗', defaultMaterial: '玻璃陶瓷', sortOrder: 50 },
  { name: '钴铬合金烤瓷冠', category: '固定修复', aliases: ['钴铬烤瓷', '钴铬烤瓷牙', '烤瓷牙', '金属烤瓷冠'], defaultUnit: '颗', defaultMaterial: '钴铬合金', sortOrder: 60 },
  { name: '纯钛烤瓷冠', category: '固定修复', aliases: ['纯钛烤瓷', '钛瓷冠'], defaultUnit: '颗', defaultMaterial: '纯钛', sortOrder: 70 },
  { name: '全瓷贴面', category: '固定修复', aliases: ['瓷贴面', '超薄贴面', '义获嘉贴面'], defaultUnit: '颗', defaultMaterial: '全瓷', sortOrder: 80 },
  { name: '嵌体 / 高嵌体', category: '固定修复', aliases: ['嵌体', '高嵌体', '瓷嵌体'], defaultUnit: '颗', defaultMaterial: '全瓷', sortOrder: 90 },
  { name: '全口义齿', category: '活动修复', aliases: ['全口总义齿', '总义齿', '全口牙'], defaultUnit: '副', sortOrder: 110 },
  { name: '可摘局部义齿', category: '活动修复', aliases: ['局部义齿', '活动义齿', '活动假牙', '胶托局部义齿'], defaultUnit: '副', sortOrder: 120 },
  { name: '钢托支架', category: '活动修复', aliases: ['钢托', '钴铬支架', '铸造支架', '金属支架', '钢托局部义齿'], defaultUnit: '副', defaultMaterial: '钴铬合金', sortOrder: 130 },
  { name: '纯钛支架', category: '活动修复', aliases: ['钛支架', '纯钛钢托'], defaultUnit: '副', defaultMaterial: '纯钛', sortOrder: 140 },
  { name: '隐形矫治保持器', category: '正畸装置', aliases: ['保持器', '透明保持器', '压膜保持器'], defaultUnit: '副', sortOrder: 150 },
  { name: '哈雷保持器', category: '正畸装置', aliases: ['Hawley保持器', '哈利保持器'], defaultUnit: '副', sortOrder: 160 },
  { name: '夜磨牙垫', category: '正畸装置', aliases: ['磨牙垫', '颌垫', '夜磨牙套'], defaultUnit: '副', sortOrder: 170 },
  { name: '种植基台', category: '种植修复', aliases: ['基台', '个性化基台', '成品基台'], defaultUnit: '颗', sortOrder: 210 },
  { name: '种植全瓷冠', category: '种植修复', aliases: ['种植冠', '种植牙冠', '种植氧化锆冠'], defaultUnit: '颗', defaultMaterial: '氧化锆', sortOrder: 220 },
  { name: '种植桥架', category: '种植修复', aliases: ['种植支架', '种植固定桥', '马龙桥架'], defaultUnit: '套', sortOrder: 230 },
  { name: '种植导板', category: '种植修复', aliases: ['手术导板', '数字化导板'], defaultUnit: '套', sortOrder: 240 },
  { name: '附着体义齿', category: '活动修复', aliases: ['精密附着体', '太极扣', '球帽附着体'], defaultUnit: '套', sortOrder: 250 },
  { name: '咬合记录 / 个别托盘', category: '其他加工', aliases: ['个别托盘', '咬合记录', '蜡堤'], defaultUnit: '件', sortOrder: 300 },
];

export function normalizeProjectName(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/[\s\-_/\\()（）【】[\]·.,，。:：]/g, '');
}

/** 去除开单名称中常见的牙位前缀，仅用于匹配项目库，不改写用户保存的项目名称。 */
export function projectSearchNames(value: string): string[] {
  const raw = value.trim();
  const candidates = new Set<string>([raw]);
  const withoutTeeth = raw
    .replace(/(?:\d{1,2}\s*[、,，;；\-–—~至]\s*)+\d{1,2}\s*/g, '')
    .replace(/(?:^|[\s、,，;；])(?:[1-4][1-8]|[5-8][1-5])(?=$|[\s、,，;；])/g, ' ')
    .replace(/^(?:上颌|下颌|全口|上|下)\s*/, '')
    .trim();
  if (withoutTeeth) candidates.add(withoutTeeth);
  return [...candidates].filter(Boolean);
}

export interface ProjectMatcher {
  byId: Map<string, LabProject>;
  byName: Map<string, LabProject>;
}

export function createProjectMatcher(projects: LabProject[]): ProjectMatcher {
  const byId = new Map(projects.map((project) => [project.id, project]));
  const byName = new Map<string, LabProject>();
  for (const project of projects) {
    const names = [project.name, ...(project.aliases ?? [])];
    for (const name of names) {
      const key = normalizeProjectName(name);
      if (key && !byName.has(key)) byName.set(key, project);
    }
  }
  return { byId, byName };
}

export function matchLabProject(matcher: ProjectMatcher, value: string, projectId?: string): LabProject | undefined {
  if (projectId && matcher.byId.has(projectId)) return matcher.byId.get(projectId);
  for (const candidate of projectSearchNames(value)) {
    const exact = matcher.byName.get(normalizeProjectName(candidate));
    if (exact) return exact;
  }
  // 报价名常把品牌与工艺连写，如“爱尔创全瓷冠（含饰瓷）”；只在唯一命中别名时采用包含匹配。
  const normalized = normalizeProjectName(value);
  if (normalized.length < 3) return undefined;
  const matches = new Set<LabProject>();
  for (const [name, project] of matcher.byName) {
    if (name.length >= 2 && normalized.includes(name)) matches.add(project);
  }
  return matches.size === 1 ? [...matches][0] : undefined;
}
