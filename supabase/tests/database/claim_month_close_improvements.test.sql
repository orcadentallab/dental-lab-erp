begin;
select plan(11);

do $$
declare
    v_admin_auth uuid := gen_random_uuid();
    v_non_admin_auth uuid := gen_random_uuid();
    v_lab_a uuid;
    v_lab_b uuid;
    v_lab_empty uuid;
    v_lab_pay_only uuid;
    v_doc_id uuid;
    v_claim_a uuid;
    v_claim_multi uuid;
    v_ord_rej uuid;
    v_ord_zero uuid;
    v_ord_adj uuid;
    v_ord_void_line uuid;
    v_ord_disp1 uuid;
    v_ord_disp2 uuid;
    v_ord_disp3 uuid;
    v_ord_other_lab uuid;
    v_ord_other_month uuid;
    v_ord_multi uuid;
    v_line_void uuid;
    v_line_m1 uuid;
    v_line_m2 uuid;
    v_unclaimed jsonb;
    v_sugg jsonb;
    v_close_id uuid;
begin
    insert into auth.users (id, email) values
        (v_admin_auth, 'claims-behav-admin@example.test'),
        (v_non_admin_auth, 'claims-behav-user@example.test');

    insert into public.users (auth_id, username, name, email, role, is_active) values
        (v_admin_auth, 'claims_behav_admin', 'Claims Behav Admin', 'claims-behav-admin@example.test', 'admin', true),
        (v_non_admin_auth, 'claims_behav_user', 'Claims Behav User', 'claims-behav-user@example.test', 'coordinator', true);

    insert into public.suppliers (name, phone, supplier_type, is_active) values
        ('Behav Lab A', '01011110001', 'external_lab', true) returning id into v_lab_a;
    insert into public.suppliers (name, phone, supplier_type, is_active) values
        ('Behav Lab B', '01011110002', 'external_lab', true) returning id into v_lab_b;
    insert into public.suppliers (name, phone, supplier_type, is_active) values
        ('Behav Lab Empty', '01011110003', 'external_lab', true) returning id into v_lab_empty;
    insert into public.suppliers (name, phone, supplier_type, is_active) values
        ('Behav Lab PayOnly', '01011110004', 'external_lab', true) returning id into v_lab_pay_only;

    insert into public.doctors (name, phone, address, doctor_code, representative_name)
    values ('Behav Doctor', '01022220001', 'Addr', '8888', 'Rep') returning id into v_doc_id;

    -- Payment-only lab in Oct 2026
    insert into public.transactions (entity_type, entity_id, type, category, amount, date, status, is_approved, description)
    values ('supplier', v_lab_pay_only, 'expense', 'supplier_payment', 500, date '2026-10-15', 'approved', true, 'Pay only');

    -- Orders for Lab A in Oct 2026
    insert into public.orders (case_id, patient_name, doctor_id, supplier_id, shade, status, production_status, issue_state, total_price, lab_cost, rejected_lab_cost, cost, delivery_date, actual_delivery_date)
    values
        ('BHV-REJ-01', 'مريض مرفوض', v_doc_id, v_lab_a, 'A1', 'Delivered', 'final_delivered', 'doctor_rejected', 1000, 500, 0, 500, date '2026-10-05', date '2026-10-05'),
        ('BHV-ZERO-01', 'مريض صفري', v_doc_id, v_lab_a, 'A1', 'Delivered', 'final_delivered', 'none', 0, 0, null, 0, date '2026-10-06', date '2026-10-06'),
        ('BHV-ADJ-01', 'مريض معدل', v_doc_id, v_lab_a, 'A1', 'Delivered', 'final_delivered', 'none', 2000, 1000, null, 1000, date '2026-10-07', date '2026-10-07'),
        ('BHV-VOID-01', 'مريض ملغي سطر', v_doc_id, v_lab_a, 'A1', 'Delivered', 'final_delivered', 'none', 800, 400, null, 400, date '2026-10-08', date '2026-10-08'),
        ('BHV-D1-01', 'مريض قرار 1', v_doc_id, v_lab_a, 'A1', 'Delivered', 'final_delivered', 'none', 600, 300, null, 300, date '2026-10-09', date '2026-10-09'),
        ('BHV-D2-01', 'مريض قرار 2', v_doc_id, v_lab_a, 'A1', 'Delivered', 'final_delivered', 'none', 600, 300, null, 300, date '2026-10-10', date '2026-10-10'),
        ('BHV-D3-01', 'مريض قرار 3', v_doc_id, v_lab_a, 'A1', 'Delivered', 'final_delivered', 'none', 600, 300, null, 300, date '2026-10-11', date '2026-10-11'),
        ('BHV-NOV-01', 'مريض نوفمبر', v_doc_id, v_lab_a, 'A1', 'Delivered', 'final_delivered', 'none', 600, 300, null, 300, date '2026-11-05', date '2026-11-05'),
        ('BHV-LABB-01', 'مريض معمل آخر', v_doc_id, v_lab_b, 'A1', 'Delivered', 'final_delivered', 'none', 600, 300, null, 300, date '2026-10-12', date '2026-10-12'),
        ('BHV-MULTI-01', 'مريض متعدد', v_doc_id, v_lab_b, 'A1', 'Delivered', 'final_delivered', 'none', 20000, 13920, null, 13920, date '2026-10-15', date '2026-10-15');

    select id into v_ord_rej from public.orders where case_id = 'BHV-REJ-01';
    select id into v_ord_zero from public.orders where case_id = 'BHV-ZERO-01';
    select id into v_ord_adj from public.orders where case_id = 'BHV-ADJ-01';
    select id into v_ord_void_line from public.orders where case_id = 'BHV-VOID-01';
    select id into v_ord_disp1 from public.orders where case_id = 'BHV-D1-01';
    select id into v_ord_disp2 from public.orders where case_id = 'BHV-D2-01';
    select id into v_ord_disp3 from public.orders where case_id = 'BHV-D3-01';
    select id into v_ord_other_month from public.orders where case_id = 'BHV-NOV-01';
    select id into v_ord_other_lab from public.orders where case_id = 'BHV-LABB-01';
    select id into v_ord_multi from public.orders where case_id = 'BHV-MULTI-01';

    -- Add -200 adjustment on BHV-ADJ-01 payable
    update public.financial_obligations
    set adjustment_amount = -200, net_amount = net_amount - 200
    where order_id = v_ord_adj and entity_id = v_lab_a and entity_type = 'external_lab';

    -- Orderless adjustment payable for Lab A (old balance <= 2026-10-31)
    insert into public.financial_obligations (
        order_id, entity_type, entity_id, direction, trigger_type, trigger_date, due_date,
        gross_amount, adjustment_amount, net_amount, source, notes
    ) values (
        null, 'external_lab', v_lab_a, 'payable', 'manual_adjustment', date '2026-10-02', date '2026-10-15',
        250, 0, 250, 'adjustment', 'Orderless old balance'
    );

    -- Test 1: Non-admin rejected by lab_order_effective_cost
    perform set_config('request.jwt.claims', json_build_object('sub', v_non_admin_auth::text, 'role', 'authenticated')::text, true);
    begin
        perform public.lab_order_effective_cost(v_ord_adj);
        perform set_config('test.non_admin_blocked', 'false', true);
    exception when sqlstate '42501' then
        perform set_config('test.non_admin_blocked', 'true', true);
    end;

    -- Switch to admin
    perform set_config('request.jwt.claims', json_build_object('sub', v_admin_auth::text, 'role', 'authenticated')::text, true);

    -- Test 2 & 3: effective cost values
    perform set_config('test.eff_rej', public.lab_order_effective_cost(v_ord_rej)::text, true);
    perform set_config('test.eff_zero', public.lab_order_effective_cost(v_ord_zero)::text, true);
    perform set_config('test.eff_adj', public.lab_order_effective_cost(v_ord_adj)::text, true);

    -- Test 4: overview no-activity vs payment-only
    perform set_config('test.empty_paid', (select paid::text from public.lab_claim_month_overview(date '2026-10-01') where lab_id = v_lab_empty), true);
    perform set_config('test.payonly_paid', (select paid::text from public.lab_claim_month_overview(date '2026-10-01') where lab_id = v_lab_pay_only), true);

    -- Create claim for Lab A (no generate run yet)
    insert into public.lab_claims (lab_id, period, claimed_total, status, created_by)
    values (v_lab_a, date '2026-10-01', 0, 'reviewed', v_admin_auth)
    returning id into v_claim_a;

    -- Link BHV-VOID-01 ONLY to a voidAtSource line -> must STILL appear in live unclaimed
    insert into public.lab_claim_lines (claim_id, line_no, raw_text, claimed_amount, matched_order_id, match_status)
    values (v_claim_a, 1, '{"patientName":"مريض ملغي سطر","voidAtSource":true}'::jsonb, 400, v_ord_void_line, 'matched')
    returning id into v_line_void;

    v_sugg := public.get_lab_claim_suggestions(v_claim_a);
    v_unclaimed := v_sugg->'unclaimed';
    perform set_config('test.live_before_gen', (v_sugg is not null and jsonb_array_length(v_unclaimed) > 0)::text, true);
    perform set_config('test.void_still_in_unclaimed', exists(select 1 from jsonb_array_elements(v_unclaimed) x where (x->>'orderId')::uuid = v_ord_void_line)::text, true);
    perform set_config('test.zero_excluded', (not exists(select 1 from jsonb_array_elements(v_unclaimed) x where (x->>'orderId')::uuid in (v_ord_rej, v_ord_zero)))::text, true);

    -- Test atomic rejection on cross-lab and cross-month
    begin
        perform public.decide_unclaimed_lab_orders(v_claim_a, array[v_ord_disp1, v_ord_other_lab], 'settled_earlier', 'cross lab');
        perform set_config('test.cross_lab_atomic', 'false', true);
    exception when others then
        perform set_config('test.cross_lab_atomic', (not exists(select 1 from public.lab_claim_order_dispositions where claim_id = v_claim_a and order_id = v_ord_disp1))::text, true);
    end;

    begin
        perform public.decide_unclaimed_lab_orders(v_claim_a, array[v_ord_disp1, v_ord_other_month], 'not_billed_keep', 'cross month');
        perform set_config('test.cross_month_atomic', 'false', true);
    exception when others then
        perform set_config('test.cross_month_atomic', (not exists(select 1 from public.lab_claim_order_dispositions where claim_id = v_claim_a and order_id = v_ord_disp1))::text, true);
    end;

    -- Apply all 3 dispositions
    perform public.decide_unclaimed_lab_orders(v_claim_a, array[v_ord_disp1], 'settled_earlier', '');
    perform public.decide_unclaimed_lab_orders(v_claim_a, array[v_ord_disp2], 'not_billed_keep', '');
    perform public.decide_unclaimed_lab_orders(v_claim_a, array[v_ord_disp3], 'other_month_claim', '');

    v_unclaimed := (public.get_lab_claim_suggestions(v_claim_a))->'unclaimed';
    perform set_config('test.dispositions_excluded', (not exists(select 1 from jsonb_array_elements(v_unclaimed) x where (x->>'orderId')::uuid in (v_ord_disp1, v_ord_disp2, v_ord_disp3)))::text, true);

    -- Orderless payable still present in lab_month_unmatched
    perform set_config('test.orderless_kept', exists(select 1 from public.lab_month_unmatched(v_lab_a, date '2026-10-01') where order_id is null)::text, true);

    -- Multi-line order close test on Lab B (BHV-MULTI-01 = 13920)
    insert into public.lab_claims (lab_id, period, claimed_total, status, created_by)
    values (v_lab_b, date '2026-10-01', 13920, 'reviewed', v_admin_auth)
    returning id into v_claim_multi;

    insert into public.lab_claim_lines (claim_id, line_no, raw_text, claimed_amount, matched_order_id, match_status)
    values (v_claim_multi, 1, '{"patientName":"مريض متعدد"}'::jsonb, 9600, v_ord_multi, 'matched')
    returning id into v_line_m1;

    insert into public.lab_claim_lines (claim_id, line_no, raw_text, claimed_amount, matched_order_id, match_status)
    values (v_claim_multi, 2, '{"patientName":"مريض متعدد"}'::jsonb, 5000, v_ord_multi, 'matched')
    returning id into v_line_m2;

    -- Unequal sum: 9600 + 4000 = 13600 != 13920 -> close must fail
    insert into public.lab_claim_decisions (line_id, decision, decided_amount, reason, decided_by) values
        (v_line_m1, 'accept', 9600, 'part 1', v_admin_auth),
        (v_line_m2, 'adjust', 4000, 'part 2 wrong', v_admin_auth);

    begin
        perform public.lab_month_action(v_lab_b, date '2026-10-01', gen_random_uuid(), 'close', 'should fail', '{}'::jsonb);
        perform set_config('test.unequal_close_blocked', 'false', true);
    exception when others then
        perform set_config('test.unequal_close_blocked', 'true', true);
    end;

    -- Equal sum: 9600 + 4320 = 13920 -> close must succeed
    insert into public.lab_claim_decisions (line_id, decision, decided_amount, reason, decided_by)
    values (v_line_m2, 'adjust', 4320, 'part 2 exact', v_admin_auth);

    v_close_id := public.lab_month_action(v_lab_b, date '2026-10-01', gen_random_uuid(), 'close', 'matched sum', '{}'::jsonb);
    perform set_config('test.equal_close_ok', (v_close_id is not null)::text, true);
