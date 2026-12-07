-- Phase 6 step 1: remove remaining runtime reads/writes of orders.status.
-- Idempotent: skips functions already on V2, fails closed on unexpected status reads.
DO $$
DECLARE
    definition text := pg_get_functiondef('public.void_mistaken_delivered_order(uuid,text)'::regprocedure);
    old_gate text := $gate$IF NOT COALESCE(
        v_order.production_status = 'final_delivered',
        lower(btrim(v_order.status)) IN ('delivered', 'completed'),
        FALSE
    ) THEN$gate$;
    patched text;
BEGIN
    IF definition !~ '\mv_order[.]status\M' THEN
        RETURN;
    END IF;
    patched := regexp_replace(
        definition,
        'IF\s+NOT\s+COALESCE\(\s*v_order\.production_status\s*=\s*''final_delivered'',\s*lower\(btrim\(v_order\.status\)\)\s+IN\s+\(''delivered'',\s*''completed''\),\s*FALSE\s*\)\s*THEN',
        'IF v_order.production_status IS DISTINCT FROM ''final_delivered'' THEN',
        'i'
    );
    IF patched = definition OR patched ~ '\mv_order[.]status\M' THEN
        RAISE EXCEPTION 'Unclassified void status read';
    END IF;
    EXECUTE patched;
END $$;

DO $$
DECLARE
    definition text := pg_get_functiondef('public.get_doctor_portal_cases()'::regprocedure);
    old_projection text := 'CASE WHEN o.status IN(''Delivered'',''Completed'') THEN ''final_delivered'' ELSE o.production_status END';
    old_intake text := 'o.status=''Pending Review''';
    old_delivery text := ' OR o.status IN(''Delivered'',''Completed'')';
BEGIN
    IF definition !~ '\mo[.]status\M' THEN
        RETURN;
    END IF;
    definition := replace(definition, old_projection, 'o.production_status');
    definition := replace(definition, old_intake, 'o.intake_state=''pending_review''');
    definition := replace(definition, old_delivery, '');
    IF definition ~ '\mo[.]status\M' THEN
        RAISE EXCEPTION 'Unclassified portal status read';
    END IF;
    EXECUTE definition;
END $$;

DO $$
DECLARE
    def text := pg_get_functiondef('public.create_redo_order_atomic_v2(uuid,text,text,text,numeric,uuid,text,text)'::regprocedure);
    patched text;
