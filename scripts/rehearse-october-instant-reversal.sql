\set ON_ERROR_STOP on
select current_database()='postgres' and inet_server_addr() is null as local_socket \gset
\if :local_socket
\else
\quit 3
\endif
begin;
create table if not exists claim_decision_rehearsal.reversals (
    decision_key text primary key references claim_decision_rehearsal.effects(decision_key),
    reason text not null,
    actor text not null,
    occurred_at timestamptz not null default clock_timestamp(),
    payable_delta numeric not null,
    restored_obligation_id uuid
);

create or replace function claim_decision_rehearsal.reverse_october(p_key text,p_reason text)
returns text language plpgsql security invoker set search_path=pg_catalog,public,claim_decision_rehearsal
as $$
declare e effects%rowtype; o orders%rowtype; f financial_obligations%rowtype;
    c account_credits%rowtype; allocation_id uuid; restored uuid;
    old_cost numeric; old_lab numeric; delta numeric; current_sum numeric; reverse_kind text;
begin
    if nullif(btrim(p_reason),'') is null then raise exception 'Reversal reason required'; end if;
    perform pg_advisory_xact_lock(hashtext('claims-october-2026-per-order-rehearsal'));
    if exists(select 1 from reversals where decision_key=p_key) then return 'replay: 0 changes'; end if;
    select * into strict e from effects where decision_key=p_key;
    select * into strict o from public.orders where id=e.order_id and not is_deleted for update;
    old_cost := (e.before_state->>'cost')::numeric;
    old_lab := (e.before_state->>'lab')::numeric;
    delta := (e.after_state->>'payableDelta')::numeric;
    if delta=0 then
        insert into reversals(decision_key,reason,actor,payable_delta) values(p_key,p_reason,session_user,0);
        return 'confirmation reversal recorded';
    end if;
    lock table public.financial_obligations, public.payment_allocations, public.account_credits in share row exclusive mode;
    if (o.lab_cost,o.cost,o.designer_cost,o.rejected_lab_cost)
       is distinct from ((e.after_state->>'lab')::numeric,(e.after_state->>'cost')::numeric,
                         (e.after_state->>'designer')::numeric,(e.after_state->>'redo')::numeric) then
        raise exception 'Order changed after decision';
    end if;
    if exists(select 1 from public.financial_obligations payable where payable.order_id=o.id and payable.entity_id=e.supplier_id
        and payable.entity_type='external_lab' and payable.direction='payable' and payable.updated_at>e.occurred_at) then
        raise exception 'Later payable activity requires a revised reversal';
    end if;
    insert into guard values(pg_current_xact_id(),o.id);
    if e.work_key is not null then
        reverse_kind := 'try_in';
        update public.financial_obligations set status='void'
        where id=(e.after_state->>'componentObligation')::uuid and allocated_amount=0 and net_amount=delta and status='unpaid'
        returning id into strict restored;
    elsif p_key in ('october-2026:drm-6','october-2026:harmony-2-18') then
        reverse_kind := 'redo';
        update public.orders set cost=old_cost,lab_cost=old_lab,rejected_lab_cost=(e.before_state->>'redo')::numeric,
          rejected_lab_cost_status=case when p_key='october-2026:drm-6' then 'pending' else 'resolved' end
        where id=o.id;
    else
        reverse_kind := 'cost';
        update public.orders set cost=old_cost,lab_cost=old_lab where id=o.id;
        select * into strict f from public.financial_obligations where order_id=o.id and entity_id=e.supplier_id
          and entity_type='external_lab' and direction='payable' and status not in ('void','written_off') for update;
        restored := f.id;
        if delta<0 then
            if (select coalesce(sum(remaining_amount),0) from public.account_credits where status='review'
                and id in(select jsonb_array_elements_text(e.after_state->'reviewCreditIds')::uuid)) <> -delta then
                raise exception 'Held credits changed after decision';
            end if;
            for c in select * from public.account_credits where id in(
                select jsonb_array_elements_text(e.after_state->'reviewCreditIds')::uuid) order by id for update
            loop
                if c.remaining_amount<=0 or c.status<>'review' or c.entity_id<>e.supplier_id
                    or c.remaining_amount>f.remaining_amount then raise exception 'Credit cannot be restored to original scope'; end if;
                insert into public.payment_allocations(payment_transaction_id,obligation_id,entity_type,entity_id,
                  direction,allocated_amount,allocation_method,status,metadata)
                values(c.source_transaction_id,f.id,'external_lab',e.supplier_id,'payable',c.remaining_amount,
                  'correction_transfer','active',jsonb_build_object('reversalOf',p_key,'creditId',c.id))
                returning id into allocation_id;
                update public.financial_obligations set allocated_amount=allocated_amount+c.remaining_amount,
                  status=case when allocated_amount+c.remaining_amount=net_amount then 'paid' else 'partially_paid' end
                  where id=f.id returning * into f;
                update public.account_credits set remaining_amount=0,status='used' where id=c.id;
                insert into public.allocation_events(event_type,allocation_id,transaction_id,obligation_id,credit_id,
                  entity_type,entity_id,amount,reason,metadata)
                values('credit_applied',allocation_id,c.source_transaction_id,f.id,c.id,'external_lab',e.supplier_id,
                  c.remaining_amount,p_reason,jsonb_build_object('reversalOf',p_key,'automaticFifo',false));
            end loop;
        end if;
    end if;
    select coalesce(sum(net_amount),0) into current_sum from public.financial_obligations
       where order_id=o.id and entity_id=e.supplier_id and entity_type='external_lab' and direction='payable' and status not in ('void','written_off');
    if current_sum<>(e.before_state->>'payable')::numeric then raise exception 'Reversal payable mismatch'; end if;
    insert into reversals(decision_key,reason,actor,payable_delta,restored_obligation_id)
    values(p_key,p_reason,session_user,-delta,restored);
    delete from guard where xid=pg_current_xact_id();
    return reverse_kind || ': reversed';
end $$;
revoke all on function claim_decision_rehearsal.reverse_october(text,text) from public;
commit;
