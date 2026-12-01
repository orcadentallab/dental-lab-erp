-- Sensitive historical input; keep exports outside Git.
BEGIN READ ONLY;
SELECT jsonb_build_object('format','phase6-allocation-v1',
    'doctors',(SELECT coalesce(jsonb_agg(to_jsonb(t)), '[]') FROM (select id, name, parent_id, is_center from doctors order by name nulls last) t),
    'suppliers',(SELECT coalesce(jsonb_agg(to_jsonb(t)), '[]') FROM (select id, name from suppliers order by name nulls last) t),
    'orders',(SELECT coalesce(jsonb_agg(to_jsonb(t)), '[]') FROM (select id, case_id, patient_name, doctor_id, supplier_id, status, total_price, cost, manual_cost, discount, design_price, workflow_type, delivery_date, actual_delivery_date, created_at, is_archived, rejected_lab_cost from orders order by created_at, id) t),
    'protected_counts',jsonb_build_object('financial_obligations',(SELECT count(*) FROM financial_obligations),
        'payment_allocations',(SELECT count(*) FROM payment_allocations),'account_credits',(SELECT count(*) FROM account_credits),
        'allocation_events',(SELECT count(*) FROM allocation_events),'financial_exception_reviews',(SELECT count(*) FROM financial_exception_reviews),
        'transactions',(SELECT count(*) FROM transactions)),
    'transactions',(SELECT coalesce(jsonb_agg(to_jsonb(t)), '[]') FROM (select id, type, amount, date, category, description, entity_id, entity_type from transactions order by date, id) t),
    'financial_obligations',(SELECT coalesce(jsonb_agg(to_jsonb(t)), '[]') FROM (select id, order_id, entity_type, entity_id, direction, trigger_type, gross_amount, net_amount, allocated_amount, remaining_amount, status, due_date, trigger_date, created_at, metadata from financial_obligations where status <> 'void' order by due_date nulls last, trigger_date nulls last, created_at, id) t),
    'adjustments',(SELECT coalesce(jsonb_agg(to_jsonb(t)), '[]') FROM (select id, entity_type, entity_id, type, amount, date from adjustments order by date, id) t),
    'payment_allocations',(SELECT coalesce(jsonb_agg(to_jsonb(t)), '[]') FROM (select id from payment_allocations) t),
    'account_credits',(SELECT coalesce(jsonb_agg(to_jsonb(t)), '[]') FROM (select id from account_credits) t),
    'allocation_events',(SELECT coalesce(jsonb_agg(to_jsonb(t)), '[]') FROM (select id from allocation_events) t),
    'financial_exception_reviews',(SELECT coalesce(jsonb_agg(to_jsonb(t)), '[]') FROM (select id from financial_exception_reviews) t)
);
ROLLBACK;
