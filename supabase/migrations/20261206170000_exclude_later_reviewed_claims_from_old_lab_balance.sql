begin;
set local lock_timeout = '5s';

create or replace function public.lab_month_unmatched(p_lab uuid, p_period date)
returns table(
    obligation_id uuid,
    case_id text,
    patient_name text,
    order_id uuid,
    accounting_date date,
    remaining numeric,
    bucket text,
    trigger_type text
)
language sql stable security definer set search_path='' as $$
    with bounds as (
        select coalesce((select opening_date from public.lab_month_cutoffs where lab_id=p_lab), date '2026-10-31') as opening_date
    )
    select
        f.id,
        coalesce(o.case_id, 'تسوية'),
        coalesce(o.patient_name, adj.reason, f.notes, 'قيد تسوية'),
        f.order_id,
        dates.work_date,
        f.remaining_amount,
        case when dates.work_date > b.opening_date then 'pending_next' else 'settlement' end,
        f.trigger_type
    from public.financial_obligations f
    left join public.orders o on o.id = f.order_id
    left join public.adjustments adj on adj.id = f.adjustment_id
    cross join lateral (
        select case when f.order_id is null then f.trigger_date
                    else coalesce(o.accounting_delivery_date, o.actual_delivery_date) end as work_date
    ) dates
    cross join bounds b
    where public.can_manage_lab_claims()
      and f.entity_type = 'external_lab'
      and f.direction = 'payable'
      and f.entity_id = p_lab
      and f.status in ('unpaid','partially_paid')
      and f.remaining_amount > 0
      and dates.work_date is not null
      and (
          f.order_id is null
          or (
              coalesce(public.lab_order_effective_cost(o.id), 0) > 0
              and not exists (
                  select 1
                  from public.lab_claim_lines l
                  join public.lab_claims c on c.id = l.claim_id
                  where c.lab_id = p_lab
                    and c.period <= p_period
                    and l.raw_text->>'voidAtSource' is distinct from 'true'
                    and (l.matched_order_id = o.id or (l.match_status = 'matched' and l.suggested_order_id = o.id))
              )
              -- A confirmed payable on a later reviewed claim belongs to that
              -- claim, even if its delivery date is before the opening cutoff.
              and not exists (
                  select 1
                  from public.lab_claim_lines l
                  join public.lab_claims c on c.id = l.claim_id
                  left join public.lab_claim_latest_decisions d on d.line_id = l.id
                  where c.lab_id = p_lab
                    and c.period > p_period
                    and c.status = 'reviewed'
                    and l.matched_order_id = o.id
                    and l.raw_text->>'voidAtSource' is distinct from 'true'
                    and (o.production_status = 'final_delivered' or public.lab_month_locked(c.lab_id, c.period))
                    and case
                        when d.decision in ('accept', 'adjust') then d.decided_amount > 0
                        when d.id is null or (d.decision = 'query' and d.reason = 'تم تغيير الربط؛ راجع المبلغ المقبول مرة أخرى')
                            then l.claimed_amount > 0 and public.lab_claim_link_has_equal_cost(l.id)
                        else false
                    end
              )
              and not exists (
                  select 1
                  from public.lab_claim_order_dispositions d
                  join public.lab_claims c on c.id = d.claim_id
                  where c.lab_id = p_lab
                    and c.period <= p_period
                    and d.order_id = o.id
                    and d.action in ('next_claim', 'settled_earlier', 'not_billed_keep', 'other_month_claim')
              )
          )
      )
    order by dates.work_date, f.id;
$$;

commit;
