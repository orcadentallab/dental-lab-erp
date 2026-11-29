begin;
set local lock_timeout='5s';
create table public.lab_claim_payment_links (
    payment_id uuid primary key references public.transactions(id),
    claim_id uuid not null references public.lab_claims(id),
    amount numeric(12,2) not null check(amount>0),
    linked_by uuid not null,
    linked_at timestamptz not null default clock_timestamp()
);
create index on public.lab_claim_payment_links(claim_id);

-- Signed attribution entries. A transfer posts a debit and credit under one event.
create table public.lab_claim_money_events (
    id uuid primary key,
    claim_id uuid not null references public.lab_claims(id),
    kind text not null check(kind in ('link','allocate','transfer','reverse','unlink')),
    payload jsonb not null,
    reason text not null check(btrim(reason)<>''),
    actor uuid not null,
    occurred_at timestamptz not null default clock_timestamp(),
    reversal_of uuid unique references public.lab_claim_money_events(id)
);
create index on public.lab_claim_money_events(claim_id,occurred_at);
create table public.lab_claim_allocation_entries (
    event_id uuid not null references public.lab_claim_money_events(id),
    payment_id uuid not null references public.transactions(id),
    line_id uuid not null references public.lab_claim_lines(id),
    amount numeric(12,2) not null check(amount<>0),
    primary key(event_id,line_id)
);
create index on public.lab_claim_allocation_entries(payment_id,line_id);
create index on public.lab_claim_allocation_entries(line_id);
create table public.lab_claim_order_transfers (
    event_id uuid primary key references public.lab_claim_money_events(id),
    from_obligation uuid not null references public.financial_obligations(id),
    to_obligation uuid not null references public.financial_obligations(id),
    amount numeric(12,2) not null check(amount>0)
);

do $$
declare n text;
begin
 foreach n in array array['lab_claim_payment_links','lab_claim_money_events','lab_claim_allocation_entries','lab_claim_order_transfers'] loop
   execute format('alter table public.%I enable row level security',n);
   execute format('revoke all on public.%I from public, anon, authenticated',n);
   execute format('grant select on public.%I to authenticated',n);
   execute format('create policy lab_finance_read on public.%I for select to authenticated using ((select public.can_manage_lab_claims()))',n);
 end loop;
end $$;

create function public.move_lab_claim_order_payment(p_event uuid,p_lab uuid,p_payment uuid,p_from uuid,p_to uuid,p_amount numeric,p_reason text)
returns void language plpgsql security definer set search_path=pg_catalog,public as $$
declare source public.financial_obligations%rowtype; dest public.financial_obligations%rowtype;
 a public.payment_allocations%rowtype; uid uuid; still numeric:=p_amount; take numeric; dest_alloc uuid;
