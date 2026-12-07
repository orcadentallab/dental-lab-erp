begin;
set search_path = public, extensions;
select plan(20);

create function pg_temp.lab_ref(n integer) returns uuid language sql immutable as $$
    select ('9db00000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid
$$;

insert into auth.users(id, email) values (pg_temp.lab_ref(1), 'lab-reconciliation@example.test');
insert into public.users(id, auth_id, username, role, name, is_active)
values (pg_temp.lab_ref(1), pg_temp.lab_ref(1), 'lab_payment_reconciliation_test', 'admin', 'Lab payment test', true);
select set_config('request.jwt.claim.sub', pg_temp.lab_ref(1)::text, true);

insert into public.suppliers(id, name, phone) values
    (pg_temp.lab_ref(2), 'Payment reconciliation lab', '01000000002'),
    (pg_temp.lab_ref(3), 'Other reconciliation lab', '01000000003');
insert into public.doctors(id, name, phone, address, doctor_code, representative_name)
values (pg_temp.lab_ref(4), 'Lab reconciliation clinic', '01000000004', 'QA', 'LAB-PAY-QA', 'QA');

insert into public.orders(id, case_id, doctor_id, patient_name, items, total_price, cost, lab_cost, shade,
    production_status, delivery_date, actual_delivery_date, supplier_id)
values
    (pg_temp.lab_ref(10), '9997-261105-801', pg_temp.lab_ref(4), 'Older case', '[]', 0, 100, 100, 'A1',
        'final_delivered', '2026-11-05', '2026-11-05', pg_temp.lab_ref(2)),
    (pg_temp.lab_ref(11), '9997-261106-802', pg_temp.lab_ref(4), 'Later case', '[]', 0, 120, 120, 'A1',
        'not_started', '2026-11-06', null, pg_temp.lab_ref(2)),
    (pg_temp.lab_ref(12), '9997-261107-803', pg_temp.lab_ref(4), 'Other lab case', '[]', 0, 100, 100, 'A1',
        'final_delivered', '2026-11-07', '2026-11-07', pg_temp.lab_ref(3));

set local role authenticated;
select lives_ok($$select public.create_finance_transaction_atomic('expense', 60, 'supplier_payment',
    'Laboratory payment', '2026-11-04', null, 'supplier', pg_temp.lab_ref(2))$$,
    'accounting records payment for the whole laboratory through its normal RPC');
reset role;
set constraints all immediate;
set constraints all deferred;

create function pg_temp.paid(case_number integer) returns numeric language sql as $$
    select coalesce(sum(allocated_amount), 0) from public.financial_obligations
    where order_id = pg_temp.lab_ref(case_number) and direction = 'payable'
        and entity_type = 'external_lab' and status not in ('void', 'written_off')
$$;

select is(pg_temp.paid(10), 60::numeric, 'the payment covers the oldest eligible obligation');
select is(pg_temp.paid(12), 0::numeric, 'the payment does not pay another laboratory');

insert into public.transactions(id, type, amount, category, date, description, entity_type, entity_id, status, is_approved)
values (pg_temp.lab_ref(20), 'expense', 160, 'supplier_payment', '2026-11-05', 'General payment',
    'supplier', pg_temp.lab_ref(2), 'approved', true);
set constraints all immediate;
set constraints all deferred;
select is(pg_temp.paid(10), 100::numeric, 'a second account payment completes the oldest obligation');
select is(claim_apply_private.lab_payment_available(pg_temp.lab_ref(20), 160), 120::numeric, 'surplus stays available');

update public.orders
set production_status = 'final_delivered', actual_delivery_date = '2026-11-06'
where id = pg_temp.lab_ref(11);
set constraints all immediate;
set constraints all deferred;
select is(pg_temp.paid(11), 120::numeric, 'a new payable consumes the earlier laboratory payment surplus');
select is(claim_apply_private.lab_payment_available(pg_temp.lab_ref(20), 160), 0::numeric, 'prior unallocated money is reused');
select is((select sum(amount) from public.transactions where entity_id = pg_temp.lab_ref(2)),
    220::numeric, 'cash ledger amounts are unchanged');

select is((select (entry->>'amount')::numeric
    from jsonb_array_elements(public.lab_case_reconciliation(pg_temp.lab_ref(2), '2026-11-01', false)->'orders') o
    cross join lateral jsonb_array_elements(o->'payment_allocations') entry
    where o->>'id' = pg_temp.lab_ref(11)::text and entry->>'payment_id' = pg_temp.lab_ref(20)::text),
    120::numeric, 'case view shows the amount assigned to this case from a shared payment');

insert into public.transactions(id, type, amount, category, date, description, entity_type, entity_id, status, is_approved)
values (pg_temp.lab_ref(21), 'expense', 40, 'supplier_payment', '2026-11-07', 'Unreconciled existing payment',
    'supplier', pg_temp.lab_ref(3), 'approved', true);
create temp table lab_plan as select public.preview_lab_payment_reconciliation(pg_temp.lab_ref(3)) as result;
select is(pg_temp.paid(12), 0::numeric, 'preview leaves the existing allocation unchanged');
select is((select (result->0->>'amount')::numeric from lab_plan), 40::numeric, 'preview shows the exact available amount');
select throws_ok($$select public.apply_lab_payment_reconciliation(pg_temp.lab_ref(3), '[]')$$, 'P0001',
    'التخصيصات المتاحة اتغيرت. افتح المعاينة مرة تانية.', 'stale plan cannot post allocations');
select public.apply_lab_payment_reconciliation(pg_temp.lab_ref(3), (select result from lab_plan));
select is(pg_temp.paid(12), 40::numeric, 'confirmed allocation applies to the intended obligation');
select is(public.preview_lab_payment_reconciliation(pg_temp.lab_ref(3)), '[]'::jsonb,
    'the same general payment cannot be allocated again');

insert into public.suppliers(id, name, phone)
values (pg_temp.lab_ref(5), 'Historical reconciliation lab', '01000000005');
insert into public.orders(id, case_id, doctor_id, patient_name, items, total_price, cost, lab_cost, shade,
    production_status, delivery_date, actual_delivery_date, supplier_id)
select pg_temp.lab_ref(n), case_code, pg_temp.lab_ref(4), 'Historical payment test', '[]', 0,
    amount, amount, 'A1', 'final_delivered', delivery, delivery, pg_temp.lab_ref(5)
from (values (30, '9997-260924-811', 300, date '2026-09-24'),
             (31, '9997-261107-812', 600, date '2026-11-07'),
             (32, '9997-261130-813', 1100, date '2026-11-30')) as cases(n, case_code, amount, delivery);
insert into public.transactions(id, type, amount, category, date, description, entity_type, entity_id, status, is_approved)
select pg_temp.lab_ref(n), 'expense', amount, 'supplier_payment', paid_on, 'Historical supplier payment',
    'supplier', pg_temp.lab_ref(5), 'approved', true
from (values (40, 300, date '2026-09-28'), (41, 600, date '2026-09-28'),
             (42, 550, date '2026-11-19'), (43, 550, date '2026-11-22')) as payments(n, amount, paid_on);
insert into public.payment_allocations(payment_transaction_id, obligation_id, entity_type, entity_id, direction,
    allocated_amount, allocation_method)
select pg_temp.lab_ref(payment_no), f.id, 'external_lab', pg_temp.lab_ref(5), 'payable', amount, 'fifo'
from (values (40, 30, 200), (40, 31, 100), (41, 31, 200),
             (42, 30, 100), (42, 31, 300), (43, 32, 550)) as prior(payment_no, order_no, amount)
join public.financial_obligations f on f.order_id = pg_temp.lab_ref(prior.order_no)
    and f.entity_type = 'external_lab' and f.direction = 'payable';
update public.financial_obligations
set allocated_amount = case when order_id = pg_temp.lab_ref(32) then 550 else net_amount end,
    status = case when order_id = pg_temp.lab_ref(32) then 'partially_paid' else 'paid' end
where entity_id = pg_temp.lab_ref(5) and entity_type = 'external_lab' and direction = 'payable';
insert into public.lab_month_events(id, lab_id, period, kind, reason, actor, request)
values (pg_temp.lab_ref(50), pg_temp.lab_ref(5), '2026-09-01', 'close', 'Historical month closed in test',
    pg_temp.lab_ref(1), '{}');

create temp table historical_plan as
select public.preview_lab_payment_reconciliation(pg_temp.lab_ref(5)) as result;
select is((select sum((item->>'amount')::numeric) from historical_plan, jsonb_array_elements(result) item),
    550::numeric, 'historical remainders from open and closed periods can cover an open obligation');
select is((select count(distinct item->>'orderId') from historical_plan, jsonb_array_elements(result) item),
    1::bigint, 'the plan keeps existing allocations in place');
select public.apply_lab_payment_reconciliation(pg_temp.lab_ref(5), (select result from historical_plan));
select is(pg_temp.paid(32), 1100::numeric, 'the third case is fully paid after the bulk reconciliation');
select is((select sum(amount) from public.transactions where entity_id = pg_temp.lab_ref(5)), 2000::numeric,
    'the original four payment amounts still total 2000');

insert into public.orders(id, case_id, doctor_id, patient_name, items, total_price, cost, lab_cost, shade,
    production_status, delivery_date, actual_delivery_date, supplier_id)
values (pg_temp.lab_ref(33), '9997-261012-814', pg_temp.lab_ref(4), 'Closed month test', '[]',
    0, 25, 25, 'A1', 'final_delivered', '2026-10-12', '2026-10-12', pg_temp.lab_ref(5));
insert into public.lab_month_events(id, lab_id, period, kind, reason, actor, request)
values (pg_temp.lab_ref(51), pg_temp.lab_ref(5), '2026-10-01', 'close', 'Protect the old obligation in test',
    pg_temp.lab_ref(1), '{}');
insert into public.transactions(id, type, amount, category, date, description, entity_type, entity_id, status, is_approved)
values (pg_temp.lab_ref(44), 'expense', 25, 'supplier_payment', '2026-11-24', 'New general advance',
    'supplier', pg_temp.lab_ref(5), 'approved', true);
set constraints all immediate;
select is(pg_temp.paid(33), 25::numeric, 'a closed lab month obligation still receives oldest-first automatic allocations');
select is(claim_apply_private.lab_payment_available(pg_temp.lab_ref(44), 25), 0::numeric,
    'the general advance is fully allocated to the closed lab month obligation');

select * from finish();
rollback;
