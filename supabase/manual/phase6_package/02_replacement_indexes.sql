-- Phase 6 step 2: build V2 replacement indexes concurrently outside any transaction.
-- Run as a separate non-transactional step before 04_retire_status.sql.
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_orders_delivery_date_v2
    ON public.orders (delivery_date, production_status, issue_state);
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_orders_retention_lookup_v2
    ON public.orders (doctor_id, created_at, production_status, issue_state)
    WHERE is_deleted = false;
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_orders_v2_status_total_price
    ON public.orders (production_status, issue_state) INCLUDE (total_price);
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_orders_v2_status_cost
    ON public.orders (production_status, issue_state) INCLUDE (cost);
