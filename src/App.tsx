import React from 'react';
import { Navigate, Route, Routes } from 'react-router-dom';
import { AppShell } from '@/components/AppShell';
import { ToastProvider } from '@/components/ui';
import { SessionProvider } from '@/services/session';
import { TodayPage } from '@/pages/TodayPage';
import { SchedulePage } from '@/pages/SchedulePage';
import { PatientsPage } from '@/pages/PatientsPage';
import MembersPage from '@/pages/MembersPage';
import { PatientDetailPage } from '@/pages/PatientDetailPage';
import { AppointmentsPage } from '@/pages/AppointmentsPage';
import { EncountersPage } from '@/pages/EncountersPage';
import { PerioDetailPage } from '@/pages/PerioPage';
import { AssetsPage } from '@/pages/AssetsPage';
import { ReportDetailPage, ReportsPage } from '@/pages/ReportsPage';
import { FollowUpsPage } from '@/pages/FollowUpsPage';
import InventoryPage from '@/pages/InventoryPage';
import LabOrdersPage from '@/pages/LabOrdersPage';
import LabFactoriesPage from '@/pages/LabFactoriesPage';
import { LabCostsPage, LabTasksPage } from '@/pages/LabAnalyticsPages';
import FinancePage from '@/pages/FinancePage';
import ExpensesPage from '@/pages/ExpensesPage';
import { AnalyticsPage, MetricsPage } from '@/pages/AnalyticsPage';
import {
  ClinicInfoPage, HrManagementPage, ManagementDataPage, PracticeManagementPage, SecurityManagementPage,
} from '@/pages/ManagementPages';
import { RecordSettingsPage } from '@/pages/RecordSettingsPage';
import { PatientTagsPage } from '@/pages/PatientTagsPage';
import { PerformancePage } from '@/pages/PerformancePage';
import OnlineOperationsPage from '@/pages/OnlineOperationsPage';
import { ConsentSettingsPage } from '@/pages/ConsentSettingsPage';
import { MaterialCatalogPage } from '@/pages/MaterialCatalogPage';
import { ChargeItemsPage } from '@/pages/ChargeItemsPage';
import { IntegrationsPage } from '@/pages/IntegrationsPage';
import { MemberSettingsPage } from '@/pages/MemberSettingsPage';

class AppErrorBoundary extends React.Component<{ children: React.ReactNode }, { error?: Error }> {
  state: { error?: Error } = {};

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo) {
    console.error('工作台界面异常', error, info.componentStack);
  }

  render() {
    if (this.state.error) {
      return (
        <div style={{ minHeight: '100vh', display: 'grid', placeItems: 'center', padding: 32, background: '#f3f6fa' }}>
          <div style={{ maxWidth: 560, background: '#fff', border: '1px solid #dde5ee', borderRadius: 8, padding: 28 }}>
            <h1 style={{ fontSize: 20, marginTop: 0 }}>当前页面未能正常显示</h1>
            <p style={{ color: '#5c6b7a', lineHeight: 1.7 }}>已保存的本地数据不会因此被删除。请先返回今日工作台；若问题重复出现，请导出备份后检查浏览器控制台。</p>
            <pre style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-word', background: '#f6f8fb', padding: 12, borderRadius: 4, fontSize: 12, color: '#a33' }}>{this.state.error.message}</pre>
            <button className="btn btn-primary" onClick={() => window.location.assign('/today')}>返回今日工作台</button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

export default function App() {
  return (
    <AppErrorBoundary>
    <ToastProvider>
      <SessionProvider>
        <AppShell>
          <Routes>
            <Route path="/" element={<Navigate to="/today" replace />} />
            <Route path="/today" element={<TodayPage />} />
            <Route path="/schedule" element={<SchedulePage />} />
            <Route path="/patients" element={<PatientsPage />} />
            <Route path="/members" element={<MembersPage />} />
            <Route path="/patients/:patientId" element={<PatientDetailPage />} />
            <Route path="/appointments" element={<AppointmentsPage />} />
            <Route path="/encounters" element={<EncountersPage />} />
            <Route path="/encounters/:encounterId" element={<Navigate to="/encounters" replace />} />
            <Route path="/perio" element={<Navigate to="/patients" replace />} />
            <Route path="/perio/:examId" element={<PerioDetailPage />} />
            <Route path="/assets" element={<AssetsPage />} />
            <Route path="/management/assets" element={<Navigate to="/assets" replace />} />
            <Route path="/reports" element={<ReportsPage />} />
            <Route path="/reports/:reportId" element={<ReportDetailPage />} />
            <Route path="/inventory" element={<Navigate to="/inventory/overview" replace />} />
            <Route path="/inventory/:view" element={<InventoryPage />} />
            <Route path="/lab" element={<LabOrdersPage />} />
            <Route path="/lab/factories" element={<LabFactoriesPage />} />
            <Route path="/lab/tasks" element={<LabTasksPage />} />
            <Route path="/lab/costs" element={<LabCostsPage />} />
            <Route path="/follow-ups" element={<FollowUpsPage />} />
            <Route path="/finance" element={<FinancePage />} />
            <Route path="/expenses" element={<ExpensesPage />} />
            <Route path="/analytics" element={<AnalyticsPage />} />
            <Route path="/metrics" element={<MetricsPage />} />
            <Route path="/data" element={<Navigate to="/management/data" replace />} />
            <Route path="/audit" element={<Navigate to="/management/security" replace />} />
            <Route path="/settings" element={<Navigate to="/management/clinic" replace />} />
            <Route path="/management/clinic" element={<ClinicInfoPage />} />
            <Route path="/management/hr" element={<HrManagementPage />} />
            <Route path="/management/practice" element={<PracticeManagementPage />} />
            <Route path="/management/charge-items" element={<ChargeItemsPage />} />
            <Route path="/management/members" element={<MemberSettingsPage />} />
            <Route path="/management/records" element={<RecordSettingsPage />} />
            <Route path="/management/tags" element={<PatientTagsPage />} />
            <Route path="/performance" element={<PerformancePage />} />
            <Route path="/online-ops" element={<OnlineOperationsPage />} />
            <Route path="/online-ops/douyin" element={<OnlineOperationsPage />} />
            <Route path="/online-ops/meituan" element={<OnlineOperationsPage />} />
            <Route path="/online-ops/amap" element={<OnlineOperationsPage />} />
            <Route path="/management/consents" element={<ConsentSettingsPage />} />
            <Route path="/inventory/materials" element={<MaterialCatalogPage />} />
            <Route path="/management/integrations" element={<IntegrationsPage />} />
            <Route path="/management/data" element={<ManagementDataPage />} />
            <Route path="/management/security" element={<SecurityManagementPage />} />
            <Route path="/management" element={<Navigate to="/management/clinic" replace />} />
            <Route path="*" element={<Navigate to="/today" replace />} />
          </Routes>
        </AppShell>
      </SessionProvider>
    </ToastProvider>
    </AppErrorBoundary>
  );
}
