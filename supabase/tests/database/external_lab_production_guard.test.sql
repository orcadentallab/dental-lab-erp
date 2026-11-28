BEGIN;
SET search_path = public, extensions;
SELECT no_plan();

-- Ensure autostart is enabled for newly created orders in this test transaction.
INSERT INTO public.app_settings(key, value)
VALUES ('production_autostart_since', (NOW() - INTERVAL '1 hour')::text)
ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value;

INSERT INTO auth.users(id, email) VALUES
    ('bc280000-0000-4000-8000-000000000001', 'ext-guard-admin@example.test');
INSERT INTO public.users(id, auth_id, username, role, name) VALUES
    ('bc280000-0000-4000-8000-000000000001', 'bc280000-0000-4000-8000-000000000001', 'ext_guard_admin', 'admin', 'Admin');
INSERT INTO public.doctors(id, name, phone, address, doctor_code, representative_name) VALUES
    ('bc280000-0000-4000-8000-000000000002', 'Ext Guard Doctor', '01000000000', 'Local QA', 'EXTG', 'Rep');
INSERT INTO public.suppliers(id, name, phone, supplier_type) VALUES
    ('bc280000-0000-4000-8000-000000000003', 'Harmony Lab QA', '01000000001', 'external_lab');

SELECT set_config('request.jwt.claim.sub', 'bc280000-0000-4000-8000-000000000001', true);

-- 1. External-lab order (supplier_id IS NOT NULL): creates no job or stage run on insert.
INSERT INTO public.orders(
    id, case_id, doctor_id, patient_name, items, total_price, cost, shade,
    production_status, delivery_date, delivery_type, workflow_type, supplier_id
) VALUES (
    'bc280000-0000-4000-8000-000000000010',
    'EXT-GUARD-001',
    'bc280000-0000-4000-8000-000000000002',
    'External Patient',
    '[]', 1000, 400, 'A1',
    'not_started', current_date + 2, 'Final', 'full',
    'bc280000-0000-4000-8000-000000000003'
);

SELECT is(
    (SELECT count(*) FROM public.production_jobs WHERE order_id = 'bc280000-0000-4000-8000-000000000010'),
    0::bigint,
    'External-lab order creates no production_jobs on insert'
);
SELECT is(
    (SELECT count(*) FROM public.production_stage_runs r
      JOIN public.production_jobs j ON j.id = r.job_id
     WHERE j.order_id = 'bc280000-0000-4000-8000-000000000010'),
    0::bigint,
    'External-lab order creates no production_stage_runs on insert'
);

-- 2. Status transitions on external-lab order still create no job or stage run.
UPDATE public.orders SET production_status = 'designing'
 WHERE id = 'bc280000-0000-4000-8000-000000000010';
UPDATE public.orders SET production_status = 'in_production'
 WHERE id = 'bc280000-0000-4000-8000-000000000010';
UPDATE public.orders SET production_status = 'final_ready'
 WHERE id = 'bc280000-0000-4000-8000-000000000010';
UPDATE public.orders SET production_status = 'final_delivered', actual_delivery_date = NOW()
 WHERE id = 'bc280000-0000-4000-8000-000000000010';

SELECT is(
    (SELECT count(*) FROM public.production_jobs WHERE order_id = 'bc280000-0000-4000-8000-000000000010'),
    0::bigint,
    'External-lab order creates no production_jobs across status transitions'
);
SELECT is(
    public.sync_production_from_order('bc280000-0000-4000-8000-000000000010'),
    NULL::uuid,
    'sync_production_from_order returns NULL for external-lab order'
);
SELECT is(
    public.materialize_job_from_route('bc280000-0000-4000-8000-000000000010', NULL, NULL, 1),
    NULL::uuid,
    'materialize_job_from_route returns NULL for external-lab order'
);

-- 2b. Even if an order with supplier_id IS NOT NULL has a reviewed route override,
-- supplier_id IS NOT NULL still wins and creates no job or stage run.
INSERT INTO auth.users(id, email) VALUES
    ('bc280000-0000-4000-8000-000000000004', 'ext-guard-designer@example.test');
INSERT INTO public.users(id, auth_id, username, role, name) VALUES
    ('bc280000-0000-4000-8000-000000000004', 'bc280000-0000-4000-8000-000000000004', 'ext_guard_designer', 'designer', 'Designer');

INSERT INTO public.orders(
    id, case_id, doctor_id, patient_name, items, total_price, cost, shade,
    production_status, delivery_date, delivery_type, workflow_type, designer_id,
    supplier_id, route_override_id
) VALUES (
    'bc280000-0000-4000-8000-000000000011',
    'EXT-GUARD-002',
    'bc280000-0000-4000-8000-000000000002',
    'External Explicit Route Patient',
    '[]', 1000, 400, 'A1',
    'designing', current_date + 2, 'TryIn', 'split',
    'bc280000-0000-4000-8000-000000000004',
    'bc280000-0000-4000-8000-000000000003',
    'ba100000-0000-4000-8000-000000000001'
);

SELECT is(
    public.sync_production_from_order('bc280000-0000-4000-8000-000000000011'),
    NULL::uuid,
    'sync_production_from_order returns NULL when supplier_id is set even with reviewed route'
);
SELECT is(
    public.materialize_job_from_route('bc280000-0000-4000-8000-000000000011', 'ba100000-0000-4000-8000-000000000001', NULL, 1),
    NULL::uuid,
    'materialize_job_from_route returns NULL when supplier_id is set even with reviewed route'
);
SELECT is(
    (SELECT count(*) FROM public.production_jobs WHERE order_id = 'bc280000-0000-4000-8000-000000000011'),
    0::bigint,
    'No production_jobs created when supplier_id is set with reviewed route'
);

-- 3. Internal-lab order (supplier_id IS NULL): still creates job & stage runs and advances.
INSERT INTO public.orders(
    id, case_id, doctor_id, patient_name, items, total_price, cost, shade,
    production_status, delivery_date, delivery_type, workflow_type, supplier_id
) VALUES (
    'bc280000-0000-4000-8000-000000000020',
    'INT-GUARD-001',
    'bc280000-0000-4000-8000-000000000002',
    'Internal Patient',
    '[]', 1000, 0, 'A1',
    'not_started', current_date + 2, 'Final', 'full',
    NULL
);

SELECT ok(
    (SELECT count(*) FROM public.production_jobs WHERE order_id = 'bc280000-0000-4000-8000-000000000020') >= 1,
    'Internal-lab order still creates production_jobs on insert'
);
SELECT ok(
    (SELECT count(*) FROM public.production_stage_runs r
      JOIN public.production_jobs j ON j.id = r.job_id
     WHERE j.order_id = 'bc280000-0000-4000-8000-000000000020') >= 1,
    'Internal-lab order still creates production_stage_runs on insert'
);

UPDATE public.orders SET production_status = 'final_delivered', actual_delivery_date = NOW()
 WHERE id = 'bc280000-0000-4000-8000-000000000020';

SELECT is(
    (SELECT status FROM public.production_jobs
      WHERE order_id = 'bc280000-0000-4000-8000-000000000020'
      ORDER BY round_no LIMIT 1),
    'done',
    'Internal-lab order still completes its production job on final_delivered'
);

SELECT * FROM finish();
ROLLBACK;
