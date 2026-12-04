begin;
set local lock_timeout = '5s';

alter function public.prevent_active_allocation_to_void_obligation()
    set search_path = pg_catalog, public, pg_temp;

create function claim_apply_private.is_lab_account(p_lab uuid) returns boolean
language sql stable security definer set search_path = '' as $$
    select exists (
        select 1 from public.suppliers
        where id = p_lab and coalesce(supplier_type, 'external_lab') = 'external_lab'
    );
$$;

create or replace function claim_apply_private.lab_payment_available(p_payment uuid, p_total numeric) returns numeric
language sql stable set search_path = '' as $$
    select case when exists (
        select 1 from public.lab_claim_payment_links where payment_id = p_payment
    ) or exists (
        select 1 from public.financial_exception_reviews r
        where r.transaction_id = p_payment and (
            r.status = 'in_review' or (r.status = 'open' and (
                r.review_type <> 'supplier_overpayment' or r.metadata->>'automaticFifo' is distinct from 'true'
            ))
        )
    ) then 0 else greatest(p_total
        - coalesce((select sum(a.allocated_amount) from public.payment_allocations a
            where a.payment_transaction_id = p_payment and a.status = 'active'), 0)
        - coalesce((select sum(case when c.status = 'refunded' then c.amount else c.remaining_amount end)
            from public.account_credits c where c.source_transaction_id = p_payment
                and c.status in ('active', 'review', 'refunded')), 0)
    , 0) end;
$$;

-- Return protected months without waiting for a concurrent close or claim operation.
create function claim_apply_private.lock_lab_allocation_month(p_lab uuid, p_date date) returns boolean
language plpgsql security definer set search_path = '' as $$
declare period date := date_trunc('month', p_date)::date;
begin
    if not pg_try_advisory_xact_lock(hashtextextended(p_lab::text || ':' || period::text, 37)) then
        raise exception 'حساب المعمل قيد التحديث. أعد المحاولة.' using errcode = '40001';
    end if;
    return not public.lab_month_locked(p_lab, period);
end;
$$;

create function claim_apply_private.reconcile_lab_payments(p_lab uuid, p_actor uuid, p_return_plan boolean default false) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    payment record;
    source record;
    payable record;
    amount_to_apply numeric;
    source_remaining numeric;
    payment_remaining numeric;
    allocation uuid;
    plan jsonb := '[]';
