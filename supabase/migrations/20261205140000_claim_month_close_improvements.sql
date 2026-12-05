begin;
set local lock_timeout = '5s';

-- 1. Unified effective lab cost (after rejection and adjustments, never original list price).
create or replace function public.lab_order_effective_cost(p_order_id uuid)
returns numeric
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
    o public.orders%rowtype;
    base numeric;
    adj numeric;
begin
    if not public.can_manage_lab_claims() then
        raise exception 'Claims administrator required' using errcode = '42501';
    end if;

    select * into o from public.orders where id = p_order_id;
    if not found or coalesce(o.is_deleted, false) then
        return null;
    end if;

    if lower(coalesce(o.status::text, '')) in ('cancelled', 'canceled')
       or lower(coalesce(o.production_status::text, '')) in ('cancelled', 'canceled')
       or coalesce(o.issue_state, '') in ('cancelled', 'canceled', 'lab_rejected') then
        return 0::numeric;
    end if;

    if o.issue_state in ('redo', 'doctor_rejected') then
        base := o.rejected_lab_cost;
    else
        base := o.lab_cost;
    end if;

    if base is null then
        return null;
    end if;

    select coalesce(sum(f.adjustment_amount), 0)
    into adj
    from public.financial_obligations f
    where f.order_id = o.id
      and f.entity_id = o.supplier_id
      and f.entity_type = 'external_lab'
      and f.direction = 'payable'
      and f.status not in ('void', 'written_off');

    return greatest(0::numeric, base + adj);
end;
$$;

revoke all on function public.lab_order_effective_cost(uuid) from public, anon;
grant execute on function public.lab_order_effective_cost(uuid) to authenticated;

-- 2. Extend lab_claim_order_dispositions actions and add bulk/single decision RPC.
alter table public.lab_claim_order_dispositions
    drop constraint if exists lab_claim_order_dispositions_action_check;

alter table public.lab_claim_order_dispositions
    add constraint lab_claim_order_dispositions_action_check
    check (action in ('next_claim', 'add_line', 'zero_preview', 'settled_earlier', 'not_billed_keep', 'other_month_claim'));

create or replace function public.decide_unclaimed_lab_orders(
    p_claim uuid,
    p_order_ids uuid[],
    p_action text,
    p_reason text default ''
) returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
    c public.lab_claims%rowtype;
    o public.orders%rowtype;
    v_reason text;
    v_oid uuid;
    v_work_date date;
    v_count integer := 0;
