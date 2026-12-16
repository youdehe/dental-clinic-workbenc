import { Check, RotateCcw } from 'lucide-react';
import type { LabOrder, LabOrderStatus } from '@/domain/types';
import { isRemovableLabOrder } from '@/domain/labOrder';

const PIPELINE_STATUSES: LabOrderStatus[] = ['DRAFT', 'SENT', 'IN_PRODUCTION', 'READY_FOR_TRY_IN', 'COMPLETED'];

/** 固定修复到店即可粘接；活动修复需口内试戴，试戴不合适要返厂重做后再试戴。 */
const FIXED_STEP_LABELS = ['待寄出', '已送出', '制作中', '待试戴', '已完成'];
const REMOVABLE_STEP_LABELS = ['待寄出', '已送出', '制作中', '试戴', '完成带离'];

export function LabOrderPipeline({ order, reworkCount = 0, large = false }: {
  order: Pick<LabOrder, 'status' | 'category' | 'itemName' | 'items'>;
  /** 已登记的返工次数，只统计本单的 REWORK 留痕。 */
  reworkCount?: number;
  large?: boolean;
}) {
  if (order.status === 'CANCELLED') {
    return <div className={`lab-pipeline is-cancelled${large ? ' is-large' : ''}`}>
      <span className="lab-pipeline-cancelled">加工单已取消，本单流程终止</span>
    </div>;
  }

  const removable = isRemovableLabOrder(order);
  const labels = removable ? REMOVABLE_STEP_LABELS : FIXED_STEP_LABELS;
  const currentIndex = Math.max(0, PIPELINE_STATUSES.indexOf(order.status));

  return (
    <div className={`lab-pipeline${removable ? ' is-removable' : ''}${large ? ' is-large' : ''}`}>
      <ol className="lab-pipeline-steps" aria-label="加工进度">
        {labels.map((label, index) => {
          const state = index < currentIndex ? 'passed' : index === currentIndex ? 'current' : 'pending';
          return (
            <li key={label} className={`lab-pipeline-step is-${state}`} aria-current={state === 'current' ? 'step' : undefined}>
              <span className="lab-pipeline-line" aria-hidden="true" />
              <span className="lab-pipeline-dot">{state === 'passed' ? <Check size={10} strokeWidth={3} /> : <i />}</span>
              <span className="lab-pipeline-label">{label}</span>
            </li>
          );
        })}
      </ol>
      {removable && <div className={`lab-pipeline-loop${reworkCount > 0 ? ' is-active' : ''}`}>
        <RotateCcw size={12} />
        <span>{reworkCount > 0 ? `已返工 ${reworkCount} 次：返厂重做后再次试戴` : '活动牙需口内试戴：不合适即返工，回厂重做后再试戴'}</span>
      </div>}
    </div>
  );
}
