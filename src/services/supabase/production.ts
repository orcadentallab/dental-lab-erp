/**
 * Production: the stage catalogue, the per-service route maps, the live
 * queues, and the two taps that move a case.
 *
 * Backed by 20260821001000 / 002000 / 006000. Every state change goes through
 * an RPC rather than a direct write, so the guards (idempotency, cause codes,
 * automatic advance, duration stamping) can never be bypassed by the UI.
 */
import { supabase } from '../../lib/supabase';
import { ErrorHandler } from '../../lib/errorHandler';

export type StageScope = 'global' | 'optional';
export type Execution = 'internal' | 'external';
export type AdvanceMode = 'auto' | 'manual' | 'qc_gate';
export type BlockReason = 'machine_down' | 'material_out' | 'waiting_doctor' | 'other';

export type StageRunStatus =
    | 'pending' | 'ready' | 'in_progress' | 'waiting_external'
    | 'done' | 'failed' | 'skipped';

/**
 * The one screen that advances a stage. Plan rule 4: a stage movable from two
 * places is a stage counted twice.
 */
/**
 * `order_status` is the driver for work that happens where we cannot see it.
 * The outside lab does not use our system, so its stage advances when the rep
 * moves the order's own status -- no second place to press anything.
 */
export type DrivenBy = 'my_tasks' | 'designer_dashboard' | 'external_wo' | 'order_status';

export const MIXED_TRY_IN_ROUTE_ID = 'ba100000-0000-4000-8000-000000000001';
export const CATALOG_PRINT_ROUTE_ID = 'ba500000-0000-4000-8000-000000000001';
export const CATALOG_EXTERNAL_ROUTE_ID = 'ba500000-0000-4000-8000-000000000002';

export function isCatalogProductionRoute(routeId: string | null | undefined) {
    return routeId === CATALOG_PRINT_ROUTE_ID || routeId === CATALOG_EXTERNAL_ROUTE_ID;
}

export function isExplicitProductionRoute(routeId: string | null | undefined) {
    return routeId === MIXED_TRY_IN_ROUTE_ID || isCatalogProductionRoute(routeId);
}

/**
 * External-lab orders (supplier_id set at creation, outside explicit reviewed
 * internal routes) are managed only on the Orders page and excluded from all
 * Production boards, tasks, and counters.
 */
export function isExternalLabOrder(
    order: { supplier_id?: string | null; route_override_id?: string | null } | null | undefined,
    routeId?: string | null,
): boolean {
    if (!order?.supplier_id) return false;
    return !isExplicitProductionRoute(routeId ?? order.route_override_id);
}

export function usesPrivateProductionQuote(routeId: string | null | undefined) {
    return routeId === MIXED_TRY_IN_ROUTE_ID || routeId === CATALOG_EXTERNAL_ROUTE_ID;
}

export interface ProductionStage {
    id: string;
    code: string;
    nameAr: string;
    /** One line explaining what physically happens, shown in the editor. */
    descriptionAr: string | null;
    sequence: number;
    scope: StageScope;
    defaultExecution: Execution;
    drivenBy: DrivenBy;
    isQcGate: boolean;
    isBatchStage: boolean;
    defaultCondition: Record<string, unknown> | null;
    requiredFields: string[];
    dailyCapacityUnits?: number | null;
    isActive: boolean;
}

export interface ProductionRoute {
    id: string;
    nameAr: string;
    isFallback: boolean;
    ignoresGlobalStages: boolean;
    notes?: string | null;
    isActive: boolean;
}

/** One row of the effective chain, as get_effective_route_stages returns it. */
export interface EffectiveRouteStage {
    seq: number;
    stageId: string;
    stageCode: string;
    /** Already resolved: the route's own name if it set one, else the catalogue's. */
    nameAr: string;
    /** The raw override, so the editor can show an empty box instead of the default. */
    nameOverride: string | null;
    /** What this pass is for — "واكس" / "بروفة" / "كاست". Same printer, different resin. */
    variantLabel: string | null;
    /** Job types allowed to work this step. Empty means anyone on production. */
    allowedRoles: string[];
    /** Resolved: the step's own answer if it set one, else the catalogue's. */
    drivenBy: DrivenBy;
    execution: Execution;
    supplierId: string | null;
    isQcGate: boolean;
    isBatchStage: boolean;
    parallelGroup: number | null;
    advanceMode: AdvanceMode;
    onFailGotoStageId: string | null;
    standardMinutesPerUnit: number | null;
    standardCostPerUnit: number | null;
    requiredFields: string[];
    /** Non-null means the stage only applies to matching orders. */
    appliesWhen: Record<string, unknown> | null;
}

/**
 * One step of a route, as the editor holds it.
 *
 * A route IS its ordered step list (20260823002000), and a stage may appear on
 * it more than once -- the try-in visits QC, packaging and shipping twice. So
 * the editor's unit of work is a step, not a stage: `key` identifies the row in
 * the list, `stageId` says which stage it performs, and position comes from
 * array order alone. Nothing here carries a step number, because a number the
 * user has to keep consistent is a number that will drift.
 */
export interface RouteStep {
    /** Stable only within one editing session; the saved list is positional. */
    key: string;
    stageId: string;
    /** This route's own name for the step. Null shows the catalogue name. */
    nameOverride: string | null;
    /** "واكس" / "بروفة" / "كاست" — printed on the technician's card. */
    variantLabel: string | null;
    /** Job types allowed to work it. Empty means anyone on production. */
    allowedRoles: string[];
    /**
     * What advances this step on this route. Null takes the catalogue's answer.
     * It belongs on the step because the same stage differs by route: shipping
     * on the outsourced route is something we watch happen, shipping on the
     * in-house route will be something a person does.
     */
    drivenBy: DrivenBy | null;
    /** The step applies only to orders matching this, by JSONB containment. */
    condition: Record<string, unknown> | null;
    executionOverride: Execution | null;
    supplierOverride: string | null;
    advanceMode: AdvanceMode | null;
    onFailGotoStageId: string | null;
    parallelGroup: number | null;
    standardMinutesPerUnit: number | null;
    standardCostPerUnit: number | null;
}

