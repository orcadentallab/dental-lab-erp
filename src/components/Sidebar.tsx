/**
 * The sidebar.
 *
 * It used to be the application's route inventory: every page became a
 * permanent menu item, grouped into collapsing accordions, and an admin
 * faced 28 peer destinations behind two clicks each. It now renders one
 * flat list from the navigation registry -- reports live in a hub, and
 * workspace pages live in tabs, so what is left is the set of business
 * areas rather than the set of routes.
 *
 * Section headings are headings, not buttons. With a list this short,
 * collapsing costs a click and buys nothing.
 */
import { Link, useLocation } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import {
    LayoutDashboard, ShoppingBag, Users, DollarSign, LogOut, X, Factory,
    FileText, Settings as SettingsIcon, BarChart3, Layers,
    Truck, Star, History, PanelRightClose, PanelRightOpen, ClipboardCheck,
} from 'lucide-react';
import { useState, useEffect, useRef } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import clsx from 'clsx';
import { getUserRoleDisplay, getCapabilities } from '../lib/userRoles';
import {
    SECTION_ORDER, SECTION_LABELS, visibleSidebarEntries,
    activeSidebarEntry, WORKSPACES, type SidebarEntry,
} from '../lib/navigation';
import { useNavBadges, type BadgeCounts } from '../hooks/useNavBadges';
import { useFavourites, useRecents } from '../hooks/useFavourites';
import type { LucideIcon } from 'lucide-react';

/** Icons live here rather than in the registry so it stays render-free. */
const ICONS: Record<string, LucideIcon> = {
    dashboard: LayoutDashboard,
    orders: ShoppingBag,
    production: Factory,
    finance: DollarSign,
    review: ClipboardCheck,
    accounts: FileText,
    externalWork: Truck,
    directory: Users,
    reports: BarChart3,
    system: SettingsIcon,
    'doctor.orders': ShoppingBag,
    'doctor.newRequest': ShoppingBag,
    'doctor.account': DollarSign,
};

const COLLAPSE_KEY = 'nav:sidebarCollapsed';

interface SidebarProps {
    mobileOpen?: boolean;
    onMobileClose?: () => void;
}

