BEGIN;
SET LOCAL lock_timeout = '10s';

SELECT set_config('orca.allow_closed_lab_month_backfill', '1', TRUE);

DO $$
DECLARE
    -- Fixed manifest of the 26 production adjustment IDs (no open table scan).
    -- AB Lab (1d4ed38c-60ce-43d2-a786-5b1ba7e9295f, 465.00) is explicitly excluded
    -- because it was already closed via written_off obligation 45d09bdf-4219-4054-b2f2-99c87c9ae188.
    v_manifest_ids UUID[] := ARRAY[
        '331f1c2d-db1d-4698-a4b3-c5f71836e5c2'::uuid,
        '233ce430-07d4-4847-8b5b-ba93417a8be7'::uuid,
        'fcce2a7f-e647-4942-994e-12a243549733'::uuid,
        'ae0f72ae-e883-4022-94ba-974691844d6f'::uuid,
        '4bc10915-29ff-479b-8865-3194c3cf2c56'::uuid,
        '03f2e6ef-c5cd-4ba3-b429-a4341eda3b53'::uuid,
        '91e77d61-1635-447c-9c7e-aaa36311bd81'::uuid,
        'e7b5b597-7f9c-480b-be0f-40046920be38'::uuid,
        '2a29c7f9-3eb8-4a15-b10c-327ec7db6966'::uuid,
        '1d4ed38c-60ce-43d2-a786-5b1ba7e9295f'::uuid,
        'e7a7087f-5254-4192-ac3e-ad8b0e7311e7'::uuid,
        '5e39115e-6814-42c5-bf77-d64ed6588a0e'::uuid,
        '9f24847c-dfcb-466b-8d89-34ce9780a855'::uuid,
        '4677655a-a69b-4dcd-ae09-1f3db7222f20'::uuid,
        '87f86445-693e-4106-9fe4-48819f210ff6'::uuid,
        '461f8005-a039-4614-be62-4fbc6e39f65f'::uuid,
        'eb621265-20b7-428c-9b56-0b96d34620e2'::uuid,
        '6d549284-9307-4d9e-96d2-434c2b6acb5e'::uuid,
        '142a5b86-1e3d-4dab-932f-31b4d5a67507'::uuid,
        '237e8c1e-dc02-4f94-92b2-81ce163773ff'::uuid,
        'b7fa423b-739d-437e-bf34-324068adaf36'::uuid,
        'c0220b81-0f25-41e8-9a99-03e599301ed9'::uuid,
        '658edb07-a0cd-44ac-a906-56843c8d417c'::uuid,
        'e17412ce-8ef3-4bc9-b003-eb247832bf6d'::uuid,
        '30ca96b5-3f00-4bae-8671-f2cd67695d5e'::uuid,
        'fb0ac06a-e67e-4ad7-a173-e9c490b852d3'::uuid
    ];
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
    -- 1. Backfill only the fixed manifest adjustments (excluding AB Lab's 465 adjustment)
    FOR v_adj IN
        SELECT a.*
        FROM public.adjustments a
        WHERE a.id = ANY(v_manifest_ids)
          AND a.id <> '1d4ed38c-60ce-43d2-a786-5b1ba7e9295f'::uuid
          AND a.lab_month_event_id IS NULL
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

    -- 2. Reconcile affected canonical doctor accounts from the manifest
    FOR v_doc_id IN
        SELECT DISTINCT public.canonical_doctor_account_id(a.entity_id)
        FROM public.adjustments a
        WHERE a.id = ANY(v_manifest_ids)
          AND a.entity_type = 'doctor'
          AND a.lab_month_event_id IS NULL
    LOOP
        IF v_doc_id IS NOT NULL THEN
            PERFORM public.apply_adjustment_credits_to_open_obligations('doctor', v_doc_id, 'receivable', NULL);
            PERFORM public.reconcile_doctor_account_fifo(v_doc_id, NULL);
        END IF;
    END LOOP;

    -- 3. Reconcile open external_lab adjustment obligations from the manifest (EZ Lab 7,390 in 2026-04)
    FOR v_obl IN
        SELECT f.*
        FROM public.financial_obligations f
        WHERE f.adjustment_id = ANY(v_manifest_ids)
          AND f.entity_type = 'external_lab'
          AND f.direction = 'payable'
          AND f.source = 'adjustment'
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
              AND (COALESCE(t.status, '') IN ('approved', 'settled') OR COALESCE(t.is_approved, FALSE))
              AND NOT EXISTS (SELECT 1 FROM public.lab_claim_payment_links l WHERE l.payment_id = t.id)
              AND NOT EXISTS (
                  SELECT 1 FROM public.financial_exception_reviews r
                  WHERE r.transaction_id = t.id
                    AND (
                        r.status = 'in_review'
                        OR (r.status = 'open' AND (r.review_type <> 'supplier_overpayment' OR r.metadata->>'automaticFifo' IS DISTINCT FROM 'true'))
                    )
              )
            ORDER BY t.date, t.created_at, t.id
            FOR UPDATE
        LOOP
            EXIT WHEN v_rem <= 0;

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
