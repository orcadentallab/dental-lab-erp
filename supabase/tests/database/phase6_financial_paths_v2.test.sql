-- Phase 6 targeted pgTAP tests for the two rewritten V2 financial paths:
-- 1) public.void_mistaken_delivered_order(uuid, text)
-- 2) public.admin_update_rejection_financials_atomic(uuid, numeric, numeric, text, numeric, text, text)
BEGIN;

SET search_path TO public, extensions;
SELECT plan(16);

INSERT INTO auth.users (id, aud, role, email, created_at, updated_at)
VALUES ('96000000-0000-4000-8000-000000000001', 'authenticated', 'authenticated', 'phase6-fin-admin@example.test', now(), now());

INSERT INTO public.users (id, auth_id, username, role, name, is_active)
VALUES ('36000000-0000-4000-8000-000000000001', '96000000-0000-4000-8000-000000000001', 'phase6_fin_admin', 'admin', 'Phase 6 Fin Admin', TRUE);

INSERT INTO public.users (id, username, role, name, is_active)
VALUES ('36000000-0000-4000-8000-000000000002', 'phase6_fin_designer', 'designer', 'Phase 6 Fin Designer', TRUE);

INSERT INTO public.doctors (id, name, phone, address, doctor_code, representative_name)
VALUES ('16000000-0000-4000-8000-000000000001', 'Phase 6 Fin Doctor', '01060000001', 'Cairo', 'P6FIN1', 'Rep');

INSERT INTO public.suppliers (id, name, phone)
VALUES ('26000000-0000-4000-8000-000000000001', 'Phase 6 Fin Lab', '01060000002');

INSERT INTO public.cashboxes (id, name, type, opening_balance)
VALUES ('76000000-0000-4000-8000-000000000001', 'Phase 6 Fin Box', 'cash', 0);

SELECT set_config('request.jwt.claim.sub', '96000000-0000-4000-8000-000000000001', TRUE);

-- Fixtures: delivered, completed (final_delivered), non-delivered, cancelled, doctor_rejected, lab_rejected, redo
INSERT INTO public.orders (
    id, case_id, doctor_id, supplier_id, designer_id, patient_name, items,
    total_price, cost, design_price, workflow_type, design_status, shade,
    delivery_date, actual_delivery_date,
    production_status, issue_state, intake_state, is_deleted
) VALUES
    -- 1. Delivered with active payment allocation
    ('46000000-0000-4000-8000-000000000001', 'P6FIN-DELIVERED-PAID',
     '16000000-0000-4000-8000-000000000001', '26000000-0000-4000-8000-000000000001', NULL,
     'Delivered Paid', '[]', 1000, 400, NULL, 'full', NULL, 'A1',
     CURRENT_DATE - 1, CURRENT_DATE - 1, 'final_delivered', 'none', 'accepted', FALSE),
    -- 2. Completed (final_delivered) without payment allocation
    ('46000000-0000-4000-8000-000000000002', 'P6FIN-COMPLETED-UNPAID',
     '16000000-0000-4000-8000-000000000001', NULL, NULL,
     'Completed Unpaid', '[]', 800, 0, NULL, 'full', NULL, 'A1',
     CURRENT_DATE, CURRENT_DATE, 'final_delivered', 'none', 'accepted', FALSE);

