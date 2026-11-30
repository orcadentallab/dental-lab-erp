begin;
set local lock_timeout='5s';

create schema claim_apply_private;
revoke all on schema claim_apply_private from public,anon,authenticated;

create table claim_apply_private.guard (
 xid xid8 primary key, order_id uuid not null, lab_id uuid not null, trigger_type text
);
create table public.lab_claim_apply_events (
 id uuid primary key,
 line_id uuid not null references public.lab_claim_lines(id),
 target_order_id uuid not null references public.orders(id),
 lab_id uuid not null references public.suppliers(id),
 kind text not null check(kind in ('cost','rejection','try_in','zero','reverse')),
 effect_key text,
 request jsonb not null,
 before_state jsonb not null,
 after_state jsonb not null,
 result jsonb not null,
 reversal_of uuid unique references public.lab_claim_apply_events(id),
 actor uuid not null,
 reason text not null check(btrim(reason)<>''),
 occurred_at timestamptz not null default clock_timestamp()
);
create index on public.lab_claim_apply_events(line_id,occurred_at desc);
create index on public.lab_claim_apply_events(effect_key) where effect_key is not null;
alter table public.lab_claim_apply_events enable row level security;
revoke all on public.lab_claim_apply_events from public,anon,authenticated;
grant select on public.lab_claim_apply_events to authenticated;
create policy lab_claim_apply_admin_read on public.lab_claim_apply_events for select to authenticated
 using ((select public.can_manage_lab_claims()));

create function claim_apply_private.guard_applied_claim_line() returns trigger
language plpgsql security definer set search_path='' as $$
declare line uuid;
begin
 if tg_table_name='lab_claim_lines' then
   if new.matched_order_id is not distinct from old.matched_order_id then return new; end if;
   line:=new.id;
 else line:=new.line_id;
 end if;
 if exists(select 1 from public.lab_claim_apply_events e where e.line_id=line and e.kind<>'reverse'
   and not exists(select 1 from public.lab_claim_apply_events r where r.reversal_of=e.id)
   and not exists(select 1 from claim_apply_private.guard g where g.xid=pg_current_xact_id_if_assigned() and g.order_id=e.target_order_id)) then
   raise exception 'Reverse the applied decision before editing this line';
 end if;
 return new;
end $$;
create trigger guard_applied_review_decision before insert on public.lab_claim_decisions
 for each row execute function claim_apply_private.guard_applied_claim_line();
create trigger guard_applied_review_link before update of matched_order_id on public.lab_claim_lines
 for each row execute function claim_apply_private.guard_applied_claim_line();

