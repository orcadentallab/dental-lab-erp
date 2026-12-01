BEGIN READ ONLY;
SET LOCAL statement_timeout = '15s';
SET LOCAL lock_timeout = '3s';

-- Report evidence, not a go/no-go assertion. Legacy values are not authoritative.
WITH target AS (
    SELECT id, case_id, issue_state, rejected_lab_cost, rejected_lab_cost_status
    FROM public.orders WHERE case_id IN ('1517-261018-520', '1517-261103-525')
), allocation_issues AS (
    SELECT f.id, o.case_id
    FROM public.financial_obligations f
    JOIN public.orders o ON o.id = f.order_id
    LEFT JOIN LATERAL (
        SELECT sum(p.allocated_amount) AS amount,
               count(*) FILTER (WHERE t.id IS NULL) AS missing_payments
        FROM public.payment_allocations p
        LEFT JOIN public.transactions t ON t.id = p.payment_transaction_id
        WHERE p.obligation_id = f.id
    ) p ON true
    WHERE p.missing_payments > 0
       OR (f.status NOT IN ('void','written_off')
           AND f.allocated_amount IS DISTINCT FROM coalesce(p.amount,0))
)
SELECT jsonb_build_object(
    'mirror', (SELECT value FROM public.app_settings WHERE key = 'workflow_status_legacy_mirror'),
    'missing_v2_axes', (SELECT count(*) FROM public.orders WHERE production_status IS NULL OR issue_state IS NULL),
    'allocation_review', (SELECT coalesce(jsonb_agg(a), '[]') FROM allocation_issues a),
    'redo_review', (SELECT jsonb_agg(jsonb_build_object(
        'case_id', o.case_id, 'issue_state', o.issue_state, 'cost', o.rejected_lab_cost,
        'review_status', o.rejected_lab_cost_status,
        'remake_events', (SELECT count(*) FROM public.order_events e WHERE e.order_id=o.id AND e.event_type='remake_requested'),
        'settlements', (SELECT jsonb_agg(jsonb_build_object('payee', s.name, 'net', f.net_amount, 'status', f.status))
            FROM public.financial_obligations f LEFT JOIN public.suppliers s ON s.id=f.entity_id
            WHERE f.order_id=o.id AND f.trigger_type='external_lab_issue_settlement')
    )) FROM target o),
    'direct_dependencies', (SELECT jsonb_agg(DISTINCT pg_describe_object(d.classid,d.objid,d.objsubid))
        FROM pg_depend d JOIN pg_attribute a ON a.attrelid=d.refobjid AND a.attnum=d.refobjsubid
        WHERE d.refclassid='pg_class'::regclass AND a.attrelid='public.orders'::regclass AND a.attname='status')
);
ROLLBACK;
