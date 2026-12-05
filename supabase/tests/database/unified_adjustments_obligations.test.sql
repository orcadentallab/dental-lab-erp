BEGIN;

-- Mirror production ownership (postgres owns resolve_allocation_canonical_entity_id in prod;
-- local Supabase CLI replay creates it as supabase_admin). Scoped to this test transaction only.
DO $$
BEGIN
    IF EXISTS (
        SELECT 1 FROM pg_proc p
        JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'public'
          AND p.proname = 'resolve_allocation_canonical_entity_id'
          AND pg_get_userbyid(p.proowner) <> 'postgres'
    ) THEN
        ALTER FUNCTION public.resolve_allocation_canonical_entity_id(TEXT, UUID) OWNER TO postgres;
        GRANT EXECUTE ON FUNCTION public.resolve_allocation_canonical_entity_id(TEXT, UUID) TO postgres, service_role;
    END IF;
    IF EXISTS (
        SELECT 1 FROM pg_proc p
        JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'public'
          AND p.proname = 'reverse_adjustment_applications_for_obligation'
          AND pg_get_userbyid(p.proowner) <> 'postgres'
    ) THEN
        ALTER FUNCTION public.reverse_adjustment_applications_for_obligation(UUID, TEXT, UUID) OWNER TO postgres;
        GRANT EXECUTE ON FUNCTION public.reverse_adjustment_applications_for_obligation(UUID, TEXT, UUID) TO postgres, service_role;
    END IF;
    IF EXISTS (
        SELECT 1 FROM pg_proc p
        JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'public'
          AND p.proname = 'apply_adjustment_credits_to_open_obligations'
          AND pg_get_userbyid(p.proowner) <> 'postgres'
    ) THEN
        ALTER FUNCTION public.apply_adjustment_credits_to_open_obligations(TEXT, UUID, TEXT, UUID) OWNER TO postgres;
        GRANT EXECUTE ON FUNCTION public.apply_adjustment_credits_to_open_obligations(TEXT, UUID, TEXT, UUID) TO postgres, service_role;
    END IF;
EXCEPTION WHEN insufficient_privilege THEN
    NULL;
END $$;

SELECT plan(24);

-- Setup test entities
INSERT INTO public.doctors (id, name, phone, address, representative_name, doctor_code)
VALUES
    ('aaaaaaaa-0000-4000-8000-000000000001', 'Test Doctor A', '01000000001', 'Cairo', 'Rep A', 'TDA01')
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.suppliers (id, name, phone, supplier_type)
VALUES
    ('bbbbbbbb-0000-4000-8000-000000000001', 'Test External Lab A', '01000000002', 'external_lab')
ON CONFLICT (id) DO NOTHING;

INSERT INTO auth.users (id, email)
VALUES
    ('cccccccc-0000-4000-8000-000000000001', 'test_designer_a@example.com'),
    ('dddddddd-0000-4000-8000-000000000001', 'test_admin_a@example.com')
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.users (id, auth_id, name, username, role, is_active)
VALUES
    ('cccccccc-0000-4000-8000-000000000001', 'cccccccc-0000-4000-8000-000000000001', 'Test Designer A', 'test_designer_a', 'designer', true),
    ('dddddddd-0000-4000-8000-000000000001', 'dddddddd-0000-4000-8000-000000000001', 'Test Admin A', 'test_admin_a', 'admin', true)
ON CONFLICT (id) DO NOTHING;

-- 1. Doctor charge adjustment creates receivable obligation
INSERT INTO public.adjustments (id, entity_type, entity_id, amount, type, date, reason)
VALUES ('11111111-1111-4111-8111-111111111101', 'doctor', 'aaaaaaaa-0000-4000-8000-000000000001', 600.00, 'charge', '2026-11-05', 'Scanner rent');

SELECT is(
    (SELECT net_amount FROM public.financial_obligations WHERE adjustment_id = '11111111-1111-4111-8111-111111111101' AND status <> 'void'),
    600.00::numeric(12,2),
    '1. Doctor charge adjustment creates receivable obligation of 600.00'
);

-- 2. Doctor credit adjustment reduces open obligation and stores excess in account_credits
INSERT INTO public.adjustments (id, entity_type, entity_id, amount, type, date, reason)
VALUES ('11111111-1111-4111-8111-111111111102', 'doctor', 'aaaaaaaa-0000-4000-8000-000000000001', 850.00, 'credit', '2026-11-06', 'Discount + credit');

SELECT is(
    (SELECT status || ':' || remaining_amount::text FROM public.financial_obligations WHERE adjustment_id = '11111111-1111-4111-8111-111111111101' AND status <> 'void'),
    'paid:0.00',
    '2. Doctor credit adjustment settles open 600.00 obligation'
);

