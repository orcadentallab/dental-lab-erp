/**
 * The navigation registry is only safe if it agrees with App.tsx.
 *
 * The failures this guards against are the ones that actually happened:
 * a destination authorised by a route but missing from the menu
 * (/balance-snapshot), a destination in the menu but hidden from a role
 * the route allows, a destination in the menu for a role the route now
 * refuses (/doctors/retention), an active state that used exact equality
 * and so lost /employees/:id, and a role with no landing page
 * that logged straight into "غير مصرح لك".
 */
import { describe, it, expect } from 'vitest';
import type { User } from '../../src/services/db';
import { getCapabilities, isOtherEmployeeOnly } from '../../src/lib/userRoles';
import {
    SIDEBAR, WORKSPACES, REPORT_CATEGORIES, DOCTOR_PORTAL, DEFAULT_FAVOURITES,
    QUICK_ACTIONS, allDestinations, activeSidebarEntry, activeWorkspace,
    findDestination, getLandingRoute, visibleSidebarEntries, reachableDestinations,
} from '../../src/lib/navigation';

type Role = User['role'];

function makeUser(role: Role, overrides: Partial<User> = {}): User {
    return {
        id: `u-${role}`,
        username: role === 'admin' ? 'admin' : `${role}1`,
        role,
        name: `${role} user`,
        ...overrides,
    };
}

/**
 * The route table transcribed from src/App.tsx. If a guard changes there
 * and not here, the mismatch tests below are the ones that fail.
 */
const ROUTE_ROLES: Record<string, Role[]> = {
    '/design-qc': ['admin'],
    '/dashboard': ['admin', 'lab', 'technician', 'production_manager', 'coordinator', 'representative', 'accountant', 'designer'],
    '/orders': ['admin', 'lab', 'technician', 'production_manager', 'coordinator', 'representative', 'accountant'],
    '/doctors': ['admin', 'representative', 'coordinator'],
    '/directory/doctor-chat': ['admin', 'coordinator'],
    '/directory/doctor-chat-log': ['admin'],
    '/doctors/retention': ['admin'],
    '/production/my-tasks': ['admin', 'technician', 'production_manager', 'coordinator'],
    '/production/board': ['admin', 'technician', 'production_manager', 'coordinator'],
    '/production/machines': ['admin', 'technician', 'production_manager', 'coordinator'],
    '/production/shadow': ['admin', 'technician', 'production_manager', 'coordinator'],
    '/production/external': ['admin', 'technician', 'production_manager', 'accountant', 'coordinator'],
    '/inventory': ['admin', 'technician', 'production_manager', 'accountant', 'coordinator'],
    '/production/shipments': ['admin', 'technician', 'production_manager', 'accountant', 'coordinator'],
    '/production/routes': ['admin', 'production_manager'],
    '/designer-stats': ['admin', 'production_manager'],
    '/settings/work-calendar': ['admin', 'production_manager'],
    '/accounts': ['admin', 'accountant', 'coordinator', 'lab', 'technician', 'production_manager', 'representative', 'designer'],
    '/settings': ['admin', 'accountant', 'coordinator', 'lab', 'technician', 'production_manager', 'representative'],
    '/employees': ['admin', 'accountant', 'coordinator', 'representative'],
    '/finance/transactions': ['admin', 'accountant', 'coordinator'],
    '/finance/ledgers': ['admin', 'accountant', 'coordinator'],
    '/finance/cashboxes': ['admin'],
    '/finance/capital': ['admin'],
    '/suppliers': ['admin', 'accountant', 'coordinator'],
    // Decision 80: /case-registration is now a redirect, not a destination.
    '/balance-snapshot': ['admin', 'accountant', 'coordinator'],
    '/financial-review': ['admin', 'accountant', 'coordinator'],
    '/lab-claims': ['admin'],
    '/statements': ['admin', 'accountant', 'coordinator'],
    '/production/scan-visits': ['admin', 'accountant', 'coordinator', 'representative'],
    '/aging-report': ['admin', 'accountant', 'coordinator'],
    '/analytics': ['admin'],
    '/ai-analytics': ['admin'],
    '/users': ['admin'],
    '/services': ['admin'],
    '/issues-report': ['admin'],
    '/marketing-analytics': ['admin'],
    '/announcements': ['admin'],
    '/reports/profitability': ['admin'],
    '/reports/production-costing': ['admin'],
    '/reports/cashflow': ['admin'],
    '/doctor/my-orders': ['doctor'],
    '/doctor/new-request': ['doctor'],
    '/doctor/account': ['doctor'],
};

