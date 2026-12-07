begin;
set local lock_timeout = '5s';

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
        RAISE EXCEPTION 'Ø­Ø³Ø§Ø¨ Ø§Ù„Ù…Ø¹Ù…Ù„ Ù‚ÙŠØ¯ Ø§Ù„ØªØ­Ø¯ÙŠØ«. Ø£Ø¹Ø¯ Ø§Ù„Ù…Ø­Ø§ÙˆÙ„Ø©.' USING ERRCODE = '40001';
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
