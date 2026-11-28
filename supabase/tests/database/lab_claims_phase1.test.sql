begin;
set search_path = public, extensions;
select no_plan();

insert into auth.users(id,email) values
 ('9ab00000-0000-4000-8000-000000000001','claims-admin@example.test'),
 ('9ab00000-0000-4000-8000-000000000002','claims-accountant@example.test'),
 ('9ab00000-0000-4000-8000-000000000003','claims-doctor@example.test');
insert into public.users(id,auth_id,username,role,name,is_active) values
 ('9ab00000-0000-4000-8000-000000000001','9ab00000-0000-4000-8000-000000000001','claims_admin','admin','Synthetic admin',true),
 ('9ab00000-0000-4000-8000-000000000002','9ab00000-0000-4000-8000-000000000002','claims_accountant','accountant','Synthetic accountant',true),
 ('9ab00000-0000-4000-8000-000000000003','9ab00000-0000-4000-8000-000000000003','claims_doctor','doctor','Synthetic doctor',true);
insert into public.suppliers(id,name,phone) values
 ('9ab00000-0000-4000-8000-000000000004','Synthetic claims lab','01000000000');

set local role authenticated;
select set_config('request.jwt.claim.sub','9ab00000-0000-4000-8000-000000000001',true);
select ok(public.can_manage_lab_claims(),'admin can manage claims');

insert into public.lab_claims(id,lab_id,period)
values ('9ab00000-0000-4000-8000-000000000005','9ab00000-0000-4000-8000-000000000004','2026-10-01');
insert into storage.objects(bucket_id,name)
values ('lab-claim-files','9ab00000-0000-4000-8000-000000000005/'||repeat('a',64));
insert into public.lab_claim_files(id,claim_id,original_name,mime,sha256,storage_path)
values ('9ab00000-0000-4000-8000-000000000006','9ab00000-0000-4000-8000-000000000005','synthetic.pdf',
 'application/pdf',repeat('a',64),'9ab00000-0000-4000-8000-000000000005/'||repeat('a',64));
insert into public.lab_claim_lines(id,claim_id,line_no,raw_text,claimed_amount,source_file_id)
values ('9ab00000-0000-4000-8000-000000000007','9ab00000-0000-4000-8000-000000000005',1,'{}',100,'9ab00000-0000-4000-8000-000000000006');
insert into public.lab_claim_decisions(line_id,decision,decided_amount,decided_at) values
 ('9ab00000-0000-4000-8000-000000000007','accept',100,'2026-10-01T00:00:00Z'),
 ('9ab00000-0000-4000-8000-000000000007','reject',0,'2026-10-02T00:00:00Z');
select is((select decision from lab_claim_latest_decisions where line_id='9ab00000-0000-4000-8000-000000000007'),'reject','latest decision wins');
select is((select count(*) from lab_claim_audit where entity_id in (
 '9ab00000-0000-4000-8000-000000000005','9ab00000-0000-4000-8000-000000000006','9ab00000-0000-4000-8000-000000000007')),3::bigint,'audit records claim, file and line');

-- The importer uses these same conflict targets and a fixed legacy decision timestamp.
insert into public.lab_claims(lab_id,period) values ('9ab00000-0000-4000-8000-000000000004','2026-10-01') on conflict (lab_id,period) do nothing;
insert into public.lab_claim_files(claim_id,original_name,mime,sha256,storage_path)
values ('9ab00000-0000-4000-8000-000000000005','synthetic.pdf','application/pdf',repeat('a',64),'9ab00000-0000-4000-8000-000000000005/'||repeat('a',64))
on conflict (claim_id,sha256) do nothing;
insert into public.lab_claim_lines(claim_id,line_no,raw_text) values ('9ab00000-0000-4000-8000-000000000005',1,'{}') on conflict (claim_id,line_no) do nothing;
insert into public.lab_claim_decisions(line_id,decision,decided_at)
values ('9ab00000-0000-4000-8000-000000000007','query','2026-10-01T00:00:00Z') on conflict(line_id,decided_at) do nothing;
select results_eq(
 $$select (select count(*) from lab_claims where lab_id='9ab00000-0000-4000-8000-000000000004'),
   (select count(*) from lab_claim_files where claim_id='9ab00000-0000-4000-8000-000000000005'),
   (select count(*) from lab_claim_lines where claim_id='9ab00000-0000-4000-8000-000000000005'),
   (select count(*) from lab_claim_decisions where line_id='9ab00000-0000-4000-8000-000000000007')$$,
 'values (1::bigint,1::bigint,1::bigint,2::bigint)', 'retry leaves imported counts unchanged');