SELECT is(
    (SELECT remaining_amount FROM public.account_credits WHERE source_adjustment_id = '11111111-1111-4111-8111-111111111102' AND status = 'active'),
    250.00::numeric(12,2),
    '3. Excess 250.00 from doctor credit adjustment stored in account_credits'
);

-- 3. New doctor charge obligation auto-absorbs remaining 250.00 adjustment credit
INSERT INTO public.adjustments (id, entity_type, entity_id, amount, type, date, reason)
VALUES ('11111111-1111-4111-8111-111111111103', 'doctor', 'aaaaaaaa-0000-4000-8000-000000000001', 400.00, 'charge', '2026-11-07', 'Extra charge');

SELECT is(
    (SELECT remaining_amount FROM public.financial_obligations WHERE adjustment_id = '11111111-1111-4111-8111-111111111103' AND status <> 'void'),
    150.00::numeric(12,2),
    '4. New doctor obligation auto-absorbs 250.00 adjustment credit leaving 150.00'
);

-- 4. Updating doctor credit adjustment amount reverses old applications and re-applies cleanly
UPDATE public.adjustments
SET amount = 300.00
WHERE id = '11111111-1111-4111-8111-111111111102';

SELECT is(
    (SELECT SUM(remaining_amount) FROM public.financial_obligations WHERE entity_type = 'doctor' AND entity_id = 'aaaaaaaa-0000-4000-8000-000000000001' AND status <> 'void'),
    700.00::numeric(12,2),
    '5. Updating doctor credit from 850 to 300 leaves total open receivable 700.00 (600 + 400 - 300)'
);

-- 5. Deleting doctor credit adjustment restores full obligations
DELETE FROM public.adjustments
WHERE id = '11111111-1111-4111-8111-111111111102';

SELECT is(
    (SELECT SUM(remaining_amount) FROM public.financial_obligations WHERE entity_type = 'doctor' AND entity_id = 'aaaaaaaa-0000-4000-8000-000000000001' AND status <> 'void'),
    1000.00::numeric(12,2),
    '6. Deleting doctor credit adjustment restores full 1000.00 receivable'
);

-- 6. Supplier credit adjustment creates payable obligation (visible in lab_month_unmatched)
INSERT INTO public.adjustments (id, entity_type, entity_id, amount, type, date, reason)
VALUES ('22222222-2222-4222-8222-222222222201', 'supplier', 'bbbbbbbb-0000-4000-8000-000000000001', 1200.00, 'credit', '2026-10-15', 'Extra lab work');

SELECT is(
    (SELECT net_amount FROM public.financial_obligations WHERE adjustment_id = '22222222-2222-4222-8222-222222222201' AND status <> 'void'),
    1200.00::numeric(12,2),
    '7. Supplier credit adjustment creates payable obligation of 1200.00'
);

-- 7. Supplier charge adjustment reduces payable obligation
INSERT INTO public.adjustments (id, entity_type, entity_id, amount, type, date, reason)
VALUES ('22222222-2222-4222-8222-222222222202', 'supplier', 'bbbbbbbb-0000-4000-8000-000000000001', 500.00, 'charge', '2026-10-16', 'Penalty');

SELECT is(
    (SELECT remaining_amount FROM public.financial_obligations WHERE adjustment_id = '22222222-2222-4222-8222-222222222201' AND status <> 'void'),
    700.00::numeric(12,2),
    '8. Supplier charge adjustment reduces payable obligation to 700.00'
);

-- 8. Designer credit increases payable; designer charge reduces payable
INSERT INTO public.adjustments (id, entity_type, entity_id, amount, type, date, reason)
VALUES ('33333333-3333-4333-8333-333333333301', 'designer', 'cccccccc-0000-4000-8000-000000000001', 900.00, 'credit', '2026-11-10', 'Bonus');

INSERT INTO public.adjustments (id, entity_type, entity_id, amount, type, date, reason)
VALUES ('33333333-3333-4333-8333-333333333302', 'designer', 'cccccccc-0000-4000-8000-000000000001', 200.00, 'charge', '2026-11-11', 'Deduction');

SELECT is(
    (SELECT remaining_amount FROM public.financial_obligations WHERE adjustment_id = '33333333-3333-4333-8333-333333333301' AND status <> 'void'),
    700.00::numeric(12,2),
    '9. Designer credit (900) minus charge (200) leaves 700.00 payable'
);

-- 9. lab_month_action('settle') creates linked adjustment WITHOUT double-reducing obligation
SELECT set_config('request.jwt.claim.sub', 'dddddddd-0000-4000-8000-000000000001', TRUE);
SELECT set_config('request.jwt.claims', '{"sub":"dddddddd-0000-4000-8000-000000000001","role":"authenticated"}', TRUE);
SET LOCAL ROLE authenticated;