-- Keep existing trigger logic, but positive payment already present for this
-- supplier never fans out across other orders during a claim operation.
do $$
declare ddl text; needle text; patch text; marker text;
begin
 select replace(pg_get_functiondef('public.apply_entity_credits_fifo(text,uuid,text,uuid)'::regprocedure),E'\r\n',E'\n') into ddl;
 marker:=case when strpos(ddl,'claim_decision_rehearsal.guard')>0 then E'BEGIN\n    IF EXISTS (SELECT 1 FROM claim_decision_rehearsal.guard' else E'BEGIN\n    FOR v_credit IN' end;
 patch:=E'BEGIN\n    IF EXISTS (SELECT 1 FROM claim_apply_private.guard WHERE xid=pg_current_xact_id_if_assigned() AND p_entity_type=\'external_lab\') THEN RETURN; END IF;\n    '||substring(marker from 11);
 if strpos(ddl,marker)=0 or length(ddl)-length(replace(ddl,marker,''))<>length(marker) then raise exception 'Unexpected FIFO signature'; end if;
 execute replace(ddl,marker,patch);

 select replace(pg_get_functiondef('public.reallocate_voided_obligation_allocations(uuid,uuid,uuid)'::regprocedure),E'\r\n',E'\n') into ddl;
 needle:=E'                \'active\',\n                p_changed_by,\n                jsonb_build_object(';
 if strpos(ddl,'claim_decision_rehearsal.guard')>0 then
   needle:=E'                CASE WHEN EXISTS (SELECT 1 FROM claim_decision_rehearsal.guard WHERE xid = pg_current_xact_id_if_assigned() AND order_id = v_old.order_id) THEN \'review\' ELSE \'active\' END,\n                p_changed_by,\n                jsonb_build_object(';
 end if;
 if strpos(ddl,needle)=0 or length(ddl)-length(replace(ddl,needle,''))<>length(needle) then raise exception 'Unexpected reallocation signature'; end if;
 patch:=E'                CASE WHEN EXISTS (SELECT 1 FROM claim_apply_private.guard WHERE xid=pg_current_xact_id_if_assigned() AND order_id=v_old.order_id AND lab_id=v_old.entity_id AND v_old.entity_type=\'external_lab\') THEN \'review\' ELSE '
   || split_part(ltrim(needle),E',\n',1) || E' END,\n                p_changed_by,\n                jsonb_build_object(';
 execute replace(ddl,needle,patch);

 select replace(pg_get_functiondef('public.sync_single_order_obligation(uuid,text,uuid,text,text,text,date,numeric,text,jsonb,uuid,boolean)'::regprocedure),E'\r\n',E'\n') into ddl;
 needle:=E'BEGIN\n    IF p_preserve_existing';
 patch:=E'BEGIN\n    IF EXISTS (SELECT 1 FROM claim_apply_private.guard WHERE xid=pg_current_xact_id_if_assigned() AND order_id=p_order_id AND (p_entity_type<>\'external_lab\' OR p_direction<>\'payable\' OR p_trigger_type IS DISTINCT FROM trigger_type OR (p_entity_id IS NOT NULL AND p_entity_id<>lab_id))) THEN RETURN; END IF;\n    IF p_preserve_existing';
 if strpos(ddl,needle)=0 or length(ddl)-length(replace(ddl,needle,''))<>length(needle) then raise exception 'Unexpected order payable sync signature'; end if;
 execute replace(ddl,needle,patch);
end $$;

create function claim_apply_private.order_state(p_order uuid,p_lab uuid) returns jsonb
language sql stable set search_path='' as $$
 select jsonb_build_object(
   'lab',o.lab_cost,'cost',o.cost,'designer',o.designer_cost,'manual',o.manual_cost,
   'rejected',o.rejected_lab_cost,'rejectedStatus',o.rejected_lab_cost_status,
   'supplier',o.supplier_id,'issue',o.issue_state,'status',o.production_status,'deliveryType',o.delivery_type,
   'original',o.original_order_id,'date',coalesce(o.accounting_delivery_date,o.actual_delivery_date,o.delivery_date,o.created_at::date),
   'payables',coalesce((select jsonb_agg(jsonb_build_object('id',f.id,'gross',f.gross_amount,'net',f.net_amount,
     'allocated',f.allocated_amount,'remaining',f.remaining_amount,'status',f.status,'trigger',f.trigger_type,'source',f.source,'date',f.trigger_date,
     'allocations',coalesce((select jsonb_agg(jsonb_build_object('id',a.id,'payment',a.payment_transaction_id,'amount',a.allocated_amount) order by a.id)
       from public.payment_allocations a where a.obligation_id=f.id and a.status='active'),'[]')) order by f.id)
     from public.financial_obligations f where f.order_id=o.id and f.entity_id=p_lab and f.entity_type='external_lab'
        and f.direction='payable' and f.status not in ('void','written_off')),'[]')
 ) from public.orders o where o.id=p_order;
$$;

create function public.preview_lab_claim_apply(p_line uuid,p_order uuid,p_kind text,p_amount numeric) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare c public.lab_claims%rowtype; l public.lab_claim_lines%rowtype;
 selected public.orders%rowtype; target public.orders%rowtype; d public.lab_claim_decisions%rowtype;
 state jsonb; mode text; old_pay jsonb; trigger_name text; gross numeric; paid numeric; future numeric; work text;
