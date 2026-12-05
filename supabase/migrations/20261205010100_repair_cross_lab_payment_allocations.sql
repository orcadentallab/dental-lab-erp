BEGIN;
SET LOCAL lock_timeout = '5s';

-- Idempotent, preflight-guarded data correction for the 3 cross-lab leaked
-- allocations identified in production:
--   1) 9b00105c-1d73-4da4-bf84-a8175ccd664a: Allstars tx f8470003... (2,400.00) -> Harmony obl 4d8075d4... (2026-08-08)
--   2) e8a699ca-c60b-42e3-a597-7577cbc7baa4: Dr.M Lab tx 65b5515f... (4,800.00) -> Harmony obl ada83011... (2026-07-26)
--   3) ed673b8e-0c99-4333-8950-fae2233ac2b4: Dr.M Lab tx 65b5515f... (1,400.00) -> Harmony obl 2e397d1b... (2026-08-24)
--
-- Owner-approved closed-month exception:
--   The 3 Harmony obligations are in closed months (2026-07, 2026-08). Closing verified
--   the amount DUE; the leak only wrongly marked them as paid. This migration mutates ONLY
--   allocated_amount and status on those 3 exact obligations (never net_amount/due_amount,
--   lab_claims, or lab_month_events) and records allocation_events with an explicit audit note.
--
-- Payment-scoped reconciliation:
--   Re-applies ONLY the freed cash from the 2 affected payments (f8470003: 2,400.00;
--   65b5515f: 6,200.00) to open-month payables of the original paying lab. Any leftover
--   unallocated cash (Dr.M 1,080.00) remains as unallocated payment cash (lab_payment_available),
--   with 0 posted account_credits.
DO $$
DECLARE
    v_allstars_id CONSTANT UUID := '3b4e5516-0621-4e44-8415-00c558df31fc';
    v_drm_id      CONSTANT UUID := '37f4ee90-5dc6-4881-84ed-559a9d3f66c9';
    v_harmony_id  CONSTANT UUID := '1022c3e1-4950-4954-8a4e-249879ba04ad';
    v_tx_allstars CONSTANT UUID := 'f8470003-d573-4208-b3f9-81b19b088b77';
    v_tx_drm      CONSTANT UUID := '65b5515f-de11-4156-90e5-21e665921320';

    v_expected JSONB := jsonb_build_array(
        jsonb_build_object(
            'alloc_id', '9b00105c-1d73-4da4-bf84-a8175ccd664a',
            'tx_id',    'f8470003-d573-4208-b3f9-81b19b088b77',
            'payer_id', '3b4e5516-0621-4e44-8415-00c558df31fc',
            'obl_id',   '4d8075d4-087e-414c-a4a1-061847a7f070',
            'owner_id', '1022c3e1-4950-4954-8a4e-249879ba04ad',
            'obl_date', '2026-08-08',
            'amount',   2400.00
        ),
        jsonb_build_object(
            'alloc_id', 'e8a699ca-c60b-42e3-a597-7577cbc7baa4',
            'tx_id',    '65b5515f-de11-4156-90e5-21e665921320',
            'payer_id', '37f4ee90-5dc6-4881-84ed-559a9d3f66c9',
            'obl_id',   'ada83011-468a-4470-9db9-6e7b35cfa2bb',
            'owner_id', '1022c3e1-4950-4954-8a4e-249879ba04ad',
            'obl_date', '2026-07-26',
            'amount',   4800.00
        ),
        jsonb_build_object(
            'alloc_id', 'ed673b8e-0c99-4333-8950-fae2233ac2b4',
            'tx_id',    '65b5515f-de11-4156-90e5-21e665921320',
            'payer_id', '37f4ee90-5dc6-4881-84ed-559a9d3f66c9',
            'obl_id',   '2e397d1b-4221-4e1b-89d2-3abd27e11b78',
            'owner_id', '1022c3e1-4950-4954-8a4e-249879ba04ad',
            'obl_date', '2026-08-24',
            'amount',   1400.00
        )
    );

    v_target_alloc_ids UUID[] := ARRAY[
        '9b00105c-1d73-4da4-bf84-a8175ccd664a'::uuid,
        'e8a699ca-c60b-42e3-a597-7577cbc7baa4'::uuid,
        'ed673b8e-0c99-4333-8950-fae2233ac2b4'::uuid
    ];
    v_target_obl_ids UUID[] := ARRAY[
        '4d8075d4-087e-414c-a4a1-061847a7f070'::uuid,
        'ada83011-468a-4470-9db9-6e7b35cfa2bb'::uuid,
        '2e397d1b-4221-4e1b-89d2-3abd27e11b78'::uuid
    ];
    v_target_tx_ids UUID[] := ARRAY[
        'f8470003-d573-4208-b3f9-81b19b088b77'::uuid,
        '65b5515f-de11-4156-90e5-21e665921320'::uuid
    ];

    v_exp RECORD;
    v_row RECORD;
    v_alloc_count INTEGER;
    v_tx_count INTEGER;
    v_obl_count INTEGER;
    v_already_repaired_count INTEGER := 0;
    v_old_allocated NUMERIC(12, 2);
    v_new_allocated NUMERIC(12, 2);

    v_pay_rec RECORD;
    v_tx_row public.transactions%ROWTYPE;
    v_to_reapply NUMERIC(12, 2);
    v_payable RECORD;
    v_apply NUMERIC(12, 2);
    v_new_alloc_id UUID;
