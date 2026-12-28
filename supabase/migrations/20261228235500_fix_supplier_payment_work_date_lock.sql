begin;
set local lock_timeout = '5s';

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
            dates.work_date,
            dates.work_date is not null and exists (
                select 1 from public.accounting_closed_months m
                where m.month=date_trunc('month',dates.work_date)::date
            ) as locked,
            case when p_mode='claim' then greatest(a.accepted-coalesce((
                select sum(g.allocated_amount) from public.financial_obligations g
                where g.order_id=f.order_id and g.entity_id=p_lab and g.entity_type='external_lab'
                  and g.direction='payable' and g.status not in ('void','written_off')
            ),0),0) end as order_cap
        from public.financial_obligations f
        left join public.orders o on o.id=f.order_id
        left join accepted_orders a on a.order_id=f.order_id
        cross join lateral (
            select case when f.order_id is null then f.trigger_date
                        else coalesce(o.accounting_delivery_date,o.actual_delivery_date) end as work_date
        ) dates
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

create or replace function public.record_lab_supplier_payment(
    p_key uuid, p_lab uuid, p_mode text, p_claim uuid, p_orders uuid[], p_cash numeric,
    p_source uuid, p_credit uuid, p_reuse numeric, p_date date, p_cashbox uuid, p_description text,
    p_fee numeric, p_preview jsonb
) returns jsonb language plpgsql security definer set search_path='' as $$
declare
    v_actor uuid;
    v_request jsonb;
    v_previous claim_apply_private.lab_directed_payment_requests%rowtype;
    v_plan jsonb;
    v_payment uuid;
    v_result jsonb;
    v_credit_left numeric;
    v_reused numeric;
    v_slice numeric;
    v_piece jsonb;
    v_obligation uuid;
    v_allocation uuid;
    v_month date;
    v_source record;
    v_held uuid;