begin
 if p_from=p_to then raise exception 'Select different order payables'; end if;
 perform 1 from public.financial_obligations where id in (p_from,p_to) order by id for update;
 select * into strict source from public.financial_obligations where id=p_from and entity_id=p_lab and entity_type='external_lab' and direction='payable' and status not in ('void','written_off');
 select * into strict dest from public.financial_obligations where id=p_to and entity_id=p_lab and entity_type='external_lab' and direction='payable' and status not in ('void','written_off');
 if dest.remaining_amount<p_amount or source.allocated_amount<p_amount then raise exception 'Order payable cannot accept this transfer'; end if;
 if exists(select 1 from public.accounting_closed_months where month in
     (date_trunc('month',source.trigger_date)::date,date_trunc('month',dest.trigger_date)::date)) then
   raise exception 'Order payable belongs to a closed accounting month';
 end if;
 select id into strict uid from public.users where auth_id=auth.uid() and role='admin' and is_active;
 for a in select * from public.payment_allocations where payment_transaction_id=p_payment and obligation_id=source.id
   and status='active' and entity_id=p_lab order by allocated_at,id for update loop
   exit when still=0;
   take:=least(a.allocated_amount,still);
   update public.payment_allocations set status='reversed',reversed_at=clock_timestamp(),reversed_by=uid,reversal_reason=p_reason where id=a.id;
   if a.allocated_amount>take then
     insert into public.payment_allocations(payment_transaction_id,obligation_id,entity_type,entity_id,direction,allocated_amount,allocation_method,allocated_by,metadata)
     values(p_payment,source.id,'external_lab',p_lab,'payable',a.allocated_amount-take,'correction_transfer',uid,jsonb_build_object('claimEvent',p_event,'originalAllocation',a.id));
   end if;
   insert into public.payment_allocations(payment_transaction_id,obligation_id,entity_type,entity_id,direction,allocated_amount,allocation_method,allocated_by,metadata)
   values(p_payment,dest.id,'external_lab',p_lab,'payable',take,'correction_transfer',uid,jsonb_build_object('claimEvent',p_event,'originalAllocation',a.id))
   returning id into dest_alloc;
   insert into public.allocation_events(event_type,allocation_id,transaction_id,obligation_id,entity_type,entity_id,amount,reason,changed_by,metadata)
   values('allocation_transferred',dest_alloc,p_payment,dest.id,'external_lab',p_lab,take,p_reason,uid,jsonb_build_object('claimEvent',p_event,'originalAllocation',a.id));
   still:=still-take;
 end loop;
 if still<>0 then raise exception 'Payment has insufficient allocation on the source order'; end if;
 update public.financial_obligations set allocated_amount=allocated_amount-p_amount,
    status=case when allocated_amount-p_amount=0 then 'unpaid' else 'partially_paid' end where id=source.id;
 update public.financial_obligations set allocated_amount=allocated_amount+p_amount,
    status=case when allocated_amount+p_amount=net_amount then 'paid' else 'partially_paid' end where id=dest.id;
 insert into public.lab_claim_order_transfers values(p_event,p_from,p_to,p_amount);
end $$;
revoke all on function public.move_lab_claim_order_payment(uuid,uuid,uuid,uuid,uuid,numeric,text) from public,anon,authenticated;

create function public.lab_claim_money(
 p_claim uuid,p_key uuid,p_action text,p_payment uuid,p_line uuid,p_from uuid,p_amount numeric,p_reason text,p_reverse uuid
) returns uuid language plpgsql security definer set search_path='' as $$
declare
 c public.lab_claims%rowtype; t public.transactions%rowtype; old public.lab_claim_money_events%rowtype;
 e public.lab_claim_money_events%rowtype; args jsonb; cap numeric; used numeric; linked numeric; move record;
 source_id uuid; dest_id uuid; original_move public.lab_claim_order_transfers%rowtype;