begin
    if not claim_apply_private.is_lab_account(p_lab) or not exists (
        select 1 from public.financial_obligations f
        where f.entity_type = 'external_lab' and f.entity_id = p_lab and f.direction = 'payable'
            and f.status in ('unpaid', 'partially_paid') and f.remaining_amount > 0
            and not public.lab_month_locked(p_lab, date_trunc('month', f.trigger_date)::date)
    ) then
        return plan;
    end if;

    if not pg_try_advisory_xact_lock(hashtextextended(p_lab::text, 60412)) then
        raise exception 'حساب المعمل قيد التحديث. أعد المحاولة.' using errcode = '40001';
    end if;

    for payment in
        select t.id, t.amount, t.date
        from public.transactions t
        where t.entity_id = p_lab and t.entity_type = 'supplier' and t.type = 'expense'
            and t.category = 'supplier_payment' and t.amount > 0
            and (t.status in ('approved', 'settled') or (t.status is null and t.is_approved))
            and not exists (select 1 from public.lab_claim_payment_links l where l.payment_id = t.id)
            and not exists (
                select 1 from public.financial_exception_reviews r
                where r.transaction_id = t.id and (
                    r.status = 'in_review' or (r.status = 'open' and (
                        r.review_type <> 'supplier_overpayment' or r.metadata->>'automaticFifo' is distinct from 'true'
                    ))
                )
            )
            and t.amount > coalesce((
                select sum(a.allocated_amount) from public.payment_allocations a
                where a.payment_transaction_id = t.id and a.status = 'active'
            ), 0) + coalesce((
                select sum(case when c.status = 'refunded' then c.amount else c.remaining_amount end)
                from public.account_credits c where c.source_transaction_id = t.id
                    and c.status in ('review', 'refunded')
            ), 0)
        order by t.date, t.created_at, t.id
        for no key update of t nowait
    loop
        -- An unused advance can carry into an open month. Its original cash entry stays intact.
        if exists (select 1 from public.lab_claim_payment_links l where l.payment_id = payment.id) then
            continue;
        end if;

        for source in
            select c.id, c.remaining_amount as balance
            from public.account_credits c
            where c.source_transaction_id = payment.id and c.entity_type = 'external_lab'
                and c.entity_id = p_lab and c.status = 'active' and c.remaining_amount > 0
            union all
            select null, greatest(0, payment.amount
                - coalesce((select sum(a.allocated_amount) from public.payment_allocations a
                    where a.payment_transaction_id = payment.id and a.status = 'active'), 0)
                - coalesce((select sum(case when c.status = 'refunded' then c.amount else c.remaining_amount end)
                    from public.account_credits c where c.source_transaction_id = payment.id
                        and c.status in ('active', 'review', 'refunded')), 0))
            order by id nulls last
        loop
            source_remaining := source.balance;
            if source.id is not null then
                select c.remaining_amount into source_remaining
                from public.account_credits c
                where c.id = source.id and c.status = 'active'
                for no key update nowait;
                source_remaining := least(coalesce(source_remaining, 0), greatest(0, payment.amount
                    - coalesce((select sum(a.allocated_amount) from public.payment_allocations a
                        where a.payment_transaction_id = payment.id and a.status = 'active'), 0)
                    - coalesce((select sum(case when c.status = 'refunded' then c.amount else c.remaining_amount end)
                        from public.account_credits c where c.source_transaction_id = payment.id
                            and c.status in ('review', 'refunded')), 0)));
            end if;
            if coalesce(source_remaining, 0) <= 0 then continue; end if;

            for payable in
                select f.id, f.order_id, f.trigger_date, f.remaining_amount, o.case_id
                from public.financial_obligations f
                join public.orders o on o.id = f.order_id
                where f.entity_type = 'external_lab' and f.entity_id = p_lab and f.direction = 'payable'
                    and f.status in ('unpaid', 'partially_paid') and f.remaining_amount > 0
                    and not public.lab_month_locked(p_lab, date_trunc('month', f.trigger_date)::date)
                order by f.due_date, f.trigger_date, f.created_at, f.id
                for no key update of f nowait
            loop
                exit when source_remaining <= 0;
                if not claim_apply_private.lock_lab_allocation_month(p_lab, payable.trigger_date) then continue; end if;
                amount_to_apply := least(source_remaining, payable.remaining_amount);
                insert into public.payment_allocations (
                    payment_transaction_id, obligation_id, entity_type, entity_id, direction,
                    allocated_amount, allocation_method, allocated_by, metadata
                ) values (
                    payment.id, payable.id, 'external_lab', p_lab, 'payable', amount_to_apply,
                    case when source.id is not null then 'credit_auto_apply' else 'fifo' end,
                    p_actor, jsonb_strip_nulls(jsonb_build_object('source', 'lab_payment_reconciliation', 'creditId', source.id))
                ) returning id into allocation;

                update public.financial_obligations
                set allocated_amount = allocated_amount + amount_to_apply,
                    status = case when allocated_amount + amount_to_apply = net_amount then 'paid' else 'partially_paid' end
                where id = payable.id;

                if source.id is not null then
                    update public.account_credits
                    set remaining_amount = remaining_amount - amount_to_apply,
                        status = case when remaining_amount = amount_to_apply then 'used' else 'active' end
                    where id = source.id;
                end if;
                insert into public.allocation_events (
                    event_type, allocation_id, transaction_id, obligation_id, credit_id,
                    entity_type, entity_id, amount, changed_by, reason
                ) values (
                    case when source.id is null then 'allocation_created' else 'credit_applied' end,
                    allocation, payment.id, payable.id, source.id, 'external_lab', p_lab,
                    amount_to_apply, p_actor, 'External lab payment reconciliation'
                );
                source_remaining := source_remaining - amount_to_apply;
                if p_return_plan then
                    plan := plan || jsonb_build_array(jsonb_build_object(
                        'paymentId', payment.id, 'paymentDate', payment.date,
                        'obligationId', payable.id, 'orderId', payable.order_id,
                        'caseId', payable.case_id, 'amount', amount_to_apply, 'creditId', source.id
                    ));
                end if;
            end loop;
        end loop;

        payment_remaining := claim_apply_private.lab_payment_available(payment.id, payment.amount);
        update public.financial_exception_reviews
        set amount = payment_remaining,
            status = case when payment_remaining = 0 then 'resolved' else status end,
            resolved_at = case when payment_remaining = 0 then clock_timestamp() else resolved_at end,
            resolved_by = case when payment_remaining = 0 then p_actor else resolved_by end,
            resolution_notes = case when payment_remaining = 0 then 'External lab payment reconciled' else resolution_notes end
        where transaction_id = payment.id and review_type = 'supplier_overpayment' and status = 'open'
            and metadata->>'automaticFifo' = 'true';
    end loop;
    return plan;
