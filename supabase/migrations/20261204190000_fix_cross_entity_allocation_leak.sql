BEGIN;
SET LOCAL lock_timeout = '5s';

-- Canonical entity resolver for allocation matching:
--   - doctors: resolve through merged_into / parent_id so center-level
--     collections/credits remain valid for branches and merged accounts.
--   - external_lab / designer: exact entity UUID match only.
CREATE OR REPLACE FUNCTION public.resolve_allocation_canonical_entity_id(
    p_entity_type TEXT,
    p_entity_id UUID
)
RETURNS UUID
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
    SELECT CASE
        WHEN p_entity_type = 'doctor' AND p_entity_id IS NOT NULL THEN
            COALESCE(
                (
                    SELECT COALESCE(d.merged_into, d.parent_id, d.id)
                    FROM public.doctors d
                    WHERE d.id = p_entity_id
                ),
                p_entity_id
            )
        ELSE p_entity_id
    END;
$$;

-- Hard DB guard preventing any active payment_allocations row from linking a
-- payment transaction to an obligation belonging to a different entity, type,
-- or direction. Reversals/voids (status <> 'active') remain permitted.
CREATE OR REPLACE FUNCTION public.guard_payment_allocation_entity_match()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
    v_obl public.financial_obligations%ROWTYPE;
    v_tx public.transactions%ROWTYPE;
    v_obl_canonical UUID;
    v_tx_canonical UUID;
    v_alloc_canonical UUID;
BEGIN
    IF NEW.status <> 'active' THEN
        RETURN NEW;
    END IF;

    SELECT *
    INTO v_obl
    FROM public.financial_obligations
    WHERE id = NEW.obligation_id;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Target financial obligation % does not exist', NEW.obligation_id;
    END IF;

    SELECT *
    INTO v_tx
    FROM public.transactions
    WHERE id = NEW.payment_transaction_id;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Payment transaction % does not exist', NEW.payment_transaction_id;
    END IF;

    IF NEW.entity_type IS DISTINCT FROM v_obl.entity_type
       OR NEW.direction IS DISTINCT FROM v_obl.direction THEN
        RAISE EXCEPTION 'Allocation entity_type/direction (%, %) does not match obligation (%, %)',
            NEW.entity_type, NEW.direction, v_obl.entity_type, v_obl.direction;
    END IF;

    IF v_obl.entity_type = 'external_lab' THEN
        IF COALESCE(v_tx.entity_type, 'supplier') NOT IN ('supplier', 'external_lab')
           OR v_tx.type IS DISTINCT FROM 'expense' THEN
            RAISE EXCEPTION 'Payment transaction % (%, %) cannot settle an external_lab payable obligation',
                NEW.payment_transaction_id, v_tx.entity_type, v_tx.type;
        END IF;
    ELSIF v_obl.entity_type = 'doctor' THEN
        IF COALESCE(v_tx.entity_type, 'doctor') <> 'doctor'
           OR v_tx.type IS DISTINCT FROM 'income' THEN
            RAISE EXCEPTION 'Payment transaction % (%, %) cannot settle a doctor receivable obligation',
                NEW.payment_transaction_id, v_tx.entity_type, v_tx.type;
        END IF;
    ELSIF v_obl.entity_type = 'designer' THEN
        IF COALESCE(v_tx.entity_type, 'designer') <> 'designer'
           OR v_tx.type IS DISTINCT FROM 'expense' THEN
            RAISE EXCEPTION 'Payment transaction % (%, %) cannot settle a designer payable obligation',
                NEW.payment_transaction_id, v_tx.entity_type, v_tx.type;
        END IF;
    END IF;

    v_obl_canonical := public.resolve_allocation_canonical_entity_id(v_obl.entity_type, v_obl.entity_id);
    v_tx_canonical := public.resolve_allocation_canonical_entity_id(v_obl.entity_type, v_tx.entity_id);
    v_alloc_canonical := public.resolve_allocation_canonical_entity_id(v_obl.entity_type, NEW.entity_id);

    IF v_obl_canonical IS NULL
       OR v_tx_canonical IS DISTINCT FROM v_obl_canonical
       OR v_alloc_canonical IS DISTINCT FROM v_obl_canonical THEN
        RAISE EXCEPTION 'Cross-entity payment allocation rejected: tx entity % != allocation entity % != obligation entity % (type %)',
            v_tx.entity_id, NEW.entity_id, v_obl.entity_id, v_obl.entity_type;
    END IF;

    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trigger_guard_payment_allocation_entity_match