begin
 if not public.can_manage_lab_claims() then raise exception 'Claims administrator required' using errcode='42501'; end if;
 select * into strict l from public.lab_claim_lines where id=p_line;
 select * into strict c from public.lab_claims where id=l.claim_id;
 select * into d from public.lab_claim_latest_decisions where line_id=p_line;
 if p_kind not in ('cost','rejection','try_in','zero') or p_kind is null
    or p_amount is null or p_amount<0 or p_amount<>round(p_amount,2) or p_amount>=10000000000
    or (p_kind='zero' and p_amount<>0) or (p_kind='try_in' and p_amount<=0) then raise exception 'Invalid decision amount'; end if;
 select * into strict selected from public.orders where id=p_order and not coalesce(is_deleted,false);
 target:=selected;
 mode:=p_kind;
 if p_kind='rejection' and selected.original_order_id is not null then
   select * into strict target from public.orders where id=selected.original_order_id and not coalesce(is_deleted,false);
 elsif p_kind='try_in' and lower(replace(selected.delivery_type,'_',''))='tryin' and selected.supplier_id=c.lab_id and selected.original_order_id is not null then
   if not exists(select 1 from public.orders where id=selected.original_order_id and not coalesce(is_deleted,false)) then raise exception 'Try-in original missing'; end if;
   if exists(select 1 from public.financial_obligations f where f.order_id=selected.original_order_id and f.entity_id=c.lab_id
     and f.entity_type='external_lab' and f.trigger_type='manual_adjustment' and f.source='adjustment'
     and f.status not in ('void','written_off')) then raise exception 'Review the existing independent component before changing this try-in'; end if;
   mode:='try_in_order';
 end if;
 if mode in ('cost','rejection','try_in_order') and target.supplier_id is distinct from c.lab_id then raise exception 'Order belongs to another lab'; end if;
 if mode='cost' and (coalesce(target.issue_state,'none')<>'none' or target.production_status is distinct from 'final_delivered') then
   raise exception 'Use the rejection decision for returned work, or finish delivery first';
 end if;
 if mode='try_in_order' and target.production_status is distinct from 'final_delivered' then raise exception 'Finish try-in delivery first'; end if;
 if mode='rejection' and coalesce(target.issue_state,'none') not in ('redo','doctor_rejected') then raise exception 'Select the original rejected or redo order'; end if;
 if mode='try_in' then
   if selected.original_order_id is not null and lower(replace(selected.delivery_type,'_',''))='tryin' then raise exception 'Select the correct try-in supplier'; end if;
   if exists(select 1 from public.orders o where o.original_order_id=target.id and o.supplier_id=c.lab_id
     and lower(replace(o.delivery_type,'_',''))='tryin' and not coalesce(o.is_deleted,false)) then raise exception 'Select the existing separate try-in order first'; end if;
 end if;
 state:=claim_apply_private.order_state(target.id,c.lab_id);
 trigger_name:=case when mode in ('cost','try_in_order') then 'external_lab_ready'
    when mode='rejection' then 'external_lab_issue_settlement'
    when mode='try_in' then 'manual_adjustment' end;
 if (select count(*) from jsonb_array_elements(state->'payables') j where j->>'trigger'=trigger_name)>1 then raise exception 'More than one matching payable'; end if;
 select j into old_pay from jsonb_array_elements(state->'payables') j where j->>'trigger'=trigger_name;
 if mode='try_in' and old_pay is not null then raise exception 'An independent amount already exists on this order and lab'; end if;
 if mode in ('cost','rejection','try_in_order') and old_pay is not null and
   (old_pay->>'source'<>'order' or (old_pay->>'gross')::numeric<>(old_pay->>'net')::numeric) then
   raise exception 'Existing payable has a separate adjustment. Review it first';
 end if;
 if mode in ('cost','try_in_order') and target.manual_cost is not null and target.manual_cost is distinct from target.lab_cost then
   raise exception 'Existing manual cost differs from stored lab cost';
 end if;
 gross:=coalesce((old_pay->>'net')::numeric,0); paid:=coalesce((old_pay->>'allocated')::numeric,0);
 if mode='zero' then
   select coalesce(sum((j->>'net')::numeric),0),coalesce(sum((j->>'allocated')::numeric),0)
     into gross,paid from jsonb_array_elements(state->'payables') j;
   future:=gross;
 else
   future:=p_amount;
 end if;
 work:=case mode when 'zero' then null when 'try_in_order' then 'try_in' else mode end;
 if work is not null then
   work:=coalesce(case when mode='try_in_order' then target.original_order_id end,target.id)::text||':'||c.lab_id::text||':'||work;
 end if;
 return jsonb_build_object('claimId',c.id,'lineId',l.id,'targetOrderId',target.id,'caseId',target.case_id,'labId',c.lab_id,'period',c.period,
   'mode',mode,'effectKey',work,'amount',p_amount,'state',state,'latestDecision',d.id,
   'oldPayable',gross,'newPayable',future,'paid',paid,'remaining',greatest(0,future-paid),'held',greatest(0,paid-future),
   'newLab',case when mode in ('cost','try_in_order') then p_amount else target.lab_cost end,
   'newCost',case when mode in ('cost','try_in_order') then p_amount+coalesce(target.designer_cost,0) else target.cost end,
   'locked',public.lab_month_locked(c.lab_id,c.period) or (mode<>'zero' and public.lab_month_locked(c.lab_id,date_trunc('month',(state->>'date')::date)::date))
   or (old_pay is not null and public.lab_month_locked(c.lab_id,date_trunc('month',(old_pay->>'date')::date)::date)));
