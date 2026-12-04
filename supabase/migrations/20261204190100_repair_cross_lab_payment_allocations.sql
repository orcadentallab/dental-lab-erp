BEGIN;
SET LOCAL lock_timeout = '5s';

-- Idempotent data correction for the 3 cross-lab leaked allocations identified
-- in production:
--   1) 9b00105c-1d73-4da4-bf84-a8175ccd664a: Allstars tx f8470003... (2,400) -> Harmony obl 4d8075d4...
--   2) e8a699ca-c60b-42e3-a597-7577cbc7baa4: Dr.M Lab tx 65b5515f... (4,800) -> Harmony obl ada83011...
--   3) ed673b8e-0c99-4333-8950-fae2233ac2b4: Dr.M Lab tx 65b5515f... (1,400) -> Harmony obl 2e397d1b...
-- Reverses each leaked allocation with an allocation_events audit row,
-- recomputes the wrongly credited Harmony Lab obligation, and re-applies the
-- freed cash to the original paying lab's oldest eligible open-month payables
-- via claim_apply_private.reconcile_lab_payments().
DO $$
DECLARE
    v_target_alloc_ids UUID[] := ARRAY[
        '9b00105c-1d73-4da4-bf84-a8175ccd664a'::uuid,
        'e8a699ca-c60b-42e3-a597-7577cbc7baa4'::uuid,
        'ed673b8e-0c99-4333-8950-fae2233ac2b4'::uuid
    ];
    v_rec RECORD;
    v_labs_to_reconcile UUID[] := ARRAY[]::uuid[];
    v_lab_id UUID;
    v_new_allocated NUMERIC(12, 2);
BEGIN
    FOR v_rec IN
        SELECT
            pa.id,
            pa.payment_transaction_id,
            pa.obligation_id,
            pa.allocated_amount,
            t.entity_id AS tx_entity_id,
            f.entity_id AS obl_entity_id
        FROM public.payment_allocations pa
        JOIN public.transactions t ON t.id = pa.payment_transaction_id
        JOIN public.financial_obligations f ON f.id = pa.obligation_id
        WHERE pa.id = ANY(v_target_alloc_ids)
          AND pa.status = 'active'
        ORDER BY pa.id
        FOR UPDATE OF pa, f
    LOOP
        UPDATE public.payment_allocations
        SET status = 'reversed',
            reversed_at = timezone('utc', now()),
            reversal_reason = 'cross_entity_allocation_leak_repair_20261204'
        WHERE id = v_rec.id;

        SELECT COALESCE(SUM(a.allocated_amount), 0)
        INTO v_new_allocated
        FROM public.payment_allocations a
        WHERE a.obligation_id = v_rec.obligation_id
          AND a.status = 'active';

        UPDATE public.financial_obligations f
        SET allocated_amount = v_new_allocated,
            status = CASE
                WHEN f.status IN ('void', 'written_off') THEN f.status
                WHEN v_new_allocated >= f.net_amount THEN 'paid'
                WHEN v_new_allocated > 0 THEN 'partially_paid'
                ELSE 'unpaid'
            END
        WHERE f.id = v_rec.obligation_id;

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
            v_rec.id,
            v_rec.payment_transaction_id,
            v_rec.obligation_id,
            'external_lab',
            v_rec.obl_entity_id,
            v_rec.allocated_amount,
            'Reversed cross-lab leaked allocation; returning funds to original paying lab',
            jsonb_build_object(
                'repairMigration', '20261204190100_repair_cross_lab_payment_allocations',
                'originalPayerLabId', v_rec.tx_entity_id,
                'wrongObligationLabId', v_rec.obl_entity_id
            )
        );

        IF v_rec.tx_entity_id IS NOT NULL AND NOT (v_rec.tx_entity_id = ANY(v_labs_to_reconcile)) THEN
            v_labs_to_reconcile := array_append(v_labs_to_reconcile, v_rec.tx_entity_id);
        END IF;
    END LOOP;

    FOREACH v_lab_id IN ARRAY v_labs_to_reconcile
    LOOP
        PERFORM claim_apply_private.reconcile_lab_payments(v_lab_id, NULL, FALSE);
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
