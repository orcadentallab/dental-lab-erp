-- Retired in Phase 6: orders.status, aaa_guard_direct_legacy_order_status_write,
-- and create_redo_order_atomic have been dropped.
BEGIN;
SET search_path TO public, extensions;
SELECT plan(2);

SELECT ok(
    NOT EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'orders' AND column_name = 'status'
    ),
    'Phase 6 retired public.orders.status'
);

SELECT ok(
    to_regprocedure('public.create_redo_order_atomic(uuid,text,text,numeric,numeric)') IS NULL,
    'Phase 6 retired legacy create_redo_order_atomic'
);

SELECT * FROM finish();
ROLLBACK;
