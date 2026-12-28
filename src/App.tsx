import { BrowserRouter, Routes, Route, Navigate, useLocation } from 'react-router-dom';
import { LEGACY_EXTERNAL_REGISTRATION_ENABLED } from './constants/externalRegistration';
import { DoctorLanguageProvider } from './context/DoctorLanguageContext';
import DoctorPortalLayout from './layouts/DoctorPortalLayout';
import { AuthProvider, useAuth } from './context/AuthContext';
import Dashboard from './pages/DashboardNew';
import CoordinatorDesignQc from './components/dashboard/CoordinatorDesignQc';
import Orders from './pages/Orders';

import ProtectedRoute from './components/ProtectedRoute';
import DashboardLayout from './layouts/DashboardLayout';
import { lazy, Suspense } from 'react';

const MarketingPage = lazy(() => import('./marketing/MarketingPage'));
const MarketingAnalytics = lazy(() => import('./pages/MarketingAnalytics'));
const Announcements = lazy(() => import('./pages/Announcements'));
const Doctors = lazy(() => import('./pages/Doctors'));
const Finance = lazy(() => import('./pages/Finance'));
const Analytics = lazy(() => import('./pages/Analytics'));
const DesignerStats = lazy(() => import('./pages/DesignerStats'));
const DesignerDashboard = lazy(() => import('./pages/DesignerDashboard'));
const Suppliers = lazy(() => import('./pages/Suppliers'));
const Accounts = lazy(() => import('./pages/Accounts'));
const UsersPage = lazy(() => import('./pages/Users'));
const Settings = lazy(() => import('./pages/Settings'));
const ServicesPage = lazy(() => import('./pages/Services'));
const AIAnalytics = lazy(() => import('./pages/AIAnalytics'));
const CaseRegistration = lazy(() => import('./pages/CaseRegistration'));
const DesignQC = lazy(() => import('./pages/DesignQC'));
const Employees = lazy(() => import('./pages/Employees'));
const EmployeeDetail = lazy(() => import('./pages/EmployeeDetail'));
const IssuesReport = lazy(() => import('./pages/IssuesReport'));
const NewOrderRequest = lazy(() => import('./pages/doctor/NewOrderRequest'));
const DoctorOrders = lazy(() => import('./pages/doctor/DoctorOrders'));
const DoctorFinance = lazy(() => import('./pages/doctor/DoctorFinance'));
const DoctorSupport = lazy(() => import('./pages/doctor/DoctorSupport'));
const DoctorChatLog = lazy(() => import('./pages/DoctorChatLog'));
const DoctorSupportInbox = lazy(() => import('./pages/DoctorSupportInbox'));
const DoctorCenterTeam = lazy(() => import('./pages/doctor/DoctorCenterTeam'));
const DoctorPortalLogin = lazy(() => import('./pages/doctor/DoctorPortalLogin'));
const StaffLogin = lazy(() => import('./pages/StaffLogin'));
const BalanceSnapshot = lazy(() => import('./pages/BalanceSnapshot'));
const FinancialReview = lazy(() => import('./pages/FinancialReview'));
const Statements = lazy(() => import('./pages/Statements'));
const InvoicePilotReview = lazy(() => import('./pages/InvoicePilotReview'));
const ScanVisits = lazy(() => import('./pages/ScanVisits'));
const AgingReport = lazy(() => import('./pages/AgingReport'));
const DoctorRetention = lazy(() => import('./pages/DoctorRetention'));
const DoctorServiceProfitability = lazy(() => import('./pages/DoctorServiceProfitability'));
const CashFlow = lazy(() => import('./pages/CashFlow'));
const ProductionBoard = lazy(() => import('./pages/production/ProductionBoard'));
const MyTasks = lazy(() => import('./pages/production/MyTasks'));
const RouteEditor = lazy(() => import('./pages/production/RouteEditor'));
const ExternalWorkOrders = lazy(() => import('./pages/production/ExternalWorkOrders'));
const InventoryDashboard = lazy(() => import('./pages/inventory/InventoryDashboard'));
const Shipments = lazy(() => import('./pages/production/Shipments'));
const ProductionCostingReport = lazy(() => import('./pages/reports/ProductionCostingReport'));
const WorkCalendarSettings = lazy(() => import('./pages/settings/WorkCalendarSettings'));
const ShadowReport = lazy(() => import('./pages/production/ShadowReport'));
const Machines = lazy(() => import('./pages/production/Machines'));
import { ThemeProvider } from './context/ThemeContext';
import { LanguageProvider } from './context/LanguageContext';
import { ToastProvider } from './context/ToastContext';
import { ErrorBoundary } from './components/ErrorBoundary';
import TitleUpdater from './components/TitleUpdater';

