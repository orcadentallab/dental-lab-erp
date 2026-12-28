import type { User } from '../services/db';

export const DUAL_ROLE_DESIGNER_PERMISSION = 'secondary_designer';
export const FIXED_SALARY_DESIGNER_PERMISSION = 'designer_fixed_salary';

export function canViewSupplierAndDesignerStatements(role: User['role'] | undefined): boolean {
    return role !== 'coordinator';
}

export function hasRepresentativeScope(role: string | undefined): boolean {
    return role === 'representative' || role === 'coordinator';
}

export function hasCustomPermission(user: User | null | undefined, permission: string): boolean {
    return Boolean(user?.customPermissions?.[permission]);
}

export function isDesignerUser(user: User | null | undefined): boolean {
    return Boolean(user && (user.role === 'designer' || hasCustomPermission(user, DUAL_ROLE_DESIGNER_PERMISSION)));
}

export function isRepresentativeUser(user: User | null | undefined): boolean {
    return Boolean(user && (user.role === 'representative' || (user.role === 'admin' && user.username !== 'admin')));
}

/**
 * Who may be CHOSEN as an order's representative.
 *
 * Deliberately separate from isRepresentativeUser, which answers a different
 * question -- who gets stamped as the representative automatically when they
 * create an order. The coordinator belongs in this list and not in that one:
 * they register cases on behalf of whoever owns the doctor, and they may be
 * the owner themselves, so they pick the name rather than have it assumed.
 * Stamping them automatically would attribute every case they typed in to
 * them.
 */
export function canBeOrderRepresentative(user: User | null | undefined): boolean {
    return Boolean(user && (isRepresentativeUser(user) || user.role === 'coordinator'));
}

export function canAccessDesignerFeatures(user: User | null | undefined): boolean {
    return Boolean(user && (user.role === 'admin' || user.role === 'production_manager' || isDesignerUser(user)));
}

export function getEffectiveRoleLabels(user: User | null | undefined): string[] {
    if (!user) return [];

    const labels: string[] = [];

    if (user.role === 'admin') labels.push('مدير نظام');
    if (user.role === 'lab') labels.push('معمل خارجي');
    if (user.role === 'technician') labels.push('فني');
    if (user.role === 'production_manager') labels.push('مدير إنتاج');
    if (user.role === 'coordinator') labels.push('منسق عام');
    if (user.role === 'representative') labels.push('مندوب');
    if (user.role === 'accountant') labels.push('محاسب');
    if (user.role === 'designer') labels.push('مصمم');
    if (user.role === 'doctor') labels.push('طبيب');

    if (user.role !== 'designer' && hasCustomPermission(user, DUAL_ROLE_DESIGNER_PERMISSION)) {
        labels.push('مصمم');
    }

    return labels;
}

export function getUserRoleDisplay(user: User | null | undefined): string {
    return getEffectiveRoleLabels(user).join(' + ');
}

/* ------------------------------------------------------------------ *
 * Capabilities
 *
 * Navigation must not branch on `user.role`. Two rules make the role
 * field a lie on its own: a non-designer can carry the
 * `secondary_designer` permission, and an admin whose username is not
 * literally `admin` counts as a representative. Both are folded in here
 * so every consumer asks one question instead of re-deriving the rules.
 *
 * The technician is deliberately a near-copy of `lab`: the floor is one
 * technician per stage, and hiding the rest of the operation from them
 * would cost more than it protects.
 * ------------------------------------------------------------------ */

export type Capability =
    | 'manage_lab_claims'
    | 'view_design_qc'
    | 'manage_announcements'
    | 'view_production_workspace'
    | 'view_dashboard'
    | 'view_orders'
    | 'view_production'
    | 'view_my_tasks'
    | 'work_production_tasks'
    | 'manage_production_routes'
    | 'view_finance'
    | 'view_payable_ledgers'
    /** Admin-only tabs inside the Finance workspace: cash boxes and the
     *  capital/assets ledger. Split out of view_finance so the accountant
     *  and coordinator get the workspace without those two panels. */
    | 'view_cashboxes'
    | 'view_capital'
    | 'view_accounts'
    /** The client-accounts area (statements, aging, retention) as its own
     *  workspace -- separate from view_accounts, which is the single
     *  /accounts route every internal role can read for its own ledger. */
    | 'view_client_accounts'
    | 'view_scan_visits'
    | 'record_own_scan_visit'
    | 'view_external_work'
    | 'view_doctors'
    | 'view_doctor_retention'
    | 'view_suppliers'
    | 'view_staff'
    /** The directory area itself: the union of the three lists above. */
    | 'view_directory'
    | 'view_doctor_chat'
    | 'view_doctor_chat_log'
    | 'view_reports'
    /** Capacity, bottlenecks and supplier lead times -- the production
     *  manager's planning view. Split out of view_reports because that one
     *  also opens /analytics and the financial reports, which section 4.2
     *  deliberately keeps away from the floor. */
    | 'view_production_reports'
    | 'manage_services'
    | 'manage_users'
    | 'view_settings'
    | 'view_inventory'
    | 'manage_inventory'
    | 'view_shipments'
    | 'manage_shipments'
    | 'doctor_portal'
    | 'self_profile_only';

/** Every user whose whole application is a single financial profile page. */
export function isOtherEmployeeOnly(user: User | null | undefined): boolean {
    return Boolean(
        user?.employeeType === 'other' &&
        !['lab', 'technician', 'production_manager', 'designer', 'doctor'].includes(user.role)
    );
}

