-- Phase 6 step 4: retire legacy backfill/redo writers, status guard, check constraint, and orders.status column.
DROP FUNCTION IF EXISTS public.apply_workflow_v2_backfill(text) RESTRICT;
DROP FUNCTION IF EXISTS public.create_redo_order_atomic(uuid,text,text,numeric,numeric) RESTRICT;
DROP TRIGGER IF EXISTS aaa_guard_direct_legacy_order_status_write ON public.orders;
DROP FUNCTION IF EXISTS public.guard_direct_legacy_order_status_write() RESTRICT;
ALTER TABLE public.orders DROP CONSTRAINT IF EXISTS orders_status_check RESTRICT;

ALTER TABLE public.orders DROP COLUMN IF EXISTS status RESTRICT;