/** A case sitting in a stage queue, with everything the card needs. */
export interface StageRunCard {
    isSupplierReplacement?: boolean;
    previousSupplierId?: string;
    canExecute?: boolean;
    id: string;
    jobId: string;
    routeId?: string;
    doctorApprovedAt?: string | null;
    doctorWait?: { reason: string; startedAt: string };
    failedPhysicalQc?: string;
    reworkReason?: string;
    reprintsFailedUnits?: boolean;
    orderId: string;
    caseId: string;
    doctorName: string;
    doctorLabInstructions: string | null;
    patientName: string;
    shade: string | null;
    instructions: string | null;
    designUrl: string | null;
    designRevisionId: string | null;
    stlUrl: string | null;
    imagesUrl: string | null;
    deliveryDate: string | null;
    priority: string;
    stageId: string;
    stageCode: string;
    /** The route's name for this step if it set one, else the catalogue's. */
    stageNameAr: string;
    /**
     * Which pass of the stage this is — "واكس" / "كاست". Frozen from the route
     * at materialisation so the technician loads the right resin.
     */
    variantLabel: string | null;
    /** Frozen from the route step. Empty means anyone on production. */
    allowedRoles: string[];
    /** The screen that may advance this run. */
    drivenBy: DrivenBy;
    seq: number;
    execution: Execution;
    advanceMode: AdvanceMode;
    status: StageRunStatus;
    blockedReason: BlockReason | null;
    queuedAt: string | null;
    startedAt: string | null;
    unitsIn: number;
    assigneeId: string | null;
    assigneeName: string | null;
    supplierId: string | null;
    supplierName: string | null;
    isRework: boolean;
    teeth: string[];
    services: string[];
}

// ─── Catalogue and routes ────────────────────────────────────────────────

export async function getStages(): Promise<ProductionStage[]> {
    const { data, error } = await supabase
        .from('production_stages')
        .select('*')
        .eq('is_active', true)
        .order('sequence', { ascending: true });

    if (error) throw ErrorHandler.handle(error, 'getStages');

    return (data || []).map((r) => ({
        id: r.id as string,
        code: r.code as string,
        nameAr: r.name_ar as string,
        descriptionAr: (r.description_ar as string) ?? null,
        sequence: r.sequence as number,
        scope: r.scope as StageScope,
        defaultExecution: r.default_execution as Execution,
        drivenBy: (r.driven_by as DrivenBy) ?? 'my_tasks',
        isQcGate: r.is_qc_gate as boolean,
        isBatchStage: r.is_batch_stage as boolean,
        defaultCondition: (r.default_condition as Record<string, unknown>) ?? null,
        requiredFields: (r.required_fields as string[]) ?? [],
        dailyCapacityUnits: (r.daily_capacity_units as number) ?? null,
        isActive: r.is_active as boolean,
    }));
}

export async function getRoutes(includeInactive = false): Promise<ProductionRoute[]> {
    const query = supabase.from('production_routes').select('*');
    const { data, error } = await (includeInactive ? query : query.eq('is_active', true))
        .order('is_fallback', { ascending: true })
        .order('name_ar', { ascending: true });

    if (error) throw ErrorHandler.handle(error, 'getRoutes');

    return (data || []).map((r) => ({
        id: r.id as string,
        nameAr: r.name_ar as string,
        isFallback: r.is_fallback as boolean,
        ignoresGlobalStages: r.ignores_global_stages as boolean,
        notes: (r.notes as string) ?? null,
        isActive: r.is_active as boolean,
    }));
}

export async function createRoute(nameAr: string, notes?: string): Promise<string> {
    const { data, error } = await supabase
        .from('production_routes')
        .insert({ name_ar: nameAr, notes: notes ?? null })
        .select('id')
        .single();

    if (error) throw ErrorHandler.handle(error, 'createRoute');
    return data.id as string;
}

export async function renameRoute(routeId: string, nameAr: string, notes?: string | null): Promise<void> {
    const { error } = await supabase
        .from('production_routes')
        .update({ name_ar: nameAr, ...(notes === undefined ? {} : { notes }) })
        .eq('id', routeId);

    if (error) throw ErrorHandler.handle(error, 'renameRoute');
}

/**
 * Adds a stage to the catalogue. The code is generated server-side rather than
 * typed: a hand-picked code colliding with RESPONSIBLE_STAGE in
 * src/constants/issueCauses.ts would silently attach historical issue records
 * to a stage created this morning.
 */
export async function createStage(input: {
    nameAr: string;
    descriptionAr?: string | null;
    execution?: Execution;
    drivenBy?: DrivenBy;
    isQcGate?: boolean;
    isBatchStage?: boolean;
}): Promise<string> {
    const { data, error } = await supabase.rpc('create_production_stage', {
        p_name_ar: input.nameAr,
        p_description_ar: input.descriptionAr ?? null,
        p_execution: input.execution ?? 'internal',
        p_driven_by: input.drivenBy ?? 'my_tasks',
        p_is_qc_gate: input.isQcGate ?? false,
        p_is_batch_stage: input.isBatchStage ?? false,
    });

    if (error) throw ErrorHandler.handle(error, 'createStage');
    return data as string;
}

/**
 * The route's step list, in order, for the editor to hold and rewrite.
 *
 * Only 'included' rows are steps. 'excluded' and 'override' rows are leftovers
 * of the composition model that preceded 20260823002000; none exist in
 * production, and `legacyRuleCount` says so out loud rather than letting a save
 * drop rows the editor never showed.
 */
