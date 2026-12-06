begin;
set search_path=public,extensions;
select no_plan();

create function pg_temp.ref(n integer) returns uuid language sql immutable as $$
    select ('9da00000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid
$$;

insert into auth.users(id,email) values (pg_temp.ref(1),'claims-review-synthetic@example.test');
insert into public.users(id,auth_id,username,role,name,is_active)
values (pg_temp.ref(1),pg_temp.ref(1),'claims_review_synthetic','admin','Synthetic reviewer',true);
select set_config('request.jwt.claim.sub',pg_temp.ref(1)::text,true);

insert into public.suppliers(id,name,phone) values
    (pg_temp.ref(2),'Synthetic case payments lab','01000000002'),
    (pg_temp.ref(3),'Synthetic PDF lab','01000000003'),
    (pg_temp.ref(4),'Synthetic other lab','01000000004'),
    (pg_temp.ref(5),'Synthetic historical lab','01000000005');
insert into public.doctors(id,name,phone,address,doctor_code,representative_name)
    values (pg_temp.ref(6),'Synthetic claims clinic','01000000006','QA address','CLAIM-INLINE-QA','QA');

-- Record the payments before the orders so they remain available for manual matching.
insert into public.transactions(id,type,amount,category,date,description,entity_type,entity_id,status,is_approved)
values (pg_temp.ref(20),'expense',40,'supplier_payment','2026-10-20','Synthetic available payment','supplier',pg_temp.ref(2),'approved',true),
       (pg_temp.ref(21),'expense',25,'supplier_payment','2026-09-20','Synthetic historical payment','supplier',pg_temp.ref(5),'approved',true),
       (pg_temp.ref(23),'expense',35,'supplier_payment','2026-09-28','Payment outside the work month','supplier',pg_temp.ref(2),'approved',true);

insert into public.orders(id,case_id,doctor_id,patient_name,items,total_price,cost,lab_cost,shade,production_status,delivery_date,
    actual_delivery_date,supplier_id,external_sheet_supplier_id,external_sheet_number)
select pg_temp.ref(i),case_code,pg_temp.ref(6),patient,'[]'::jsonb,0,amount,amount,'A1',production_status,delivery,
    delivery,pg_temp.ref(lab),case when serial is not null then pg_temp.ref(lab) end,serial
from (values
    (30,'9998-261003-701','Synthetic cash order',75,'final_delivered',date '2026-10-03',2,null),
    (31,'9998-260903-702','Synthetic history order',80,'final_delivered',date '2026-09-03',5,null),
    (32,'9998-261103-703','Synthetic Claim Alpha',300,'final_delivered',date '2026-11-03',3,'703'),
    (33,'9998-261104-704','Synthetic Claim Bravo',200,'final_delivered',date '2026-11-04',3,'704'),
    (34,'9998-261105-705','Synthetic Cross Lab',125,'final_delivered',date '2026-11-05',4,'705'),
    (35,'9998-261105-706','Synthetic Claim Delta',175,'final_delivered',date '2026-11-05',3,'706'),
    (36,'9997-261106-703','Synthetic Claim Alpha',300,'final_delivered',date '2026-11-06',4,'703'),
    (37,'9998-261004-707','Synthetic flag order',25,'final_delivered',date '2026-10-04',2,null)
) as order_fixture(i,case_code,patient,amount,production_status,delivery,lab,serial);

insert into public.order_items(order_id,product_type,teeth_numbers,price,shade,count)
select pg_temp.ref(i),'Zirconia',to_jsonb(array['11']),0,'A1',1 from generate_series(32,36) i;

insert into public.lab_claims(id,lab_id,period,claimed_total)
values(pg_temp.ref(40),pg_temp.ref(3),'2026-11-01',800);
insert into public.lab_claim_lines(id,claim_id,line_no,claimed_amount,raw_text)
select pg_temp.ref(i),pg_temp.ref(40),line,amount,jsonb_strip_nulls(jsonb_build_object(
    'patientName',patient,'externalReference',serial,'date',delivery,'service',case when i in (41,44) then 'Supplier Zirconia label' else 'Zirconia' end,'units',1,'teeth','11'))
from (values
    (41,1,300,'Synthetic Claim Alpha','703','2026-11-03'),
    (42,2,200,'Synthetic wrong reading',null,'2026-11-04'),
    (43,3,125,'Synthetic Cross Lab',null,'2026-11-05'),
    (44,4,175,'Synthetic Claim Delta','706','2026-11-05')
) fixture(i,line,amount,patient,serial,delivery);

-- ASSERTIONS
create function pg_temp.case_view(lab int, period date, history boolean) returns jsonb language sql as $$
    select public.lab_case_reconciliation(pg_temp.ref(lab),period,history);
$$;

create function pg_temp.action_plan(order_number int,kind text,payment_number int,amount numeric) returns jsonb language sql as $$
    select public.preview_lab_case_action(pg_temp.ref(2),'2026-10-01',false,pg_temp.ref(order_number),
        kind,pg_temp.ref(payment_number),amount);
$$;

create function pg_temp.perform_action(key_number int,order_number int,kind text,payment_number int,amount numeric,preview jsonb)
returns uuid language sql as $$
    select public.apply_lab_case_action(pg_temp.ref(key_number),pg_temp.ref(2),'2026-10-01',false,pg_temp.ref(order_number),
        kind,pg_temp.ref(payment_number),amount,'Synthetic decision verified',preview);
$$;

create function pg_temp.refresh_suggestions() returns bigint language sql as $$
    select public.lab_claim_suggestion_action(pg_temp.ref(40),gen_random_uuid(),'generate',
        null,null,null,'Refresh synthetic suggestions');
$$;

select ok(exists(select 1 from jsonb_array_elements(public.lab_claim_reconciliation_alerts('2026-11-01')) a
    where a->>'lab_id'=pg_temp.ref(2)::text and a->>'period'='2026-10-01'),'November shows unresolved October work for a lab without a claim');
select is((select count(*) from jsonb_array_elements(public.lab_claim_reconciliation_alerts('2026-11-01')) a
    where (a->>'period')::date<date '2026-10-01'),0::bigint,'history never contributes an alert');
select is((pg_temp.case_view(5,'2026-11-01',true)->>'orderTotal')::numeric,80::numeric,'historical outstanding orders are combined');
select is((pg_temp.case_view(5,'2026-11-01',true)->>'paymentTotal')::numeric,25::numeric,'historical payments are in the same view');

select is((pg_temp.case_view(2,'2026-10-01',false)->>'orderTotal')::numeric,100::numeric,'case cost total');
select is((pg_temp.case_view(2,'2026-10-01',false)->>'paymentTotal')::numeric,40::numeric,'case payment total');
select is((pg_temp.action_plan(30,'cost',null,60)->>'newDue')::numeric,60::numeric,'cost preview shows the prospective payable');
select is((select lab_cost from public.orders where id=pg_temp.ref(30)),75::numeric,'preview writes no cost');
select is(pg_temp.perform_action(50,30,'cost',null,60,pg_temp.action_plan(30,'cost',null,60)),pg_temp.ref(50),'confirmed cost applies');
select is((select lab_cost from public.orders where id=pg_temp.ref(30)),60::numeric,'new cost persisted');
select is((select amount from public.transactions where id=pg_temp.ref(20)),40::numeric,'existing payment amount untouched');
select is((select count(*) from public.payment_allocations where payment_transaction_id=pg_temp.ref(20)),0::bigint,'cost path does not allocate unspent money');

create temp table synthetic_allocation_plan as select pg_temp.action_plan(30,'allocate',20,40) preview;
select is(pg_temp.perform_action(51,30,'allocate',20,40,(select preview from synthetic_allocation_plan)),pg_temp.ref(51),'explicit confirmation allocates existing payment');
select is(pg_temp.perform_action(51,30,'allocate',20,40,(select preview from synthetic_allocation_plan)),pg_temp.ref(51),'replay is idempotent');
select is((select sum(allocated_amount) from public.payment_allocations where payment_transaction_id=pg_temp.ref(20) and status='active'),
    40::numeric,'exact net allocation, once');
select throws_ok($$select pg_temp.action_plan(30,'cost',null,35)$$, 'P0001',
    'التكلفة الجديدة أقل من المبلغ المخصص؛ راجع التخصيص من الحسابات أولًا','a cost reduction does not silently move paid money');
select is(pg_temp.perform_action(53,30,'cost',null,50,pg_temp.action_plan(30,'cost',null,50)),pg_temp.ref(53),
    'confirmed cost correction succeeds on a partially paid order within the remaining balance');
select is((select sum(allocated_amount) from public.payment_allocations where payment_transaction_id=pg_temp.ref(20) and status='active'),
    40::numeric,'correction preserves the already allocated payment');
select is(pg_temp.perform_action(52,37,'flag_unpaid',null,null,pg_temp.action_plan(37,'flag_unpaid',null,null)),pg_temp.ref(52),'unpaid flag is saved');
select ok(exists(select 1 from jsonb_array_elements(pg_temp.case_view(2,'2026-10-01',false)->'orders') o
    where o->>'id'=pg_temp.ref(37)::text and o->>'flagged'='true'),'flag is visible on reload');
select is((select count(*) from public.lab_claim_audit where entity_id in (pg_temp.ref(30),pg_temp.ref(37))
    and entity='lab_case_reconciliation'),4::bigint,'each confirmed action has exactly one audit entry');

select ok((pg_temp.case_view(3,'2026-11-01',false)->>'useClaim')::boolean,'a claim with extracted lines takes over');
select ok(exists(select 1 from jsonb_array_elements(public.lab_claim_reconciliation_alerts('2026-11-01')) a
    where a->>'lab_id'=pg_temp.ref(3)::text and (a->>'unmatched_lines')::int=4),'unmatched extracted lines are included in the alert');
select pg_temp.refresh_suggestions();
select is((public.get_lab_claim_suggestions(pg_temp.ref(40))->'lines'->0->'candidates'->0->>'orderId')::uuid,
    pg_temp.ref(32),'the matching lab comes before other-lab alternatives');
select is((public.get_lab_claim_suggestions(pg_temp.ref(40))->'lines'->0->'candidates'->1->>'orderId')::uuid,
    pg_temp.ref(36),'other lab is visible directly as an alternative');
select is(public.get_lab_claim_suggestions(pg_temp.ref(40))->'lines'->1->>'confidence','none','wrong reading has no candidates');
select is(jsonb_array_length(public.preview_lab_claim_exact_matches(pg_temp.ref(40),null)),2,'batch preview includes only two exact rows');
select is((select count(*) from public.lab_claim_latest_decisions where line_id in (pg_temp.ref(41),pg_temp.ref(44))),
    0::bigint,'exact preview makes no decisions');
create temp table exact_financial_baseline as
select (select jsonb_agg(to_jsonb(o) order by o.id) from public.orders o where o.supplier_id=pg_temp.ref(3)) orders,
       (select jsonb_agg(to_jsonb(f) order by f.id) from public.financial_obligations f where f.entity_id=pg_temp.ref(3)) payables,
       (select jsonb_agg(to_jsonb(a) order by a.id) from public.payment_allocations a where a.entity_id=pg_temp.ref(3)) allocations,
       (select jsonb_agg(to_jsonb(t) order by t.id) from public.transactions t where t.entity_id=pg_temp.ref(3)) payments;
update public.lab_claim_lines set raw_text=raw_text-'externalReference' where id=pg_temp.ref(41);
insert into public.lab_claim_lines(id,claim_id,line_no,claimed_amount,raw_text)
    values (pg_temp.ref(59),pg_temp.ref(40),11,300,'{"patientName":"Synthetic unrelated same amount"}');
select ok(exists(select 1 from public.lab_claim_link_exceptions(pg_temp.ref(40))
    where line_id=pg_temp.ref(41) and reason='equal_amount_without_verified_identity'),
    'equal price alone still requires identity confirmation before linking');
select lives_ok($$select public.set_lab_claim_draft_match(pg_temp.ref(40),pg_temp.ref(41),null,pg_temp.ref(32),false,null)$$,
    'linking the same lab and cost records acceptance despite the service label');
select ok(pg_temp.ref(41)=any(public.lab_claim_equal_cost_links(pg_temp.ref(40))),'linked equal-cost state is returned by a fresh read');
select is((select matched_order_id from public.lab_claim_lines where id=pg_temp.ref(41)),pg_temp.ref(32),'link persisted');
select is((select decided_amount from public.lab_claim_latest_decisions where line_id=pg_temp.ref(41)),300::numeric,'accepted amount in stored decision');
select is((public.preview_lab_claim_apply(pg_temp.ref(41),pg_temp.ref(32),'cost',300)->>'newLab')::numeric,
    300::numeric,'exact acceptance can open the financial preview without a user note');
select is((select count(*) from public.lab_claim_apply_events where line_id=pg_temp.ref(41)),0::bigint,'exact confirmation does not apply finances');
select throws_ok($$select public.set_lab_claim_draft_match(pg_temp.ref(40),pg_temp.ref(43),null,pg_temp.ref(34),false,null)$$,
    'P0001','أكد اختلاف معمل الأوردر عن المطالبة','different-lab link requires explicit confirmation');
select lives_ok($$select public.set_lab_claim_draft_match(pg_temp.ref(40),pg_temp.ref(43),null,pg_temp.ref(34),true,pg_temp.ref(4))$$,
    'explicit confirmation can save the different-lab draft link');
select is((select count(*) from public.lab_claim_latest_decisions where line_id=pg_temp.ref(43)),0::bigint,'manual link does not accept an amount');

select public.save_lab_claim_reading(pg_temp.ref(40),pg_temp.ref(42),null,20000,
    '{"patientName":"Synthetic Claim Bravo","service":"Zirconia","date":"2026-11-04","units":1,"teeth":"11","unitPricePiasters":20000}',0);
select pg_temp.refresh_suggestions();
select is((public.get_lab_claim_suggestions(pg_temp.ref(40))->'lines'->1->'candidates'->0->>'orderId')::uuid,
    pg_temp.ref(33),'the reading edit immediately produces a matching candidate');
select is(public.confirm_lab_claim_exact_matches(pg_temp.ref(40),null,public.preview_lab_claim_exact_matches(pg_temp.ref(40),null)),
    2,'batch confirms the remaining two exact rows including the corrected reading');
select is((select sum(decided_amount) from public.lab_claim_latest_decisions where line_id in (pg_temp.ref(41),pg_temp.ref(42),pg_temp.ref(44))),
    675::numeric,'the reviewed accepted total is the sum of exact amounts');
select is((select lab_cost from public.orders where id=pg_temp.ref(32)),300::numeric,'claim review kept the recorded system cost');

insert into public.lab_claim_lines(id,claim_id,line_no,claimed_amount,raw_text) values
    (pg_temp.ref(45),pg_temp.ref(40),5,0,'{"patientName":"Synthetic Claim Alpha","service":"Modify"}'),
    (pg_temp.ref(46),pg_temp.ref(40),6,0,'{"patientName":"Synthetic free work","sourceWarning":"بند بلا مقابل"}');
select pg_temp.refresh_suggestions();
select ok(not exists(select 1 from jsonb_array_elements(public.get_lab_claim_suggestions(pg_temp.ref(40))->'lines') l
    where l->>'lineId' in (pg_temp.ref(45)::text,pg_temp.ref(46)::text)),'free lines have no suggested orders');
select lives_ok($$select public.save_lab_claim_no_charge(pg_temp.ref(40),pg_temp.ref(45),pg_temp.ref(32),false)$$,'an optional reference can be saved');
select is(public.confirm_lab_claim_exact_matches(pg_temp.ref(40),null,public.preview_lab_claim_exact_matches(pg_temp.ref(40),null)),
    2,'batch resolves both free lines');
select is((select count(*) from public.lab_claim_latest_decisions
    where line_id in (pg_temp.ref(45),pg_temp.ref(46)) and decided_amount=0 and reason='' and details->>'noCharge'='true'),
    2::bigint,'free decisions persist at zero without a reason');
select ok((select matched_order_id is null and reference_order_id=pg_temp.ref(32) from public.lab_claim_lines where id=pg_temp.ref(45)),
    'optional reference remains distinct from the financial order link');
select ok((select matched_order_id is null and reference_order_id is null from public.lab_claim_lines where id=pg_temp.ref(46)),
    'unlinked free line remains resolved');
select throws_ok($$select public.preview_lab_claim_apply(pg_temp.ref(45),pg_temp.ref(32),'zero',0)$$,
    'P0001','بند بلا مقابل، بدون أثر مالي','free line financial preview is rejected');

select results_eq(
    $$select (select jsonb_agg(to_jsonb(o) order by o.id) from public.orders o where o.supplier_id=pg_temp.ref(3)),
        (select jsonb_agg(to_jsonb(f) order by f.id) from public.financial_obligations f where f.entity_id=pg_temp.ref(3)),
        (select jsonb_agg(to_jsonb(a) order by a.id) from public.payment_allocations a where a.entity_id=pg_temp.ref(3)),
        (select jsonb_agg(to_jsonb(t) order by t.id) from public.transactions t where t.entity_id=pg_temp.ref(3))$$,
    'select * from exact_financial_baseline','financial fingerprints remain unchanged by linking and accepting');
update public.suppliers set name='Harmony--Lab' where id=pg_temp.ref(3);
insert into public.lab_claim_lines(id,claim_id,line_no,claimed_amount,raw_text) values
    (pg_temp.ref(54),pg_temp.ref(40),7,0,'{"service":"PMMA","patientName":"Synthetic included work"}'),
    (pg_temp.ref(55),pg_temp.ref(40),8,null,'{"service":"PMMA","patientName":"Synthetic unreadable price"}'),
    (pg_temp.ref(56),pg_temp.ref(40),9,50,'{"service":"Try In","patientName":"Synthetic chargeable try-in"}'),
    (pg_temp.ref(57),pg_temp.ref(40),10,0,'{"service":"PMMA","writtenPriceDifference":true}');
select pg_temp.refresh_suggestions();
select is((select array_agg(id order by id) from public.lab_claim_lines l where l.claim_id=pg_temp.ref(40)
    and public.lab_claim_included_harmony_try_in(l)), array[pg_temp.ref(54)],'only clearly zero Harmony try-ins are included work');
select ok(not exists(select 1 from jsonb_array_elements(public.get_lab_claim_suggestions(pg_temp.ref(40))->'lines') l
    where l->>'lineId'=pg_temp.ref(54)::text),'included try-in is omitted from suggestions');
insert into public.lab_claim_decisions(line_id,decision,reason)
    values(pg_temp.ref(41),'query','تم تغيير الربط؛ راجع المبلغ المقبول مرة أخرى');
select is((public.lab_month_statement(pg_temp.ref(3),'2026-11-01')->>'accepted')::numeric,
    675::numeric,'the statement includes confirmed equal-cost links that still have the old link-only marker');
update public.lab_claim_lines set raw_text=jsonb_set(raw_text,'{service}','"فول زيركون"') where id=pg_temp.ref(41);
select pg_temp.refresh_suggestions();
select ok(exists(select 1 from jsonb_array_elements(public.get_lab_claim_suggestions(pg_temp.ref(40))->'lines') l
    cross join lateral jsonb_array_elements(l->'candidates') candidate
    where l->>'lineId'=pg_temp.ref(41)::text and candidate->>'orderId'=pg_temp.ref(32)::text
      and (candidate->'reasons') ? 'service' and candidate->>'serviceNameDiffers'='false'),
    'Arabic full zircon matches the Zirconia service on the order');
select is(public.claim_match_service('فول زيركون زراعة'),'فول زيركون زراعه','implant qualifier is preserved');
insert into public.orders(id,case_id,doctor_id,patient_name,items,total_price,cost,lab_cost,shade,production_status,delivery_date,actual_delivery_date,supplier_id)
values(pg_temp.ref(60),'9998-261106-760',pg_temp.ref(6),'سلمى عبدالعال','[]',0,800,800,'A1','final_delivered','2026-11-06','2026-11-06',pg_temp.ref(3));
insert into public.order_items(order_id,product_type,teeth_numbers,price,shade,count)
values(pg_temp.ref(60),'Zr Preshade','["11","12"]',0,'A1',2);
insert into public.lab_claim_lines(id,claim_id,line_no,claimed_amount,raw_text) values
    (pg_temp.ref(61),pg_temp.ref(40),12,800,'{"patientName":"سلمى عبد العال","service":"فول زيركون زراعة","date":"2026-06-11","units":2}'),
    (pg_temp.ref(62),pg_temp.ref(40),13,900,'{"patientName":"سلمى عبد العال","service":"فول زيركون زراعة","date":"2026-06-11","units":2}');
select pg_temp.refresh_suggestions();
select ok(exists(select 1 from jsonb_array_elements(public.get_lab_claim_suggestions(pg_temp.ref(40))->'lines') l
    where l->>'lineId'=pg_temp.ref(61)::text and l->'candidates'->0->>'orderId'=pg_temp.ref(60)::text
      and l->'warnings' ? 'source_date_needs_review' and l->>'exact'='false'),
    'Harmony name, lab, amount and zirconia family yield a manual candidate even when the date is misread');
select ok(exists(select 1 from jsonb_array_elements(public.get_lab_claim_suggestions(pg_temp.ref(40))->'lines') l
    where l->>'lineId'=pg_temp.ref(62)::text and l->'candidates'='[]'),
    'bad date with different cost does not trigger the fallback');

select pg_temp.perform_action(70,30,'allocate',23,10,pg_temp.action_plan(30,'allocate',23,10));
select pg_temp.perform_action(71,37,'allocate',23,25,pg_temp.action_plan(37,'allocate',23,25));
select is((pg_temp.case_view(2,'2026-10-01',false)->>'allocatedTotal')::numeric,75::numeric,
    'case reconciliation includes payments allocated from outside the work month');
select lives_ok($$select public.lab_month_action(pg_temp.ref(2),'2026-10-01',pg_temp.ref(72),
    'close','Cases reconciled without a claim','{}')$$,'close reconciled cases without a claim');
select results_eq(
    $$select locked,claimed,accepted,paid,remaining
      from public.lab_claim_month_overview('2026-10-01') where lab_id=pg_temp.ref(2)$$,
    $$values (true,null::numeric,75::numeric,75::numeric,0::numeric)$$,
    'month overview counts closed cases and their allocations without inventing a claim document');
select * from finish();
rollback;