begin
    if not public.can_manage_lab_claims() then
        raise exception 'Forbidden' using errcode = '42501';
    end if;
    if p_action is null or p_action not in ('settled_earlier', 'not_billed_keep', 'other_month_claim') then
        raise exception 'إجراء غير صالح للأوردرات غير الواردة في المطالبة';
    end if;
    if coalesce(array_length(p_order_ids, 1), 0) = 0 then
        raise exception 'اختر أوردرًا واحدًا على الأقل';
    end if;
    if exists (select 1 from unnest(p_order_ids) as u(oid) where u.oid is null) then
        raise exception 'معرف الأوردر غير صالح';
    end if;

    select * into strict c from public.lab_claims where id = p_claim;
    perform public.require_lab_month_open(c.lab_id, c.period);
    select * into strict c from public.lab_claims where id = p_claim for update;

    v_reason := nullif(btrim(coalesce(p_reason, '')), '');
    if v_reason is null then
        v_reason := case p_action
            when 'settled_earlier' then 'تم سداده أو تسويته في شهر سابق خارج هذه المطالبة'
            when 'not_billed_keep' then 'المعمل لم يطالب به — نُبقيه كما هو'
            when 'other_month_claim' then 'يخص مطالبة شهر آخر'
        end;
    end if;

    -- Validate every order in the batch before writing anything (atomic batch).
    for v_oid in
        select distinct u.oid
        from unnest(p_order_ids) as u(oid)
        order by u.oid
    loop
        select * into o
        from public.orders
        where id = v_oid and not coalesce(is_deleted, false);

        if not found or o.supplier_id is distinct from c.lab_id then
            raise exception 'الأوردر غير موجود أو لا يخص هذا المعمل';
        end if;

        v_work_date := coalesce(o.accounting_delivery_date, o.actual_delivery_date, o.delivery_date, o.created_at::date);
        if not (
            (v_work_date >= c.period and v_work_date < (c.period + interval '1 month')::date)
            or exists (
                select 1
                from public.lab_claim_order_dispositions d
                join public.lab_claims prev on prev.id = d.claim_id
                where d.order_id = o.id
                  and d.action = 'next_claim'
                  and prev.lab_id = c.lab_id
                  and prev.period = (c.period - interval '1 month')::date
                  and not exists (
                      select 1
                      from public.lab_claim_lines handled
                      where handled.claim_id = prev.id
                        and handled.matched_order_id = o.id
                        and handled.raw_text->>'voidAtSource' is distinct from 'true'
                  )
            )
        ) then
            raise exception 'الأوردر خارج فترة المطالبة';
        end if;
    end loop;

    for v_oid in
        select distinct u.oid
        from unnest(p_order_ids) as u(oid)
        order by u.oid
    loop
        if exists (
            select 1 from public.lab_claim_lines l
            where l.claim_id = p_claim
              and l.matched_order_id = v_oid
              and l.raw_text->>'voidAtSource' is distinct from 'true'
        ) then
            continue;
        end if;

        insert into public.lab_claim_order_dispositions (
            claim_id, order_id, action, line_id, amount_piasters, reason, actor, recorded_at
        )
        values (
            p_claim, v_oid, p_action, null, null, v_reason, auth.uid(), clock_timestamp()
        )
        on conflict (claim_id, order_id, action) do update
        set reason = excluded.reason,
            actor = auth.uid(),
            recorded_at = clock_timestamp();

        insert into public.lab_claim_audit (actor, action, entity, entity_id, after)
        values (
            auth.uid(),
            p_action,
            'lab_claim_order_dispositions',
            v_oid,
            jsonb_build_object('claim_id', p_claim, 'order_id', v_oid, 'action', p_action, 'reason', v_reason)
        );

        v_count := v_count + 1;
    end loop;

    return v_count;
end;
$$;

revoke all on function public.decide_unclaimed_lab_orders(uuid, uuid[], text, text) from public, anon;
grant execute on function public.decide_unclaimed_lab_orders(uuid, uuid[], text, text) to authenticated;

-- 3. No-activity lab detection in lab_claim_month_overview: include period payments when no claim exists.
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
        select o.supplier_id,coalesce(o.accounting_delivery_date,o.actual_delivery_date,o.delivery_date,o.created_at::date) work_date
        from public.orders o where not coalesce(o.is_deleted,false) and o.supplier_id is not null
    ), work as (
        select supplier_id,count(*) total from dates
        where work_date>=p_period and work_date<(p_period+interval '1 month')::date
        group by supplier_id
    ), period_payments as (
        select t.entity_id as supplier_id, coalesce(sum(t.amount), 0) as total
        from public.transactions t
        where t.entity_type = 'supplier'
          and t.type = 'expense'
          and t.category = 'supplier_payment'
          and t.amount > 0
          and (t.status in ('approved', 'settled') or (t.status is null and t.is_approved))
          and t.date >= p_period
          and t.date < (p_period + interval '1 month')::date
        group by t.entity_id
    )
    select s.id,s.name,c.id,c.status,coalesce(w.total,0),public.lab_month_locked(s.id,p_period),
        (v.data->>'claimed')::numeric,coalesce((v.data->>'accepted')::numeric,0),
        coalesce((v.data->>'paid')::numeric, p.total, 0),coalesce((v.data->>'remainder')::numeric,0)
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

