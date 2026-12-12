import { useState } from 'react';
import { Outlet, useLocation, Link } from 'react-router-dom';
import { Menu } from 'lucide-react';
import Sidebar from '../components/Sidebar';
import GlobalSearch from '../components/GlobalSearch';
import QuickActions from '../components/QuickActions';
import NotificationCenter from '../components/NotificationCenter';
import WorkspaceTabs from '../components/WorkspaceTabs';
import { useAuth } from '../context/AuthContext';
import { getCapabilities } from '../lib/userRoles';
import { getLandingRoute, activeSidebarEntry, visibleSidebarEntries } from '../lib/navigation';

export default function DashboardLayout() {
    const { pathname } = useLocation();
    const { user } = useAuth();
    const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
    const caps = getCapabilities(user);
    const isOrdersPage = pathname === '/orders';

    // Search and "+ جديد" used to appear only on /dashboard, which meant a
    // user deep in a page had no way to start a task without navigating
    // first. The header is now on every page.
    const active = activeSidebarEntry(pathname);
    const home = getLandingRoute(user);

    // The header names the area you are in, so it has to GO there. It used
    // to link to the landing route regardless: the header read "التقارير"
    // and dropped you on the dashboard. The path comes from the registry
    // rather than from the entry's own default, so a role that cannot open
    // an area's first tab lands on the first tab it can.
    const areaPath = active
        ? visibleSidebarEntries(caps).find(entry => entry.id === active.id)?.path
        : undefined;
    const headerTarget = areaPath || home;

    // The "other" employee gets a page, not an ERP shell.
    const isSingleDestination = caps.has('self_profile_only');

    return (
        <div className="flex h-screen overflow-hidden bg-[#eef3f7] text-[#1f2e3c] font-sans selection:bg-primary-500/30 selection:text-primary-900">
            <div className="relative z-10 flex h-full w-full overflow-hidden">
                <Sidebar mobileOpen={mobileMenuOpen} onMobileClose={() => setMobileMenuOpen(false)} />
                <div className="flex flex-1 min-w-0 flex-col overflow-hidden bg-[#eef3f7]">

                    <header className="relative z-30 flex h-14 shrink-0 items-center justify-between gap-2 border-b border-[#dce1e6] bg-white/95 px-3 backdrop-blur lg:px-8 print:hidden">
                        {isSingleDestination ? (
                            <div className="flex items-center gap-2">
                                <button
                                    type="button"
                                    onClick={() => setMobileMenuOpen(true)}
                                    className="grid h-10 w-10 place-items-center rounded-xl bg-[#1f2e3c] text-white lg:hidden"
                                    aria-label="فتح القائمة الرئيسية"
                                >
                                    <Menu size={18} />
                                </button>
                                <h1 className="text-sm font-bold text-[#1f2e3c]">ملفي المالي</h1>
                            </div>
                        ) : (
                            <>
                                <div className="flex items-center gap-2 shrink-0">
                                    <button
                                        type="button"
                                        onClick={() => setMobileMenuOpen(true)}
                                        className="grid h-10 w-10 place-items-center rounded-xl bg-[#1f2e3c] text-white lg:hidden"
                                        aria-label="فتح القائمة الرئيسية"
                                    >
                                        <Menu size={18} />
                                    </button>
                                    <Link
                                        to={headerTarget}
                                        className="hidden shrink-0 text-[13px] font-bold text-[#1f2e3c] transition-colors hover:text-[#2a70ab] lg:block"
                                        aria-label={areaPath ? undefined : 'الصفحة الرئيسية'}
                                    >
                                        {active?.labelAr || 'ORCA Lab'}
                                    </Link>
                                </div>
                                <div className="ms-auto flex flex-1 items-center gap-2 lg:justify-end">
                                    <div className="min-w-0 flex-1 lg:max-w-md">
                                        <GlobalSearch />
                                    </div>
                                    <NotificationCenter />
                                    <QuickActions />
                                </div>
                            </>
                        )}
                    </header>

                    <main
                        id="dashboard-main"
                        className={isOrdersPage
                            ? 'flex-1 min-h-0 overflow-y-auto lg:overflow-hidden p-3 lg:p-4'
                            : 'flex-1 overflow-y-auto overflow-x-hidden overscroll-none p-3.5 lg:p-7'}
                    >
                        <div className={isOrdersPage ? 'h-full' : 'mx-auto max-w-7xl space-y-6'}>
                            <WorkspaceTabs />
                            <Outlet />
                        </div>
                    </main>
                </div>
            </div>
        </div>
    );
}