export async function getRouteSteps(
    routeId: string,
): Promise<{ steps: RouteStep[]; legacyRuleCount: number }> {
    const { data, error } = await supabase
        .from('production_route_stages')
        .select('*')
        .eq('route_id', routeId)
        .order('step_no', { ascending: true, nullsFirst: false });

    if (error) throw ErrorHandler.handle(error, 'getRouteSteps');

    const rows = data || [];

    return {
        steps: rows
            .filter((r) => r.mode === 'included')
            .map((r) => ({
                key: r.id as string,
                stageId: r.stage_id as string,
                nameOverride: (r.name_override as string) ?? null,
                variantLabel: (r.variant_label as string) ?? null,
                allowedRoles: (r.allowed_roles as string[]) ?? [],
                drivenBy: (r.driven_by as DrivenBy) ?? null,
                condition: (r.condition as Record<string, unknown>) ?? null,
                executionOverride: (r.execution_override as Execution) ?? null,
                supplierOverride: (r.supplier_override as string) ?? null,
                advanceMode: (r.advance_mode as AdvanceMode) ?? null,
                onFailGotoStageId: (r.on_fail_goto_stage_id as string) ?? null,
                parallelGroup: (r.parallel_group as number) ?? null,
                standardMinutesPerUnit: (r.standard_minutes_per_unit as number) ?? null,
                standardCostPerUnit: (r.standard_cost_per_unit as number) ?? null,
            })),
        legacyRuleCount: rows.filter((r) => r.mode !== 'included').length,
    };
}

/**
 * Writes the whole list in one transaction, positions taken from array order.
 *
 * Not a row-by-row save: UNIQUE(route_id, step_no) is not deferrable, so
 * reordering from the client would have to pass through colliding positions,
 * and a route left half-written builds the wrong chain for every case started
 * afterwards. The RPC also refuses an empty list -- a route with no steps
 * silently falls back to the entire global chain.
 */
export async function saveRouteSteps(routeId: string, steps: RouteStep[]): Promise<number> {
    const { data, error } = await supabase.rpc('save_route_steps', {
        p_route_id: routeId,
        p_steps: steps.map((s) => ({
            stage_id: s.stageId,
            name_override: s.nameOverride,
            variant_label: s.variantLabel,
            allowed_roles: s.allowedRoles,
            driven_by: s.drivenBy,
            condition: s.condition,
            execution: s.executionOverride,
            supplier_id: s.supplierOverride,
            advance_mode: s.advanceMode,
            on_fail_goto_stage_id: s.onFailGotoStageId,
            parallel_group: s.parallelGroup,
            standard_minutes_per_unit: s.standardMinutesPerUnit,
            standard_cost_per_unit: s.standardCostPerUnit,
        })),
    });

    if (error) throw ErrorHandler.handle(error, 'saveRouteSteps');
    return data as number;
}

/**
 * The live preview of what a case on this route will actually walk. The same
 * function the job materialiser uses, so the editor can never show a chain
 * that differs from the one production will build.
 */
export async function getEffectiveRouteStages(
    routeId: string,
    context: Record<string, unknown> = {},
): Promise<EffectiveRouteStage[]> {
    const { data, error } = await supabase.rpc('get_effective_route_stages', {
        p_route_id: routeId,
        p_context: context,
    });

    if (error) throw ErrorHandler.handle(error, 'getEffectiveRouteStages');

    return ((data || []) as Record<string, unknown>[]).map((r) => ({
        seq: r.seq as number,
        stageId: r.stage_id as string,
        stageCode: r.stage_code as string,
        nameAr: r.name_ar as string,
        nameOverride: (r.name_override as string) ?? null,
        variantLabel: (r.variant_label as string) ?? null,
        allowedRoles: (r.allowed_roles as string[]) ?? [],
        drivenBy: (r.driven_by as DrivenBy) ?? 'my_tasks',
        execution: r.execution as Execution,
        supplierId: (r.supplier_id as string) ?? null,
        isQcGate: r.is_qc_gate as boolean,
        isBatchStage: r.is_batch_stage as boolean,
        parallelGroup: (r.parallel_group as number) ?? null,
        advanceMode: r.advance_mode as AdvanceMode,
        onFailGotoStageId: (r.on_fail_goto_stage_id as string) ?? null,
        standardMinutesPerUnit: (r.standard_minutes_per_unit as number) ?? null,
        standardCostPerUnit: (r.standard_cost_per_unit as number) ?? null,
        requiredFields: (r.required_fields as string[]) ?? [],
        appliesWhen: (r.applies_when as Record<string, unknown>) ?? null,
    }));
}

export interface ServiceRouteLink {
    id: string;
    name: string;
    catalogRouteKind: 'production' | 'add_on' | 'logistics' | null;
    catalogRouteId: string | null;
    catalogTryInRouteId: string | null;
    routeId: string | null;
    familyId: string | null;
    familyName: string | null;
    familyRouteId: string | null;
}

/** Every service and which route it is mapped to, for the linking panel. */
export async function getServicesForRouting(): Promise<ServiceRouteLink[]> {
    const { data, error } = await supabase
        .from('services')
        .select(`
            id,
            name,
            route_id,
            catalog_route_kind,
            catalog_route_id,
            catalog_try_in_route_id,
            family_id,
            service_families:family_id (
                id,
                name_ar,
                default_route_id
            )
        `)
        .eq('is_active', true)
        .order('name', { ascending: true });

    if (error) throw ErrorHandler.handle(error, 'getServicesForRouting');

    interface ServiceRoutingRow {
        id: string;
        name: string;
        route_id: string | null;
        catalog_route_kind: ServiceRouteLink['catalogRouteKind'];
        catalog_route_id: string | null;
        catalog_try_in_route_id: string | null;
        family_id: string | null;
        service_families: {
            id: string;
            name_ar: string;
            default_route_id: string | null;
        } | null;
    }

    const rows = (data || []) as unknown as ServiceRoutingRow[];
    return rows.map((r) => ({
        id: r.id,
        name: r.name,
        routeId: r.route_id ?? null,
        catalogRouteKind: r.catalog_route_kind ?? null,
        catalogRouteId: r.catalog_route_id ?? null,
        catalogTryInRouteId: r.catalog_try_in_route_id ?? null,
        familyId: r.family_id ?? null,
        familyName: r.service_families ? r.service_families.name_ar : null,
        familyRouteId: r.service_families ? (r.service_families.default_route_id ?? null) : null,
    }));
}