end;
$$;

create function public.preview_lab_payment_reconciliation(p_lab uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare plan jsonb;
begin
    if not public.can_manage_lab_claims() then raise exception 'Forbidden' using errcode = '42501'; end if;
    begin
        plan := claim_apply_private.reconcile_lab_payments(p_lab, public.get_my_user_id(), true);
        -- Roll back the simulated allocation while retaining its plan in the local variable.
        raise sqlstate 'ZX001';
    exception when sqlstate 'ZX001' then
        return plan;
    end;
end;
$$;

create function public.apply_lab_payment_reconciliation(p_lab uuid, p_expected jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare plan jsonb;
begin
    if not public.can_manage_lab_claims() then raise exception 'Forbidden' using errcode = '42501'; end if;
    plan := claim_apply_private.reconcile_lab_payments(p_lab, public.get_my_user_id(), true);
    if plan is distinct from p_expected then
        raise exception 'التخصيصات المتاحة اتغيرت. افتح المعاينة مرة تانية.';
    end if;
    return plan;
end;
$$;

-- External lab allocation runs against the final state of an order correction.
-- Other payable accounts keep their original approval and credit triggers.
do $$
declare definition text;
declare anchor text := 'AND NOT EXISTS (SELECT 1 FROM public.suppliers s WHERE s.id=NEW.entity_id AND s.supplier_type=''courier'')';
begin
    definition := pg_get_functiondef('public.allocate_approved_payable_payment_trigger()'::regprocedure);
    if strpos(definition, anchor) = 0 then raise exception 'Unexpected payable approval trigger'; end if;
    execute replace(definition, anchor, anchor || $body$ AND NOT EXISTS (
        SELECT 1 FROM public.suppliers s WHERE s.id = NEW.entity_id
            AND coalesce(s.supplier_type, 'external_lab') = 'external_lab'
    )$body$);

    definition := replace(pg_get_functiondef('public.apply_entity_credits_fifo(text,uuid,text,uuid)'::regprocedure), E'\r\n', E'\n');
    anchor := E'BEGIN\n    IF EXISTS (SELECT 1 FROM claim_apply_private.guard';
    if strpos(definition, anchor) = 0 then raise exception 'Unexpected payable credit function'; end if;
    execute replace(definition, anchor, $body$BEGIN
    IF p_entity_type = 'external_lab' AND EXISTS (
        SELECT 1 FROM public.suppliers s WHERE s.id = p_entity_id
            AND coalesce(s.supplier_type, 'external_lab') = 'external_lab'
    ) THEN RETURN; END IF;
    IF EXISTS (SELECT 1 FROM claim_apply_private.guard$body$);

    definition := pg_get_functiondef('public.lab_case_reconciliation(uuid,date,boolean)'::regprocedure);
    anchor := 'jsonb_agg(to_jsonb(o) order by work_date,case_id)';
    if strpos(definition, anchor) = 0 then raise exception 'Unexpected case reconciliation response'; end if;
    definition := replace(definition, anchor, $body$jsonb_agg(to_jsonb(o) || jsonb_build_object(
        'payment_allocations', coalesce((
            select jsonb_agg(jsonb_build_object('payment_id', applied.payment_id, 'amount', applied.amount)
                order by applied.payment_id)
            from (
                select a.payment_transaction_id as payment_id, sum(a.allocated_amount) as amount
                from public.payment_allocations a
                join public.financial_obligations f on f.id = a.obligation_id
                where f.order_id = o.id and f.entity_id = o.lab_id and f.entity_type = 'external_lab'
                    and f.direction = 'payable' and f.status not in ('void', 'written_off') and a.status = 'active'
                group by a.payment_transaction_id
            ) applied
        ), '[]')) order by work_date,case_id)$body$);
    anchor := 't.date>=start_date and t.date<case when p_history then end_date else end_date+interval ''1 month'' end';
    if strpos(definition, anchor) = 0 then raise exception 'Unexpected reconciliation payment period'; end if;
    execute replace(definition, anchor, $body$
        (t.date>=start_date and t.date<end_date)
        or (not p_history and t.date>=end_date and t.date<end_date+interval '1 month'
            and claim_apply_private.lab_payment_available(t.id,t.amount)>0
            and exists (select 1 from work o where o.remaining>0))$body$);
end;
$$;

create function claim_apply_private.reconcile_lab_payment_change() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
    perform claim_apply_private.reconcile_lab_payments(new.entity_id, public.get_my_user_id());
    return null;
end;
$$;

create function public.lab_auto_allocation_allowed(p_lab uuid) returns boolean
language sql volatile security definer set search_path = '' as $$
    select not exists (
        select 1 from claim_apply_private.guard g
        where g.lab_id = p_lab and g.xid = pg_current_xact_id_if_assigned()
    );
$$;

create constraint trigger reconcile_lab_payment_change
after insert or update of status, is_approved, amount, date, entity_id, type, category on public.transactions
deferrable initially deferred for each row
when (new.entity_type = 'supplier' and new.type = 'expense' and new.category = 'supplier_payment'
    and (new.status in ('approved', 'settled') or (new.status is null and new.is_approved)))
execute function claim_apply_private.reconcile_lab_payment_change();

create constraint trigger reconcile_lab_payable_insert
after insert on public.financial_obligations
deferrable initially deferred for each row
when (new.entity_type = 'external_lab' and new.direction = 'payable'
    and new.status in ('unpaid', 'partially_paid') and new.remaining_amount > 0
    and public.lab_auto_allocation_allowed(new.entity_id))
execute function claim_apply_private.reconcile_lab_payment_change();

create constraint trigger reconcile_lab_payable_change
after update on public.financial_obligations
deferrable initially deferred for each row
when (new.entity_type = 'external_lab' and new.direction = 'payable'
    and new.status in ('unpaid', 'partially_paid') and new.remaining_amount > 0
    and (new.remaining_amount > old.remaining_amount or new.entity_id is distinct from old.entity_id
        or new.trigger_date is distinct from old.trigger_date
        or old.status not in ('unpaid', 'partially_paid'))
    and public.lab_auto_allocation_allowed(new.entity_id))
execute function claim_apply_private.reconcile_lab_payment_change();

create constraint trigger reconcile_lab_credit_change
after insert or update of status, remaining_amount on public.account_credits
deferrable initially deferred for each row
when (new.entity_type = 'external_lab' and new.status = 'active'
    and new.remaining_amount > 0 and new.source_transaction_id is not null
    and public.lab_auto_allocation_allowed(new.entity_id))
execute function claim_apply_private.reconcile_lab_payment_change();

-- Constraint WHEN expressions run under the statement's role.
grant execute on function public.lab_auto_allocation_allowed(uuid) to authenticated, service_role, postgres;
revoke all on function public.lab_auto_allocation_allowed(uuid) from public, anon;
revoke all on function claim_apply_private.is_lab_account(uuid),
    claim_apply_private.lock_lab_allocation_month(uuid, date),
    claim_apply_private.reconcile_lab_payments(uuid, uuid, boolean), claim_apply_private.reconcile_lab_payment_change()
from public, anon, authenticated;
revoke all on function public.preview_lab_payment_reconciliation(uuid), public.apply_lab_payment_reconciliation(uuid, jsonb)
from public, anon;
grant execute on function public.preview_lab_payment_reconciliation(uuid), public.apply_lab_payment_reconciliation(uuid, jsonb)
to authenticated;

commit;