export default function Sidebar({ mobileOpen, onMobileClose }: SidebarProps = {}) {
    const { user, logout } = useAuth();
    const location = useLocation();
    const [internalOpen, setInternalOpen] = useState(false);
    const isOpen = mobileOpen !== undefined ? mobileOpen : internalOpen;
    const setIsOpen = (next: boolean) => {
        if (mobileOpen !== undefined) {
            if (!next) onMobileClose?.();
        } else {
            setInternalOpen(next);
        }
    };
    const [isCollapsed, setIsCollapsed] = useState(
        () => localStorage.getItem(COLLAPSE_KEY) === '1'
    );
    const menuButtonRef = useRef<HTMLButtonElement>(null);

    const caps = getCapabilities(user);
    const badges = useNavBadges(caps, user?.id);
    const { favourites, toggle, isPinned } = useFavourites(user?.id, user?.role, caps);
    const recents = useRecents(user?.id, location.pathname, caps, favourites.map(f => f.id));

    // Which entries appear, and where each one links, is the registry's
    // decision -- see visibleSidebarEntries for the workspace and fallback
    // rules this component deliberately does not re-derive.
    const entries: SidebarEntry[] = visibleSidebarEntries(caps);

    const active = activeSidebarEntry(location.pathname);

    // Close the mobile drawer whenever the route changes, including on
    // browser back. Derived during render rather than in an effect so the
    // drawer never paints once over the new page.
    const [lastPath, setLastPath] = useState(location.pathname);
    if (lastPath !== location.pathname) {
        setLastPath(location.pathname);
        if (isOpen) setIsOpen(false);
    }

    useEffect(() => {
        if (!isOpen) return;
        const mainContent = document.getElementById('dashboard-main');
        const previousOverflow = mainContent?.style.overflow;
        if (mainContent) mainContent.style.overflow = 'hidden';

        const handleKeyDown = (event: KeyboardEvent) => {
            if (event.key === 'Escape') {
                setIsOpen(false);
                menuButtonRef.current?.focus();
            }
        };
        window.addEventListener('keydown', handleKeyDown);
        return () => {
            window.removeEventListener('keydown', handleKeyDown);
            if (mainContent) mainContent.style.overflow = previousOverflow || '';
        };
    }, [isOpen]);

    const toggleCollapsed = () => {
        setIsCollapsed(previous => {
            localStorage.setItem(COLLAPSE_KEY, previous ? '0' : '1');
            return !previous;
        });
    };

    // A user with a single destination gets no sidebar at all -- the "other"
    // employee, today. A one-item menu is noise around the only page.
    if (entries.length <= 1) return null;

    const sections = SECTION_ORDER
        .map(section => ({
            section,
            label: SECTION_LABELS[section],
            items: entries.filter(entry => entry.section === section),
        }))
        .filter(group => group.items.length > 0);

    return (
        <>
            <AnimatePresence>
                {isOpen && (
                    <motion.div
                        initial={{ opacity: 0 }}
                        animate={{ opacity: 1 }}
                        exit={{ opacity: 0 }}
                        className="fixed inset-0 z-40 bg-[#1f2e3c]/50 backdrop-blur-sm lg:hidden print:hidden"
                        onClick={() => setIsOpen(false)}
                        aria-hidden="true"
                    />
                )}
            </AnimatePresence>

            <aside
                id="dashboard-sidebar"
                aria-label="القائمة الرئيسية"
                className={clsx(
                    'fixed inset-y-0 right-0 w-[min(272px,calc(100vw-3rem))] transform overflow-hidden border-l border-[#2d3d41] bg-[#1f2e3c] text-white shadow-2xl transition-all duration-300 ease-in-out lg:static lg:h-screen lg:overflow-hidden lg:translate-x-0 lg:shadow-none print:hidden',
                    isCollapsed ? 'lg:w-[76px]' : 'lg:w-[256px]',
                    isOpen ? 'z-[60] translate-x-0' : 'z-40 translate-x-full'
                )}
            >
                <div className="flex h-full flex-col min-h-0">

                    {/* Header / Logo */}
                    <div className="flex items-center gap-3 border-b border-white/10 px-4 py-4 shrink-0">
                        <div className="flex h-10 w-10 flex-shrink-0 items-center justify-center rounded-xl bg-white p-1 shadow-sm">
                            <img
                                src="/orca-logo.png"
                                alt="ORCA Dental Lab"
                                className="h-full w-full rounded-lg object-cover"
                            />
                        </div>
                        {!isCollapsed && (
                            <div className="min-w-0 flex-1">
                                <h1 className="truncate text-[15px] font-bold leading-tight tracking-wide text-white">ORCA LAB</h1>
                                <p className="text-[11px] font-medium uppercase tracking-wider text-[#78a0a5]">Dental Solutions · ERP</p>
                            </div>
                        )}
                        {isOpen && (
                            <button
                                type="button"
                                onClick={() => setIsOpen(false)}
                                className="grid h-8 w-8 flex-shrink-0 place-items-center rounded-lg text-slate-300 hover:bg-white/10 lg:hidden"
                                aria-label="إغلاق القائمة"
                            >
                                <X size={18} />
                            </button>
                        )}
                        <button
                            type="button"
                            onClick={toggleCollapsed}
                            className="hidden h-8 w-8 flex-shrink-0 place-items-center rounded-lg text-slate-300 transition-colors hover:bg-white/10 hover:text-white lg:grid"
                            aria-label={isCollapsed ? 'توسيع القائمة' : 'طي القائمة'}
                        >
                            {isCollapsed ? <PanelRightOpen size={16} /> : <PanelRightClose size={16} />}
                        </button>
                    </div>

                    {user?.role==='admin'&&!!badges.pendingDesignQc&&<Link to="/design-qc" onClick={()=>setIsOpen(false)} aria-label={`مراجعات تصميم معلقة: ${badges.pendingDesignQc}`} className="mx-3 mt-3 flex min-h-10 shrink-0 items-center justify-between gap-2 rounded-xl border border-amber-400/30 bg-amber-500/15 px-3 py-2 text-xs font-semibold text-amber-200 transition-colors hover:bg-amber-500/25 focus-visible:ring-2 focus-visible:ring-amber-400">{!isCollapsed&&<span>مراجعات تصميم معلّقة</span>}<span className="inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-red-600 px-1.5 text-[11px] font-bold text-white">{badges.pendingDesignQc}</span></Link>}

                    {/* Favourites -- "my work". */}
                    {favourites.length > 0 && !isCollapsed && (
                        <div className="shrink-0 border-b border-white/10 px-4 py-3">
                            <p className="mb-2 flex items-center gap-1.5 text-[11px] font-semibold text-[#78a0a5]">
                                <Star size={12} className="fill-amber-400 text-amber-400" />
                                شغلي
                            </p>
                            <div className="flex flex-wrap gap-1.5">
                                {favourites.map(destination => (
                                    <Link
                                        key={destination.id}
                                        to={destination.path}
                                        onClick={() => setIsOpen(false)}
                                        className="inline-flex items-center gap-1 rounded-lg border border-white/10 bg-white/10 px-2.5 py-1 text-xs font-semibold text-white transition-colors hover:bg-white/15"
                                    >
                                        {destination.labelAr}
                                        <Badge count={badgeFor(destination.id, badges)} small chat={destination.id === 'directory' || destination.id === 'directory.doctorChat'} />
                                    </Link>
                                ))}
                            </div>
                        </div>
                    )}

                    {/* Recents. */}
                    {recents.length > 0 && !isCollapsed && (
                        <div className="shrink-0 border-b border-white/10 px-4 py-2.5">
                            <p className="mb-1.5 flex items-center gap-1.5 text-[11px] font-semibold text-[#78a0a5]">
                                <History size={12} className="text-[#6ba9dc]" />
                                الأخيرة
                            </p>
                            <div className="flex flex-wrap gap-1.5">
                                {recents.map(destination => (
                                    <Link
                                        key={destination.id}
                                        to={destination.path}
                                        onClick={() => setIsOpen(false)}
                                        className="inline-flex items-center rounded-lg px-2 py-1 text-xs font-medium text-slate-300 transition-colors hover:bg-white/10 hover:text-white"
                                    >
                                        {destination.labelAr}
                                    </Link>
                                ))}
                            </div>
                        </div>
                    )}

                    {/* Navigation */}
                    <nav className="sidebar-scroll flex-1 min-h-0 space-y-4 overflow-y-auto p-3">
                        {sections.map((group, index) => (
                            <div key={group.section}>
                                {group.label && !isCollapsed ? (
                                    <h3 className="px-3.5 pb-1 text-[11px] font-bold uppercase tracking-wider text-[#78a0a5]">
                                        {group.label}
                                    </h3>
                                ) : (
                                    index > 0 && <div className="mx-3 mb-2 border-t border-white/10" aria-hidden="true" />
                                )}
                                <div className="space-y-1">
                                    {group.items.map(entry => (
                                        <NavRow
                                            key={entry.id}
                                            entry={entry}
                                            isActive={active?.id === entry.id}
                                            isCollapsed={isCollapsed}
                                            isMuted={entry.id === 'system'}
                                            count={entry.badge ? badges[entry.badge] : undefined}
                                            pinned={isPinned(entry.id)}
                                            onPin={() => toggle(entry.id)}
                                            onNavigate={() => setIsOpen(false)}
                                        />
                                    ))}
                                </div>
                            </div>
                        ))}
                    </nav>

                    {/* Footer (Clean, NO initials avatar circle) */}
                    <div className="shrink-0 border-t border-white/10 bg-[#192632] px-4 py-3.5 pb-[max(0.875rem,env(safe-area-inset-bottom))]">
                        <div className="flex items-center justify-between gap-2">
                            {!isCollapsed && (
                                <div className="min-w-0 flex-1">
                                    <p className="truncate text-[13px] font-bold text-white">{user?.name || user?.username}</p>
                                    <p className="truncate text-[11px] text-[#78a0a5]">{getUserRoleDisplay(user) || 'مستخدم'}</p>
                                </div>
                            )}
                            <button
                                onClick={() => logout()}
                                className={clsx(
                                    'flex items-center justify-center rounded-lg p-1.5 text-slate-300 transition-colors hover:bg-white/10 hover:text-white',
                                    isCollapsed && 'w-full'
                                )}
                                aria-label="تسجيل الخروج"
                                title="تسجيل الخروج"
                            >
                                <LogOut size={16} />
                            </button>
                        </div>
                    </div>
                </div>
            </aside>
        </>
    );
}