export async function setServiceRoute(serviceId: string, routeId: string, linked: boolean): Promise<void> {
    const target = linked ? routeId : null;
    const update = isExplicitProductionRoute(routeId)
        ? { catalog_route_id: target, catalog_route_kind: 'production' as const,
            ...(linked && routeId === MIXED_TRY_IN_ROUTE_ID ? {} : { catalog_try_in_route_id: null }) }
        : { route_id: target };
    const { error } = await supabase
        .from('services')
        .update(update)
        .eq('id', serviceId);
    if (error) throw ErrorHandler.handle(error, 'setServiceRoute');
}

export async function setServiceTryInAvailability(serviceId: string, enabled: boolean): Promise<void> {
    const { error } = await supabase.from('services')
        .update({ catalog_try_in_route_id: enabled ? MIXED_TRY_IN_ROUTE_ID : null })
        .eq('id', serviceId)
        .eq('catalog_route_id', MIXED_TRY_IN_ROUTE_ID);
    if (error) throw ErrorHandler.handle(error, 'setServiceTryInAvailability');
}

export async function setFamilyRoute(familyId: string, routeId: string | null): Promise<void> {
    const { error } = await supabase
        .from('service_families')
        .update({ default_route_id: routeId })
        .eq('id', familyId);
    if (error) throw ErrorHandler.handle(error, 'setFamilyRoute');
}

// ─── Live queues ─────────────────────────────────────────────────────────

/**
 * production_stage_runs has TWO foreign keys into production_stages --
 * stage_id and on_fail_goto_stage_id -- so the embed must name the column it
 * means. Left implicit, PostgREST refuses the whole query with "more than one
 * relationship was found", which is what emptied the board and My Tasks.
 *
 * This is a PostgREST select string, not SQL: no comments allowed inside it.
 */
const RUN_CARD_SELECT = `
    id, job_id, stage_id, seq, execution, advance_mode, status, blocked_reason,
    queued_at, started_at, units_in, assignee_id, supplier_id, rework_of,
    variant_label, name_override, allowed_roles, driven_by, doctor_approved_at, failure_cause_code, units_passed, qc_followup_run_id, notes, on_fail_goto_stage_id, is_supplier_replacement,
    production_stages:stage_id ( code, name_ar ),
    users:assignee_id ( name ),
    suppliers:supplier_id ( name ),
    production_jobs (
        order_id, route_id, priority, due_at, status,
        orders (
            case_id, patient_name, shade, instructions, design_url, design_qc_revision_id, stl_url,
            images_url, delivery_date, status, production_status, is_deleted, supplier_id, route_override_id,
            doctors ( name, lab_instructions ),
            production_doctor_waits ( reason, started_at, ended_at ),
            order_items ( product_type, teeth_numbers )
        )
    )
`;

/* eslint-disable @typescript-eslint/no-explicit-any */
function toCard(r: any): StageRunCard {
    const job = r.production_jobs || {};
    const order = job.orders || {};
    const wait = order.production_doctor_waits?.find((entry: { ended_at: string | null }) => !entry.ended_at);
    const items = (order.order_items || []) as { product_type: string; teeth_numbers: unknown }[];

    return {
        id: r.id,
        jobId: r.job_id,
        routeId: job.route_id,
        doctorApprovedAt: r.doctor_approved_at ?? null,
        doctorWait: wait ? { reason: wait.reason, startedAt: wait.started_at } : undefined,
        failedPhysicalQc: isExplicitProductionRoute(job.route_id) && job.status === 'blocked'
            && r.production_stages?.code === 'qc' && r.status === 'done' && !r.units_passed && !r.qc_followup_run_id
            ? r.failure_cause_code ?? undefined : undefined,
        reworkReason: job.route_id === MIXED_TRY_IN_ROUTE_ID && r.rework_of ? r.notes ?? undefined : undefined,
        reprintsFailedUnits: r.production_stages?.code === 'printing' && r.execution === 'internal' && !r.on_fail_goto_stage_id,
        orderId: job.order_id,
        caseId: order.case_id ?? '—',
        doctorName: order.doctors?.name ?? '—',
        doctorLabInstructions: order.doctors?.lab_instructions ?? null,
        patientName: order.patient_name ?? '—',
        shade: order.shade ?? null,
        instructions: order.instructions ?? null,
        designUrl: order.design_url ?? null,
        designRevisionId: order.design_qc_revision_id ?? null,
        stlUrl: order.stl_url ?? null,
        imagesUrl: order.images_url ?? null,
        deliveryDate: order.delivery_date ?? null,
        priority: job.priority ?? 'Normal',
        stageId: r.stage_id,
        stageCode: r.production_stages?.code ?? '',
        // The route's name for the step wins, so "الطباعة" can read
        // "طباعة الواكس" on the route that prints wax.
        stageNameAr: r.name_override || (r.production_stages?.name_ar ?? ''),
        variantLabel: r.variant_label ?? null,
        allowedRoles: (r.allowed_roles as string[]) ?? [],
        // From the RUN, not the catalogue: the route's answer was frozen here
        // at materialisation, and the same stage answers differently by route.
        drivenBy: (r.driven_by as DrivenBy) ?? 'my_tasks',
        seq: r.seq,
        execution: r.execution,
        advanceMode: r.advance_mode,
        status: r.status,
        blockedReason: r.blocked_reason ?? null,
        queuedAt: r.queued_at ?? null,
        startedAt: r.started_at ?? null,
        unitsIn: r.units_in ?? 0,
        assigneeId: r.assignee_id ?? null,
        assigneeName: r.users?.name ?? null,
        supplierId: r.supplier_id || (!r.is_supplier_replacement ? order.supplier_id : null) || null,
        isSupplierReplacement: r.is_supplier_replacement === true,
        previousSupplierId: r.is_supplier_replacement ? order.supplier_id : undefined,
        supplierName: r.suppliers?.name ?? null,
        isRework: Boolean(r.rework_of),
        teeth: items.flatMap((i) =>
            Array.isArray(i.teeth_numbers) ? (i.teeth_numbers as string[]) : []),
        services: items.map((i) => i.product_type).filter(Boolean),
    };
}
/* eslint-enable @typescript-eslint/no-explicit-any */

