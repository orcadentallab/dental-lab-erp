begin;

alter table public.lab_claim_files drop constraint lab_claim_files_mime_check;
alter table public.lab_claim_files add constraint lab_claim_files_mime_check
    check (mime in ('application/pdf','image/jpeg','image/png','text/csv'));
update storage.buckets set allowed_mime_types=array_append(allowed_mime_types,'text/csv')
where id='lab-claim-files' and not ('text/csv'=any(allowed_mime_types));

create or replace function public.import_lab_claim_lines(p_claim uuid, p_file uuid, p_total bigint, p_rows jsonb)
returns integer
language plpgsql security definer set search_path = '' as $$
declare
    claim public.lab_claims;
    next_no integer;
    row_count integer;
    sum_piasters numeric;
begin
    if not public.can_manage_lab_claims() then raise exception 'Forbidden' using errcode='42501'; end if;
    select * into strict claim from public.lab_claims where id=p_claim;
    perform public.require_lab_month_open(claim.lab_id, claim.period);
    select * into strict claim from public.lab_claims where id=p_claim for update;
    if claim.status='reviewed' then raise exception 'المطالبة تمت مراجعتها'; end if;
    if not exists(select 1 from public.lab_claim_files where id=p_file and claim_id=p_claim) then
        raise exception 'المستند غير مرتبط بالمطالبة';
    end if;
    if exists(select 1 from public.lab_claim_lines where claim_id=p_claim and source_file_id=p_file) then
        raise exception 'سبق تسجيل بنود هذا المستند';
    end if;
    if p_total is null or p_total < 0 or jsonb_typeof(p_rows) is distinct from 'array'
       or jsonb_array_length(p_rows) not between 1 and 1000 then raise exception 'بيانات المستند غير صالحة'; end if;
    if exists(select 1 from jsonb_array_elements(p_rows) v where
        jsonb_typeof(v->'amount') is distinct from 'number' or (v->>'amount') !~ '^[0-9]{1,12}$'
        or jsonb_typeof(v->'raw') is distinct from 'object'
        or (v->'raw'->>'voidAtSource' is distinct from 'true' and
            (coalesce(btrim(v->'raw'->>'patientName'),'') = '' or coalesce(btrim(v->'raw'->>'service'),'') = ''))
        or (v->'raw'->>'voidAtSource' = 'true' and v->>'amount' <> '0')
    ) then raise exception 'راجع القيم المفقودة في البنود'; end if;
    select count(*),sum((v->>'amount')::numeric) into row_count,sum_piasters from jsonb_array_elements(p_rows) v;
    if sum_piasters <> p_total then raise exception 'إجمالي المستند لا يساوي مجموع البنود'; end if;
    select coalesce(max(line_no),0),coalesce(sum(claimed_amount),0)*100
      into next_no,sum_piasters from public.lab_claim_lines where claim_id=p_claim;
    if claim.claimed_total is not null and sum_piasters+p_total > claim.claimed_total*100 then
        raise exception 'مجموع المستندات أكبر من إجمالي المطالبة';
    end if;
    insert into public.lab_claim_lines(claim_id,line_no,raw_text,claimed_amount,source_file_id,match_status)
      select p_claim,next_no+ord,v->'raw',(v->>'amount')::numeric/100,p_file,
             case when (v->>'amount')::numeric=0 then 'zero_charge' else 'no_candidate' end
      from jsonb_array_elements(p_rows) with ordinality as t(v,ord);
    return row_count;
end;
$$;

create function public.import_harmony_claim_lines(p_claim uuid,p_file uuid,p_total bigint,p_rows jsonb,p_sheet_totals jsonb)
returns integer language plpgsql security definer set search_path='' as $$
declare validated jsonb;
begin
    if not public.can_manage_lab_claims() then raise exception 'Forbidden' using errcode='42501'; end if;
    if not exists(select 1 from public.lab_claim_files f join public.lab_claims c on c.id=f.claim_id
        join public.suppliers s on s.id=c.lab_id where f.id=p_file and c.id=p_claim and f.mime='text/csv'
        and regexp_replace(lower(s.name),'[^a-z]','','g') in ('harmony','harmonylab')) then
        raise exception 'ملف CSV يجب أن يرتبط بمطالبة Harmony';
    end if;
    if jsonb_typeof(p_rows) is distinct from 'array' or jsonb_typeof(p_sheet_totals) is distinct from 'object' then
        raise exception 'بيانات الشيت غير صالحة';
    end if;
    if exists (select 1 from jsonb_array_elements(p_rows) as r
        where coalesce(r->'raw'->>'sourceSheet','') !~ '^[1-9][0-9]{0,2}$'
           or coalesce(r->>'amount','') !~ '^[0-9]{1,12}$'
           or nullif(r->'raw'->>'externalReference','') is not null
           or (r->'raw'->>'voidAtSource' is distinct from 'true' and
               (jsonb_typeof(r->'raw'->'sourceAmountPiasters') is distinct from 'number'
                or r->'raw'->>'sourceAmountPiasters' is distinct from r->>'amount')))
       or exists (select 1 from jsonb_each(p_sheet_totals) as t(sheet,value)
           where jsonb_typeof(value)<>'number' or value::text !~ '^[0-9]{1,12}$') then
        raise exception 'راجع أرقام الشيتات والمبالغ';
    end if;
    if exists (
        with read_total as (
            select r->'raw'->>'sourceSheet' sheet, sum((r->>'amount')::numeric) total
            from jsonb_array_elements(p_rows) as r group by 1
        )
        select 1 from read_total x full join jsonb_each_text(p_sheet_totals) as s(sheet,total) using(sheet)
        where x.total is distinct from s.total::numeric
    ) then
        raise exception 'مجموع البنود مختلف عن الإجمالي المكتوب لأحد الشيتات';
    end if;
    select jsonb_agg(jsonb_set(r,'{raw,writtenSheetTotalPiasters}',p_sheet_totals->(r->'raw'->>'sourceSheet')) order by ord)
        into validated from jsonb_array_elements(p_rows) with ordinality as t(r,ord);
    return public.import_lab_claim_lines(p_claim,p_file,p_total,validated);
end;
$$;

revoke all on function public.import_harmony_claim_lines(uuid,uuid,bigint,jsonb,jsonb) from public,anon;
grant execute on function public.import_harmony_claim_lines(uuid,uuid,bigint,jsonb,jsonb) to authenticated;

commit;
