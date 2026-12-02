-- Retired in Phase 6: Phase 5 mirror-off observation column (orders.status)
-- and guard_direct_legacy_order_status_write have been dropped.
BEGIN;
SET search_path TO public, extensions;
SELECT plan(2);

SELECT ok(
    NOT EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'orders' AND column_name = 'status'
    ),
    'Phase 6 dropped legacy orders.status column'
);

SELECT ok(
    to_regprocedure('public.guard_direct_legacy_order_status_write()') IS NULL,
    'Phase 6 retired guard_direct_legacy_order_status_write()'
);

SELECT * FROM finish();
ROLLBACK;
