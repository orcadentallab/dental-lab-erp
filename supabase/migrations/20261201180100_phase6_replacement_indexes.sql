-- Phase 6 (2/4): build V2 replacement indexes concurrently.
-- IMPORTANT: Non-transactional. Must execute outside BEGIN/COMMIT before 20261201180300_phase6_retire_orders_status.sql.
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_orders_delivery_date_v2
    ON public.orders (delivery_date, production_status, issue_state);
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_orders_retention_lookup_v2
    ON public.orders (doctor_id, created_at, production_status, issue_state)
    WHERE is_deleted = false;
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_orders_v2_status_total_price
    ON public.orders (production_status, issue_state) INCLUDE (total_price);
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_orders_v2_status_cost
    ON public.orders (production_status, issue_state) INCLUDE (cost);