-- 4. Update claim_apply_private.lab_case_orders to use unified effective cost for chargeable.
create or replace view claim_apply_private.lab_case_orders as
select o.id,o.supplier_id lab_id,o.case_id,o.patient_name,o.production_status,o.issue_state,o.lab_cost,
    coalesce(o.accounting_delivery_date,o.actual_delivery_date,o.delivery_date,o.created_at::date) work_date,
    coalesce(o.production_status not in ('canceled','cancelled') and o.issue_state not in ('canceled','cancelled','lab_rejected'),true)
        and (coalesce(public.lab_order_effective_cost(o.id),0)>0 or coalesce(f.due,0)>0) chargeable,
    coalesce(f.due,0) due,coalesce(f.paid,0) paid,
    greatest(coalesce(f.due,o.lab_cost,0)-coalesce(f.paid,0),0) remaining,
    f.target payable_id,coalesce(f.target_remaining,0) payable_remaining,
    coalesce(f.payment_ids,'{}'::uuid[]) payment_ids
from public.orders o
left join lateral (
    select sum(p.net_amount) due,sum(p.allocated_amount) paid,
        case when count(*) filter(where p.remaining_amount>0)=1
            then (array_agg(p.id) filter(where p.remaining_amount>0))[1] end target,
        max(p.remaining_amount) target_remaining,
        array(select distinct a.payment_transaction_id
            from public.financial_obligations fo join public.payment_allocations a on a.obligation_id=fo.id and a.status='active'
            where fo.order_id=o.id and fo.entity_id=o.supplier_id and fo.entity_type='external_lab' and fo.direction='payable'
                and fo.status not in ('void','written_off')) payment_ids
    from public.financial_obligations p
    where p.order_id=o.id and p.entity_id=o.supplier_id and p.entity_type='external_lab' and p.direction='payable'
        and p.status not in ('void','written_off')
) f on true
where o.supplier_id is not null and not coalesce(o.is_deleted,false);

-- 5. Update lab_claim_reconciliation_alerts to exclude all decided dispositions.
create or replace function public.lab_claim_reconciliation_alerts(p_through date) returns jsonb
language sql stable security definer set search_path='' as $$
with labs as (
    select s.id,s.name from public.suppliers s
    where coalesce(s.supplier_type,'external_lab')='external_lab' and public.can_manage_lab_claims()
), periods as (
    select c.lab_id,c.period from public.lab_claims c join labs s on s.id=c.lab_id
    where c.period between claim_apply_private.first_claim_period() and p_through
    union
    select o.lab_id,date_trunc('month',o.work_date)::date from claim_apply_private.lab_case_orders o join labs s on s.id=o.lab_id
    where o.work_date>=claim_apply_private.first_claim_period() and o.work_date<p_through+interval '1 month'
), review as (
    select s.id lab_id,s.name lab_name,m.period,c.id claim_id,claim_apply_private.case_claim_in_use(c.id) uploaded,
        work.unmatched_orders,lines.unmatched_lines
    from periods m join labs s on s.id=m.lab_id left join public.lab_claims c on c.lab_id=s.id and c.period=m.period
    cross join lateral (
        select count(*) unmatched_lines from public.lab_claim_lines l
        left join public.lab_claim_latest_decisions d on d.line_id=l.id
        where l.claim_id=c.id and l.raw_text->>'voidAtSource' is distinct from 'true'
        and not (l.raw_text->>'includedTryIn' is not distinct from 'true' and coalesce(l.claimed_amount,0)=0)
        and ((l.matched_order_id is null and d.decision is distinct from 'reject' and l.match_status<>'zero_charge')
             or d.decision='query')
    ) lines
    cross join lateral (
        select count(*) unmatched_orders from claim_apply_private.lab_case_orders o
        where o.lab_id=s.id and o.work_date>=m.period and o.work_date<m.period+interval '1 month'
          and o.chargeable
          and case when claim_apply_private.case_claim_in_use(c.id) then
            not exists(select 1 from public.lab_claim_lines l
                where l.claim_id=c.id and l.matched_order_id=o.id and l.raw_text->>'voidAtSource' is distinct from 'true')
            and not exists(select 1 from public.lab_claim_order_dispositions d
                where d.claim_id=c.id and d.order_id=o.id and d.action in ('next_claim','settled_earlier','not_billed_keep','other_month_claim'))
          else o.remaining>0 end
    ) work
)
select coalesce(jsonb_agg(to_jsonb(r) order by r.period,r.lab_name),'[]') from review r
where (r.uploaded and (r.unmatched_orders+r.unmatched_lines>0))
    or (not r.uploaded and r.unmatched_orders>0);
