begin;
set local lock_timeout='5s';
create table public.lab_month_events(
 id uuid primary key, lab_id uuid not null references public.suppliers(id),
 period date not null check(extract(day from period)=1),
 kind text not null check(kind in ('close','reopen','cutoff','settle','reverse_settlement')),
 reason text not null check(btrim(reason)<>''), actor uuid not null,
 request jsonb not null, snapshot jsonb,
 reversal_of uuid unique references public.lab_month_events(id),
 occurred_at timestamptz not null default clock_timestamp()
);
create index on public.lab_month_events(lab_id,period,occurred_at);
create table public.lab_month_cutoffs(
 lab_id uuid primary key references public.suppliers(id),
 days integer not null check(days between 0 and 31)
);
create table public.lab_month_settlement_entries(
 event_id uuid not null references public.lab_month_events(id),
 obligation_id uuid not null references public.financial_obligations(id),
 amount numeric(12,2) not null check(amount<>0),
 primary key(event_id,obligation_id)
);
create index on public.lab_month_settlement_entries(obligation_id);
do $$
declare n text;
begin
 foreach n in array array['lab_month_events','lab_month_cutoffs','lab_month_settlement_entries'] loop
  execute format('alter table public.%I enable row level security',n);
  execute format('revoke all on public.%I from public,anon,authenticated',n);
  execute format('grant select on public.%I to authenticated',n);
  execute format('create policy lab_month_read on public.%I for select to authenticated using ((select public.can_manage_lab_claims()))',n);
 end loop;
end $$;

-- Serialize claim edits, payments, accounting date changes and close/reopen.
create function public.lock_lab_month(p_lab uuid,p_period date) returns void
language sql set search_path='' as $$
 select pg_advisory_xact_lock(hashtextextended(p_lab::text||':'||p_period::text,37));
$$;
create function public.lab_month_locked(p_lab uuid,p_period date) returns boolean
language sql stable security definer set search_path='' as $$
 select exists(select 1 from public.accounting_closed_months where month=p_period)
   or coalesce((select kind='close' from public.lab_month_events where lab_id=p_lab and period=p_period
      and kind in ('close','reopen') order by occurred_at desc,id desc limit 1),false);
$$;
create function public.require_lab_month_open(p_lab uuid,p_period date) returns void
language plpgsql security definer set search_path='' as $$
begin
 perform public.lock_lab_month(p_lab,p_period);
 if public.lab_month_locked(p_lab,p_period) then raise exception 'Lab accounting month is closed'; end if;
end $$;

create function public.guard_lab_claim_month() returns trigger language plpgsql security definer set search_path='' as $$
declare lab uuid; month date; claim uuid;
begin
 if tg_table_name='lab_claims' then lab:=new.lab_id; month:=new.period;
 else
   if tg_table_name='lab_claim_decisions' then select claim_id into strict claim from public.lab_claim_lines where id=new.line_id;
   else claim:=new.claim_id; end if;
   select lab_id,period into strict lab,month from public.lab_claims where id=claim;
 end if;
 perform public.require_lab_month_open(lab,month);
 return new;
end $$;
create trigger guard_lab_month_claim before insert or update on public.lab_claims
 for each row execute function public.guard_lab_claim_month();
create trigger guard_lab_month_line before insert or update on public.lab_claim_lines
 for each row execute function public.guard_lab_claim_month();
create trigger guard_lab_month_file before insert on public.lab_claim_files
 for each row execute function public.guard_lab_claim_month();
create trigger guard_lab_month_decision before insert on public.lab_claim_decisions
 for each row execute function public.guard_lab_claim_month();
create trigger guard_lab_month_money before insert on public.lab_claim_money_events
 for each row execute function public.guard_lab_claim_month();

create function public.guard_lab_transfer_months() returns trigger
language plpgsql security definer set search_path='' as $$
declare item record;
begin
 for item in select distinct entity_id,date_trunc('month',trigger_date)::date as month
    from public.financial_obligations where id in (new.from_obligation,new.to_obligation) order by 1,2 loop
   perform public.require_lab_month_open(item.entity_id,item.month);
 end loop;
 return new;
end $$;
create trigger guard_lab_transfer_months before insert on public.lab_claim_order_transfers
 for each row execute function public.guard_lab_transfer_months();

create function public.guard_lab_order_accounting_month() returns trigger language plpgsql security definer set search_path='' as $$
declare m date;
begin
 if (old.accounting_delivery_date is distinct from new.accounting_delivery_date
     or (new.accounting_delivery_date is not null and old.production_status is distinct from new.production_status and new.production_status='final_delivered'))
     and new.supplier_id is not null then
   for m in select distinct date_trunc('month',d)::date from unnest(array[
     coalesce(old.accounting_delivery_date,old.actual_delivery_date,old.delivery_date,old.created_at::date),
     coalesce(new.accounting_delivery_date,new.actual_delivery_date,new.delivery_date,new.created_at::date)
   ]) d where d is not null order by 1 loop
     perform public.require_lab_month_open(new.supplier_id,m);
   end loop;
 end if;
 return new;
