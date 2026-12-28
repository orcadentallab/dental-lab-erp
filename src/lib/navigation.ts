/**
 * The one place that knows what this application contains.
 *
 * Before this file the sidebar was the inventory: every new page was
 * promoted to a permanent menu item, which put 28 peer destinations in
 * front of an admin. Routes still live in App.tsx and the route guards
 * are still the only authorization boundary -- this registry decides
 * where a destination *appears*, never whether it may be opened.
 *
 * Three layers, and nothing on screen shows more than three:
 *   1. sidebar   -- stable areas of the business
 *   2. workspace -- tabs within an area, driven by the URL
 *   3. hub       -- the reports catalogue, a page rather than a menu
 */
import type { User } from '../services/db';
import { LEGACY_EXTERNAL_REGISTRATION_ENABLED } from '../constants/externalRegistration';
import { getCapabilities, isOtherEmployeeOnly, type Capability } from './userRoles';

export type NavSection = 'top' | 'operations' | 'management';

export interface Destination {
    /** Stable id. Favourites and analytics key off this, not the path. */
    id: string;
    labelAr: string;
    labelEn: string;
    path: string;
    capability: Capability;
    /**
     * Extra paths that should light this destination up. Patterns use
     * `:param` segments; matching is most-specific-wins, so `/employees`
     * and `/employees/:id` can both resolve without an exact-equality hack.
     */
    matches?: string[];
    /** Arabic and English aliases people actually type into search. */
    aliases?: string[];
}

export interface SidebarEntry extends Destination {
    section: NavSection;
    /** Present when this entry opens a tabbed workspace. */
    workspace?: string;
    badge?: BadgeKey;
    /**
     * A standalone entry for roles that do not get the named workspace.
     * The accountant has no production workspace but still needs External
     * Work; the admin gets it as a tab, so the duplicate is suppressed.
     */
    fallbackFor?: string;
    fallbackCapability?: Capability;
}

export interface WorkspaceTab extends Destination {
    badge?: BadgeKey;
}

export type BadgeKey = 'unregisteredCases' | 'myOpenTasks' | 'pendingDesignQc' | 'productionCases' | 'externalCases' | 'shippingCases' | 'doctorChat';

/* ------------------------------------------------------------------ *
 * Workspaces -- layer 2
 * ------------------------------------------------------------------ */

