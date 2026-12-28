BEGIN;
SET LOCAL lock_timeout = '5s';

-- Additive migration: cashbox_adjustments
-- Tracks manual or reconciliation-linked balance adjustments for cashboxes
-- without affecting doctor/supplier/designer adjustments or P&L transactions.

CREATE TABLE IF NOT EXISTS public.cashbox_adjustments (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    cashbox_id UUID NOT NULL REFERENCES public.cashboxes(id) ON DELETE RESTRICT,
    amount NUMERIC(12, 2) NOT NULL CHECK (amount > 0),
    type TEXT NOT NULL CHECK (type IN ('increase', 'decrease')),
    date DATE NOT NULL DEFAULT CURRENT_DATE,
    reason TEXT NOT NULL CHECK (length(btrim(reason)) > 0),
    reconciliation_id UUID REFERENCES public.cashbox_reconciliations(id) ON DELETE SET NULL,
    created_by UUID REFERENCES public.users(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now())
);

CREATE INDEX IF NOT EXISTS idx_cashbox_adjustments_cashbox_date
    ON public.cashbox_adjustments (cashbox_id, date DESC);

CREATE UNIQUE INDEX IF NOT EXISTS uq_cashbox_adjustments_reconciliation
    ON public.cashbox_adjustments (reconciliation_id)
    WHERE reconciliation_id IS NOT NULL;

ALTER TABLE public.cashbox_adjustments ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "cashbox_adjustments_select" ON public.cashbox_adjustments;
CREATE POLICY "cashbox_adjustments_select"
    ON public.cashbox_adjustments
    FOR SELECT
    TO authenticated
    USING (public.get_my_role() = ANY (ARRAY['admin'::text, 'accountant'::text, 'coordinator'::text]));

DROP POLICY IF EXISTS "cashbox_adjustments_insert" ON public.cashbox_adjustments;
CREATE POLICY "cashbox_adjustments_insert"
    ON public.cashbox_adjustments
    FOR INSERT
    TO authenticated
    WITH CHECK (public.get_my_role() = ANY (ARRAY['admin'::text, 'accountant'::text, 'coordinator'::text]));

DROP POLICY IF EXISTS "cashbox_adjustments_update" ON public.cashbox_adjustments;
CREATE POLICY "cashbox_adjustments_update"
    ON public.cashbox_adjustments
    FOR UPDATE
    TO authenticated
    USING (public.get_my_role() = 'admin'::text)
    WITH CHECK (public.get_my_role() = 'admin'::text);

DROP POLICY IF EXISTS "cashbox_adjustments_delete" ON public.cashbox_adjustments;
CREATE POLICY "cashbox_adjustments_delete"
    ON public.cashbox_adjustments
    FOR DELETE
    TO authenticated
    USING (public.get_my_role() = 'admin'::text);

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.cashbox_adjustments TO authenticated;
GRANT ALL ON TABLE public.cashbox_adjustments TO service_role;

COMMIT;
