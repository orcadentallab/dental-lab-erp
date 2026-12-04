begin;
create or replace function public.lab_claim_link_has_equal_cost(p_line uuid) returns boolean
language sql stable security definer set search_path='' as $$
    select exists (
        select 1 from public.lab_claim_lines l join public.lab_claims c on c.id=l.claim_id
        join public.orders o on o.id=l.matched_order_id and o.supplier_id=c.lab_id
        where public.can_manage_lab_claims() and l.id=p_line and l.claimed_amount=o.lab_cost
            and not coalesce(o.is_deleted,false) and coalesce(o.issue_state,'none')='none' and not coalesce(o.is_redo,false)
            and coalesce(o.production_status,'') not in ('cancelled','canceled')
            and l.raw_text->>'voidAtSource' is distinct from 'true'
            and not exists(select 1 from public.lab_claim_link_exceptions(c.id) e where e.line_id=l.id
                and e.reason <> 'equal_amount_without_verified_identity')
            and not exists(select 1 from public.lab_claim_lines other where other.matched_order_id=o.id
                and other.id<>l.id and other.raw_text->>'voidAtSource' is distinct from 'true')
    );
$$;

commit;