DO $$
DECLARE
    v_obl_id UUID;
BEGIN
    SELECT id INTO v_obl_id
    FROM public.financial_obligations
    WHERE adjustment_id = '22222222-2222-4222-8222-222222222201'
      AND status <> 'void';

    PERFORM public.lab_month_action(
        'bbbbbbbb-0000-4000-8000-000000000001',
        DATE '2026-11-01',
        '44444444-4444-4444-8444-444444444401',
        'settle',
        'Settle test',
        jsonb_build_object('items', jsonb_build_array(jsonb_build_object('id', v_obl_id, 'v', 700.00)))
    );
END $$;

SELECT is(
    (SELECT status || ':' || remaining_amount::text FROM public.financial_obligations WHERE adjustment_id = '22222222-2222-4222-8222-222222222201' AND status <> 'void'),
    'paid:0.00',
    '10. lab_month_action settle marks obligation paid (0.00)'
);

SELECT is(
    (SELECT type || ':' || amount::text FROM public.adjustments WHERE lab_month_event_id = '44444444-4444-4444-8444-444444444401'),
    'charge:700.00',
    '11. lab_month_action settle creates linked supplier charge adjustment of 700.00'
);

SELECT is(
    (SELECT COUNT(*)::int FROM public.account_credits WHERE source_adjustment_id = (SELECT id FROM public.adjustments WHERE lab_month_event_id = '44444444-4444-4444-8444-444444444401')),
    0,
    '12. Linked settlement adjustment does not double-apply via adjustments trigger'
);

-- 10. Direct UPDATE or DELETE of linked settlement adjustment is rejected
SELECT throws_ok(
    $$DELETE FROM public.adjustments WHERE lab_month_event_id = '44444444-4444-4444-8444-444444444401'$$,
    '42501',
    NULL,
    '13. Direct delete of linked settlement adjustment is rejected'
);

SELECT throws_ok(
    $$UPDATE public.adjustments SET amount = 100 WHERE lab_month_event_id = '44444444-4444-4444-8444-444444444401'$$,
    '42501',
    NULL,
    '14. Direct update of linked settlement adjustment is rejected'
);

-- 11. lab_month_action('reverse_settlement') restores obligation and inserts offsetting credit adjustment
SELECT public.lab_month_action(
    'bbbbbbbb-0000-4000-8000-000000000001',
    DATE '2026-11-01',
    '44444444-4444-4444-8444-444444444402',
    'reverse_settlement',
    'Reverse test',
    jsonb_build_object('settlementId', '44444444-4444-4444-8444-444444444401')
) IS NOT NULL AS reversed_ok;

SELECT is(
    (SELECT remaining_amount FROM public.financial_obligations WHERE adjustment_id = '22222222-2222-4222-8222-222222222201' AND status <> 'void'),
    700.00::numeric(12,2),
    '15. reverse_settlement restores obligation remaining_amount to 700.00'
);

SELECT is(
    (SELECT type || ':' || amount::text FROM public.adjustments WHERE lab_month_event_id = '44444444-4444-4444-8444-444444444402'),
    'credit:700.00',
    '16. reverse_settlement inserts offsetting supplier credit adjustment of 700.00'
);

SELECT throws_ok(
    $$SELECT public.lab_month_action('bbbbbbbb-0000-4000-8000-000000000001', DATE '2026-11-01', '44444444-4444-4444-8444-444444444403', 'reverse_settlement', 'Double reverse', jsonb_build_object('settlementId', '44444444-4444-4444-8444-444444444401'))$$,
    NULL,
    NULL,
    '17. Double reverse_settlement is rejected'
);

-- 12. Closed lab month rejects manual supplier adjustment
RESET ROLE;
INSERT INTO public.lab_month_events (id, lab_id, period, kind, reason, actor, request)
VALUES ('55555555-5555-4555-8555-555555555501', 'bbbbbbbb-0000-4000-8000-000000000001', DATE '2026-09-01', 'close', 'Close Sept', 'dddddddd-0000-4000-8000-000000000001', '{}'::jsonb);

SELECT throws_ok(
    $$INSERT INTO public.adjustments (entity_type, entity_id, amount, type, date, reason) VALUES ('supplier', 'bbbbbbbb-0000-4000-8000-000000000001', 100.00, 'credit', '2026-09-15', 'Closed month test')$$,
    NULL,
    NULL,
    '18. Manual adjustment for external_lab in a closed month is rejected'
);

