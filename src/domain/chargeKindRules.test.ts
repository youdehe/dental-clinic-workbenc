import { describe, expect, it } from 'vitest';
import { CHARGE_PRICE_BOOK } from './chargePriceBook20261214';
import { suggestChargeKind, canApplySystemKind, retainVisibleSelectedIds } from './chargeKindRules';
import type { TreatmentItem } from './types';

function item(name: string, patch: Partial<TreatmentItem> = {}): TreatmentItem {
  return {
    id: name, tenantId: 't', clinicId: 'c', createdAt: '', updatedAt: '', syncVersion: 1,
    category: 'cc-adult', code: name, name, price: 10, unit: '次', active: true, sortOrder: 1,
    kind: 'UNCONFIRMED', reviewStatus: 'NEEDS_REVIEW', ...patch,
  };
}

describe('conservative charge kind suggestions', () => {
  it.each([
    '口腔检查费', '门诊诊查费（普通门诊）', '牙髓活力测验费', '局部麻醉费（局部浸润麻醉）',
    'X线摄影成像（牙片）', '计算机体层成像（CT）平扫', '牙拔除费', '根管预备费',
    '牙体缺损直接粘接修复费', '全口义齿修复费', '超声波洁牙', '牙龈成形费',
    '阻生牙牙冠切除费', '口腔固定保持器安装费', '种植牙冠修复置入费（单颗）',
  ])('recognizes definite clinical service: %s', (name) => {
    expect(suggestChargeKind(item(name))?.kind).toBe('SERVICE');
  });

  it.each(['定金', '修复押金'])('recognizes non-clinical deposit: %s', (name) => {
    expect(suggestChargeKind(item(name))?.kind).toBe('OTHER');
  });

  it.each([
    '瑞士百丹特', '奥齿泰', '骨粉', '骨膜', '胶原蛋白海绵', '吸附性义齿', '隐形义齿',
    '固定义齿费', '修复义齿费', '义齿费', '牙冠费', '全瓷牙冠费', '某品牌材料费',
    '镍铬合金烤瓷牙', '爱尔创全瓷牙', '美加嵌体', '瓷贴面', '隐形矫正', '自锁金属托槽',
    '支抗钉', '皓齿牙齿美白胶40%过氧化氢', '一次性使用冲洗管', '盐酸利多卡因注射液',
    '白翡翠（根管冲洗液）', '普通纤维桩', '派力奥', '碘甘油', '临时牙', '硅橡胶取模',
    '数字化取模（口扫）', '粘接', '调磨费', '挑刺',
  ])('leaves ambiguous product/material/manual item unconfirmed: %s', (name) => {
    expect(suggestChargeKind(item(name))).toBeUndefined();
  });

  it('classifies membership only from its explicit category', () => {
    expect(suggestChargeKind(item('普通项目', { category: 'cc-member' }), '会员')?.kind).toBe('MEMBERSHIP');
  });

  it('treats every official price-book row as a medical service, never a product or consumable', () => {
    for (const entry of CHARGE_PRICE_BOOK) {
      const suggestion = suggestChargeKind(item(entry.name, {
        priceBookVersion: 'test', officialCode: entry.code, category: `cc-${entry.suggestedCategory}`,
      }), entry.suggestedCategory);
      expect(suggestion?.kind, entry.name).toBe('SERVICE');
    }
  });

  it('never reapplies system rules after manual confirmation or catalog review', () => {
    expect(canApplySystemKind(item('口腔检查费'))).toBe(true);
    expect(canApplySystemKind(item('口腔检查费', { kind: 'SERVICE', kindConfirmedBy: 'SYSTEM_RULE' }))).toBe(false);
    expect(canApplySystemKind(item('口腔检查费', { kindConfirmedBy: 'CLINIC_MANUAL' }))).toBe(false);
    expect(canApplySystemKind(item('口腔检查费', { catalogReviewedAt: '2026-12-15' }))).toBe(false);
    expect(canApplySystemKind(item('口腔检查费', { kind: 'PRODUCT' }))).toBe(false);
  });

  it('keeps only visible selected IDs for batch operations', () => {
    expect([...retainVisibleSelectedIds(['a', 'b', 'deleted'], ['b', 'c'])]).toEqual(['b']);
  });
});
