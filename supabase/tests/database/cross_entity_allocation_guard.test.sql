BEGIN;

SET search_path TO public, extensions;

SELECT plan(33);

CREATE FUNCTION pg_temp.xref(n INTEGER) RETURNS UUID
LANGUAGE SQL IMMUTABLE AS $$
    SELECT ('9ec00000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid
$$;

-- Actors
INSERT INTO auth.users (id, email)
VALUES (pg_temp.xref(1), 'cross-entity-guard@example.test');

INSERT INTO public.users (id, auth_id, username, role, name, is_active)
VALUES (pg_temp.xref(1), pg_temp.xref(1), 'cross_entity_guard_admin', 'admin', 'Cross Entity Guard Admin', TRUE);

SELECT set_config('request.jwt.claim.sub', pg_temp.xref(1)::text, TRUE);

-- Labs & doctors (isolated per scenario so FIFO credit auto-apply never crosses scenarios)
INSERT INTO public.suppliers (id, name, phone, supplier_type) VALUES
    (pg_temp.xref(10), 'Guard Lab A', '01000000101', 'external_lab'),
    (pg_temp.xref(11), 'Guard Lab B', '01000000102', 'external_lab'),
    (pg_temp.xref(12), 'Guard Lab C', '01000000103', 'external_lab'),
    (pg_temp.xref(13), 'Guard Lab D', '01000000104', 'external_lab');

INSERT INTO public.doctors (id, name, phone, address, doctor_code, representative_name, is_center, parent_id) VALUES
    (pg_temp.xref(20), 'Guard Lab Fixture Doc', '01000000201', 'QA', 'XGUARD-LAB', 'QA', FALSE, NULL),
    (pg_temp.xref(21), 'Guard Solo Doctor B',   '01000000202', 'QA', 'XGUARD-B',   'QA', FALSE, NULL),
    (pg_temp.xref(22), 'Guard Center',          '01000000203', 'QA', 'XGUARD-C',   'QA', TRUE,  NULL),
    (pg_temp.xref(23), 'Guard Branch 1',        '01000000204', 'QA', 'XGUARD-C1',  'QA', FALSE, pg_temp.xref(22)),
    (pg_temp.xref(24), 'Guard Branch 2',        '01000000205', 'QA', 'XGUARD-C2',  'QA', FALSE, pg_temp.xref(22)),
    (pg_temp.xref(25), 'Guard Solo Doctor A',   '01000000206', 'QA', 'XGUARD-A',   'QA', FALSE, NULL);

-- ---------------------------------------------------------------------------
-- 1. Same-lab cost reduction: transfers within Lab A, excess becomes Lab A credit
-- ---------------------------------------------------------------------------
INSERT INTO public.orders (
    id, case_id, doctor_id, patient_name, items, total_price, cost, lab_cost, shade,
    production_status, delivery_date, actual_delivery_date, supplier_id
) VALUES (
    pg_temp.xref(101), '9998-261101-001', pg_temp.xref(20), 'Same lab cost case', '[]',
    0, 500, 500, 'A1', 'final_delivered', '2026-11-01', '2026-11-01', pg_temp.xref(10)
);

INSERT INTO public.transactions (
    id, type, amount, category, date, description, entity_type, entity_id, status, is_approved
) VALUES (
    pg_temp.xref(201), 'expense', 500, 'supplier_payment', '2026-11-02', 'Lab A payment 1',
    'supplier', pg_temp.xref(10), 'approved', TRUE
);
SET CONSTRAINTS ALL IMMEDIATE;
SET CONSTRAINTS ALL DEFERRED;

UPDATE public.orders
SET cost = 300, lab_cost = 300
WHERE id = pg_temp.xref(101);
SET CONSTRAINTS ALL IMMEDIATE;
SET CONSTRAINTS ALL DEFERRED;

SELECT is(
    (SELECT allocated_amount FROM public.financial_obligations
     WHERE order_id = pg_temp.xref(101) AND entity_type = 'external_lab' AND status <> 'void'),
    300::numeric,
    'same-lab cost reduction transfers 300 to the replacement obligation'
);

SELECT is(
    (SELECT COALESCE(SUM(remaining_amount), 0) FROM public.account_credits
     WHERE source_transaction_id = pg_temp.xref(201) AND entity_id = pg_temp.xref(10) AND status = 'active'),
    200::numeric,
    'same-lab cost reduction turns the 200 excess into Lab A credit'
);

-- ---------------------------------------------------------------------------
-- 2. Cross-lab order move (Lab C -> Lab B):
--    Lab B gets 0 leaked allocation; Lab C keeps full 400, skips closed Sep
--    month (150), pays open Nov obligation (250), leaves 150 active credit.
-- ---------------------------------------------------------------------------
INSERT INTO public.orders (
    id, case_id, doctor_id, patient_name, items, total_price, cost, lab_cost, shade,
    production_status, delivery_date, actual_delivery_date, supplier_id
) VALUES
    (pg_temp.xref(104), '9998-260912-004', pg_temp.xref(20), 'Lab C closed Sep case', '[]',
     0, 150, 150, 'A1', 'final_delivered', '2026-09-12', '2026-09-12', pg_temp.xref(12)),
    (pg_temp.xref(106), '9998-261114-006', pg_temp.xref(20), 'Move Lab C to Lab B case', '[]',
     0, 400, 400, 'A1', 'final_delivered', '2026-11-14', '2026-11-14', pg_temp.xref(12)),
    (pg_temp.xref(107), '9998-261110-007', pg_temp.xref(20), 'Lab C open pending delivery', '[]',
     0, 250, 250, 'A1', 'in_production', '2026-11-10', NULL, pg_temp.xref(12));

INSERT INTO public.lab_month_events (id, lab_id, period, kind, reason, actor, request)
VALUES (pg_temp.xref(302), pg_temp.xref(12), '2026-09-01', 'close', 'Close Sep for Lab C in test', pg_temp.xref(1), '{}');

INSERT INTO public.transactions (
    id, type, amount, category, date, description, entity_type, entity_id, status, is_approved
) VALUES (
    pg_temp.xref(202), 'expense', 400, 'supplier_payment', '2026-11-14', 'Lab C payment for 106',
    'supplier', pg_temp.xref(12), 'approved', TRUE
);
SET CONSTRAINTS ALL IMMEDIATE;
SET CONSTRAINTS ALL DEFERRED;

-- Deliver 107 so Lab C has an open unpaid 250 obligation in Nov, while 104 (150) is closed in Sep
UPDATE public.orders
SET production_status = 'final_delivered', actual_delivery_date = '2026-11-10'
WHERE id = pg_temp.xref(107);
SET CONSTRAINTS ALL IMMEDIATE;
SET CONSTRAINTS ALL DEFERRED;

-- Move 106 from Lab C to Lab B with cost 350
UPDATE public.orders
SET supplier_id = pg_temp.xref(11), cost = 350, lab_cost = 350
WHERE id = pg_temp.xref(106);
SET CONSTRAINTS ALL IMMEDIATE;
SET CONSTRAINTS ALL DEFERRED;

SELECT is(
    (SELECT allocated_amount FROM public.financial_obligations
     WHERE order_id = pg_temp.xref(106) AND entity_id = pg_temp.xref(11) AND entity_type = 'external_lab' AND status <> 'void'),
    0::numeric,
    'moving a paid order from Lab C to Lab B leaves Lab B obligation with 0 allocated'
);

SELECT is(
    (SELECT remaining_amount || ':' || status FROM public.financial_obligations
     WHERE order_id = pg_temp.xref(106) AND entity_id = pg_temp.xref(11) AND entity_type = 'external_lab' AND status <> 'void'),
    '350.00:unpaid',
    'Lab B replacement obligation remains 350.00 unpaid'
);

SELECT is(
    (SELECT allocated_amount FROM public.financial_obligations
     WHERE order_id = pg_temp.xref(104) AND entity_id = pg_temp.xref(12) AND entity_type = 'external_lab' AND status <> 'void'),
    150::numeric,
    'closed-month Lab C obligation receives 150 oldest-first from freed credit reconciliation'
);

SELECT is(
    (SELECT allocated_amount FROM public.financial_obligations
     WHERE order_id = pg_temp.xref(107) AND entity_id = pg_temp.xref(12) AND entity_type = 'external_lab' AND status <> 'void'),
    250::numeric,
    'open-month Lab C obligation receives remaining 250 from the freed Lab C payment'
);

SELECT is(
    (SELECT COALESCE(SUM(remaining_amount), 0) FROM public.account_credits
     WHERE source_transaction_id = pg_temp.xref(202) AND entity_id = pg_temp.xref(12) AND status = 'active'),
    0::numeric,
    'no active credit remains after paying both Lab C obligations oldest-first'
);

-- ---------------------------------------------------------------------------
-- 3. Direct call to reallocate_voided_obligation_allocations across labs
-- ---------------------------------------------------------------------------
INSERT INTO public.orders (
    id, case_id, doctor_id, patient_name, items, total_price, cost, lab_cost, shade,
    production_status, delivery_date, actual_delivery_date, supplier_id
) VALUES
    (pg_temp.xref(108), '9998-261116-008', pg_temp.xref(20), 'Direct call Lab D source', '[]',
     0, 300, 300, 'A1', 'final_delivered', '2026-11-16', '2026-11-16', pg_temp.xref(13)),
    (pg_temp.xref(109), '9998-261116-009', pg_temp.xref(20), 'Direct call Lab B target', '[]',
     0, 300, 300, 'A1', 'final_delivered', '2026-11-16', '2026-11-16', pg_temp.xref(11));

INSERT INTO public.transactions (
    id, type, amount, category, date, description, entity_type, entity_id, status, is_approved
) VALUES (
    pg_temp.xref(203), 'expense', 300, 'supplier_payment', '2026-11-16', 'Lab D payment',
    'supplier', pg_temp.xref(13), 'approved', TRUE
);
SET CONSTRAINTS ALL IMMEDIATE;
SET CONSTRAINTS ALL DEFERRED;

UPDATE public.financial_obligations
SET status = 'void'
WHERE order_id = pg_temp.xref(108) AND entity_id = pg_temp.xref(13) AND status <> 'void';

SELECT lives_ok(
    $$SELECT public.reallocate_voided_obligation_allocations(
        (SELECT id FROM public.financial_obligations WHERE order_id = pg_temp.xref(108) AND entity_id = pg_temp.xref(13) LIMIT 1),
        (SELECT id FROM public.financial_obligations WHERE order_id = pg_temp.xref(109) AND entity_id = pg_temp.xref(11) AND status <> 'void' LIMIT 1),
        pg_temp.xref(1)
    )$$,
    'direct cross-lab reallocate call completes safely without transferring across labs'
);

SELECT is(
    (SELECT allocated_amount FROM public.financial_obligations
     WHERE order_id = pg_temp.xref(109) AND entity_id = pg_temp.xref(11) AND status <> 'void'),
    0::numeric,
    'direct cross-lab reallocate leaves target Lab B obligation at 0 allocated'
);

SELECT is(
    (SELECT remaining_amount FROM public.account_credits
     WHERE source_transaction_id = pg_temp.xref(203) AND entity_id = pg_temp.xref(13) AND status = 'active'),
    300::numeric,
    'direct cross-lab reallocate returns full 300 to original Lab D account_credits'
);

-- ---------------------------------------------------------------------------
-- 4. Cross-doctor order move (Solo Doctor A -> Solo Doctor B): no leak
-- ---------------------------------------------------------------------------
INSERT INTO public.orders (
    id, case_id, doctor_id, patient_name, items, total_price, cost, shade,
    production_status, delivery_date, actual_delivery_date
) VALUES (
    pg_temp.xref(110), '9998-261117-010', pg_temp.xref(25), 'Cross doctor move case', '[]',
    600, 0, 'A1', 'final_delivered', '2026-11-17', '2026-11-17'
);

INSERT INTO public.transactions (
    id, type, amount, category, date, description, entity_type, entity_id, status, is_approved
) VALUES (
    pg_temp.xref(204), 'income', 600, 'doctor_payment', '2026-11-17', 'Doctor A collection',
    'doctor', pg_temp.xref(25), 'approved', TRUE
);

UPDATE public.orders
SET doctor_id = pg_temp.xref(21)
WHERE id = pg_temp.xref(110);

SELECT is(
    (SELECT allocated_amount FROM public.financial_obligations
     WHERE order_id = pg_temp.xref(110) AND entity_type = 'doctor' AND entity_id = pg_temp.xref(21) AND status <> 'void'),
    0::numeric,
    'moving a paid order from Doctor A to Doctor B leaves Doctor B receivable unpaid'
);

SELECT is(
    (SELECT remaining_amount FROM public.account_credits
     WHERE source_transaction_id = pg_temp.xref(204) AND entity_type = 'doctor' AND entity_id = pg_temp.xref(25) AND status = 'active'),
    600::numeric,
    'moving a paid order across doctors returns 600 credit to Doctor A'
);

SELECT is(
    (SELECT COUNT(*)::integer FROM public.payment_allocations
     WHERE payment_transaction_id = pg_temp.xref(204) AND status = 'active'),
    0,
    'moving a paid order across doctors leaves 0 active allocations for Doctor A payment'
);

-- ---------------------------------------------------------------------------
-- 5. Same-center doctor move (Branch 1 -> Branch 2 under Center): transfers
-- ---------------------------------------------------------------------------
INSERT INTO public.orders (
    id, case_id, doctor_id, patient_name, items, total_price, cost, shade,
    production_status, delivery_date, actual_delivery_date
) VALUES (
    pg_temp.xref(111), '9998-261118-011', pg_temp.xref(23), 'Same center move case', '[]',
    450, 0, 'A1', 'final_delivered', '2026-11-18', '2026-11-18'
);

INSERT INTO public.transactions (
    id, type, amount, category, date, description, entity_type, entity_id, status, is_approved
) VALUES (
    pg_temp.xref(205), 'income', 450, 'doctor_payment', '2026-11-18', 'Center collection',
    'doctor', pg_temp.xref(22), 'approved', TRUE
);

UPDATE public.orders
SET doctor_id = pg_temp.xref(24)
WHERE id = pg_temp.xref(111);

SELECT is(
    (SELECT allocated_amount FROM public.financial_obligations
     WHERE order_id = pg_temp.xref(111) AND entity_type = 'doctor' AND entity_id = pg_temp.xref(24) AND status <> 'void'),
    450::numeric,
    'moving an order between branches of the same center transfers the allocation'
);

SELECT is(
    (SELECT COALESCE(SUM(remaining_amount), 0) FROM public.account_credits
     WHERE source_transaction_id = pg_temp.xref(205) AND status = 'active'),
    0::numeric,
    'same-center branch transfer leaves zero unused center credit'
);

-- ---------------------------------------------------------------------------
-- 6. DB guard trigger on payment_allocations
-- ---------------------------------------------------------------------------
SELECT throws_ok(
    $$INSERT INTO public.payment_allocations (
        payment_transaction_id, obligation_id, entity_type, entity_id, direction,
        allocated_amount, allocation_method, status
    ) VALUES (
        pg_temp.xref(203),
        (SELECT id FROM public.financial_obligations WHERE order_id = pg_temp.xref(109) AND entity_id = pg_temp.xref(11) AND status <> 'void' LIMIT 1),
        'external_lab', pg_temp.xref(11), 'payable', 50, 'manual', 'active'
    )$$,
    'P0001',
    NULL,
    'guard rejects active insert when payment tx belongs to Lab D and obligation belongs to Lab B (pa.entity_id = Lab B)'
);

SELECT throws_ok(
    $$INSERT INTO public.payment_allocations (
        payment_transaction_id, obligation_id, entity_type, entity_id, direction,
        allocated_amount, allocation_method, status
    ) VALUES (
        pg_temp.xref(203),
        (SELECT id FROM public.financial_obligations WHERE order_id = pg_temp.xref(109) AND entity_id = pg_temp.xref(11) AND status <> 'void' LIMIT 1),
        'external_lab', pg_temp.xref(13), 'payable', 50, 'manual', 'active'
    )$$,
    'P0001',
    NULL,
    'guard rejects active insert when payment tx belongs to Lab D and obligation belongs to Lab B (pa.entity_id = Lab D)'
);

SELECT throws_ok(
    $$INSERT INTO public.payment_allocations (
        payment_transaction_id, obligation_id, entity_type, entity_id, direction,
        allocated_amount, allocation_method, status
    ) VALUES (
        pg_temp.xref(203),
        (SELECT id FROM public.financial_obligations WHERE order_id = pg_temp.xref(109) AND entity_id = pg_temp.xref(11) AND status <> 'void' LIMIT 1),
        'doctor', pg_temp.xref(11), 'receivable', 50, 'manual', 'active'
    )$$,
    'P0001',
    NULL,
    'guard rejects active insert when entity_type or direction mismatches obligation'
);

-- Simulate a historical reversed cross-entity row and verify re-activation is blocked
INSERT INTO public.payment_allocations (
    id, payment_transaction_id, obligation_id, entity_type, entity_id, direction,
    allocated_amount, allocation_method, status
) VALUES (
    pg_temp.xref(401),
    pg_temp.xref(203),
    (SELECT id FROM public.financial_obligations WHERE order_id = pg_temp.xref(109) AND entity_id = pg_temp.xref(11) AND status <> 'void' LIMIT 1),
    'external_lab', pg_temp.xref(11), 'payable', 50, 'correction_transfer', 'reversed'
);

SELECT ok(
    EXISTS (SELECT 1 FROM public.payment_allocations WHERE id = pg_temp.xref(401) AND status = 'reversed'),
    'historical reversed cross-entity row remains permissible when status is reversed'
);

SELECT throws_ok(
    $$UPDATE public.payment_allocations SET status = 'active' WHERE id = pg_temp.xref(401)$$,
    'P0001',
    NULL,
    'guard rejects updating a reversed cross-entity allocation back to active'
);

-- Valid same-lab allocation & reversal succeed
INSERT INTO public.transactions (
    id, type, amount, category, date, description, entity_type, entity_id, status, is_approved
) VALUES (
    pg_temp.xref(206), 'expense', 50, 'supplier_payment', '2026-11-19', 'Lab B manual payment',
    'supplier', pg_temp.xref(11), 'approved', TRUE
);

INSERT INTO public.payment_allocations (
    id, payment_transaction_id, obligation_id, entity_type, entity_id, direction,
    allocated_amount, allocation_method, status
) VALUES (
    pg_temp.xref(402),
    pg_temp.xref(206),
    (SELECT id FROM public.financial_obligations WHERE order_id = pg_temp.xref(109) AND entity_id = pg_temp.xref(11) AND status <> 'void' LIMIT 1),
    'external_lab', pg_temp.xref(11), 'payable', 50, 'manual', 'active'
);

SELECT is(
    (SELECT status FROM public.payment_allocations WHERE id = pg_temp.xref(402)),
    'active',
    'guard allows valid same-lab active allocation insert'
);

UPDATE public.payment_allocations SET status = 'reversed' WHERE id = pg_temp.xref(402);

SELECT is(
    (SELECT status FROM public.payment_allocations WHERE id = pg_temp.xref(402)),
    'reversed',
    'guard allows reversing a valid allocation'
);

-- ---------------------------------------------------------------------------
-- 7. Security posture check on new SECURITY DEFINER functions
-- ---------------------------------------------------------------------------
SELECT ok(
    NOT has_function_privilege('anon', 'public.resolve_allocation_canonical_entity_id(text,uuid)', 'EXECUTE')
    AND NOT has_function_privilege('authenticated', 'public.resolve_allocation_canonical_entity_id(text,uuid)', 'EXECUTE'),
    'new SECURITY DEFINER helper revokes EXECUTE from anon and authenticated'
);

-- ---------------------------------------------------------------------------
-- 8. Closed-month runtime refusal (supplier move, cost edit, direct reallocate)
-- ---------------------------------------------------------------------------
SELECT throws_ok(
    $$UPDATE public.orders SET supplier_id = pg_temp.xref(11) WHERE id = pg_temp.xref(104)$$,
    'P0001',
    NULL,
    'sync_single_order_obligation refuses supplier move on closed-month obligation'
);

SELECT throws_ok(
    $$UPDATE public.orders SET cost = 200, lab_cost = 200 WHERE id = pg_temp.xref(104)$$,
    'P0001',
    NULL,
    'sync_single_order_obligation refuses cost edit on closed-month obligation'
);

-- Create a paid obligation in open Aug for Lab A, then close Aug, then test direct reallocate refusal
INSERT INTO public.orders (
    id, case_id, doctor_id, patient_name, items, total_price, cost, lab_cost, shade,
    production_status, delivery_date, actual_delivery_date, supplier_id
) VALUES (
    pg_temp.xref(112), '9998-260810-012', pg_temp.xref(20), 'Closed source reversal test', '[]',
    0, 100, 100, 'A1', 'final_delivered', '2026-08-10', '2026-08-10', pg_temp.xref(10)
);
INSERT INTO public.transactions (
    id, type, amount, category, date, description, entity_type, entity_id, status, is_approved
) VALUES (
    pg_temp.xref(207), 'expense', 100, 'supplier_payment', '2026-08-11', 'Lab A Aug payment',
    'supplier', pg_temp.xref(10), 'approved', TRUE
);
SET CONSTRAINTS ALL IMMEDIATE;
SET CONSTRAINTS ALL DEFERRED;

INSERT INTO public.lab_month_events (id, lab_id, period, kind, reason, actor, request)
VALUES (pg_temp.xref(303), pg_temp.xref(10), '2026-08-01', 'close', 'Close Aug for Lab A in test', pg_temp.xref(1), '{}');

SELECT throws_ok(
    $$SELECT public.reallocate_voided_obligation_allocations(
        (SELECT id FROM public.financial_obligations WHERE order_id = pg_temp.xref(112) AND entity_id = pg_temp.xref(10) AND status <> 'void' LIMIT 1),
        NULL,
        pg_temp.xref(1)
    )$$,
    'P0001',
    NULL,
    'reallocate_voided_obligation_allocations refuses reversing a closed-month paid obligation'
);

-- ---------------------------------------------------------------------------
-- 9. Branch/center-funded cross-entity move returns credit to Center (payer)
-- ---------------------------------------------------------------------------
INSERT INTO public.orders (
    id, case_id, doctor_id, patient_name, items, total_price, cost, shade,
    production_status, delivery_date, actual_delivery_date
) VALUES (
    pg_temp.xref(113), '9998-261120-013', pg_temp.xref(23), 'Branch funded by Center', '[]',
    350, 0, 'A1', 'final_delivered', '2026-11-20', '2026-11-20'
);
INSERT INTO public.transactions (
    id, type, amount, category, date, description, entity_type, entity_id, status, is_approved
) VALUES (
    pg_temp.xref(208), 'income', 350, 'doctor_payment', '2026-11-20', 'Center payment for Branch 1',
    'doctor', pg_temp.xref(22), 'approved', TRUE
);
SET CONSTRAINTS ALL IMMEDIATE;
SET CONSTRAINTS ALL DEFERRED;

UPDATE public.orders
SET doctor_id = pg_temp.xref(21)
WHERE id = pg_temp.xref(113);

SELECT is(
    (SELECT COUNT(*)::integer FROM public.payment_allocations
     WHERE payment_transaction_id = pg_temp.xref(208) AND status = 'active'),
    0,
    'branch-to-unrelated-doctor move leaves 0 active allocations for Center payment'
);

SELECT is(
    (SELECT entity_id FROM public.account_credits
     WHERE source_transaction_id = pg_temp.xref(208) AND status = 'active' LIMIT 1),
    pg_temp.xref(22),
    'branch-to-unrelated-doctor move returns credit to Center (source transaction payer), not Branch'
);

-- ---------------------------------------------------------------------------
-- 10. Legacy mismatched allocation returns credit to source transaction payer
-- ---------------------------------------------------------------------------
INSERT INTO public.orders (
    id, case_id, doctor_id, patient_name, items, total_price, cost, lab_cost, shade,
    production_status, delivery_date, actual_delivery_date, supplier_id
) VALUES (
    pg_temp.xref(114), '9998-261121-014', pg_temp.xref(20), 'Legacy mismatch case', '[]',
    0, 200, 200, 'A1', 'final_delivered', '2026-11-21', '2026-11-21', pg_temp.xref(11)
);
INSERT INTO public.transactions (
    id, type, amount, category, date, description, entity_type, entity_id, status, is_approved
) VALUES (
    pg_temp.xref(209), 'expense', 200, 'supplier_payment', '2026-11-21', 'Lab D legacy leaked payment',
    'supplier', pg_temp.xref(13), 'approved', TRUE
);
SET CONSTRAINTS ALL IMMEDIATE;
SET CONSTRAINTS ALL DEFERRED;

SET LOCAL session_replication_role = replica;
INSERT INTO public.payment_allocations (
    id, payment_transaction_id, obligation_id, entity_type, entity_id, direction,
    allocated_amount, allocation_method, status
) VALUES (
    pg_temp.xref(403),
    pg_temp.xref(209),
    (SELECT id FROM public.financial_obligations WHERE order_id = pg_temp.xref(114) AND entity_id = pg_temp.xref(11) AND status <> 'void' LIMIT 1),
    'external_lab', pg_temp.xref(11), 'payable', 200, 'correction_transfer', 'active'
);
UPDATE public.financial_obligations
SET allocated_amount = 200, status = 'paid'
WHERE order_id = pg_temp.xref(114) AND entity_id = pg_temp.xref(11) AND status <> 'void';
SET LOCAL session_replication_role = origin;

UPDATE public.orders
SET cost = 150, lab_cost = 150
WHERE id = pg_temp.xref(114);
SET CONSTRAINTS ALL IMMEDIATE;
SET CONSTRAINTS ALL DEFERRED;

SELECT is(
    (SELECT allocated_amount FROM public.financial_obligations
     WHERE order_id = pg_temp.xref(114) AND entity_id = pg_temp.xref(11) AND status <> 'void'),
    0::numeric,
    'legacy mismatch: Lab B replacement obligation receives 0 allocated'
);

SELECT is(
    (SELECT entity_id || ':' || remaining_amount::text || ':' || COALESCE(metadata->>'legacySourceMismatch', 'false')
     FROM public.account_credits
     WHERE source_transaction_id = pg_temp.xref(209) AND status = 'active' LIMIT 1),
    pg_temp.xref(13)::text || ':200.00:true',
    'legacy mismatch: full 200 credit returned to Lab D (source transaction payer) with legacySourceMismatch flag'
);

-- ---------------------------------------------------------------------------
-- 11. Deferred trigger suppression, closed-month re-insert, and doctor FIFO closed-month filter
-- ---------------------------------------------------------------------------
INSERT INTO public.orders (
    id, case_id, doctor_id, patient_name, items, total_price, cost, lab_cost, shade,
    production_status, delivery_date, actual_delivery_date, supplier_id
) VALUES (
    pg_temp.xref(115), '9998-261122-015', pg_temp.xref(20), 'Suppress trigger case', '[]',
    0, 120, 120, 'A1', 'final_delivered', '2026-11-22', '2026-11-22', pg_temp.xref(11)
);
INSERT INTO public.transactions (
    id, type, amount, category, date, description, entity_type, entity_id, status, is_approved
) VALUES (
    pg_temp.xref(210), 'expense', 120, 'supplier_payment', '2026-11-22', 'Unrelated Lab B payment',
    'supplier', pg_temp.xref(11), 'approved', TRUE
);
SET CONSTRAINTS ALL IMMEDIATE;
SET CONSTRAINTS ALL DEFERRED;

-- Create an unpaid Lab B obligation in Nov and suppress auto-reconcile while updating another obligation
INSERT INTO public.orders (
    id, case_id, doctor_id, patient_name, items, total_price, cost, lab_cost, shade,
    production_status, delivery_date, actual_delivery_date, supplier_id
) VALUES (
    pg_temp.xref(116), '9998-261123-016', pg_temp.xref(20), 'Unrelated Lab B unpaid', '[]',
    0, 80, 80, 'A1', 'final_delivered', '2026-11-23', '2026-11-23', pg_temp.xref(11)
);
SELECT set_config('orca.suppress_lab_auto_reconcile', '1', TRUE);
UPDATE public.financial_obligations
SET allocated_amount = 0, status = 'unpaid'
WHERE order_id = pg_temp.xref(115) AND entity_id = pg_temp.xref(11) AND status <> 'void';
SET CONSTRAINTS ALL IMMEDIATE;
SET CONSTRAINTS ALL DEFERRED;
SELECT set_config('orca.suppress_lab_auto_reconcile', '0', TRUE);

SELECT is(
    (SELECT allocated_amount FROM public.financial_obligations
     WHERE order_id = pg_temp.xref(116) AND entity_id = pg_temp.xref(11) AND status <> 'void'),
    0::numeric,
    'suppress_lab_auto_reconcile keeps unrelated Lab B obligation at 0 allocated'
);

-- Closed-month INSERT when a voided/other obligation exists for same order is refused
SELECT throws_ok(
    $$SELECT public.sync_single_order_obligation(
        pg_temp.xref(104), 'external_lab', pg_temp.xref(12), 'payable', 'external_lab_issue_settlement',
        'redo', DATE '2026-09-20', 50, 'order', '{}'::jsonb, pg_temp.xref(1), FALSE
    )$$,
    'P0001',
    NULL,
    'sync_single_order_obligation refuses closed-month INSERT when another obligation exists for same order'
);

-- Doctor credit FIFO skips closed accounting_closed_months
INSERT INTO public.doctors (id, name, phone, address, doctor_code, representative_name, is_center, parent_id) VALUES
    (pg_temp.xref(26), 'Guard Closed FIFO Doc', '01000000207', 'QA', 'XGUARD-F', 'QA', FALSE, NULL);
INSERT INTO public.accounting_closed_months (month, reason)
VALUES (date_trunc('month', CURRENT_DATE)::date, 'Close current month in test')
ON CONFLICT (month) DO NOTHING;
INSERT INTO public.orders (
    id, case_id, doctor_id, patient_name, items, total_price, cost, shade,
    production_status, delivery_date, actual_delivery_date
) VALUES (
    pg_temp.xref(117), '9998-260715-017', pg_temp.xref(26), 'Doctor closed month case', '[]',
    100, 0, 'A1', 'final_delivered', CURRENT_DATE, CURRENT_DATE
);
INSERT INTO public.transactions (
    id, type, amount, category, date, description, entity_type, entity_id, status, is_approved
) VALUES (
    pg_temp.xref(211), 'income', 100, 'doctor_payment', '2026-11-24', 'Doctor F payment',
    'doctor', pg_temp.xref(26), 'pending', FALSE
);
SELECT set_config('orca.doctor_fifo_reconciling', '1', TRUE);
INSERT INTO public.account_credits (
    id, entity_type, entity_id, amount, remaining_amount, source, source_transaction_id, status
) VALUES (
    pg_temp.xref(404), 'doctor', pg_temp.xref(26), 100, 100, 'overpayment', pg_temp.xref(211), 'active'
);
SELECT set_config('orca.doctor_fifo_reconciling', '0', TRUE);
SELECT public.apply_entity_credits_fifo('doctor', pg_temp.xref(26), 'receivable', pg_temp.xref(1));

SELECT is(
    (SELECT allocated_amount FROM public.financial_obligations
     WHERE order_id = pg_temp.xref(117) AND entity_type = 'doctor' AND status <> 'void'),
    0::numeric,
    'apply_entity_credits_fifo skips doctor obligation in closed accounting_closed_months'
);

SELECT * FROM finish();
ROLLBACK;