end $$;
create trigger guard_lab_order_accounting_month before update of accounting_delivery_date,production_status on public.orders
 for each row execute function public.guard_lab_order_accounting_month();

-- Cutoff compares recorded accounting dates. Older unresolved items remain
-- selectable for settlement; recently dated items carry into the next claim.
create function public.lab_month_unmatched(p_lab uuid,p_period date)
returns table(obligation_id uuid,case_id text,patient_name text,order_id uuid,accounting_date date,remaining numeric,bucket text,trigger_type text)
language sql stable security definer set search_path='' as $$
 with bounds as (
  select (p_period+interval '1 month')::date as ends,
    greatest(p_period,(p_period+interval '1 month')::date-coalesce((select days from public.lab_month_cutoffs where lab_id=p_lab),10)) as cutoff
 )
 select f.id,o.case_id,o.patient_name,o.id,f.trigger_date,f.remaining_amount,
   case when f.trigger_date>=b.cutoff then 'pending_next' else 'settlement' end,f.trigger_type
 from public.financial_obligations f join public.orders o on o.id=f.order_id cross join bounds b
 where public.can_manage_lab_claims() and f.entity_type='external_lab' and f.direction='payable'
   and f.entity_id=p_lab and f.status in ('unpaid','partially_paid') and f.remaining_amount>0 and f.trigger_date<b.ends
   and not exists(select 1 from public.lab_claim_lines l join public.lab_claims c on c.id=l.claim_id
     where c.lab_id=p_lab and c.period<=p_period
       and (l.matched_order_id=o.id or (l.match_status='matched' and l.suggested_order_id=o.id)))
 order by f.trigger_date,f.id;
$$;

