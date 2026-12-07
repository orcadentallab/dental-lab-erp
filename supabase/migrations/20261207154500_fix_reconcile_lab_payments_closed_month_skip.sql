begin;
set local lock_timeout = '5s';

create or replace function claim_apply_private.lock_lab_allocation_month(p_lab uuid, p_date date) returns boolean
language plpgsql security definer set search_path = '' as $$
declare period date := date_trunc('month', p_date)::date;
begin
    if not pg_try_advisory_xact_lock(hashtextextended(p_lab::text || ':' || period::text, 37)) then
        raise exception 'حساب المعمل قيد التحديث. أعد المحاولة.' using errcode = '40001';
    end if;
    return not exists (select 1 from public.accounting_closed_months m where m.month = period);
end;
$$;
revoke all on function claim_apply_private.lock_lab_allocation_month(uuid, date) from public, anon, authenticated;

create or replace function public.preview_lab_supplier_payment(
    p_lab uuid, p_mode text, p_claim uuid, p_orders uuid[], p_cash numeric,
    p_source uuid, p_credit uuid, p_reuse numeric
) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
    v_claim public.lab_claims%rowtype;
    v_limit numeric;
    v_amount numeric;
    v_applied numeric;
    v_source_amount numeric;
    v_lines jsonb;
    v_blocked jsonb;
