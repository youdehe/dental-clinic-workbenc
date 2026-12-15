import type { LabOrder, LabOrderItem } from './types';

export const CATEGORIES = ['固定修复', '活动修复', '种植修复', '正畸装置', '其他加工'];

/** FDI 恒牙 1–8 区、乳牙 5–8 区；不把“34–46”等范围文本当成单颗牙位。 */
export function isFdiToothCode(value: string): boolean {
  return /^[1-4][1-8]$/.test(value) || /^[5-8][1-5]$/.test(value);
}

/** 读取加工单项目；历史单没有 items 时，把原单项目字段转换为唯一明细。 */
export function labOrderItems(order: Pick<LabOrder, 'id' | 'items' | 'projectId' | 'category' | 'itemName' | 'toothCodes' | 'toothRange' | 'shade' | 'material' | 'designRequirement' | 'quantity'>): LabOrderItem[] {
  if (order.items?.length) return order.items;
  const legacyParts = order.toothCodes?.split(/[,，、;；\s]+/).map((part) => part.trim()).filter(Boolean) ?? [];
  const legacyTeeth = legacyParts.filter(isFdiToothCode);
  const legacyRange = legacyParts.filter((part) => !isFdiToothCode(part)).join('，');
  return [{
    id: `legacy-${order.id}`,
    projectId: order.projectId,
    category: order.category,
    itemName: order.itemName,
    toothCodes: legacyTeeth.join('、') || undefined,
    toothRange: [order.toothRange, legacyRange].filter(Boolean).join('；') || undefined,
    shade: order.shade,
    material: order.material,
    designRequirement: order.designRequirement,
    quantity: Math.max(1, order.quantity || 1),
  }];
}

export function labOrderQuantity(order: LabOrder): number {
  return labOrderItems(order).reduce((sum, item) => sum + Math.max(0, item.quantity || 0), 0);
}

export function labOrderDisplayName(order: LabOrder): string {
  const items = labOrderItems(order);
  return items.length > 1 ? `${items[0].itemName} 等 ${items.length} 项` : items[0].itemName;
}

export function labOrderItemTeeth(item: Pick<LabOrderItem, 'toothCodes' | 'toothRange'>): string {
  return [item.toothCodes, item.toothRange].filter(Boolean).join('；');
}
