BEGIN;
SET LOCAL search_path = public, extensions;
SELECT plan(8);

INSERT INTO public.doctors (id, name, phone, address, doctor_code, representative_name)
VALUES ('eac00000-0000-4000-8000-000000000001', 'Closed-month fixture', '01000000000', 'QA', 'ADJ-QA', 'QA');
INSERT INTO public.suppliers (id, name, phone, supplier_type)
VALUES ('eac00000-0000-4000-8000-000000000002', 'Claim cost fixture', '01000000000', 'external_lab');

CREATE TEMP TABLE periods AS
SELECT (statement_timestamp() AT TIME ZONE 'Africa/Cairo')::date AS today,
       (date_trunc('month', statement_timestamp() AT TIME ZONE 'Africa/Cairo') - interval '1 month')::date AS closed_month;

INSERT INTO public.orders (id, case_id, doctor_id, supplier_id, patient_name, items, total_price, cost, lab_cost,
                           shade, status, production_status, delivery_date, actual_delivery_date)
SELECT id, case_id, 'eac00000-0000-4000-8000-000000000001', 'eac00000-0000-4000-8000-000000000002',
       'Fixture', '[]', 100, 50, 50, 'A1', 'Delivered', 'final_delivered', delivered, delivered
FROM periods p CROSS JOIN LATERAL (VALUES
  ('eac00000-0000-4000-8000-000000000003'::uuid, 'ADJ-QA-CLOSED', p.closed_month + 2),
  ('eac00000-0000-4000-8000-000000000004'::uuid, 'ADJ-QA-OPEN', p.today)
) o(id, case_id, delivered);
INSERT INTO public.accounting_closed_months (month, reason)
SELECT closed_month, 'Adjustment policy fixture' FROM periods ON CONFLICT DO NOTHING;

CREATE TEMP VIEW fixture_receivables AS
SELECT order_id, net_amount, allocated_amount
FROM public.financial_obligations
WHERE entity_id = 'eac00000-0000-4000-8000-000000000001' AND source = 'order' AND status <> 'void';

INSERT INTO public.adjustments (id, entity_id, entity_type, type, amount, date, reason)
SELECT 'eac00000-0000-4000-8000-000000000005', 'eac00000-0000-4000-8000-000000000001',
       'doctor', 'credit', 25, closed_month + 2, 'Closed-month credit fixture' FROM periods;
SELECT is((SELECT date FROM public.adjustments WHERE id = 'eac00000-0000-4000-8000-000000000005'),
          (SELECT today FROM periods), 'A backdated doctor credit is recorded today');
SELECT is((SELECT net_amount FROM fixture_receivables WHERE order_id = 'eac00000-0000-4000-8000-000000000003'),
          100::numeric, 'Doctor credit leaves closed order amount due fixed');
SELECT is((SELECT net_amount FROM fixture_receivables WHERE order_id = 'eac00000-0000-4000-8000-000000000004'),
          75::numeric, 'Doctor credit reduces the open order amount due');

INSERT INTO public.adjustments (id, entity_id, entity_type, type, amount, date, reason)
SELECT 'eac00000-0000-4000-8000-000000000006', 'eac00000-0000-4000-8000-000000000001',
       'doctor', 'charge', 10, closed_month + 2, 'Closed-month charge fixture' FROM periods;
SELECT is((SELECT trigger_date FROM public.financial_obligations WHERE adjustment_id = 'eac00000-0000-4000-8000-000000000006'),
          (SELECT today FROM periods), 'A backdated doctor charge creates its obligation today');

INSERT INTO public.transactions (id, entity_id, entity_type, type, amount, date, category, status, is_approved, description)
SELECT 'eac00000-0000-4000-8000-000000000007', 'eac00000-0000-4000-8000-000000000001',
       'doctor', 'income', 30, today, 'collection', 'approved', TRUE, 'Cash fixture' FROM periods;
SELECT public.reconcile_doctor_account_fifo('eac00000-0000-4000-8000-000000000001');
SELECT is((SELECT allocated_amount FROM fixture_receivables WHERE order_id = 'eac00000-0000-4000-8000-000000000003'),
          30::numeric, 'Cash FIFO still collects closed debt');
SELECT is((SELECT net_amount FROM fixture_receivables WHERE order_id = 'eac00000-0000-4000-8000-000000000003'),
          100::numeric, 'Cash FIFO leaves the historical amount due fixed');

INSERT INTO auth.users (id, email)
VALUES ('eac00000-0000-4000-8000-000000000008', 'claim-cost-guard@example.test');
INSERT INTO public.users (id, auth_id, username, role, name, is_active)
VALUES ('eac00000-0000-4000-8000-000000000008', 'eac00000-0000-4000-8000-000000000008',
        'claim_cost_guard_qa', 'admin', 'Claim cost fixture', TRUE);
SELECT set_config('request.jwt.claim.sub', 'eac00000-0000-4000-8000-000000000008', TRUE);
INSERT INTO public.lab_claims (id, lab_id, period, status)
SELECT 'eac00000-0000-4000-8000-000000000009', 'eac00000-0000-4000-8000-000000000002',
       date_trunc('month', today)::date, 'reviewed' FROM periods;
INSERT INTO public.lab_claim_lines (id, claim_id, line_no, raw_text, claimed_amount, matched_order_id)
VALUES ('eac00000-0000-4000-8000-000000000010', 'eac00000-0000-4000-8000-000000000009',
        1, '{}', 60, 'eac00000-0000-4000-8000-000000000004');
INSERT INTO public.lab_claim_decisions (line_id, decision, decided_amount)
VALUES ('eac00000-0000-4000-8000-000000000010', 'accept', 60);
SELECT is(jsonb_array_length(public.lab_claim_cost_mismatches('eac00000-0000-4000-8000-000000000002',
          (SELECT date_trunc('month', today)::date FROM periods))), 1, 'Reviewed claim has a linked 60 vs 50 cost mismatch');
SELECT throws_ok($$SELECT public.lab_month_action('eac00000-0000-4000-8000-000000000002',
          (SELECT date_trunc('month', today)::date FROM periods), gen_random_uuid(), 'close', 'Fixture', '{}'::jsonb)$$,
          'P0001', 'Claim decisions differ from system order costs. Apply or correct them before closing.',
          'Month close rejects a reviewed claim with a cost mismatch');

SELECT * FROM finish();
ROLLBACK;
