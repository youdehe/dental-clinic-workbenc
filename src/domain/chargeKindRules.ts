import type { ChargeItemKind, TreatmentItem } from './types';

export const CHARGE_KIND_RULE_VERSION = 'charge-kind-rules-2026-12-15-v1';

export type ChargeKindConfirmationSource = 'SYSTEM_RULE' | 'CLINIC_MANUAL';

/** 只保存管理分组建议，不代表医保可另收、除外内容或价格合规认定。 */
export interface ChargeKindSuggestion {
  kind: ChargeItemKind;
  reason: string;
  ruleVersion: string;
}

const OTHER_EXACT_NAMES = new Set([
  '定金', '修复押金', '押金', '预收定金', '订金',
]);

const MEMBERSHIP_CATEGORY_NAMES = ['会员'];
const PRODUCT_OR_MATERIAL_PATTERN = /种植体系统|种植体(?!植入|取出|周)|骨粉|骨膜|植骨材料|植骨粉|引导组织再生膜|胶原(?:蛋白)?海绵|义齿|牙冠|冠桥|烤瓷牙|全瓷牙|嵌体|贴面|支架|基托|树脂牙|塑钢牙|矫治器|矫正器|保持器|托槽|支抗钉|骨钉|美白胶|美白托盘|封闭剂|窝沟封闭剂|氟化泡沫|氟保护漆|多乐氟|注射(?:液|用)|漱口水|冲洗液|氯化钠|过氧化氢|利多卡因|阿替卡因|必兰麻|一次性|冲洗管|纤维带|品牌材料|材料费|树脂材料|粘接剂|水门汀|玻璃离子/i;
const UNCLEAR_SERVICE_PATTERN = /^(?:挑刺|调磨|粘接|抛光|拆线|缝合|重衬|粘牙冠|拆冠|拆牙套|临时牙|硅橡胶取模|数字化取模|早矫|舌侧矫正|隐形矫正|普通纤维桩|派力奥|碘甘油|牙面抛光费|牙面喷砂费|磨牙|前磨牙|前牙|埋入智齿|倾斜智齿|正位智齿)/;
const DEFINITE_CLINICAL_PATTERN = /(?:检查|诊查|测验|测试|治疗|手术|麻醉|摄影|成像|CT|CBCT|全景片|侧位片|正位片|切开|拔牙|拔残根|拔松动牙|拔除|根管|洁牙|洁治|刮治|平整|翻瓣|复位|固定术|移植|切除术|成形|修整|取出术|植入费|修复费|预备|充填|冲洗|封药|失活|开髓|引流|盖髓|诱导|漂白|脱敏|封闭|涂氟|防龋|消炎|上药|换药|拆线|缝合|导板|模型打印|颌位转移|咬合板|调颌|衬底|脓肿)/;

function normalizeName(name: string): string {
  return name.replace(/\s+/g, '').trim();
}

/**
 * 对旧目录给出保守建议。官方价目来源本身即可证明属于医疗服务价格项目；
 * 无官方来源的旧条目必须同时通过“明确诊疗名称”和“非产品/材料排除”检查。
 */
export function suggestChargeKind(
  item: Pick<TreatmentItem, 'name' | 'category' | 'priceBookVersion' | 'officialCode' | 'pricingRole'>,
  categoryName?: string,
): ChargeKindSuggestion | undefined {
  const name = normalizeName(item.name);
  const category = categoryName ?? '';
  if (MEMBERSHIP_CATEGORY_NAMES.some((value) => category.includes(value))) {
    return { kind: 'MEMBERSHIP', reason: '所属分类为会员，按会员费用归集。', ruleVersion: CHARGE_KIND_RULE_VERSION };
  }
  if (OTHER_EXACT_NAMES.has(name) || /^(?:定金|订金|押金|预收款)$/.test(name)) {
    return { kind: 'OTHER', reason: '项目名称明确定金/押金，不属于诊疗技术、耗材或产品收入。', ruleVersion: CHARGE_KIND_RULE_VERSION };
  }
  if (item.priceBookVersion || item.officialCode) {
    return { kind: 'SERVICE', reason: '来自官方医疗服务价格项目，归为技术服务费；除外耗材仍须按当地政策和门诊核对。', ruleVersion: CHARGE_KIND_RULE_VERSION };
  }
  // 品牌和产品词优先于“修复/治疗”等宽泛词，避免把义齿产品、矫治器误判为技术服务。
  const definiteRepairService = /义齿修复费|支抗钉植入费|牙冠切除(?:费)?|保持器(?:安装|拆除)费|种植牙冠修复置入费|种植牙冠修理费|种植可摘修复置入费|阻生牙牙冠切除/.test(name);
  if (definiteRepairService) {
    return { kind: 'SERVICE', reason: '项目名称指向明确的修复置入、切除、安装或拆除操作，暂归技术服务费；不代表已完成官方编码映射。', ruleVersion: CHARGE_KIND_RULE_VERSION };
  }
  if (PRODUCT_OR_MATERIAL_PATTERN.test(name) || UNCLEAR_SERVICE_PATTERN.test(name)) return undefined;
  if (DEFINITE_CLINICAL_PATTERN.test(name)) {
    return { kind: 'SERVICE', reason: '项目名称包含明确的检查、治疗、手术或诊疗操作，暂归技术服务费；不代表已完成官方编码映射。', ruleVersion: CHARGE_KIND_RULE_VERSION };
  }
  // 分类只能识别会员等明确口径；“成人治疗”等宽泛分类不能替未知品牌名称作判断。
  return undefined;
}

/** 只有从未人工确认的待确认项目才可由系统规则写入。 */
export function canApplySystemKind(item: TreatmentItem): boolean {
  return (item.kind ?? 'UNCONFIRMED') === 'UNCONFIRMED'
    && item.kindConfirmedBy !== 'CLINIC_MANUAL'
    && !item.catalogReviewedAt;
}

/** 人工修改性质时，非耗材不得保留库存出库和零差率配置。 */
export function chargeKindInventoryFields(kind: ChargeItemKind): Partial<TreatmentItem> {
  if (kind === 'CONSUMABLE') return {};
  return {
    inventoryItemId: undefined,
    consumablePricingMode: undefined,
    manualPriceReason: undefined,
    defaultQuantity: undefined,
  };
}

/** 筛选条件变化后，只保留当前可见项目的勾选，防止批量修改隐藏行。 */
export function retainVisibleSelectedIds(selected: Iterable<string>, visibleIds: Iterable<string>): Set<string> {
  const visible = new Set(visibleIds);
  return new Set([...selected].filter((id) => visible.has(id)));
}

export const CHARGE_KIND_LABELS: Record<ChargeItemKind, string> = {
  SERVICE: '医疗服务',
  CONSUMABLE: '可另收耗材',
  PRODUCT: '个性化产品',
  MEMBERSHIP: '会员费用',
  OTHER: '其他收费',
  UNCONFIRMED: '待确认性质',
};