begin
    if not public.can_manage_lab_claims() then raise exception 'Claims administrator required' using errcode='42501'; end if;
    if not exists (select 1 from public.suppliers s where s.id=p_lab and coalesce(s.supplier_type,'external_lab')='external_lab') then
        raise exception 'المعمل غير متاح';
    end if;
    if p_cash is null or p_reuse is null or p_cash<0 or p_reuse<0
        or p_cash<>round(p_cash,2) or p_reuse<>round(p_reuse,2)
        or p_cash+p_reuse<=0 or p_cash+p_reuse>=10000000000
        or (p_source is null) is distinct from (p_reuse=0)
        or (p_credit is not null and p_source is null) then
        raise exception 'راجع مبلغ السداد والرصيد المستخدم';
    end if;
    if p_mode is null or p_mode not in ('general','claim','orders')
        or (p_claim is not null) is distinct from (p_mode='claim')
        or (coalesce(cardinality(p_orders),0)>0) is distinct from (p_mode='orders') then
        raise exception 'اختر طريقة السداد والمطالبة أو الأوردرات';
    end if;
    if p_source is not null then
        select s.available into v_source_amount from claim_apply_private.lab_directed_sources(p_lab) s
        where s.payment_id=p_source and s.credit_id is not distinct from p_credit;
        if coalesce(v_source_amount,0)<p_reuse then raise exception 'الرصيد المتاح اتغير؛ أعد المعاينة'; end if;
    end if;
    if p_mode='claim' then
        select c.* into v_claim from public.lab_claims c
        where c.id=p_claim and c.lab_id=p_lab and c.status='reviewed' and claim_apply_private.case_claim_in_use(c.id);
        if not found then raise exception 'اختر مطالبة تمت مراجعتها لهذا المعمل'; end if;
        v_limit:=claim_apply_private.lab_directed_claim_remaining(p_lab,v_claim.period);
        if v_limit=0 then raise exception 'المطالبة مسددة بالكامل'; end if;
    elsif p_mode='orders' and exists (
        select 1 from unnest(p_orders) selected(id)
        where not exists (
            select 1 from public.orders o
            join public.financial_obligations f on f.order_id=o.id
            where o.id=selected.id and o.supplier_id=p_lab and not coalesce(o.is_deleted,false)
              and o.production_status='final_delivered'
              and coalesce(o.accounting_delivery_date,o.actual_delivery_date) is not null
              and f.entity_id=p_lab and f.entity_type='external_lab' and f.direction='payable'
              and f.status in ('unpaid','partially_paid') and f.remaining_amount>0
        )
    ) then
        raise exception 'أحد الأوردرات المختارة لم يعد مستحقًا لهذا المعمل';
    end if;
    v_amount:=least(p_cash+p_reuse,coalesce(v_limit,p_cash+p_reuse));

    with accepted_lines as (
        select l.matched_order_id as order_id,
            case when d.decision in ('accept','adjust') then d.decided_amount
                 when (d.id is null or (d.decision='query' and d.reason='تم تغيير الربط؛ راجع المبلغ المقبول مرة أخرى'))
                     and public.lab_claim_link_has_equal_cost(l.id) then l.claimed_amount
                 else 0 end as accepted
        from public.lab_claim_lines l
        left join public.lab_claim_latest_decisions d on d.line_id=l.id
        where l.claim_id=p_claim and l.raw_text->>'voidAtSource' is distinct from 'true'
          and l.matched_order_id is not null
    ), accepted_orders as (
        select order_id,sum(accepted) as accepted
        from accepted_lines where accepted>0 group by order_id
    ), candidates as (
        select f.id,f.order_id,coalesce(o.case_id,'تسوية معمل') as label,f.trigger_date,f.due_date,f.remaining_amount,
            case when f.order_id is null then f.trigger_date
                 else coalesce(o.accounting_delivery_date,o.actual_delivery_date) end as work_date,
            exists (select 1 from public.accounting_closed_months m where m.month=date_trunc('month',f.trigger_date)::date)
                as locked,
            case when p_mode='claim' then greatest(a.accepted-coalesce((
                select sum(g.allocated_amount) from public.financial_obligations g
                where g.order_id=f.order_id and g.entity_id=p_lab and g.entity_type='external_lab'
                  and g.direction='payable' and g.status not in ('void','written_off')
            ),0),0) end as order_cap
        from public.financial_obligations f
        left join public.orders o on o.id=f.order_id
        left join accepted_orders a on a.order_id=f.order_id
        where f.entity_id=p_lab and f.entity_type='external_lab' and f.direction='payable'
          and f.status in ('unpaid','partially_paid') and f.remaining_amount>0
          and (p_mode='general' or (p_mode='orders' and f.order_id=any(p_orders)) or (p_mode='claim' and a.order_id is not null))
          and (f.order_id is null or (o.supplier_id=p_lab and not coalesce(o.is_deleted,false)
              and o.production_status='final_delivered'))
    ), capped as (
        select c.*,case when c.order_cap is null then c.remaining_amount
            else least(c.remaining_amount,greatest(c.order_cap-coalesce(sum(c.remaining_amount) over (
                partition by c.order_id order by c.trigger_date,c.due_date,c.id
                rows between unbounded preceding and 1 preceding
            ),0),0)) end as cap
        from candidates c
    ), ranked as (
        select c.*,coalesce(sum(c.cap) over ordered,0) as prior,
            coalesce(bool_or(c.locked or c.work_date is null) over ordered,false) as prior_block
        from capped c where c.cap>0
        window ordered as (order by c.work_date nulls last,c.trigger_date,c.due_date,c.id
            rows between unbounded preceding and 1 preceding)
    ), allocations as (
        select r.*, least(r.cap,greatest(v_amount-r.prior,0)) as amount
        from ranked r where not r.prior_block and not r.locked and r.work_date is not null and v_amount>r.prior
    )
    select coalesce((select jsonb_agg(jsonb_build_object('id',a.id,'orderId',a.order_id,'label',a.label,
                'date',a.work_date,'amount',a.amount,'remaining',a.remaining_amount-a.amount)
                order by a.work_date,a.trigger_date,a.due_date,a.id) from allocations a),'[]'::jsonb),
           coalesce((select sum(a.amount) from allocations a),0),
           (select jsonb_build_object('label',r.label,'date',r.work_date,
                'reason',case when r.locked then 'locked' else 'missing_delivery' end)
            from ranked r where not r.prior_block and (r.locked or r.work_date is null) and v_amount>r.prior
            order by r.work_date nulls last,r.trigger_date,r.due_date,r.id limit 1)
    into v_lines,v_applied,v_blocked;

    return jsonb_build_object('allocations',v_lines,'applied',v_applied,'reused',least(p_reuse,v_applied),
        'unallocated',p_cash-greatest(v_applied-p_reuse,0),'blocked',v_blocked);
end;
$$;