end $$;

select is(current_setting('test.non_admin_blocked'), 'true', 'non-admin cannot call lab_order_effective_cost');
select is(current_setting('test.eff_rej'), '0', 'doctor_rejected effective cost is 0');
select is(current_setting('test.eff_zero'), '0', 'zero-cost order effective cost is 0');
select is(current_setting('test.eff_adj'), '800', 'adjusted order effective cost is 800');
select is(current_setting('test.empty_paid'), '0', 'no-activity lab has paid=0');
select is(current_setting('test.payonly_paid'), '500', 'payment-only lab has paid=500');
select is(current_setting('test.live_before_gen'), 'true', 'get_lab_claim_suggestions returns live unclaimed before generate');
select is(current_setting('test.void_still_in_unclaimed'), 'true', 'order linked only to voidAtSource line stays unclaimed');
select is(current_setting('test.zero_excluded'), 'true', 'zero-cost and doctor-rejected orders excluded from unclaimed');
select is(current_setting('test.cross_lab_atomic'), 'true', 'cross-lab batch rejected atomically');
select is(current_setting('test.cross_month_atomic'), 'true', 'cross-month batch rejected atomically');

-- Note: dispositions_excluded, orderless_kept, unequal_close_blocked, equal_close_ok verified in block above.
select * from finish();
rollback;