export const WORKSPACES: Record<string, WorkspaceTab[]> = {
    production: [
        {
            id: 'production.board', labelAr: 'لوحة الإنتاج', labelEn: 'Production Board',
            path: '/production/board', capability: 'view_production',
            badge: 'productionCases', aliases: ['المراحل', 'الورشة', 'floor', 'stages', 'board'],
        },
        {
            id: 'production.myTasks', labelAr: 'مهامي', labelEn: 'My Tasks',
            path: '/production/my-tasks', capability: 'view_my_tasks',
            badge: 'myOpenTasks', aliases: ['شغلي', 'الطابور', 'queue', 'tasks'],
        },
        {id:'production.designQc',labelAr:'التصميم',labelEn:'Design Files & QC',path:'/design-qc',capability:'view_design_qc',badge:'pendingDesignQc',aliases:['ملفات التصميم وQC','مراجعة التصميم','design qc','نسخ التصميم']},
        {
            id: 'production.external', labelAr: 'الشغل الخارجي', labelEn: 'External Work',
            path: '/production/external', capability: 'view_external_work',
            badge: 'externalCases', aliases: ['معمل خارجي', 'outsourced', 'external lab'],
        },
        {
            id: 'production.shipments', labelAr: 'الشحن والتسليم', labelEn: 'Shipments',
            path: '/production/shipments', capability: 'view_shipments',
            badge: 'shippingCases', aliases: ['الشحن', 'التسليم', 'الطرود', 'shipments', 'delivery', 'couriers'],
        },
        {
            id: 'production.scanVisits', labelAr: 'زيارات السكان', labelEn: 'Scan Visits',
            path: '/production/scan-visits', capability: 'view_scan_visits',
            aliases: ['السكان', 'السكانر', 'scan', 'scanner'],
        },
        {
            id: 'production.inventory', labelAr: 'المخزن', labelEn: 'Inventory & Materials',
            path: '/inventory', capability: 'view_inventory',
            aliases: ['المخزن والخامات', 'الخامات', 'الديسكات', 'inventory', 'materials', 'stock'],
        },
        {
            id: 'production.machines', labelAr: 'الأجهزة', labelEn: 'Machines & Downtime',
            path: '/production/machines', capability: 'view_production',
            aliases: ['الأجهزة', 'الماكينات', 'الأعطال', 'الصيانة', 'machines', 'downtime'],
        },
        {
            id: 'production.reports', labelAr: 'تقارير الإنتاج', labelEn: 'Production Reports',
            path: '/designer-stats', capability: 'view_production_reports',
            aliases: ['تقارير الإنتاج', 'الطاقة والاختناقات', 'إنتاجية المعمل', 'production reports'],
        },
    ],
    // Finance used to be one page with an internal tab bar (Overview) that
    // multiplexed six unrelated screens behind a single route. Each screen
    // is now its own tab -- the URL is the selected state, so back, refresh
    // and bookmarks all work, and a role missing a capability never sees a
    // tab it cannot open.
    finance: [
        {
            id: 'finance.expenses', labelAr: 'المصروفات', labelEn: 'Expenses',
            path: '/finance/expenses', capability: 'view_finance',
            matches: ['/finance', '/finance/transactions'],
            aliases: ['المصروفات', 'المعاملات اليومية', 'expenses'],
        },
        {
            id: 'finance.doctors', labelAr: 'تحصيل الأطباء', labelEn: 'Doctor Collections',
            path: '/finance/doctors', capability: 'view_finance',
            matches: ['/finance/ledgers'],
            aliases: ['حسابات الأطباء', 'التحصيل', 'collections'],
        },
        {
            id: 'finance.suppliers', labelAr: 'سداد الموردين', labelEn: 'Supplier Payments',
            path: '/finance/suppliers', capability: 'view_payable_ledgers',
            aliases: ['حسابات الموردين', 'السداد', 'suppliers', 'payments'],
        },
        {
            id: 'finance.designers', labelAr: 'سداد المصممين', labelEn: 'Designer Payments',
            path: '/finance/designers', capability: 'view_payable_ledgers',
            aliases: ['حسابات المصممين', 'المصممين', 'designers'],
        },
        {
            id: 'finance.adjustments', labelAr: 'القيود والتسويات', labelEn: 'Adjustments',
            path: '/finance/adjustments', capability: 'view_payable_ledgers',
            aliases: ['القيود', 'التسويات', 'adjustments'],
        },
        {
            id: 'finance.revenue', labelAr: 'الإيرادات', labelEn: 'Revenue',
            path: '/finance/revenue', capability: 'view_finance',
            aliases: ['الايرادات', 'revenue'],
        },
        ...(LEGACY_EXTERNAL_REGISTRATION_ENABLED ? [{
            id: 'finance.caseRegistration', labelAr: 'الحالات غير المسجلة', labelEn: 'Unregistered Cases',
            path: '/case-registration', capability: 'view_finance',
            badge: 'unregisteredCases',
            aliases: ['تسجيل الحالات', 'غير مسجلة', 'unregistered', 'case registration'],
        } satisfies WorkspaceTab] : []),
    ],
    review: [
        {
            id: 'finance.cashboxes', labelAr: 'الخزينة', labelEn: 'Cash Boxes',
            path: '/finance/cashboxes', capability: 'view_cashboxes',
            aliases: ['الخزائن', 'الصناديق', 'cashbox', 'treasury'],
        },
        {
            id: 'finance.labClaims', labelAr: 'مطالبات المعامل', labelEn: 'Lab Claims',
            path: '/lab-claims', capability: 'manage_lab_claims',
            aliases: ['فواتير المعامل', 'مراجعة مطالبات الموردين', 'lab claims'],
        },
        {
            id: 'finance.review', labelAr: 'المراجعة ولقطة الأرصدة', labelEn: 'Review & Snapshot',
            path: '/financial-review', capability: 'view_finance',
            matches: ['/balance-snapshot'],
            aliases: ['المراجعة المالية', 'لقطة الأرصدة', 'الأرصدة', 'reconciliation', 'snapshot'],
        },
    ],
    // The client-side counterpart to Finance: everything about a doctor's
    // account rather than the lab's own money. Split out on its own so
    // neither workspace's tab bar has to carry ten destinations at once.
    accounts: [
        {
            id: 'finance.accounts', labelAr: 'كشف الحساب', labelEn: 'Accounts',
            path: '/accounts', capability: 'view_accounts',
            aliases: ['الحسابات', 'كشوف', 'statement', 'ledger'],
        },
        {
            id: 'finance.statements', labelAr: 'الفواتير', labelEn: 'Invoices',
            path: '/statements', capability: 'view_client_accounts',
            aliases: ['فاتورة', 'invoice', 'billing'],
        },
        {
            id: 'finance.aging', labelAr: 'أعمار الديون', labelEn: 'Collections',
            path: '/aging-report', capability: 'view_client_accounts',
            aliases: ['التحصيل', 'المتأخرات', 'aging', 'debt', 'collections'],
        },
    ],
    // The address book used to be three sidebar rows -- Doctors, Staff and
    // Suppliers -- for three lists nobody opens in the same minute. As tabs
    // they cost one row, and every role still gets a usable bar: the rep sees
    // Doctors and Staff, the accountant Staff and Suppliers.
    //
    // The tab ids are the old sidebar ids on purpose. Favourites are stored
    // by id in localStorage, so renaming them would silently unpin whatever
    // people already pinned.
    directory: [
        {
            id: 'doctors', labelAr: 'الأطباء', labelEn: 'Doctors',
            path: '/doctors', capability: 'view_doctors',
            aliases: ['العملاء', 'doctors', 'clients'],
        },
        {
            id: 'directory.doctorChat', labelAr: 'محادثات الأطباء', labelEn: 'Doctor chat',
            path: '/directory/doctor-chat', capability: 'view_doctor_chat', badge: 'doctorChat',
        },
        {
            id: 'directory.doctorChatLog', labelAr: 'سجل نهاية اليوم', labelEn: 'End-of-day log',
            path: '/directory/doctor-chat-log', capability: 'view_doctor_chat_log',
        },
        {
            id: 'doctors.retention', labelAr: 'المتابعة والتنشيط', labelEn: 'Retention',
            path: '/doctors/retention', capability: 'view_doctor_retention',
            aliases: ['الاستبقاء', 'تنشيط الأطباء', 'retention', 'reactivation'],
        },
    ],
    // Services, Users, Routes and the calendar were four more permanent rows
    // in a section nobody opens weekly. As tabs they cost the admin one row
    // instead of five, and a role with only Settings simply gets no tab bar.
    // Settings stays first: it is the tab every role with this area can open,
    // so the entry always resolves to a page the user is allowed to see.
    system: [
        {
            id: 'system.settings', labelAr: 'الإعدادات', labelEn: 'Settings',
            path: '/settings', capability: 'view_settings',
            aliases: ['عام', 'نسخة احتياطية', 'settings', 'backup'],
        },
        {
            id: 'system.services', labelAr: 'الخدمات والأسعار', labelEn: 'Services & Pricing',
            path: '/services', capability: 'manage_services',
            aliases: ['الأسعار', 'قائمة الخدمات', 'services', 'pricing'],
        },
        {
            id: 'system.users', labelAr: 'المستخدمين', labelEn: 'Users',
            path: '/users', capability: 'manage_users',
            aliases: ['الصلاحيات', 'المستخدمون', 'users', 'permissions'],
        },
        {
            id: 'system.productionRoutes', labelAr: 'خرائط الإنتاج', labelEn: 'Production Routes',
            path: '/production/routes', capability: 'manage_production_routes',
            aliases: ['المسارات', 'خطوات التصنيع', 'routes', 'workflow'],
        },
        {
            id: 'system.workCalendar', labelAr: 'مواعيد العمل', labelEn: 'Work Calendar',
            path: '/settings/work-calendar', capability: 'manage_production_routes',
            aliases: ['التقويم', 'أيام العمل', 'الإجازات', 'calendar', 'shifts'],
        },
        {
            id: 'system.announcements', labelAr: 'الإعلانات', labelEn: 'Announcements',
            path: '/announcements', capability: 'manage_announcements',
            aliases: ['إعلانات', 'عروض', 'إشعارات', 'announcements', 'promo'],
        },
        {
            id: 'employees', labelAr: 'الموظفين', labelEn: 'Staff',
            path: '/employees', capability: 'view_staff',
            matches: ['/employees/:id', '/staff'],
            aliases: ['الفريق', 'شؤون العاملين', 'staff', 'employees', 'team'],
        },
        {
            id: 'suppliers', labelAr: 'الموردين', labelEn: 'Suppliers',
            path: '/suppliers', capability: 'view_suppliers',
            aliases: ['الموردون', 'المعامل', 'suppliers', 'vendors'],
        },
        {
            id: 'finance.capital', labelAr: 'رأس المال والأصول', labelEn: 'Capital & Assets',
            path: '/finance/capital', capability: 'view_capital',
            aliases: ['رأس المال', 'الأصول', 'capital', 'assets'],
        },
    ],
};