/** Favourite chips carry their destination's badge, so the count follows. */
function badgeFor(id: string, badges: BadgeCounts): number | undefined {
    if(id==='production.designQc'||id==='designQc.standalone')return badges.pendingDesignQc;
    if (id === 'finance' || id === 'finance.caseRegistration') return badges.unregisteredCases;
    if (id === 'production') return badges.productionCases;
    if (id === 'shipments') return badges.shippingCases;
    if (id === 'directory' || id === 'directory.doctorChat') return badges.doctorChat;
    if (id === 'externalWork') return badges.externalCases;
    const productionBadge = WORKSPACES.production.find(tab => tab.id === id)?.badge;
    return productionBadge ? badges[productionBadge] : undefined;
}

function Badge({ count, small = false, chat = false }: { count?: number; small?: boolean; chat?: boolean }) {
    if (!count) return null;
    return (
        <span className={clsx(
            'inline-flex items-center justify-center rounded-full bg-red-500 font-bold text-white shadow-sm',
            small ? 'h-4 min-w-[16px] px-1 text-[9px]' : 'h-5 min-w-[20px] px-1.5 text-[10px]'
        )}>
            {chat && count > 99 ? '99+' : count}
        </span>
    );
}

interface NavRowProps {
    entry: SidebarEntry;
    isActive: boolean;
    isCollapsed: boolean;
    isMuted: boolean;
    count?: number;
    pinned: boolean;
    onPin: () => void;
    onNavigate: () => void;
}