select throws_ok('update lab_claim_decisions set reason=''rewrite''','42501',null,'admin can only append decisions');
select throws_ok('delete from lab_claim_decisions','42501',null,'admin cannot delete decisions');
select throws_ok('update lab_claim_audit set action=''rewrite''','42501',null,'admin cannot mutate audit');
select throws_ok('delete from lab_claim_audit','42501',null,'admin cannot delete audit');
select throws_ok('insert into lab_claim_audit(action,entity,entity_id) values (''fake'',''fake'',gen_random_uuid())','42501',null,'admin cannot forge audit');
select throws_ok($$select save_lab_claim_decision('9ab00000-0000-4000-8000-000000000007',null,'query',null,'','{}',null)$$,
 'P0001','This line changed. Reload it before saving.','stale decisions are rejected');

select set_config('request.jwt.claim.sub','9ab00000-0000-4000-8000-000000000002',true);
select results_eq($$select (select count(*) from lab_claims),(select count(*) from lab_claim_files),
 (select count(*) from lab_claim_lines),(select count(*) from lab_claim_decisions),(select count(*) from lab_claim_audit),
 (select count(*) from storage.objects where bucket_id='lab-claim-files')$$,
 'values (0::bigint,0::bigint,0::bigint,0::bigint,0::bigint,0::bigint)','accountant cannot read tables or bucket');
select throws_ok($$insert into lab_claims(lab_id,period) values('9ab00000-0000-4000-8000-000000000004','2026-11-01')$$,'42501',null,'non-admin claim write denied');
select throws_ok($$insert into lab_claim_files(claim_id,original_name,mime,sha256,storage_path) values('9ab00000-0000-4000-8000-000000000005','x','application/pdf',repeat('b',64),'9ab00000-0000-4000-8000-000000000005/'||repeat('b',64))$$,'42501',null,'non-admin file write denied');
select throws_ok($$insert into lab_claim_lines(claim_id,line_no,raw_text) values('9ab00000-0000-4000-8000-000000000005',2,'{}')$$,'42501',null,'non-admin line write denied');
select throws_ok($$insert into lab_claim_decisions(line_id,decision) values('9ab00000-0000-4000-8000-000000000007','query')$$,'42501',null,'non-admin decision write denied');
select throws_ok($$insert into storage.objects(bucket_id,name) values('lab-claim-files','9ab00000-0000-4000-8000-000000000005/'||repeat('b',64))$$,'42501',null,'non-admin upload denied');
select set_config('request.jwt.claim.sub','9ab00000-0000-4000-8000-000000000003',true);
select is((select count(*) from lab_claim_latest_decisions),0::bigint,'doctor has no access through latest view');
select is((select count(*) from storage.objects where bucket_id='lab-claim-files'),0::bigint,'doctor cannot see originals');
reset role;
set local role anon;
select throws_ok('select * from lab_claims','42501',null,'anonymous access denied');
select is((select count(*) from storage.objects where bucket_id='lab-claim-files'),0::bigint,'anonymous cannot see private files');
reset role;
select is((select public from storage.buckets where id='lab-claim-files'),false,'bucket is private');
select * from finish();
rollback;
