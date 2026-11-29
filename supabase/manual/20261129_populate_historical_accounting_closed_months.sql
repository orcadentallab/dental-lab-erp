-- Manual post-release step. Run only after AG confirms the historical closeout.
-- February 2025 is the first month present in the backup's order dates.
BEGIN;

INSERT INTO public.accounting_closed_months (month, reason)
SELECT month_start::date, 'Historical accounting closeout through September 2026'
FROM generate_series(
    timestamp '2025-02-01',
    timestamp '2026-09-01',
    interval '1 month'
) AS months(month_start)
ON CONFLICT (month) DO NOTHING;

COMMIT;

SELECT month, reason
FROM public.accounting_closed_months
WHERE month BETWEEN date '2025-02-01' AND date '2026-10-01'
ORDER BY month;
