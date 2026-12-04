begin;
set search_path = public, extensions;
select plan(16);

insert into auth.users(id,email) values
 ('9ae00000-0000-4000-8000-000000000001','claim-upload-admin@example.test'),
 ('9ae00000-0000-4000-8000-000000000002','claim-upload-accountant@example.test');
insert into public.users(id,auth_id,username,role,name,is_active) values
 ('9ae00000-0000-4000-8000-000000000001','9ae00000-0000-4000-8000-000000000001','claim_upload_admin','admin','Synthetic admin',true),
 ('9ae00000-0000-4000-8000-000000000002','9ae00000-0000-4000-8000-000000000002','claim_upload_accountant','accountant','Synthetic accountant',true);
insert into public.suppliers(id,name,phone) values
 ('9ae00000-0000-4000-8000-000000000003','Synthetic upload lab','01000000000');

set local role authenticated;
select set_config('request.jwt.claim.sub','9ae00000-0000-4000-8000-000000000001',true);
insert into public.lab_claims(id,lab_id,period,claimed_total) values
 ('9ae00000-0000-4000-8000-000000000004','9ae00000-0000-4000-8000-000000000003','2031-02-01',25);
insert into public.lab_claim_files(id,claim_id,original_name,mime,sha256,storage_path) values
 ('9ae00000-0000-4000-8000-000000000005','9ae00000-0000-4000-8000-000000000004','synthetic.csv','text/csv',
  repeat('e',64),'9ae00000-0000-4000-8000-000000000004/'||repeat('e',64));

create function pg_temp.record_document() returns integer language sql as $$
    select record_lab_claim_draft_document(
        '9ae00000-0000-4000-8000-000000000004','9ae00000-0000-4000-8000-000000000005',
        '[{"amount":1000,"raw":{"patientName":"Synthetic A","service":"Zircon","sourceAmountPiasters":1000}},
          {"amount":null,"raw":{"patientName":"Synthetic B","service":"PMMA"}},
          {"amount":900,"raw":{"patientName":"Synthetic C","voidAtSource":true,"sourceAmountPiasters":900}}]',
        'An unreadable amount needs review');
$$;

select is(pg_temp.record_document(),3,'a mismatch still saves the draft');
select is(pg_temp.record_document(),0,'retrying the same attachment does not duplicate lines');
select is((select sum(claimed_amount) from lab_claim_lines where claim_id='9ae00000-0000-4000-8000-000000000004'),
          10::numeric,'an unknown amount stays null and a crossed-out amount contributes zero');
select is((select draft_import_warning from lab_claim_files where id='9ae00000-0000-4000-8000-000000000005'),
          'An unreadable amount needs review','a document warning survives reload');
select lives_ok($$update lab_claims set status='reviewed' where id='9ae00000-0000-4000-8000-000000000004'$$,
    'a mismatch does not prevent review completion');
update lab_claims set status='in_review' where id='9ae00000-0000-4000-8000-000000000004';

create function pg_temp.correct_line(expected integer) returns uuid language sql as $$
    select save_lab_claim_reading(
        '9ae00000-0000-4000-8000-000000000004',
        (select id from lab_claim_lines where claim_id='9ae00000-0000-4000-8000-000000000004' and line_no=1),
        null, 1500, '{"patientName":"Synthetic A corrected","service":"Zircon","units":3,"teeth":"11,12,13","unitPricePiasters":500}',expected);
$$;

insert into public.lab_claim_decisions(line_id,decision,decided_amount)
select id,'accept',10 from lab_claim_lines where claim_id='9ae00000-0000-4000-8000-000000000004' and line_no=1;
select lives_ok('select pg_temp.correct_line(0)','owner can correct a line');
select is((select raw_text->'originalTranscription'->>'patientName' from lab_claim_lines
           where claim_id='9ae00000-0000-4000-8000-000000000004' and line_no=1),'Synthetic A','original transcription is kept');
select is((select decision from lab_claim_latest_decisions d join lab_claim_lines l on l.id=d.line_id
           where l.claim_id='9ae00000-0000-4000-8000-000000000004' and l.line_no=1),'query','a corrected line needs a new amount decision');
select throws_ok('select pg_temp.correct_line(0)','P0001','البند اتغير، أعد تحميل المطالبة','stale corrections cannot overwrite the reading');
select lives_ok($$select save_lab_claim_reading('9ae00000-0000-4000-8000-000000000004',
    null,'9ae00000-0000-4000-8000-000000000005',1000,
    '{"patientName":"Synthetic Late","service":"Try In","sourceSheet":"2"}',null)$$,'a missed line can be appended');
select is((select count(*) from lab_claim_lines where source_file_id='9ae00000-0000-4000-8000-000000000005'),4::bigint,'three extracted lines plus one missed line recorded on first file');

-- An already-uploaded file whose first attempt yielded zero lines can be extracted later without duplicating lines.
insert into public.lab_claim_files(id,claim_id,original_name,mime,sha256,storage_path) values
 ('9ae00000-0000-4000-8000-000000000006','9ae00000-0000-4000-8000-000000000004','empty-first.pdf','application/pdf',
  repeat('f',64),'9ae00000-0000-4000-8000-000000000004/'||repeat('f',64));
select is(record_lab_claim_draft_document('9ae00000-0000-4000-8000-000000000004','9ae00000-0000-4000-8000-000000000006','[]'::jsonb,'Initial parse failed'),
    0,'empty extraction marks file without inserting lines');
select is(record_lab_claim_draft_document('9ae00000-0000-4000-8000-000000000004','9ae00000-0000-4000-8000-000000000006',
    '[{"amount":500,"raw":{"patientName":"Retry Patient","service":"Guide","sourceAmountPiasters":500}}]'::jsonb,null),
    1,'re-extracting an empty file inserts its lines and clears warning');
select is((select draft_import_warning from lab_claim_files where id='9ae00000-0000-4000-8000-000000000006'),
    null,'re-extraction clears previous warning');
select is(record_lab_claim_draft_document('9ae00000-0000-4000-8000-000000000004','9ae00000-0000-4000-8000-000000000006',
    '[{"amount":500,"raw":{"patientName":"Retry Patient","service":"Guide","sourceAmountPiasters":500}}]'::jsonb,null),
    0,'re-extracting after lines exist remains idempotent');

select set_config('request.jwt.claim.sub','9ae00000-0000-4000-8000-000000000002',true);
select throws_ok('select pg_temp.record_document()','42501','Forbidden','non-admins cannot record a draft document');

select * from finish();
rollback;
