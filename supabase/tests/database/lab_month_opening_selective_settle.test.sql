begin;
select plan(8);

do $$
declare
    v_admin_auth uuid := gen_random_uuid();
    v_admin_id uuid;
    v_lab_id uuid;
    v_doc_id uuid;
    v_claim_id uuid;
    v_ord_sep uuid;
    v_ord_oct uuid;
    v_ord_nov uuid;
    v_obl_sep uuid;
    v_obl_oct uuid;
    v_obl_nov uuid;
    v_stmt jsonb;
    v_settle_event uuid;
begin
    insert into auth.users (id, email) values (v_admin_auth, 'synth-claims-admin@example.test');
    insert into public.users (auth_id, username, name, email, role, is_active)
    values (v_admin_auth, 'synth_claims_admin', 'Synth Claims Admin', 'synth-claims-admin@example.test', 'admin', true)
    returning id into v_admin_id;

    insert into public.suppliers (name, phone, supplier_type, is_active)
    values ('Synth Lab', '01000000002', 'external_lab', true)
    returning id into v_lab_id;

    insert into public.doctors (name, phone, address, doctor_code, representative_name)
    values ('Synth Doctor', '01000000001', 'Synth Address', '9999', 'Synth Rep')
    returning id into v_doc_id;

    -- Closed month: 2026-09-01
    insert into public.accounting_closed_months (month, reason)
    values (date '2026-09-01', 'Synthetic closed month')
    on conflict (month) do nothing;

    -- Create 3 synthetic orders: Sept (closed month), Oct (<= 2026-10-31), Nov (> 2026-10-31)
    insert into public.orders (case_id, patient_name, doctor_id, supplier_id, shade, status, production_status, total_price, lab_cost, cost, delivery_date, actual_delivery_date)
    values
        ('SYNTH-SEP-01', 'مريض سبتمبر', v_doc_id, v_lab_id, 'A1', 'Delivered', 'final_delivered', 1000, 500, 500, date '2026-09-15', date '2026-09-15'),
        ('SYNTH-OCT-01', 'مريض أكتوبر', v_doc_id, v_lab_id, 'A1', 'Delivered', 'final_delivered', 1400, 700, 700, date '2026-10-10', date '2026-10-10'),
        ('SYNTH-NOV-01', 'مريض نوفمبر', v_doc_id, v_lab_id, 'A1', 'Delivered', 'final_delivered', 1800, 900, 900, date '2026-11-05', date '2026-11-05');

    select id into v_ord_sep from public.orders where case_id = 'SYNTH-SEP-01';
    select id into v_ord_oct from public.orders where case_id = 'SYNTH-OCT-01';
    select id into v_ord_nov from public.orders where case_id = 'SYNTH-NOV-01';

    insert into public.order_items (order_id, product_type, count, price)
    values
        (v_ord_sep, 'زركون', 1, 500),
        (v_ord_oct, 'زركون', 1, 700),
        (v_ord_nov, 'إيماكس', 1, 900);

    select id into v_obl_sep from public.financial_obligations where order_id = v_ord_sep and entity_type = 'external_lab';
    select id into v_obl_oct from public.financial_obligations where order_id = v_ord_oct and entity_type = 'external_lab';
    select id into v_obl_nov from public.financial_obligations where order_id = v_ord_nov and entity_type = 'external_lab';

    perform set_config('request.jwt.claims', json_build_object('sub', v_admin_auth::text, 'role', 'authenticated')::text, true);

    insert into public.lab_claims (lab_id, period, claimed_total, created_by)
    values (v_lab_id, date '2026-10-01', 0, v_admin_auth)
    returning id into v_claim_id;

    v_stmt := public.lab_month_statement(v_lab_id, date '2026-10-01');
    perform set_config('test.opening_date', v_stmt->>'openingDate', true);
    perform set_config('test.pending_count', jsonb_array_length(v_stmt->'pending')::text, true);
    perform set_config('test.settlement_count', jsonb_array_length(v_stmt->'settlementCandidates')::text, true);
    perform set_config('test.our_balance', v_stmt->'reconciliation'->>'ourBalance', true);
    perform set_config('test.doc_name', v_stmt->'pending'->0->>'doctor_name', true);
    perform set_config('test.svc_name', v_stmt->'pending'->0->>'service_name', true);

    -- Selective settlement on open Oct obligation
    v_settle_event := public.lab_month_action(
        v_lab_id, date '2026-10-01', gen_random_uuid(), 'settle', 'تسوية تجريبية',
        jsonb_build_object('items', jsonb_build_array(jsonb_build_object('id', v_obl_oct, 'v', 700)))
    );

    -- Attempt to settle closed-month Sept obligation must fail
    begin
        perform public.lab_month_action(
            v_lab_id, date '2026-10-01', gen_random_uuid(), 'settle', 'محاولة شهر مقفول',
            jsonb_build_object('items', jsonb_build_array(jsonb_build_object('id', v_obl_sep, 'v', 500)))
        );
        perform set_config('test.closed_blocked', 'false', true);
    exception when others then
        perform set_config('test.closed_blocked', case when sqlerrm like '%شهر مقفول%' then 'true' else sqlerrm end, true);
    end;

    -- Reverse settlement restores Oct obligation
    perform public.lab_month_action(
        v_lab_id, date '2026-10-01', gen_random_uuid(), 'reverse_settlement', 'عكس التسوية',
        jsonb_build_object('settlementId', v_settle_event)
    );
    perform set_config('test.oct_restored', (select remaining_amount::text from public.financial_obligations where id = v_obl_oct), true);
end $$;

select is(current_setting('test.opening_date'), '2026-10-31', 'Default openingDate is 2026-10-31');
select is(current_setting('test.pending_count'), '1', 'Awaiting claim contains only post-opening Nov order');
select is(current_setting('test.settlement_count'), '2', 'Older balances contains Sept and Oct orders <= 2026-10-31');
select is(current_setting('test.our_balance'), '900.00', 'Reconciliation ourBalance equals post-opening unpaid work (900.00)');
select is(current_setting('test.doc_name'), 'Synth Doctor', 'Order row includes doctor_name');
select is(current_setting('test.svc_name'), 'إيماكس', 'Order row includes service_name');
select is(current_setting('test.closed_blocked'), 'true', 'Settling an obligation in a closed month is blocked with clear message');
select is(current_setting('test.oct_restored'), '700.00', 'Reverse settlement restores obligation remaining_amount');

select * from finish();
rollback;
