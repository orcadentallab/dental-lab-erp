-- Sensitive historical inputs. Export privately; never commit the JSON.
BEGIN READ ONLY;
SELECT jsonb_build_object(
    'format','phase6-balance-v1',
    'doctors',(SELECT coalesce(jsonb_agg(jsonb_build_object('id',id,'name',name,'parent_id',parent_id) ORDER BY name,id),'[]') FROM public.doctors),
    'suppliers',(SELECT coalesce(jsonb_agg(jsonb_build_object('id',id,'name',name) ORDER BY name,id),'[]') FROM public.suppliers),
    'designers',(SELECT coalesce(jsonb_agg(jsonb_build_object('id',id,'name',name) ORDER BY name,id),'[]')
                 FROM public.users WHERE role='designer' OR custom_permissions::text LIKE '%designer%'),
    'orders',(SELECT coalesce(jsonb_agg(jsonb_build_object(
        'id',id,'doctor_id',doctor_id,'supplier_id',supplier_id,'designer_id',designer_id,
        'status',status,'workflow_type',workflow_type,'design_status',design_status,
        'total_price',total_price,'cost',cost,'design_price',design_price,'rejected_lab_cost',rejected_lab_cost
    ) ORDER BY created_at DESC,id),'[]') FROM public.orders),
    'transactions',(SELECT coalesce(jsonb_agg(jsonb_build_object('id',id,'type',type,'amount',amount,
        'entity_type',entity_type,'entity_id',entity_id,'date',date) ORDER BY date DESC,id),'[]') FROM public.transactions),
    'adjustments',(SELECT coalesce(jsonb_agg(jsonb_build_object('id',id,'type',type,'amount',amount,
        'entity_type',entity_type,'entity_id',entity_id) ORDER BY id),'[]') FROM public.adjustments)
);
ROLLBACK;
