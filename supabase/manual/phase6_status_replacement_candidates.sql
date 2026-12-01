-- DRAFT: do not run as a release. These statements prepare replacements;
-- they do not grant clearance to remove the legacy column.
-- Run CREATE INDEX CONCURRENTLY statements individually, outside a transaction.
-- Check pg_index.indisvalid and EXPLAIN the actual V2 queries before accepting.
-- Existing idx_orders_production_status replaces standalone idx_orders_status.
CREATE INDEX CONCURRENTLY idx_orders_delivery_date_v2
    ON public.orders (delivery_date, production_status, issue_state);
CREATE INDEX CONCURRENTLY idx_orders_retention_lookup_v2
    ON public.orders (doctor_id, created_at, production_status, issue_state)
    WHERE is_deleted = false;
CREATE INDEX CONCURRENTLY idx_orders_v2_status_total_price
    ON public.orders (production_status, issue_state) INCLUDE (total_price);
CREATE INDEX CONCURRENTLY idx_orders_v2_status_cost
    ON public.orders (production_status, issue_state) INCLUDE (cost);

-- Keep all existing V2 trigger inputs. Do not touch the accounting-month guard.
BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '15s';
CREATE OR REPLACE TRIGGER trg_order_drives_production
    AFTER INSERT OR UPDATE OF production_status, issue_state, design_submitted_at,
        delivery_type, workflow_type, is_deleted ON public.orders
    FOR EACH ROW EXECUTE FUNCTION public.trg_sync_production_from_order();
ROLLBACK;