const ERP_ROLES: Role[] = ['admin', 'lab', 'technician', 'production_manager', 'coordinator', 'representative', 'accountant', 'designer'];

describe('navigation registry covers the routes', () => {
    it('every guarded route is reachable from the registry', () => {
        const known = new Set(
            allDestinations().flatMap(destination => [destination.path, ...(destination.matches || [])])
        );
        const missing = Object.keys(ROUTE_ROLES).filter(path => !known.has(path));
        expect(missing).toEqual([]);
    });

    it('no destination points at a route that does not exist', () => {
        const routes = new Set([...Object.keys(ROUTE_ROLES), '/quality', '/staff', '/employees/:id']);
        const orphans = allDestinations()
            .map(destination => destination.path)
            .filter(path => !routes.has(path));
        expect(orphans).toEqual([]);
    });

    it('destination ids are unique', () => {
        const ids = allDestinations().map(destination => destination.id);
        expect(new Set(ids).size).toBe(ids.length);
    });
});

describe('visibility never disagrees with authorization', () => {
    it('shares the doctorate inbox badge between the Directory entry and its chat tab', () => {
        expect(SIDEBAR.find(entry => entry.id === 'directory')?.badge).toBe('doctorChat');
        expect(activeWorkspace('/directory/doctor-chat')?.tab.badge).toBe('doctorChat');
        expect(visibleSidebarEntries(getCapabilities(makeUser('admin'))).map(entry => entry.path)).not.toContain('/directory/doctor-chat');
    });

    for (const role of ERP_ROLES) {
        it(`${role}: sees nothing it cannot open, and nothing it can open is hidden`, () => {
            const caps = getCapabilities(makeUser(role));

            // A workspace entry's own `path` is only a default: the resolver
            // rewrites it to the first tab the user can open. Those are
            // checked below via their resolved link instead.
            const resolved = allDestinations().filter(destination =>
                !SIDEBAR.some(entry => entry.id === destination.id && entry.workspace));

            for (const destination of resolved) {
                const allowed = ROUTE_ROLES[destination.path];
                if (!allowed) continue;
                const visible = caps.has(destination.capability);
                const authorised = allowed.includes(role);
                expect(
                    { path: destination.path, visible },
                    `${role} @ ${destination.path}`
                ).toEqual({ path: destination.path, visible: authorised });
            }
        });
    }

    for (const role of ERP_ROLES) {
        it(`${role}: every sidebar link lands on a route it may open`, () => {
            const caps = getCapabilities(makeUser(role));
            for (const entry of visibleSidebarEntries(caps)) {
                const allowed = ROUTE_ROLES[entry.path];
                expect(allowed, `${role} -> ${entry.path}`).toBeDefined();
                expect(allowed, `${role} -> ${entry.path}`).toContain(role);
            }
        });
    }

    for (const role of ERP_ROLES) {
        it(`${role}: every searchable destination opens where it says it does`, () => {
            // Search and the header both navigate to a resolved path. A raw
            // registry path here is the bug that sent the accountant from
            // الدليل to /doctors, which their route refuses.
            const caps = getCapabilities(makeUser(role));
            for (const destination of reachableDestinations(caps)) {
                const allowed = ROUTE_ROLES[destination.path];
                expect(allowed, `${role} -> ${destination.path}`).toBeDefined();
                expect(allowed, `${role} -> ${destination.path}`).toContain(role);
            }
        });
    }

    it('search offers one result per page, not one per registry row', () => {
        // The lab reaches كشف الحساب as a sidebar entry AND as a Finance tab.
        const paths = reachableDestinations(getCapabilities(makeUser('lab')))
            .map(destination => destination.path);
        expect(new Set(paths).size).toBe(paths.length);
    });

    it('a designer has no Production entry', () => {
        const caps = getCapabilities(makeUser('designer'));
        const production = visibleSidebarEntries(caps).find(entry => entry.id === 'production');
        expect(production).toBeUndefined();
    });

    it('a workspace owner does not also get the standalone fallback entry', () => {
        const adminIds = visibleSidebarEntries(getCapabilities(makeUser('admin'))).map(e => e.id);
        expect(adminIds).not.toContain('externalWork');

        // The accountant has no production workspace but does need External Work.
        const accountantIds = visibleSidebarEntries(getCapabilities(makeUser('accountant'))).map(e => e.id);
        expect(accountantIds).toContain('externalWork');
    });

    it('the accounts workspace is its own sidebar entry for everyone with view_accounts', () => {
        // Accounts stopped being a Finance fallback -- it is a peer area, so
        // every role that can read /accounts sees it, finance workspace or not.
        for (const role of ['admin', 'lab', 'accountant'] as Role[]) {
            const ids = visibleSidebarEntries(getCapabilities(makeUser(role))).map(e => e.id);
            expect(ids, role).toContain('accounts');
        }
    });

    it('balance snapshot is reachable -- it used to be authorised but hidden', () => {
        const caps = getCapabilities(makeUser('accountant'));
        const review = WORKSPACES.finance.find(tab => tab.id === 'finance.review');
        expect(review?.matches).toContain('/balance-snapshot');
        expect(caps.has(review!.capability)).toBe(true);
    });

    it('doctor retention is admin-only, and the rep keeps its own accounts tab', () => {
        const retention = WORKSPACES.accounts.find(tab => tab.id === 'doctors.retention');
        const rep = getCapabilities(makeUser('representative'));
        expect(rep.has(retention!.capability)).toBe(false);
        expect(rep.has('view_accounts')).toBe(true);
        expect(getCapabilities(makeUser('admin')).has(retention!.capability)).toBe(true);
    });

    it('each role gets only the directory tabs it may open', () => {
        const tabsFor = (role: Role) => WORKSPACES.directory
            .filter(tab => getCapabilities(makeUser(role)).has(tab.capability))
            .map(tab => tab.id);

        expect(tabsFor('admin')).toEqual(['doctors', 'employees', 'suppliers', 'directory.doctorChat', 'directory.doctorChatLog']);
        expect(tabsFor('coordinator')).toEqual(['doctors', 'employees', 'suppliers', 'directory.doctorChat']);
        // The rep has no suppliers; the accountant no doctors.
        expect(tabsFor('representative')).toEqual(['doctors', 'employees']);
        expect(tabsFor('accountant')).toEqual(['employees', 'suppliers']);
        expect(tabsFor('designer')).toEqual([]);
    });

    it('the directory entry opens on the first list its role may read', () => {
        const entryFor = (role: Role) => visibleSidebarEntries(getCapabilities(makeUser(role)))
            .find(entry => entry.id === 'directory');

        expect(entryFor('admin')?.path).toBe('/doctors');
        expect(entryFor('representative')?.path).toBe('/doctors');
        // The accountant cannot open /doctors, so the area must not link there.
        expect(entryFor('accountant')?.path).toBe('/employees');
        expect(entryFor('designer')).toBeUndefined();
    });
});

