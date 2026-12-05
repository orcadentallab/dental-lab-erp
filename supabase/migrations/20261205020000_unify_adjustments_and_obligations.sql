BEGIN;
SET LOCAL lock_timeout = '5s';

-- =============================================================================
-- 1. ADDITIVE SCHEMA CHANGES
-- =============================================================================

ALTER TABLE public.financial_obligations
    ADD COLUMN IF NOT EXISTS adjustment_id UUID REFERENCES public.adjustments(id) ON DELETE SET NULL;

ALTER TABLE public.financial_obligations
    DROP CONSTRAINT IF EXISTS obligation_order_or_qc_settlement;

ALTER TABLE public.financial_obligations
    ADD CONSTRAINT obligation_order_or_qc_settlement
    CHECK ((order_id IS NOT NULL) OR (design_qc_assignment_id IS NOT NULL) OR (adjustment_id IS NOT NULL) OR (source = 'adjustment' AND status = 'void'));

CREATE UNIQUE INDEX IF NOT EXISTS uq_financial_obligation_adjustment
    ON public.financial_obligations (adjustment_id)
    WHERE adjustment_id IS NOT NULL AND status <> 'void';

ALTER TABLE public.adjustments
    ADD COLUMN IF NOT EXISTS lab_month_event_id UUID REFERENCES public.lab_month_events(id) ON DELETE RESTRICT;

CREATE UNIQUE INDEX IF NOT EXISTS uq_adjustments_lab_month_event
    ON public.adjustments (lab_month_event_id)
    WHERE lab_month_event_id IS NOT NULL;

ALTER TABLE public.account_credits
    ADD COLUMN IF NOT EXISTS source_adjustment_id UUID REFERENCES public.adjustments(id) ON DELETE SET NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uq_account_credits_source_adjustment
    ON public.account_credits (source_adjustment_id)
    WHERE source_adjustment_id IS NOT NULL AND status <> 'void';

ALTER TABLE public.allocation_events
    DROP CONSTRAINT IF EXISTS allocation_events_event_type_check;

ALTER TABLE public.allocation_events
    ADD CONSTRAINT allocation_events_event_type_check
    CHECK (event_type = ANY (ARRAY[
        'allocation_created'::text,
        'allocation_reversed'::text,
        'allocation_transferred'::text,
        'credit_created'::text,
        'credit_applied'::text,
        'manual_override_applied'::text,
        'supplier_payment_review_required'::text,
        'adjustment_applied'::text,
        'adjustment_reversed'::text
    ]));

CREATE TABLE IF NOT EXISTS public.adjustment_obligation_applications (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    adjustment_id UUID REFERENCES public.adjustments(id) ON DELETE SET NULL,
    source_adjustment_id_snapshot UUID NOT NULL,
    obligation_id UUID NOT NULL REFERENCES public.financial_obligations(id) ON DELETE RESTRICT,
    entity_type TEXT NOT NULL CHECK (entity_type IN ('doctor', 'external_lab', 'designer')),
    entity_id UUID NOT NULL,
    applied_amount NUMERIC(12, 2) NOT NULL CHECK (applied_amount > 0),
    status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'reversed')),
    reversed_at TIMESTAMPTZ,
    reversed_reason TEXT,
    created_by UUID,
    created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now())
);

CREATE INDEX IF NOT EXISTS idx_adj_obl_app_active_adj
    ON public.adjustment_obligation_applications (adjustment_id)
    WHERE status = 'active';

CREATE INDEX IF NOT EXISTS idx_adj_obl_app_active_obl
    ON public.adjustment_obligation_applications (obligation_id)
    WHERE status = 'active';

ALTER TABLE public.adjustment_obligation_applications ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS adjustment_obligation_applications_select_finance ON public.adjustment_obligation_applications;
CREATE POLICY adjustment_obligation_applications_select_finance
    ON public.adjustment_obligation_applications
    FOR SELECT
    TO authenticated
    USING (public.get_my_role() IN ('admin', 'accountant'));

GRANT SELECT ON TABLE public.adjustment_obligation_applications TO authenticated;
GRANT ALL ON TABLE public.adjustment_obligation_applications TO service_role;

-- =============================================================================
-- 2. UPDATE DELIVERED DOCTOR OBLIGATION INTEGRITY GUARD
-- =============================================================================

CREATE OR REPLACE FUNCTION public.assert_delivered_doctor_obligation_integrity(p_order_id UUID)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
    v_order public.orders%ROWTYPE;
BEGIN
    SELECT *
    INTO v_order
    FROM public.orders
    WHERE id = p_order_id;

    IF NOT FOUND
       OR COALESCE(v_order.is_deleted, FALSE)
       OR v_order.production_status IS DISTINCT FROM 'final_delivered'
       OR COALESCE(v_order.issue_state, 'none') IN (
           'cancelled',
           'rejected',
           'redo',
           'returned',
           'doctor_rejected',
           'lab_rejected'
       )
       OR v_order.doctor_id IS NULL
       OR COALESCE(v_order.total_price, 0) <= 0 THEN
        RETURN;
    END IF;

    IF NOT EXISTS (
        SELECT 1
        FROM public.financial_obligations obligation
        WHERE obligation.order_id = v_order.id
          AND obligation.entity_type = 'doctor'
          AND obligation.entity_id = v_order.doctor_id
          AND obligation.direction = 'receivable'
          AND obligation.trigger_type = 'doctor_delivered'
          AND obligation.source = 'order'
          AND obligation.status <> 'void'
          AND obligation.gross_amount = v_order.total_price
          AND obligation.adjustment_amount <= 0
          AND obligation.net_amount = obligation.gross_amount + obligation.adjustment_amount
          AND ABS(obligation.adjustment_amount) = COALESCE((
              SELECT SUM(a.applied_amount)
              FROM public.adjustment_obligation_applications a
              WHERE a.obligation_id = obligation.id
                AND a.status = 'active'
          ), 0)
    ) THEN
        RAISE EXCEPTION
            'Delivered order % must have one matching active doctor receivable',
            v_order.id;
    END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.assert_delivered_doctor_obligation_integrity(UUID) FROM PUBLIC, anon, authenticated;

-- =============================================================================
-- 3. CORE UNIFIED ADJUSTMENT <-> OBLIGATION SYNC FUNCTIONS
-- =============================================================================

