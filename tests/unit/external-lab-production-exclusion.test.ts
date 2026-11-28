import { beforeEach, describe, expect, it, vi } from 'vitest';

const mockStageRuns = [
    {
        id: 'run-internal',
        job_id: 'job-internal',
        stage_id: 'stage-design',
        seq: 10,
        execution: 'internal',
        advance_mode: 'manual',
        status: 'ready',
        blocked_reason: null,
        queued_at: '2026-11-28T13:00:00Z',
        started_at: null,
        units_in: 1,
        assignee_id: null,
        supplier_id: null,
        rework_of: null,
        variant_label: null,
        name_override: null,
        allowed_roles: [],
        driven_by: 'my_tasks',
        doctor_approved_at: null,
        failure_cause_code: null,
        units_passed: null,
        qc_followup_run_id: null,
        notes: null,
        on_fail_goto_stage_id: null,
        is_supplier_replacement: false,
        production_stages: { code: 'design', name_ar: 'التصميم' },
        users: null,
        suppliers: null,
        production_jobs: {
            order_id: 'order-internal',
            route_id: 'route-internal',
            priority: 'Normal',
            due_at: null,
            status: 'queued',
            orders: {
                case_id: 'INT-001',
                patient_name: 'Internal Patient',
                shade: 'A1',
                instructions: null,
                design_url: null,
                design_qc_revision_id: null,
                stl_url: null,
                images_url: null,
                delivery_date: '2026-11-30',
                status: 'New Case',
                production_status: 'not_started',
                is_deleted: false,
                supplier_id: null,
                route_override_id: null,
                doctors: { name: 'Dr. Internal', lab_instructions: null },
                production_doctor_waits: [],
                order_items: [],
            },
        },
    },
    {
        id: 'run-external-lab',
        job_id: 'job-external-lab',
        stage_id: 'stage-design',
        seq: 10,
        execution: 'internal',
        advance_mode: 'manual',
        status: 'ready',
        blocked_reason: null,
        queued_at: '2026-11-28T13:05:00Z',
        started_at: null,
        units_in: 1,
        assignee_id: null,
        supplier_id: null,
        rework_of: null,
        variant_label: null,
        name_override: null,
        allowed_roles: [],
        driven_by: 'my_tasks',
        doctor_approved_at: null,
        failure_cause_code: null,
        units_passed: null,
        qc_followup_run_id: null,
        notes: null,
        on_fail_goto_stage_id: null,
        is_supplier_replacement: false,
        production_stages: { code: 'design', name_ar: 'التصميم' },
        users: null,
        suppliers: null,
        production_jobs: {
            order_id: 'order-external-lab',
            route_id: 'route-internal',
            priority: 'Normal',
            due_at: null,
            status: 'queued',
            orders: {
                case_id: '2035-261127-540',
                patient_name: 'External Patient',
                shade: 'A2',
                instructions: null,
                design_url: null,
                design_qc_revision_id: null,
                stl_url: null,
                images_url: null,
                delivery_date: '2026-11-30',
                status: 'Under Production',
                production_status: 'in_production',
                is_deleted: false,
                supplier_id: 'supplier-harmony',
                route_override_id: null,
                doctors: { name: 'Dr. External', lab_instructions: null },
                production_doctor_waits: [],
                order_items: [],
            },
        },
    },
    {
        id: 'run-mixed-tryin',
        job_id: 'job-mixed-tryin',
        stage_id: 'stage-milling',
        seq: 20,
        execution: 'internal',
        advance_mode: 'manual',
        status: 'ready',
        blocked_reason: null,
        queued_at: '2026-11-28T13:10:00Z',
        started_at: null,
        units_in: 1,
        assignee_id: null,
        supplier_id: null,
        rework_of: null,
        variant_label: null,
        name_override: null,
        allowed_roles: [],
        driven_by: 'my_tasks',
        doctor_approved_at: null,
        failure_cause_code: null,
        units_passed: null,
        qc_followup_run_id: null,
        notes: null,
        on_fail_goto_stage_id: null,
        is_supplier_replacement: false,
        production_stages: { code: 'milling', name_ar: 'التفريز' },
        users: null,
        suppliers: null,
        production_jobs: {
            order_id: 'order-mixed-tryin',
            route_id: 'ba100000-0000-4000-8000-000000000001',
            priority: 'Normal',
            due_at: null,
            status: 'active',
            orders: {
                case_id: 'MIX-001',
                patient_name: 'Mixed Patient',
                shade: 'A1',
                instructions: null,
                design_url: null,
                design_qc_revision_id: null,
                stl_url: null,
                images_url: null,
                delivery_date: '2026-11-30',
                status: 'Under Production',
                production_status: 'in_production',
                is_deleted: false,
                supplier_id: 'supplier-harmony',
                route_override_id: 'ba100000-0000-4000-8000-000000000001',
                doctors: { name: 'Dr. Mixed', lab_instructions: null },
                production_doctor_waits: [],
                order_items: [],
            },
        },
    },
];

