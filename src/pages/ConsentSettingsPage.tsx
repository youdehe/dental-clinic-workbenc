import React from 'react';
import { ConsentTemplatePanel } from '@/components/ConsentTemplatePanel';
import { PageHeader } from '@/components/ui';

export function ConsentSettingsPage() {
  return <div className="management-page consent-settings-page">
    <PageHeader
      title="知情同意书"
      description="维护治疗知情同意书文本模板，支持 Word、PDF、文本及表格批量导入，供病历书写时引用。当前仅管理模板，不提供患者签署、电子签名或时间戳存证。"
    />
    <ConsentTemplatePanel />
  </div>;
}