$$;

-- 6. Merge lab_month_unmatched: keep unify's orderless adjustment payables AND claims' zero-cost/disposition filtering.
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
        f.trigger_date,
        f.remaining_amount,
        case when f.trigger_date > b.opening_date then 'pending_next' else 'settlement' end,
        f.trigger_type
    from public.financial_obligations f
    left join public.orders o on o.id = f.order_id
    left join public.adjustments adj on adj.id = f.adjustment_id
    cross join bounds b
    where public.can_manage_lab_claims()
      and f.entity_type = 'external_lab'
      and f.direction = 'payable'
      and f.entity_id = p_lab
      and f.status in ('unpaid','partially_paid')
      and f.remaining_amount > 0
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
    order by f.trigger_date, f.id;
$$;

-- 7. Live unclaimed orders computation (always excludes 0-cost, same-month linked, other-month non-rejected, and decided).
create or replace function public.compute_lab_claim_unclaimed(p_claim uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
with claim as (
    select * from public.lab_claims where id = p_claim and public.can_manage_lab_claims()
),
latest_gen as (
    select e.payload
    from public.lab_claim_suggestion_events e
    where e.claim_id = p_claim and e.action = 'generate'
    order by e.id desc
    limit 1
),
eligible as (
    select
        o.id as order_id,
        o.case_id,
        o.patient_name,
        coalesce(o.accounting_delivery_date, o.actual_delivery_date, o.delivery_date, o.created_at::date) as work_date,
        public.lab_order_effective_cost(o.id) as effective_cost,
        exists (
            select 1
            from public.lab_claim_order_dispositions d
            join public.lab_claims p on p.id = d.claim_id
            where d.order_id = o.id
              and d.action = 'next_claim'
              and p.period = (c.period - interval '1 month')::date
              and p.lab_id = c.lab_id
              and not exists (
                  select 1 from public.lab_claim_lines handled
                  where handled.claim_id = p.id
                    and handled.matched_order_id = o.id
                    and handled.raw_text->>'voidAtSource' is distinct from 'true'
              )
        ) as carried_forward
    from claim c
    join public.orders o on o.supplier_id = c.lab_id
    where not coalesce(o.is_deleted, false)
      and o.production_status = 'final_delivered'
      and (
          (coalesce(o.accounting_delivery_date, o.actual_delivery_date, o.delivery_date, o.created_at::date) >= c.period
           and coalesce(o.accounting_delivery_date, o.actual_delivery_date, o.delivery_date, o.created_at::date) < (c.period + interval '1 month')::date)
          or exists (
              select 1
              from public.lab_claim_order_dispositions d
              join public.lab_claims p on p.id = d.claim_id
              where d.order_id = o.id
                and d.action = 'next_claim'
                and p.period = (c.period - interval '1 month')::date
                and p.lab_id = c.lab_id
          )
      )
      and coalesce(public.lab_order_effective_cost(o.id), 0) > 0
      -- Exclude ANY order linked to a non-void line of THIS claim (regardless of decision).
      and not exists (
          select 1 from public.lab_claim_lines ol
          where ol.claim_id = c.id
            and ol.matched_order_id = o.id
            and ol.raw_text->>'voidAtSource' is distinct from 'true'
      )
      -- Exclude any order linked to a non-void, non-rejected line of ANOTHER claim of the same lab.
      and not exists (
          select 1 from public.lab_claim_lines ol
          join public.lab_claims oc on oc.id = ol.claim_id
          left join public.lab_claim_latest_decisions od on od.line_id = ol.id
          where oc.lab_id = c.lab_id
            and oc.id <> c.id
            and ol.matched_order_id = o.id
            and ol.raw_text->>'voidAtSource' is distinct from 'true'
            and od.decision is distinct from 'reject'
      )
      -- Exclude orders already decided in lab_claim_order_dispositions for this claim.
      and not exists (
          select 1 from public.lab_claim_order_dispositions d
          where d.claim_id = c.id
            and d.order_id = o.id
            and d.action in ('next_claim', 'settled_earlier', 'not_billed_keep', 'other_month_claim')
      )
),
with_candidate as (
    select
        e.*,
        (
            select min(l.line_no)
            from public.lab_claim_lines l
            where l.claim_id = p_claim
              and l.matched_order_id is null
              and l.raw_text->>'voidAtSource' is distinct from 'true'
              and (
                  l.suggested_order_id = e.order_id
                  or nullif(public.claim_match_key(l.raw_text->>'patientName'), '') = public.claim_match_key(e.patient_name)
                  or exists (
                      select 1
                      from latest_gen g,
                           jsonb_array_elements(coalesce(g.payload->'lines', '[]'::jsonb)) gl,
                           jsonb_array_elements(coalesce(gl->'candidates', '[]'::jsonb)) gc
                      where (gl->>'lineId')::uuid = l.id
                        and (gc->>'orderId')::uuid = e.order_id
                        and coalesce((gc->>'score')::numeric, 0) >= 48
                  )
              )
        ) as candidate_line
    from eligible e
)
select coalesce(
    jsonb_agg(
        jsonb_build_object(
            'orderId', w.order_id,
            'caseId', w.case_id,
            'patientName', w.patient_name,
            'date', w.work_date,
            'cost', w.effective_cost,
            'carriedForward', w.carried_forward,
            'hasCandidate', w.candidate_line is not null,
            'candidateLine', w.candidate_line
        )
        order by w.work_date, w.case_id
    ),
    '[]'::jsonb
)
from with_candidate w;
$$;

revoke all on function public.compute_lab_claim_unclaimed(uuid) from public, anon;
grant execute on function public.compute_lab_claim_unclaimed(uuid) to authenticated;

-- Overlay live unclaimed orders in get_lab_claim_suggestions (even before any generate run).
create or replace function public.get_lab_claim_suggestions(p_claim uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare e public.lab_claim_suggestion_events%rowtype;
begin
 if not public.can_manage_lab_claims() then raise exception 'Claims administrator required' using errcode='42501'; end if;
 if not exists (select 1 from public.lab_claims where id=p_claim) then return null; end if;
 select * into e from public.lab_claim_suggestion_events where claim_id=p_claim and action='generate' order by id desc limit 1;
 if not found then
  return jsonb_build_object(
   'lines', '[]'::jsonb,
   'unclaimed', public.compute_lab_claim_unclaimed(p_claim),
   'generation', null,
   'generatedAt', null,
   'dismissed', '{}'::jsonb
  );
 end if;
 return e.payload||jsonb_build_object(
  'unclaimed', public.compute_lab_claim_unclaimed(p_claim),
  'generation',e.id,'generatedAt',e.occurred_at,
  'dismissed',coalesce((select jsonb_object_agg(d.line_id::text,d.id) from public.lab_claim_suggestion_events d
    where d.generation_id=e.id and d.action='dismiss' and not exists(select 1 from public.lab_claim_suggestion_events r where r.reversal_of=d.id)),'{}'));
end $$;

-- 8. Multi-line order month-close guard: sum decided amounts per linked order vs effective cost.
create or replace function public.lab_claim_cost_mismatches(p_lab uuid, p_period date)
returns jsonb language sql stable security definer set search_path='' as $$
with eligible as (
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
      and coalesce((l.raw_text->>'voidAtSource')::boolean, false) = false
      and (d.details->>'tryInAmount') is null
      and coalesce(d.details->>'costDecision', '') not in ('try_in')
      and d.details->'separateWork' is null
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

revoke all on function public.lab_claim_cost_mismatches(uuid, date) from public, anon;
grant execute on function public.lab_claim_cost_mismatches(uuid, date) to authenticated;

commit;