/* ------------------------------------------------------------------ *
 * Reports hub -- layer 3
 *
 * Seven reports used to sit in the sidebar as peers of Orders. They are
 * analytical, opened occasionally, and grow without limit, so they live
 * in a catalogue page instead.
 * ------------------------------------------------------------------ */

export interface ReportCategory {
    id: string;
    labelAr: string;
    labelEn: string;
    reports: Destination[];
}

export const REPORT_CATEGORIES: ReportCategory[] = [
    {
        id: 'financial', labelAr: 'مالي', labelEn: 'Financial',
        reports: [
            {
                id: 'report.profitability', labelAr: 'الربحية وتصنيف العملاء', labelEn: 'Profitability & Segmentation',
                path: '/reports/profitability', capability: 'view_reports',
                aliases: ['ربحية', 'شرائح العملاء', 'profit', 'margin', 'segmentation'],
            },
            {
                id: 'report.costing', labelAr: 'التكلفة الفعلية والإنتاجية', labelEn: 'Production Costing',
                path: '/reports/production-costing', capability: 'view_reports',
                aliases: ['تكلفة الكراون', 'الأوفرهيد', 'تكلفة الجودة', 'costing', 'overhead', 'cogs'],
            },
            {
                id: 'report.cashflow', labelAr: 'التدفق النقدي', labelEn: 'Cash Flow',
                path: '/reports/cashflow', capability: 'view_reports',
                aliases: ['السيولة', 'الكاش', 'cashflow', 'liquidity'],
            },
        ],
    },
    {
        id: 'operational', labelAr: 'تشغيلي وأداء', labelEn: 'Operations & Performance',
        reports: [
            {
                id: 'report.issues', labelAr: 'تقرير المشكلات', labelEn: 'Issues Report',
                path: '/issues-report', capability: 'view_reports',
                matches: ['/quality'],
                aliases: ['الجودة', 'المشاكل', 'الأخطاء', 'issues', 'quality', 'defects'],
            },
            {
                id: 'report.shadow', labelAr: 'تقرير الظل', labelEn: 'Shadow Report',
                path: '/production/shadow', capability: 'view_production',
                aliases: ['الظل', 'مقارنة الإنتاج', 'shadow'],
            },
            {
                id: 'report.designerStats', labelAr: 'إنتاجية الفريق', labelEn: 'Team Productivity',
                path: '/designer-stats', capability: 'view_production_reports',
                aliases: ['المصممين', 'الإنتاجية', 'productivity', 'designers'],
            },
        ],
    },
    {
        id: 'growth', labelAr: 'نمو ومتقدم', labelEn: 'Growth & Advanced',
        reports: [
            {
                id: 'report.marketing', labelAr: 'تحليلات التسويق', labelEn: 'Marketing Analytics',
                path: '/marketing-analytics', capability: 'view_reports',
                aliases: ['التسويق', 'الحملات', 'marketing', 'campaigns'],
            },
            {
                id: 'report.ai', labelAr: 'التحليلات الذكية', labelEn: 'AI Analytics',
                path: '/ai-analytics', capability: 'view_reports',
                aliases: ['الذكاء الاصطناعي', 'ai', 'insights'],
            },
        ],
    },
];