CREATE OR REPLACE FUNCTION claim_apply_private.reconcile_lab_payments(
    p_lab UUID,
    p_actor UUID,
    p_return_plan BOOLEAN DEFAULT FALSE
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    payment RECORD;
    source RECORD;
    payable RECORD;
    amount_to_apply NUMERIC;
    source_remaining NUMERIC;
    payment_remaining NUMERIC;
    allocation UUID;
    plan JSONB := '[]'::jsonb;
BEGIN
    IF NOT claim_apply_private.is_lab_account(p_lab) OR NOT EXISTS (
        SELECT 1 FROM public.financial_obligations f
        WHERE f.entity_type = 'external_lab' AND f.entity_id = p_lab AND f.direction = 'payable'
            AND f.status IN ('unpaid', 'partially_paid') AND f.remaining_amount > 0
    ) THEN
        RETURN plan;
    END IF;

    IF NOT pg_try_advisory_xact_lock(hashtextextended(p_lab::text, 60412)) THEN
        RAISE EXCEPTION 'حساب المعمل قيد التحديث. أعد المحاولة.' USING ERRCODE = '40001';
    END IF;

    FOR payment IN
        SELECT t.id, t.amount, t.date
        FROM public.transactions t
        WHERE t.entity_id = p_lab AND t.entity_type = 'supplier' AND t.type = 'expense'
            AND t.category = 'supplier_payment' AND t.amount > 0
            AND (t.status IN ('approved', 'settled') OR (t.status IS NULL AND t.is_approved))
            AND NOT EXISTS (SELECT 1 FROM public.lab_claim_payment_links l WHERE l.payment_id = t.id)
            AND NOT claim_apply_private.payment_has_directed_history(t.id)
            AND NOT EXISTS (
                SELECT 1 FROM public.financial_exception_reviews r
                WHERE r.transaction_id = t.id AND (
                    r.status = 'in_review' OR (r.status = 'open' AND (
                        r.review_type <> 'supplier_overpayment' OR r.metadata->>'automaticFifo' IS DISTINCT FROM 'true'
                    ))
                )
            )
            AND t.amount > coalesce((
                SELECT sum(a.allocated_amount) FROM public.payment_allocations a
                WHERE a.payment_transaction_id = t.id AND a.status = 'active'
            ), 0) + coalesce((
                SELECT sum(CASE WHEN c.status = 'refunded' THEN c.amount ELSE c.remaining_amount END)
                FROM public.account_credits c WHERE c.source_transaction_id = t.id
                    AND c.status IN ('review', 'refunded')
            ), 0)
        ORDER BY t.date, t.created_at, t.id
        FOR NO KEY UPDATE OF t NOWAIT
    LOOP
        IF EXISTS (SELECT 1 FROM public.lab_claim_payment_links l WHERE l.payment_id = payment.id) THEN
            CONTINUE;
        END IF;

        FOR source IN
            SELECT c.id, c.remaining_amount AS balance
            FROM public.account_credits c
            WHERE c.source_transaction_id = payment.id AND c.entity_type = 'external_lab'
                AND c.entity_id = p_lab AND c.status = 'active' AND c.remaining_amount > 0
            UNION ALL
            SELECT NULL, greatest(0, payment.amount
                - coalesce((SELECT sum(a.allocated_amount) FROM public.payment_allocations a
                    WHERE a.payment_transaction_id = payment.id AND a.status = 'active'), 0)
                - coalesce((SELECT sum(CASE WHEN c.status = 'refunded' THEN c.amount ELSE c.remaining_amount END)
                    FROM public.account_credits c WHERE c.source_transaction_id = payment.id
                        AND c.status IN ('active', 'review', 'refunded')), 0))
            ORDER BY id NULLS LAST
        LOOP
            source_remaining := source.balance;
            IF source.id IS NOT NULL THEN
                SELECT c.remaining_amount INTO source_remaining
                FROM public.account_credits c
                WHERE c.id = source.id AND c.status = 'active'
                FOR NO KEY UPDATE NOWAIT;
                source_remaining := least(coalesce(source_remaining, 0), greatest(0, payment.amount
                    - coalesce((SELECT sum(a.allocated_amount) FROM public.payment_allocations a
                        WHERE a.payment_transaction_id = payment.id AND a.status = 'active'), 0)
                    - coalesce((SELECT sum(CASE WHEN c.status = 'refunded' THEN c.amount ELSE c.remaining_amount END)
                        FROM public.account_credits c WHERE c.source_transaction_id = payment.id
                            AND c.status IN ('review', 'refunded')), 0)));
            END IF;
            IF coalesce(source_remaining, 0) <= 0 THEN CONTINUE; END IF;

            FOR payable IN
                SELECT
                    f.id,
                    f.order_id,
                    f.trigger_date,
                    f.remaining_amount,
                    coalesce(o.case_id, 'ADJ-' || left(adj.id::text, 8)) AS case_id,
                    dates.work_date
                FROM public.financial_obligations f
                LEFT JOIN public.orders o ON o.id = f.order_id
                LEFT JOIN public.adjustments adj ON adj.id = f.adjustment_id
                CROSS JOIN LATERAL (
                    SELECT CASE WHEN f.order_id IS NULL THEN f.trigger_date
                                WHEN o.production_status='final_delivered' and not coalesce(o.is_deleted,false)
                                THEN coalesce(o.accounting_delivery_date,o.actual_delivery_date) END AS work_date
                ) dates
                WHERE f.entity_type = 'external_lab' AND f.entity_id = p_lab AND f.direction = 'payable'
                    AND f.status IN ('unpaid', 'partially_paid') AND f.remaining_amount > 0
                ORDER BY dates.work_date NULLS LAST, f.trigger_date, f.due_date, f.id
                FOR NO KEY UPDATE OF f NOWAIT
            LOOP
                EXIT WHEN source_remaining <= 0;
                EXIT WHEN payable.work_date IS NULL;
                IF NOT claim_apply_private.lock_lab_allocation_month(p_lab, payable.trigger_date) THEN CONTINUE; END IF;
                amount_to_apply := least(source_remaining, payable.remaining_amount);
                INSERT INTO public.payment_allocations (
                    payment_transaction_id, obligation_id, entity_type, entity_id, direction,
                    allocated_amount, allocation_method, allocated_by, metadata
                ) VALUES (
                    payment.id, payable.id, 'external_lab', p_lab, 'payable', amount_to_apply,
                    CASE WHEN source.id IS NOT NULL THEN 'credit_auto_apply' ELSE 'fifo' END,
                    p_actor, jsonb_strip_nulls(jsonb_build_object('source', 'lab_payment_reconciliation', 'creditId', source.id))
                ) RETURNING id INTO allocation;

                UPDATE public.financial_obligations
                SET allocated_amount = allocated_amount + amount_to_apply,
                    status = CASE WHEN allocated_amount + amount_to_apply = net_amount THEN 'paid' ELSE 'partially_paid' END
                WHERE id = payable.id;

                IF source.id IS NOT NULL THEN
                    UPDATE public.account_credits
                    SET remaining_amount = remaining_amount - amount_to_apply,
                        status = CASE WHEN remaining_amount = amount_to_apply THEN 'used' ELSE 'active' END
                    WHERE id = source.id;
                END IF;
                INSERT INTO public.allocation_events (
                    event_type, allocation_id, transaction_id, obligation_id, credit_id,
                    entity_type, entity_id, amount, changed_by, reason
                ) VALUES (
                    CASE WHEN source.id IS NULL THEN 'allocation_created' ELSE 'credit_applied' END,
                    allocation, payment.id, payable.id, source.id, 'external_lab', p_lab,
                    amount_to_apply, p_actor, 'External lab payment reconciliation'
                );
                source_remaining := source_remaining - amount_to_apply;
                IF p_return_plan THEN
                    plan := plan || jsonb_build_array(jsonb_build_object(
                        'paymentId', payment.id, 'paymentDate', payment.date,
                        'obligationId', payable.id, 'orderId', payable.order_id,
                        'caseId', payable.case_id, 'amount', amount_to_apply, 'creditId', source.id
                    ));
                END IF;
            END LOOP;
        END LOOP;

        payment_remaining := claim_apply_private.lab_payment_available(payment.id, payment.amount);
        UPDATE public.financial_exception_reviews
        SET amount = payment_remaining,
            status = CASE WHEN payment_remaining = 0 THEN 'resolved' ELSE status END,
            resolved_at = CASE WHEN payment_remaining = 0 THEN clock_timestamp() ELSE resolved_at END,
            resolved_by = CASE WHEN payment_remaining = 0 THEN p_actor ELSE resolved_by END,
            resolution_notes = CASE WHEN payment_remaining = 0 THEN 'External lab payment reconciled' ELSE resolution_notes END
        WHERE transaction_id = payment.id AND review_type = 'supplier_overpayment' AND status = 'open'
            AND metadata->>'automaticFifo' = 'true';
    END LOOP;
    RETURN plan;
END;
$$;

commit;
