import { useState } from 'react';
import { PageHeader } from '@/components/ui';
import { LabTaskAnalytics } from '@/components/LabTaskAnalytics';
import { LabCostAnalytics } from '@/components/LabCostAnalytics';
import { LabOrdersPage } from '@/pages/LabOrdersPage';

/** 技加工左侧导航中的独立统计入口，不再堆放在技加工总览页。 */
export function LabTasksPage() {
  const [detailOrderId, setDetailOrderId] = useState<string | null>(null);

  return <div className="page lab-analytics-page">
    <PageHeader
      title="加工任务统计"
      description="按实际发出日期查看本月、本年或指定周期的加工任务；汇总各加工厂的发出、厂签、诊所收回、完结与返工记录。"
    />
    <LabTaskAnalytics standalone onOpenOrder={(order) => setDetailOrderId(order.id)} />
    {detailOrderId && <LabOrdersPage detailOrderId={detailOrderId} onDetailClose={() => setDetailOrderId(null)} />}
  </div>;
}

export function LabCostsPage() {
  return <div className="page lab-analytics-page">
    <PageHeader
      title="加工成本分析"
      description="按加工单发出月份统计加工成本、近 6 个月趋势、加工厂费用与产品构成；未匹配价目的加工单单独提示，不计入成本。"
    />
    <LabCostAnalytics standalone />
  </div>;
}
