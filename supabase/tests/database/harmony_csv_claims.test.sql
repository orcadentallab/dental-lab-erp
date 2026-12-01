begin;
set search_path = public,extensions;
select plan(7);

insert into auth.users(id,email) values
 ('9ad00000-0000-4000-8000-000000000001','csv-import-qa@example.test');
insert into public.users(id,auth_id,username,role,name,is_active) values
 ('9ad00000-0000-4000-8000-000000000001','9ad00000-0000-4000-8000-000000000001','csv_import_qa','admin','Synthetic admin',true);
select set_config('request.jwt.claim.sub','9ad00000-0000-4000-8000-000000000001',true);
insert into public.suppliers(id,name,phone) values
 ('9ad00000-0000-4000-8000-000000000002','Har.mony Lab','01000000000');
insert into public.lab_claims(id,lab_id,period,claimed_total) values
 ('9ad00000-0000-4000-8000-000000000003','9ad00000-0000-4000-8000-000000000002','2031-01-01',12700);
insert into public.lab_claim_files(id,claim_id,original_name,mime,sha256,storage_path) values
 ('9ad00000-0000-4000-8000-000000000004','9ad00000-0000-4000-8000-000000000003','synthetic.csv','text/csv',
  repeat('b',64),'9ad00000-0000-4000-8000-000000000003/'||repeat('b',64));

create function pg_temp.import_sheet(controls jsonb) returns integer language sql as $$
    select public.import_harmony_claim_lines('9ad00000-0000-4000-8000-000000000003','9ad00000-0000-4000-8000-000000000004',
      1270000,'[
       {"amount":10000,"raw":{"sourceSheet":"2","patientName":"Sample A","service":"Zircon","sourceAmountPiasters":10000,"writtenPriceDifference":true}},
       {"amount":1260000,"raw":{"sourceSheet":"3","patientName":"Sample B","service":"Metal","sourceAmountPiasters":1260000}},
       {"amount":0,"raw":{"sourceSheet":"3","voidAtSource":true,"sourceAmountPiasters":80000}}
      ]'::jsonb,controls);
$$;

select throws_ok($$select pg_temp.import_sheet('{"2":20000,"3":1250000}')$$,
    'P0001','مجموع البنود مختلف عن الإجمالي المكتوب لأحد الشيتات','the equal grand total cannot override incorrect sheet totals');
select is((select count(*) from public.lab_claim_lines where claim_id='9ad00000-0000-4000-8000-000000000003'),0::bigint,'invalid CSV inserts no lines');
select is(pg_temp.import_sheet('{"2":10000,"3":1260000}'),3,'valid CSV stores all rows including the crossed row');
select is((select sum(claimed_amount) from public.lab_claim_lines where claim_id='9ad00000-0000-4000-8000-000000000003'
    and raw_text->>'sourceSheet'='3'),12600::numeric,'sheet 3 excludes the crossed-out charge');
select is((select raw_text->>'sourceAmountPiasters' from public.lab_claim_lines where claim_id='9ad00000-0000-4000-8000-000000000003'
    and raw_text->>'voidAtSource'='true'),'80000','crossed-out amount remains available from the source');
select is((select claimed_amount from public.lab_claim_lines where claim_id='9ad00000-0000-4000-8000-000000000003'
    and raw_text->>'writtenPriceDifference'='true'),100::numeric,'written charge is preserved even with a price difference');
select throws_ok($$select pg_temp.import_sheet('{"2":10000,"3":1260000}')$$,
    'P0001','سبق تسجيل بنود هذا المستند','duplicate file does not duplicate rows');

select * from finish();
rollback;
