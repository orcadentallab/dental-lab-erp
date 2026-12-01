-- Rollout evidence only: literal legacy snapshot selection vs the approved
-- V2 compatibility projection. Do not alter snapshot calculation formulas.
BEGIN READ ONLY;
SET LOCAL statement_timeout = '15s';
WITH projected AS (
  SELECT id, status AS legacy,
    public.derive_order_legacy_compat_status_v2(production_status,issue_state,intake_state) AS v2,
    coalesce(total_price,0) AS amount
  FROM public.orders
), rules AS (
  SELECT ARRAY['Delivered','Completed','Ready','Try In','Try In Approved',
      'Under Production','In Progress','Under Design','Waiting Dr Approval','New Case',
      'Pending','Pending Review','Returned for Adjustments','Rejected'] AS accepted
), compared AS (
  SELECT id, amount, coalesce(legacy=ANY(accepted),false) AS was_included,
         coalesce(v2=ANY(accepted),false) AS would_be_included
  FROM projected CROSS JOIN rules
)
SELECT count(*) FILTER (WHERE was_included) AS legacy_orders,
       count(*) FILTER (WHERE would_be_included) AS v2_orders,
       count(*) FILTER (WHERE was_included IS DISTINCT FROM would_be_included) AS changed_order_ids,
       sum(amount) FILTER (WHERE was_included) AS legacy_total,
       sum(amount) FILTER (WHERE would_be_included) AS v2_total
FROM compared;
ROLLBACK;