/* ------------------------------------------------------------------ *
 * Sidebar -- layer 1
 * ------------------------------------------------------------------ */

export const SIDEBAR: SidebarEntry[] = [
    {id:'designQc.standalone',labelAr:'ملفات التصميم وQC',labelEn:'Design Files & QC',path:'/design-qc',capability:'view_design_qc',badge:'pendingDesignQc',section:'operations',fallbackFor:'production',aliases:['مراجعة التصميم','design qc','نسخ التصميم']},
    {id:'scanVisits.standalone',labelAr:'زيارات السكان',labelEn:'Scan Visits',path:'/production/scan-visits',capability:'view_scan_visits',section:'operations',fallbackFor:'production',fallbackCapability:'record_own_scan_visit',aliases:['السكانر','scan visits']},
    {
        id: 'dashboard', labelAr: 'لوحة التحكم', labelEn: 'Dashboard',
        path: '/dashboard', capability: 'view_dashboard', section: 'top',
        aliases: ['الرئيسية', 'الملخص', 'home', 'overview'],
    },
    {
        id: 'orders', labelAr: 'الأوردرات', labelEn: 'Orders',
        path: '/orders', capability: 'view_orders', section: 'top',
        aliases: ['الطلبات', 'الحالات', 'orders', 'cases'],
    },
    {
        id: 'production', labelAr: 'الإنتاج', labelEn: 'Production',
        path: '/production/board', capability: 'view_production_workspace', section: 'operations',
        workspace: 'production', badge: 'productionCases',
        aliases: ['المعمل', 'الورشة', 'المراحل', 'production', 'floor'],
    },
    {
        id: 'finance', labelAr: 'المالية', labelEn: 'Finance',
        path: '/finance/expenses', capability: 'view_finance', section: 'operations',
        workspace: 'finance', badge: 'unregisteredCases',
        aliases: ['الخزنة', 'المصروفات', 'finance', 'accounting'],
    },
    {
        id: 'review', labelAr: 'المراجعة', labelEn: 'Review',
        path: '/financial-review', capability: 'view_finance', section: 'operations',
        workspace: 'review',
        aliases: ['الخزينة', 'مطالبات المعامل', 'المراجعة المالية', 'لقطة الأرصدة', 'review', 'cashbox', 'claims'],
    },
    {
        // The client-side counterpart to Finance. Every internal role that
        // can read its own ledger gets this entry on 'view_accounts' alone;
        // the accountant/coordinator/admin additionally see Invoices and
        // Collections as extra tabs (view_client_accounts), and the admin
        // sees Retention on top of that -- WorkspaceTabs hides the bar
        // entirely for a role that only ever gets the one tab.
        id: 'accounts', labelAr: 'الحسابات', labelEn: 'Accounts',
        path: '/accounts', capability: 'view_accounts', section: 'operations',
        workspace: 'accounts',
        aliases: ['كشف الحساب', 'الفواتير', 'أعمار الديون', 'حسابي', 'كشوف', 'statement', 'ledger'],
    },
    {
        id: 'inventory', labelAr: 'المخزن والخامات', labelEn: 'Inventory',
        path: '/inventory', capability: 'view_inventory', section: 'operations',
        fallbackFor: 'production',
        aliases: ['المخزن', 'الخامات', 'inventory', 'stock'],
    },
    {
        id: 'shipments', labelAr: 'الشحن والتسليم', labelEn: 'Shipments',
        path: '/production/shipments', capability: 'view_shipments', section: 'operations',
        fallbackFor: 'production', badge: 'shippingCases',
        aliases: ['الشحن', 'التسليم', 'الطرود', 'shipments'],
    },
    {
        id: 'externalWork', labelAr: 'الشغل الخارجي', labelEn: 'External Work',
        path: '/production/external', capability: 'view_external_work', section: 'operations',
        fallbackFor: 'production', badge: 'externalCases',
        aliases: ['معمل خارجي', 'outsourced'],
    },
    {
        // One area, not three peers. `view_directory` is the union of the
        // three tab capabilities, so the entry appears for anyone who can
        // open any of the lists and the resolver links it to the first one
        // they may actually open.
        id: 'directory', labelAr: 'الأطباء', labelEn: 'Doctors',
        path: '/doctors', capability: 'view_directory', section: 'management', badge: 'doctorChat',
        workspace: 'directory',
        aliases: ['الأطباء', 'العملاء', 'المتابعة والتنشيط', 'doctors', 'clients', 'retention'],
    },
    {
        id: 'reports', labelAr: 'التقارير', labelEn: 'Reports',
        path: '/analytics', capability: 'view_reports', section: 'management',
        aliases: ['التحليلات', 'الإحصائيات', 'reports', 'analytics'],
    },
    {
        id: 'system', labelAr: 'النظام', labelEn: 'System',
        path: '/settings', capability: 'view_settings', section: 'management',
        workspace: 'system',
        aliases: ['الضبط', 'الإعدادات', 'الإدارة', 'system', 'admin'],
    },
];