ON public.payment_allocations;

CREATE TRIGGER trigger_guard_payment_allocation_entity_match
BEFORE INSERT OR UPDATE ON public.payment_allocations
FOR EACH ROW
EXECUTE FUNCTION public.guard_payment_allocation_entity_match();

-- Fix 1: reallocate_voided_obligation_allocations must:
--   - Take accounting-month locks and refuse reversing/reallocating from or into
--     a closed accounting month (unless an explicit migration-only exception is active).
--   - Only transfer allocations to p_new_obligation_id when the replacement obligation
--     belongs to the SAME entity_type, direction, and canonical entity_id AND the
--     source transaction itself belongs to that same canonical entity.
--   - Derive the credit owner strictly from the SOURCE TRANSACTION (v_tx), not v_old.
CREATE OR REPLACE FUNCTION public.reallocate_voided_obligation_allocations(
    p_voided_obligation_id UUID,
    p_new_obligation_id UUID DEFAULT NULL,
    p_changed_by UUID DEFAULT NULL
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
    v_old public.financial_obligations%ROWTYPE;
    v_new public.financial_obligations%ROWTYPE;
    v_allocation public.payment_allocations%ROWTYPE;
    v_tx public.transactions%ROWTYPE;
    v_amount NUMERIC(12, 2);
    v_remaining NUMERIC(12, 2);
    v_to_allocate NUMERIC(12, 2);
    v_excess NUMERIC(12, 2);
    v_new_allocation_id UUID;
    v_credit_id UUID;
    v_same_entity BOOLEAN := FALSE;
    v_credit_entity_type TEXT;
    v_credit_direction TEXT;
    v_credit_entity_id UUID;
    v_tx_matches_old BOOLEAN;
    v_tx_matches_new BOOLEAN;
    v_old_month DATE;
    v_new_month DATE;
    v_recipients JSONB := '[]'::jsonb;
    v_recip RECORD;
BEGIN
    SELECT *
    INTO v_old
    FROM public.financial_obligations
    WHERE id = p_voided_obligation_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RETURN;
    END IF;

    IF p_new_obligation_id IS NOT NULL THEN
        SELECT *
        INTO v_new
        FROM public.financial_obligations
        WHERE id = p_new_obligation_id
        FOR UPDATE;

        IF NOT FOUND THEN
            RAISE EXCEPTION 'Replacement obligation % does not exist', p_new_obligation_id;
        END IF;

        v_same_entity := (
            v_new.entity_type = v_old.entity_type
            AND v_new.direction = v_old.direction
            AND public.resolve_allocation_canonical_entity_id(v_new.entity_type, v_new.entity_id)
                IS NOT DISTINCT FROM public.resolve_allocation_canonical_entity_id(v_old.entity_type, v_old.entity_id)
        );
    END IF;

    LOCK TABLE public.accounting_closed_months IN SHARE MODE;
    v_old_month := date_trunc('month', v_old.trigger_date)::date;
    IF v_same_entity AND p_new_obligation_id IS NOT NULL THEN
        v_new_month := date_trunc('month', v_new.trigger_date)::date;
    END IF;

    IF v_old.entity_type = 'external_lab' THEN
        IF v_same_entity AND v_new.entity_type = 'external_lab' AND (v_new.entity_id, v_new_month) < (v_old.entity_id, v_old_month) THEN
            PERFORM public.lock_lab_month(v_new.entity_id, v_new_month);
            PERFORM public.lock_lab_month(v_old.entity_id, v_old_month);
        ELSE
            PERFORM public.lock_lab_month(v_old.entity_id, v_old_month);
            IF v_same_entity AND v_new.entity_type = 'external_lab' AND (v_new.entity_id, v_new_month) IS DISTINCT FROM (v_old.entity_id, v_old_month) THEN
                PERFORM public.lock_lab_month(v_new.entity_id, v_new_month);
            END IF;
        END IF;

        IF public.lab_month_locked(v_old.entity_id, v_old_month) THEN
            RAISE EXCEPTION 'Cannot reverse or reallocate allocations from closed lab accounting month (%) for obligation %',
                to_char(v_old.trigger_date, 'YYYY-MM'), p_voided_obligation_id;
        END IF;
        IF v_same_entity AND p_new_obligation_id IS NOT NULL AND public.lab_month_locked(v_new.entity_id, v_new_month) THEN
            RAISE EXCEPTION 'Cannot reallocate allocations into closed lab accounting month (%) for obligation %',
                to_char(v_new.trigger_date, 'YYYY-MM'), p_new_obligation_id;
        END IF;
    ELSE
        IF EXISTS (SELECT 1 FROM public.accounting_closed_months WHERE month = v_old_month) THEN
            RAISE EXCEPTION 'Cannot reverse or reallocate allocations from closed accounting month (%) for obligation %',
                to_char(v_old.trigger_date, 'YYYY-MM'), p_voided_obligation_id;
        END IF;
        IF v_same_entity AND p_new_obligation_id IS NOT NULL AND EXISTS (SELECT 1 FROM public.accounting_closed_months WHERE month = v_new_month) THEN
            RAISE EXCEPTION 'Cannot reallocate allocations into closed accounting month (%) for obligation %',
                to_char(v_new.trigger_date, 'YYYY-MM'), p_new_obligation_id;
        END IF;
    END IF;

    FOR v_allocation IN
        SELECT *
        FROM public.payment_allocations
        WHERE obligation_id = p_voided_obligation_id
          AND status = 'active'
        ORDER BY allocated_at, id
        FOR UPDATE
    LOOP
        SELECT *
        INTO STRICT v_tx
        FROM public.transactions
        WHERE id = v_allocation.payment_transaction_id;

        IF v_tx.entity_id IS NULL THEN
            RAISE EXCEPTION 'Cannot derive credit owner from source transaction % (null entity_id)', v_tx.id;
        END IF;

        IF v_tx.type = 'income' AND COALESCE(v_tx.entity_type, 'doctor') = 'doctor' THEN
            v_credit_entity_type := 'doctor';
            v_credit_direction := 'receivable';
            v_credit_entity_id := public.resolve_allocation_canonical_entity_id('doctor', v_tx.entity_id);
        ELSIF v_tx.type = 'expense' AND COALESCE(v_tx.entity_type, 'supplier') IN ('supplier', 'external_lab') THEN
            v_credit_entity_type := 'external_lab';
            v_credit_direction := 'payable';
            v_credit_entity_id := v_tx.entity_id;
        ELSIF v_tx.type = 'expense' AND v_tx.entity_type = 'designer' THEN
            v_credit_entity_type := 'designer';
            v_credit_direction := 'payable';
            v_credit_entity_id := v_tx.entity_id;
        ELSE
            RAISE EXCEPTION 'Cannot derive credit owner from source transaction % (type %, entity_type %)',
                v_tx.id, v_tx.type, v_tx.entity_type;
        END IF;

        v_tx_matches_old := (
            v_credit_entity_type = v_old.entity_type
            AND v_credit_direction = v_old.direction
            AND public.resolve_allocation_canonical_entity_id(v_credit_entity_type, v_credit_entity_id)
                IS NOT DISTINCT FROM public.resolve_allocation_canonical_entity_id(v_old.entity_type, v_old.entity_id)
        );
        v_tx_matches_new := (p_new_obligation_id IS NOT NULL AND v_same_entity AND v_tx_matches_old);

        v_amount := v_allocation.allocated_amount;
        v_excess := v_amount;

        UPDATE public.payment_allocations
        SET status = 'reversed',
            reversed_by = p_changed_by,
            reversed_at = timezone('utc'::text, now()),
            reversal_reason = 'obligation_voided'
        WHERE id = v_allocation.id;

        UPDATE public.financial_obligations
        SET allocated_amount = GREATEST(0, allocated_amount - v_amount)
        WHERE id = p_voided_obligation_id;

        IF v_tx_matches_new THEN
            SELECT *
            INTO v_new
            FROM public.financial_obligations
            WHERE id = p_new_obligation_id
            FOR UPDATE;

            v_remaining := GREATEST(0, v_new.net_amount - v_new.allocated_amount);
            v_to_allocate := LEAST(v_excess, v_remaining);

            IF v_to_allocate > 0 THEN
                INSERT INTO public.payment_allocations (
                    payment_transaction_id,
                    obligation_id,
                    entity_type,
                    entity_id,
                    direction,
                    allocated_amount,
                    allocation_method,
                    status,
                    allocated_by,
                    metadata
                )
                VALUES (
                    v_allocation.payment_transaction_id,
                    p_new_obligation_id,
                    v_new.entity_type,
                    v_new.entity_id,
                    v_new.direction,
                    v_to_allocate,
                    'correction_transfer',
                    'active',
                    p_changed_by,
                    jsonb_build_object(
                        'reallocatedFrom', p_voided_obligation_id,
                        'reallocatedFromAllocationId', v_allocation.id
                    )
                )
                RETURNING id INTO v_new_allocation_id;

                UPDATE public.financial_obligations
                SET allocated_amount = allocated_amount + v_to_allocate,
                    status = CASE
                        WHEN allocated_amount + v_to_allocate >= net_amount THEN 'paid'
                        ELSE 'partially_paid'
                    END
                WHERE id = p_new_obligation_id;

                INSERT INTO public.allocation_events (
                    event_type,
                    allocation_id,
                    transaction_id,
                    obligation_id,
                    entity_type,
                    entity_id,
                    amount,
                    reason,
                    changed_by,
                    metadata
                )
                VALUES (
                    'allocation_transferred',
                    v_new_allocation_id,
                    v_allocation.payment_transaction_id,
                    p_new_obligation_id,
                    v_new.entity_type,
                    v_new.entity_id,
                    v_to_allocate,
                    'reallocated after atomic obligation replacement',
                    p_changed_by,
                    jsonb_build_object(
                        'voidedObligationId', p_voided_obligation_id,
                        'voidedAllocationId', v_allocation.id
                    )
                );

                v_excess := v_excess - v_to_allocate;
            END IF;
        END IF;

        IF v_excess > 0 THEN
            INSERT INTO public.account_credits (
                entity_type,
                entity_id,
                amount,
                remaining_amount,
                source,
                source_transaction_id,
                source_allocation_id,
                source_obligation_id,
                status,
                created_by,
                metadata
            )
            VALUES (
                v_credit_entity_type,
                v_credit_entity_id,
                v_excess,
                v_excess,
                'correction_excess',
                v_allocation.payment_transaction_id,
                v_allocation.id,
                p_voided_obligation_id,
                CASE
                    WHEN EXISTS (
                        SELECT 1
                        FROM claim_apply_private.guard
                        WHERE xid = pg_current_xact_id_if_assigned()
                          AND order_id = v_old.order_id
                          AND lab_id = v_credit_entity_id
                          AND v_credit_entity_type = 'external_lab'
                    ) THEN 'review'
                    ELSE 'active'
                END,
                p_changed_by,
                jsonb_strip_nulls(jsonb_build_object(
                    'voidedObligationId', p_voided_obligation_id,
                    'voidedObligationEntityId', v_old.entity_id,
                    'derivedPayerEntityId', v_credit_entity_id,
                    'legacySourceMismatch', CASE WHEN NOT v_tx_matches_old THEN TRUE ELSE NULL END,
                    'newObligationId', CASE WHEN v_tx_matches_new THEN p_new_obligation_id ELSE NULL END,
                    'crossEntitySkippedObligationId', CASE WHEN p_new_obligation_id IS NOT NULL AND NOT v_tx_matches_new THEN p_new_obligation_id ELSE NULL END
                ))
            )
            RETURNING id INTO v_credit_id;

            INSERT INTO public.allocation_events (
                event_type,
                credit_id,
                transaction_id,
                obligation_id,
                entity_type,
                entity_id,
                amount,
                reason,
                changed_by,
                metadata
            )
            VALUES (
                'credit_created',
                v_credit_id,
                v_allocation.payment_transaction_id,
                p_voided_obligation_id,
                v_credit_entity_type,
                v_credit_entity_id,
                v_excess,
                CASE
                    WHEN NOT v_tx_matches_old
                        THEN 'returned to source transaction payer after legacy cross-entity mismatch'
                    WHEN p_new_obligation_id IS NOT NULL AND NOT v_same_entity
                        THEN 'returned to original entity credit after cross-entity obligation move'
                    ELSE 'excess from atomic obligation replacement'
                END,
                p_changed_by,
                jsonb_build_object('voidedAllocationId', v_allocation.id)
            );

            v_recipients := v_recipients || jsonb_build_array(jsonb_build_object(
                'entity_type', v_credit_entity_type,
                'entity_id', v_credit_entity_id,
                'direction', v_credit_direction
            ));
        END IF;
    END LOOP;

    FOR v_recip IN
        SELECT DISTINCT
            x->>'entity_type' AS entity_type,
            (x->>'entity_id')::uuid AS entity_id,
            x->>'direction' AS direction
        FROM jsonb_array_elements(v_recipients) x
    LOOP
        PERFORM public.apply_entity_credits_fifo(
            v_recip.entity_type,
            v_recip.entity_id,
            v_recip.direction,
            p_changed_by
        );
    END LOOP;

    PERFORM public.apply_entity_credits_fifo(
        v_old.entity_type,
        v_old.entity_id,
        v_old.direction,
        p_changed_by
    );
END;
$$;

-- Fix 2: sync_single_order_obligation must pass NULL as replacement obligation
-- whenever the order's canonical entity changed (e.g. Lab A -> Lab B).
CREATE OR REPLACE FUNCTION public.sync_single_order_obligation(
    p_order_id UUID,
    p_entity_type TEXT,
    p_entity_id UUID,
    p_direction TEXT,
    p_trigger_type TEXT,
    p_trigger_status TEXT,
    p_trigger_date DATE,
    p_gross_amount NUMERIC,
    p_source TEXT,
    p_metadata JSONB,
    p_changed_by UUID,
    p_preserve_existing BOOLEAN DEFAULT FALSE
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
    v_existing public.financial_obligations%ROWTYPE;
    v_old_id UUID;
    v_new_id UUID;
    v_due_date DATE;
    v_reallocation_target_id UUID;
    v_old_month DATE;
    v_new_month DATE;
BEGIN
    IF EXISTS (
        SELECT 1
        FROM claim_apply_private.guard
        WHERE xid = pg_current_xact_id_if_assigned()
          AND order_id = p_order_id
          AND (
              p_entity_type <> 'external_lab'
              OR p_direction <> 'payable'
              OR p_trigger_type IS DISTINCT FROM trigger_type
              OR (p_entity_id IS NOT NULL AND p_entity_id <> lab_id)
          )
    ) THEN
        RETURN;
    END IF;
    IF p_preserve_existing THEN
        RETURN;
    END IF;

    SELECT *
    INTO v_existing
    FROM public.financial_obligations
    WHERE order_id = p_order_id
      AND entity_type = p_entity_type
      AND direction = p_direction
      AND trigger_type = p_trigger_type
      AND source = p_source
      AND status NOT IN ('void', 'written_off')
    FOR UPDATE;

    IF FOUND
       AND p_entity_id IS NOT NULL
       AND p_gross_amount IS NOT NULL
       AND p_gross_amount >= 0
       AND v_existing.entity_id = p_entity_id
       AND v_existing.gross_amount = p_gross_amount
       AND v_existing.trigger_status IS NOT DISTINCT FROM p_trigger_status THEN
        RETURN;
    END IF;

    IF NOT FOUND AND (p_entity_id IS NULL OR p_gross_amount IS NULL OR p_gross_amount < 0) THEN
        RETURN;
    END IF;

    IF NOT FOUND AND p_entity_id IS NOT NULL AND p_gross_amount IS NOT NULL AND p_gross_amount > 0 AND p_trigger_date IS NOT NULL THEN
        IF EXISTS (
            SELECT 1 FROM public.financial_obligations f
            WHERE f.order_id = p_order_id AND f.entity_type = p_entity_type AND f.direction = p_direction
        ) THEN
            LOCK TABLE public.accounting_closed_months IN SHARE MODE;
            v_new_month := date_trunc('month', p_trigger_date)::date;
            IF p_entity_type = 'external_lab' THEN
                PERFORM public.lock_lab_month(p_entity_id, v_new_month);
                IF public.lab_month_locked(p_entity_id, v_new_month) THEN
                    RAISE EXCEPTION 'Lab accounting month is closed (%) for target obligation',
                        to_char(p_trigger_date, 'YYYY-MM');
                END IF;
            ELSIF EXISTS (SELECT 1 FROM public.accounting_closed_months WHERE month = v_new_month) THEN
                RAISE EXCEPTION 'Accounting month is closed (%) for target obligation',
                    to_char(p_trigger_date, 'YYYY-MM');
            END IF;
        END IF;
    END IF;

    IF FOUND THEN
        LOCK TABLE public.accounting_closed_months IN SHARE MODE;
        v_old_month := date_trunc('month', v_existing.trigger_date)::date;
        IF p_entity_id IS NOT NULL AND p_gross_amount IS NOT NULL AND p_gross_amount >= 0 AND p_trigger_date IS NOT NULL THEN
            v_new_month := date_trunc('month', p_trigger_date)::date;
        END IF;

        IF v_existing.entity_type = 'external_lab'
           AND p_entity_type = 'external_lab' AND p_entity_id IS NOT NULL AND v_new_month IS NOT NULL THEN
            IF (p_entity_id, v_new_month) < (v_existing.entity_id, v_old_month) THEN
                PERFORM public.lock_lab_month(p_entity_id, v_new_month);
                PERFORM public.lock_lab_month(v_existing.entity_id, v_old_month);
            ELSE
                PERFORM public.lock_lab_month(v_existing.entity_id, v_old_month);
                IF (p_entity_id, v_new_month) IS DISTINCT FROM (v_existing.entity_id, v_old_month) THEN
                    PERFORM public.lock_lab_month(p_entity_id, v_new_month);
                END IF;
            END IF;
        ELSE
            IF v_existing.entity_type = 'external_lab' THEN
                PERFORM public.lock_lab_month(v_existing.entity_id, v_old_month);
            END IF;
            IF p_entity_type = 'external_lab' AND p_entity_id IS NOT NULL AND v_new_month IS NOT NULL THEN
                PERFORM public.lock_lab_month(p_entity_id, v_new_month);
            END IF;
        END IF;

        IF v_existing.entity_type = 'external_lab' THEN
            IF public.lab_month_locked(v_existing.entity_id, v_old_month) THEN
                RAISE EXCEPTION 'Lab accounting month is closed (%) for existing obligation %',
                    to_char(v_existing.trigger_date, 'YYYY-MM'), v_existing.id;
            END IF;
        ELSIF EXISTS (SELECT 1 FROM public.accounting_closed_months WHERE month = v_old_month) THEN
            RAISE EXCEPTION 'Accounting month is closed (%) for existing obligation %',
                to_char(v_existing.trigger_date, 'YYYY-MM'), v_existing.id;
        END IF;

        IF p_entity_id IS NOT NULL AND p_gross_amount IS NOT NULL AND p_gross_amount >= 0 AND p_trigger_date IS NOT NULL THEN
            IF p_entity_type = 'external_lab' THEN
                IF public.lab_month_locked(p_entity_id, v_new_month) THEN
                    RAISE EXCEPTION 'Lab accounting month is closed (%) for target obligation',
                        to_char(p_trigger_date, 'YYYY-MM');
                END IF;
            ELSIF EXISTS (SELECT 1 FROM public.accounting_closed_months WHERE month = v_new_month) THEN
                RAISE EXCEPTION 'Accounting month is closed (%) for target obligation',
                    to_char(p_trigger_date, 'YYYY-MM');
            END IF;
        END IF;
    END IF;

    IF FOUND THEN
        v_old_id := v_existing.id;
        UPDATE public.financial_obligations
        SET status = 'void',
            notes = 'Superseded by atomic order financial synchronization V2',
            metadata = COALESCE(metadata, '{}'::jsonb) || jsonb_build_object(
                'voidReason', 'order_financial_state_changed',
                'voidedAt', timezone('utc', now()),
                'workflowVersion', 2
            )
        WHERE id = v_old_id;
    END IF;

    IF p_entity_id IS NOT NULL AND p_gross_amount IS NOT NULL AND p_gross_amount >= 0 THEN
        v_due_date := public.calculate_financial_obligation_due_date(p_entity_type, p_entity_id, p_trigger_date);
        INSERT INTO public.financial_obligations(
            order_id, entity_type, entity_id, direction, trigger_type,
            trigger_status, trigger_date, due_date, gross_amount,
            adjustment_amount, net_amount, allocated_amount, status,
            source, metadata, created_by
        ) VALUES (
            p_order_id, p_entity_type, p_entity_id, p_direction, p_trigger_type,
            p_trigger_status, p_trigger_date, v_due_date, p_gross_amount,
            0, p_gross_amount, 0, 'unpaid', p_source,
            COALESCE(p_metadata, '{}'::jsonb) || jsonb_build_object(
                'atomicSync', TRUE,
                'workflowVersion', 2,
                'replacedObligationId', v_old_id
            ),
            p_changed_by
        )
        RETURNING id INTO v_new_id;
    END IF;

    IF v_old_id IS NOT NULL THEN
        v_reallocation_target_id := CASE
            WHEN v_new_id IS NOT NULL
             AND v_existing.entity_type = p_entity_type
             AND v_existing.direction = p_direction
             AND public.resolve_allocation_canonical_entity_id(p_entity_type, v_existing.entity_id)
                 IS NOT DISTINCT FROM public.resolve_allocation_canonical_entity_id(p_entity_type, p_entity_id)
            THEN v_new_id
            ELSE NULL
        END;
        PERFORM public.reallocate_voided_obligation_allocations(v_old_id, v_reallocation_target_id, p_changed_by);
    END IF;

    IF v_new_id IS NOT NULL THEN
        PERFORM public.apply_entity_credits_fifo(p_entity_type, p_entity_id, p_direction, p_changed_by);
    END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.resolve_allocation_canonical_entity_id(TEXT, UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.guard_payment_allocation_entity_match() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.reallocate_voided_obligation_allocations(UUID, UUID, UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.sync_single_order_obligation(UUID, TEXT, UUID, TEXT, TEXT, TEXT, DATE, NUMERIC, TEXT, JSONB, UUID, BOOLEAN) FROM PUBLIC, anon, authenticated;

-- Suppress deferred lab auto-reconciliation during targeted repair migrations
CREATE OR REPLACE FUNCTION public.lab_auto_allocation_allowed(p_lab UUID)
RETURNS BOOLEAN
LANGUAGE sql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
    SELECT COALESCE(current_setting('orca.suppress_lab_auto_reconcile', TRUE), '0') <> '1'
       AND NOT EXISTS (
           SELECT 1 FROM claim_apply_private.guard g
           WHERE g.lab_id = p_lab AND g.xid = pg_current_xact_id_if_assigned()
       );
$$;
GRANT EXECUTE ON FUNCTION public.lab_auto_allocation_allowed(UUID) TO authenticated, service_role, postgres;
REVOKE ALL ON FUNCTION public.lab_auto_allocation_allowed(UUID) FROM public, anon;

-- Generic doctor/designer credit FIFO must skip closed accounting months
CREATE OR REPLACE FUNCTION public.apply_entity_credits_fifo(
    p_entity_type TEXT,
    p_entity_id UUID,
    p_direction TEXT,
    p_changed_by UUID DEFAULT NULL
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
    v_credit public.account_credits%ROWTYPE;
    v_obligation public.financial_obligations%ROWTYPE;
    v_amount NUMERIC(12, 2);
    v_allocation_id UUID;
BEGIN
    IF p_entity_type = 'external_lab' AND EXISTS (
        SELECT 1 FROM public.suppliers s WHERE s.id = p_entity_id
            AND coalesce(s.supplier_type, 'external_lab') = 'external_lab'
    ) THEN RETURN; END IF;
    IF EXISTS (SELECT 1 FROM claim_apply_private.guard WHERE xid = pg_current_xact_id_if_assigned() AND p_entity_type = 'external_lab') THEN RETURN; END IF;

    LOCK TABLE public.accounting_closed_months IN SHARE MODE;

    FOR v_credit IN
        SELECT *
        FROM public.account_credits
        WHERE entity_type = p_entity_type
          AND entity_id = p_entity_id
          AND status = 'active'
          AND remaining_amount > 0
          AND source_transaction_id IS NOT NULL
        ORDER BY created_at, id
        FOR UPDATE
    LOOP
        FOR v_obligation IN
            SELECT *
            FROM public.financial_obligations
            WHERE entity_type = p_entity_type
              AND entity_id = p_entity_id
              AND direction = p_direction
              AND status IN ('unpaid', 'partially_paid')
              AND remaining_amount > 0
              AND NOT EXISTS (
                  SELECT 1 FROM public.accounting_closed_months m
                  WHERE m.month = date_trunc('month', trigger_date)::date
              )
            ORDER BY due_date, trigger_date, created_at, id
            FOR UPDATE
        LOOP
            EXIT WHEN v_credit.remaining_amount <= 0;

            v_amount := LEAST(v_credit.remaining_amount, v_obligation.remaining_amount);
            IF v_amount <= 0 THEN CONTINUE; END IF;

            INSERT INTO public.payment_allocations (
                payment_transaction_id, obligation_id, entity_type, entity_id, direction,
                allocated_amount, allocation_method, status, allocated_by, metadata
            )
            VALUES (
                v_credit.source_transaction_id, v_obligation.id, p_entity_type, p_entity_id, p_direction,
                v_amount, 'credit_auto_apply', 'active', p_changed_by,
                jsonb_build_object('creditId', v_credit.id, 'automaticFifo', true)
            )
            RETURNING id INTO v_allocation_id;

            UPDATE public.financial_obligations
            SET allocated_amount = allocated_amount + v_amount,
                status = CASE WHEN allocated_amount + v_amount >= net_amount THEN 'paid' ELSE 'partially_paid' END
            WHERE id = v_obligation.id;

            UPDATE public.account_credits
            SET remaining_amount = remaining_amount - v_amount,
                status = CASE WHEN remaining_amount - v_amount <= 0 THEN 'used' ELSE 'active' END
            WHERE id = v_credit.id
            RETURNING * INTO v_credit;

            INSERT INTO public.allocation_events (
                event_type, allocation_id, transaction_id, obligation_id, credit_id,
                entity_type, entity_id, amount, reason, changed_by, metadata
            )
            VALUES (
                'credit_applied', v_allocation_id, v_credit.source_transaction_id, v_obligation.id, v_credit.id,
                p_entity_type, p_entity_id, v_amount, 'automatic FIFO credit application', p_changed_by,
                jsonb_build_object('creditId', v_credit.id, 'automaticFifo', true)
            );
        END LOOP;
    END LOOP;
END;
$$;
REVOKE ALL ON FUNCTION public.apply_entity_credits_fifo(TEXT, UUID, TEXT, UUID) FROM PUBLIC, anon, authenticated;

COMMIT;
