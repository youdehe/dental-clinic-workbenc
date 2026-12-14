import { Pencil, Trash2 } from 'lucide-react';
import type { LabOrder } from '@/domain/types';
import { isFdiToothCode, labOrderItemTeeth, labOrderItems } from '@/domain/labOrder';
import { LAB_DELIVERY_LABELS } from '@/services/labService';
import { ToothQuadrantMap } from './ToothQuadrant';
import { LabItemImageGallery, type LabOrderItemView } from './LabItemImages';

/** 任务统计/列表中的紧凑多项目单元格。 */
export function LabOrderItemsTableContent({ order, showDelivery = false }: { order: LabOrder; showDelivery?: boolean }) {
  return <div className="lab-order-items-table">
    {labOrderItems(order).map((item) => {
      const teeth = labOrderItemTeeth(item);
      const meta = [item.category, teeth && `牙位 ${teeth}`, item.material, item.shade && `色号 ${item.shade}`].filter(Boolean).join(' · ');
      return <div className="lab-order-table-item" key={item.id}>
        <strong>{item.itemName} <em>×{item.quantity}</em>{item.images?.length ? <span className="lab-table-image-count">附图 {item.images.length}</span> : null}</strong>
        <div className="cell-secondary">{meta}</div>
        {item.designRequirement && <div className="cell-secondary lab-table-design">设计：{item.designRequirement}</div>}
        {item.note && <div className="cell-secondary">备注：{item.note}</div>}
      </div>;
    })}
    {showDelivery && order.deliveryTypes?.length ? <div className="cell-secondary">发货：{order.deliveryTypes.map((type) => LAB_DELIVERY_LABELS[type]).join('、')}</div> : null}
  </div>;
}

/** 加工单下方的项目清单：每项独立显示小牙位图、修复体信息与备注。 */
export function LabOrderItemCards({ items, onEdit, onRemove, editingId }: {
  items: LabOrderItemView[];
  onEdit?: (item: LabOrderItemView) => void;
  onRemove?: (item: LabOrderItemView) => void;
  editingId?: string;
}) {
  if (!items.length) {
    return <div className="lab-items-empty">尚未添加加工项目。请先选择牙位并填写项目，再点击“添加到加工单”。</div>;
  }

  return <div className="lab-order-item-list">
    {items.map((item, index) => {
      const teeth = item.toothCodes?.split(/[,，、;；\s]+/).filter(isFdiToothCode) ?? [];
      const teethText = labOrderItemTeeth(item);
      const isEditing = editingId === item.id;
      return <article className={`lab-order-item-card${isEditing ? ' is-editing' : ''}`} key={item.id} aria-current={isEditing ? 'true' : undefined}>
        <div className="lab-item-map" title={teethText || '未逐颗标记牙位'}>
          <ToothQuadrantMap teeth={teeth} title={teethText || '未逐颗标记牙位'} onClick={onEdit ? () => onEdit(item) : undefined} />
          <span>{teeth.length ? `${teeth.length} 颗` : '范围/未标牙位'}</span>
        </div>
        <div className="lab-item-main">
          <div className="lab-item-title">
            <span className="lab-item-index">{String(index + 1).padStart(2, '0')}</span>
            <strong>{item.itemName}</strong>
            <span className="lab-item-category">{item.category}</span>
            <b className="lab-item-qty">×{item.quantity}</b>
          </div>
          <div className="lab-item-meta">
            {teethText && <span className="is-teeth">牙位：{teethText}</span>}
            {item.material && <span>材料：{item.material}</span>}
            {item.shade && <span>颜色：{item.shade}</span>}
          </div>
          {item.designRequirement && <p className="lab-item-design"><em>设计要求</em>{item.designRequirement}</p>}
          {item.note && <p className="lab-item-note"><em>项目备注</em>{item.note}</p>}
          <LabItemImageGallery images={item.images} compact />
          {!item.designRequirement && !item.note && !teethText && !item.images?.length && <p className="lab-item-muted">未填写牙位、设计要求或项目备注</p>}
        </div>
        {(onEdit || onRemove) && <div className="lab-item-actions">
          {onEdit && <button type="button" aria-pressed={isEditing} onClick={() => onEdit(item)}><Pencil size={12} />{isEditing ? '修改中' : '编辑'}</button>}
          {onRemove && <button type="button" className="is-danger" onClick={() => onRemove(item)}><Trash2 size={12} />移除</button>}
        </div>}
      </article>;
    })}
  </div>;
}