end $$;

create function public.apply_lab_claim_decision(p_key uuid,p_line uuid,p_order uuid,p_kind text,p_amount numeric,p_preview jsonb,p_reason text)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare e public.lab_claim_apply_events%rowtype; o public.orders%rowtype; c public.lab_claims%rowtype;
 l public.lab_claim_lines%rowtype; d public.lab_claim_decisions%rowtype;
 target uuid; args jsonb; preview jsonb; before_values jsonb; after_values jsonb; response jsonb;
 effect text; mode text; uid uuid; posting uuid; old_credits uuid[]; credit_ids jsonb; held numeric; active_payable numeric;
 old_payable_date date; order_month date; kind text;
begin
 if not public.can_manage_lab_claims() then raise exception 'Claims administrator required' using errcode='42501'; end if;
 if p_key is null or nullif(btrim(p_reason),'') is null then raise exception 'Request key and reason required'; end if;
 args:=jsonb_build_object('line',p_line,'order',p_order,'kind',p_kind,'amount',p_amount,'preview',p_preview);
 perform pg_advisory_xact_lock(hashtextextended(p_key::text,61));
 select * into e from public.lab_claim_apply_events where id=p_key;
 if found then
   if e.request is distinct from args or e.reason is distinct from btrim(p_reason) then raise exception 'Request key reused'; end if;
   return e.result;
 end if;
 select * into strict l from public.lab_claim_lines where id=p_line;
 select * into strict c from public.lab_claims where id=l.claim_id for update;
 perform public.require_lab_month_open(c.lab_id,c.period);
 select * into strict l from public.lab_claim_lines where id=p_line for update;
 if p_preview is null or p_preview->>'targetOrderId' is null then raise exception 'Open a fresh confirmation preview'; end if;
 target:=(p_preview->>'targetOrderId')::uuid;
 perform 1 from public.orders where id in (p_order,target,
    (select original_order_id from public.orders where id=p_order)) order by id for update;
 select * into strict o from public.orders where id=target;
 order_month:=date_trunc('month',coalesce(o.accounting_delivery_date,o.actual_delivery_date,o.delivery_date,o.created_at::date))::date;
 if p_kind<>'zero' then perform public.require_lab_month_open(c.lab_id,order_month); end if;
 perform 1 from public.financial_obligations f where f.order_id=o.id and f.entity_id=c.lab_id order by f.id for update;
 preview:=public.preview_lab_claim_apply(p_line,p_order,p_kind,p_amount);
 if preview is distinct from p_preview or (preview->>'locked')::boolean then raise exception 'Confirmation expired or accounting month closed'; end if;
 select * into d from public.lab_claim_latest_decisions where line_id=p_line;
 if exists(select 1 from public.lab_claim_apply_events a where a.line_id=l.id and a.kind<>'reverse'
    and not exists(select 1 from public.lab_claim_apply_events r where r.reversal_of=a.id)) then raise exception 'Reverse the current applied decision first'; end if;
 mode:=preview->>'mode';
 effect:=preview->>'effectKey';
 if effect is not null and exists(select 1 from public.lab_claim_apply_events a where a.effect_key=effect
   and not exists(select 1 from public.lab_claim_apply_events r where r.reversal_of=a.id)) then raise exception 'This work already has an applied decision'; end if;
 if mode in ('cost','try_in_order','rejection') then
   for old_payable_date in select distinct f.trigger_date from public.financial_obligations f
      where f.order_id=o.id and f.entity_type='external_lab' and f.entity_id=c.lab_id and f.direction='payable' and f.status not in ('void','written_off')
      order by 1 loop
     perform public.require_lab_month_open(c.lab_id,date_trunc('month',old_payable_date)::date);
   end loop;
 end if;
 if (select coalesce(sum(amount),0) from public.lab_claim_allocation_entries where line_id=p_line)>p_amount then
   raise exception 'Move or reverse existing claim-line allocations first';
 end if;
 if p_kind='cost' and exists(select 1 from public.lab_claim_lines x join public.lab_claims other_claim on other_claim.id=x.claim_id
    join public.lab_claim_latest_decisions a on a.line_id=x.id
    where x.id<>p_line and x.matched_order_id=o.id and other_claim.lab_id=c.lab_id and a.decided_amount>0
      and coalesce(a.details->>'costDecision','') not in ('try_in','rejection')) then raise exception 'Another accepted line uses this full order cost'; end if;
 select id into strict uid from public.users where auth_id=auth.uid() and role='admin' and is_active;
 before_values:=jsonb_build_object('order',preview->'state','decision',to_jsonb(d),'matchedOrder',l.matched_order_id,'mode',mode);
 select coalesce(array_agg(id),'{}'::uuid[]) into old_credits from public.account_credits
   where entity_type='external_lab' and entity_id=c.lab_id;
 insert into claim_apply_private.guard values(pg_current_xact_id(),target,c.lab_id,
   case when mode in ('cost','try_in_order') then 'external_lab_ready' when mode='rejection' then 'external_lab_issue_settlement' end);
 if mode in ('cost','try_in_order') then
   update public.orders set lab_cost=p_amount,cost=p_amount+coalesce(designer_cost,0),
     manual_cost=case when manual_cost is null then null else p_amount end where id=target;
 elsif mode='rejection' then
   update public.orders set rejected_lab_cost=p_amount,rejected_lab_cost_status='resolved' where id=target;
 elsif mode='try_in' then
   insert into public.financial_obligations(order_id,entity_type,entity_id,direction,trigger_type,trigger_date,due_date,gross_amount,net_amount,source,notes,metadata,created_by)
   values(target,'external_lab',c.lab_id,'payable','manual_adjustment',c.period,
    public.calculate_financial_obligation_due_date('external_lab',c.lab_id,c.period),p_amount,p_amount,'adjustment',
    'Try-in component · '||btrim(p_reason),jsonb_build_object('claimApply',p_key,'workKey',effect),uid) returning id into posting;
 end if;
 kind:=case when p_kind='zero' then 'reject' when p_amount=l.claimed_amount then 'accept' else 'adjust' end;
 update public.lab_claim_lines set matched_order_id=p_order where id=p_line;
 insert into public.lab_claim_decisions(line_id,decision,decided_amount,reason,details,decided_by)
 values(p_line,kind,p_amount,btrim(p_reason),jsonb_build_object('costDecision',p_kind,'applyId',p_key),auth.uid());
 select coalesce(sum(remaining_amount),0),coalesce(jsonb_agg(id order by id),'[]') into held,credit_ids from public.account_credits
 where entity_type='external_lab' and entity_id=c.lab_id and not(id=any(old_credits));
 if held<>(preview->>'held')::numeric or exists(select 1 from public.account_credits k left join public.financial_obligations f on f.id=k.source_obligation_id
   where k.id in(select jsonb_array_elements_text(credit_ids)::uuid) and (k.status<>'review' or f.order_id is distinct from target))
 then raise exception 'Unexpected credit effect'; end if;
 after_values:=claim_apply_private.order_state(target,c.lab_id);
 if (after_values->>'lab')::numeric is distinct from (preview->>'newLab')::numeric
   or (after_values->>'cost')::numeric is distinct from (preview->>'newCost')::numeric
   or after_values->'designer' is distinct from preview->'state'->'designer' then raise exception 'Unexpected cost effect'; end if;
 select coalesce(sum((j->>'net')::numeric),0) into active_payable from jsonb_array_elements(after_values->'payables') j;
 if active_payable is distinct from
    ((select coalesce(sum((j->>'net')::numeric),0) from jsonb_array_elements(preview->'state'->'payables') j)
        +(preview->>'newPayable')::numeric-(preview->>'oldPayable')::numeric) then raise exception 'Unexpected payable effect'; end if;
 after_values:=jsonb_build_object('order',after_values,'credits',credit_ids,'posting',posting,
    'decision',(select id from public.lab_claim_latest_decisions where line_id=p_line));
 response:=jsonb_build_object('id',p_key,'lineId',p_line,'caseId',o.case_id,'held',held,
    'remaining',(public.lab_month_statement(c.lab_id,c.period)->>'remainder')::numeric,
    'orderRemaining',(select coalesce(sum((j->>'remaining')::numeric),0) from jsonb_array_elements(after_values->'order'->'payables') j),
    'oldPayable',(preview->>'oldPayable')::numeric,'newPayable',(preview->>'newPayable')::numeric);
 insert into public.lab_claim_apply_events(id,line_id,target_order_id,lab_id,kind,effect_key,request,before_state,after_state,result,actor,reason)
 values(p_key,p_line,target,c.lab_id,p_kind,effect,args,before_values,after_values,response,auth.uid(),btrim(p_reason));
 delete from claim_apply_private.guard where xid=pg_current_xact_id();
 return response;