function NavRow({ entry, isActive, isCollapsed, isMuted, count, pinned, onPin, onNavigate }: NavRowProps) {
    const Icon = ICONS[entry.id] || Layers;

    return (
        <div className="group/row relative">
            <Link
                to={entry.path}
                onClick={onNavigate}
                title={isCollapsed ? entry.labelAr : undefined}
                aria-current={isActive ? 'page' : undefined}
                className={clsx(
                    'relative flex min-h-11 items-center rounded-xl px-3.5 py-2.5 transition-colors duration-200',
                    isCollapsed ? 'justify-center' : 'justify-between gap-3',
                    isActive
                        ? 'bg-[#2a70ab] font-bold text-white shadow-sm'
                        : isMuted
                            ? 'text-slate-400 hover:bg-white/5 hover:text-white'
                            : 'font-semibold text-slate-300 hover:bg-white/5 hover:text-white'
                )}
            >
                <span className="flex min-w-0 items-center gap-3">
                    <Icon size={18} className={clsx('flex-shrink-0', isActive ? 'text-white' : 'text-slate-400')} />
                    {!isCollapsed && <span className="truncate text-[13.5px]">{entry.labelAr}</span>}
                </span>
                {!isCollapsed && <Badge count={count} chat={entry.badge === 'doctorChat'} />}
                {isCollapsed && count ? (
                    <span className="absolute -left-0.5 -top-0.5 h-2.5 w-2.5 rounded-full bg-red-500 ring-2 ring-white" aria-hidden="true" />
                ) : null}
            </Link>

            {!isCollapsed && (
                <button
                    type="button"
                    onClick={onPin}
                    className={clsx(
                        'absolute left-1 top-1/2 hidden -translate-y-1/2 rounded p-1 transition-colors lg:block',
                        pinned
                            ? 'text-amber-400 hover:text-amber-500'
                            : 'text-slate-300 opacity-0 hover:text-amber-400 focus:opacity-100 group-hover/row:opacity-100'
                    )}
                    aria-label={pinned ? `إزالة ${entry.labelAr} من شغلي` : `تثبيت ${entry.labelAr} في شغلي`}
                    aria-pressed={pinned}
                >
                    <Star size={13} className={pinned ? 'fill-amber-400' : undefined} />
                </button>
            )}
        </div>
    );
}
