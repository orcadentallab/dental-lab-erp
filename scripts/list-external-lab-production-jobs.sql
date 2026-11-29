-- Read-only audit: list external-lab orders (supplier_id IS NOT NULL, excluding
-- explicit reviewed internal routes) that received an internal production_jobs row
-- since the 2026-11-28 12:50 UTC cutover. No data is modified.

SELECT
    o.id AS order_id,
    o.case_id,
    o.created_at AS order_created_at,
    o.supplier_id,
    s.name AS supplier_name,
    o.workflow_type,
    o.production_status,
    o.issue_state,
    COUNT(DISTINCT pj.id) AS production_job_count,
    COUNT(psr.id) AS stage_run_count,
    MIN(pj.created_at) AS first_job_created_at,
    MAX(pj.created_at) AS last_job_created_at
FROM public.orders o
JOIN public.production_jobs pj
  ON pj.order_id = o.id
 AND NOT COALESCE(pj.is_backfilled, FALSE)
LEFT JOIN public.production_stage_runs psr
  ON psr.job_id = pj.id
LEFT JOIN public.suppliers s
  ON s.id = o.supplier_id
WHERE o.supplier_id IS NOT NULL
  AND COALESCE(o.is_deleted, FALSE) = FALSE
  AND COALESCE(o.route_override_id, '00000000-0000-0000-0000-000000000000'::uuid) NOT IN (
      'ba100000-0000-4000-8000-000000000001',
      'ba500000-0000-4000-8000-000000000001',
      'ba500000-0000-4000-8000-000000000002'
  )
  AND pj.created_at >= '2026-11-28 12:50:00+00'::timestamptz
GROUP BY
    o.id,
    o.case_id,
    o.created_at,
    o.supplier_id,
    s.name,
    o.workflow_type,
    o.production_status,
    o.issue_state
ORDER BY first_job_created_at DESC;