create function public.lab_month_values(p_lab uuid,p_period date) returns jsonb
language sql stable security definer set search_path='' as $$
 with claims as (
  select c.*,coalesce((select sum(coalesce(d.decided_amount,case when d.id is null
     and l.match_status='matched' and l.suggested_order_id is not null then l.claimed_amount end))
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
create function public.lab_month_statement(p_lab uuid,p_period date) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare e public.lab_month_events%rowtype;
begin
 if not public.can_manage_lab_claims() then raise exception 'Claims administrator required' using errcode='42501'; end if;
 select * into e from public.lab_month_events where lab_id=p_lab and period=p_period
 and kind in ('close','reopen') order by occurred_at desc,id desc limit 1;
 if e.kind='close' then return e.snapshot||jsonb_build_object('locked',true,'closeId',e.id); end if;
 return public.lab_month_values(p_lab,p_period)
  || jsonb_build_object('locked',public.lab_month_locked(p_lab,p_period),'closeId',case when e.kind='close' then e.id end,
    'cutoffDays',coalesce((select days from public.lab_month_cutoffs where lab_id=p_lab),10),
    'pending',coalesce((select jsonb_agg(to_jsonb(u)||jsonb_build_object('candidateLine',
      (select min(l.line_no) from public.lab_claim_lines l join public.lab_claims c on c.id=l.claim_id
       where c.lab_id=p_lab and c.period=p_period and
         (l.suggested_order_id=u.order_id or nullif(btrim(l.raw_text->>'patientName'),'')=btrim(u.patient_name)))))
      from public.lab_month_unmatched(p_lab,(p_period-interval '1 month')::date) u where bucket='pending_next'
      and not exists(select 1 from public.lab_claim_lines l join public.lab_claims c on c.id=l.claim_id
        where c.lab_id=p_lab and c.period=p_period and l.matched_order_id=u.order_id)),'[]'),
    'settlementCandidates',coalesce((select jsonb_agg(to_jsonb(u)) from public.lab_month_unmatched(p_lab,p_period) u where bucket='settlement'),'[]'));
end $$;

create function public.lab_month_action(p_lab uuid,p_period date,p_key uuid,p_action text,p_reason text,p_data jsonb)
returns uuid language plpgsql security definer set search_path='' as $$
declare e public.lab_month_events%rowtype; prev public.lab_month_events%rowtype; original uuid; item record;
 f public.financial_obligations%rowtype; snap jsonb; amount numeric; days integer; current_remaining numeric; candidate_count integer;
begin
 if not public.can_manage_lab_claims() then raise exception 'Claims administrator required' using errcode='42501'; end if;
 if p_key is null or p_lab is null or p_period is null or extract(day from p_period)<>1 or nullif(btrim(p_reason),'') is null then
   raise exception 'Lab, month, request key and reason required';
 end if;
 if not exists(select 1 from public.suppliers where id=p_lab and supplier_type='external_lab') then raise exception 'Select an external lab'; end if;
 p_data:=coalesce(p_data,'{}');
 perform pg_advisory_xact_lock(hashtextextended(p_key::text,22));
 perform public.lock_lab_month(p_lab,p_period);
 select * into e from public.lab_month_events where id=p_key;
 if found then
   if (e.lab_id,e.period,e.kind,e.reason,e.request) is distinct from (p_lab,p_period,p_action,btrim(p_reason),p_data) then raise exception 'Request key reused with different input'; end if;
   return e.id;
 end if;
 if p_action='reopen' then
   select * into strict prev from public.lab_month_events where lab_id=p_lab and period=p_period
    and kind in ('close','reopen') order by occurred_at desc,id desc limit 1;
   if prev.kind<>'close' or prev.id is distinct from (p_data->>'closeId')::uuid then raise exception 'Close revision changed'; end if;
   if exists(select 1 from public.lab_month_events x where x.lab_id=p_lab and x.period>p_period and x.kind='close'
     and not exists(select 1 from public.lab_month_events r where r.reversal_of=x.id)) then raise exception 'Reopen the later month first'; end if;
   original:=prev.id;
 else
   perform public.require_lab_month_open(p_lab,p_period);
 end if;
 case p_action
 when 'close' then
   if exists(select 1 from public.lab_claims where lab_id=p_lab and period=p_period and status<>'reviewed') then
     raise exception 'Finish the claim review before closing';
   end if;
   if exists(select 1 from public.lab_claims where lab_id=p_lab and period<p_period and not public.lab_month_locked(p_lab,period)) then
     raise exception 'Close the prior claim month first';
   end if;
   snap:=public.lab_month_statement(p_lab,p_period);
 when 'cutoff' then
   days:=(p_data->>'days')::integer;
   insert into public.lab_month_cutoffs values(p_lab,days) on conflict(lab_id) do update set days=excluded.days;
 when 'reverse_settlement' then
   select * into strict prev from public.lab_month_events where id=(p_data->>'settlementId')::uuid
     and kind='settle' and lab_id=p_lab and period=p_period;
   original:=prev.id;
 when 'reopen' then null;
 when 'settle' then
   if jsonb_typeof(p_data->'items') is distinct from 'array' or jsonb_array_length(p_data->'items')=0 then raise exception 'Select settlement items'; end if;
   select count(*) into candidate_count from public.lab_month_unmatched(p_lab,p_period) where bucket='settlement';
   if candidate_count<>jsonb_array_length(p_data->'items') then raise exception 'Settlement list changed. Review the complete list.'; end if;
 else raise exception 'Unsupported month action';
 end case;
 insert into public.lab_month_events values(p_key,p_lab,p_period,p_action,btrim(p_reason),auth.uid(),p_data,snap,original,clock_timestamp());
 if p_action in ('settle','reverse_settlement') then
   for item in
     select id, v from jsonb_to_recordset(case when p_action='settle' then p_data->'items' else '[]'::jsonb end) as x(id uuid,v numeric)
     union all select obligation_id,-s.amount from public.lab_month_settlement_entries s where s.event_id=original and p_action='reverse_settlement'
     order by 1
   loop
     select * into strict f from public.financial_obligations where id=item.id and entity_id=p_lab and entity_type='external_lab' and direction='payable'
       and status not in ('void','written_off') for update;
     amount:=item.v;
     if p_action='settle' then
       select remaining into current_remaining from public.lab_month_unmatched(p_lab,p_period) where obligation_id=f.id and bucket='settlement';
       if not found or amount is distinct from current_remaining or amount<=0 then raise exception 'Settlement candidate changed'; end if;
     end if;
     if amount is null or f.net_amount-amount<f.allocated_amount then raise exception 'Settlement would reduce below paid amount'; end if;
     update public.financial_obligations set adjustment_amount=adjustment_amount-amount,net_amount=net_amount-amount,
       status=case when net_amount-amount=allocated_amount then 'paid' when allocated_amount>0 then 'partially_paid' else 'unpaid' end
     where id=f.id;
     insert into public.lab_month_settlement_entries values(p_key,f.id,amount);
   end loop;
 end if;
 return p_key;
end $$;

revoke all on function public.lock_lab_month(uuid,date),public.lab_month_locked(uuid,date),public.require_lab_month_open(uuid,date),
 public.lab_month_values(uuid,date),public.lab_month_unmatched(uuid,date),public.lab_month_statement(uuid,date),
 public.lab_month_action(uuid,date,uuid,text,text,jsonb) from public,anon,authenticated;
grant execute on function public.lab_month_statement(uuid,date),public.lab_month_action(uuid,date,uuid,text,text,jsonb) to authenticated;
commit;