begin
    if not public.can_manage_lab_claims() then raise exception 'Claims administrator required' using errcode='42501'; end if;
    if p_key is null or p_preview is null then raise exception 'راجع المعاينة قبل الحفظ'; end if;
    select u.id into strict v_actor from public.users u where u.auth_id=auth.uid() and u.role='admin' and u.is_active;
    v_request:=jsonb_build_array(p_lab,p_mode,p_claim,p_orders,p_cash,p_source,p_credit,p_reuse,p_date,p_cashbox,p_description,p_fee,p_preview);
    perform pg_advisory_xact_lock(hashtextextended(p_key::text,149));
    select * into v_previous from claim_apply_private.lab_directed_payment_requests where id=p_key;
    if found then
        if (v_previous.actor,v_previous.request) is distinct from (v_actor,v_request) then
            raise exception 'طلب السداد اتغير؛ أعد المعاينة';
        end if;
        return v_previous.result;
    end if;
    if not pg_try_advisory_xact_lock(hashtextextended(p_lab::text,60412)) then
        raise exception 'حساب المعمل قيد التحديث. أعد المحاولة.' using errcode='40001';
    end if;
    if p_cash>0 and (
        p_date is null or not isfinite(p_date) or p_date>(statement_timestamp() at time zone 'Africa/Cairo')::date
        or not exists(select 1 from public.cashboxes b where b.id=p_cashbox and b.is_active)
    ) then raise exception 'اختر تاريخ التحويل والخزنة'; end if;
    if p_fee is null or p_fee<0 or p_fee<>round(p_fee,2) or p_fee>=10000000000
        or (p_cash=0 and p_fee<>0) then raise exception 'راجع عمولة التحويل'; end if;

    lock table public.accounting_closed_months in share mode;
    if p_cash>0 and exists (
        select 1 from public.accounting_closed_months m where m.month=date_trunc('month',p_date)::date
    ) then raise exception 'تاريخ حركة الخزنة في فترة محاسبية مقفولة'; end if;
    for v_month in
        select distinct months.period from (
            select c.period from public.lab_claims c where c.id=p_claim and c.lab_id=p_lab
            union all
            select date_trunc('month',
                case when f.order_id is null then f.trigger_date
                     else coalesce(o.accounting_delivery_date,o.actual_delivery_date,f.trigger_date) end
            )::date
            from public.financial_obligations f
            left join public.orders o on o.id=f.order_id
            join jsonb_array_elements(p_preview->'allocations') a on a->>'id'=f.id::text
            where f.entity_id=p_lab and f.entity_type='external_lab'
        ) months order by months.period
    loop
        if not pg_try_advisory_xact_lock(hashtextextended(p_lab::text||':'||v_month::text,37)) then
            raise exception 'حساب المعمل قيد التحديث. أعد المحاولة.' using errcode='40001';
        end if;
    end loop;
    if p_source is not null then
        perform 1 from public.transactions t where t.id=p_source and t.entity_id=p_lab for no key update nowait;
    end if;
    if p_credit is not null then
        perform 1 from public.account_credits c where c.id=p_credit and c.entity_id=p_lab for no key update nowait;
    end if;
    perform 1 from public.orders o where o.supplier_id=p_lab and o.id in (
        select f.order_id from public.financial_obligations f
        join jsonb_array_elements(p_preview->'allocations') a on a->>'id'=f.id::text
        where f.entity_id=p_lab and f.entity_type='external_lab'
    ) order by o.id for share nowait;
    perform 1 from public.financial_obligations f
    join jsonb_array_elements(p_preview->'allocations') a on a->>'id'=f.id::text
    where f.entity_id=p_lab and f.entity_type='external_lab' order by f.id for no key update of f nowait;

    v_plan:=public.preview_lab_supplier_payment(p_lab,p_mode,p_claim,p_orders,p_cash,p_source,p_credit,p_reuse);
    if v_plan is distinct from p_preview then raise exception 'الأرصدة اتغيرت؛ راجع المعاينة الجديدة'; end if;
    if (v_plan->>'applied')::numeric=0 and (p_cash=0 or p_mode<>'general') then
        raise exception 'مفيش مبلغ قابل للتخصيص في الاختيار الحالي';
    end if;
    if p_cash>0 then
        v_payment:=(public.create_finance_transaction_atomic('expense',p_cash,'supplier_payment',
            concat_ws(' · ','سداد للمعمل',nullif(btrim(p_description),'')),p_date,null,
            'supplier',p_lab,p_cashbox,'approved',p_fee,null)->>'id')::uuid;
    end if;
    v_credit_left:=(v_plan->>'reused')::numeric;
    v_reused:=v_credit_left;
    for v_piece in select value from jsonb_array_elements(v_plan->'allocations')
    loop
        v_obligation:=(v_piece->>'id')::uuid;
        v_slice:=least(v_credit_left,(v_piece->>'amount')::numeric);
        for v_source in
            select x.* from (values
                (p_source,p_credit,v_slice),
                (v_payment,null::uuid,(v_piece->>'amount')::numeric-v_slice)
            ) x(payment,credit,amount) where x.amount>0
        loop
            insert into public.payment_allocations(payment_transaction_id,obligation_id,entity_type,entity_id,
                direction,allocated_amount,allocation_method,allocated_by,metadata)
            values(v_source.payment,v_obligation,'external_lab',p_lab,'payable',v_source.amount,
                case when p_mode='general' and v_source.credit is null then 'fifo' else 'manual' end,
                v_actor,jsonb_strip_nulls(jsonb_build_object(
                    'source','lab_directed_payment','requestId',p_key,'claimId',p_claim,'creditId',v_source.credit)))
            returning id into v_allocation;
            insert into public.allocation_events(event_type,allocation_id,transaction_id,obligation_id,credit_id,
                entity_type,entity_id,amount,changed_by,reason)
            values(case when v_source.credit is null then 'allocation_created' else 'credit_applied' end,
                v_allocation,v_source.payment,v_obligation,v_source.credit,'external_lab',p_lab,v_source.amount,v_actor,
                'Supplier payment confirmed from preview');
        end loop;
        update public.financial_obligations f
        set allocated_amount=f.allocated_amount+(v_piece->>'amount')::numeric,
            status=case when (v_piece->>'remaining')::numeric=0 then 'paid' else 'partially_paid' end
        where f.id=v_obligation;
        v_credit_left:=v_credit_left-v_slice;
    end loop;
    if p_credit is not null and v_reused>0 then
        update public.account_credits c set remaining_amount=c.remaining_amount-v_reused,
            status=case when c.remaining_amount=v_reused then 'used' else c.status end, updated_at=clock_timestamp()
        where c.id=p_credit;
    end if;
    if p_source is not null and v_reused>0 then
        update public.financial_exception_reviews r set amount=claim_apply_private.lab_payment_available(t.id,t.amount),
            status=case when claim_apply_private.lab_payment_available(t.id,t.amount)=0 then 'resolved' else r.status end,
            resolved_at=case when claim_apply_private.lab_payment_available(t.id,t.amount)=0 then clock_timestamp() end,
            resolved_by=case when claim_apply_private.lab_payment_available(t.id,t.amount)=0 then v_actor end
        from public.transactions t
        where t.id=p_source and r.transaction_id=t.id and r.review_type='supplier_overpayment'
          and r.status='open' and r.metadata->>'automaticFifo'='true';
    end if;
    if (v_plan->>'unallocated')::numeric>0 then
        insert into public.account_credits(entity_type,entity_id,amount,remaining_amount,source,
            source_transaction_id,status,created_by,metadata)
        values('external_lab',p_lab,(v_plan->>'unallocated')::numeric,(v_plan->>'unallocated')::numeric,
            'supplier_credit',v_payment,'review',v_actor,jsonb_build_object('source','lab_directed_payment','requestId',p_key))
        returning id into v_held;
        insert into public.allocation_events(event_type,transaction_id,credit_id,entity_type,entity_id,amount,changed_by,reason)
        values('credit_created',v_payment,v_held,'external_lab',p_lab,(v_plan->>'unallocated')::numeric,v_actor,
            'Available for explicit future supplier allocation');
    end if;
    v_result:=v_plan||jsonb_build_object('transactionId',v_payment,'requestId',p_key);
    insert into claim_apply_private.lab_directed_payment_requests(id,actor,transaction_id,request,result)
    values(p_key,v_actor,v_payment,v_request,v_result);
    return v_result;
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
                IF NOT claim_apply_private.lock_lab_allocation_month(p_lab, payable.work_date) THEN CONTINUE; END IF;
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
