begin;
set search_path = public, extensions;
select plan(12);

insert into auth.users(id,email) values
 ('9ac00000-0000-4000-8000-000000000001','claims-link-guard@example.test');
insert into public.users(id,auth_id,username,role,name,is_active) values
 ('9ac00000-0000-4000-8000-000000000001','9ac00000-0000-4000-8000-000000000001','claims_link_guard','admin','Synthetic admin',true);
select set_config('request.jwt.claim.sub','9ac00000-0000-4000-8000-000000000001',true);
insert into public.suppliers(id,name,phone) values
 ('9ac00000-0000-4000-8000-000000000002','Synthetic identity guard lab','01000000000');
insert into public.doctors(id,name,phone,address,doctor_code,representative_name)
 values ('9ac00000-0000-4000-8000-000000000003','Synthetic clinic','01000000000','QA address','CLAIM-QA','QA');
insert into public.orders(id,case_id,doctor_id,patient_name,items,total_price,cost,shade,production_status,delivery_date,
    supplier_id,external_sheet_supplier_id,external_sheet_number)
values
 ('9ac00000-0000-4000-8000-000000000004','9400-300501-701','9ac00000-0000-4000-8000-000000000003','Example Alpha','[]',0,0,'A1','not_started','2030-05-01',
  '9ac00000-0000-4000-8000-000000000002','9ac00000-0000-4000-8000-000000000002','701'),
 ('9ac00000-0000-4000-8000-000000000005','9400-300501-702','9ac00000-0000-4000-8000-000000000003','Example Bravo','[]',0,0,'A1','not_started','2030-05-01',
  '9ac00000-0000-4000-8000-000000000002','9ac00000-0000-4000-8000-000000000002','702');
insert into public.lab_claims(id,lab_id,period,claimed_total) values
 ('9ac00000-0000-4000-8000-000000000006','9ac00000-0000-4000-8000-000000000002','2030-05-01',800);
insert into public.lab_claim_lines(id,claim_id,line_no,raw_text,claimed_amount) values
 ('9ac00000-0000-4000-8000-000000000007','9ac00000-0000-4000-8000-000000000006',1,'{"patientName":"Example Alpha","externalReference":"702"}',400),
 ('9ac00000-0000-4000-8000-000000000008','9ac00000-0000-4000-8000-000000000006',2,'{"patientName":"Example Bravo","externalReference":"701"}',400);

-- Simulate an optimistic ranker to assert the final bulk guard cannot be bypassed.
-- Both candidates have the same first name, same price, and different orders.
create or replace function public.compute_lab_claim_suggestions(p_claim uuid) returns jsonb
language sql stable security definer set search_path='' as $$
 select jsonb_build_object('lines',jsonb_agg(jsonb_build_object(
   'lineId',l.id,'confidence','high','eligibleOrderCount',case when current_setting('test.bulk.eligible_override',true)='multiple' then 2 else 1 end,'warnings','[]'::jsonb,
   'candidates',jsonb_build_array(jsonb_build_object('sameLab',true,'amountDifference',0.00,
      'orderId',case when l.line_no=1 then '9ac00000-0000-4000-8000-000000000004'
                     else '9ac00000-0000-4000-8000-000000000005' end)))))
 from public.lab_claim_lines l where l.claim_id=p_claim;
$$;

select is((select sum(claimed_amount) from public.lab_claim_lines where claim_id='9ac00000-0000-4000-8000-000000000006'),
    800::numeric,'swapping the identities preserves the control total');
select is((select count(*) from public.lab_claim_link_exceptions('9ac00000-0000-4000-8000-000000000006')
    where reason='identity_conflict'),2::bigint,'both swapped same-price rows have identity conflicts');
select is(public.accept_lab_claim_high_matches('9ac00000-0000-4000-8000-000000000006'),0,'swapped rows stay manual');

update public.lab_claim_lines set raw_text=jsonb_set(raw_text,'{externalReference}',
    case when line_no=1 then '"701"'::jsonb else '"٠٧٠١"'::jsonb end)
where claim_id='9ac00000-0000-4000-8000-000000000006';
select is((select count(*) from public.lab_claim_link_exceptions('9ac00000-0000-4000-8000-000000000006')
    where reason='duplicate_serial'),2::bigint,'duplicate serial flags both rows despite formatting');
select is(public.accept_lab_claim_high_matches('9ac00000-0000-4000-8000-000000000006'),0,'both duplicate serial rows stay manual');

update public.lab_claim_lines set raw_text=raw_text-'externalReference'
where claim_id='9ac00000-0000-4000-8000-000000000006';
select is((select count(*) from public.lab_claim_link_exceptions('9ac00000-0000-4000-8000-000000000006')
    where reason='equal_amount_without_verified_identity'),2::bigint,'shared amount alone does not identify either case');
select is(public.accept_lab_claim_high_matches('9ac00000-0000-4000-8000-000000000006'),0,'unverified same-price rows stay manual');

update public.lab_claim_lines set raw_text=jsonb_set(raw_text,'{externalReference}',to_jsonb((700+line_no)::text))
where claim_id='9ac00000-0000-4000-8000-000000000006';
select set_config('test.bulk.eligible_override','multiple',true);
select is(public.accept_lab_claim_high_matches('9ac00000-0000-4000-8000-000000000006'),0,'more than one eligible order stays manual even with high confidence');
select is((select count(*) from public.lab_claim_lines where claim_id='9ac00000-0000-4000-8000-000000000006' and matched_order_id is not null),
    0::bigint,'no links written for ambiguous eligible candidates');
select set_config('test.bulk.eligible_override','single',true);
select is(public.accept_lab_claim_high_matches('9ac00000-0000-4000-8000-000000000006'),2,'distinct verified identities can share a price safely');
select is(public.accept_lab_claim_high_matches('9ac00000-0000-4000-8000-000000000006'),0,'bulk retry does not change the two links');
select is((select count(*) from public.lab_claim_decisions d join public.lab_claim_lines l on l.id=d.line_id
    where l.claim_id='9ac00000-0000-4000-8000-000000000006'),0::bigint,'linking records no amount decisions');
select * from finish();
rollback;