/** Everything currently on the floor, for the board. */
export async function getOpenStageRuns(includeFailedQc = false): Promise<StageRunCard[]> {
    const { data, error } = await supabase
        .from('production_stage_runs')
        .select(RUN_CARD_SELECT)
        .or(includeFailedQc
            ? 'status.in.(ready,in_progress,waiting_external),and(status.eq.done,units_passed.eq.0,failure_cause_code.not.is.null)'
            : 'status.in.(ready,in_progress,waiting_external)')
        .is('production_jobs.orders.production_doctor_waits.ended_at', null)
        .order('seq', { ascending: true })
        .order('queued_at', { ascending: true });

    if (error) throw ErrorHandler.handle(error, 'getOpenStageRuns');
    return (data || [])
        /* eslint-disable @typescript-eslint/no-explicit-any */
        .filter((r: any) => {
            const order = r.production_jobs?.orders;
            if (!order) return true;
            if (order.is_deleted) return false;
            if (order.production_status === 'final_delivered') {
                return false;
            }
            if (isExternalLabOrder(order, r.production_jobs?.route_id)) {
                return false;
            }
            return true;
        })
        .map(toCard)
        .filter(run => run.status !== 'done' || run.failedPhysicalQc);
}

/**
 * The technician's queue. Pull, not push: deliberately NOT filtered by
 * assignee, because anyone qualified may take the next case. Work already in
 * this user's hands floats to the top so they finish it before starting more.
 *
 * THREE FILTERS, AND EACH IS A RULE, NOT A PREFERENCE:
 *
 *   execution = 'internal'    an external run is worked on the vendor screen.
 *
 *   drivenBy = 'my_tasks'     plan rule 4 -- every stage has exactly one screen
 *                             that advances it. Design is driven by the
 *                             designer's own dashboard, which already starts
 *                             and completes the run; showing it here too would
 *                             be double entry against the same run.
 *
 *   allowedRoles             the route's own answer to "who does this step".
 *                             Empty means anyone on production, which is the
 *                             default and stays the common case.
 *
 * The role comes from the users row rather than a parameter so the nav badge
 * and this list can never disagree about what is in the queue -- a badge that
 * counts eight while the screen shows three is how people stop trusting the
 * menu.
 */
export async function getMyTasks(userId: string, includeFailedQc = false, openRuns?: StageRunCard[]): Promise<StageRunCard[]> {
    const [runs, { data: me }] = await Promise.all([
        openRuns ?? getOpenStageRuns(includeFailedQc),
        supabase.from('users').select('role').eq('id', userId).maybeSingle(),
    ]);

    const myRole = (me?.role as string) ?? '';

    // RULE 4: In qc_gate stages, prevent self-inspection if other qualified staff exist.
    const disallowedRunIds = new Set<string>();
    const qcReadyRuns = runs.filter(r => r.advanceMode === 'qc_gate' && r.status === 'ready' && !isExplicitProductionRoute(r.routeId)
        && (myRole !== 'coordinator' || r.allowedRoles.includes(myRole)));
    if (qcReadyRuns.length > 0) {
        const { count: otherTechCount } = await supabase
            .from('users')
            .select('id', { count: 'exact', head: true })
            .in('role', ['technician', 'production_manager'])
            .neq('id', userId);

        if ((otherTechCount ?? 0) > 0) {
            const jobIds = Array.from(new Set(qcReadyRuns.map((r) => r.jobId)));
            const { data: prevRuns } = await supabase
                .from('production_stage_runs')
                .select('job_id, seq, assignee_id')
                .in('job_id', jobIds)
                .eq('status', 'done');

            if (prevRuns && prevRuns.length > 0) {
                for (const qr of qcReadyRuns) {
                    const matchingPrevs = prevRuns
                        .filter((p) => p.job_id === qr.jobId && p.seq < qr.seq)
                        .sort((a, b) => b.seq - a.seq);
                    if (matchingPrevs.length > 0 && matchingPrevs[0].assignee_id === userId) {
                        disallowedRunIds.add(qr.id);
                    }
                }
            }
        }
    }

    return runs
        .filter((r) => r.execution === 'internal')
        .filter((r) => r.drivenBy === 'my_tasks')
        .filter((r) => !r.doctorWait)
        .filter((r) => includeFailedQc || myRole === 'coordinator' || !r.failedPhysicalQc)
        .filter((r) => myRole === 'coordinator' || r.allowedRoles.length === 0 || r.allowedRoles.includes(myRole))
        .filter(r => myRole === 'coordinator' || !disallowedRunIds.has(r.id))
        .map(r => myRole === 'coordinator'
            ? { ...r, canExecute: r.allowedRoles.includes(myRole) && !disallowedRunIds.has(r.id) }
            : r)
        .sort((a, b) => {
            const mine = (r: StageRunCard) =>
                r.status === 'in_progress' && r.assigneeId === userId ? 0 : 1;
            if (mine(a) !== mine(b)) return mine(a) - mine(b);

            const urgent = (r: StageRunCard) => (r.priority === 'Urgent' ? 0 : 1);
            if (urgent(a) !== urgent(b)) return urgent(a) - urgent(b);

            const due = (r: StageRunCard) => r.deliveryDate ?? '9999-12-31';
            if (due(a) !== due(b)) return due(a) < due(b) ? -1 : 1;

            return (a.queuedAt ?? '') < (b.queuedAt ?? '') ? -1 : 1;
        });
}

export function isExternalWorkReady(run: StageRunCard): boolean {
    return !run.doctorWait && run.execution === 'external' && run.status === 'ready' && run.drivenBy !== 'order_status';
}

// ─── The two taps ────────────────────────────────────────────────────────

export async function startStageRun(runId: string, machineId?: string) {
    const { data, error } = await supabase.rpc('start_stage_run', {
        p_run_id: runId,
        p_machine_id: machineId ?? null,
    });
    if (error) throw ErrorHandler.handle(error, 'startStageRun');
    return data;
}