export const DOCTOR_PORTAL: SidebarEntry[] = [
    {
        id: 'doctor.orders', labelAr: 'أوردراتي', labelEn: 'My Orders',
        path: '/doctor/my-orders', capability: 'doctor_portal', section: 'top',
        aliases: ['طلباتي', 'my orders'],
    },
    {
        id: 'doctor.newRequest', labelAr: 'طلب جديد', labelEn: 'New Request',
        path: '/doctor/new-request', capability: 'doctor_portal', section: 'top',
        aliases: ['حالة جديدة', 'new request'],
    },
    {
        id: 'doctor.account', labelAr: 'حسابي', labelEn: 'My Account',
        path: '/doctor/account', capability: 'doctor_portal', section: 'top',
        aliases: ['رصيدي', 'my account'],
    },
];

export const SECTION_LABELS: Record<NavSection, string | null> = {
    top: null,
    operations: 'التشغيل',
    // Directory, Reports and System are one entry each. Three headings over
    // three single rows is more chrome than content, so they share one --
    // they are all the back-office half of the app, opened occasionally,
    // against the daily work above.
    management: 'الإدارة',
};

export const SECTION_ORDER: NavSection[] = ['top', 'operations', 'management'];

/* ------------------------------------------------------------------ *
 * Matching
 * ------------------------------------------------------------------ */

