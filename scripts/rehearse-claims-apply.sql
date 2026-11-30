-- Synthetic acceptance test. Run on the isolated restore. All changes roll back.
begin;
do $$
declare admin uuid; doctor uuid; lab uuid; final_lab uuid; c uuid; o uuid; original uuid; final_order uuid; replacement uuid; replacement_code text; redo jsonb; pm uuid;
 l uuid; x record; preview jsonb; applied jsonb; undo jsonb; k uuid; r uuid; close_id uuid;
 base_state jsonb; now_state jsonb; initial_paid text; untouched_replacement jsonb; audit_hash text; i int; refused bool;
begin
 select auth_id into strict admin from public.users where role='admin' and is_active and auth_id is not null order by id limit 1;
 perform set_config('request.jwt.claim.sub',admin::text,true);
 insert into public.suppliers(name,phone,supplier_type) values('Synthetic Apply Lab','01000000000','external_lab') returning id into lab;
 insert into public.suppliers(name,phone,supplier_type) values('Synthetic Final Lab','01000000001','external_lab') returning id into final_lab;
 insert into public.doctors(name,phone,address,doctor_code,representative_name)
 values('طبيب تجريبي','01000000000','QA','SYN-APPLY','QA') returning id into doctor;
 insert into public.lab_claims(lab_id,period,status,claimed_total) values(lab,'2027-03-01','reviewed',550) returning id into c;
 insert into public.orders(case_id,doctor_id,patient_name,total_price,shade,delivery_date,actual_delivery_date,cost,supplier_id,production_status)
 values('SYN-APPLY-PAID',doctor,'حالة تجريبية مدفوعة',200,'A1','2027-03-05','2027-03-05',100,lab,'final_delivered') returning id into o;
 insert into public.transactions(type,amount,category,date,description,entity_type,entity_id,status)
 values('expense',100,'supplier_payment','2027-03-06','Synthetic approved lab payment','supplier',lab,'approved') returning id into pm;
 if not exists(select 1 from public.financial_obligations where order_id=o and entity_id=lab and status='paid' and allocated_amount=100)
 then raise exception 'Synthetic paid fixture failed'; end if;
 insert into public.orders(case_id,doctor_id,patient_name,total_price,shade,delivery_date,actual_delivery_date,cost,supplier_id,production_status)
 values('SYN-APPLY-COST',doctor,'حالة تجريبية للتكلفة',200,'A1','2027-03-07','2027-03-07',100,lab,'final_delivered');
 insert into public.orders(case_id,doctor_id,patient_name,total_price,shade,delivery_date,actual_delivery_date,cost,supplier_id,production_status)
 values('SYN-APPLY-ORIGINAL',doctor,'حالة تجريبية للإعادة',200,'A1','2027-03-08','2027-03-08',100,lab,'final_delivered') returning id into original;
 perform set_config('app.order_issue_operation','record_final_delivery',true);
 update public.orders set first_delivered_at='2027-03-08T12:00:00Z',first_delivered_source='direct_transition' where id=original;
 perform set_config('app.order_issue_operation','',true);
 redo:=public.create_redo_order_atomic_v2(original,'lab_error','Synthetic redo','zero',null,gen_random_uuid());
 replacement:=(redo->>'newOrderId')::uuid;
 replacement_code:=redo->>'newCaseId';
 insert into public.orders(case_id,doctor_id,patient_name,total_price,shade,delivery_date,actual_delivery_date,cost,supplier_id,production_status)
 values('SYN-APPLY-FINAL',doctor,'حالة تجريبية للتراي إن',200,'A1','2027-03-11','2027-03-11',100,final_lab,'final_delivered');
 insert into public.orders(case_id,doctor_id,patient_name,total_price,shade,delivery_date,actual_delivery_date,cost,supplier_id,production_status)
 values('SYN-APPLY-OTHER-FINAL',doctor,'فاينال مستقل تجريبي',200,'A1','2027-03-11','2027-03-11',100,final_lab,'final_delivered') returning id into final_order;
 insert into public.orders(case_id,doctor_id,patient_name,total_price,shade,delivery_date,actual_delivery_date,cost,supplier_id,production_status,original_order_id,delivery_type)
 values('SYN-APPLY-TRY-IN-ORDER',doctor,'تراي إن مستقل تجريبي',0,'A1','2027-03-11','2027-03-11',40,lab,'final_delivered',final_order,'TryIn');
 select to_jsonb(y) into untouched_replacement from public.orders y where y.id=replacement;
 select md5(string_agg(md5(to_jsonb(t)::text),'' order by id)) into initial_paid from public.transactions t;
 for x in select * from (values
    (1,'SYN-APPLY-COST','cost',120,120),
    (2,'SYN-APPLY-PAID','cost',80,100),
    (3,replacement_code,'rejection',60,60),
    (4,'SYN-APPLY-FINAL','try_in',50,50),
    (5,replacement_code,'zero',0,90),
    (6,'SYN-APPLY-TRY-IN-ORDER','try_in',50,50),
    (7,'SYN-APPLY-PAID','cost',0,100)
 ) v(n,code,kind,amount,claimed) loop
   select id into strict o from public.orders where case_id=x.code;
   insert into public.lab_claim_lines(claim_id,line_no,raw_text,claimed_amount)
   values(c,x.n,'{"patientName":"حالة تجريبية"}',x.claimed) returning id into l;
   preview:=public.preview_lab_claim_apply(l,o,x.kind,x.amount);
   base_state:=claim_apply_private.effective_state(preview->'state');
   k:=gen_random_uuid(); r:=gen_random_uuid();
   if x.n=1 then
     refused:=false;
     begin perform public.apply_lab_claim_decision(gen_random_uuid(),l,o,x.kind,121,preview,'Stale preview');
     exception when others then if sqlerrm like '%Confirmation expired%' then refused:=true; else raise; end if; end;
     if not refused then raise exception 'Stale preview accepted'; end if;
   end if;
   applied:=public.apply_lab_claim_decision(k,l,o,x.kind,x.amount,preview,'Synthetic confirm');
   if x.n=2 and (applied->>'held')::numeric<>20 then raise exception 'Paid excess not held'; end if;
   if x.n=7 and (applied->>'held')::numeric<>100 then raise exception 'Paid zero cost did not hold the original payment'; end if;
   if x.n=3 and preview->>'targetOrderId'<>original::text then raise exception 'Replacement was targeted'; end if;
   if x.n=4 and not exists(select 1 from public.financial_obligations where order_id=o and entity_id=lab and net_amount=50 and source='adjustment') then raise exception 'Try-in payable missing'; end if;
   if x.n=6 and (preview->>'mode' is distinct from 'try_in_order' or not exists(select 1 from public.financial_obligations where order_id=o and entity_id=lab and net_amount=50 and source='order' and status<>'void')) then raise exception 'Separate try-in order failed'; end if;
   select md5(string_agg(md5(to_jsonb(e)::text),'' order by id)) into audit_hash from public.lab_claim_apply_events e;
   for i in 1..15 loop
     if public.apply_lab_claim_decision(k,l,o,x.kind,x.amount,preview,'Synthetic confirm') is distinct from applied then raise exception 'Apply replay differs'; end if;
   end loop;
   if audit_hash is distinct from (select md5(string_agg(md5(to_jsonb(e)::text),'' order by id)) from public.lab_claim_apply_events e) then raise exception 'Replay changed audit'; end if;
   undo:=public.reverse_lab_claim_apply(r,k,'Synthetic reverse');
   for i in 1..15 loop
     if public.reverse_lab_claim_apply(r,k,'Synthetic reverse') is distinct from undo then raise exception 'Reverse replay differs'; end if;
   end loop;
   now_state:=claim_apply_private.effective_state(claim_apply_private.order_state((preview->>'targetOrderId')::uuid,lab));
   if base_state is distinct from now_state then raise exception 'Reversal fingerprint mismatch %',x.n; end if;
   raise notice 'case %: apply, held %, 15 apply replays, 15 reverse replays, restored fingerprint %',x.kind,applied->>'held',md5(now_state::text);
 end loop;
 if untouched_replacement is distinct from (select to_jsonb(y) from public.orders y where y.id=replacement)
    or initial_paid is distinct from (select md5(string_agg(md5(to_jsonb(t)::text),'' order by id)) from public.transactions t) then
     raise exception 'Expense or replacement changed'; end if;
 close_id:=public.lab_month_action(lab,'2027-03-01',gen_random_uuid(),'close','Synthetic close','{}');
 select id into strict o from public.orders where case_id='SYN-APPLY-COST';
 preview:=public.preview_lab_claim_apply(l,o,'zero',0);
 refused:=false;
 begin perform public.apply_lab_claim_decision(gen_random_uuid(),l,o,'zero',0,preview,'Closed');
 exception when others then if sqlerrm ilike '%month%closed%' then refused:=true; else raise; end if; end;
 if not refused then raise exception 'Closed apply passed'; end if;
 perform set_config('request.jwt.claim.sub',gen_random_uuid()::text,true);
 refused:=false;
 begin perform public.preview_lab_claim_apply(l,o,'zero',0);
 exception when insufficient_privilege then refused:=true; end;
 if not refused then raise exception 'Non-admin preview passed'; end if;
 refused:=false;
 begin perform public.apply_lab_claim_decision(gen_random_uuid(),l,o,'zero',0,preview,'Non-admin apply');
 exception when insufficient_privilege then refused:=true; end;
 if not refused then raise exception 'Non-admin Apply passed'; end if;
 refused:=false;
 begin perform public.reverse_lab_claim_apply(gen_random_uuid(),k,'Non-admin reverse');
 exception when insufficient_privilege then refused:=true; end;
 if not refused then raise exception 'Non-admin Reverse passed'; end if;
 raise notice 'Expense fingerprint unchanged: %. Replacement unchanged. Admin and closed month guards verified.',initial_paid;
end $$;
rollback;
