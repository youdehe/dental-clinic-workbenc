import React, { useEffect } from 'react';
import { Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { AppShell } from '@/components/AppShell';
import { ToastProvider } from '@/components/ui';
import { SessionProvider } from '@/services/session';
import { AiThemeProvider } from '@/services/aiThemeRuntime';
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
import { DisinfectionPage } from '@/pages/DisinfectionPage';
import LabOrdersPage from '@/pages/LabOrdersPage';
import LabFactoriesPage from '@/pages/LabFactoriesPage';
import LabReconciliationPage from '@/pages/LabReconciliationPage';
import { LabResourcesPage, LabTasksPage } from '@/pages/LabAnalyticsPages';
import FinancePage from '@/pages/FinancePage';
import ExpensesPage from '@/pages/ExpensesPage';
import { AnalyticsPage, MetricsPage } from '@/pages/AnalyticsPage';
import {
  ClinicInfoPage, HrManagementPage, ManagementDataPage, SecurityManagementPage,
} from '@/pages/ManagementPages';
import { RecordSettingsPage } from '@/pages/RecordSettingsPage';
import { CasePresentationPage } from '@/pages/CasePresentationPage';
import { PatientTagsPage } from '@/pages/PatientTagsPage';
import { PerformancePage } from '@/pages/PerformancePage';
import OnlineOperationsPage from '@/pages/OnlineOperationsPage';
import { RoutineOperationsPage } from '@/pages/RoutineOperationsPage';
import { ConsentSettingsPage } from '@/pages/ConsentSettingsPage';
import { MaterialCatalogPage } from '@/pages/MaterialCatalogPage';
import { ChargeItemsPage } from '@/pages/ChargeItemsPage';
import { IntegrationsPage } from '@/pages/IntegrationsPage';
import { AiSettingsPage } from '@/pages/AiSettingsPage';
import { MemberSettingsPage } from '@/pages/MemberSettingsPage';
import { runAutomaticCouponGrants } from '@/services/couponService';
import { reconcileAllPatientMembershipTags } from '@/services/membershipTagService';
import { checkOfficialPriceNotices, getOrCreatePriceSyncState } from '@/services/officialPriceSyncService';
import { ensureRoutineTaskInstances, ensureRoutineTemplates } from '@/services/routineService';
import { todayLocal } from '@/services/id';
import { useSession } from '@/services/session';
import { firstAccessiblePath, permissionForPath } from '@/domain/permissions';
import { Notice } from '@/components/ui';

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

function PermissionGuard({ children }: { children: React.ReactNode }) {
  const location = useLocation();
  const { currentUser, can } = useSession();
  if (!currentUser) {
    return <div className="management-page"><Notice tone="blue">正在读取当前操作员与功能权限…</Notice></div>;
  }
  const permission = permissionForPath(location.pathname);
  if (permission && !can(permission)) {
    const fallback = firstAccessiblePath(currentUser);
    if (fallback && fallback !== location.pathname) return <Navigate to={fallback} replace state={{ permissionDenied: true }} />;
    return <div className="management-page permission-denied-page">
      <Notice tone="orange">当前员工没有访问此功能的权限。请由门诊管理员在“人事管理 → 权限”中单独允许，或在右上角切换有权限的员工。</Notice>
      <div className="cell-secondary">当前页面：{location.pathname}</div>
    </div>;
  }
  return <>{children}</>;
}

export default function App() {
  useEffect(() => {
    void ensureRoutineTemplates()
      .then(() => ensureRoutineTaskInstances(todayLocal()))
      .catch((error) => console.error('例行工作提醒初始化失败', error));
    void reconcileAllPatientMembershipTags().catch((error) => console.error('会员标签核对失败', error));
  }, []);
  useEffect(() => {
    // 应用启动后延迟做一次受限频的公开通知检查；应用关闭时不会运行，也不发送业务数据。
    const timer = window.setTimeout(() => {
      void getOrCreatePriceSyncState()
        .then((state) => state.autoCheckEnabled ? checkOfficialPriceNotices() : undefined)
        .catch(() => undefined);
    }, 8000);
    return () => window.clearTimeout(timer);
  }, []);
  useEffect(() => {
    const key = 'coupon-auto-check-date';
    const today = todayLocal();
    if (window.sessionStorage.getItem(key) === today) return;
    const timer = window.setTimeout(() => {
      window.sessionStorage.setItem(key, today);
      void runAutomaticCouponGrants('STARTUP').catch(() => undefined);
    }, 5000);
    return () => window.clearTimeout(timer);
  }, []);
  return (
    <AppErrorBoundary>
    <ToastProvider>
      <SessionProvider>
        <AiThemeProvider>
        <AppShell>
          <PermissionGuard>
          <Routes>
            <Route path="/" element={<Navigate to="/today" replace />} />
            <Route path="/today" element={<TodayPage />} />
            <Route path="/ai-theme" element={<AiSettingsPage />} />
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
            <Route path="/management/assets" element={<AssetsPage />} />
            <Route path="/reports" element={<ReportsPage />} />
            <Route path="/reports/:reportId" element={<ReportDetailPage />} />
            <Route path="/inventory" element={<Navigate to="/inventory/overview" replace />} />
            <Route path="/inventory/:view" element={<InventoryPage />} />
            <Route path="/disinfection" element={<DisinfectionPage />} />
            <Route path="/disinfection/:view" element={<DisinfectionPage />} />
            <Route path="/lab" element={<LabOrdersPage />} />
            <Route path="/lab/factories" element={<LabFactoriesPage />} />
            <Route path="/lab/tasks" element={<LabTasksPage />} />
            <Route path="/lab/resources" element={<LabResourcesPage />} />
            <Route path="/lab/reconciliation" element={<LabReconciliationPage />} />
            <Route path="/lab/costs" element={<Navigate to="/lab/resources" replace />} />
            <Route path="/lab/projects" element={<Navigate to="/lab/resources?tab=projects" replace />} />
            <Route path="/follow-ups" element={<FollowUpsPage />} />
            <Route path="/finance" element={<FinancePage />} />
            <Route path="/finance/:view" element={<FinancePage />} />
            <Route path="/expenses" element={<ExpensesPage />} />
            <Route path="/analytics" element={<AnalyticsPage />} />
            <Route path="/metrics" element={<MetricsPage />} />
            <Route path="/data" element={<Navigate to="/management/data" replace />} />
            <Route path="/audit" element={<Navigate to="/management/security" replace />} />
            <Route path="/settings" element={<Navigate to="/management/clinic" replace />} />
            <Route path="/management/clinic" element={<ClinicInfoPage />} />
            <Route path="/management/hr" element={<HrManagementPage />} />
            <Route path="/management/practice" element={<Navigate to="/management/clinic?tab=practice" replace />} />
            <Route path="/management/charge-items" element={<ChargeItemsPage />} />
            <Route path="/management/members" element={<MemberSettingsPage />} />
            <Route path="/management/records" element={<RecordSettingsPage />} />
            <Route path="/management/cases" element={<CasePresentationPage />} />
            <Route path="/management/tags" element={<PatientTagsPage />} />
            <Route path="/performance" element={<PerformancePage />} />
            <Route path="/online-ops" element={<OnlineOperationsPage />} />
            <Route path="/online-ops/douyin" element={<OnlineOperationsPage />} />
            <Route path="/online-ops/meituan" element={<OnlineOperationsPage />} />
            <Route path="/routine" element={<RoutineOperationsPage />} />
            <Route path="/online-ops/amap" element={<OnlineOperationsPage />} />
            <Route path="/management/consents" element={<ConsentSettingsPage />} />
            <Route path="/inventory/materials" element={<MaterialCatalogPage />} />
            <Route path="/management/integrations" element={<IntegrationsPage />} />
            <Route path="/management/imaging-ai" element={<IntegrationsPage />} />
            <Route path="/management/data" element={<ManagementDataPage />} />
            <Route path="/management/security" element={<SecurityManagementPage />} />
            <Route path="/management" element={<Navigate to="/management/clinic" replace />} />
            <Route path="*" element={<Navigate to="/today" replace />} />
          </Routes>
          </PermissionGuard>
        </AppShell>
        </AiThemeProvider>
      </SessionProvider>
    </ToastProvider>
    </AppErrorBoundary>
  );
}
