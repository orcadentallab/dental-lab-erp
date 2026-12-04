begin;

-- Allow retrying draft extraction on an uploaded file that currently has zero lines,
-- while keeping full idempotency once lines exist (or on repeated empty payloads).
create or replace function public.record_lab_claim_draft_document(
    p_claim uuid, p_file uuid, p_rows jsonb, p_warning text
) returns integer
language plpgsql security definer set search_path='' as $$
declare
    c public.lab_claims;
    f public.lab_claim_files;
    next_no integer;
    saved_count integer;
begin
    if not public.can_manage_lab_claims() then raise exception 'Forbidden' using errcode='42501'; end if;
    select * into strict c from public.lab_claims where id=p_claim;
    perform public.require_lab_month_open(c.lab_id,c.period);
    select * into strict c from public.lab_claims where id=p_claim for update;
    if c.status='reviewed' then raise exception 'أعد فتح المراجعة قبل إضافة مستند'; end if;
    select * into strict f from public.lab_claim_files where id=p_file and claim_id=c.id for update;

    if jsonb_typeof(p_rows) is distinct from 'array' or jsonb_array_length(p_rows)>1000 then
        raise exception 'بيانات المستند غير صالحة';
    end if;

    if exists (
        select 1 from public.lab_claim_lines where claim_id=c.id and source_file_id=f.id
    ) or (f.draft_imported_at is not null and jsonb_array_length(p_rows)=0) then
        return 0;
    end if;

    if exists(
        select 1 from jsonb_array_elements(p_rows) as t(row)
        where jsonb_typeof(row->'raw') is distinct from 'object'
           or not (row ? 'amount')
           or (jsonb_typeof(row->'amount')<>'null' and
               (jsonb_typeof(row->'amount')<>'number' or row->>'amount' !~ '^[0-9]{1,12}$'))
    ) then raise exception 'بيانات أحد البنود غير صالحة'; end if;

    select coalesce(max(line_no),0) into next_no from public.lab_claim_lines where claim_id=c.id;
    insert into public.lab_claim_lines(claim_id,line_no,raw_text,claimed_amount,source_file_id,match_status)
    select c.id,next_no+ord,row->'raw',
           case when row->'raw'->>'voidAtSource'='true' then 0 else (row->>'amount')::numeric/100 end,
           f.id,'review_required'
    from jsonb_array_elements(p_rows) with ordinality as t(row,ord) order by ord;
    get diagnostics saved_count = row_count;
    update public.lab_claim_files set draft_imported_at=clock_timestamp(),
        draft_import_warning=nullif(left(btrim(p_warning),500),'') where id=f.id;
    return saved_count;
end;
$$;

revoke all on function public.record_lab_claim_draft_document(uuid,uuid,jsonb,text) from public, anon;
grant execute on function public.record_lab_claim_draft_document(uuid,uuid,jsonb,text) to authenticated;

commit;