CREATE OR REPLACE FUNCTION public.adjustment_financial_mapping(
    p_entity_type TEXT,
    p_type TEXT,
    OUT obl_entity_type TEXT,
    OUT direction TEXT,
    OUT effect TEXT
)
LANGUAGE plpgsql
IMMUTABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
    IF p_entity_type = 'doctor' THEN
        obl_entity_type := 'doctor';
        direction := 'receivable';
        effect := CASE WHEN p_type = 'charge' THEN 'increase' ELSE 'decrease' END;
    ELSIF p_entity_type = 'supplier' THEN
        obl_entity_type := 'external_lab';
        direction := 'payable';
        effect := CASE WHEN p_type = 'credit' THEN 'increase' ELSE 'decrease' END;
    ELSIF p_entity_type = 'designer' THEN
        obl_entity_type := 'designer';
        direction := 'payable';
        effect := CASE WHEN p_type = 'credit' THEN 'increase' ELSE 'decrease' END;
    ELSE
        RAISE EXCEPTION 'Unsupported adjustment entity_type: %', p_entity_type;
    END IF;
END;
$$;

CREATE OR REPLACE FUNCTION public.apply_adjustment_credits_to_open_obligations(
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
    v_canonical_id UUID;
    v_credit RECORD;
    v_obl RECORD;
    v_credit_rem NUMERIC(12, 2);
    v_apply NUMERIC(12, 2);
BEGIN
    IF p_entity_id IS NULL THEN
        RETURN;
    END IF;

    IF COALESCE(current_setting('orca.applying_adjustment_credits', TRUE), '0') = '1' THEN
        RETURN;
    END IF;

    PERFORM set_config('orca.applying_adjustment_credits', '1', TRUE);

    v_canonical_id := public.resolve_allocation_canonical_entity_id(p_entity_type, p_entity_id);

    LOCK TABLE public.accounting_closed_months IN SHARE MODE;

    FOR v_credit IN
        SELECT c.*
        FROM public.account_credits c
        WHERE c.source_adjustment_id IS NOT NULL
          AND c.entity_type = p_entity_type
          AND public.resolve_allocation_canonical_entity_id(c.entity_type, c.entity_id) = v_canonical_id
          AND c.status = 'active'
          AND c.remaining_amount > 0
        ORDER BY c.created_at, c.id
        FOR UPDATE
    LOOP
        v_credit_rem := v_credit.remaining_amount;

        FOR v_obl IN
            SELECT f.*
            FROM public.financial_obligations f
            WHERE f.entity_type = p_entity_type
              AND f.direction = p_direction
              AND public.resolve_allocation_canonical_entity_id(f.entity_type, f.entity_id) = v_canonical_id
              AND f.status IN ('unpaid', 'partially_paid')
              AND f.remaining_amount > 0
              AND (
                  p_entity_type NOT IN ('doctor', 'external_lab')
                  OR NOT public.lab_month_locked(f.entity_id, date_trunc('month', f.trigger_date)::date)
              )
            ORDER BY f.due_date, f.trigger_date, f.created_at, f.id
            FOR UPDATE
        LOOP
            EXIT WHEN v_credit_rem <= 0;

            v_apply := LEAST(v_credit_rem, v_obl.remaining_amount);
            IF v_apply <= 0 THEN
                CONTINUE;
            END IF;

            UPDATE public.financial_obligations
            SET adjustment_amount = adjustment_amount - v_apply,
                net_amount = net_amount - v_apply,
                status = CASE
                    WHEN net_amount - v_apply <= allocated_amount THEN 'paid'
                    WHEN allocated_amount > 0 THEN 'partially_paid'
                    ELSE 'unpaid'
                END
            WHERE id = v_obl.id;

            INSERT INTO public.adjustment_obligation_applications (
                adjustment_id,
                source_adjustment_id_snapshot,
                obligation_id,
                entity_type,
                entity_id,
                applied_amount,
                status,
                created_by
            ) VALUES (
                v_credit.source_adjustment_id,
                v_credit.source_adjustment_id,
                v_obl.id,
                p_entity_type,
                v_canonical_id,
                v_apply,
                'active',
                p_changed_by
            );

            v_credit_rem := v_credit_rem - v_apply;

            UPDATE public.account_credits
            SET remaining_amount = v_credit_rem,
                status = CASE WHEN v_credit_rem <= 0 THEN 'used' ELSE 'active' END
            WHERE id = v_credit.id;

            INSERT INTO public.allocation_events (
                event_type,
                obligation_id,
                credit_id,
                entity_type,
                entity_id,
                amount,
                reason,
                changed_by,
                metadata
            ) VALUES (
                'adjustment_applied',
                v_obl.id,
                v_credit.id,
                p_entity_type,
                v_canonical_id,
                v_apply,
                'Adjustment credit applied to open obligation',
                p_changed_by,
                jsonb_build_object('adjustmentId', v_credit.source_adjustment_id)
            );
        END LOOP;
    END LOOP;

    PERFORM set_config('orca.applying_adjustment_credits', '0', TRUE);
END;
$$;

CREATE OR REPLACE FUNCTION public.reverse_adjustment_applications_for_obligation(
    p_obligation_id UUID,
    p_reason TEXT,
    p_changed_by UUID DEFAULT NULL
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
    v_app RECORD;
    v_credit_id UUID;
BEGIN
    FOR v_app IN
        SELECT *
        FROM public.adjustment_obligation_applications
        WHERE obligation_id = p_obligation_id
          AND status = 'active'
        ORDER BY created_at, id
        FOR UPDATE
    LOOP
        UPDATE public.adjustment_obligation_applications
        SET status = 'reversed',
            reversed_at = timezone('utc', now()),
            reversed_reason = COALESCE(p_reason, 'Obligation voided')
        WHERE id = v_app.id;

        UPDATE public.account_credits
        SET remaining_amount = LEAST(amount, remaining_amount + v_app.applied_amount),
            status = 'active'
        WHERE source_adjustment_id = v_app.source_adjustment_id_snapshot
          AND status <> 'void'
        RETURNING id INTO v_credit_id;

        INSERT INTO public.allocation_events (
            event_type,
            obligation_id,
            credit_id,
            entity_type,
            entity_id,
            amount,
            reason,
            changed_by,
            metadata
        ) VALUES (
            'adjustment_reversed',
            p_obligation_id,
            v_credit_id,
            v_app.entity_type,
            v_app.entity_id,
            v_app.applied_amount,
            COALESCE(p_reason, 'Adjustment application reversed on voided obligation'),
            p_changed_by,
            jsonb_build_object('adjustmentId', v_app.source_adjustment_id_snapshot)
        );
    END LOOP;
END;
$$;

-- Update reallocate_voided_obligation_allocations (preserving closed-month locks & source-tx credit owner from 20261205010000)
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
          AND status <> 'void'
        FOR UPDATE;

        IF FOUND THEN
            v_same_entity :=
                v_new.entity_type = v_old.entity_type
                AND v_new.direction = v_old.direction
                AND public.resolve_allocation_canonical_entity_id(v_new.entity_type, v_new.entity_id)
                    IS NOT DISTINCT FROM public.resolve_allocation_canonical_entity_id(v_old.entity_type, v_old.entity_id);
        END IF;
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

    PERFORM public.reverse_adjustment_applications_for_obligation(
        p_voided_obligation_id,
        'Obligation voided',
        p_changed_by
    );

    IF v_same_entity THEN
        PERFORM public.apply_adjustment_credits_to_open_obligations(
            v_new.entity_type,
            v_new.entity_id,
            v_new.direction,
            p_changed_by
        );
        SELECT * INTO v_new FROM public.financial_obligations WHERE id = p_new_obligation_id FOR UPDATE;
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

    PERFORM public.apply_adjustment_credits_to_open_obligations(
        v_old.entity_type,
        v_old.entity_id,
        v_old.direction,
        p_changed_by
    );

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

CREATE OR REPLACE FUNCTION public.reverse_adjustment_effects(
    p_adjustment_id UUID,
    p_reason TEXT,
    p_changed_by UUID DEFAULT NULL
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
    v_obl public.financial_obligations%ROWTYPE;
    v_app RECORD;
    v_target public.financial_obligations%ROWTYPE;
    v_new_adj NUMERIC(12, 2);
    v_new_net NUMERIC(12, 2);
BEGIN
    SELECT *
    INTO v_obl
    FROM public.financial_obligations
    WHERE adjustment_id = p_adjustment_id
      AND status <> 'void'
    FOR UPDATE;

    IF FOUND THEN
        UPDATE public.financial_obligations
        SET status = 'void',
            notes = COALESCE(p_reason, 'Adjustment reversed')
        WHERE id = v_obl.id;

        PERFORM public.reallocate_voided_obligation_allocations(v_obl.id, NULL, p_changed_by);
    END IF;

    FOR v_app IN
        SELECT *
        FROM public.adjustment_obligation_applications
        WHERE (adjustment_id = p_adjustment_id OR source_adjustment_id_snapshot = p_adjustment_id)
          AND status = 'active'
        ORDER BY created_at, id
        FOR UPDATE
    LOOP
        SELECT *
        INTO v_target
        FROM public.financial_obligations
        WHERE id = v_app.obligation_id
        FOR UPDATE;

        IF FOUND AND v_target.status NOT IN ('void', 'written_off') THEN
            v_new_adj := v_target.adjustment_amount + v_app.applied_amount;
            v_new_net := v_target.net_amount + v_app.applied_amount;

            UPDATE public.financial_obligations
            SET adjustment_amount = v_new_adj,
                net_amount = v_new_net,
                status = CASE
                    WHEN v_new_net <= allocated_amount THEN 'paid'
                    WHEN allocated_amount > 0 THEN 'partially_paid'
                    ELSE 'unpaid'
                END
            WHERE id = v_target.id;
        END IF;

        UPDATE public.adjustment_obligation_applications
        SET status = 'reversed',
            reversed_at = timezone('utc', now()),
            reversed_reason = COALESCE(p_reason, 'Adjustment reversed')
        WHERE id = v_app.id;

        INSERT INTO public.allocation_events (
            event_type,
            obligation_id,
            entity_type,
            entity_id,
            amount,
            reason,
            changed_by,
            metadata
        ) VALUES (
            'adjustment_reversed',
            v_app.obligation_id,
            v_app.entity_type,
            v_app.entity_id,
            v_app.applied_amount,
            COALESCE(p_reason, 'Adjustment reversed'),
            p_changed_by,
            jsonb_build_object('adjustmentId', p_adjustment_id)
        );
    END LOOP;

    UPDATE public.account_credits
    SET status = 'void',
        remaining_amount = 0
    WHERE source_adjustment_id = p_adjustment_id
      AND status <> 'void';
END;
$$;

CREATE OR REPLACE FUNCTION public.apply_adjustment_effects(
    p_adj public.adjustments,
    p_changed_by UUID DEFAULT NULL
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
    v_obl_entity_type TEXT;
    v_direction TEXT;
    v_effect TEXT;
    v_canonical_id UUID;
    v_due_date DATE;
    v_created_by UUID;
BEGIN
    IF p_adj.lab_month_event_id IS NOT NULL OR COALESCE(p_adj.amount, 0) <= 0 THEN
        RETURN;
    END IF;

    SELECT m.obl_entity_type, m.direction, m.effect
    INTO v_obl_entity_type, v_direction, v_effect
    FROM public.adjustment_financial_mapping(p_adj.entity_type, p_adj.type) m;

    v_canonical_id := public.resolve_allocation_canonical_entity_id(v_obl_entity_type, p_adj.entity_id);

    SELECT u.id INTO v_created_by
    FROM public.users u
    WHERE u.id = COALESCE(p_changed_by, p_adj.created_by)
       OR u.auth_id = COALESCE(p_changed_by, p_adj.created_by)
    LIMIT 1;

    IF v_effect = 'increase' THEN
        v_due_date := public.calculate_financial_obligation_due_date(v_obl_entity_type, v_canonical_id, p_adj.date);

        INSERT INTO public.financial_obligations (
            order_id,
            adjustment_id,
            entity_type,
            entity_id,
            direction,
            trigger_type,
            trigger_status,
            trigger_date,
            due_date,
            gross_amount,
            adjustment_amount,
            net_amount,
            allocated_amount,
            status,
            source,
            notes,
            metadata,
            created_by
        ) VALUES (
            NULL,
            p_adj.id,
            v_obl_entity_type,
            v_canonical_id,
            v_direction,
            'manual_adjustment',
            p_adj.type,
            p_adj.date,
            v_due_date,
            p_adj.amount,
            0,
            p_adj.amount,
            0,
            'unpaid',
            'adjustment',
            p_adj.reason,
            jsonb_build_object(
                'adjustmentId', p_adj.id,
                'entityType', p_adj.entity_type,
                'adjustmentType', p_adj.type,
                'serviceChargeKind', p_adj.service_charge_kind,
                'shippingOrderId', p_adj.shipping_order_id
            ),
            COALESCE(v_created_by, NULL)
        );
    ELSE
        INSERT INTO public.account_credits (
            entity_type,
            entity_id,
            amount,
            remaining_amount,
            source,
            source_transaction_id,
            source_adjustment_id,
            status,
            created_by,
            metadata
        ) VALUES (
            v_obl_entity_type,
            v_canonical_id,
            p_adj.amount,
            p_adj.amount,
            CASE WHEN v_obl_entity_type = 'doctor' THEN 'manual_credit' ELSE 'supplier_credit' END,
            NULL,
            p_adj.id,
            'active',
            COALESCE(v_created_by, NULL),
            jsonb_build_object(
                'adjustmentId', p_adj.id,
                'reason', p_adj.reason,
                'adjustmentDate', p_adj.date
            )
        );

        PERFORM public.apply_adjustment_credits_to_open_obligations(
            v_obl_entity_type,
            v_canonical_id,
            v_direction,
            COALESCE(p_changed_by, p_adj.created_by)
        );
    END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.adjustment_financial_mapping(TEXT, TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.apply_adjustment_credits_to_open_obligations(TEXT, UUID, TEXT, UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.reverse_adjustment_applications_for_obligation(UUID, TEXT, UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.reallocate_voided_obligation_allocations(UUID, UUID, UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.reverse_adjustment_effects(UUID, TEXT, UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.apply_adjustment_effects(public.adjustments, UUID) FROM PUBLIC, anon, authenticated;

-- =============================================================================
-- 4. TRIGGERS ON FINANCIAL_OBLIGATIONS AND ADJUSTMENTS
-- =============================================================================

CREATE OR REPLACE FUNCTION public.apply_adjustment_credits_on_obligation_trigger()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
    IF NEW.status IN ('unpaid', 'partially_paid') AND NEW.remaining_amount > 0 THEN
        PERFORM public.apply_adjustment_credits_to_open_obligations(
            NEW.entity_type,
            NEW.entity_id,
            NEW.direction,
            NEW.created_by
        );
    END IF;
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trigger_a_apply_adjustment_credits_on_obligation ON public.financial_obligations;
CREATE TRIGGER trigger_a_apply_adjustment_credits_on_obligation
AFTER INSERT ON public.financial_obligations
FOR EACH ROW
EXECUTE FUNCTION public.apply_adjustment_credits_on_obligation_trigger();

CREATE OR REPLACE FUNCTION public.guard_adjustment_mutations_trigger()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
    v_lab_action BOOLEAN := COALESCE(current_setting('orca.lab_month_action_active', TRUE), '0') = '1';
BEGIN
    IF TG_OP = 'INSERT' AND NEW.lab_month_event_id IS NOT NULL AND NOT v_lab_action THEN
        RAISE EXCEPTION 'لا يمكن تعيين lab_month_event_id مباشرة؛ يُدار عبر تسويات مطالبات المعامل فقط.'
            USING ERRCODE = '42501';
    END IF;

    IF TG_OP = 'UPDATE' AND NEW.lab_month_event_id IS DISTINCT FROM OLD.lab_month_event_id AND NOT v_lab_action THEN
        RAISE EXCEPTION 'لا يمكن تعديل lab_month_event_id مباشرة؛ يُدار عبر تسويات مطالبات المعامل فقط.'
            USING ERRCODE = '42501';
    END IF;

    IF TG_OP IN ('UPDATE', 'DELETE') AND OLD.lab_month_event_id IS NOT NULL AND NOT v_lab_action THEN
        RAISE EXCEPTION 'التسوية مرتبطة بمطالبة معمل؛ لا يمكن تعديلها أو حذفها من هنا. استخدم إلغاء التسوية من مطالبات المعامل.'
            USING ERRCODE = '42501';
    END IF;

    IF TG_OP IN ('INSERT', 'UPDATE') AND COALESCE(NEW.amount, 0) <= 0 THEN
        RAISE EXCEPTION 'مبلغ القيد يجب أن يكون أكبر من صفر'
            USING ERRCODE = '22023';
    END IF;

    IF NOT v_lab_action THEN
        IF TG_OP = 'INSERT' OR (TG_OP = 'UPDATE' AND (NEW.date, NEW.entity_type) IS DISTINCT FROM (OLD.date, OLD.entity_type)) THEN
            IF NEW.entity_type = 'doctor' THEN
                LOCK TABLE public.accounting_closed_months IN SHARE MODE;
                IF public.lab_month_locked(NEW.entity_id, date_trunc('month', NEW.date)::date) THEN
                    NEW.date := (statement_timestamp() AT TIME ZONE 'Africa/Cairo')::date;
                    IF public.lab_month_locked(NEW.entity_id, date_trunc('month', NEW.date)::date) THEN
                        RAISE EXCEPTION 'Current doctor accounting month is closed';
                    END IF;
                END IF;
            END IF;
        END IF;

        IF TG_OP = 'DELETE' OR (TG_OP = 'UPDATE' AND
            (OLD.entity_type, OLD.entity_id, OLD.type, OLD.amount, OLD.date)
            IS DISTINCT FROM (NEW.entity_type, NEW.entity_id, NEW.type, NEW.amount, NEW.date)) THEN
            IF OLD.entity_type = 'doctor' THEN
                LOCK TABLE public.accounting_closed_months IN SHARE MODE;
                IF public.lab_month_locked(OLD.entity_id, date_trunc('month', OLD.date)::date)
                   OR EXISTS (
                       SELECT 1
                       FROM public.adjustment_obligation_applications app
                       JOIN public.financial_obligations f ON f.id = app.obligation_id
                       WHERE app.source_adjustment_id_snapshot = OLD.id AND app.status = 'active'
                         AND public.lab_month_locked(f.entity_id, date_trunc('month', f.trigger_date)::date)
                   ) THEN
                    RAISE EXCEPTION 'Doctor accounting month is closed';
                END IF;
            END IF;
        END IF;

        IF TG_OP IN ('INSERT', 'UPDATE') AND NEW.entity_type = 'supplier' AND NEW.lab_month_event_id IS NULL THEN
            IF EXISTS (
                SELECT 1 FROM public.suppliers s
                WHERE s.id = NEW.entity_id AND COALESCE(s.supplier_type, 'external_lab') = 'external_lab'
            ) THEN
                PERFORM public.require_lab_month_open(NEW.entity_id, date_trunc('month', NEW.date)::date);
            END IF;
        END IF;

        IF TG_OP IN ('UPDATE', 'DELETE') AND OLD.entity_type = 'supplier' AND OLD.lab_month_event_id IS NULL THEN
            IF EXISTS (
                SELECT 1 FROM public.suppliers s
                WHERE s.id = OLD.entity_id AND COALESCE(s.supplier_type, 'external_lab') = 'external_lab'
            ) THEN
                PERFORM public.require_lab_month_open(OLD.entity_id, date_trunc('month', OLD.date)::date);
            END IF;
        END IF;
    END IF;

    IF TG_OP = 'DELETE' THEN
        RETURN OLD;
    END IF;
    RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.sync_adjustment_before_delete_trigger()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
    v_obl_entity_type TEXT;
    v_direction TEXT;
    v_effect TEXT;
    v_canonical_id UUID;
BEGIN
    IF OLD.lab_month_event_id IS NOT NULL THEN
        RETURN OLD;
    END IF;

    PERFORM public.reverse_adjustment_effects(OLD.id, 'Adjustment deleted', public.get_my_user_id());

    SELECT m.obl_entity_type, m.direction, m.effect
    INTO v_obl_entity_type, v_direction, v_effect
    FROM public.adjustment_financial_mapping(OLD.entity_type, OLD.type) m;

    v_canonical_id := public.resolve_allocation_canonical_entity_id(v_obl_entity_type, OLD.entity_id);

    PERFORM public.apply_adjustment_credits_to_open_obligations(
        v_obl_entity_type,
        v_canonical_id,
        v_direction,
        public.get_my_user_id()
    );

    IF v_obl_entity_type = 'doctor' THEN
        PERFORM public.reconcile_doctor_account_fifo(v_canonical_id, public.get_my_user_id());
    END IF;

    RETURN OLD;
END;
$$;

CREATE OR REPLACE FUNCTION public.sync_adjustment_after_write_trigger()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
    v_actor UUID := COALESCE(public.get_my_user_id(), NEW.created_by);
    v_old_obl_type TEXT;
    v_old_dir TEXT;
    v_old_eff TEXT;
    v_old_canon UUID;
    v_new_obl_type TEXT;
    v_new_dir TEXT;
    v_new_eff TEXT;
    v_new_canon UUID;
BEGIN
    IF NEW.lab_month_event_id IS NOT NULL THEN
        RETURN NEW;
    END IF;

    IF TG_OP = 'INSERT' THEN
        PERFORM public.apply_adjustment_effects(NEW, v_actor);
        RETURN NEW;
    END IF;

    IF (OLD.entity_type, OLD.entity_id, OLD.type, OLD.amount, OLD.date)
       IS DISTINCT FROM
       (NEW.entity_type, NEW.entity_id, NEW.type, NEW.amount, NEW.date) THEN
        PERFORM public.reverse_adjustment_effects(OLD.id, 'Adjustment updated', v_actor);
        PERFORM public.apply_adjustment_effects(NEW, v_actor);

        SELECT m.obl_entity_type, m.direction, m.effect
        INTO v_old_obl_type, v_old_dir, v_old_eff
        FROM public.adjustment_financial_mapping(OLD.entity_type, OLD.type) m;
        v_old_canon := public.resolve_allocation_canonical_entity_id(v_old_obl_type, OLD.entity_id);

        PERFORM public.apply_adjustment_credits_to_open_obligations(v_old_obl_type, v_old_canon, v_old_dir, v_actor);
        IF v_old_obl_type = 'doctor' THEN
            PERFORM public.reconcile_doctor_account_fifo(v_old_canon, v_actor);
        END IF;

        SELECT m.obl_entity_type, m.direction, m.effect
        INTO v_new_obl_type, v_new_dir, v_new_eff
        FROM public.adjustment_financial_mapping(NEW.entity_type, NEW.type) m;
        v_new_canon := public.resolve_allocation_canonical_entity_id(v_new_obl_type, NEW.entity_id);

        IF v_new_obl_type = 'doctor' AND v_new_canon IS DISTINCT FROM v_old_canon THEN
            PERFORM public.reconcile_doctor_account_fifo(v_new_canon, v_actor);
        END IF;
    ELSIF OLD.reason IS DISTINCT FROM NEW.reason THEN
        UPDATE public.financial_obligations
        SET notes = NEW.reason
        WHERE adjustment_id = NEW.id AND status <> 'void';

        UPDATE public.account_credits
        SET metadata = COALESCE(metadata, '{}'::jsonb) || jsonb_build_object('reason', NEW.reason)
        WHERE source_adjustment_id = NEW.id AND status <> 'void';
    END IF;

    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trigger_a_guard_adjustment_mutations ON public.adjustments;
CREATE TRIGGER trigger_a_guard_adjustment_mutations
BEFORE INSERT OR UPDATE OR DELETE ON public.adjustments
FOR EACH ROW
EXECUTE FUNCTION public.guard_adjustment_mutations_trigger();

DROP TRIGGER IF EXISTS trigger_b_sync_adjustment_before_delete ON public.adjustments;
CREATE TRIGGER trigger_b_sync_adjustment_before_delete
BEFORE DELETE ON public.adjustments
FOR EACH ROW
EXECUTE FUNCTION public.sync_adjustment_before_delete_trigger();

DROP TRIGGER IF EXISTS trigger_c_sync_adjustment_after_write ON public.adjustments;
CREATE TRIGGER trigger_c_sync_adjustment_after_write
AFTER INSERT OR UPDATE ON public.adjustments
FOR EACH ROW
EXECUTE FUNCTION public.sync_adjustment_after_write_trigger();

REVOKE ALL ON FUNCTION public.apply_adjustment_credits_on_obligation_trigger() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.guard_adjustment_mutations_trigger() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.sync_adjustment_before_delete_trigger() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.sync_adjustment_after_write_trigger() FROM PUBLIC, anon, authenticated;

-- =============================================================================
-- 5. UPDATE lab_month_action TO RECORD LINKED ADJUSTMENTS ON SETTLE / REVERSE
-- =============================================================================

CREATE OR REPLACE FUNCTION public.lab_month_action(
    p_lab UUID,
    p_period DATE,
    p_key UUID,
    p_action TEXT,
    p_reason TEXT,
    p_data JSONB
)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    e public.lab_month_events%ROWTYPE;
    prev public.lab_month_events%ROWTYPE;
    original UUID;
    item RECORD;
    f public.financial_obligations%ROWTYPE;
    snap JSONB;
    amount NUMERIC;
    days INTEGER;
    v_opening_date DATE;
    current_remaining NUMERIC;
    v_obligation_month DATE;
    v_total_amount NUMERIC(12, 2) := 0;
    v_adj_date DATE;
BEGIN
    IF NOT public.can_manage_lab_claims() THEN
        RAISE EXCEPTION 'Claims administrator required' USING ERRCODE = '42501';
    END IF;
    IF p_key IS NULL OR p_lab IS NULL OR p_period IS NULL OR extract(day FROM p_period) <> 1 OR nullif(btrim(p_reason), '') IS NULL THEN
        RAISE EXCEPTION 'Lab, month, request key and reason required';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.suppliers WHERE id = p_lab AND supplier_type = 'external_lab') THEN
        RAISE EXCEPTION 'Select an external lab';
    END IF;

    p_data := coalesce(p_data, '{}'::jsonb);
    PERFORM pg_advisory_xact_lock(hashtextextended(p_key::text, 22));
    PERFORM public.lock_lab_month(p_lab, p_period);

    SELECT * INTO e FROM public.lab_month_events WHERE id = p_key;
    IF FOUND THEN
        IF (e.lab_id, e.period, e.kind, e.reason, e.request) IS DISTINCT FROM (p_lab, p_period, p_action, btrim(p_reason), p_data) THEN
            RAISE EXCEPTION 'Request key reused with different input';
        END IF;
        RETURN e.id;
    END IF;

    IF p_action = 'reopen' THEN
        SELECT * INTO STRICT prev FROM public.lab_month_events
        WHERE lab_id = p_lab AND period = p_period AND kind IN ('close', 'reopen')
        ORDER BY occurred_at DESC, id DESC LIMIT 1;
        IF prev.kind <> 'close' OR prev.id IS DISTINCT FROM (p_data->>'closeId')::uuid THEN
            RAISE EXCEPTION 'Close revision changed';
        END IF;
        IF EXISTS (
            SELECT 1 FROM public.lab_month_events x
            WHERE x.lab_id = p_lab AND x.period > p_period AND x.kind = 'close'
              AND NOT EXISTS (SELECT 1 FROM public.lab_month_events r WHERE r.reversal_of = x.id)
        ) THEN
            RAISE EXCEPTION 'Reopen the later month first';
        END IF;
        original := prev.id;
    ELSE
        PERFORM public.require_lab_month_open(p_lab, p_period);
    END IF;

    CASE p_action
    WHEN 'close' THEN
        IF EXISTS (SELECT 1 FROM public.lab_claims WHERE lab_id = p_lab AND period = p_period AND status <> 'reviewed') THEN
            RAISE EXCEPTION 'Finish the claim review before closing';
        END IF;
        IF EXISTS (SELECT 1 FROM public.lab_claims WHERE lab_id = p_lab AND period < p_period AND NOT public.lab_month_locked(p_lab, period)) THEN
            RAISE EXCEPTION 'Close the prior claim month first';
        END IF;
        IF jsonb_array_length(public.lab_claim_cost_mismatches(p_lab, p_period)) > 0 THEN
            RAISE EXCEPTION 'Claim decisions differ from system order costs. Apply or correct them before closing.';
        END IF;
        snap := public.lab_month_statement(p_lab, p_period);
    WHEN 'cutoff' THEN
        days := (p_data->>'days')::integer;
        INSERT INTO public.lab_month_cutoffs(lab_id, days)
        VALUES (p_lab, days)
        ON CONFLICT (lab_id) DO UPDATE SET days = excluded.days;
    WHEN 'opening_date' THEN
        v_opening_date := (p_data->>'openingDate')::date;
        IF v_opening_date IS NULL OR NOT isfinite(v_opening_date) THEN
            RAISE EXCEPTION 'A valid opening balance date is required';
        END IF;
        INSERT INTO public.lab_month_cutoffs(lab_id, days, opening_date)
        VALUES (p_lab, 0, v_opening_date)
        ON CONFLICT (lab_id) DO UPDATE SET opening_date = excluded.opening_date;
    WHEN 'reverse_settlement' THEN
        SELECT * INTO STRICT prev FROM public.lab_month_events
        WHERE id = (p_data->>'settlementId')::uuid AND kind = 'settle' AND lab_id = p_lab AND period = p_period;
        IF EXISTS (SELECT 1 FROM public.lab_month_events r WHERE r.reversal_of = prev.id) THEN
            RAISE EXCEPTION 'Settlement already reversed';
        END IF;
        original := prev.id;
    WHEN 'reopen' THEN
        NULL;
    WHEN 'settle' THEN
        IF jsonb_typeof(p_data->'items') IS DISTINCT FROM 'array' OR jsonb_array_length(p_data->'items') = 0 THEN
            RAISE EXCEPTION 'Select settlement items';
        END IF;
    ELSE
        RAISE EXCEPTION 'Unsupported month action';
    END CASE;

    INSERT INTO public.lab_month_events
    VALUES (p_key, p_lab, p_period, p_action, btrim(p_reason), auth.uid(), p_data, snap, original, clock_timestamp());

    IF p_action IN ('settle', 'reverse_settlement') THEN
        FOR item IN
            SELECT id, v
            FROM jsonb_to_recordset(CASE WHEN p_action = 'settle' THEN p_data->'items' ELSE '[]'::jsonb END) AS x(id uuid, v numeric)
            UNION ALL
            SELECT obligation_id, -s.amount
            FROM public.lab_month_settlement_entries s
            WHERE s.event_id = original AND p_action = 'reverse_settlement'
            ORDER BY 1
        LOOP
            SELECT * INTO STRICT f
            FROM public.financial_obligations
            WHERE id = item.id AND entity_id = p_lab AND entity_type = 'external_lab' AND direction = 'payable'
              AND status NOT IN ('void', 'written_off')
            FOR UPDATE;

            v_obligation_month := date_trunc('month', f.trigger_date)::date;
            IF public.lab_month_locked(p_lab, v_obligation_month) THEN
                RAISE EXCEPTION 'لا يمكن تسوية مستحق في شهر مقفول (%). أعد فتح الشهر أولاً.', to_char(f.trigger_date, 'YYYY-MM');
            END IF;

            amount := item.v;
            IF p_action = 'settle' THEN
                SELECT remaining INTO current_remaining
                FROM public.lab_month_unmatched(p_lab, p_period)
                WHERE obligation_id = f.id AND bucket = 'settlement';
                IF NOT FOUND OR amount IS DISTINCT FROM current_remaining OR amount <= 0 THEN
                    RAISE EXCEPTION 'Settlement candidate changed';
                END IF;
            END IF;

            IF amount IS NULL OR f.net_amount - amount < f.allocated_amount THEN
                RAISE EXCEPTION 'Settlement would reduce below paid amount';
            END IF;

            UPDATE public.financial_obligations
            SET adjustment_amount = adjustment_amount - amount,
                net_amount = net_amount - amount,
                status = CASE
                    WHEN net_amount - amount = allocated_amount THEN 'paid'
                    WHEN allocated_amount > 0 THEN 'partially_paid'
                    ELSE 'unpaid'
                END
            WHERE id = f.id;

            INSERT INTO public.lab_month_settlement_entries VALUES (p_key, f.id, amount);
            v_total_amount := v_total_amount + abs(amount);
        END LOOP;

        IF v_total_amount > 0 THEN
            PERFORM set_config('orca.lab_month_action_active', '1', TRUE);
            v_adj_date := LEAST((now() AT TIME ZONE 'Africa/Cairo')::date, (p_period + interval '1 month - 1 day')::date);

            INSERT INTO public.adjustments (
                entity_type,
                entity_id,
                amount,
                type,
                date,
                reason,
                created_by,
                lab_month_event_id
            ) VALUES (
                'supplier',
                p_lab,
                v_total_amount,
                CASE WHEN p_action = 'settle' THEN 'charge' ELSE 'credit' END,
                v_adj_date,
                CASE WHEN p_action = 'settle'
                    THEN 'تسوية مطالبات ' || to_char(p_period, 'YYYY-MM') || ' — ' || btrim(p_reason)
                    ELSE 'إلغاء تسوية مطالبات ' || to_char(p_period, 'YYYY-MM') || ' — ' || btrim(p_reason)
                END,
                auth.uid(),
                p_key
            );
            PERFORM set_config('orca.lab_month_action_active', '0', TRUE);
        END IF;
    END IF;

    RETURN p_key;
END;
$$;

-- =============================================================================
-- 6. FIX INNER JOIN public.orders -> LEFT JOIN IN LAB READERS & RECONCILIATION
-- =============================================================================

CREATE OR REPLACE FUNCTION public.lab_month_unmatched(p_lab UUID, p_period DATE)
RETURNS TABLE(
    obligation_id UUID,
    case_id TEXT,
    patient_name TEXT,
    order_id UUID,
    accounting_date DATE,
    remaining NUMERIC,
    bucket TEXT,
    trigger_type TEXT
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
    WITH bounds AS (
        SELECT coalesce((SELECT opening_date FROM public.lab_month_cutoffs WHERE lab_id = p_lab), date '2026-10-31') AS opening_date
    )
    SELECT
        f.id,
        coalesce(o.case_id, 'تسوية'),
        coalesce(o.patient_name, adj.reason, f.notes, 'قيد تسوية'),
        f.order_id,
        f.trigger_date,
        f.remaining_amount,
        CASE WHEN f.trigger_date > b.opening_date THEN 'pending_next' ELSE 'settlement' END,
        f.trigger_type
    FROM public.financial_obligations f
    LEFT JOIN public.orders o ON o.id = f.order_id
    LEFT JOIN public.adjustments adj ON adj.id = f.adjustment_id
    CROSS JOIN bounds b
    WHERE public.can_manage_lab_claims()
      AND f.entity_type = 'external_lab'
      AND f.direction = 'payable'
      AND f.entity_id = p_lab
      AND f.status IN ('unpaid', 'partially_paid')
      AND f.remaining_amount > 0
      AND (
          f.order_id IS NULL
          OR NOT EXISTS (
              SELECT 1
              FROM public.lab_claim_lines l
              JOIN public.lab_claims c ON c.id = l.claim_id
              WHERE c.lab_id = p_lab
                AND c.period <= p_period
                AND l.raw_text->>'voidAtSource' IS DISTINCT FROM 'true'
                AND (l.matched_order_id = o.id OR (l.match_status = 'matched' AND l.suggested_order_id = o.id))
          )
      )
    ORDER BY f.trigger_date, f.id;
$$;

CREATE OR REPLACE FUNCTION public.lab_month_statement(p_lab UUID, p_period DATE)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    e public.lab_month_events%ROWTYPE;
    v_opening_date DATE;
    v_cutoff_days INTEGER;
    v_pending JSONB;
    v_settlement JSONB;
    v_reconciliation JSONB;
BEGIN
    IF NOT public.can_manage_lab_claims() THEN
        RAISE EXCEPTION 'Claims administrator required' USING ERRCODE = '42501';
    END IF;

    SELECT coalesce(opening_date, date '2026-10-31'), coalesce(days, 0)
    INTO v_opening_date, v_cutoff_days
    FROM public.lab_month_cutoffs
    WHERE lab_id = p_lab;

    v_opening_date := coalesce(v_opening_date, date '2026-10-31');
    v_cutoff_days := coalesce(v_cutoff_days, 0);

    SELECT coalesce(jsonb_agg(
        to_jsonb(u) || jsonb_build_object(
            'doctor_name', coalesce(d.name, ''),
            'service_name', coalesce((
                SELECT string_agg(DISTINCT i.product_type, '، ' ORDER BY i.product_type)
                FROM public.order_items i
                WHERE i.order_id = u.order_id
            ), ''),
            'candidateLine', CASE WHEN u.order_id IS NULL THEN NULL ELSE (
                SELECT min(l.line_no)
                FROM public.lab_claim_lines l
                JOIN public.lab_claims c ON c.id = l.claim_id
                WHERE c.lab_id = p_lab
                  AND c.period = p_period
                  AND (l.suggested_order_id = u.order_id OR nullif(btrim(l.raw_text->>'patientName'), '') = btrim(u.patient_name))
            ) END
        )
        ORDER BY u.accounting_date, u.case_id
    ), '[]'::jsonb)
    INTO v_pending
    FROM public.lab_month_unmatched(p_lab, p_period) u
    LEFT JOIN public.orders o ON o.id = u.order_id
    LEFT JOIN public.doctors d ON d.id = o.doctor_id
    WHERE u.bucket = 'pending_next';

    SELECT coalesce(jsonb_agg(
        to_jsonb(u) || jsonb_build_object(
            'doctor_name', coalesce(d.name, ''),
            'service_name', coalesce((
                SELECT string_agg(DISTINCT i.product_type, '، ' ORDER BY i.product_type)
                FROM public.order_items i
                WHERE i.order_id = u.order_id
            ), ''),
            'monthLocked', public.lab_month_locked(p_lab, date_trunc('month', u.accounting_date)::date)
        )
        ORDER BY u.accounting_date, u.case_id
    ), '[]'::jsonb)
    INTO v_settlement
    FROM public.lab_month_unmatched(p_lab, p_period) u
    LEFT JOIN public.orders o ON o.id = u.order_id
    LEFT JOIN public.doctors d ON d.id = o.doctor_id
    WHERE u.bucket = 'settlement';

    WITH unpaid_after AS (
        SELECT
            f.id AS obligation_id,
            f.order_id,
            coalesce(o.case_id, 'تسوية') AS case_id,
            coalesce(o.patient_name, adj.reason, f.notes, 'قيد تسوية') AS patient_name,
            coalesce(d.name, '') AS doctor_name,
            coalesce((
                SELECT string_agg(DISTINCT i.product_type, '، ' ORDER BY i.product_type)
                FROM public.order_items i
                WHERE i.order_id = o.id
            ), '') AS service_name,
            f.trigger_date AS accounting_date,
            f.net_amount,
            f.allocated_amount,
            f.remaining_amount AS remaining,
            (
                f.order_id IS NOT NULL
                AND EXISTS (
                    SELECT 1
                    FROM public.lab_claim_lines l
                    JOIN public.lab_claims c ON c.id = l.claim_id
                    WHERE c.lab_id = p_lab
                      AND c.period <= p_period
                      AND l.raw_text->>'voidAtSource' IS DISTINCT FROM 'true'
                      AND (l.matched_order_id = o.id OR (l.match_status = 'matched' AND l.suggested_order_id = o.id))
                )
            ) AS in_claim
        FROM public.financial_obligations f
        LEFT JOIN public.orders o ON o.id = f.order_id
        LEFT JOIN public.adjustments adj ON adj.id = f.adjustment_id
        LEFT JOIN public.doctors d ON d.id = o.doctor_id
        WHERE f.entity_type = 'external_lab'
          AND f.direction = 'payable'
          AND f.entity_id = p_lab
          AND f.status IN ('unpaid', 'partially_paid')
          AND f.remaining_amount > 0
          AND f.trigger_date > v_opening_date
        ORDER BY f.trigger_date, coalesce(o.case_id, 'تسوية'), f.id
    ),
    older_unpaid AS (
        SELECT coalesce(sum(f.remaining_amount), 0) AS total
        FROM public.financial_obligations f
        WHERE f.entity_type = 'external_lab'
          AND f.direction = 'payable'
          AND f.entity_id = p_lab
          AND f.status IN ('unpaid', 'partially_paid')
          AND f.remaining_amount > 0
          AND f.trigger_date <= v_opening_date
    ),
    pay_rows AS (
        SELECT
            t.id,
            t.date,
            t.amount,
            coalesce(t.description, '') AS description,
            coalesce(sum(a.allocated_amount) FILTER (WHERE a.status = 'active' AND f.trigger_date > v_opening_date), 0) AS allocated_after,
            coalesce(sum(a.allocated_amount) FILTER (WHERE a.status = 'active' AND f.trigger_date <= v_opening_date), 0) AS allocated_older,
            t.amount - coalesce(sum(a.allocated_amount) FILTER (WHERE a.status = 'active'), 0) AS unallocated
        FROM public.transactions t
        LEFT JOIN public.payment_allocations a ON a.payment_transaction_id = t.id
        LEFT JOIN public.financial_obligations f ON f.id = a.obligation_id
        WHERE t.entity_id = p_lab
          AND t.entity_type = 'supplier'
          AND t.type = 'expense'
          AND t.category = 'supplier_payment'
          AND t.status = 'approved'
        GROUP BY t.id, t.date, t.amount, t.description
        HAVING t.date > v_opening_date
            OR coalesce(sum(a.allocated_amount) FILTER (WHERE a.status = 'active' AND f.trigger_date > v_opening_date), 0) > 0
            OR (t.amount - coalesce(sum(a.allocated_amount) FILTER (WHERE a.status = 'active'), 0)) > 0
        ORDER BY t.date DESC, t.id
    )
    SELECT jsonb_build_object(
        'ourBalance', coalesce((SELECT sum(remaining) FROM unpaid_after), 0),
        'olderBalance', (SELECT total FROM older_unpaid),
        'unpaidAfterOpening', coalesce((SELECT jsonb_agg(to_jsonb(u)) FROM unpaid_after u), '[]'::jsonb),
        'payments', coalesce((SELECT jsonb_agg(to_jsonb(p)) FROM pay_rows p), '[]'::jsonb)
    ) INTO v_reconciliation;

    SELECT * INTO e
    FROM public.lab_month_events
    WHERE lab_id = p_lab AND period = p_period AND kind IN ('close', 'reopen')
    ORDER BY occurred_at DESC, id DESC
    LIMIT 1;

    IF e.kind = 'close' THEN
        RETURN e.snapshot || jsonb_build_object(
            'locked', true,
            'closeId', e.id,
            'openingDate', v_opening_date,
            'cutoffDays', v_cutoff_days,
            'pending', v_pending,
            'settlementCandidates', v_settlement,
            'reconciliation', v_reconciliation
        );
    END IF;

    RETURN public.lab_month_values(p_lab, p_period)
        || jsonb_build_object(
            'locked', public.lab_month_locked(p_lab, p_period),
            'closeId', CASE WHEN e.kind = 'close' THEN e.id END,
            'openingDate', v_opening_date,
            'cutoffDays', v_cutoff_days,
            'pending', v_pending,
            'settlementCandidates', v_settlement,
            'reconciliation', v_reconciliation
        );
END;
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
            AND NOT public.lab_month_locked(p_lab, date_trunc('month', f.trigger_date)::date)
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
                    coalesce(o.case_id, 'ADJ-' || left(adj.id::text, 8)) AS case_id
                FROM public.financial_obligations f
                LEFT JOIN public.orders o ON o.id = f.order_id
                LEFT JOIN public.adjustments adj ON adj.id = f.adjustment_id
                WHERE f.entity_type = 'external_lab' AND f.entity_id = p_lab AND f.direction = 'payable'
                    AND f.status IN ('unpaid', 'partially_paid') AND f.remaining_amount > 0
                    AND NOT public.lab_month_locked(p_lab, date_trunc('month', f.trigger_date)::date)
                ORDER BY f.due_date, f.trigger_date, f.created_at, f.id
                FOR NO KEY UPDATE OF f NOWAIT
            LOOP
                EXIT WHEN source_remaining <= 0;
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

REVOKE ALL ON FUNCTION claim_apply_private.reconcile_lab_payments(UUID, UUID, BOOLEAN) FROM PUBLIC, anon, authenticated;

COMMIT;
