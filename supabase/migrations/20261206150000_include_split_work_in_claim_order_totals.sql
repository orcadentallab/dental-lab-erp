begin;
set local lock_timeout = '5s';

create or replace function public.lab_claim_cost_mismatches(p_lab uuid, p_period date)
returns jsonb language sql stable security definer set search_path='' as $$
with undelivered as (
    select l.id as "lineId", l.line_no as "lineNo", 1::bigint as "lineCount",
        l.raw_text->>'patientName' as patient, o.case_id as "caseId",
        d.decided_amount as decided, null::numeric as system, 'order_not_delivered'::text as reason
    from public.lab_claims c
    join public.lab_claim_lines l on l.claim_id=c.id
    join public.orders o on o.id=coalesce(l.matched_order_id,
        case when l.match_status='matched' then l.suggested_order_id end)
    left join public.lab_claim_latest_decisions d on d.line_id=l.id
    where public.can_manage_lab_claims() and c.lab_id=p_lab and c.period=p_period
      and l.raw_text->>'voidAtSource' is distinct from 'true'
      and o.production_status is distinct from 'final_delivered'
      and d.decision is distinct from 'reject'
      and d.decided_amount is distinct from 0
      and coalesce(d.decided_amount, l.claimed_amount, 0)>0
), eligible as (
    select
        l.id as line_id,
        l.line_no,
        l.raw_text->>'patientName' as patient,
        l.matched_order_id as order_id,
        d.decision,
        case
            when d.decision = 'reject' then 0::numeric
            when d.decision = 'accept' then coalesce(d.decided_amount, l.claimed_amount)
            else d.decided_amount
        end as decided
    from public.lab_claims c
    join public.lab_claim_lines l on l.claim_id = c.id
    join public.lab_claim_latest_decisions d on d.line_id = l.id
    where public.can_manage_lab_claims()
      and c.lab_id = p_lab
      and c.period = p_period
      and d.decision in ('accept', 'adjust', 'reject')
      and not exists (select 1 from undelivered u where u."lineId"=l.id)
      and coalesce((l.raw_text->>'voidAtSource')::boolean, false) = false
      and (d.details->>'tryInAmount') is null
      and coalesce(d.details->>'costDecision', '') not in ('try_in')
      -- Separate-work decisions linked to this order are part of the accepted total.
      and coalesce((d.details->>'noCharge')::boolean, false) = false
),
unlinked_mismatches as (
    select
        e.line_id as "lineId",
        e.line_no as "lineNo",
        1::bigint as "lineCount",
        e.patient,
        null::text as "caseId",
        e.decided,
        null::numeric as system,
        'unlinked'::text as reason
    from eligible e
    where e.order_id is null
      and e.decision in ('accept', 'adjust')
      and e.decided is not null
),
linked_grouped as (
    select
        e.order_id,
        (array_agg(e.line_id order by e.line_no))[1] as line_id,
        min(e.line_no) as line_no,
        count(*) as line_count,
        max(e.patient) as patient,
        sum(e.decided) as decided_sum
    from eligible e
    where e.order_id is not null
    group by e.order_id
    having bool_or(e.decision in ('accept', 'adjust') and e.decided is not null)
),
linked_mismatches as (
    select
        g.line_id as "lineId",
        g.line_no as "lineNo",
        g.line_count as "lineCount",
        g.patient,
        o.case_id as "caseId",
        g.decided_sum as decided,
        x.eff as system,
        case when o.id is null then 'unlinked' else 'cost_differs' end as reason
    from linked_grouped g
    left join public.orders o on o.id = g.order_id
    left join lateral (select public.lab_order_effective_cost(o.id) as eff) x on true
    where o.id is null or x.eff is distinct from g.decided_sum
),
all_mismatches as (
    select * from undelivered
    union all
    select * from unlinked_mismatches
    union all
    select * from linked_mismatches
)
select coalesce(
    jsonb_agg(
        jsonb_build_object(
            'lineId', m."lineId",
            'lineNo', m."lineNo",
            'lineCount', m."lineCount",
            'patient', m.patient,
            'caseId', m."caseId",
            'decided', m.decided,
            'system', m.system,
            'reason', m.reason
        )
        order by m."lineNo"
    ),
    '[]'::jsonb
)
from all_mismatches m;
$$;

commit;