/** `/employees/:id` against `/employees/42`. Segment counts must agree. */
function patternMatches(pattern: string, pathname: string): boolean {
    const patternParts = pattern.split('/').filter(Boolean);
    const pathParts = pathname.split('/').filter(Boolean);
    if (patternParts.length !== pathParts.length) return false;
    return patternParts.every((part, index) => part.startsWith(':') || part === pathParts[index]);
}

/** How specific a match is, so `/doctors/retention` beats `/doctors`. */
function matchScore(destination: Destination, pathname: string): number {
    const candidates = [destination.path, ...(destination.matches || [])];
    let best = -1;
    for (const candidate of candidates) {
        if (!patternMatches(candidate, pathname)) continue;
        const segments = candidate.split('/').filter(Boolean);
        // A literal segment is worth more than a `:param` one.
        const score = segments.reduce((total, part) => total + (part.startsWith(':') ? 1 : 2), 0);
        if (score > best) best = score;
    }
    return best;
}

function bestMatch<T extends Destination>(items: T[], pathname: string): T | null {
    let winner: T | null = null;
    let winningScore = -1;
    for (const item of items) {
        const score = matchScore(item, pathname);
        if (score > winningScore) {
            winningScore = score;
            winner = item;
        }
    }
    return winningScore >= 0 ? winner : null;
}

/** The sidebar entry that should read as active for a pathname. */
export function activeSidebarEntry(pathname: string): SidebarEntry | null {
    // A workspace tab activates its parent entry, so tabs are folded in.
    const withWorkspaceTabs = SIDEBAR.flatMap<SidebarEntry>(entry => {
        if (!entry.workspace) return [entry];
        const tabs = WORKSPACES[entry.workspace] || [];
        return [
            entry,
            ...tabs.map(tab => ({ ...entry, path: tab.path, matches: tab.matches })),
        ];
    });
    const match = bestMatch([...withWorkspaceTabs, ...DOCTOR_PORTAL], pathname);
    if (match) {
        return SIDEBAR.find(entry => entry.id === match.id)
            || DOCTOR_PORTAL.find(entry => entry.id === match.id)
            || null;
    }

    // Reports keep their own routes; they light up the Reports hub entry.
    const report = bestMatch(REPORT_CATEGORIES.flatMap(category => category.reports), pathname);
    if (report) return SIDEBAR.find(entry => entry.id === 'reports') || null;

    return null;
}