SET LOCAL session_replication_role = replica;
INSERT INTO public.orders (
    id, case_id, doctor_id, supplier_id, designer_id, patient_name, items,
    total_price, cost, design_price, workflow_type, design_status, shade,
    delivery_date, actual_delivery_date, first_delivered_at,
    production_status, issue_state, intake_state, is_deleted,
    rejection_doctor_decision, rejected_doctor_amount, rejection_financial_review_status,
    rejected_lab_cost, rejected_designer_cost, rejected_lab_cost_status, rejected_designer_cost_status
) VALUES
    -- 3. Non-delivered (in_production)
    ('46000000-0000-4000-8000-000000000003', 'P6FIN-IN-PROD',
     '16000000-0000-4000-8000-000000000001', NULL, NULL,
     'In Prod', '[]', 500, 0, NULL, 'full', NULL, 'A1',
     CURRENT_DATE, NULL, NULL, 'in_production', 'none', 'accepted', FALSE,
     NULL, NULL, NULL, NULL, NULL, NULL, NULL),
    -- 4. Cancelled
    ('46000000-0000-4000-8000-000000000004', 'P6FIN-CANCELLED',
     '16000000-0000-4000-8000-000000000001', NULL, NULL,
     'Cancelled', '[]', 500, 0, NULL, 'full', NULL, 'A1',
     CURRENT_DATE, NULL, NULL, 'not_started', 'cancelled', 'accepted', FALSE,
     'zero', 0, 'resolved', 0, 0, 'not_applicable', 'not_applicable'),
    -- 5. Doctor Rejected
    ('46000000-0000-4000-8000-000000000005', 'P6FIN-DOC-REJECTED',
     '16000000-0000-4000-8000-000000000001', '26000000-0000-4000-8000-000000000001', '36000000-0000-4000-8000-000000000002',
     'Doc Rejected', '[]', 1200, 500, 100, 'split', 'completed', 'A1',
     CURRENT_DATE, CURRENT_DATE, timezone('utc', now()), 'final_delivered', 'doctor_rejected', 'accepted', FALSE,
     NULL, NULL, NULL, NULL, NULL, NULL, NULL),
    -- 6. Lab Rejected
    ('46000000-0000-4000-8000-000000000006', 'P6FIN-LAB-REJECTED',
     '16000000-0000-4000-8000-000000000001', '26000000-0000-4000-8000-000000000001', NULL,
     'Lab Rejected', '[]', 900, 300, NULL, 'full', NULL, 'A1',
     CURRENT_DATE, NULL, NULL, 'not_started', 'lab_rejected', 'accepted', FALSE,
     'zero', 0, 'resolved', 0, 0, 'not_applicable', 'not_applicable'),
    -- 7. Redo
    ('46000000-0000-4000-8000-000000000007', 'P6FIN-REDO',
     '16000000-0000-4000-8000-000000000001', '26000000-0000-4000-8000-000000000001', NULL,
     'Redo Case', '[]', 1500, 960, NULL, 'full', NULL, 'A1',
     CURRENT_DATE, NULL, timezone('utc', now()), 'final_delivered', 'redo', 'accepted', FALSE,
     NULL, NULL, NULL, NULL, NULL, NULL, NULL);
SET LOCAL session_replication_role = origin;

-- Record an approved doctor payment of 600 and allocate it to order 1's doctor receivable
INSERT INTO public.transactions (id, type, amount, category, date, description, entity_id, entity_type, cashbox_id, status, is_approved)
VALUES ('56000000-0000-4000-8000-000000000001', 'income', 600, 'collection', CURRENT_DATE, 'Phase 6 void test payment',
        '16000000-0000-4000-8000-000000000001', 'doctor', '76000000-0000-4000-8000-000000000001', 'approved', TRUE);

SELECT ok(
    EXISTS (
        SELECT 1 FROM public.payment_allocations a
        JOIN public.financial_obligations f ON f.id = a.obligation_id
        WHERE f.order_id = '46000000-0000-4000-8000-000000000001'
          AND a.payment_transaction_id = '56000000-0000-4000-8000-000000000001'
          AND a.status = 'active' AND a.allocated_amount = 600
    ),
    'delivered order 1 starts with an active 600 payment allocation'
);

-- ─── Path 1: void_mistaken_delivered_order ───────────────────────────────────

-- 1a. Non-delivered and cancelled V2 states are rejected
SELECT throws_ok(
    $$SELECT public.void_mistaken_delivered_order('46000000-0000-4000-8000-000000000003', 'In prod void attempt')$$,
    'P0001', NULL,
    'void_mistaken_delivered_order rejects in_production V2 order'
);

SELECT throws_ok(
    $$SELECT public.void_mistaken_delivered_order('46000000-0000-4000-8000-000000000004', 'Cancelled void attempt')$$,
    'P0001', NULL,
    'void_mistaken_delivered_order rejects cancelled V2 order'
);

