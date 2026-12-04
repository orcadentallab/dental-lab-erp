begin;

create function public.lab_claim_included_harmony_try_in(p_line public.lab_claim_lines) returns boolean
language sql stable set search_path='' as $$
    select coalesce(
        p_line.claimed_amount=0
        and p_line.raw_text->>'voidAtSource' is distinct from 'true'
        and p_line.raw_text->>'writtenPriceDifference' is distinct from 'true'
        and btrim(p_line.raw_text->>'service') ~* '^(pmma|try[[:space:]-]*in|ترا[ىي] *[إأا]ن|بروف[هة])$'
        and exists (
            select 1 from public.lab_claims c join public.suppliers s on s.id=c.lab_id
            where c.id=p_line.claim_id and regexp_replace(lower(s.name),'[^a-z]','','g') in ('harmony','harmonylab')
        )
        and not exists (
            select 1 from public.lab_claim_latest_decisions d where d.line_id=p_line.id and d.decided_amount>0
        ),false);
$$;

revoke all on function public.lab_claim_included_harmony_try_in(public.lab_claim_lines) from public,anon,authenticated;

do $$
declare
    target regprocedure;
    definition text;
    anchor text := $anchor$and not (l.raw_text->>'includedTryIn' is not distinct from 'true' and coalesce(l.claimed_amount,0)=0)$anchor$;
begin
    foreach target in array array['public.compute_lab_claim_suggestions(uuid)'::regprocedure,
        'public.lab_claim_reconciliation_alerts(date)'::regprocedure] loop
        definition:=pg_get_functiondef(target);
        if length(definition)-length(replace(definition,anchor,''))<>length(anchor) then
            raise exception 'Unexpected included try-in filter in %',target;
        end if;
        execute replace(definition,anchor,anchor||' and not public.lab_claim_included_harmony_try_in(l)');
    end loop;
    target:='public.preview_lab_claim_exact_matches(uuid,uuid)'::regprocedure;
    definition:=pg_get_functiondef(target);
    anchor:='and public.lab_claim_is_free_modify(l)';
    if strpos(definition,anchor)=0 then raise exception 'Unexpected free-line batch filter'; end if;
    execute replace(definition,anchor,anchor||' and not public.lab_claim_included_harmony_try_in(l)');
end $$;

commit;