end $$;

-- Compensation retains the audit rows and replaces obligation identities.
-- The effective assertion compares the amount paid from each original expense,
-- all active payables, and the original order cost components.
create function claim_apply_private.effective_state(p_state jsonb) returns jsonb
language sql immutable set search_path='' as $$
 select (p_state-'payables') || jsonb_build_object('payables',coalesce((
   select jsonb_agg(x order by x::text) from (
     select (j-'id'-'allocations')||jsonb_build_object('allocations',coalesce((
       select jsonb_object_agg(payment,amount) from (
         select a->>'payment' payment,sum((a->>'amount')::numeric) amount
         from jsonb_array_elements(j->'allocations') a group by 1
       ) grouped),'{}')) x
     from jsonb_array_elements(p_state->'payables') j
   ) ordered),'[]'));
$$;

create function public.reverse_lab_claim_apply(p_key uuid,p_original uuid,p_reason text)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare e public.lab_claim_apply_events%rowtype; r public.lab_claim_apply_events%rowtype;
 c public.lab_claims%rowtype; l public.lab_claim_lines%rowtype; before_values jsonb; now_values jsonb;
 order_before jsonb; mode text; f public.financial_obligations%rowtype; credit public.account_credits%rowtype;
 uid uuid; alloc uuid; result jsonb; old_payable_date date; hold numeric;