/** The workspace id and its active tab for a pathname, if any. */
export function activeWorkspace(pathname: string): { workspace: string; tab: WorkspaceTab } | null {
    for (const [workspace, tabs] of Object.entries(WORKSPACES)) {
        const tab = bestMatch(tabs, pathname);
        if (tab) return { workspace, tab };
    }
    return null;
}

export function isReportRoute(pathname: string): boolean {
    return Boolean(bestMatch(REPORT_CATEGORIES.flatMap(category => category.reports), pathname));
}

export function findDestination(id: string): Destination | null {
    return (
        SIDEBAR.find(entry => entry.id === id) ||
        DOCTOR_PORTAL.find(entry => entry.id === id) ||
        Object.values(WORKSPACES).flat().find(tab => tab.id === id) ||
        REPORT_CATEGORIES.flatMap(category => category.reports).find(report => report.id === id) ||
        null
    );
}

/**
 * The sidebar a given user actually sees, with each entry's link resolved.
 *
 * Two rules that the component must not re-derive:
 *   - A workspace entry is visible when ANY of its tabs is, and it links to
 *     the first tab that user can open. A designer's Production entry goes
 *     to My Tasks, because the board is a supervisory view they cannot open.
 *   - A `fallbackFor` entry is suppressed when its parent workspace is
 *     visible, so the admin does not get Accounts twice.
 */
export function visibleSidebarEntries(caps: Set<Capability>): SidebarEntry[] {
    if (caps.has('doctor_portal')) {
        return DOCTOR_PORTAL.filter(entry => caps.has(entry.capability));
    }

    const reachableTabs = (workspace: string) =>
        (WORKSPACES[workspace] || []).filter(tab => caps.has(tab.capability));

    // A workspace opens on its OWN capability, not on any tab's. The lab can
    // read /accounts, which is a Finance tab, but that must not hand the lab
    // a Finance area -- it gets the standalone Accounts entry instead.
    const openWorkspaces = new Set<string>();
    for (const entry of SIDEBAR) {
        if (entry.workspace && caps.has(entry.capability)) openWorkspaces.add(entry.workspace);
    }

    return SIDEBAR.flatMap<SidebarEntry>(entry => {
        if (entry.fallbackFor) {
            if (openWorkspaces.has(entry.fallbackFor)) return [];
            return caps.has(entry.capability) && (!entry.fallbackCapability || caps.has(entry.fallbackCapability)) ? [entry] : [];
        }

        if (entry.workspace) {
            if (!caps.has(entry.capability)) return [];
            const tabs = reachableTabs(entry.workspace);
            // Link to the first tab the user can actually open: a designer's
            // Production entry goes to My Tasks, not the supervisory board.
            return [{ ...entry, path: tabs[0]?.path || entry.path }];
        }

        return caps.has(entry.capability) ? [entry] : [];
    });
}

/** The whole catalogue, for validating favourites and for the tests. */
export function allDestinations(): Destination[] {
    return [
        ...SIDEBAR,
        ...DOCTOR_PORTAL,
        ...Object.values(WORKSPACES).flat(),
        ...REPORT_CATEGORIES.flatMap(category => category.reports),
    ];
}

/**
 * Everything a given user may actually open, each with a path they may
 * actually open it at.
 *
 * `allDestinations` is a catalogue: a workspace entry's `path` there is
 * only a default. Search navigated straight to those raw paths, so an
 * accountant searching الدليل was sent to /doctors and a designer
 * searching الإنتاج to the supervisory board -- both routes that refuse
 * them. Resolved entries carry the same rule the sidebar uses.
 *
 * De-duplicated by path: the lab reaches كشف الحساب both as its own
 * sidebar entry and as a Finance tab, and one search result is enough.
 */
export function reachableDestinations(caps: Set<Capability>): Destination[] {
    const candidates: Destination[] = [
        ...visibleSidebarEntries(caps),
        ...Object.values(WORKSPACES).flat().filter(tab => caps.has(tab.capability)),
        ...REPORT_CATEGORIES.flatMap(category => category.reports)
            .filter(report => caps.has(report.capability)),
    ];

    const seen = new Set<string>();
    return candidates.filter(destination => {
        if (seen.has(destination.path)) return false;
        seen.add(destination.path);
        return true;
    });
}