// Opt-out rather than opt-in: a deployment that says nothing keeps the landing
// page, so the existing production build is unaffected.
const SHOW_MARKETING = import.meta.env.VITE_SHOW_MARKETING !== 'false';

function DoctorChatRedirect() {
  const { search } = useLocation();
  return <Navigate to={'/directory/doctor-chat' + search} replace />;
}

function DashboardEntry() {
  const {user}=useAuth();
  if (user?.role === 'designer') return <DesignerDashboard />;
  return <>{user?.role === 'coordinator' && <CoordinatorDesignQc />}<Dashboard /></>;
}

function App() {
  return (
    <LanguageProvider>
      <ThemeProvider defaultTheme="light" storageKey="vite-ui-theme">
        <BrowserRouter>
          <TitleUpdater />
          <ErrorBoundary>
            <AuthProvider>
              <ToastProvider>
                <Suspense fallback={<div className="min-h-screen bg-brand-offwhite" />}>
                <Routes>
                  <Route path="/login" element={<DoctorPortalLogin />} />
                  <Route path="/staff/login" element={<StaffLogin />} />


                  {/* The marketing landing page belongs to one specific lab, so
                      demo and white-label deployments set VITE_SHOW_MARKETING=false
                      and "/" goes straight to the portal instead. Login forwards an
                      already-signed-in user on to their own landing route. */}
                  <Route
                    path="/"
                    element={
                      SHOW_MARKETING
                        ? <Suspense fallback={<div className="min-h-screen bg-brand-offwhite" />}><MarketingPage /></Suspense>
                        : <Navigate to="/login" replace />
                    }
                  />

                  <Route element={<ProtectedRoute />}>
                    <Route element={<ProtectedRoute allowedRoles={['admin', 'lab', 'technician', 'production_manager', 'coordinator', 'representative', 'accountant', 'designer']} />}>
                      <Route element={<DashboardLayout />}>
                        <Route path="/dashboard" element={<DashboardEntry />} />
                        <Route element={<ProtectedRoute requiredCapability="view_orders" />}>
                          <Route path="/orders" element={<Orders />} />
                        </Route>
                        <Route element={<ProtectedRoute allowedRoles={['admin', 'representative', 'coordinator']} />}>
                          <Route path="/doctors" element={<Doctors />} />
                        </Route>
                        {/* Retention reads the whole client base's activity and
                            the follow-up log, so it stays with management even
                            though the directory beside it does not. */}
                        <Route element={<ProtectedRoute allowedRoles={['admin']} />}>
                          <Route path="/doctors/retention" element={<DoctorRetention />} />
                        </Route>
                        {/* The quality dashboard was retired: its problem counts
                            came from orders.status, which loses any problem that
                            was later resolved. Its lab table now lives in
                            /issues-report, rebuilt on order_issues. The route is
                            kept as a redirect so old links and bookmarks work. */}
                        <Route path="/quality" element={<Navigate to="/issues-report" replace />} />
                      </Route>
                    </Route>
                  </Route>

                  <Route element={<ProtectedRoute requiredCapability="view_design_qc" capabilityFallback="/dashboard" />}>
                    <Route element={<DashboardLayout />}><Route path="/design-qc" element={<DesignQC />} /></Route>
                  </Route>
                  {/* Production floor. The technician role exists only here:
                      everything else in the app stays closed to it. */}
                  <Route element={<ProtectedRoute requiredCapability="view_my_tasks" />}>
                    <Route element={<DashboardLayout />}>
                      <Route path="/production/my-tasks" element={<MyTasks />} />
                    </Route>
                  </Route>

                  <Route element={<ProtectedRoute allowedRoles={['admin', 'technician', 'production_manager', 'coordinator']} />}>
                    <Route element={<DashboardLayout />}>
                      <Route path="/production/board" element={<ProductionBoard />} />
                      <Route path="/production/machines" element={<Machines />} />
                      <Route path="/production/shadow" element={<ShadowReport />} />
                    </Route>
                  </Route>

                  <Route element={<ProtectedRoute allowedRoles={['admin', 'technician', 'production_manager', 'accountant', 'coordinator']} />}>
                    <Route element={<DashboardLayout />}>
                      <Route path="/production/external" element={<ExternalWorkOrders />} />
                      <Route path="/inventory" element={<InventoryDashboard />} />
                      <Route path="/production/shipments" element={<Shipments />} />
                    </Route>
                  </Route>

                  <Route element={<ProtectedRoute requiredCapability="view_scan_visits" />}>
                    <Route element={<DashboardLayout />}>
                      <Route path="/production/scan-visits" element={<ScanVisits />} />
                      <Route path="/scan-visits" element={<Navigate to="/production/scan-visits" replace />} />
                    </Route>
                  </Route>

                  {/* Editing a route changes how every future case is built.
                      Decision 2 opens it to the production manager: the chain
                      of stages is the thing that job exists to design. */}
                  <Route element={<ProtectedRoute allowedRoles={['admin', 'production_manager']} />}>
                    <Route element={<DashboardLayout />}>
                      <Route path="/production/routes" element={<RouteEditor />} />
                      <Route path="/settings/work-calendar" element={<WorkCalendarSettings />} />
                    </Route>
                  </Route>

                  {/* Accounts: Shared + Designer */}
                  <Route element={<ProtectedRoute allowedRoles={['admin', 'accountant', 'coordinator', 'lab', 'technician', 'production_manager', 'representative', 'designer']} />}>
                    <Route element={<DashboardLayout />}>
                      <Route path="/accounts" element={<Accounts />} />
                    </Route>
                  </Route>

                  {/* Settings: No Designer */}
                  <Route element={<ProtectedRoute allowedRoles={['admin', 'accountant', 'coordinator', 'lab', 'technician', 'production_manager', 'representative']} />}>
                    <Route element={<DashboardLayout />}>
                      <Route path="/settings" element={<Settings />} />
                    </Route>
                  </Route>

                  {/* Staff Affairs: Admin, Accountant, Representative */}
                  <Route element={<ProtectedRoute allowedRoles={['admin', 'accountant', 'coordinator', 'representative']} />}>
                    <Route element={<DashboardLayout />}>
                      <Route path="/employees" element={<Employees />} />
                      <Route path="/employees/:id" element={<EmployeeDetail />} />
                      <Route path="/staff" element={<Navigate to="/employees" replace />} />
                    </Route>
                  </Route>

                  {/* Admin, Accountant & Coordinator. Section 4.3 gives the
                      coordinator the accountant's screens in full -- pricing a
                      case and recording what was collected on it are the two
                      halves of the same conversation with a doctor. */}
                  <Route element={<ProtectedRoute allowedRoles={['admin', 'accountant', 'coordinator']} />}>
                    <Route element={<DashboardLayout />}>
                      {/* Bare /finance was the whole page's address before it
                          split into tabs; it now redirects to the first one
                          so old links and bookmarks keep landing somewhere.
                          Cash Boxes and Capital & Assets are admin-only tabs
                          (view_cashboxes/view_capital), so they get their own
                          guard below rather than sharing this one -- a route
                          guard that let the accountant in would disagree with
                          the registry capability WorkspaceTabs checks. */}
                      <Route path="/finance" element={<Navigate to="/finance/expenses" replace />} />
                      <Route path="/finance/expenses" element={<Finance />} />
                      <Route path="/finance/doctors" element={<Finance />} />
                      <Route path="/finance/revenue" element={<Finance />} />
                      <Route path="/finance/transactions" element={<Finance />} />
                      <Route path="/finance/ledgers" element={<Finance />} />
                      <Route element={<ProtectedRoute allowedRoles={['admin', 'accountant']} />}>
                        <Route path="/finance/suppliers" element={<Finance />} />
                        <Route path="/finance/designers" element={<Finance />} />
                        <Route path="/finance/adjustments" element={<Finance />} />
                      </Route>
                      <Route path="/suppliers" element={<Suppliers />} />
                      <Route path="/case-registration" element={LEGACY_EXTERNAL_REGISTRATION_ENABLED ? <CaseRegistration /> : <Navigate to="/finance/ledgers" replace />} />
                      <Route path="/balance-snapshot" element={<BalanceSnapshot />} />
                      <Route path="/financial-review" element={<FinancialReview />} />
                      <Route element={<ProtectedRoute requiredCapability="manage_lab_claims" />}>
                        <Route path="/lab-claims" element={<InvoicePilotReview />} />
                      </Route>
                      <Route path="/statements" element={<Statements />} />
                      <Route path="/aging-report" element={<AgingReport />} />
                    </Route>
                  </Route>

                  {/* Capacity, bottlenecks and supplier lead times: how a
                      production manager plans a week (section 4.2). */}
                  <Route element={<ProtectedRoute allowedRoles={['admin', 'production_manager']} />}>
                    <Route element={<DashboardLayout />}>
                      <Route path="/designer-stats" element={<DesignerStats />} />
                    </Route>
                  </Route>

                  {/* Admin Only Routes */}
                  <Route element={<ProtectedRoute allowedRoles={['admin']} />}>
                    <Route element={<DashboardLayout />}>
                      {/* Two Finance tabs (view_cashboxes/view_capital) that
                          stay admin-only same as before this split, when
                          Finance.tsx gated both panels on user.role === 'admin'
                          internally instead of at the route. */}
                      <Route path="/finance/cashboxes" element={<Finance />} />
                      <Route path="/finance/capital" element={<Finance />} />
                      <Route path="/analytics" element={<Analytics />} />
                      <Route path="/ai-analytics" element={<AIAnalytics />} />
                      <Route path="/users" element={<UsersPage />} />
                      <Route path="/services" element={<ServicesPage />} />
                      <Route path="/issues-report" element={<IssuesReport />} />
                      <Route path="/marketing-analytics" element={<Suspense fallback={<div />}><MarketingAnalytics /></Suspense>} />
                      <Route path="/directory/doctor-chat-log" element={<DoctorChatLog />} />
                      <Route path="/announcements" element={<Announcements />} />
                      <Route path="/reports/profitability" element={<DoctorServiceProfitability />} />
                      <Route path="/reports/production-costing" element={<ProductionCostingReport />} />
                      <Route path="/reports/cashflow" element={<CashFlow />} />


                    </Route>
                  </Route>

                  <Route element={<ProtectedRoute allowedRoles={['admin', 'coordinator', 'designer', 'representative']} />}>
                    <Route element={<DashboardLayout />}>
                      <Route path="/directory/doctor-chat" element={<DoctorSupportInbox />} />
                      <Route path="/doctor-support-inbox" element={<DoctorChatRedirect />} />
                    </Route>
                  </Route>

                  {/* Doctor Portal Routes */}
                  <Route element={<DoctorLanguageProvider><ProtectedRoute allowedRoles={['doctor']} /></DoctorLanguageProvider>}>
                    <Route element={<DoctorPortalLayout />}>
                      <Route path="/doctor" element={<Navigate to="/doctor/my-orders" replace />} />
                      <Route path="/doctor/new-request" element={<NewOrderRequest />} />
                      <Route path="/doctor/my-orders" element={<DoctorOrders />} />
                      <Route path="/doctor/account" element={<DoctorFinance />} />
                      <Route path="/doctor/support" element={<DoctorSupport />} />
                      <Route path="/doctor/team" element={<DoctorCenterTeam />} />
                    </Route>
                  </Route>

                  <Route path="*" element={<Navigate to="/" replace />} />
                </Routes>
                </Suspense>
              </ToastProvider>
            </AuthProvider>
          </ErrorBoundary>
        </BrowserRouter>
      </ThemeProvider>
    </LanguageProvider>
  );
}

export default App;
