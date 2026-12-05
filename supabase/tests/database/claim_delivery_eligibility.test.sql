begin;
set search_path=public,extensions;
select no_plan();

create function pg_temp.delivery_id(n integer) returns uuid language sql immutable as $$
    select ('586d0000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid
$$;

insert into auth.users(id,email) values (pg_temp.delivery_id(1),'claim-delivery-qa@example.test');
insert into public.users(id,auth_id,username,role,name,is_active)
values (pg_temp.delivery_id(1),pg_temp.delivery_id(1),'claim_delivery_qa','admin','Delivery QA',true);
select set_config('request.jwt.claim.sub',pg_temp.delivery_id(1)::text,true);

insert into public.suppliers(id,name,phone)
values (pg_temp.delivery_id(2),'Delivery QA Lab','01000005000');
insert into public.doctors(id,name,phone,address,doctor_code,representative_name)
values (pg_temp.delivery_id(3),'Delivery QA Clinic','01000005001','QA address','DELIVERY-QA','QA');

insert into public.orders(id,case_id,doctor_id,patient_name,items,total_price,cost,lab_cost,shade,
    production_status,delivery_date,supplier_id)
values (pg_temp.delivery_id(4),'9998-261115-999',pg_temp.delivery_id(3),'Synthetic delivery case', '[]',0,250,250,'A1',
    'final_ready','2026-11-15',pg_temp.delivery_id(2));

insert into public.lab_claims(id,lab_id,period,claimed_total)
values (pg_temp.delivery_id(5),pg_temp.delivery_id(2),'2026-11-01',250);
insert into public.lab_claim_lines(id,claim_id,line_no,claimed_amount,raw_text)
values (pg_temp.delivery_id(6),pg_temp.delivery_id(5),1,250,
    '{"patientName":"Synthetic delivery case","orderCode":"9998-261115-999","date":"2026-11-15"}');

select public.lab_claim_suggestion_action(pg_temp.delivery_id(5),pg_temp.delivery_id(7),'generate',
    null,null,null,'Generate delivery QA suggestions');

select is(public.get_lab_claim_suggestions(pg_temp.delivery_id(5)) #>> '{lines,0,candidates,0,delivered}',
    'false','the undelivered case is still suggested with a delivery warning');
select is(public.get_lab_claim_suggestions(pg_temp.delivery_id(5)) #>> '{lines,0,candidates,0,orderDate}',
    null::text,'the scheduled date is absent from the delivery date');
select is(jsonb_array_length(public.preview_lab_claim_exact_matches(pg_temp.delivery_id(5),null)),
    0,'exact-match preview will not accept an undelivered case');

select lives_ok($$select public.set_lab_claim_draft_match(pg_temp.delivery_id(5),pg_temp.delivery_id(6),null,
    pg_temp.delivery_id(4),false,null)$$,'the case can be linked for review');
select is(cardinality(public.lab_claim_equal_cost_links(pg_temp.delivery_id(5))),0,
    'an equal price does not accept the undelivered order');
select ok(exists(select from public.lab_claim_link_exceptions(pg_temp.delivery_id(5))
    where line_id=pg_temp.delivery_id(6) and reason='order_not_delivered'),'link exposes the current delivery exception');
select throws_ok($$select public.save_lab_claim_decision(pg_temp.delivery_id(6),pg_temp.delivery_id(4),'accept',250,
    'Approve', '{}',null)$$,'P0001','سجل تسليم الأوردر قبل اعتماد أو تخصيص أي مبلغ',
    'manual approval is blocked in the database');
select throws_ok($$select public.preview_lab_claim_apply(pg_temp.delivery_id(6),pg_temp.delivery_id(4),'try_in',250)$$,
    'P0001','سجل تسليم الأوردر قبل اعتماد أي مبلغ','a positive financial preview requires delivery');
select is(public.lab_claim_cost_mismatches(pg_temp.delivery_id(2),'2026-11-01') #>> '{0,reason}',
    'order_not_delivered','unresolved charge is visible to the month close guard');

update public.orders set production_status='final_delivered',actual_delivery_date='2026-11-16'
where id=pg_temp.delivery_id(4);

select is(public.get_lab_claim_suggestions(pg_temp.delivery_id(5)) #>> '{lines,0,candidates,0,orderDate}',
    '2026-11-16','the cached suggestion shows the recorded delivery date after correction');
select is(cardinality(public.lab_claim_equal_cost_links(pg_temp.delivery_id(5))),1,
    'the linked case is eligible again after delivery');
select is(public.confirm_lab_claim_exact_matches(pg_temp.delivery_id(5),null,
    public.preview_lab_claim_exact_matches(pg_temp.delivery_id(5),null)),1,'exact approval works after delivery');
select is((public.lab_month_values(pg_temp.delivery_id(2),'2026-11-01')->>'accepted')::numeric,
    250::numeric,'the accepted charge is included after delivery');

update public.orders set production_status='final_ready',actual_delivery_date=null
where id=pg_temp.delivery_id(4);
select is((public.lab_month_values(pg_temp.delivery_id(2),'2026-11-01')->>'accepted')::numeric,
    0::numeric,'an old positive decision is held if delivery is undone');
insert into public.transactions(id,type,amount,category,date,description,entity_type,entity_id,status,is_approved)
values (pg_temp.delivery_id(8),'expense',50,'supplier_payment','2026-11-20',
    'Synthetic existing lab payment','supplier',pg_temp.delivery_id(2),'approved',true);
select public.lab_claim_money(pg_temp.delivery_id(5),pg_temp.delivery_id(9),'link',pg_temp.delivery_id(8),
    null,null,null,'Record the existing payment',null);
select throws_ok($$select public.lab_claim_money(pg_temp.delivery_id(5),pg_temp.delivery_id(10),'allocate',
    pg_temp.delivery_id(8),pg_temp.delivery_id(6),null,50,'Allocate existing payment',null)$$,'P0001',
    'سجل تسليم الأوردر قبل اعتماد أو تخصيص أي مبلغ','a historical acceptance cannot be used to allocate money before delivery');
select lives_ok($$select public.save_lab_claim_decision(pg_temp.delivery_id(6),pg_temp.delivery_id(4),'reject',0,
    'Delivery was not recorded', '{}',(select id from public.lab_claim_latest_decisions where line_id=pg_temp.delivery_id(6)))$$,
    'a reviewer can reject the undelivered line');
select is(jsonb_array_length(public.lab_claim_cost_mismatches(pg_temp.delivery_id(2),'2026-11-01')),0,
    'a rejected line no longer blocks month close');

select * from finish();
rollback;