-- 13. Doctor credit adjustment applied to a real final_delivered order passes deferred integrity check
INSERT INTO public.doctors (id, name, phone, address, representative_name, doctor_code)
VALUES ('aaaaaaaa-0000-4000-8000-000000000002', 'Test Doctor B', '01000000009', 'Cairo', 'Rep B', 'TDB01')
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.orders (
    id, case_id, doctor_id, patient_name, items, total_price, cost, lab_cost, shade,
    production_status, delivery_date, actual_delivery_date
) VALUES (
    '66666666-6666-4666-8666-666666666601', 'TEST-DELIV-001', 'aaaaaaaa-0000-4000-8000-000000000002',
    'Delivered Patient', '[]', 1500.00, 0, 0, 'A1', 'final_delivered', '2026-11-12', '2026-11-12'
);
SET CONSTRAINTS ALL IMMEDIATE;
SET CONSTRAINTS ALL DEFERRED;

INSERT INTO public.adjustments (id, entity_type, entity_id, amount, type, date, reason)
VALUES ('11111111-1111-4111-8111-111111111104', 'doctor', 'aaaaaaaa-0000-4000-8000-000000000002', 300.00, 'credit', '2026-11-13', 'Delivered order discount');
SET CONSTRAINTS ALL IMMEDIATE;
SET CONSTRAINTS ALL DEFERRED;

SELECT is(
    (SELECT remaining_amount FROM public.financial_obligations WHERE order_id = '66666666-6666-4666-8666-666666666601' AND entity_type = 'doctor' AND status <> 'void'),
    1200.00::numeric(12,2),
    '19. Doctor credit adjustment reduces final_delivered order obligation to 1200.00 and passes deferred integrity guard'
);

-- 14. Voiding/re-pricing that order to 0 returns the 300.00 adjustment credit to account_credits
UPDATE public.orders
SET total_price = 0
WHERE id = '66666666-6666-4666-8666-666666666601';
SET CONSTRAINTS ALL IMMEDIATE;
SET CONSTRAINTS ALL DEFERRED;

SELECT is(
    (SELECT remaining_amount FROM public.account_credits WHERE source_adjustment_id = '11111111-1111-4111-8111-111111111104' AND status = 'active'),
    300.00::numeric(12,2),
    '20. Cancelling delivered order returns 300.00 adjustment credit to account_credits'
);

-- 15. Lab payment reconciliation allocates to supplier credit adjustment obligation (order_id IS NULL)
INSERT INTO public.transactions (id, type, amount, category, date, description, entity_type, entity_id, status, is_approved)
VALUES ('77777777-7777-4777-8777-777777777701', 'expense', 700.00, 'supplier_payment', '2026-11-15', 'Pay supplier adjustment', 'supplier', 'bbbbbbbb-0000-4000-8000-000000000001', 'approved', TRUE);

SET LOCAL ROLE authenticated;
SELECT public.apply_lab_payment_reconciliation(
    'bbbbbbbb-0000-4000-8000-000000000001',
    public.preview_lab_payment_reconciliation('bbbbbbbb-0000-4000-8000-000000000001')
) IS NOT NULL AS lab_reconcile_ok;
RESET ROLE;

SELECT is(
    (SELECT status || ':' || remaining_amount::text FROM public.financial_obligations WHERE adjustment_id = '22222222-2222-4222-8222-222222222201' AND status <> 'void'),
    'paid:0.00',
    '21. Lab payment reconciliation pays supplier credit adjustment obligation (order_id IS NULL)'
);

-- 16. Deleting a CHARGE adjustment voids its obligation cleanly without violating CHECK
DELETE FROM public.adjustments WHERE id = '11111111-1111-4111-8111-111111111103';

SELECT is(
    (SELECT COUNT(*)::int FROM public.financial_obligations WHERE entity_type = 'doctor' AND entity_id = 'aaaaaaaa-0000-4000-8000-000000000001' AND status = 'void' AND adjustment_id IS NULL),
    1,
    '22. Deleting a doctor CHARGE adjustment voids its obligation cleanly'
);

-- 17. Direct INSERT or UPDATE setting lab_month_event_id is rejected
SELECT throws_ok(
    $$INSERT INTO public.adjustments (entity_type, entity_id, amount, type, date, reason, lab_month_event_id) VALUES ('supplier', 'bbbbbbbb-0000-4000-8000-000000000001', 50.00, 'charge', '2026-11-15', 'Direct event', '44444444-4444-4444-8444-444444444401')$$,
    '42501',
    NULL,
    '23. Direct INSERT with lab_month_event_id is rejected'
);

SELECT throws_ok(
    $$UPDATE public.adjustments SET lab_month_event_id = '44444444-4444-4444-8444-444444444401' WHERE id = '22222222-2222-4222-8222-222222222201'$$,
    '42501',
    NULL,
    '24. Direct UPDATE setting lab_month_event_id is rejected'
);

SELECT * FROM finish();
ROLLBACK;
