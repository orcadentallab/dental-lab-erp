-- Forward-recovery script if orders.status must be restored after 04_retire_status.sql commits.
-- Note: Dropping orders.status is destructive; prefer restoring from the pre-release backup
-- when possible. This script re-creates the column, re-enables the legacy mirror, and
-- backfills orders.status from the authoritative V2 axes.
BEGIN;
SET LOCAL statement_timeout = '30s';
SET LOCAL lock_timeout = '3s';

ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS status TEXT;

UPDATE public.app_settings
SET value = 'on'
WHERE key = 'workflow_status_legacy_mirror';

UPDATE public.orders
SET status = public.derive_order_legacy_compat_status_v2(
    production_status,
    issue_state,
    intake_state
)
WHERE status IS NULL;

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM public.orders WHERE status IS NULL) THEN
        RAISE EXCEPTION 'Forward recovery failed: some orders still have NULL status';
    END IF;
END $$;

ALTER TABLE public.orders DROP CONSTRAINT IF EXISTS orders_status_check;
ALTER TABLE public.orders ADD CONSTRAINT orders_status_check CHECK (status IN (
    'Pending', 'In Progress', 'Completed', 'Delivered',
    'New Case', 'Under Design', 'Waiting Dr Approval', 'Under Production',
    'Try In', 'Try In Approved', 'Ready', 'Returned for Adjustments',
    'Doctor Rejected', 'Lab Rejected', 'Pending Review', 'Cancelled'
));

COMMIT;