-- 1b. Voiding paid delivered order 1 voids obligations, reverses allocation, and moves 600 to credit (or order 2's receivable)
-- Note: order 2 is also delivered and unpaid (800), so reallocate_voided_obligation_allocations may FIFO-apply 600 to order 2 or credit;
-- first void order 2 (unpaid), then void order 1 (paid) so 600 must land in account_credits cleanly!
SELECT lives_ok(
    $$SELECT public.void_mistaken_delivered_order('46000000-0000-4000-8000-000000000002', 'Void completed unpaid order')$$,
    'void_mistaken_delivered_order succeeds on final_delivered unpaid order'
);

SELECT ok(
    (SELECT is_deleted AND production_status = 'not_started' AND actual_delivery_date IS NULL
     FROM public.orders WHERE id = '46000000-0000-4000-8000-000000000002')
    AND NOT EXISTS (
        SELECT 1 FROM public.financial_obligations
        WHERE order_id = '46000000-0000-4000-8000-000000000002' AND status NOT IN ('void', 'written_off')
    ),
    'voiding unpaid final_delivered order resets V2 state and voids obligations'
);

SELECT lives_ok(
    $$SELECT public.void_mistaken_delivered_order('46000000-0000-4000-8000-000000000001', 'Void delivered paid order')$$,
    'void_mistaken_delivered_order succeeds on final_delivered paid order'
);

-- Idempotent retry must not fail or create duplicate void events
SELECT lives_ok(
    $$SELECT public.void_mistaken_delivered_order('46000000-0000-4000-8000-000000000001', 'Idempotent retry')$$,
    'void_mistaken_delivered_order retry is idempotent'
);

SELECT is(
    (SELECT count(*)::int FROM public.order_events
     WHERE order_id = '46000000-0000-4000-8000-000000000001' AND event_type = 'mistaken_order_voided'),
    1,
    'voiding twice records exactly one mistaken_order_voided event'
);

SELECT ok(
    NOT EXISTS (
        SELECT 1 FROM public.financial_obligations
        WHERE order_id = '46000000-0000-4000-8000-000000000001' AND status NOT IN ('void', 'written_off')
    )
    AND NOT EXISTS (
        SELECT 1 FROM public.payment_allocations a
        JOIN public.financial_obligations f ON f.id = a.obligation_id
        WHERE f.order_id = '46000000-0000-4000-8000-000000000001' AND a.status = 'active'
    )
    AND (
        SELECT COALESCE(SUM(amount), 0) FROM public.account_credits
        WHERE source_transaction_id = '56000000-0000-4000-8000-000000000001' AND status = 'active'
    ) = 600
    AND (
        SELECT amount FROM public.transactions WHERE id = '56000000-0000-4000-8000-000000000001'
    ) = 600,
    'void conserves 600 allocation as active credit while keeping payment transaction unchanged'
);

-- ─── Path 2: admin_update_rejection_financials_atomic ────────────────────────

-- 2a. Non-rejected (in_production) and cancelled orders are rejected by V2 gate
SELECT throws_ok(
    $$SELECT public.admin_update_rejection_financials_atomic('46000000-0000-4000-8000-000000000003', 0, 0, 'not_applicable', 0, 'not_applicable', 'Invalid non-rejected')$$,
    'P0001', 'Rejected order not found',
    'admin_update_rejection_financials_atomic rejects issue_state = none'
);

SELECT throws_ok(
    $$SELECT public.admin_update_rejection_financials_atomic('46000000-0000-4000-8000-000000000004', 0, 0, 'not_applicable', 0, 'not_applicable', 'Invalid cancelled')$$,
    'P0001', 'Rejected order not found',
    'admin_update_rejection_financials_atomic rejects issue_state = cancelled'
);

-- 2b. Doctor rejected: settles doctor, lab, and designer obligations cleanly
SELECT lives_ok(
    $$SELECT public.admin_update_rejection_financials_atomic('46000000-0000-4000-8000-000000000005', 400, 250, 'resolved', 50, 'resolved', 'Doctor rejected settlement')$$,
    'admin_update_rejection_financials_atomic accepts issue_state = doctor_rejected'
);

SELECT ok(
    (SELECT net_amount FROM public.financial_obligations
     WHERE order_id = '46000000-0000-4000-8000-000000000005'
       AND trigger_type = 'external_lab_issue_settlement' AND status NOT IN ('void', 'written_off')) = 250
    AND (SELECT net_amount FROM public.financial_obligations
         WHERE order_id = '46000000-0000-4000-8000-000000000005'
           AND trigger_type = 'designer_issue_settlement' AND status NOT IN ('void', 'written_off')) = 50,
    'doctor_rejected settlement creates exact supplier (250) and designer (50) obligations'
);

-- 2c. Lab rejected: accepted by V2 gate
SELECT lives_ok(
    $$SELECT public.admin_update_rejection_financials_atomic('46000000-0000-4000-8000-000000000006', 0, 0, 'not_applicable', 0, 'not_applicable', 'Lab rejected zero settlement')$$,
    'admin_update_rejection_financials_atomic accepts issue_state = lab_rejected'
);

-- 2d. Redo: settles 960 supplier payable on original redo order
SELECT lives_ok(
    $$SELECT public.admin_update_rejection_financials_atomic('46000000-0000-4000-8000-000000000007', 0, 960, 'resolved', NULL, 'not_applicable', 'Redo 960 settlement')$$,
    'admin_update_rejection_financials_atomic accepts issue_state = redo'
);

SELECT is(
    (SELECT count(*)::int FROM public.financial_obligations
     WHERE order_id = '46000000-0000-4000-8000-000000000007'
       AND trigger_type = 'external_lab_issue_settlement'
       AND net_amount = 960 AND status NOT IN ('void', 'written_off')),
    1,
    'redo settlement creates one active 960 external_lab_issue_settlement obligation'
);

SELECT * FROM finish();
ROLLBACK;
