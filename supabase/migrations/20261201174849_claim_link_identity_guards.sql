begin;

create function public.lab_claim_link_exceptions(p_claim uuid)
returns table(line_id uuid, reason text)
language sql stable security definer set search_path='' as $$
with rows as (
    select l.id, c.lab_id, l.claimed_amount,
        nullif(ltrim(translate(btrim(l.raw_text->>'externalReference'),'٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹','01234567890123456789'),'0'),'') serial,
        public.claim_match_key(l.raw_text->>'patientName') patient,
        nullif(btrim(l.raw_text->>'orderCode'),'') code
    from public.lab_claim_lines l join public.lab_claims c on c.id=l.claim_id
    where c.id=p_claim and public.can_manage_lab_claims()
      and l.raw_text->>'voidAtSource' is distinct from 'true'
), evidence as (
    select r.*,o.id verified_order,
        public.claim_match_key(o.patient_name) verified_patient
    from rows r left join public.orders o on o.supplier_id=r.lab_id
       and not coalesce(o.is_deleted,false)
       and ((r.serial is not null and o.external_sheet_supplier_id=r.lab_id and o.external_sheet_number=r.serial)
           or (r.serial is null and o.case_id=r.code))
)
select r.id,'duplicate_serial' from rows r
where r.serial is not null and exists(select 1 from rows x where x.id<>r.id and x.serial=r.serial)
union
select e.id,'identity_conflict' from evidence e
where e.verified_order is not null and e.verified_patient<>e.patient
union
select e.id,'equal_amount_without_verified_identity' from evidence e
where e.claimed_amount>0 and (e.verified_order is null or e.patient='' or e.verified_patient<>e.patient)
  and exists(select 1 from rows x where x.id<>e.id and x.claimed_amount=e.claimed_amount);
$$;

revoke all on function public.lab_claim_link_exceptions(uuid) from public,anon;
grant execute on function public.lab_claim_link_exceptions(uuid) to authenticated;


create or replace function public.accept_lab_claim_high_matches(p_claim uuid)
returns integer
language plpgsql security definer set search_path = '' as $$
declare
    claim public.lab_claims;
    affected integer;
begin
    if not public.can_manage_lab_claims() then raise exception 'Forbidden' using errcode='42501'; end if;
    select * into strict claim from public.lab_claims where id=p_claim;
    perform public.require_lab_month_open(claim.lab_id,claim.period);
    select * into strict claim from public.lab_claims where id=p_claim for update;
    if claim.status='reviewed' then raise exception 'المطالبة تمت مراجعتها'; end if;

    with eligible as (
        select (v->>'lineId')::uuid line_id,(v->'candidates'->0->>'orderId')::uuid order_id
        from jsonb_array_elements(public.compute_lab_claim_suggestions(p_claim)->'lines') v
        where v->>'confidence'='high' and v->'warnings'='[]'::jsonb
          and v->'candidates'->0->>'sameLab'='true'
          and (v->'candidates'->0->>'amountDifference')::numeric=0
    ), unique_orders as (
        select e.*,count(*) over(partition by e.order_id) as competing
        from eligible e
    )
    update public.lab_claim_lines l
    set matched_order_id=e.order_id
    from unique_orders e
    where e.line_id=l.id and l.claim_id=p_claim and l.matched_order_id is null and e.competing=1
      and not exists(select 1 from public.lab_claim_link_exceptions(p_claim) x where x.line_id=l.id)
      and not exists(select 1 from public.lab_claim_decisions d where d.line_id=l.id)
      and not exists(select 1 from public.lab_claim_lines other where other.matched_order_id=e.order_id);
    get diagnostics affected = row_count;
    return affected;
end;
$$;

revoke all on function public.accept_lab_claim_high_matches(uuid) from public,anon;
grant execute on function public.accept_lab_claim_high_matches(uuid) to authenticated;

commit;
