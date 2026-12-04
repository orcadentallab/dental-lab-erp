begin;
set search_path = public, extensions;
select no_plan();

create function pg_temp.ref(n integer) returns uuid language sql immutable as $$
    select ('9db00000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid
$$;

insert into auth.users(id, email) values (pg_temp.ref(1), 'cross-claim-qa@example.test');
insert into public.users(id, auth_id, username, role, name, is_active)
values (pg_temp.ref(1), pg_temp.ref(1), 'cross_claim_qa', 'admin', 'Cross Claim QA', true);
select set_config('request.jwt.claim.sub', pg_temp.ref(1)::text, true);

insert into public.suppliers(id, name, phone)
values (pg_temp.ref(2), 'Synthetic Cross Claim Lab', '01000000099');
insert into public.doctors(id, name, phone, address, doctor_code, representative_name)
values (pg_temp.ref(3), 'Synthetic Cross Claim Clinic', '01000000098', 'QA', 'CLAIM-X-QA', 'QA');

-- 1) Order delivered in November, but actively linked on October claim.
-- 2) Order delivered in November, linked on October claim ONLY via a rejected line.
insert into public.orders(id, case_id, doctor_id, patient_name, items, total_price, cost, lab_cost, shade,
    production_status, delivery_date, accounting_delivery_date, supplier_id)
values
    (pg_temp.ref(10), '9995-261102-801', pg_temp.ref(3), 'Patient Cross Linked', '[]'::jsonb, 0, 500, 500, 'A1',
        'final_delivered', date '2026-11-02', date '2026-11-02', pg_temp.ref(2)),
    (pg_temp.ref(11), '9995-261105-802', pg_temp.ref(3), 'Patient Rejected Oct', '[]'::jsonb, 0, 400, 400, 'A1',
        'final_delivered', date '2026-11-05', date '2026-11-05', pg_temp.ref(2));

insert into public.order_items(order_id, product_type, teeth_numbers, price, shade, count) values
    (pg_temp.ref(10), 'Zirconia', to_jsonb(array['11']), 0, 'A1', 1),
    (pg_temp.ref(11), 'Zirconia', to_jsonb(array['12']), 0, 'A1', 1);

insert into public.lab_claims(id, lab_id, period, status, claimed_total) values
    (pg_temp.ref(20), pg_temp.ref(2), date '2026-10-01', 'reviewed', 500),
    (pg_temp.ref(21), pg_temp.ref(2), date '2026-11-01', 'draft', 500);

insert into public.lab_claim_lines(id, claim_id, line_no, claimed_amount, matched_order_id, match_status, raw_text) values
    (pg_temp.ref(30), pg_temp.ref(20), 1, 500, pg_temp.ref(10), 'matched',
        '{"patientName":"Patient Cross Linked","service":"Zirconia","date":"2026-11-02","units":1,"teeth":"11"}'::jsonb),
    (pg_temp.ref(31), pg_temp.ref(20), 2, 400, pg_temp.ref(11), 'review_required',
        '{"patientName":"Patient Rejected Oct","service":"Zirconia","date":"2026-11-05","units":1,"teeth":"12"}'::jsonb),
    (pg_temp.ref(32), pg_temp.ref(21), 1, 500, null, 'review_required',
        '{"patientName":"Patient Cross Linked","service":"Different Service Name","date":"2026-11-02","units":1,"teeth":"11"}'::jsonb);

-- Reject the second October line so it should NOT suppress November alerts or trigger previously_billed.
select public.save_lab_claim_decision(pg_temp.ref(31), pg_temp.ref(11), 'reject', 0, 'Rejected duplicate', '{}'::jsonb, null);

-- Test 1: November alert shows only pg_temp.ref(11) (unmatched_orders = 1), NOT pg_temp.ref(10).
select is(
    (select (a->>'unmatched_orders')::int
     from jsonb_array_elements(public.lab_claim_reconciliation_alerts(date '2026-11-01')) a
     where a->>'lab_id' = pg_temp.ref(2)::text and a->>'period' = '2026-11-01'),
    1,
    'November alerts exclude order actively linked on October claim, but keep order whose October line was rejected'
);

-- Test 2: compute_lab_claim_suggestions excludes pg_temp.ref(10) from unclaimed, keeps pg_temp.ref(11).
select ok(
    not exists(
        select 1 from jsonb_array_elements(public.compute_lab_claim_suggestions(pg_temp.ref(21))->'unclaimed') u
        where u->>'orderId' = pg_temp.ref(10)::text
    ),
    'unclaimed list excludes order actively linked on October claim'
);
select ok(
    exists(
        select 1 from jsonb_array_elements(public.compute_lab_claim_suggestions(pg_temp.ref(21))->'unclaimed') u
        where u->>'orderId' = pg_temp.ref(11)::text
    ),
    'unclaimed list keeps order whose October link was rejected'
);

-- Test 3: Trying to bill pg_temp.ref(10) again in November triggers previously_billed and exact = false even with different service name.
select ok(
    (public.compute_lab_claim_suggestions(pg_temp.ref(21))->'lines'->0->'warnings') ? 'previously_billed',
    'double-billing candidate triggers previously_billed warning regardless of service name'
);
select is(
    (public.compute_lab_claim_suggestions(pg_temp.ref(21))->'lines'->0->>'exact')::boolean,
    false,
    'previously_billed candidate is never marked exact for auto-acceptance'
);

-- Test 4: Closing October removes October from alerts.
select lives_ok(
    $$select public.lab_month_action(pg_temp.ref(2), date '2026-10-01', pg_temp.ref(40), 'close', 'QA close Oct', '{}'::jsonb)$$,
    'October can be closed'
);
select ok(
    not exists(
        select 1 from jsonb_array_elements(public.lab_claim_reconciliation_alerts(date '2026-11-01')) a
        where a->>'lab_id' = pg_temp.ref(2)::text and a->>'period' = '2026-10-01'
    ),
    'closed month is excluded from reconciliation alerts'
);

select * from finish();
rollback;