export async function completeStageRun(
    runId: string,
    opts: {
        unitsPassed?: number;
        unitsFailed?: number;
        causeCode?: string;
        notes?: string;
        batchGroupId?: string;
    } = {},
) {
    const { data, error } = await supabase.rpc('complete_stage_run', {
        p_run_id: runId,
        p_units_passed: opts.unitsPassed ?? null,
        p_units_failed: opts.unitsFailed ?? 0,
        p_cause_code: opts.causeCode ?? null,
        p_notes: opts.notes ?? null,
        p_batch_group: opts.batchGroupId ?? null,
    });
    if (error) throw ErrorHandler.handle(error, 'completeStageRun');
    return data;
}

export async function blockStageRun(runId: string, reason: BlockReason, notes?: string) {
    const { data, error } = await supabase.rpc('block_stage_run', {
        p_run_id: runId,
        p_reason: reason,
        p_notes: notes ?? null,
    });
    if (error) throw ErrorHandler.handle(error, 'blockStageRun');
    return data;
}

export async function materializeJob(orderId: string, routeId?: string): Promise<string> {
    const { data, error } = await supabase.rpc('materialize_job_from_route', {
        p_order_id: orderId,
        p_route_id: routeId ?? null,
    });
    if (error) throw ErrorHandler.handle(error, 'materializeJob');
    return data as string;
}

export async function reassignOrderRoute(orderId: string, newRouteId: string, notes?: string): Promise<string> {
    const { data, error } = await supabase.rpc('reassign_order_route', {
        p_order_id: orderId,
        p_new_route_id: newRouteId,
        p_notes: notes ?? null,
    });
    if (error) throw ErrorHandler.handle(error, 'reassignOrderRoute');
    return data as string;
}

// ─── External work orders ────────────────────────────────────────────────

export interface ExternalWorkOrderRow {
    canEditMixedPrice?: boolean;
    id: string;
    stageRunId: string;
    orderId?: string;
    routeId?: string;
    repairReason?: string;
    supplierId: string;
    supplierName: string;
    caseId: string;
    doctorName: string;
    stageNameAr: string;
    units: number;
    sentAt: string | null;
    expectedReturnAt: string | null;
    returnedAt: string | null;
    agreedCost: number | null;
    invoiceRef: string | null;
    status: string;
}

export async function getSentExternalCaseIds(): Promise<string[]> {
    const { data, error } = await supabase.from('external_work_orders')
        .select('stage_run_id, production_stage_runs(production_jobs(order_id, route_id, orders(supplier_id, route_override_id)))')
        .eq('status', 'sent');
    if (error) throw ErrorHandler.handle(error, 'getSentExternalCaseIds');
    const rows = (data ?? []) as unknown as {
        stage_run_id: string;
        production_stage_runs: {
            production_jobs: {
                order_id: string;
                route_id?: string | null;
                orders?: { supplier_id?: string | null; route_override_id?: string | null } | null;
            } | null;
        } | null;
    }[];
    return rows
        .filter(row => !isExternalLabOrder(row.production_stage_runs?.production_jobs?.orders, row.production_stage_runs?.production_jobs?.route_id))
        .map(row => row.production_stage_runs?.production_jobs?.order_id ?? row.stage_run_id);
}

export async function getExternalWorkOrders(onlyOpen = true, supplierId?: string): Promise<ExternalWorkOrderRow[]> {
    let query = supabase
        .from('external_work_orders')
        .select(`
            id, stage_run_id, supplier_id, units, sent_at, expected_return_at,
            returned_at, agreed_cost, invoice_ref, status,
            suppliers ( name ),
            production_stage_runs ( name_override, rework_of, notes, is_supplier_replacement,
                production_stages:stage_id ( name_ar ),
                production_jobs ( order_id, route_id, active_supplier_quote_run_id, orders ( id, case_id, doctors ( name ) ) )
            )
        `)
        .order('sent_at', { ascending: false });

    if (onlyOpen) query = query.eq('status', 'sent');
    if (supplierId) query = query.eq('supplier_id', supplierId);

    const { data, error } = await query;
    if (error) throw ErrorHandler.handle(error, 'getExternalWorkOrders');

    /* eslint-disable @typescript-eslint/no-explicit-any */
    return ((data || []) as any[]).map((r) => ({
        id: r.id,
        stageRunId: r.stage_run_id,
        routeId: r.production_stage_runs?.production_jobs?.route_id,
        repairReason: r.production_stage_runs?.production_jobs?.route_id === MIXED_TRY_IN_ROUTE_ID &&
            r.production_stage_runs?.rework_of ? r.production_stage_runs?.notes ?? undefined : undefined,
        canEditMixedPrice: usesPrivateProductionQuote(r.production_stage_runs?.production_jobs?.route_id) &&
            (r.production_stage_runs.production_jobs.active_supplier_quote_run_id
                ? r.production_stage_runs.production_jobs.active_supplier_quote_run_id === r.stage_run_id
                : !r.production_stage_runs.rework_of),
        orderId: r.production_stage_runs?.production_jobs?.order_id || r.production_stage_runs?.production_jobs?.orders?.id || undefined,
        supplierId: r.supplier_id,
        supplierName: r.suppliers?.name ?? '—',
        caseId: r.production_stage_runs?.production_jobs?.orders?.case_id ?? '—',
        doctorName: r.production_stage_runs?.production_jobs?.orders?.doctors?.name ?? '—',
        stageNameAr: r.production_stage_runs?.name_override ?? r.production_stage_runs?.production_stages?.name_ar ?? '—',
        units: r.units,
        sentAt: r.sent_at,
        expectedReturnAt: r.expected_return_at,
        returnedAt: r.returned_at,
        agreedCost: r.agreed_cost,
        invoiceRef: r.invoice_ref,
        status: r.status,
    }));
    /* eslint-enable @typescript-eslint/no-explicit-any */
}

