begin;
set local search_path=public,extensions;
select plan(25);

create function pg_temp.ref(n integer) returns uuid language sql immutable as $$
    select ('abe50000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid;
$$;

insert into auth.users(id,email) values (pg_temp.ref(1),'directed-lab-qa@example.test');
insert into public.users(id,auth_id,username,role,name,is_active)
values (pg_temp.ref(1),pg_temp.ref(1),'directed_lab_qa','admin','Directed Lab QA',true);
select set_config('request.jwt.claim.sub',pg_temp.ref(1)::text,true);

insert into public.suppliers(id,name,phone) values
    (pg_temp.ref(2),'Directed claim fixture','01000000240'),
    (pg_temp.ref(3),'Directed orders fixture','01000000241');
insert into public.doctors(id,name,phone,address,doctor_code,representative_name)
values (pg_temp.ref(4),'Directed payment clinic','01000000242','QA address','DIRECTED-QA','QA');
insert into public.cashboxes(id,name,type) values (pg_temp.ref(5),'Directed payment QA treasury','bank');

insert into public.orders(id,case_id,doctor_id,patient_name,items,total_price,cost,lab_cost,shade,
    production_status,delivery_date,actual_delivery_date,supplier_id)
select pg_temp.ref(i),'DIRECTED-'||i,pg_temp.ref(4),'Directed QA order '||i,'[]',0,amount,amount,'A1',
    'final_delivered',delivery,delivery,pg_temp.ref(lab)
from (values
    (10,2,80,date '2026-11-15'), (11,2,300,date '2026-11-30'), (12,2,1000,date '2026-12-03'),
    (13,2,120,date '2026-12-05'), (20,3,450,date '2026-11-25'), (21,3,900,date '2026-11-26')
) fixture(i,lab,amount,delivery);

insert into public.lab_claims(id,lab_id,period,claimed_total,status,created_by)
values (pg_temp.ref(30),pg_temp.ref(2),'2026-11-01',1300,'reviewed',pg_temp.ref(1));
insert into public.lab_claim_lines(id,claim_id,line_no,raw_text,claimed_amount,matched_order_id,match_status) values
    (pg_temp.ref(31),pg_temp.ref(30),1,'{}',300,pg_temp.ref(11),'matched'),
    (pg_temp.ref(32),pg_temp.ref(30),2,'{}',1000,pg_temp.ref(12),'matched');
insert into public.lab_claim_decisions(line_id,decision,decided_amount,reason)
values (pg_temp.ref(31),'accept',300,'QA reviewed'),(pg_temp.ref(32),'accept',1000,'QA reviewed');
select public.lab_month_action(pg_temp.ref(2),'2026-11-01',pg_temp.ref(33),'close','QA review is closed','{}');

create function pg_temp.plan_for(lab integer,mode text,claim integer,orders uuid[],cash numeric,
    source uuid default null,credit uuid default null,reuse numeric default 0) returns jsonb language sql as $$
    select public.preview_lab_supplier_payment(pg_temp.ref(lab),mode,
        case when claim is not null then pg_temp.ref(claim) end,orders,cash,source,credit,reuse);
$$;

create function pg_temp.record_for(key integer,lab integer,mode text,claim integer,orders uuid[],cash numeric,
    preview jsonb,source uuid default null,credit uuid default null,reuse numeric default 0)
returns jsonb language sql as $$
    select public.record_lab_supplier_payment(pg_temp.ref(key),pg_temp.ref(lab),mode,
        case when claim is not null then pg_temp.ref(claim) end,orders,cash,source,credit,reuse,
        '2026-12-06',pg_temp.ref(5),'Directed QA payment',0,preview);
$$;

select is(pg_temp.plan_for(2,'general',null,'{}',1300)->'blocked','null'::jsonb,
    'general payment is not blocked by a closed lab month');
select is((pg_temp.plan_for(2,'general',null,'{}',1300)->>'applied')::numeric,1300::numeric,
    'general payment allocates oldest-first across closed November and December');

insert into public.accounting_closed_months(month) values ('2026-08-01') on conflict do nothing;
update public.financial_obligations set trigger_date = '2026-08-20'
where order_id = pg_temp.ref(11) and entity_id = pg_temp.ref(2);

create temp table claim_plan as select pg_temp.plan_for(2,'claim',30,'{}',1300) as data;
select is((select data->'blocked' from claim_plan),'null'::jsonb,'an earlier closed trigger_date does not block an order delivered in an open month');
select is((select data#>>'{allocations,0,amount}' from claim_plan)::numeric,300::numeric,'closed November obligation is payable by claim');
select is((select data#>>'{allocations,1,amount}' from claim_plan)::numeric,1000::numeric,'December delivery is allocated to its November claim');
select throws_ok($$select pg_temp.record_for(34,2,'claim',30,'{}',1300,'{}')$$,'P0001',
    'الأرصدة اتغيرت؛ راجع المعاينة الجديدة','a stale preview is rejected before saving cash');
create temp table paid_claim as select pg_temp.record_for(35,2,'claim',30,'{}',1300,(select data from claim_plan)) as data;
select is(pg_temp.record_for(35,2,'claim',30,'{}',1300,(select data from claim_plan)),(select data from paid_claim),
    'an identical request can be retried safely');
select is((select count(*) from public.transactions t where t.entity_id=pg_temp.ref(2)),1::bigint,'one cash movement');
select is((select sum(f.remaining_amount) from public.financial_obligations f
           where f.entity_id=pg_temp.ref(2) and f.order_id in (pg_temp.ref(10),pg_temp.ref(13))),200::numeric,
    'the older and newer orders outside the claim remain unpaid');
select is((public.lab_month_statement(pg_temp.ref(2),'2026-11-01')->>'paid')::numeric,1300::numeric,'paid is live after review closes');
select is((public.lab_month_statement(pg_temp.ref(2),'2026-11-01')->>'remainder')::numeric,0::numeric,'live claim balance is zero');
select ok(public.lab_month_locked(pg_temp.ref(2),'2026-11-01'),'November stays closed');
select is((select (snapshot->>'paid')::numeric from public.lab_month_events where id=pg_temp.ref(33)),0::numeric,
    'the review snapshot keeps the amount paid at the time of close');
select is((select paid from public.lab_claim_month_overview('2026-11-01') where lab_id=pg_temp.ref(2)),1300::numeric,
    'month overview includes the new claim payment');
select is(jsonb_array_length(public.lab_claim_money_view(pg_temp.ref(30))->'directedAllocations'),2,'claim payment details show both orders');
select is((select count(*) from public.get_lab_claim_payment_conflicts(pg_temp.ref(30))),0::bigint,
    'a December order explicitly covered by November does not produce a conflict');
select throws_ok($$select pg_temp.plan_for(3,'orders',null,array[pg_temp.ref(11)],100)$$,'P0001',
    'أحد الأوردرات المختارة لم يعد مستحقًا لهذا المعمل','an order from another supplier cannot receive this payment');
select throws_ok($$select public.lab_claim_money(pg_temp.ref(30),pg_temp.ref(36),'link',
    (select (data->>'transactionId')::uuid from paid_claim),null,null,null,'Duplicate link',null)$$,'P0001',
    'الدفعة لها تخصيص موجّه؛ استخدم الرصيد المتاح من شاشة السداد',
    'a directed payment cannot be counted again using the legacy claim link');
select throws_ok($$select pg_temp.record_for(35,2,'claim',30,'{}',1301,(select data from claim_plan))$$,'P0001',
    'طلب السداد اتغير؛ أعد المعاينة','a request ID cannot be reused with a different amount');

create temp table order_plan as select pg_temp.plan_for(3,'orders',null,array[pg_temp.ref(21),pg_temp.ref(20)],700) as data;
select is((select data#>>'{allocations,0,amount}' from order_plan)::numeric,450::numeric,'oldest selected order is paid first');
select is((select data#>>'{allocations,1,remaining}' from order_plan)::numeric,650::numeric,'partial payment leaves a balance on the last order reached');
select pg_temp.record_for(40,3,'orders',null,array[pg_temp.ref(21),pg_temp.ref(20)],700,(select data from order_plan));
create temp table paid_with_excess as select pg_temp.record_for(41,3,'orders',null,array[pg_temp.ref(21)],900,
    pg_temp.plan_for(3,'orders',null,array[pg_temp.ref(21)],900)) as data;
select is((select data->>'unallocated' from paid_with_excess)::numeric,250::numeric,'excess stays available for a later decision');

insert into public.orders(id,case_id,doctor_id,patient_name,items,total_price,cost,lab_cost,shade,
    production_status,delivery_date,actual_delivery_date,supplier_id)
values(pg_temp.ref(22),'DIRECTED-22',pg_temp.ref(4),'New order after reserved payment','[]',0,300,300,'A1',
    'final_delivered','2026-12-05','2026-12-05',pg_temp.ref(3));
set constraints all immediate;
select is((select remaining_amount from public.financial_obligations where order_id=pg_temp.ref(22) and entity_id=pg_temp.ref(3)),
    300::numeric,'background allocation leaves the reserved balance alone');
create temp table reuse_source as
select (s->>'payment_id')::uuid as payment_id,(s->>'credit_id')::uuid as credit_id
from jsonb_array_elements(public.lab_supplier_payment_options(pg_temp.ref(3),true)->'sources') s;
select pg_temp.record_for(42,3,'orders',null,array[pg_temp.ref(22)],0,
    pg_temp.plan_for(3,'orders',null,array[pg_temp.ref(22)],0,r.payment_id,r.credit_id,250),r.payment_id,r.credit_id,250)
from reuse_source r;
select is((select remaining_amount from public.financial_obligations where order_id=pg_temp.ref(22) and entity_id=pg_temp.ref(3)),
    50::numeric,'existing balance can settle a selected order');
select is((select count(*) from public.transactions where entity_type='supplier' and entity_id=pg_temp.ref(3)),
    2::bigint,'applying existing cash records no new cash transaction');

select * from finish();
rollback;
