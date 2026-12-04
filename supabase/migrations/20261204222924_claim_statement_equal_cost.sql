begin;
create or replace function public.lab_month_values(p_lab uuid,p_period date) returns jsonb
language sql stable security definer set search_path='' as $$
 with claims as (
  select c.*,coalesce((select sum(case
      when l.raw_text->>'voidAtSource'='true' then null
      when d.decided_amount is not null then d.decided_amount
      when (d.id is null or (d.decision='query' and d.reason='تم تغيير الربط؛ راجع المبلغ المقبول مرة أخرى'))
        and public.lab_claim_link_has_equal_cost(l.id) then l.claimed_amount
      when d.id is null and l.match_status='matched' and l.suggested_order_id is not null then l.claimed_amount
    end)
    from public.lab_claim_lines l left join public.lab_claim_latest_decisions d on d.line_id=l.id where l.claim_id=c.id),0) as accepted,
    coalesce((select sum(amount) from public.lab_claim_payment_links p where p.claim_id=c.id),0) as paid
  from public.lab_claims c where c.lab_id=p_lab and c.period<=p_period
 ), totals as (
  select coalesce(sum(accepted-paid) filter(where period<p_period),0) as opening,
    max(claimed_total) filter(where period=p_period) as claimed,
    coalesce(sum(accepted) filter(where period=p_period),0) as accepted,
    coalesce(sum(paid) filter(where period=p_period),0) as paid
  from claims
 ), settlements as (
  select coalesce(sum(s.amount),0) amount from public.lab_month_settlement_entries s join public.lab_month_events e on e.id=s.event_id
  where e.lab_id=p_lab and e.period=p_period
 )
 select jsonb_build_object('opening',t.opening,'claimed',t.claimed,'accepted',t.accepted,'paid',t.paid,
  'closing',t.opening+t.accepted-t.paid,'remainder',t.accepted-t.paid,'settlements',s.amount,
  'allocated',coalesce((select sum(a.amount) from public.lab_claim_allocation_entries a join claims c on c.id=(select claim_id from public.lab_claim_lines where id=a.line_id) where c.period=p_period),0),
  'payments',coalesce((select jsonb_agg(jsonb_build_object('id',p.payment_id,'date',x.date,'amount',p.amount) order by x.date,p.payment_id)
    from public.lab_claim_payment_links p join claims c on c.id=p.claim_id join public.transactions x on x.id=p.payment_id where c.period=p_period),'[]'),
  'decisions',coalesce((select jsonb_agg(jsonb_build_object('line',l.line_no,'patient',l.raw_text->>'patientName','decision',d.decision,
    'amount',d.decided_amount,'reason',d.reason) order by l.line_no)
    from claims c join public.lab_claim_lines l on l.claim_id=c.id join public.lab_claim_latest_decisions d on d.line_id=l.id where c.period=p_period),'[]'),
  'settlementEntries',coalesce((select jsonb_agg(jsonb_build_object('id',s.obligation_id,'eventId',e.id,'amount',s.amount,'reason',e.reason,
    'reversed',exists(select 1 from public.lab_month_events r where r.reversal_of=e.id)) order by e.occurred_at,s.obligation_id)
    from public.lab_month_settlement_entries s join public.lab_month_events e on e.id=s.event_id where e.lab_id=p_lab and e.period=p_period),'[]')
 ) from totals t cross join settlements s;
$$;
commit;
