BEGIN;
SET LOCAL lock_timeout = '10s';

SELECT set_config('orca.allow_closed_lab_month_backfill', '1', TRUE);

DO $$
DECLARE
    v_adj public.adjustments%ROWTYPE;
    v_doc_id UUID;
    v_obl RECORD;
    v_pay RECORD;
    v_credit RECORD;
    v_avail NUMERIC(12, 2);
    v_apply NUMERIC(12, 2);
    v_alloc_id UUID;
    v_rem NUMERIC(12, 2);
BEGIN
    -- 1. Backfill all existing manual adjustments (excluding AB Lab's already-written-off 465 adjustment)
    FOR v_adj IN
        SELECT a.*
        FROM public.adjustments a
        WHERE a.lab_month_event_id IS NULL
          AND COALESCE(a.amount, 0) > 0
          AND NOT EXISTS (
              SELECT 1 FROM public.financial_obligations f
              WHERE f.adjustment_id = a.id AND f.status <> 'void'
          )
          AND NOT EXISTS (
              SELECT 1 FROM public.account_credits c
              WHERE c.source_adjustment_id = a.id AND c.status <> 'void'
          )
          AND NOT EXISTS (
              SELECT 1 FROM public.adjustment_obligation_applications app
              WHERE (app.adjustment_id = a.id OR app.source_adjustment_id_snapshot = a.id)
                AND app.status = 'active'
          )
          AND NOT EXISTS (
              SELECT 1 FROM public.financial_obligations f
              WHERE f.metadata->>'adjustmentId' = a.id::text
          )
        ORDER BY a.date, a.created_at, a.id
    LOOP
        PERFORM public.apply_adjustment_effects(v_adj, v_adj.created_by);
    END LOOP;

    -- 2. Reconcile all affected canonical doctor accounts
    FOR v_doc_id IN
        SELECT DISTINCT public.canonical_doctor_account_id(a.entity_id)
        FROM public.adjustments a
        WHERE a.entity_type = 'doctor'
          AND a.lab_month_event_id IS NULL
    LOOP
        IF v_doc_id IS NOT NULL THEN
            PERFORM public.apply_adjustment_credits_to_open_obligations('doctor', v_doc_id, 'receivable', NULL);
            PERFORM public.reconcile_doctor_account_fifo(v_doc_id, NULL);
        END IF;
    END LOOP;

    -- 3. Reconcile open external_lab adjustment obligations (e.g. EZ Lab 7,390 in closed month 2026-04)
    FOR v_obl IN
        SELECT f.*
        FROM public.financial_obligations f
        WHERE f.entity_type = 'external_lab'
          AND f.direction = 'payable'
          AND f.source = 'adjustment'
          AND f.adjustment_id IS NOT NULL
          AND f.status IN ('unpaid', 'partially_paid')
          AND f.remaining_amount > 0
        ORDER BY f.trigger_date, f.created_at, f.id
        FOR UPDATE
    LOOP
        v_rem := v_obl.remaining_amount;

        FOR v_pay IN
            SELECT t.id, t.date, t.amount
            FROM public.transactions t
            WHERE t.entity_id = v_obl.entity_id
              AND t.entity_type = 'supplier'
              AND t.type = 'expense'
              AND t.category = 'supplier_payment'
              AND (COALESCE(t.status, '') = 'approved' OR COALESCE(t.is_approved, FALSE))
            ORDER BY t.date, t.created_at, t.id
            FOR UPDATE
        LOOP
            EXIT WHEN v_rem <= 0;

            -- First consume any active account_credits for this payment
            FOR v_credit IN
                SELECT c.*
                FROM public.account_credits c
                WHERE c.source_transaction_id = v_pay.id
                  AND c.entity_type = 'external_lab'
                  AND c.entity_id = v_obl.entity_id
                  AND c.status = 'active'
                  AND c.remaining_amount > 0
                ORDER BY c.created_at, c.id
                FOR UPDATE
            LOOP
                EXIT WHEN v_rem <= 0;
                v_apply := LEAST(v_rem, v_credit.remaining_amount);
                IF v_apply <= 0 THEN CONTINUE; END IF;

                INSERT INTO public.payment_allocations (
                    payment_transaction_id, obligation_id, entity_type, entity_id, direction,
                    allocated_amount, allocation_method, status, metadata
                ) VALUES (
                    v_pay.id, v_obl.id, 'external_lab', v_obl.entity_id, 'payable',
                    v_apply, 'credit_auto_apply', 'active',
                    jsonb_build_object('source', 'historical_adjustment_backfill', 'creditId', v_credit.id)
                ) RETURNING id INTO v_alloc_id;

                UPDATE public.financial_obligations
                SET allocated_amount = allocated_amount + v_apply,
                    status = CASE WHEN allocated_amount + v_apply >= net_amount THEN 'paid' ELSE 'partially_paid' END
                WHERE id = v_obl.id;

                UPDATE public.account_credits
                SET remaining_amount = remaining_amount - v_apply,
                    status = CASE WHEN remaining_amount - v_apply <= 0 THEN 'used' ELSE 'active' END
                WHERE id = v_credit.id;

                INSERT INTO public.allocation_events (
                    event_type, allocation_id, transaction_id, obligation_id, credit_id,
                    entity_type, entity_id, amount, reason
                ) VALUES (
                    'credit_applied', v_alloc_id, v_pay.id, v_obl.id, v_credit.id,
                    'external_lab', v_obl.entity_id, v_apply,
                    'Historical adjustment backfill lab payment reconciliation'
                );

                v_rem := v_rem - v_apply;
            END LOOP;

            EXIT WHEN v_rem <= 0;

            -- Then consume any unallocated cash on this payment
            v_avail := GREATEST(0, v_pay.amount
                - COALESCE((SELECT SUM(a.allocated_amount) FROM public.payment_allocations a
                    WHERE a.payment_transaction_id = v_pay.id AND a.status = 'active'), 0)
                - COALESCE((SELECT SUM(CASE WHEN c.status = 'refunded' THEN c.amount ELSE c.remaining_amount END)
                    FROM public.account_credits c
                    WHERE c.source_transaction_id = v_pay.id AND c.status IN ('active', 'review', 'refunded')), 0));

            v_apply := LEAST(v_rem, v_avail);
            IF v_apply <= 0 THEN CONTINUE; END IF;

            INSERT INTO public.payment_allocations (
                payment_transaction_id, obligation_id, entity_type, entity_id, direction,
                allocated_amount, allocation_method, status, metadata
            ) VALUES (
                v_pay.id, v_obl.id, 'external_lab', v_obl.entity_id, 'payable',
                v_apply, 'fifo', 'active',
                jsonb_build_object('source', 'historical_adjustment_backfill')
            ) RETURNING id INTO v_alloc_id;

            UPDATE public.financial_obligations
            SET allocated_amount = allocated_amount + v_apply,
                status = CASE WHEN allocated_amount + v_apply >= net_amount THEN 'paid' ELSE 'partially_paid' END
            WHERE id = v_obl.id;

            INSERT INTO public.allocation_events (
                event_type, allocation_id, transaction_id, obligation_id,
                entity_type, entity_id, amount, reason
            ) VALUES (
                'allocation_created', v_alloc_id, v_pay.id, v_obl.id,
                'external_lab', v_obl.entity_id, v_apply,
                'Historical adjustment backfill lab payment reconciliation'
            );

            v_rem := v_rem - v_apply;

            -- Update any open supplier_overpayment review for this payment
            v_avail := GREATEST(0, v_pay.amount
                - COALESCE((SELECT SUM(a.allocated_amount) FROM public.payment_allocations a
                    WHERE a.payment_transaction_id = v_pay.id AND a.status = 'active'), 0)
                - COALESCE((SELECT SUM(CASE WHEN c.status = 'refunded' THEN c.amount ELSE c.remaining_amount END)
                    FROM public.account_credits c
                    WHERE c.source_transaction_id = v_pay.id AND c.status IN ('active', 'review', 'refunded')), 0));

            UPDATE public.financial_exception_reviews
            SET amount = v_avail,
                status = CASE WHEN v_avail = 0 THEN 'resolved' ELSE status END,
                resolved_at = CASE WHEN v_avail = 0 THEN clock_timestamp() ELSE resolved_at END,
                resolution_notes = CASE WHEN v_avail = 0 THEN 'Historical adjustment backfill lab payment reconciliation' ELSE resolution_notes END
            WHERE transaction_id = v_pay.id
              AND review_type = 'supplier_overpayment'
              AND status IN ('open', 'in_review');
        END LOOP;
    END LOOP;
END $$;

COMMIT;