BEGIN
    PERFORM set_config('orca.suppress_lab_auto_reconcile', '1', TRUE);
    LOCK TABLE public.accounting_closed_months IN SHARE MODE;
    PERFORM public.lock_lab_month(v_harmony_id, DATE '2026-07-01');
    PERFORM public.lock_lab_month(v_harmony_id, DATE '2026-08-01');
    PERFORM pg_advisory_xact_lock(hashtextextended(v_allstars_id::text, 60412));
    PERFORM pg_advisory_xact_lock(hashtextextended(v_drm_id::text, 60412));

    SELECT COUNT(*) INTO v_alloc_count FROM public.payment_allocations WHERE id = ANY(v_target_alloc_ids);
    SELECT COUNT(*) INTO v_tx_count    FROM public.transactions WHERE id = ANY(v_target_tx_ids);
    SELECT COUNT(*) INTO v_obl_count   FROM public.financial_obligations WHERE id = ANY(v_target_obl_ids);

    -- Clean empty/QA DB no-op (e.g. supabase db reset / pgTAP)
    IF v_alloc_count = 0 AND v_tx_count = 0 AND v_obl_count = 0 THEN
        RETURN;
    END IF;

    -- Idempotency check: if all 3 are already reversed by this repair and 0 active cross-entity rows exist, exit cleanly
    SELECT COUNT(*) INTO v_already_repaired_count
    FROM jsonb_to_recordset(v_expected) AS e(
        alloc_id UUID, tx_id UUID, payer_id UUID, obl_id UUID, owner_id UUID, obl_date DATE, amount NUMERIC(12,2)
    )
    JOIN public.payment_allocations pa ON pa.id = e.alloc_id
    JOIN public.transactions t ON t.id = pa.payment_transaction_id
    JOIN public.financial_obligations f ON f.id = pa.obligation_id
    WHERE pa.status = 'reversed'
      AND pa.reversal_reason = 'cross_entity_allocation_leak_repair_20261204'
      AND pa.entity_type = 'external_lab'
      AND pa.entity_id = e.owner_id
      AND pa.direction = 'payable'
      AND pa.payment_transaction_id = e.tx_id
      AND t.entity_id = e.payer_id
      AND pa.obligation_id = e.obl_id
      AND f.entity_id = e.owner_id
      AND f.trigger_date = e.obl_date
      AND pa.allocated_amount = e.amount;

    IF v_already_repaired_count = 3 THEN
        IF EXISTS (
            SELECT 1
            FROM public.payment_allocations pa
            JOIN public.transactions t ON t.id = pa.payment_transaction_id
            JOIN public.financial_obligations f ON f.id = pa.obligation_id
            WHERE pa.status = 'active'
              AND (
                  pa.entity_type IS DISTINCT FROM f.entity_type
                  OR pa.direction IS DISTINCT FROM f.direction
                  OR public.resolve_allocation_canonical_entity_id(f.entity_type, t.entity_id)
                     IS DISTINCT FROM public.resolve_allocation_canonical_entity_id(f.entity_type, f.entity_id)
                  OR public.resolve_allocation_canonical_entity_id(f.entity_type, pa.entity_id)
                     IS DISTINCT FROM public.resolve_allocation_canonical_entity_id(f.entity_type, f.entity_id)
              )
        ) THEN
            RAISE EXCEPTION 'Cross-entity active payment_allocations still exist';
        END IF;
        RETURN;
    END IF;

    -- Exact tuple preflight BEFORE any write
    FOR v_exp IN
        SELECT *
        FROM jsonb_to_recordset(v_expected) AS e(
            alloc_id UUID, tx_id UUID, payer_id UUID, obl_id UUID, owner_id UUID, obl_date DATE, amount NUMERIC(12,2)
        )
        ORDER BY e.alloc_id
    LOOP
        SELECT
            pa.id,
            pa.status AS alloc_status,
            pa.entity_type AS alloc_entity_type,
            pa.entity_id AS alloc_entity_id,
            pa.direction AS alloc_direction,
            pa.payment_transaction_id,
            pa.obligation_id,
            pa.allocated_amount,
            t.entity_id AS tx_entity_id,
            t.entity_type AS tx_entity_type,
            t.type AS tx_type,
            t.category AS tx_category,
            (COALESCE(t.status, '') IN ('approved', 'settled') OR COALESCE(t.is_approved, FALSE)) AS tx_approved,
            f.entity_id AS obl_entity_id,
            f.entity_type AS obl_entity_type,
            f.direction AS obl_direction,
            f.trigger_date AS obl_trigger_date
        INTO v_row
        FROM public.payment_allocations pa
        JOIN public.transactions t ON t.id = pa.payment_transaction_id
        JOIN public.financial_obligations f ON f.id = pa.obligation_id
        WHERE pa.id = v_exp.alloc_id
        FOR UPDATE OF pa, f;

        IF NOT FOUND THEN
            RAISE EXCEPTION 'Preflight failed: allocation % does not exist', v_exp.alloc_id;
        END IF;

        IF v_row.alloc_status IS DISTINCT FROM 'active'
           OR v_row.alloc_entity_type IS DISTINCT FROM 'external_lab'
           OR v_row.alloc_entity_id IS DISTINCT FROM v_exp.owner_id
           OR v_row.alloc_direction IS DISTINCT FROM 'payable'
           OR v_row.payment_transaction_id IS DISTINCT FROM v_exp.tx_id
           OR v_row.tx_entity_id IS DISTINCT FROM v_exp.payer_id
           OR v_row.tx_entity_type IS DISTINCT FROM 'supplier'
           OR v_row.tx_type IS DISTINCT FROM 'expense'
           OR v_row.tx_category IS DISTINCT FROM 'supplier_payment'
           OR NOT v_row.tx_approved
           OR v_row.obligation_id IS DISTINCT FROM v_exp.obl_id
           OR v_row.obl_entity_id IS DISTINCT FROM v_exp.owner_id
           OR v_row.obl_entity_type IS DISTINCT FROM 'external_lab'
           OR v_row.obl_direction IS DISTINCT FROM 'payable'
           OR v_row.obl_trigger_date IS DISTINCT FROM v_exp.obl_date
           OR v_row.allocated_amount IS DISTINCT FROM v_exp.amount THEN
            RAISE EXCEPTION 'Preflight tuple mismatch for allocation % (got tx=%, payer=%, obl=%, owner=%, date=%, amt=%, status=%)',
                v_exp.alloc_id, v_row.payment_transaction_id, v_row.tx_entity_id,
                v_row.obligation_id, v_row.obl_entity_id, v_row.obl_trigger_date,
                v_row.allocated_amount, v_row.alloc_status;
        END IF;
    END LOOP;

    -- Ensure no other active cross-entity allocations exist outside the 3 expected rows
    IF EXISTS (
        SELECT 1
        FROM public.payment_allocations pa
        JOIN public.transactions t ON t.id = pa.payment_transaction_id
        JOIN public.financial_obligations f ON f.id = pa.obligation_id
        WHERE pa.status = 'active'
          AND NOT (pa.id = ANY(v_target_alloc_ids))
          AND (
              pa.entity_type IS DISTINCT FROM f.entity_type
              OR pa.direction IS DISTINCT FROM f.direction
              OR public.resolve_allocation_canonical_entity_id(f.entity_type, t.entity_id)
                 IS DISTINCT FROM public.resolve_allocation_canonical_entity_id(f.entity_type, f.entity_id)
              OR public.resolve_allocation_canonical_entity_id(f.entity_type, pa.entity_id)
                 IS DISTINCT FROM public.resolve_allocation_canonical_entity_id(f.entity_type, f.entity_id)
          )
    ) THEN
        RAISE EXCEPTION 'Preflight failed: unexpected active cross-entity payment_allocations exist outside the 3 known rows';
    END IF;

    -- Reverse the 3 leaked allocations and update ONLY allocated_amount/status on the 3 Harmony obligations
    FOR v_exp IN
        SELECT *
        FROM jsonb_to_recordset(v_expected) AS e(
            alloc_id UUID, tx_id UUID, payer_id UUID, obl_id UUID, owner_id UUID, obl_date DATE, amount NUMERIC(12,2)
        )
        ORDER BY e.alloc_id
    LOOP
        SELECT f.allocated_amount INTO v_old_allocated
        FROM public.financial_obligations f
        WHERE f.id = v_exp.obl_id
        FOR UPDATE;

        UPDATE public.payment_allocations
        SET status = 'reversed',
            reversed_at = timezone('utc', now()),
            reversal_reason = 'cross_entity_allocation_leak_repair_20261204'
        WHERE id = v_exp.alloc_id;

        SELECT COALESCE(SUM(a.allocated_amount), 0)
        INTO v_new_allocated
        FROM public.payment_allocations a
        WHERE a.obligation_id = v_exp.obl_id
          AND a.status = 'active';

        UPDATE public.financial_obligations f
        SET allocated_amount = v_new_allocated,
            status = CASE
                WHEN f.status IN ('void', 'written_off') THEN f.status
                WHEN v_new_allocated >= f.net_amount THEN 'paid'
                WHEN v_new_allocated > 0 THEN 'partially_paid'
                ELSE 'unpaid'
            END
        WHERE f.id = v_exp.obl_id;

        INSERT INTO public.allocation_events (
            event_type,
            allocation_id,
            transaction_id,
            obligation_id,
            entity_type,
            entity_id,
            amount,
            reason,
            metadata
        )
        VALUES (
            'allocation_reversed',
            v_exp.alloc_id,
            v_exp.tx_id,
            v_exp.obl_id,
            'external_lab',
            v_exp.owner_id,
            v_exp.amount,
            'Owner-approved closed-month exception: reversed cross-lab leaked allocation (due amount unchanged; only paid/remaining corrected)',
            jsonb_build_object(
                'repairMigration', '20261205010100_repair_cross_lab_payment_allocations',
                'closedMonthException', TRUE,
                'ownerApproved', TRUE,
                'dueAmountUnchanged', TRUE,
                'obligationTriggerDate', v_exp.obl_date,
                'oldAllocatedAmount', v_old_allocated,
                'newAllocatedAmount', v_new_allocated,
                'originalPayerLabId', v_exp.payer_id,
                'wrongObligationLabId', v_exp.owner_id
            )
        );
    END LOOP;

    -- Payment-scoped reconciliation: ONLY the 2 affected payments (f8470003 and 65b5515f),
    -- oldest-first across open-month payables of the original paying lab.
    -- Leftover cash (e.g. Dr.M 1,080.00) remains unallocated payment cash (0 posted account_credits).
    FOR v_pay_rec IN
        SELECT * FROM (VALUES
            ('f8470003-d573-4208-b3f9-81b19b088b77'::uuid, '3b4e5516-0621-4e44-8415-00c558df31fc'::uuid, 2400.00::numeric(12,2)),
            ('65b5515f-de11-4156-90e5-21e665921320'::uuid, '37f4ee90-5dc6-4881-84ed-559a9d3f66c9'::uuid, 6200.00::numeric(12,2))
        ) AS p(tx_id, lab_id, freed_amount)
    LOOP
        SELECT *
        INTO STRICT v_tx_row
        FROM public.transactions
        WHERE id = v_pay_rec.tx_id
        FOR NO KEY UPDATE NOWAIT;

        IF v_tx_row.entity_id IS DISTINCT FROM v_pay_rec.lab_id
           OR v_tx_row.entity_type IS DISTINCT FROM 'supplier'
           OR v_tx_row.type IS DISTINCT FROM 'expense'
           OR v_tx_row.category IS DISTINCT FROM 'supplier_payment'
           OR NOT (COALESCE(v_tx_row.status, '') IN ('approved', 'settled') OR COALESCE(v_tx_row.is_approved, FALSE))
           OR EXISTS (SELECT 1 FROM public.lab_claim_payment_links l WHERE l.payment_id = v_tx_row.id)
           OR EXISTS (
               SELECT 1 FROM public.financial_exception_reviews r
               WHERE r.transaction_id = v_tx_row.id
                 AND (r.status = 'in_review' OR (r.status = 'open' AND (r.review_type <> 'supplier_overpayment' OR r.metadata->>'automaticFifo' IS DISTINCT FROM 'true')))
           ) THEN
            RAISE EXCEPTION 'Payment % failed post-lock eligibility check', v_tx_row.id;
        END IF;

        v_to_reapply := LEAST(
            v_pay_rec.freed_amount,
            claim_apply_private.lab_payment_available(v_tx_row.id, v_tx_row.amount)
        );

        FOR v_payable IN
            SELECT f.id, f.order_id, f.trigger_date, f.remaining_amount
            FROM public.financial_obligations f
            WHERE f.entity_type = 'external_lab'
              AND f.entity_id = v_pay_rec.lab_id
              AND f.direction = 'payable'
              AND f.status IN ('unpaid', 'partially_paid')
              AND f.remaining_amount > 0
              AND NOT public.lab_month_locked(v_pay_rec.lab_id, date_trunc('month', f.trigger_date)::date)
            ORDER BY f.due_date, f.trigger_date, f.created_at, f.id
            FOR NO KEY UPDATE OF f NOWAIT
        LOOP
            EXIT WHEN v_to_reapply <= 0;
            IF NOT claim_apply_private.lock_lab_allocation_month(v_pay_rec.lab_id, v_payable.trigger_date) THEN
                CONTINUE;
            END IF;

            v_apply := LEAST(v_to_reapply, v_payable.remaining_amount);
            IF v_apply <= 0 THEN
                CONTINUE;
            END IF;

            INSERT INTO public.payment_allocations (
                payment_transaction_id,
                obligation_id,
                entity_type,
                entity_id,
                direction,
                allocated_amount,
                allocation_method,
                status,
                metadata
            ) VALUES (
                v_pay_rec.tx_id,
                v_payable.id,
                'external_lab',
                v_pay_rec.lab_id,
                'payable',
                v_apply,
                'fifo',
                'active',
                jsonb_build_object(
                    'source', 'cross_entity_leak_repair_20261204',
                    'reconciledPaymentOnly', TRUE
                )
            ) RETURNING id INTO v_new_alloc_id;

            UPDATE public.financial_obligations
            SET allocated_amount = allocated_amount + v_apply,
                status = CASE
                    WHEN allocated_amount + v_apply >= net_amount THEN 'paid'
                    ELSE 'partially_paid'
                END
            WHERE id = v_payable.id;

            INSERT INTO public.allocation_events (
                event_type,
                allocation_id,
                transaction_id,
                obligation_id,
                entity_type,
                entity_id,
                amount,
                reason,
                metadata
            ) VALUES (
                'allocation_created',
                v_new_alloc_id,
                v_pay_rec.tx_id,
                v_payable.id,
                'external_lab',
                v_pay_rec.lab_id,
                v_apply,
                'Re-applied freed cash from cross-lab leak repair (payment-scoped)',
                jsonb_build_object('repairMigration', '20261205010100_repair_cross_lab_payment_allocations')
            );

            v_to_reapply := v_to_reapply - v_apply;
        END LOOP;
    END LOOP;

    IF EXISTS (
        SELECT 1
        FROM public.payment_allocations pa
        JOIN public.transactions t ON t.id = pa.payment_transaction_id
        JOIN public.financial_obligations f ON f.id = pa.obligation_id
        WHERE pa.status = 'active'
          AND (
              pa.entity_type IS DISTINCT FROM f.entity_type
              OR pa.direction IS DISTINCT FROM f.direction
              OR public.resolve_allocation_canonical_entity_id(f.entity_type, t.entity_id)
                 IS DISTINCT FROM public.resolve_allocation_canonical_entity_id(f.entity_type, f.entity_id)
              OR public.resolve_allocation_canonical_entity_id(f.entity_type, pa.entity_id)
                 IS DISTINCT FROM public.resolve_allocation_canonical_entity_id(f.entity_type, f.entity_id)
          )
    ) THEN
        RAISE EXCEPTION 'Cross-entity active payment_allocations still exist after repair';
    END IF;
END;
$$;

COMMIT;
