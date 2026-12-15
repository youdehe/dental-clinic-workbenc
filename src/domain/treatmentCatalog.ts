/**
 * 处置 / 收费项目目录的共享定义。
 * 分类顺序与划价弹窗左侧分组一致，首次启动写入 chargeCategories 后由设置页维护。
 */
export interface TreatmentCategoryDef {
  key: string;
  name: string;
}

export const TREATMENT_CATEGORIES: TreatmentCategoryDef[] = [
  { key: 'exam', name: '检查费' },
  { key: 'member', name: '会员' },
  { key: 'skill', name: '技术费' },
  { key: 'restore', name: '修复技术费' },
  { key: 'other', name: '其他' },
  { key: 'perio', name: '牙周类' },
  { key: 'extract', name: '拔牙费' },
  { key: 'fill', name: '补牙费' },
  { key: 'adult', name: '成人治疗' },
  { key: 'child', name: '儿童/年轻恒牙类' },
  { key: 'removable', name: '活动修复费' },
  { key: 'porcelain', name: '固定烤瓷牙' },
  { key: 'zirconia', name: '全瓷类' },
  { key: 'implant-service', name: '口腔种植类医疗服务项目' },
  { key: 'implant-material', name: '种植材料' },
  { key: 'whitening', name: '美白' },
  { key: 'aesthetic', name: '微创美学' },
  { key: 'orthodontic', name: '正畸费' },
  { key: 'orthodontic-material', name: '正畸耗材' },
  { key: 'surgery', name: '手术费' },
  { key: 'anesthesia', name: '麻醉费' },
  { key: 'radiology', name: '放射费' },
  { key: 'consumable', name: '常用耗材费' },
];

export const TREATMENT_CATEGORY_NAME: Record<string, string> = TREATMENT_CATEGORIES.reduce(
  (acc, item) => { acc[item.key] = item.name; return acc; },
  {} as Record<string, string>,
);

export interface DefaultTreatmentItem {
  category: string;
  code: string;
  name: string;
  price: number;
  unit: string;
  /** Excel 原始行号，仅用于默认目录导入与核对。 */
  sourceRow?: number;
}

/** 首次启动写入的默认收费项目；门诊可在「设置 → 收费项目」中增改停用，删除后不自动恢复。 */
export const DEFAULT_TREATMENT_ITEMS: DefaultTreatmentItem[] = [
  { category: 'exam', code: 'EX001', name: '口腔检查费', price: 15, unit: '次' },
  { category: 'exam', code: 'EX002', name: '门诊诊查费（普通门诊）', price: 15, unit: '次' },
  { category: 'exam', code: 'EX003', name: '牙髓活力测验费', price: 4, unit: '次' },
  { category: 'exam', code: 'EX004', name: '橡皮障隔离费', price: 24, unit: '次' },
];

/** 默认收费方式；可在「收费项目 → 收费方式设置」中改名、排序与增删。 */
export const DEFAULT_CHARGE_METHODS = ['银行卡', '支付宝', '微信', '现金', '医保', '其他'];

/** 默认组合收费：基础收费 = 口腔检查费 + 普通门诊诊查费。 */
export const DEFAULT_CHARGE_PACKAGES: Array<{ name: string; itemNames: string[] }> = [
  { name: '基础收费', itemNames: ['口腔检查费', '门诊诊查费（普通门诊）'] },
  // 仅作为可编辑的快捷清单：数量均为1，医生须按实际牙位、根管、就诊次数和耗材调整。
  { name: '普通拔牙（单牙，含局麻）', itemNames: ['牙拔除费', '局部麻醉费（局部浸润麻醉）'] },
  { name: '根管治疗（单根管）', itemNames: ['根管预备费', '根管冲洗费', '根管充填费'] },
  { name: '树脂充填（单牙）', itemNames: ['牙体缺损直接粘接修复费'] },
  { name: '窝沟封闭（单牙）', itemNames: ['窝沟封闭费'] },
  { name: '全瓷冠修复（单颗）', itemNames: ['修复体固定修复费', '爱尔创全瓷牙'] },
  { name: '洁治（全口）', itemNames: ['超声波洁牙'] },
];