export function getCapabilities(user: User | null | undefined): Set<Capability> {
    const caps = new Set<Capability>();
    if (!user) return caps;

    if (isOtherEmployeeOnly(user)) {
        caps.add('self_profile_only');
        caps.add('view_settings');
        return caps;
    }

    if (user.role === 'doctor') {
        caps.add('doctor_portal');
        return caps;
    }

    const role = user.role;
    const isAdmin = role === 'admin';
    if (isAdmin) caps.add('manage_lab_claims');
    // 'lab' has left the floor. It was standing in for the production manager
    // -- the database said so in as many words (20260821006000: "'lab' is the
    // production manager") -- while the UI labelled it "external lab". The
    // two are now separate roles and only one of them is on the floor.
    const isFloor = role === 'production_manager' || role === 'technician';
    const isDesigner = isDesignerUser(user);
    // The coordinator is the accountant's scope plus the representative's.
    // Written as a union of the two existing conditions rather than as its
    // own capability list, so it cannot drift out of step with either.
    const isCoordinator = role === 'coordinator';
    if(isAdmin || isFloor || isCoordinator || (isDesigner && role!=='designer')) caps.add('view_production_workspace');
    if(isAdmin) caps.add('view_design_qc');
    if(isAdmin) caps.add('manage_announcements');
    if (isAdmin || isCoordinator) caps.add('view_doctor_chat');
    if (isAdmin) caps.add('view_doctor_chat_log');
    const hasAccountantScope = role === 'accountant' || isCoordinator;
    const hasRepScope = hasRepresentativeScope(role);

    // 'lab' is an external supplier with no part in running the place. It
    // keeps exactly the four screens its own row-scoped policies still feed
    // -- its orders, its statement, its profile -- and nothing else. This is
    // narrower than before step 3 and wider than nothing on purpose: the six
    // accounts are switched off one at a time from the Users screen, and
    // until that happens they should meet a coherent app rather than a set
    // of empty pages.
    const isExternalLab = role === 'lab';

    if (isAdmin || isFloor || isDesigner || hasRepScope || hasAccountantScope || isExternalLab) {
        caps.add('view_dashboard');
        // Designers manage assigned cases exclusively in their dashboard.
        if (role !== 'designer') caps.add('view_orders');
        caps.add('view_accounts');
    }
    // The floor board and the shadow report are a supervisory view; the
    // designers work exclusively in their dashboard. Route guards in
    // App.tsx already draw that line, so the capabilities must too.
    // A coordinator can execute bench tasks assigned to their role in the route.
    if (isAdmin || isFloor || isCoordinator) caps.add('view_production');
    if (isAdmin || isFloor || isCoordinator || (isDesigner && role !== 'designer')) {
        caps.add('work_production_tasks');
        caps.add('view_my_tasks');
    }
    if (isAdmin || isFloor || hasAccountantScope) {
        caps.add('view_external_work');
        caps.add('view_inventory');
        caps.add('view_shipments');
        // Decision 4: shipping is shared between the production manager and
        // the coordinator, so that a courier hand-off never waits on one
        // person being at their desk.
        caps.add('manage_shipments');
    }
    if (isAdmin || hasAccountantScope) {
        caps.add('manage_inventory');
    }
    if (isAdmin || hasRepScope) caps.add('view_doctors');
    if (isAdmin || hasAccountantScope || role === 'representative') caps.add('view_scan_visits');
    if (role === 'representative') caps.add('record_own_scan_visit');
    // Retention moved out of the directory into the client-accounts
    // workspace (it reads the whole client base's activity and the
    // follow-up log -- a management decision), but it stays admin-only.
    if (isAdmin) caps.add('view_doctor_retention');
    if (isAdmin || hasAccountantScope) {
        caps.add('view_finance');
        caps.add('view_suppliers');
        // Statements, aging and retention: the client-side counterpart to
        // Finance, split into its own workspace so the tab bar does not
        // carry ten destinations at once.
        caps.add('view_client_accounts');
    }
    if (isAdmin || role === 'accountant') {
        caps.add('view_payable_ledgers');
    }
    // Cash boxes and the capital/assets ledger are the two Finance tabs
    // that touch the company's own money rather than a client's or
    // supplier's account, so they stay admin-only same as before this
    // split (Finance.tsx previously gated both on user.role === 'admin').
    if (isAdmin) {
        caps.add('view_cashboxes');
        caps.add('view_capital');
    }
    if (isAdmin || hasAccountantScope || hasRepScope) caps.add('view_staff');
    // No role owns the whole address book -- the rep has doctors and staff,
    // the accountant staff and suppliers -- so the area opens on the union
    // rather than on a fourth grant nobody would remember to keep in sync.
    if (caps.has('view_doctors') || caps.has('view_doctor_chat') || caps.has('view_doctor_chat_log') || caps.has('view_doctor_retention')) {
        caps.add('view_directory');
    }
    if (isAdmin) {
        caps.add('view_reports');
        caps.add('manage_services');
        caps.add('manage_users');
    }
    // Decision 2: the production manager edits production routes. Nobody
    // else new does -- the coordinator relays work, it does not design it.
    if (isAdmin || role === 'production_manager') caps.add('manage_production_routes');
    // Section 4.2: capacity, bottlenecks and supplier lead times are how a
    // production manager plans a week. The financial reports stay out of
    // reach, which is why this is its own capability and not view_reports.
    if (isAdmin || role === 'production_manager') caps.add('view_production_reports');
    // The designer is the one role with no settings page.
    if (isAdmin || isFloor || hasRepScope || hasAccountantScope || isExternalLab) caps.add('view_settings');

    return caps;
}

export function hasCapability(user: User | null | undefined, capability: Capability): boolean {
    return getCapabilities(user).has(capability);
}