export async function sendExternalWorkOrder(
    runId: string,
    opts: { supplierId?: string; expectedReturnAt?: string; agreedCost?: number; notes?: string } = {},
): Promise<string> {
    const { data, error } = await supabase.rpc('send_external_work_order', {
        p_run_id: runId,
        p_supplier_id: opts.supplierId ?? null,
        p_expected: opts.expectedReturnAt ?? null,
        p_agreed_cost: opts.agreedCost ?? null,
        p_notes: opts.notes ?? null,
    });
    if (error) throw ErrorHandler.handle(error, 'sendExternalWorkOrder');
    return data as string;
}

export async function receiveExternalWorkOrder(
    workOrderId: string,
    opts: { returnedAt?: string; agreedCost?: number; invoiceRef?: string; unitsOk?: number } = {},
) {
    const { data, error } = await supabase.rpc('receive_external_work_order', {
        p_wo_id: workOrderId,
        p_returned_at: opts.returnedAt ?? null,
        p_agreed_cost: opts.agreedCost ?? null,
        p_invoice_ref: opts.invoiceRef ?? null,
        p_units_ok: opts.unitsOk ?? null,
    });
    if (error) throw ErrorHandler.handle(error, 'receiveExternalWorkOrder');
    return data;
}

/**
 * Phase D5: Record an external lab defect settlement/deduction.
 * Automatically deducts the amount from the supplier's balance (via adjustments)
 * and logs the financial obligation settlement row.
 */
export async function recordExternalWorkOrderSettlement(params: {
    workOrderId: string;
    stageRunId: string;
    orderId?: string;
    supplierId: string;
    deductionAmount: number;
    reason: string;
    caseId?: string;
    stageNameAr?: string;
}): Promise<void> {
    const today = new Date().toISOString().split('T')[0];
    const notes = `تسوية عيب تصنيع خطوة خارجية - حالة #${params.caseId ?? ''} (${params.stageNameAr ?? ''}): ${params.reason}`;

    // 1. Record adjustment for supplier balance and statements (charge = deduction from supplier)
    const { error: adjErr } = await supabase.from('adjustments').insert({
        entity_type: 'supplier',
        entity_id: params.supplierId,
        amount: params.deductionAmount,
        type: 'charge',
        date: today,
        reason: notes,
    });
    if (adjErr) throw ErrorHandler.handle(adjErr, 'recordExternalWorkOrderSettlement:adjustment');

    // 2. If orderId exists, record financial obligation settlement
    if (params.orderId) {
        await supabase.from('financial_obligations').insert({
            order_id: params.orderId,
            stage_run_id: params.stageRunId,
            entity_type: 'external_lab',
            entity_id: params.supplierId,
            direction: 'receivable',
            trigger_type: 'external_lab_issue_settlement',
            trigger_status: 'settled',
            trigger_date: today,
            due_date: today,
            gross_amount: params.deductionAmount,
            adjustment_amount: 0,
            net_amount: params.deductionAmount,
            status: 'unpaid',
            source: 'order',
            notes,
            metadata: {
                work_order_id: params.workOrderId,
                reason: params.reason,
            },
        }).then(({ error }) => {
            if (error) console.warn('[production] non-blocking financial_obligations insert error:', error);
        });
    }
}

// ─── Shadow readiness ────────────────────────────────────────────────────

export interface ShadowRow {
    orderId: string;
    caseId: string;
    actualStatus: string | null;
    computedStatus: string | null;
    agrees: boolean;
}

export interface ShadowSummary {
    total: number;
    agreeing: number;
    disagreeing: number;
    /** NULL when nothing has been compared yet — never a flattering 100%. */
    agreementPct: number | null;
    flagEnabled: boolean;
}

export async function getShadowSummary(): Promise<ShadowSummary> {
    const { data, error } = await supabase.rpc('get_production_shadow_summary');
    if (error) throw ErrorHandler.handle(error, 'getShadowSummary');
    return data as ShadowSummary;
}

/**
 * Puts a case into the new pipeline. Splits it into one job per route, so an
 * order carrying two different services becomes two chains. Idempotent.
 */
export async function startProduction(orderId: string) {
    const { data, error } = await supabase.rpc('start_production_for_order', {
        p_order_id: orderId,
    });
    if (error) throw ErrorHandler.handle(error, 'startProduction');
    return data as {
        orderId: string; jobIds: string[]; jobCount?: number; alreadyStarted?: boolean;
    };
}

export async function getShadowReport(): Promise<ShadowRow[]> {
    const { data, error } = await supabase.rpc('get_production_shadow_report');
    if (error) throw ErrorHandler.handle(error, 'getShadowReport');

    /* eslint-disable @typescript-eslint/no-explicit-any */
    return ((data || []) as any[]).map((r) => ({
        orderId: r.order_id,
        caseId: r.case_id,
        actualStatus: r.actual_status,
        computedStatus: r.computed_status,
        agrees: r.agrees,
    }));
    /* eslint-enable @typescript-eslint/no-explicit-any */
}

export interface ActiveOrderStage {
    orderId: string;
    stageId: string;
    stageCode: string;
    stageName: string;
    status: StageRunStatus;
    since: string | null;
}

