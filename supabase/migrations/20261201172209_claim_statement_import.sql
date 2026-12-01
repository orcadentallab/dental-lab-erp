begin;

alter table public.orders add constraint external_sheet_reference_pair check (
    (external_sheet_number is null and external_sheet_supplier_id is null)
    or (external_sheet_number is not null and external_sheet_number ~ '^[1-9][0-9]*$' and external_sheet_supplier_id is not null)
);
create unique index orders_external_sheet_reference_unique
    on public.orders(external_sheet_supplier_id, external_sheet_number) where external_sheet_number is not null;

create function public.guard_external_sheet_reference() returns trigger
language plpgsql set search_path = '' as $$
begin
    if tg_op = 'UPDATE' then
        if (old.external_sheet_number, old.external_sheet_supplier_id) is distinct from
           (new.external_sheet_number, new.external_sheet_supplier_id) then
            raise exception 'مرجع الشيت ثابت بعد إنشاء الحالة';
        end if;
        return new;
    end if;
    if new.external_sheet_number is not null and (
        new.external_sheet_supplier_id is distinct from new.supplier_id
        or new.external_sheet_number <> split_part(new.case_id, '-', 3)
    ) then
        raise exception 'رقم الشيت والمعمل يجب أن يطابقا بيانات الحالة';
    end if;
    return new;
end;
$$;
create trigger guard_external_sheet_reference
    before insert or update of external_sheet_number, external_sheet_supplier_id on public.orders
    for each row execute function public.guard_external_sheet_reference();

create function public.import_lab_claim_lines(p_claim uuid, p_file uuid, p_total bigint, p_rows jsonb)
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
        or coalesce(btrim(v->'raw'->>'patientName'),'') = '' or coalesce(btrim(v->'raw'->>'service'),'') = ''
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
revoke all on function public.import_lab_claim_lines(uuid,uuid,bigint,jsonb) from public, anon;
grant execute on function public.import_lab_claim_lines(uuid,uuid,bigint,jsonb) to authenticated;

commit;
