import { useState, type KeyboardEvent, type ReactNode } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Boxes, ChartNoAxesCombined } from 'lucide-react';
import { PageHeader } from '@/components/ui';
import { LabTaskAnalytics } from '@/components/LabTaskAnalytics';
import { LabCostAnalytics } from '@/components/LabCostAnalytics';
import { LabProjectsPage } from '@/pages/LabProjectsPage';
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

type LabResourceTab = 'costs' | 'projects';

const RESOURCE_TABS: Array<{ id: LabResourceTab; label: string; icon: ReactNode; description: string }> = [
  {
    id: 'costs',
    label: '成本概览',
    icon: <ChartNoAxesCombined size={14} />,
    description: '按加工单发出月份查看已定价成本、近 6 个月趋势、工厂费用和产品构成；待补价项目单独列出，不按零成本处理。',
  },
  {
    id: 'projects',
    label: '项目目录',
    icon: <Boxes size={14} />,
    description: '统一维护加工项目、分类、单位和报价别名。标准名称用于成本归组，别名用于匹配工厂报价；停用项目不会删除历史单据。',
  },
];

export function LabResourcesPage() {
  const [params, setParams] = useSearchParams();
  const requestedTab = params.get('tab');
  const tab: LabResourceTab = requestedTab === 'projects' ? 'projects' : 'costs';

  const selectTab = (next: LabResourceTab) => {
    const nextParams = new URLSearchParams(params);
    if (next === 'costs') nextParams.delete('tab');
    else nextParams.set('tab', next);
    setParams(nextParams);
  };

  const onTabKeyDown = (event: KeyboardEvent<HTMLButtonElement>, current: LabResourceTab) => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const next = event.key === 'Home' ? 'costs' : event.key === 'End' ? 'projects' : current === 'costs' ? 'projects' : 'costs';
    selectTab(next);
    document.getElementById(`lab-resource-tab-${next}`)?.focus();
  };

  return <div className="page lab-analytics-page lab-resources-page">
    <PageHeader
      title="项目与成本"
      description={RESOURCE_TABS.find((item) => item.id === tab)?.description}
    />
    <div className="tabs lab-resources-tabs" role="tablist" aria-label="项目与成本视图">
      {RESOURCE_TABS.map((item) => <button
        key={item.id}
        id={`lab-resource-tab-${item.id}`}
        type="button"
        role="tab"
        className={`tab${tab === item.id ? ' active' : ''}`}
        aria-selected={tab === item.id}
        aria-controls={`lab-resource-panel-${item.id}`}
        tabIndex={tab === item.id ? 0 : -1}
        onClick={() => selectTab(item.id)}
        onKeyDown={(event) => onTabKeyDown(event, item.id)}
      >{item.icon}{item.label}</button>)}
      <span className="lab-resources-tabs-hint">{tab === 'costs' ? '报价在“加工厂档案 → 价目”中维护' : '工厂报价通过项目名称和别名自动关联'}</span>
    </div>
    <div id={`lab-resource-panel-${tab}`} className="lab-resource-panel" role="tabpanel" aria-labelledby={`lab-resource-tab-${tab}`}>
      {tab === 'costs'
        ? <LabCostAnalytics standalone onReviewProjects={() => selectTab('projects')} />
        : <LabProjectsPage embedded />}
    </div>
  </div>;
}