begin
 if not public.can_manage_lab_claims() then raise exception 'Claims administrator required' using errcode='42501'; end if;
 if p_key is null or p_original is null or nullif(btrim(p_reason),'') is null then raise exception 'Request, original and reason required'; end if;
 perform pg_advisory_xact_lock(hashtextextended(p_key::text,61));
 select * into r from public.lab_claim_apply_events where id=p_key;
 if found then
   if r.reversal_of is distinct from p_original or r.reason is distinct from btrim(p_reason) then raise exception 'Request key reused'; end if;
   return r.result;
 end if;
 select * into strict e from public.lab_claim_apply_events where id=p_original and kind<>'reverse';
 select * into strict l from public.lab_claim_lines where id=e.line_id;
 select * into strict c from public.lab_claims where id=l.claim_id for update;
 select * into r from public.lab_claim_apply_events where reversal_of=e.id;
 if found then return r.result; end if;
 perform public.require_lab_month_open(c.lab_id,c.period);
 perform 1 from public.lab_claim_lines where id=e.line_id for update;
 perform 1 from public.orders where id=e.target_order_id and not coalesce(is_deleted,false) for update;
 if not found then raise exception 'Original order unavailable'; end if;
 mode:=e.before_state->>'mode';
 order_before:=e.before_state->'order';
 if mode<>'zero' then
   perform public.require_lab_month_open(c.lab_id,date_trunc('month',(order_before->>'date')::date)::date);
   for old_payable_date in select distinct (j->>'date')::date from jsonb_array_elements(order_before->'payables') j order by 1 loop
     perform public.require_lab_month_open(c.lab_id,date_trunc('month',old_payable_date)::date);
   end loop;
 end if;
 perform 1 from public.financial_obligations payable where payable.order_id=e.target_order_id and payable.entity_id=c.lab_id
    order by payable.id for update;
 now_values:=claim_apply_private.order_state(e.target_order_id,c.lab_id);
 if (mode<>'zero' and now_values is distinct from e.after_state->'order')
    or (select id from public.lab_claim_latest_decisions where line_id=l.id) is distinct from (e.after_state->>'decision')::uuid
    or (select matched_order_id from public.lab_claim_lines where id=l.id) is distinct from (e.request->>'order')::uuid then
   raise exception 'Later order, payable or review activity requires a new reversal plan';
 end if;
 if (select coalesce(sum(amount),0) from public.lab_claim_allocation_entries where line_id=l.id)
      >coalesce((e.before_state->'decision'->>'decided_amount')::numeric,0) then
   raise exception 'Reverse or move later claim allocations first';
 end if;
 select id into strict uid from public.users where auth_id=auth.uid() and role='admin' and is_active;

 insert into claim_apply_private.guard values(pg_current_xact_id(),e.target_order_id,c.lab_id,
   case when mode in ('cost','try_in_order') then 'external_lab_ready' when mode='rejection' then 'external_lab_issue_settlement' end);
 if mode in ('cost','try_in_order') then
   update public.orders set lab_cost=(order_before->>'lab')::numeric,cost=(order_before->>'cost')::numeric,
     manual_cost=(order_before->>'manual')::numeric where id=e.target_order_id;
 elsif mode='rejection' then
   update public.orders set rejected_lab_cost=(order_before->>'rejected')::numeric,
     rejected_lab_cost_status=order_before->>'rejectedStatus' where id=e.target_order_id;
 elsif mode='try_in' then
   update public.financial_obligations set status='void',notes='Reversed claim try-in · '||btrim(p_reason)
    where id=(e.after_state->>'posting')::uuid and allocated_amount=0 and status='unpaid';
   if not found then raise exception 'Try-in payable has later activity'; end if;
 end if;
 hold:=0;
 for credit in select * from public.account_credits where id in(
   select jsonb_array_elements_text(e.after_state->'credits')::uuid) order by id for update
 loop
   if credit.status<>'review' or credit.remaining_amount<>credit.amount or credit.entity_id<>c.lab_id then
     raise exception 'Credit changed after decision';
   end if;
   select * into strict f from public.financial_obligations where order_id=e.target_order_id and entity_id=c.lab_id
     and entity_type='external_lab' and direction='payable' and status not in ('void','written_off')
     and trigger_type=case when mode='rejection' then 'external_lab_issue_settlement' else 'external_lab_ready' end for update;
   if credit.amount>f.remaining_amount then raise exception 'Credit cannot be restored to its original order'; end if;
   insert into public.payment_allocations(payment_transaction_id,obligation_id,entity_type,entity_id,direction,allocated_amount,allocation_method,allocated_by,metadata)
   values(credit.source_transaction_id,f.id,'external_lab',c.lab_id,'payable',credit.amount,'correction_transfer',uid,jsonb_build_object('claimApplyReversal',p_key,'creditId',credit.id))
   returning id into alloc;
   update public.financial_obligations set allocated_amount=allocated_amount+credit.amount,
      status=case when allocated_amount+credit.amount=net_amount then 'paid' else 'partially_paid' end where id=f.id;
   update public.account_credits set status='used',remaining_amount=0 where id=credit.id;
   insert into public.allocation_events(event_type,allocation_id,transaction_id,obligation_id,credit_id,entity_type,entity_id,amount,reason,changed_by,metadata)
   values('credit_applied',alloc,credit.source_transaction_id,f.id,credit.id,'external_lab',c.lab_id,credit.amount,btrim(p_reason),uid,
     jsonb_build_object('claimApplyReversal',p_key,'automaticFifo',false));
   hold:=hold+credit.amount;
 end loop;
 if hold is distinct from (e.result->>'held')::numeric then raise exception 'Original held credits missing'; end if;
 before_values:=claim_apply_private.order_state(e.target_order_id,c.lab_id);
 if mode<>'zero' and claim_apply_private.effective_state(before_values) is distinct from claim_apply_private.effective_state(order_before) then
   raise exception 'Reversal would not restore the original active financial state';
 end if;
 update public.lab_claim_lines set matched_order_id=(e.before_state->>'matchedOrder')::uuid where id=l.id;
 insert into public.lab_claim_decisions(line_id,decision,decided_amount,reason,details,decided_by)
 values(l.id,coalesce(e.before_state->'decision'->>'decision','query'),(e.before_state->'decision'->>'decided_amount')::numeric,
    btrim(p_reason),coalesce(nullif(e.before_state->'decision'->'details','null'),'{}')||jsonb_build_object('reversalOf',e.id),auth.uid());
 result:=jsonb_build_object('id',p_key,'lineId',l.id,'caseId',e.result->>'caseId','reversalOf',e.id,'held',0,
    'orderRemaining',(select coalesce(sum((j->>'remaining')::numeric),0) from jsonb_array_elements(before_values->'payables') j),
    'remaining',(public.lab_month_statement(c.lab_id,c.period)->>'remainder')::numeric);
 insert into public.lab_claim_apply_events(id,line_id,target_order_id,lab_id,kind,request,before_state,after_state,result,reversal_of,actor,reason)
 values(p_key,l.id,e.target_order_id,c.lab_id,'reverse',jsonb_build_object('original',e.id),e.after_state,
    jsonb_build_object('order',before_values),result,e.id,auth.uid(),btrim(p_reason));
 delete from claim_apply_private.guard where xid=pg_current_xact_id();
 return result;