BEGIN
    IF strpos(def, 'shade, status, delivery_date') = 0
       AND strpos(def, '''New Case'', v_original.delivery_date') = 0 THEN
        IF def ~ '\m(o|v_order|orders)[.]status\M' THEN
            RAISE EXCEPTION 'Unexpected redo definition';
        END IF;
        RETURN;
    END IF;
    IF strpos(def, 'shade, status, delivery_date') = 0
       OR strpos(def, '''New Case'', v_original.delivery_date') = 0 THEN
        RAISE EXCEPTION 'Unexpected redo definition';
    END IF;
    patched := replace(replace(def, 'shade, status, delivery_date', 'shade, delivery_date'),
        '''New Case'', v_original.delivery_date', 'v_original.delivery_date');
    IF patched ~ '\m(o|v_order|orders)[.]status\M' THEN
        RAISE EXCEPTION 'Unclassified redo status reference';
    END IF;
    EXECUTE patched;
END $$;

DO $$
DECLARE
    d text := pg_get_functiondef('public.admin_update_rejection_financials_atomic(uuid,numeric,numeric,text,numeric,text,text)'::regprocedure);
    legacy text := 'OR status IN (''Doctor Rejected'', ''Lab Rejected'', ''Rejected'')';
    patched text;
BEGIN
    IF strpos(d, legacy) = 0 THEN
        IF d ~ '\m(OR|AND)[[:space:]]+status[[:space:]]+IN\M' THEN
            RAISE EXCEPTION 'Settlement function definition drift';
        END IF;
        RETURN;
    END IF;
    patched := replace(d, legacy, 'OR issue_state IN (''doctor_rejected'', ''lab_rejected'')');
    IF patched ~ '\m(OR|AND)[[:space:]]+status[[:space:]]+IN\M' THEN
        RAISE EXCEPTION 'Unclassified settlement status reference';
    END IF;
    EXECUTE patched;
END $$;

DO $$
DECLARE
    definition text;
    patched text;
BEGIN
    IF to_regprocedure('public.lab_order_effective_cost(uuid)') IS NULL THEN
        RETURN;
    END IF;
    definition := pg_get_functiondef('public.lab_order_effective_cost(uuid)'::regprocedure);
    IF definition !~ '\mo[.]status\M' THEN
        RETURN;
    END IF;
    patched := regexp_replace(
        definition,
        'if\s+lower\(coalesce\(o\.status::text,\s*''''\)\)\s+in\s+\(''cancelled'',\s*''canceled''\)\s+or\s+',
        'if ',
        'i'
    );
    IF patched = definition OR patched ~ '\mo[.]status\M' THEN
        RAISE EXCEPTION 'Unclassified lab_order_effective_cost status reference';
    END IF;
    EXECUTE patched;
END $$;

DO $$
DECLARE
    definition text;
    patched text;
BEGIN
    IF to_regprocedure('public.compute_lab_claim_suggestions(uuid)') IS NULL THEN
        RETURN;
    END IF;
    definition := pg_get_functiondef('public.compute_lab_claim_suggestions(uuid)'::regprocedure);
    patched := definition;
    IF definition !~ '\mo[.]status\M' AND definition !~ '\morder_status\M' THEN
        RETURN;
    END IF;
    patched := replace(patched, 'o.supplier_id,o.status order_status,o.lab_cost', 'o.supplier_id,o.lab_cost');
    patched := regexp_replace(
        patched,
        'lower\(coalesce\(o\.order_status::text,''''\)\)\s+in\s+\(''canceled'',''cancelled''\)\s+or\s*',
        '',
        'i'
    );
    patched := replace(
        patched,
        'and coalesce(o.order_status::text,'''') not in (''Cancelled'',''Canceled'')',
        'and coalesce(o.issue_state,'''') not in (''cancelled'',''canceled'')'
    );
    IF patched ~ '\mo[.]status\M' OR patched ~ '\morder_status\M' THEN
        RAISE EXCEPTION 'Unclassified compute_lab_claim_suggestions status reference';
    END IF;
    EXECUTE patched;
END $$;

DO $$
DECLARE
    definition text;
    patched text;
BEGIN
    IF to_regprocedure('public.submit_doctor_portal_case(uuid,jsonb)') IS NULL THEN
        RETURN;
    END IF;
    definition := pg_get_functiondef('public.submit_doctor_portal_case(uuid,jsonb)'::regprocedure);
    IF definition !~* 'insert\s+into\s+(public\.)?orders\s*\([^)]*\bstatus\b' THEN
        RETURN;
    END IF;
    patched := regexp_replace(
        definition,
        'status,\s*production_status,\s*issue_state,\s*technician_status',
        'intake_state,production_status,issue_state,technician_status',
        'i'
    );
    patched := regexp_replace(
        patched,
        '''Pending Review'',\s*''not_started'',\s*''none'',\s*''Pending''',
        '''pending_review'',''not_started'',''none'',''Pending''',
        'i'
    );
    IF patched = definition OR patched ~* 'insert\s+into\s+(public\.)?orders\s*\([^)]*\bstatus\b' THEN
        RAISE EXCEPTION 'Unclassified submit_doctor_portal_case status write';
    END IF;
    EXECUTE patched;
END $$;

DO $$
DECLARE
    definition text;
    patched text;
BEGIN
    IF to_regprocedure('public.create_my_order_request_with_destination(text,jsonb,text,text,text,text,date,numeric,text,text)') IS NULL THEN
        RETURN;
    END IF;
    definition := pg_get_functiondef('public.create_my_order_request_with_destination(text,jsonb,text,text,text,text,date,numeric,text,text)'::regprocedure);
    IF definition !~* 'insert\s+into\s+(public\.)?orders\s*\([^)]*\bstatus\b' THEN
        RETURN;
    END IF;
    patched := regexp_replace(
        definition,
        'status,\s*production_status,\s*issue_state,\s*technician_status',
        'intake_state,production_status,issue_state,technician_status',
        'i'
    );
    patched := regexp_replace(
        patched,
        '''Pending Review'',\s*''not_started'',\s*''none'',\s*''Pending''',
        '''pending_review'',''not_started'',''none'',''Pending''',
        'i'
    );
    IF patched = definition OR patched ~* 'insert\s+into\s+(public\.)?orders\s*\([^)]*\bstatus\b' THEN
        RAISE EXCEPTION 'Unclassified create_my_order_request_with_destination status write';
    END IF;
    EXECUTE patched;
END $$;

CREATE OR REPLACE TRIGGER trg_order_drives_production
    AFTER INSERT OR UPDATE OF production_status, issue_state, design_submitted_at,
        delivery_type, workflow_type, is_deleted ON public.orders
    FOR EACH ROW EXECUTE FUNCTION public.trg_sync_production_from_order();