const mockDoctorWaits = [
    {
        order_id: 'order-internal',
        reason: 'Waiting',
        started_at: '2026-11-28T13:00:00Z',
        orders: { case_id: 'INT-001', patient_name: 'Internal', supplier_id: null, route_override_id: null, doctors: { name: 'Dr. Internal' } },
    },
    {
        order_id: 'order-external-lab',
        reason: 'Waiting',
        started_at: '2026-11-28T13:05:00Z',
        orders: { case_id: '2035-261127-540', patient_name: 'External', supplier_id: 'supplier-harmony', route_override_id: null, doctors: { name: 'Dr. External' } },
    },
];

const mockExternalWorkOrders = [
    {
        stage_run_id: 'run-ext-wo',
        production_stage_runs: {
            production_jobs: {
                order_id: 'order-external-lab',
                route_id: 'route-internal',
                orders: { supplier_id: 'supplier-harmony', route_override_id: null },
            },
        },
    },
    {
        stage_run_id: 'run-mixed-wo',
        production_stage_runs: {
            production_jobs: {
                order_id: 'order-mixed-tryin',
                route_id: 'ba100000-0000-4000-8000-000000000001',
                orders: { supplier_id: 'supplier-harmony', route_override_id: 'ba100000-0000-4000-8000-000000000001' },
            },
        },
    },
];

vi.mock('../../src/lib/supabase', () => {
    const createBuilder = (table: string) => {
        const resultForTable = () => {
            if (table === 'production_stage_runs') return { data: mockStageRuns, error: null };
            if (table === 'production_doctor_waits') return { data: mockDoctorWaits, error: null };
            if (table === 'external_work_orders') return { data: mockExternalWorkOrders, error: null };
            if (table === 'users') return { data: { role: 'technician' }, error: null };
            return { data: [], error: null };
        };
        const builder: Record<string, unknown> = {
            select: () => builder,
            or: () => builder,
            is: () => builder,
            not: () => builder,
            neq: () => builder,
            eq: () => builder,
            in: () => builder,
            order: () => builder,
            maybeSingle: () => Promise.resolve(resultForTable()),
            overrideTypes: () => Promise.resolve(resultForTable()),
            then: (resolve: (val: unknown) => void) => Promise.resolve(resultForTable()).then(resolve),
        };
        return builder;
    };
    return {
        supabase: {
            from: (table: string) => createBuilder(table),
        },
    };
});

import {
    MIXED_TRY_IN_ROUTE_ID,
    getMyTasks,
    getOpenDoctorWaits,
    getOpenStageRuns,
    getSentExternalCaseIds,
    isExternalLabOrder,
} from '../../src/services/supabase/production';

describe('Production exclusion for external-lab orders', () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    it('identifies external-lab orders outside explicit reviewed routes', () => {
        expect(isExternalLabOrder({ supplier_id: 'sup-1', route_override_id: null })).toBe(true);
        expect(isExternalLabOrder({ supplier_id: null, route_override_id: null })).toBe(false);
        expect(isExternalLabOrder({ supplier_id: 'sup-1', route_override_id: MIXED_TRY_IN_ROUTE_ID })).toBe(false);
    });

    it('excludes external-lab orders from getOpenStageRuns (Production board & counters)', async () => {
        const runs = await getOpenStageRuns();
        expect(runs.map(r => r.orderId)).toEqual(['order-internal', 'order-mixed-tryin']);
    });

    it('excludes external-lab orders from getMyTasks', async () => {
        const tasks = await getMyTasks('tech-1');
        expect(tasks.map(t => t.orderId)).toEqual(['order-internal', 'order-mixed-tryin']);
    });

    it('excludes external-lab orders from getOpenDoctorWaits and getSentExternalCaseIds', async () => {
        const waits = await getOpenDoctorWaits();
        expect(waits.map(w => w.order_id)).toEqual(['order-internal']);

        const sentIds = await getSentExternalCaseIds();
        expect(sentIds).toEqual(['order-mixed-tryin']);
    });
});
