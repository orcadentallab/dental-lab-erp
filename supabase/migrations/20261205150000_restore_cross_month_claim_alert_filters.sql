begin;
set local lock_timeout = '5s';

-- Restore cross-month and locked-month filtering dropped by the close release.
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
          -- A valid line on another claim of the same lab already accounts
          -- for this order, even when its work date falls in this period.
          and not exists (
              select 1 from public.lab_claim_lines l
              join public.lab_claims linked on linked.id = l.claim_id
              left join public.lab_claim_latest_decisions d on d.line_id = l.id
              where linked.lab_id = s.id
                and linked.period <> m.period
                and l.matched_order_id = o.id
                and l.raw_text->>'voidAtSource' is distinct from 'true'
                and d.decision is distinct from 'reject'
          )
          and case when claim_apply_private.case_claim_in_use(c.id) then
            not exists(select 1 from public.lab_claim_lines l
                where l.claim_id=c.id and l.matched_order_id=o.id and l.raw_text->>'voidAtSource' is distinct from 'true')
            and not exists(select 1 from public.lab_claim_order_dispositions d
                where d.claim_id=c.id and d.order_id=o.id and d.action in ('next_claim','settled_earlier','not_billed_keep','other_month_claim'))
          else o.remaining>0 end
    ) work
)
select coalesce(jsonb_agg(to_jsonb(r) order by r.period,r.lab_name),'[]') from review r
where not public.lab_month_locked(r.lab_id, r.period)
  and ((r.uploaded and (r.unmatched_orders+r.unmatched_lines>0))
    or (not r.uploaded and r.unmatched_orders>0));
$$;

commit;