begin
 if not public.can_manage_lab_claims() then raise exception 'Claims administrator required' using errcode='42501'; end if;
 if p_key is null or nullif(btrim(p_reason),'') is null then raise exception 'Request key and reason required'; end if;
 args := jsonb_build_object('payment',p_payment,'line',p_line,'from',p_from,'amount',p_amount,'reverse',p_reverse);
 perform pg_advisory_xact_lock(hashtextextended(p_key::text,21));
 select * into e from public.lab_claim_money_events where id=p_key;
 if found then
   if (e.claim_id,e.kind,e.payload,e.reason) is distinct from (p_claim,p_action,args,btrim(p_reason)) then raise exception 'Request key reused with different input'; end if;
   return e.id;
 end if;
 select * into strict c from public.lab_claims where id=p_claim for update;
 if p_action='reverse' then
   select * into strict old from public.lab_claim_money_events where id=p_reverse and claim_id=c.id and kind in ('allocate','transfer');
   p_payment := (old.payload->>'payment')::uuid;
 elsif p_action in ('link','unlink','allocate','transfer') then
   if p_reverse is not null then raise exception 'Unexpected reversal reference'; end if;
 else raise exception 'Unsupported action';
 end if;
 select * into strict t from public.transactions where id=p_payment for update;
 if t.entity_id is distinct from c.lab_id or t.entity_type is distinct from 'supplier' or t.type is distinct from 'expense'
    or t.category is distinct from 'supplier_payment' or t.status is distinct from 'approved' then raise exception 'Select an approved payment for this lab'; end if;
 select amount into linked from public.lab_claim_payment_links where payment_id=t.id and claim_id=c.id;
 if p_action='link' then
   if t.amount<=0 then raise exception 'Payment must be positive'; end if;
   insert into public.lab_claim_payment_links values(t.id,c.id,t.amount,auth.uid(),clock_timestamp());
 elsif linked is null or linked is distinct from t.amount then raise exception 'Payment link missing or changed';
 end if;
 insert into public.lab_claim_money_events values(p_key,c.id,p_action,args,btrim(p_reason),auth.uid(),clock_timestamp(),p_reverse);

 if p_action='unlink' then
   if exists(select 1 from public.lab_claim_allocation_entries where payment_id=t.id group by line_id having sum(amount)<>0) then
     raise exception 'Reverse or move allocations before unlinking payment';
   end if;
   delete from public.lab_claim_payment_links where payment_id=t.id;
 elsif p_action in ('allocate','transfer','reverse') then
   if p_action='reverse' then
     insert into public.lab_claim_allocation_entries select p_key,payment_id,line_id,-amount
       from public.lab_claim_allocation_entries where event_id=old.id;
   else
     if p_amount is null or p_amount<=0 or p_amount<>round(p_amount,2) or p_line is null then raise exception 'Enter a positive amount and a claim line'; end if;
     if p_action='transfer' and (p_from is null or p_from=p_line) then raise exception 'Select two different lines'; end if;
     if p_action='allocate' and p_from is not null then raise exception 'Unexpected source line'; end if;
     insert into public.lab_claim_allocation_entries values(p_key,t.id,p_line,p_amount);
     if p_action='transfer' then insert into public.lab_claim_allocation_entries values(p_key,t.id,p_from,-p_amount); end if;
   end if;
   for move in select line_id from public.lab_claim_allocation_entries where event_id=p_key loop
     select coalesce(d.decided_amount, case when d.id is null and l.match_status='matched' and l.suggested_order_id is not null then l.claimed_amount end)
       into cap from public.lab_claim_lines l left join public.lab_claim_latest_decisions d on d.line_id=l.id
       where l.id=move.line_id and l.claim_id=c.id;
     if not found then raise exception 'Claim line belongs to another claim'; end if;
     select coalesce(sum(amount),0) into used from public.lab_claim_allocation_entries where line_id=move.line_id;
     if used<0 or (used>coalesce(cap,0) and (select amount from public.lab_claim_allocation_entries where event_id=p_key and line_id=move.line_id)>0)
       or (select coalesce(sum(amount),0) from public.lab_claim_allocation_entries where line_id=move.line_id and payment_id=t.id)<0 then
       raise exception 'Allocation exceeds reviewed line or source allocation';
     end if;
   end loop;
   select coalesce(sum(amount),0) into used from public.lab_claim_allocation_entries where payment_id=t.id;
   if used<0 or used>linked then raise exception 'Allocation exceeds this payment'; end if;
   if p_action='transfer' then
     select f.id into strict source_id from public.lab_claim_lines l join public.financial_obligations f on f.order_id=l.matched_order_id
       where l.id=p_from and f.entity_id=c.lab_id and f.entity_type='external_lab' and f.direction='payable' and f.status not in ('void','written_off')
       and (select coalesce(sum(a.allocated_amount),0) from public.payment_allocations a
         where a.obligation_id=f.id and a.payment_transaction_id=t.id and a.status='active')>=p_amount;
     select f.id into strict dest_id from public.lab_claim_lines l join public.financial_obligations f on f.order_id=l.matched_order_id
       where l.id=p_line and f.entity_id=c.lab_id and f.entity_type='external_lab' and f.direction='payable'
        and f.status not in ('void','written_off') and f.remaining_amount>=p_amount;
     perform public.move_lab_claim_order_payment(p_key,c.lab_id,t.id,source_id,dest_id,p_amount,btrim(p_reason));
   elsif p_action='reverse' and old.kind='transfer' then
     select * into strict original_move from public.lab_claim_order_transfers where event_id=old.id;
     perform public.move_lab_claim_order_payment(p_key,c.lab_id,t.id,original_move.to_obligation,original_move.from_obligation,original_move.amount,btrim(p_reason));
   end if;
 end if;
 return p_key;