describe('active state', () => {
    it('an employee detail page keeps the Staff tab and its area selected', () => {
        expect(activeSidebarEntry('/employees/42')?.id).toBe('directory');
        expect(activeSidebarEntry('/employees')?.id).toBe('directory');
        expect(activeWorkspace('/employees/42')?.tab.id).toBe('employees');
    });

    it('the more specific pattern wins', () => {
        expect(activeWorkspace('/doctors/retention')?.tab.id).toBe('doctors.retention');
        expect(activeWorkspace('/doctors')?.tab.id).toBe('doctors');
    });

    it('a workspace tab lights up its parent sidebar entry', () => {
        // Aging, Balance Snapshot and Retention moved from Finance/Directory
        // into the Accounts workspace.
        expect(activeSidebarEntry('/aging-report')?.id).toBe('accounts');
        expect(activeSidebarEntry('/balance-snapshot')?.id).toBe('finance');
        expect(activeSidebarEntry('/production/my-tasks')?.id).toBe('production');
        expect(activeSidebarEntry('/suppliers')?.id).toBe('directory');
        expect(activeSidebarEntry('/doctors/retention')?.id).toBe('accounts');
        expect(activeSidebarEntry('/settings/work-calendar')?.id).toBe('system');
        expect(activeSidebarEntry('/users')?.id).toBe('system');
        expect(activeSidebarEntry('/services')?.id).toBe('system');
        expect(activeSidebarEntry('/production/routes')?.id).toBe('system');
    });

    it('a report lights up the Reports hub', () => {
        expect(activeSidebarEntry('/reports/cashflow')?.id).toBe('reports');
        expect(activeSidebarEntry('/issues-report')?.id).toBe('reports');
        expect(activeSidebarEntry('/quality')?.id).toBe('reports');
    });

    it('an unknown path selects nothing rather than guessing', () => {
        expect(activeSidebarEntry('/nope')).toBeNull();
        expect(activeWorkspace('/orders')).toBeNull();
    });
});

