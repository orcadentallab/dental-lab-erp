begin;

create function public.accept_lab_claim_high_matches(p_claim uuid)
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
      and not exists(select 1 from public.lab_claim_decisions d where d.line_id=l.id)
      and not exists(select 1 from public.lab_claim_lines other where other.matched_order_id=e.order_id);
    get diagnostics affected = row_count;
    return affected;
end;
$$;

revoke all on function public.accept_lab_claim_high_matches(uuid) from public,anon;
grant execute on function public.accept_lab_claim_high_matches(uuid) to authenticated;

commit;