end $$;

create function public.get_lab_claim_applies(p_claim uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
begin
 if not public.can_manage_lab_claims() then raise exception 'Claims administrator required' using errcode='42501'; end if;
 return coalesce((select jsonb_agg(jsonb_build_object('id',e.id,'lineId',e.line_id,'kind',e.kind,'reason',e.reason,
    'occurredAt',e.occurred_at,'reversalOf',e.reversal_of,'active',e.kind<>'reverse' and not exists(
       select 1 from public.lab_claim_apply_events r where r.reversal_of=e.id),'result',e.result) order by e.occurred_at desc,e.id)
  from public.lab_claim_apply_events e join public.lab_claim_lines l on l.id=e.line_id where l.claim_id=p_claim),'[]');
end $$;

revoke all on function public.preview_lab_claim_apply(uuid,uuid,text,numeric),
 public.apply_lab_claim_decision(uuid,uuid,uuid,text,numeric,jsonb,text),
 public.reverse_lab_claim_apply(uuid,uuid,text),public.get_lab_claim_applies(uuid) from public,anon,authenticated;
grant execute on function public.preview_lab_claim_apply(uuid,uuid,text,numeric),
 public.apply_lab_claim_decision(uuid,uuid,uuid,text,numeric,jsonb,text),
 public.reverse_lab_claim_apply(uuid,uuid,text),public.get_lab_claim_applies(uuid) to authenticated;
commit;
