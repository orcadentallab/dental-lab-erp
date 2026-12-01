begin;

create function public.lab_claim_month_overview(p_period date)
returns table (
    lab_id uuid, lab_name text, claim_id uuid, claim_status text, work_count bigint, locked boolean,
    claimed numeric, accepted numeric, paid numeric, remaining numeric
)
language plpgsql stable security definer set search_path = '' as $$
begin
    if not public.can_manage_lab_claims() then raise exception 'Forbidden' using errcode='42501'; end if;
    if p_period is null or extract(day from p_period)<>1 then raise exception 'A first-of-month date is required'; end if;
    return query
    with dates as (
        select o.supplier_id,coalesce(o.accounting_delivery_date,o.actual_delivery_date,o.delivery_date,o.created_at::date) work_date
        from public.orders o where not coalesce(o.is_deleted,false) and o.supplier_id is not null
    ), work as (
        select supplier_id,count(*) total from dates
        where work_date>=p_period and work_date<(p_period+interval '1 month')::date
        group by supplier_id
    )
    select s.id,s.name,c.id,c.status,coalesce(w.total,0),public.lab_month_locked(s.id,p_period),
        (v.data->>'claimed')::numeric,coalesce((v.data->>'accepted')::numeric,0),
        coalesce((v.data->>'paid')::numeric,0),coalesce((v.data->>'remainder')::numeric,0)
    from public.suppliers s
    left join work w on w.supplier_id=s.id
    left join public.lab_claims c on c.lab_id=s.id and c.period=p_period
    left join lateral (
        select e.kind,e.snapshot from public.lab_month_events e
        where e.lab_id=s.id and e.period=p_period and e.kind in ('close','reopen')
        order by e.occurred_at desc,e.id desc limit 1
    ) last_event on true
    cross join lateral (
        select case when last_event.kind='close' then last_event.snapshot
                    when c.id is not null then public.lab_month_values(s.id,p_period)
                    else '{}'::jsonb end data
    ) v
    where coalesce(s.supplier_type,'external_lab')='external_lab'
      and (coalesce(s.is_active,true) or w.total>0 or c.id is not null)
    order by s.name,s.id;
end;
$$;

revoke all on function public.lab_claim_month_overview(date) from public,anon;
grant execute on function public.lab_claim_month_overview(date) to authenticated;

-- A multi-sheet statement may be imported incrementally. Marking it reviewed
-- requires the complete claim total, while older manually entered claims keep
-- their existing workflow.
create function public.check_imported_claim_total() returns trigger
language plpgsql set search_path = '' as $$
declare total numeric;
begin
    if new.status<>'reviewed' or old.status='reviewed' then return new; end if;
    if not exists(select 1 from public.lab_claim_lines l where l.claim_id=new.id and l.raw_text ? 'importAmounts') then
        return new;
    end if;
    select coalesce(sum(l.claimed_amount),0) into total from public.lab_claim_lines l where l.claim_id=new.id;
    if new.claimed_total is distinct from total then
        raise exception 'مجموع بنود المستندات لا يساوي إجمالي المطالبة';
    end if;
    return new;
end;
$$;
create trigger check_imported_claim_total before update of status on public.lab_claims
    for each row execute function public.check_imported_claim_total();

commit;