describe('landing routes', () => {
    it('every role lands somewhere it is authorised to be', () => {
        for (const role of ERP_ROLES) {
            const landing = getLandingRoute(makeUser(role));
            const allowed = ROUTE_ROLES[landing];
            expect(allowed, `${role} lands on ${landing}`).toBeDefined();
            expect(allowed, `${role} lands on ${landing}`).toContain(role);
        }
    });

    it('the technician lands on the floor, not on a locked dashboard', () => {
        expect(getLandingRoute(makeUser('technician'))).toBe('/production/board');
    });

    it('the coordinator lands on the production board and the accountant lands on finance', () => {
        expect(getLandingRoute(makeUser('coordinator'))).toBe('/production/board');
        expect(getLandingRoute(makeUser('accountant'))).toBe('/finance/transactions');
    });

    it('the doctor and the profile-only employee keep their own landings', () => {
        expect(getLandingRoute(makeUser('doctor'))).toBe('/doctor/my-orders');
        const other = makeUser('accountant', { id: 'u-7', employeeType: 'other' });
        expect(getLandingRoute(other)).toBe('/employees/u-7');
    });
});

describe('capabilities', () => {
    // Was "the technician mirrors the lab". Since 20260905050000 the floor
    // belongs to the production manager, and the two are deliberately NOT
    // identical any more: route editing and the production reports are the
    // manager's, not the technician's. What must still hold is that the
    // technician's set is a strict subset -- anything it gains that the
    // manager lacks is a hole.
    it('the technician is the production manager minus the supervisory grants', () => {
        const manager = getCapabilities(makeUser('production_manager'));
        const technician = getCapabilities(makeUser('technician'));
        for (const cap of technician) expect(manager.has(cap)).toBe(true);
        expect(manager.has('manage_production_routes')).toBe(true);
        expect(technician.has('manage_production_routes')).toBe(false);
        expect(technician.has('view_reports')).toBe(false);
    });

    // 'lab' is an external supplier: its own orders, its own statement, its
    // own profile. If this set ever grows, something has confused the
    // supplier with the floor again.
    it('the external lab keeps only its own four screens', () => {
        const lab = getCapabilities(makeUser('lab'));
        expect(Array.from(lab).sort()).toEqual(
            ['view_accounts', 'view_dashboard', 'view_orders', 'view_settings'].sort()
        );
    });

    it('a profile-only employee has no ERP navigation', () => {
        const other = makeUser('accountant', { employeeType: 'other' });
        expect(isOtherEmployeeOnly(other)).toBe(true);
        const caps = getCapabilities(other);
        expect(caps.has('self_profile_only')).toBe(true);
        expect(caps.has('view_finance')).toBe(false);
        expect(visibleSidebarEntries(caps)).toHaveLength(1);
    });

    it('a technician is never treated as a profile-only employee', () => {
        expect(isOtherEmployeeOnly(makeUser('technician', { employeeType: 'other' }))).toBe(false);
    });

    it('the secondary_designer permission grants designer navigation', () => {
        const dualRole = makeUser('accountant', { customPermissions: { secondary_designer: true } });
        expect(getCapabilities(dualRole).has('view_my_tasks')).toBe(true);
        // ...but not the supervisory board, which its route also denies.
        expect(getCapabilities(dualRole).has('view_production')).toBe(false);
    });

    it('the doctor portal is a portal, not a reduced ERP', () => {
        const caps = getCapabilities(makeUser('doctor'));
        expect(visibleSidebarEntries(caps)).toHaveLength(3);
        expect(visibleSidebarEntries(caps).map(entry => entry.id))
            .toEqual(DOCTOR_PORTAL.map(entry => entry.id));
    });
});