/* ------------------------------------------------------------------ *
 * Landing routes
 *
 * Login used to send everyone except doctors to /dashboard. The
 * technician has no access to /dashboard, so a technician logging in
 * landed on "غير مصرح لك بدخول هذه الصفحة". A landing route is picked
 * from what the user actually does, and it is FIXED: badges say where
 * the urgency is, the ground does not move under the user.
 * ------------------------------------------------------------------ */


export function getLandingRoute(user: User | null | undefined): string {
    if (!user) return '/login';
    if (isOtherEmployeeOnly(user)) return `/employees/${user.id}`;

    const caps = getCapabilities(user);
    if (caps.has('doctor_portal')) return '/doctor/my-orders';

    switch (user.role) {
        // The floor is the technician's whole job, and the board is where
        // the production manager reads the state of it.
        case 'technician':
        case 'production_manager':
        case 'coordinator':
            return '/production/board';
        // 'lab' is an external supplier. It has no floor to land on, and its
        // orders view is the only screen scoped to it.
        case 'lab':
            return '/orders';
        case 'accountant':
            return '/finance/expenses';
        case 'designer':
            return '/dashboard';
        default:
            return caps.has('view_dashboard') ? '/dashboard' : '/orders';
    }
}

/* ------------------------------------------------------------------ *
 * Quick actions -- verbs, never destinations
 * ------------------------------------------------------------------ */

export interface QuickAction {
    id: string;
    labelAr: string;
    labelEn: string;
    /** Where the action starts. The page opens its own form from here. */
    path: string;
    capability: Capability;
    groupAr: string;
}

export const QUICK_ACTIONS: QuickAction[] = [
    {
        // Orders.tsx reads ?modal=new and opens the form on mount. A
        // parameter invented for this menu would look like it worked and
        // quietly drop the user on a page with nothing open.
        id: 'action.newOrder', labelAr: 'أوردر جديد', labelEn: 'New Order',
        path: '/orders?modal=new', capability: 'view_orders', groupAr: 'الأوردرات',
    },
    {
        id: 'action.doctorRequest', labelAr: 'طلب جديد', labelEn: 'New Request',
        path: '/doctor/new-request', capability: 'doctor_portal', groupAr: 'الأوردرات',
    },
    {
        // Finance has no deep link that opens a payment form, so this stops
        // at the tab rather than promising a form it cannot open. Ledgers
        // is the payments/collections tab, closer to the verb than the
        // Expenses & Revenue tab that /finance used to redirect to.
        id: 'action.recordPayment', labelAr: 'تسجيل دفعة', labelEn: 'Record Payment',
        path: '/finance/doctors', capability: 'view_finance', groupAr: 'المالية',
    },
    ...(LEGACY_EXTERNAL_REGISTRATION_ENABLED ? [{
        id: 'action.registerCase', labelAr: 'تسجيل حالة', labelEn: 'Register Case',
        path: '/case-registration', capability: 'view_finance', groupAr: 'المالية',
    } satisfies QuickAction] : []),
    {
        id: 'action.startTask', labelAr: 'ابدأ مهمة', labelEn: 'Start a Task',
        path: '/production/my-tasks', capability: 'work_production_tasks', groupAr: 'الإنتاج',
    },
];

/* ------------------------------------------------------------------ *
 * Default favourites
 *
 * A pin list that starts empty never gets used, so each role is seeded
 * with the destinations that role opens every day. The user overwrites
 * these the first time they pin something.
 * ------------------------------------------------------------------ */

export const DEFAULT_FAVOURITES: Record<string, string[]> = {
    admin: ['orders', 'production', 'finance'],
    // The external lab has its own orders and its own statement. The board
    // stopped being reachable for it in 20260905050000.
    lab: ['orders', 'finance.accounts'],
    technician: ['production.myTasks', 'production.board'],
    production_manager: ['production.board', 'production.myTasks', 'orders'],
    accountant: [...(LEGACY_EXTERNAL_REGISTRATION_ENABLED ? ['finance.caseRegistration'] : []), 'finance.aging', 'finance.accounts'],
    // The coordinator's two jobs, in the order the day tends to demand them.
    coordinator: [...(LEGACY_EXTERNAL_REGISTRATION_ENABLED ? ['finance.caseRegistration'] : []), 'orders', 'doctors'],
    representative: ['orders', 'doctors'],
    designer: ['dashboard'],
    doctor: [],
};

export const MAX_FAVOURITES = 4;
