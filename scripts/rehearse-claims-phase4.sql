-- Run only on the isolated restore. Fixtures and their audit events roll back.
begin;
do $$
declare admin uuid; lab uuid; other_lab uuid; doctor uuid; c uuid; prev uuid; o uuid; l uuid; dup1 uuid; dup2 uuid; other uuid; absent uuid; dangling uuid;
 h uuid; k uuid:=gen_random_uuid(); generation bigint; dismissed bigint; restored bigint; initial jsonb; x jsonb; i int; blocked bool;
 old_money text; new_money text; old_claim text; new_claim text; audit_hash text;
begin
 select auth_id into strict admin from public.users where role='admin' and is_active and auth_id is not null order by id limit 1;
 perform set_config('request.jwt.claim.sub',admin::text,true);
 insert into public.suppliers(name,phone,supplier_type) values('Synthetic intelligence lab','01000000000','external_lab') returning id into lab;
 insert into public.suppliers(name,phone,supplier_type) values('Synthetic intelligence other','01000000001','external_lab') returning id into other_lab;
 insert into public.doctors(name,phone,address,doctor_code,representative_name)
 values('طبيب تجريبي','01000000000','QA','SYN-INTEL','QA') returning id into doctor;
 insert into public.lab_claims(lab_id,period,status) values(lab,'2027-01-01','reviewed') returning id into prev;
 for i in 1..3 loop
   insert into public.lab_claim_lines(claim_id,line_no,raw_text,claimed_amount) values(prev,i,'{"service":"زيركون","units":1}',100) returning id into h;
   insert into public.lab_claim_decisions(line_id,decision,decided_amount) values(h,'accept',100);
 end loop;
 insert into public.lab_claims(lab_id,period,status) values(lab,'2027-02-01','in_review') returning id into c;
 insert into public.orders(case_id,doctor_id,patient_name,total_price,shade,delivery_date,cost,supplier_id)
 values('SYN-INTEL-HIGH',doctor,'آية تجريبية',200,'A1','2027-02-06',100,lab) returning id into o;
 insert into public.orders(case_id,doctor_id,patient_name,total_price,shade,delivery_date,cost,supplier_id)
 values('SYN-INTEL-DUP',doctor,'حالة مكررة',200,'A1','2027-02-06',100,lab);
 insert into public.orders(case_id,doctor_id,patient_name,total_price,shade,delivery_date,cost,supplier_id)
 values('SYN-INTEL-OTHER',doctor,'حالة خارج المعمل',200,'A1','2027-02-06',100,other_lab);
 insert into public.orders(case_id,doctor_id,patient_name,total_price,shade,delivery_date,cost,supplier_id,production_status)
 values('SYN-INTEL-UNCLAIMED',doctor,'حالة بدون مطالبة',200,'A1','2027-02-10',100,lab,'final_delivered');
 insert into public.lab_claim_lines(claim_id,line_no,raw_text,claimed_amount)
 values(c,1,'{"orderCode":"SYN-INTEL-HIGH","patientName":"ايه تجريبيه","doctorName":"طبيب تجريبي","date":"2027-02-08","service":"zirconia","units":1}',100) returning id into l;
 insert into public.lab_claim_lines(claim_id,line_no,raw_text,claimed_amount)
 values(c,2,'{"orderCode":"SYN-INTEL-DUP","patientName":"حالة مكررة","doctorName":"طبيب تجريبي","date":"2027-02-06","service":"زيركون","units":1}',280) returning id into dup1;
 insert into public.lab_claim_lines(claim_id,line_no,raw_text,claimed_amount)
 values(c,3,'{"orderCode":"SYN-INTEL-DUP","patientName":"حالة مكررة","doctorName":"طبيب تجريبي","date":"2027-02-06","service":"زيركون","units":1}',280) returning id into dup2;
 insert into public.lab_claim_lines(claim_id,line_no,raw_text,claimed_amount)
 values(c,4,'{"orderCode":"SYN-INTEL-OTHER","patientName":"حالة خارج المعمل","date":"2027-02-06"}',100) returning id into other;
 insert into public.lab_claim_lines(claim_id,line_no,raw_text,claimed_amount)
 values(c,5,'{"patientName":"لا يوجد أوردر","service":"زيركون","date":"2027-02-30"}',100) returning id into absent;
 insert into public.lab_claim_lines(claim_id,line_no,raw_text,claimed_amount)
 values(c,6,'{"patientName":"بدون أصل","service":"تراي إن","date":"2027-02-06"}',50) returning id into dangling;

 select md5(string_agg(hh,'' order by table_name,id)) into old_money from (
   select 'orders' table_name,id,md5(to_jsonb(t)::text) hh from public.orders t
   union all select 'transactions',id,md5(to_jsonb(t)::text) from public.transactions t
   union all select 'allocations',id,md5(to_jsonb(t)::text) from public.payment_allocations t
   union all select 'obligations',id,md5(to_jsonb(t)::text) from public.financial_obligations t
   union all select 'credits',id,md5(to_jsonb(t)::text) from public.account_credits t
 ) s;
 select md5(string_agg(md5(to_jsonb(y)::text),'' order by line_no)) into old_claim from public.lab_claim_lines y where claim_id=c;
 generation:=public.lab_claim_suggestion_action(c,k,'generate',null,null,null,'Synthetic refresh');
 initial:=public.get_lab_claim_suggestions(c);
 select j into x from jsonb_array_elements(initial->'lines') j where j->>'lineId'=l::text;
 if x->>'confidence' is distinct from 'high' or not (x->'candidates'->0->'reasons' ?& array['code','patient','doctor','date','amount'])
   or (x->'history'->>'usual')::numeric is distinct from 100::numeric then raise exception 'High confidence evidence or history missing: %',x; end if;
 select j into x from jsonb_array_elements(initial->'lines') j where j->>'lineId'=dup1::text;
 if x->>'confidence' is distinct from 'low' or not(x->'warnings' ?& array['possible_duplicate','amount_difference','unusual_price']) then raise exception 'Duplicate or price anomaly missing: %',x; end if;
 select j into x from jsonb_array_elements(initial->'lines') j where j->>'lineId'=other::text;
 if not(x->'warnings' ? 'different_lab') or (x->'candidates'->0->>'sameLab')::boolean then raise exception 'Cross-lab suggestion unsafe'; end if;
 select j into x from jsonb_array_elements(initial->'lines') j where j->>'lineId'=absent::text;
 if not(x->'warnings' ? 'missing_order') then raise exception 'Missing order anomaly missing'; end if;
 select j into x from jsonb_array_elements(initial->'lines') j where j->>'lineId'=dangling::text;
 if not(x->'warnings' ? 'missing_original') then raise exception 'Missing original anomaly missing'; end if;
 if not exists(select 1 from jsonb_array_elements(initial->'unclaimed') q where q->>'caseId'='SYN-INTEL-UNCLAIMED') then
   raise exception 'Delivered order missing from unclaimed results: %',initial->'unclaimed'; end if;
 dismissed:=public.lab_claim_suggestion_action(c,gen_random_uuid(),'dismiss',l,generation,null,'Synthetic hide');
 if not(public.get_lab_claim_suggestions(c)->'dismissed' ? l::text) then raise exception 'Suggestion still visible'; end if;
 restored:=public.lab_claim_suggestion_action(c,gen_random_uuid(),'restore',l,generation,dismissed,'Synthetic undo');
 if public.get_lab_claim_suggestions(c)->'dismissed' ? l::text then raise exception 'Undo failed'; end if;

 select md5(string_agg(md5(to_jsonb(e)::text),'' order by id)) into audit_hash from public.lab_claim_suggestion_events e where claim_id=c;
 for i in 1..15 loop
   if public.lab_claim_suggestion_action(c,k,'generate',null,null,null,'Synthetic refresh')<>generation
      or public.lab_claim_suggestion_action(c,gen_random_uuid(),'generate',null,null,null,'Equivalent refresh')<>generation
      or public.lab_claim_suggestion_action(c,gen_random_uuid(),'restore',l,generation,dismissed,'Undo replay')<>restored
      then raise exception 'Replay created a result'; end if;
 end loop;
 if audit_hash is distinct from (select md5(string_agg(md5(to_jsonb(e)::text),'' order by id)) from public.lab_claim_suggestion_events e where claim_id=c)
 then raise exception 'Replay changed audit'; end if;
 select md5(string_agg(hh,'' order by table_name,id)) into new_money from (
   select 'orders' table_name,id,md5(to_jsonb(t)::text) hh from public.orders t
   union all select 'transactions',id,md5(to_jsonb(t)::text) from public.transactions t
   union all select 'allocations',id,md5(to_jsonb(t)::text) from public.payment_allocations t
   union all select 'obligations',id,md5(to_jsonb(t)::text) from public.financial_obligations t
   union all select 'credits',id,md5(to_jsonb(t)::text) from public.account_credits t
 ) s;
 select md5(string_agg(md5(to_jsonb(y)::text),'' order by line_no)) into new_claim from public.lab_claim_lines y where claim_id=c;
 if old_money is distinct from new_money or old_claim is distinct from new_claim or exists(
   select 1 from public.lab_claim_decisions d join public.lab_claim_lines t on t.id=d.line_id where t.claim_id=c)
 then raise exception 'Suggestion changed an order, finance table or claim decision'; end if;
 perform set_config('request.jwt.claim.sub',gen_random_uuid()::text,true);
 blocked:=false;
 begin perform public.lab_claim_suggestion_action(c,gen_random_uuid(),'generate',null,null,null,'Unauthorized');
 exception when insufficient_privilege then blocked:=true; end;
 if not blocked then raise exception 'Non-admin action allowed'; end if;
 raise notice 'Phase 4: high/low evidence, history, both missing sides, price, duplicate, cross-lab, undo and permissions verified. 15 replays; audit %, finance before and after %, claim before and after %',audit_hash,new_money,new_claim;
end $$;
rollback;