describe('the sidebar stays small', () => {
    it('an admin sees at most 8 entries, down from 28', () => {
        // Was 7 before the Accounts workspace split off of Finance -- one
        // more top-level area, still nowhere near the original 28.
        const caps = getCapabilities(makeUser('admin'));
        expect(visibleSidebarEntries(caps).length).toBeLessThanOrEqual(8);
    });

    it('the Directory area is one entry, not one per list', () => {
        const caps = getCapabilities(makeUser('admin'));
        const ids = visibleSidebarEntries(caps).map(entry => entry.id);
        expect(ids).toContain('directory');
        for (const gone of ['doctors', 'employees', 'suppliers']) {
            expect(ids).not.toContain(gone);
        }
        // ...and every one of those lists is still reachable as a tab.
        // Retention lives in the accounts workspace now, not here.
        expect(WORKSPACES.directory.filter(tab => caps.has(tab.capability))).toHaveLength(5);
    });

    it('the System area is one entry, not one per admin page', () => {
        const caps = getCapabilities(makeUser('admin'));
        const ids = visibleSidebarEntries(caps).map(entry => entry.id);
        expect(ids).toContain('system');
        for (const gone of ['services', 'users', 'productionRoutes', 'settings']) {
            expect(ids).not.toContain(gone);
        }
        // ...and every one of those pages is still reachable as a tab.
        expect(WORKSPACES.system.filter(tab => caps.has(tab.capability))).toHaveLength(6);
    });

    it('a role with only Settings gets the area but no tab bar', () => {
        for (const role of ['lab', 'technician', 'accountant', 'representative'] as Role[]) {
            const caps = getCapabilities(makeUser(role));
            const system = visibleSidebarEntries(caps).find(entry => entry.id === 'system');
            expect(system?.path, role).toBe('/settings');
            expect(WORKSPACES.system.filter(tab => caps.has(tab.capability)), role).toHaveLength(1);
        }
    });

    it('no role has to scroll a menu', () => {
        // The accountant and coordinator both have view_finance, so Accounts
        // used to be suppressed as Finance's fallback for them. Now that it
        // is a standing peer area instead of a fallback, those two roles see
        // one more top-level entry than before -- still nowhere near a
        // scrolling menu.
        for (const role of ERP_ROLES) {
            const caps = getCapabilities(makeUser(role));
            expect(visibleSidebarEntries(caps).length,
                `${role} menu length`).toBeLessThanOrEqual(9);
        }
    });

    it('no report is also a permanent sidebar entry', () => {
        const sidebarPaths = new Set(SIDEBAR.map(entry => entry.path));
        for (const category of REPORT_CATEGORIES) {
            for (const report of category.reports) {
                expect(sidebarPaths.has(report.path), report.path).toBe(false);
            }
        }
    });
});

describe('favourites and quick actions', () => {
    it('lets coordinators open tasks assigned to their role', () => {
        const caps = getCapabilities(makeUser('coordinator'));
        expect(caps.has('view_my_tasks')).toBe(true);
        expect(caps.has('work_production_tasks')).toBe(true);
    });

    it('every seeded favourite resolves and is reachable by that role', () => {
        for (const [role, ids] of Object.entries(DEFAULT_FAVOURITES)) {
            const caps = getCapabilities(makeUser(role as Role));
            for (const id of ids) {
                const destination = findDestination(id);
                expect(destination, `${role} -> ${id}`).not.toBeNull();
                expect(caps.has(destination!.capability), `${role} -> ${id}`).toBe(true);
            }
        }
    });

    it('every workspace tab can be pinned', () => {
        // The tab bar stars a tab by id; useFavourites resolves that id back
        // through findDestination and drops anything it cannot resolve, so an
        // id the registry does not know would star and then vanish.
        for (const [workspace, tabs] of Object.entries(WORKSPACES)) {
            for (const tab of tabs) {
                const resolved = findDestination(tab.id);
                expect(resolved, `${workspace}/${tab.id}`).not.toBeNull();
                expect(resolved!.path, `${workspace}/${tab.id}`).toBe(tab.path);
            }
        }
    });

    it('quick actions are verbs the role may actually perform', () => {
        const accountant = getCapabilities(makeUser('accountant'));
        const visible = QUICK_ACTIONS.filter(action => accountant.has(action.capability));
        expect(visible.map(action => action.id)).toEqual([
            'action.newOrder', 'action.recordPayment',
        ]);
    });

    it('every quick action lands on a real, authorised route', () => {
        // Caught a fabricated `?new=1` that Orders.tsx never read: the menu
        // item worked, navigated, and opened nothing.
        for (const action of QUICK_ACTIONS) {
            const [path] = action.path.split('?');
            const allowed = ROUTE_ROLES[path];
            expect(allowed, `${action.id} -> ${path}`).toBeDefined();

            for (const role of [...ERP_ROLES, 'doctor' as Role]) {
                if (!getCapabilities(makeUser(role)).has(action.capability)) continue;
                expect(allowed, `${role} performing ${action.id}`).toContain(role);
            }
        }
    });

    it('the doctor gets only the doctor request action', () => {
        const caps = getCapabilities(makeUser('doctor'));
        expect(QUICK_ACTIONS.filter(action => caps.has(action.capability)).map(a => a.id))
            .toEqual(['action.doctorRequest']);
    });
});