end $$;
revoke all on function public.lab_claim_money(uuid,uuid,text,uuid,uuid,uuid,numeric,text,uuid) from public,anon,authenticated;
grant execute on function public.lab_claim_money(uuid,uuid,text,uuid,uuid,uuid,numeric,text,uuid) to authenticated;

create function public.lab_claim_money_view(p_claim uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare lab uuid;
begin
 if not public.can_manage_lab_claims() then raise exception 'Claims administrator required' using errcode='42501'; end if;
 select lab_id into strict lab from public.lab_claims where id=p_claim;
 return jsonb_build_object(
   'available',coalesce((select jsonb_agg(to_jsonb(q)) from (
     select t.id,t.date,t.amount,t.description from public.transactions t
     where t.entity_id=lab and t.entity_type='supplier' and t.type='expense'
       and t.category='supplier_payment' and t.status='approved' and t.amount>0
       and not exists(select 1 from public.lab_claim_payment_links p where p.payment_id=t.id)
     order by t.date desc,t.id limit 150) q),'[]'),
   'linked',coalesce((select jsonb_agg(jsonb_build_object('id',p.payment_id,'date',t.date,'amount',p.amount,
     'allocated',coalesce((select sum(a.amount) from public.lab_claim_allocation_entries a where a.payment_id=p.payment_id),0)) order by t.date)
     from public.lab_claim_payment_links p join public.transactions t on t.id=p.payment_id where p.claim_id=p_claim),'[]'),
   'allocations',coalesce((select jsonb_agg(to_jsonb(q)) from (
     select a.payment_id,a.line_id,sum(a.amount) amount from public.lab_claim_allocation_entries a
     join public.lab_claim_money_events e on e.id=a.event_id where e.claim_id=p_claim group by a.payment_id,a.line_id having sum(a.amount)>0) q),'[]'),
   'events',coalesce((select jsonb_agg(jsonb_build_object('id',e.id,'kind',e.kind,'reason',e.reason,'payload',e.payload,
        'transfer',to_jsonb(x),'occurred_at',e.occurred_at,'reversed',exists(select 1 from public.lab_claim_money_events r where r.reversal_of=e.id)) order by e.occurred_at desc)
     from public.lab_claim_money_events e left join public.lab_claim_order_transfers x on x.event_id=e.id where e.claim_id=p_claim),'[]')
 );
end $$;
revoke all on function public.lab_claim_money_view(uuid) from public,anon,authenticated;
grant execute on function public.lab_claim_money_view(uuid) to authenticated;

-- A linked payment is an attribution of an existing expense. Freeze its
-- identity and amount until the owner explicitly unlinks it.
create function public.guard_lab_claim_linked_payment()
returns trigger language plpgsql security definer set search_path='' as $$
begin
 if tg_op='UPDATE' and (new.amount,new.date,new.status,new.entity_id,new.entity_type,new.type,new.category)
    is not distinct from (old.amount,old.date,old.status,old.entity_id,old.entity_type,old.type,old.category) then return new; end if;
 if exists(select 1 from public.lab_claim_payment_links where payment_id=old.id) then
   raise exception 'Unlink the lab claim payment before changing it';
 end if;
 if tg_op='DELETE' then return old; end if;
 return new;
end $$;
create trigger guard_lab_claim_linked_payment before update or delete on public.transactions
for each row execute function public.guard_lab_claim_linked_payment();
commit;
