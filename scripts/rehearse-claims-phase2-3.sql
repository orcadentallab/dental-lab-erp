-- Synthetic, rollback-only acceptance rehearsal on a local restored database.
begin;
do $$
declare admin uuid; doctor uuid; lab uuid; other_lab uuid; c uuid; nov uuid;
 p uuid; wrong uuid; l1 uuid; l2 uuid; o1 uuid; o2 uuid; late uuid; stale uuid;
 f1 uuid; f2 uuid; fl uuid; fs uuid; k_link uuid:=gen_random_uuid(); k_alloc uuid:=gen_random_uuid();
 k_move uuid:=gen_random_uuid(); k_reverse uuid:=gen_random_uuid(); k_close uuid:=gen_random_uuid();
 k_reopen uuid:=gen_random_uuid(); k_settle uuid:=gen_random_uuid(); k_unsettle uuid:=gen_random_uuid();
 data jsonb; start_hash text; after_hash text; i integer; sig text; paid_hash text; reject bool;
begin
 select auth_id into strict admin from public.users where role='admin' and is_active and auth_id is not null order by id limit 1;
 perform set_config('request.jwt.claim.sub',admin::text,true);
 select id into strict doctor from public.doctors order by id limit 1;
 insert into public.suppliers(name,phone,supplier_type) values('Synthetic claims rehearsal','01000000000','external_lab') returning id into lab;
 insert into public.suppliers(name,phone,supplier_type) values('Synthetic other lab','01000000001','external_lab') returning id into other_lab;
 insert into public.lab_claims(lab_id,period,status,claimed_total) values(lab,'2026-10-01','reviewed',100) returning id into c;
 insert into public.lab_claims(lab_id,period,status,claimed_total) values(lab,'2026-11-01','reviewed',0) returning id into nov;
 insert into public.transactions(type,amount,category,date,description,entity_type,entity_id,status)
   values('expense',100,'supplier_payment','2026-11-12','Synthetic approved payment','supplier',lab,'approved') returning id into p;
 insert into public.transactions(type,amount,category,date,description,entity_type,entity_id,status)
   values('expense',30,'supplier_payment','2026-11-12','Synthetic other payment','supplier',other_lab,'approved') returning id into wrong;
 insert into public.orders(case_id,doctor_id,patient_name,total_price,shade,delivery_date,cost,supplier_id)
   values('SYN-CLAIMS-SOURCE',doctor,'حالة تجريبية أولى',200,'A1','2026-10-05',100,lab) returning id into o1;
 insert into public.orders(case_id,doctor_id,patient_name,total_price,shade,delivery_date,cost,supplier_id)
   values('SYN-CLAIMS-TARGET',doctor,'حالة تجريبية ثانية',200,'A1','2026-10-12',30,lab) returning id into o2;
 insert into public.orders(case_id,doctor_id,patient_name,total_price,shade,delivery_date,cost,supplier_id)
   values('SYN-CLAIMS-LATE',doctor,'حالة تجريبية آخر الشهر',200,'A1','2026-10-23',25,lab) returning id into late;
 insert into public.orders(case_id,doctor_id,patient_name,total_price,shade,delivery_date,cost,supplier_id)
   values('SYN-CLAIMS-STALE',doctor,'حالة تجريبية للتسوية',200,'A1','2026-10-20',20,lab) returning id into stale;
 insert into public.financial_obligations(order_id,entity_type,entity_id,direction,trigger_type,trigger_date,due_date,gross_amount,net_amount,allocated_amount,status,source)
   values(o1,'external_lab',lab,'payable','external_lab_ready','2026-10-05','2026-10-05',100,100,100,'paid','order') returning id into f1;
 insert into public.financial_obligations(order_id,entity_type,entity_id,direction,trigger_type,trigger_date,due_date,gross_amount,net_amount,status,source)
   values(o2,'external_lab',lab,'payable','external_lab_ready','2026-10-12','2026-10-12',30,30,'unpaid','order') returning id into f2;
 insert into public.financial_obligations(order_id,entity_type,entity_id,direction,trigger_type,trigger_date,due_date,gross_amount,net_amount,status,source)
   values(late,'external_lab',lab,'payable','external_lab_ready','2026-10-23','2026-10-23',25,25,'unpaid','order') returning id into fl;
 insert into public.financial_obligations(order_id,entity_type,entity_id,direction,trigger_type,trigger_date,due_date,gross_amount,net_amount,status,source)
   values(stale,'external_lab',lab,'payable','external_lab_ready','2026-10-20','2026-10-20',20,20,'unpaid','order') returning id into fs;
 insert into public.payment_allocations(payment_transaction_id,obligation_id,entity_type,entity_id,direction,allocated_amount,allocation_method)
   values(p,f1,'external_lab',lab,'payable',100,'manual');
 insert into public.lab_claim_lines(claim_id,line_no,raw_text,claimed_amount,matched_order_id) values(c,1,'{"patientName":"حالة تجريبية أولى"}',100,o1) returning id into l1;
 insert into public.lab_claim_lines(claim_id,line_no,raw_text,claimed_amount,matched_order_id) values(c,2,'{"patientName":"حالة تجريبية ثانية"}',30,o2) returning id into l2;
 insert into public.lab_claim_decisions(line_id,decision,decided_amount) values(l1,'accept',100),(l2,'accept',30);
 select md5(to_jsonb(t)::text) into paid_hash from public.transactions t where id=p;
 perform set_config('request.jwt.claim.sub',gen_random_uuid()::text,true);
 reject:=false;
 begin perform public.lab_claim_money(c,gen_random_uuid(),'link',p,null,null,null,'Unauthorized payment',null);
 exception when insufficient_privilege then reject:=true; end;
 if not reject then raise exception 'Non-admin payment action accepted'; end if;
 reject:=false;
 begin perform public.lab_month_action(lab,'2026-10-01',gen_random_uuid(),'close','Unauthorized close','{}');
 exception when insufficient_privilege then reject:=true; end;
 if not reject then raise exception 'Non-admin month close accepted'; end if;
 perform set_config('request.jwt.claim.sub',admin::text,true);
 reject:=false;
 begin perform public.lab_claim_money(c,gen_random_uuid(),'link',wrong,null,null,null,'Wrong lab',null);
 exception when others then reject:=true; end;
 if not reject then raise exception 'Cross-lab payment accepted'; end if;
 perform public.lab_claim_money(c,k_link,'link',p,null,null,null,'Approved payment',null);
 perform public.lab_claim_money(c,k_alloc,'allocate',p,l1,null,100,'Initial attribution',null);
 perform public.lab_claim_money(c,k_move,'transfer',p,l2,l1,30,'Explicit same-lab move',null);
 reject:=false;
 begin perform public.lab_claim_money(c,gen_random_uuid(),'allocate',p,l1,null,1,'Over payment',null);
 exception when others then if sqlerrm like '%exceeds this payment%' then reject:=true; else raise; end if; end;
 if not reject then raise exception 'Allocation above payment accepted'; end if;
 if (select allocated_amount from public.financial_obligations where id=f1)<>70
    or (select allocated_amount from public.financial_obligations where id=f2)<>30 then raise exception 'Native allocations wrong after transfer'; end if;
 if (select sum(allocated_amount) from public.payment_allocations where payment_transaction_id=p and status='active')<>100
    or paid_hash<>(select md5(to_jsonb(t)::text) from public.transactions t where id=p) then raise exception 'Paid changed'; end if;
 data:=public.lab_month_statement(lab,'2026-10-01');
 if (data->>'paid')::numeric<>100 or (data->>'remainder')::numeric<>30 then raise exception 'Claim totals wrong: %',data; end if;
 select md5(string_agg(md5(to_jsonb(e)::text),'' order by id)) into start_hash from public.lab_claim_money_events e where claim_id=c;
 for i in 1..15 loop
   perform public.lab_claim_money(c,k_link,'link',p,null,null,null,'Approved payment',null);
   perform public.lab_claim_money(c,k_alloc,'allocate',p,l1,null,100,'Initial attribution',null);
   perform public.lab_claim_money(c,k_move,'transfer',p,l2,l1,30,'Explicit same-lab move',null);
 end loop;
 select md5(string_agg(md5(to_jsonb(e)::text),'' order by id)) into after_hash from public.lab_claim_money_events e where claim_id=c;
 if start_hash<>after_hash then raise exception 'Money replay changed rows'; end if;
 raise notice 'PHASE2 paid 100→100, moved 30, remaining 30, 15 replays fingerprint %',after_hash;
 perform public.lab_claim_money(c,k_reverse,'reverse',null,null,null,null,'Reverse same-lab move',k_move);
 if (select allocated_amount from public.financial_obligations where id=f1)<>100
    or (select allocated_amount from public.financial_obligations where id=f2)<>0 then raise exception 'Native reversal failed'; end if;
 data:=public.lab_month_statement(lab,'2026-11-01');
 if not exists(select 1 from jsonb_array_elements(data->'pending') j where j->>'case_id'='SYN-CLAIMS-LATE')
    or (data->>'opening')::numeric<>30 then raise exception 'Carryover or opening invalid'; end if;
 data:=jsonb_build_object('items',jsonb_build_array(jsonb_build_object('id',fs,'v',20)));
 perform public.lab_month_action(lab,'2026-10-01',k_settle,'settle','Approve old balance',data);
 if (select remaining_amount from public.financial_obligations where id=fs)<>0
    or (select remaining_amount from public.financial_obligations where id=fl)<>25 then raise exception 'Settlement crossed cutoff'; end if;
 perform public.lab_month_action(lab,'2026-10-01',k_close,'close','Approved close','{}');
 if not (public.lab_month_statement(lab,'2026-10-01')->>'locked')::boolean then raise exception 'Close badge missing'; end if;
 reject:=false;
 begin insert into public.lab_claim_decisions(line_id,decision,decided_amount) values(l1,'reject',0);
 exception when others then if sqlerrm like '%month is closed%' then reject:=true; else raise; end if; end;
 if not reject then raise exception 'Closed claim changed'; end if;
 reject:=false;
 begin perform public.lab_claim_money(c,gen_random_uuid(),'allocate',p,l2,null,1,'Closed allocation',null);
 exception when others then if sqlerrm like '%month is closed%' then reject:=true; else raise; end if; end;
 if not reject then raise exception 'Closed payment allocation changed'; end if;
 select md5(string_agg(md5(to_jsonb(e)::text),'' order by id)) into start_hash from public.lab_month_events e where lab_id=lab;
 for i in 1..15 loop
   perform public.lab_month_action(lab,'2026-10-01',k_settle,'settle','Approve old balance',data);
   perform public.lab_month_action(lab,'2026-10-01',k_close,'close','Approved close','{}');
 end loop;
 select md5(string_agg(md5(to_jsonb(e)::text),'' order by id)) into after_hash from public.lab_month_events e where lab_id=lab;
 if start_hash<>after_hash then raise exception 'Month replay changed rows'; end if;
 perform public.lab_month_action(lab,'2026-10-01',k_reopen,'reopen','Approved close reversal',jsonb_build_object('closeId',k_close));
 perform public.lab_month_action(lab,'2026-10-01',k_unsettle,'reverse_settlement','Approved settlement reversal',jsonb_build_object('settlementId',k_settle));
 if (select remaining_amount from public.financial_obligations where id=fs)<>20
    or (public.lab_month_statement(lab,'2026-10-01')->>'locked')::boolean then raise exception 'Month reversal failed'; end if;
 raise notice 'PHASE3 cutoff Oct 22, 25 carried, 20 settled and reversed, 15 replays fingerprint %',after_hash;
end $$;
rollback;