export async function getActiveStagesForOrders(orderIds: string[]): Promise<Record<string, ActiveOrderStage>> {
    if (!orderIds || orderIds.length === 0) return {};

    const { data, error } = await supabase
        .from('production_stage_runs')
        .select(`
            id, status, queued_at, started_at, completed_at, name_override, failure_cause_code, units_passed, qc_followup_run_id,
            production_stages:stage_id ( id, code, name_ar ),
            production_jobs!inner (
                order_id, route_id, status,
                orders ( production_status, is_deleted, production_doctor_waits ( started_at, ended_at ) )
            )
        `)
        .or('status.in.(ready,in_progress,waiting_external),and(status.eq.done,units_passed.eq.0,failure_cause_code.not.is.null)')
        .is('production_jobs.orders.production_doctor_waits.ended_at', null)
        .in('production_jobs.order_id', orderIds);

    if (error) {
        console.error('Error fetching active stages for orders:', error);
        return {};
    }

    /* eslint-disable @typescript-eslint/no-explicit-any */
    const result: Record<string, ActiveOrderStage> = {};
    for (const row of (data as any[]) || []) {
        const orderId = row.production_jobs?.order_id;
        if (!orderId) continue;
        const order = row.production_jobs?.orders;
        if (order?.is_deleted) continue;
        if (order?.production_status === 'final_delivered') {
            continue;
        }
        const stage = row.production_stages;
        const failed = row.status === 'done' && !row.qc_followup_run_id && row.production_jobs?.status === 'blocked' &&
            isExplicitProductionRoute(row.production_jobs?.route_id) && stage?.code === 'qc';
        if (row.status === 'done' && !failed) continue;
        const wait = order?.production_doctor_waits?.[0];
        const stageName = wait ? 'On Hold · انتظار الطبيب' : failed ? 'متوقفة بعد رسوب الفحص' : row.name_override || stage?.name_ar || '';
        const since = wait?.started_at || (failed ? row.completed_at : row.started_at || row.queued_at) || null;
        if (!result[orderId] || row.status === 'in_progress') {
            result[orderId] = {
                orderId,
                stageId: stage?.id || '',
                stageCode: wait ? 'doctor_input_wait' : stage?.code || '',
                stageName,
                status: failed ? 'failed' : row.status,
                since,
            };
        }
    }
    /* eslint-enable @typescript-eslint/no-explicit-any */
    return result;
}

export type MixedTryInDoctorAction = 'approve' | 'request_design_change' | 'reprint';

export async function recordMixedTryInDoctorAction(runId: string, action: MixedTryInDoctorAction, notes?: string) {
    const { error } = await supabase.rpc('mixed_try_in_doctor_action', { p_run: runId, p_action: action, p_notes: notes ?? null });
    if (error) throw ErrorHandler.handle(error, 'recordMixedTryInDoctorAction');
}

export async function setProductionDoctorWait(orderId: string, waiting: boolean, reason?: string) {
    const { error } = await supabase.rpc('set_production_doctor_wait', { p_order: orderId, p_wait: waiting, p_reason: reason ?? null });
    if (error) throw ErrorHandler.handle(error, 'setProductionDoctorWait');
}

export async function getOpenDoctorWaits() {
    const { data, error } = await supabase.from('production_doctor_waits')
        .select('order_id, reason, started_at, orders!inner(case_id, patient_name, supplier_id, route_override_id, doctors(name))')
        .is('ended_at', null)
        .not('orders.is_deleted', 'is', true)
        .not('orders.is_archived', 'is', true)
        .neq('orders.production_status', 'final_delivered')
        .order('started_at')
        .overrideTypes<{
            order_id: string;
            reason: string;
            started_at: string;
            orders: { case_id: string; patient_name: string; supplier_id: string | null; route_override_id: string | null; doctors: { name: string } | null };
        }[], { merge: false }>();
    if (error) throw ErrorHandler.handle(error, 'getOpenDoctorWaits');
    return (data ?? []).filter(row => !isExternalLabOrder(row.orders));
}

export async function getPhysicalQcFailures(startDate?: string, endDate?: string) {
    let query = supabase.from('production_stage_runs')
        .select('id, name_override, units_failed, failure_cause_code, completed_at, qc_followup_run_id, production_stages!stage_id!inner(code), production_jobs!inner(route_id, orders!inner(id, case_id, patient_name, designer_id, supplier_id))')
        .eq('production_stages.code', 'qc')
        .eq('production_jobs.route_id', MIXED_TRY_IN_ROUTE_ID)
        .not('production_jobs.orders.is_deleted', 'is', true)
        .eq('status', 'done').gt('units_failed', 0).not('completed_at', 'is', null)
        .order('completed_at', { ascending: false });
    if (startDate) query = query.gte('completed_at', startDate);
    if (endDate) query = query.lte('completed_at', endDate);
    const { data, error } = await query.overrideTypes<{
        id: string;
        name_override: string | null;
        units_failed: number;
        failure_cause_code: string | null;
        completed_at: string;
        qc_followup_run_id: string | null;
        production_jobs: { orders: { id: string; case_id: string; patient_name: string; designer_id: string | null; supplier_id: string | null } };
    }[], { merge: false }>();
    if (error) throw ErrorHandler.handle(error, 'getPhysicalQcFailures');
    return data ?? [];
}

export async function getProductionCaseTimes(orderId: string) {
    const { data, error } = await supabase.rpc('production_case_times', { p_order: orderId }).maybeSingle();
    if (error) throw ErrorHandler.handle(error, 'getProductionCaseTimes');
    return data as { design_minutes: number; production_minutes: number; doctor_minutes: number } | null;
}

export type MixedPhysicalQcAction = 'retry' | 'bypass' | 'return_design' | 'return_lab' | 'replace_lab';

export async function recordMixedPhysicalQcAction(runId: string, action: MixedPhysicalQcAction, reason: string) {
    const { error } = await supabase.rpc('mixed_physical_qc_action', { p_run: runId, p_action: action, p_reason: reason });
    if (error) throw ErrorHandler.handle(error, 'recordMixedPhysicalQcAction');
}

export async function getOrderProductionQuote(orderId: string) {
    const { data, error } = await supabase.rpc('get_order_production_quote', { p_order: orderId }).maybeSingle();
    if (error) throw ErrorHandler.handle(error, 'getOrderProductionQuote');
    return data as { estimated: number | null; agreed: number | null } | null;
}

export async function getMixedTryInPrice(runId: string, supplierId?: string) {
    const { data, error } = await supabase.rpc('get_mixed_try_in_price', { p_run: runId, p_supplier: supplierId ?? null });
    if (error) throw ErrorHandler.handle(error, 'getMixedTryInPrice');
    return data as number | null;
}

export async function updateMixedTryInPrice(runId: string, amount: number, reason: string) {
    const { error } = await supabase.rpc('update_mixed_try_in_price', { p_run: runId, p_amount: amount, p_reason: reason });
    if (error) throw ErrorHandler.handle(error, 'updateMixedTryInPrice');
}
