begin;
set local lock_timeout = '5s';

create or replace function public.lab_claim_month_overview(p_period date)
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
        select o.supplier_id,coalesce(o.accounting_delivery_date, o.actual_delivery_date) work_date
        from public.orders o where not coalesce(o.is_deleted,false) and o.supplier_id is not null
    ), work as (
        select supplier_id,count(*) total from dates
        where work_date>=p_period and work_date<(p_period+interval '1 month')::date
        group by supplier_id
    ), period_payments as (
        select t.entity_id as supplier_id, sum(t.amount) as total
        from public.transactions t
        where t.entity_type = 'supplier'
          and t.type = 'expense'
          and t.category = 'supplier_payment'
          and t.amount > 0
          and (t.status in ('approved', 'settled') or (t.status is null and t.is_approved))
          and t.date >= p_period
          and t.date < p_period + interval '1 month'
        group by t.entity_id
    )
    select s.id,s.name,c.id,c.status,coalesce(w.total,0),month_state.locked,
        (v.data->>'claimed')::numeric,
        coalesce((v.data->>'accepted')::numeric, cases.order_total, 0),
        case when month_state.has_claim then coalesce((v.data->>'paid')::numeric, 0)
             when last_event.kind = 'close' then coalesce(cases.allocated_total, 0)
             -- Preserve payment-only activity for open labs in the list.
             when not month_state.locked then coalesce(p.total, 0)
             else 0 end,
        coalesce((v.data->>'remainder')::numeric, cases.remaining_total, 0)
    from public.suppliers s
    left join work w on w.supplier_id=s.id
    left join period_payments p on p.supplier_id=s.id
    left join public.lab_claims c on c.lab_id=s.id and c.period=p_period
    left join lateral (
        select e.kind,e.snapshot from public.lab_month_events e
        where e.lab_id=s.id and e.period=p_period and e.kind in ('close','reopen')
        order by e.occurred_at desc,e.id desc limit 1
    ) last_event on true
    cross join lateral (
        select claim_apply_private.case_claim_in_use(c.id) as has_claim,
               public.lab_month_locked(s.id,p_period) as locked
    ) month_state
    cross join lateral (
        select case when not month_state.has_claim then null
                    when last_event.kind='close' then last_event.snapshot
                    else public.lab_month_values(s.id,p_period) end data
    ) v
    left join lateral (
        -- Match the totals in the reviewed case list. Cash may have been recorded in another month.
        select sum(o.lab_cost) filter (where o.chargeable) as order_total,
               sum(o.paid) as allocated_total,
               sum(o.remaining) filter (where o.chargeable) as remaining_total
        from claim_apply_private.lab_case_orders o
        where not month_state.has_claim and last_event.kind='close'
          and o.lab_id=s.id and o.work_date>=p_period and o.work_date<p_period+interval '1 month'
    ) cases on true
    where coalesce(s.supplier_type,'external_lab')='external_lab'
      and (coalesce(s.is_active,true) or w.total>0 or c.id is not null or last_event.kind='close')
    order by s.name,s.id;
end;
$$;

commit;
