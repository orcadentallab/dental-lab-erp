begin;

-- A discrepancy is a review warning, including when the review is marked complete.
drop trigger check_imported_claim_total on public.lab_claims;
drop function public.check_imported_claim_total();

alter table public.lab_claim_files
    add column draft_imported_at timestamptz,
    add column draft_import_warning text;
alter table public.lab_claim_lines add column reading_revision integer not null default 0;

create trigger audit_lab_claim_file_draft_import
    after update of draft_imported_at, draft_import_warning on public.lab_claim_files
    for each row execute function public.audit_lab_claim_change();

create function public.record_lab_claim_draft_document(
    p_claim uuid,p_file uuid,p_rows jsonb,p_warning text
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
    if f.draft_imported_at is not null or exists (
        select 1 from public.lab_claim_lines where claim_id=c.id and source_file_id=f.id
    ) then return 0; end if;

    if jsonb_typeof(p_rows) is distinct from 'array' or jsonb_array_length(p_rows)>1000 then
        raise exception 'بيانات المستند غير صالحة';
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

create function public.save_lab_claim_reading(
    p_claim uuid,p_line uuid,p_file uuid,p_amount bigint,p_reading jsonb,p_expected_revision integer
) returns uuid
language plpgsql security definer set search_path='' as $$
declare
    c public.lab_claims;
    l public.lab_claim_lines;
    next_no integer;
    saved_id uuid;
    reading jsonb;
    amount numeric;
    editable_keys text[] := array['patientName','service','date','units','teeth','externalReference','sourceSheet','sourceWarning','unitPricePiasters','voidAtSource','includedTryIn'];
begin
    if not public.can_manage_lab_claims() then raise exception 'Forbidden' using errcode='42501'; end if;
    if p_amount not between 0 and 999999999999 or jsonb_typeof(p_reading) is distinct from 'object'
       or p_reading-editable_keys <> '{}'::jsonb
       or (p_line is null and (coalesce(btrim(p_reading->>'patientName'),'')=''
           or coalesce(btrim(p_reading->>'service'),'')=''))
       or (p_reading->>'units' is not null and p_reading->>'units' !~ '^[1-9][0-9]{0,8}$')
       or (p_reading->>'unitPricePiasters' is not null and p_reading->>'unitPricePiasters' !~ '^[0-9]{1,12}$')
    then raise exception 'راجع بيانات البند والمبالغ'; end if;

    select * into strict c from public.lab_claims where id=p_claim;
    perform public.require_lab_month_open(c.lab_id,c.period);
    select * into strict c from public.lab_claims where id=p_claim for update;
    if c.status='reviewed' then raise exception 'أعد فتح المراجعة قبل تعديل البنود'; end if;
    reading:=jsonb_strip_nulls(p_reading);
    amount:=case when reading->>'voidAtSource'='true' then 0 else p_amount::numeric/100 end;
    reading:=reading || jsonb_build_object(
        'sourceAmountPiasters',p_amount,
        'writtenPriceDifference',coalesce((reading->>'units')::numeric*(reading->>'unitPricePiasters')::numeric<>p_amount,false)
            and reading->>'voidAtSource' is distinct from 'true'
    );

    if p_line is null then
        select coalesce(max(line_no),0)+1 into next_no from public.lab_claim_lines where claim_id=c.id;
        insert into public.lab_claim_lines(claim_id,line_no,raw_text,claimed_amount,source_file_id,match_status)
        values(c.id,next_no,reading||jsonb_build_object('lateLine',true),amount,p_file,'review_required')
        returning id into saved_id;
        return saved_id;
    end if;

    select * into strict l from public.lab_claim_lines where id=p_line and claim_id=c.id for update;
    if l.reading_revision is distinct from p_expected_revision then raise exception 'البند اتغير، أعد تحميل المطالبة'; end if;
    if l.matched_order_id is not null and reading->>'voidAtSource'='true' then
        raise exception 'ألغِ ربط الحالة قبل تحديد البند كمشطوب';
    end if;
    if exists(select 1 from public.lab_claim_apply_events e where e.line_id=l.id and e.kind<>'reverse'
        and not exists(select 1 from public.lab_claim_apply_events r where r.reversal_of=e.id))
    then raise exception 'اعكس القرار المنفذ قبل تعديل قراءة البند'; end if;

    reading:=(l.raw_text-editable_keys-'candidates') || reading;
    if not (reading ? 'originalTranscription') then
        reading:=reading || jsonb_build_object('originalTranscription',
            ((l.raw_text-'candidates') || jsonb_build_object('claimedAmount',l.claimed_amount)));
    end if;
    update public.lab_claim_lines set raw_text=reading, claimed_amount=amount,
        suggested_order_id=null, match_status='review_required', reading_revision=reading_revision+1
    where id=l.id;
    insert into public.lab_claim_decisions(line_id,decision,reason)
    select l.id,'query','تم تعديل قراءة البند؛ راجع المبلغ المقبول مرة أخرى'
    where exists(select 1 from public.lab_claim_latest_decisions d where d.line_id=l.id and d.decision<>'query');
    return l.id;
end;
$$;

create function public.set_lab_claim_draft_match(p_claim uuid,p_line uuid,p_expected_order uuid,p_order uuid)
returns void language plpgsql security definer set search_path='' as $$
declare c public.lab_claims; l public.lab_claim_lines;
begin
    if not public.can_manage_lab_claims() then raise exception 'Forbidden' using errcode='42501'; end if;
    select * into strict c from public.lab_claims where id=p_claim;
    perform public.require_lab_month_open(c.lab_id,c.period);
    select * into strict c from public.lab_claims where id=p_claim for update;
    if c.status='reviewed' then raise exception 'أعد فتح المراجعة قبل تعديل الربط'; end if;
    select * into strict l from public.lab_claim_lines where id=p_line and claim_id=c.id for update;
    if l.matched_order_id is distinct from p_expected_order then raise exception 'الربط اتغير، أعد تحميل المطالبة'; end if;
    if l.matched_order_id is not distinct from p_order then return; end if;
    if p_order is not null and l.raw_text->>'voidAtSource'='true' then raise exception 'البند مشطوب من المستند'; end if;
    if p_order is not null and not exists(select 1 from public.orders where id=p_order and not coalesce(is_deleted,false))
        then raise exception 'الأوردر غير متاح'; end if;
    update public.lab_claim_lines set matched_order_id=p_order,match_status='review_required' where id=l.id;
    insert into public.lab_claim_decisions(line_id,decision,reason)
    select l.id,'query','تم تغيير الربط؛ راجع المبلغ المقبول مرة أخرى'
    where exists(select 1 from public.lab_claim_latest_decisions d where d.line_id=l.id and d.decision<>'query');
end;
$$;

revoke all on function public.record_lab_claim_draft_document(uuid,uuid,jsonb,text),
    public.save_lab_claim_reading(uuid,uuid,uuid,bigint,jsonb,integer),
    public.set_lab_claim_draft_match(uuid,uuid,uuid,uuid) from public,anon;
grant execute on function public.record_lab_claim_draft_document(uuid,uuid,jsonb,text),
    public.save_lab_claim_reading(uuid,uuid,uuid,bigint,jsonb,integer),
    public.set_lab_claim_draft_match(uuid,uuid,uuid,uuid) to authenticated;

commit;
