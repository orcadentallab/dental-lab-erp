-- Disposable clone only. Run with psql -X -v ON_ERROR_STOP=1.
BEGIN;
SET LOCAL statement_timeout = '15s';
SET LOCAL lock_timeout = '3s';
DO $$
BEGIN
    IF current_database() <> 'orca_phase6_pristine_clone'
       OR inet_server_addr() IS NOT NULL
       OR (SELECT value FROM public.app_settings WHERE key='workflow_status_legacy_mirror') IS DISTINCT FROM 'off'
    THEN RAISE EXCEPTION 'Not the isolated mirror-off clone'; END IF;
END $$;

-- Preserve the historical results during the transaction. These are snapshots,
-- not proposed production replacements for live audit reports.
CREATE SCHEMA phase6_audit_archive;
REVOKE ALL ON SCHEMA phase6_audit_archive FROM PUBLIC, anon, authenticated;
CREATE TABLE phase6_audit_archive.parity AS TABLE public.workflow_v2_status_parity_audit;
CREATE TABLE phase6_audit_archive.backfill AS TABLE public.workflow_v2_backfill_dry_run;
CREATE TABLE phase6_audit_archive.backfill_review AS TABLE public.workflow_v2_backfill_effective_review;
CREATE TABLE phase6_audit_archive.parity_review AS TABLE public.workflow_v2_status_parity_review;
CREATE TABLE phase6_audit_archive.parity_gate AS TABLE public.workflow_v2_status_parity_gate;
REVOKE ALL ON ALL TABLES IN SCHEMA phase6_audit_archive FROM PUBLIC, anon, authenticated;
CREATE TEMP VIEW phase6_legacy_parity AS SELECT * FROM phase6_audit_archive.parity;
CREATE TEMP VIEW phase6_legacy_backfill AS SELECT * FROM phase6_audit_archive.backfill;
-- Retire the historical writer only inside this rollback rehearsal.
DROP FUNCTION public.apply_workflow_v2_backfill(text) RESTRICT;
DROP VIEW public.workflow_v2_status_parity_gate RESTRICT;
DROP VIEW public.workflow_v2_status_parity_review RESTRICT;
DROP VIEW public.workflow_v2_status_parity_audit RESTRICT;
DROP VIEW public.workflow_v2_backfill_effective_review RESTRICT;
DROP VIEW public.workflow_v2_backfill_dry_run RESTRICT;
-- Keep the old contracts explicitly frozen; these are not readiness signals.
CREATE VIEW public.workflow_v2_backfill_dry_run AS SELECT * FROM phase6_audit_archive.backfill;
CREATE VIEW public.workflow_v2_backfill_effective_review AS SELECT * FROM phase6_audit_archive.backfill_review;
CREATE VIEW public.workflow_v2_status_parity_audit AS SELECT * FROM phase6_audit_archive.parity;
CREATE VIEW public.workflow_v2_status_parity_review AS SELECT * FROM phase6_audit_archive.parity_review;
CREATE VIEW public.workflow_v2_status_parity_gate AS SELECT * FROM phase6_audit_archive.parity_gate;
REVOKE ALL ON public.workflow_v2_backfill_dry_run, public.workflow_v2_backfill_effective_review,
    public.workflow_v2_status_parity_audit, public.workflow_v2_status_parity_review,
    public.workflow_v2_status_parity_gate FROM PUBLIC, anon, authenticated;
COMMENT ON VIEW public.workflow_v2_status_parity_gate IS 'Frozen historical result; never use as a live rollout gate.';

CREATE OR REPLACE TRIGGER trg_order_drives_production
    AFTER INSERT OR UPDATE OF production_status, issue_state, design_submitted_at,
        delivery_type, workflow_type, is_deleted ON public.orders
    FOR EACH ROW EXECUTE FUNCTION public.trg_sync_production_from_order();
DROP TRIGGER aaa_guard_direct_legacy_order_status_write ON public.orders;
ALTER TABLE public.orders DROP CONSTRAINT orders_status_check RESTRICT;

-- Test the V2-only void change against the installed definition. Fail closed
-- on drift instead of replacing an unknown version of the business logic.
DO $$
DECLARE
    definition text := pg_get_functiondef('public.void_mistaken_delivered_order(uuid,text)'::regprocedure);
    old_gate text := $gate$IF NOT COALESCE(
        v_order.production_status = 'final_delivered',
        lower(btrim(v_order.status)) IN ('delivered', 'completed'),
        FALSE
    ) THEN$gate$;
BEGIN
    IF strpos(definition, old_gate) = 0 THEN
        RAISE EXCEPTION 'Unexpected void function definition';
    END IF;
    EXECUTE replace(definition, old_gate,
        'IF v_order.production_status IS DISTINCT FROM ''final_delivered'' THEN');
END $$;
DO $$
DECLARE
    definition text := pg_get_functiondef('public.get_doctor_portal_cases()'::regprocedure);
    old_projection text := 'CASE WHEN o.status IN(''Delivered'',''Completed'') THEN ''final_delivered'' ELSE o.production_status END';
    old_intake text := 'o.status=''Pending Review''';
    old_delivery text := ' OR o.status IN(''Delivered'',''Completed'')';
BEGIN
    IF strpos(definition,old_projection)=0 OR strpos(definition,old_intake)=0
       OR strpos(definition,old_delivery)=0 THEN RAISE EXCEPTION 'Doctor portal definition drift'; END IF;
    definition := replace(replace(replace(definition,old_projection,'o.production_status'),
        old_intake,'o.intake_state=''pending_review'''),old_delivery,'');
    IF definition ~ '\mo[.]status\M' THEN RAISE EXCEPTION 'Unclassified portal status read'; END IF;
    EXECUTE definition;
END $$;

DO $$
DECLARE
    def text := pg_get_functiondef('public.create_redo_order_atomic_v2(uuid,text,text,text,numeric,uuid,text,text)'::regprocedure);
BEGIN
    IF strpos(def,'shade, status, delivery_date')=0
       OR strpos(def,'''New Case'', v_original.delivery_date')=0 THEN
        RAISE EXCEPTION 'Unexpected redo definition';
    END IF;
    EXECUTE replace(replace(def,'shade, status, delivery_date','shade, delivery_date'),
        '''New Case'', v_original.delivery_date','v_original.delivery_date');
END $$;
CREATE INDEX idx_orders_delivery_date_v2 ON public.orders (delivery_date, production_status, issue_state);
DO $$
DECLARE d text := pg_get_functiondef('public.admin_update_rejection_financials_atomic(uuid,numeric,numeric,text,numeric,text,text)'::regprocedure);
    legacy text := 'OR status IN (''Doctor Rejected'', ''Lab Rejected'', ''Rejected'')';
BEGIN
    IF strpos(d,legacy)=0 THEN RAISE EXCEPTION 'Settlement function definition drift'; END IF;
    EXECUTE replace(d,legacy,'OR issue_state IN (''doctor_rejected'', ''lab_rejected'')');
END $$;
CREATE INDEX idx_orders_retention_lookup_v2 ON public.orders (doctor_id, created_at, production_status, issue_state)
    WHERE is_deleted = false;
CREATE INDEX idx_orders_v2_status_total_price ON public.orders (production_status, issue_state) INCLUDE (total_price);
CREATE INDEX idx_orders_v2_status_cost ON public.orders (production_status, issue_state) INCLUDE (cost);
ALTER TABLE public.orders DROP COLUMN status RESTRICT;

-- Prototype a live V2 report independently of the historical snapshots.
CREATE TEMP VIEW phase6_v2_workflow_summary AS
SELECT production_status, issue_state, count(*) AS order_count
FROM public.orders GROUP BY production_status, issue_state;
DO $$
BEGIN
    IF (SELECT sum(order_count) FROM phase6_v2_workflow_summary)
          IS DISTINCT FROM (SELECT count(*)::numeric FROM public.orders)
       OR (SELECT count(*) FROM phase6_legacy_parity)
          <> (SELECT count(*) FROM phase6_legacy_backfill)
    THEN RAISE EXCEPTION 'V2 reporting or archive smoke failed'; END IF;
END $$;

SELECT count(*) AS orders_after_drop FROM public.orders;
SELECT count(*) AS historical_parity_rows FROM phase6_legacy_parity;
SELECT count(*) AS historical_backfill_rows FROM phase6_legacy_backfill;
SELECT count(*) AS remaining_legacy_objects FROM pg_class
    WHERE relnamespace='public'::regnamespace AND relname IN
    ('idx_orders_delivery_date_status','idx_orders_retention_lookup','idx_orders_status',
     'idx_orders_status_cost','idx_orders_status_total_price');
SELECT count(*) AS status_during_rehearsal FROM information_schema.columns
    WHERE table_schema='public' AND table_name='orders' AND column_name='status';
EXPLAIN SELECT count(*) FROM public.orders WHERE delivery_date = DATE '2026-11-29' AND production_status='final_delivered';
EXPLAIN SELECT count(*) FROM public.orders WHERE doctor_id=(SELECT id FROM public.doctors LIMIT 1)
    AND is_deleted=false AND created_at >= TIMESTAMPTZ '2026-10-01';
EXPLAIN SELECT sum(total_price) FROM public.orders WHERE production_status='final_ready' AND issue_state='none';
EXPLAIN SELECT sum(cost) FROM public.orders WHERE production_status='final_ready' AND issue_state='none';
EXPLAIN SELECT id FROM public.orders WHERE production_status='final_ready';
SAVEPOINT workflow_smoke;
INSERT INTO public.doctors(id, name, phone, address, doctor_code, representative_name)
VALUES ('1f510000-0000-0000-0000-000000000001','Phase 6 smoke','01000005998','Test','PHASE6-SMOKE','');
INSERT INTO public.orders(id,case_id,doctor_id,patient_name,items,total_price,shade,delivery_date,cost,
    production_status,issue_state,intake_state)
VALUES ('2f510000-0000-0000-0000-000000000001','PHASE6-SMOKE-1','1f510000-0000-0000-0000-000000000001',
    'Phase 6 smoke','[]',0,'A1',CURRENT_DATE,0,'not_started','none','accepted');
UPDATE public.orders SET production_status='designing' WHERE case_id='PHASE6-SMOKE-1';
UPDATE public.orders SET production_status='in_production' WHERE case_id='PHASE6-SMOKE-1';
DO $$
BEGIN
    IF (SELECT production_status FROM public.orders WHERE case_id='PHASE6-SMOKE-1') IS DISTINCT FROM 'in_production'
    THEN RAISE EXCEPTION 'V2 smoke transition did not persist'; END IF;
END $$;
DO $$
DECLARE admin_auth uuid; new_id uuid;
BEGIN
    SELECT auth_id INTO STRICT admin_auth FROM public.users WHERE role='admin' AND is_active AND auth_id IS NOT NULL LIMIT 1;
    PERFORM set_config('request.jwt.claim.sub',admin_auth::text,true);
    SELECT id INTO STRICT new_id FROM public.orders WHERE case_id='PHASE6-SMOKE-1';
    PERFORM public.rep_update_order_fields_with_audit(new_id,'{"instructions":"Phase 6 edit"}', 'other','Phase 6 rollback-only edit');
    IF (SELECT instructions FROM public.orders WHERE id=new_id) IS DISTINCT FROM 'Phase 6 edit'
    THEN RAISE EXCEPTION 'Order edit did not persist'; END IF;
    RAISE NOTICE 'Admin order edit RPC passed';
    PERFORM public.apply_order_issue_transition_v2(new_id,'cancel_order','Phase 6 rollback-only cancellation',gen_random_uuid());
    IF (SELECT issue_state FROM public.orders WHERE id=new_id) IS DISTINCT FROM 'cancelled'
    THEN RAISE EXCEPTION 'V2 cancellation did not persist'; END IF;
    RAISE NOTICE 'V2 cancellation passed';
END $$;
ROLLBACK TO workflow_smoke;
SAVEPOINT redo_smoke;
DO $$
DECLARE admin_auth uuid; original_id uuid; outcome jsonb;
BEGIN
    SELECT auth_id INTO STRICT admin_auth FROM public.users WHERE role='admin' AND is_active AND auth_id IS NOT NULL LIMIT 1;
    PERFORM set_config('request.jwt.claim.sub',admin_auth::text,true);
    SELECT o.id INTO STRICT original_id FROM public.orders o
      WHERE o.production_status='final_delivered' AND o.issue_state='none'
        AND o.first_delivered_at IS NOT NULL AND NOT coalesce(o.is_deleted,false)
        AND NOT EXISTS(SELECT FROM public.orders r WHERE r.original_order_id=o.id)
      ORDER BY o.id LIMIT 1;
    outcome := public.create_redo_order_atomic_v2(original_id,'other','Phase 6 rollback-only redo','zero',NULL,gen_random_uuid());
    IF (SELECT issue_state FROM public.orders WHERE id=original_id) IS DISTINCT FROM 'redo'
       OR NOT EXISTS(SELECT FROM public.orders WHERE id=(outcome->>'newOrderId')::uuid
           AND original_order_id=original_id AND issue_state='none')
    THEN RAISE EXCEPTION 'V2 redo did not create the expected linked replacement'; END IF;
    RAISE NOTICE 'V2 redo passed';
END $$;
ROLLBACK TO redo_smoke;
SAVEPOINT settlement_smoke;
DO $$
DECLARE actor uuid; original_id uuid; vendor uuid; matching_count int;
BEGIN
    SELECT auth_id INTO STRICT actor FROM public.users WHERE role='admin' AND is_active AND auth_id IS NOT NULL LIMIT 1;
    PERFORM set_config('request.jwt.claim.sub',actor::text,true);
    SELECT id,supplier_id INTO STRICT original_id,vendor FROM public.orders WHERE case_id='1517-261018-520' AND issue_state='redo';
    IF (SELECT name FROM public.suppliers WHERE id=vendor) IS DISTINCT FROM 'Dr.M Lab' THEN
        RAISE EXCEPTION 'Unexpected original redo lab';
    END IF;
    PERFORM public.admin_update_rejection_financials_atomic(original_id,0,960,'resolved',NULL,'not_applicable','Phase 6 rollback-only settlement');
    SELECT count(*) INTO matching_count FROM public.financial_obligations
      WHERE order_id=original_id AND entity_id=vendor AND trigger_type='external_lab_issue_settlement'
        AND net_amount=960 AND status NOT IN ('void','written_off');
    IF matching_count<>1 THEN RAISE EXCEPTION 'Expected one 960 settlement, found %', matching_count; END IF;
    RAISE NOTICE 'Original redo 960 settlement passed';
END $$;
ROLLBACK TO settlement_smoke;
SAVEPOINT void_smoke;
DO $$
DECLARE
    admin_auth uuid;
    delivered_id uuid;
BEGIN
    SELECT auth_id INTO STRICT admin_auth FROM public.users
      WHERE role='admin' AND is_active AND auth_id IS NOT NULL ORDER BY id LIMIT 1;
    SELECT o.id INTO STRICT delivered_id FROM public.orders o
      WHERE o.production_status='final_delivered' AND o.issue_state='none'
        AND NOT coalesce(o.is_deleted,false)
        AND NOT EXISTS (
            SELECT FROM public.financial_obligations f JOIN public.payment_allocations a ON a.obligation_id=f.id
            WHERE f.order_id=o.id
        )
      ORDER BY o.id LIMIT 1;
    PERFORM set_config('request.jwt.claim.sub',admin_auth::text,true);
    PERFORM public.void_mistaken_delivered_order(delivered_id,'Phase 6 rollback-only test');
    PERFORM public.void_mistaken_delivered_order(delivered_id,'Phase 6 retry');
    IF NOT EXISTS(SELECT FROM public.orders WHERE id=delivered_id AND is_deleted
        AND production_status='not_started' AND actual_delivery_date IS NULL)
       OR (SELECT count(*) FROM public.order_events WHERE order_id=delivered_id
             AND event_type='mistaken_order_voided') <> 1
       OR EXISTS(SELECT FROM public.financial_obligations WHERE order_id=delivered_id
             AND status NOT IN ('void','written_off'))
    THEN RAISE EXCEPTION 'Mistaken delivery void smoke failed'; END IF;
    RAISE NOTICE 'Phase 6 void and idempotent retry passed';
END $$;
ROLLBACK TO void_smoke;
CREATE TEMP VIEW phase6_financial_fingerprint AS
SELECT jsonb_build_array(
    (SELECT md5(string_agg(to_jsonb(f)::text, '|' ORDER BY f.id)) FROM public.financial_obligations f),
    (SELECT md5(string_agg(to_jsonb(a)::text, '|' ORDER BY a.id)) FROM public.payment_allocations a),
    (SELECT md5(string_agg(to_jsonb(c)::text, '|' ORDER BY c.id)) FROM public.account_credits c),
    (SELECT md5(string_agg(to_jsonb(t)::text, '|' ORDER BY t.id)) FROM public.transactions t),
    (SELECT md5(string_agg(to_jsonb(b)::text, '|' ORDER BY b.id)) FROM public.cashboxes b),
    (SELECT md5(string_agg(to_jsonb(x)::text, '|' ORDER BY x.id)) FROM public.cashbox_transfers x)
) AS fingerprint;
CREATE TEMP TABLE phase6_financial_before AS TABLE phase6_financial_fingerprint;
SAVEPOINT allocated_void_smoke;
DO $$
DECLARE
    admin_auth uuid;
    delivered_id uuid;
    payment record;
    credits numeric;
BEGIN
    SELECT auth_id INTO STRICT admin_auth FROM public.users
      WHERE role='admin' AND is_active AND auth_id IS NOT NULL ORDER BY id LIMIT 1;
    SELECT o.id INTO STRICT delivered_id FROM public.orders o
      WHERE o.production_status='final_delivered' AND o.issue_state='none'
        AND NOT coalesce(o.is_deleted,false)
        AND EXISTS (
            SELECT FROM public.financial_obligations f
              JOIN public.payment_allocations a ON a.obligation_id=f.id
              JOIN public.transactions t ON t.id=a.payment_transaction_id
              JOIN public.cashboxes b ON b.id=t.cashbox_id
            WHERE f.order_id=o.id AND a.status='active'
        )
      ORDER BY o.id LIMIT 1;
    CREATE TEMP TABLE phase6_original_allocations AS
      SELECT a.id, a.payment_transaction_id, a.allocated_amount
      FROM public.payment_allocations a JOIN public.financial_obligations f ON f.id=a.obligation_id
      WHERE f.order_id=delivered_id AND a.status='active';
    PERFORM set_config('request.jwt.claim.sub',admin_auth::text,true);
    PERFORM public.void_mistaken_delivered_order(delivered_id,'Phase 6 allocated void smoke');
    PERFORM public.void_mistaken_delivered_order(delivered_id,'Phase 6 allocated void retry');
    IF EXISTS(SELECT FROM public.financial_obligations f WHERE f.order_id=delivered_id
              AND (f.status NOT IN ('void','written_off') OR EXISTS(
                  SELECT FROM public.payment_allocations a WHERE a.obligation_id=f.id AND a.status='active')))
    THEN RAISE EXCEPTION 'Void left an active obligation or allocation'; END IF;
    FOR payment IN SELECT * FROM phase6_original_allocations LOOP
        SELECT coalesce(sum(amount),0) INTO credits FROM public.account_credits
          WHERE source_allocation_id=payment.id AND source_transaction_id=payment.payment_transaction_id;
        IF credits IS DISTINCT FROM payment.allocated_amount THEN
            RAISE EXCEPTION 'Reversed allocation not conserved as credit: expected %, got %',
                payment.allocated_amount, credits;
        END IF;
    END LOOP;
    IF (SELECT fingerprint->3 FROM phase6_financial_before) IS DISTINCT FROM (SELECT fingerprint->3 FROM phase6_financial_fingerprint)
       OR (SELECT fingerprint->4 FROM phase6_financial_before) IS DISTINCT FROM (SELECT fingerprint->4 FROM phase6_financial_fingerprint)
       OR (SELECT fingerprint->5 FROM phase6_financial_before) IS DISTINCT FROM (SELECT fingerprint->5 FROM phase6_financial_fingerprint)
    THEN RAISE EXCEPTION 'Void changed cashbox or transaction rows'; END IF;
    RAISE NOTICE 'Allocated void conserved %, cash ledger unchanged', (SELECT sum(allocated_amount) FROM phase6_original_allocations);
END $$;
ROLLBACK TO allocated_void_smoke;
SAVEPOINT portal_smoke;
DO $$
DECLARE
    doctor_auth constant uuid := '1f610000-0000-4000-8000-000000000001';
    doctor_entity uuid;
    cases jsonb;
BEGIN
    SELECT d.id INTO STRICT doctor_entity FROM public.doctors d
      WHERE EXISTS(SELECT FROM public.orders o WHERE o.doctor_id=d.id AND NOT coalesce(o.is_deleted,false))
      ORDER BY d.id LIMIT 1;
    INSERT INTO auth.users(id,aud,role,email,created_at,updated_at)
      VALUES (doctor_auth,'authenticated','authenticated','phase6-doctor@example.test',now(),now());
    INSERT INTO public.users(auth_id,username,role,name,entity_id,is_active)
      VALUES (doctor_auth,'phase6_local_doctor','doctor','Phase 6 local doctor',doctor_entity,true);
    PERFORM set_config('request.jwt.claim.sub',doctor_auth::text,true);
    cases := public.get_doctor_portal_cases();
    IF jsonb_array_length(cases)=0 OR EXISTS(
        SELECT FROM jsonb_array_elements(cases) c
        WHERE (c->>'doctor_id')::uuid NOT IN (SELECT public.doctor_portal_scope())
    ) THEN RAISE EXCEPTION 'Doctor projection was empty or exceeded scope'; END IF;
    RAISE NOTICE 'Doctor portal returned % scoped cases', jsonb_array_length(cases);
END $$;
ROLLBACK TO portal_smoke;
DO $$
BEGIN
    IF (SELECT fingerprint FROM phase6_financial_before) IS DISTINCT FROM (SELECT fingerprint FROM phase6_financial_fingerprint)
    THEN RAISE EXCEPTION 'Financial fingerprint changed after allocated void rollback'; END IF;
END $$;
ROLLBACK;
SELECT count(*) AS status_after_rollback FROM information_schema.columns
    WHERE table_schema='public' AND table_name='orders' AND column_name='status';
SELECT to_regprocedure('public.apply_workflow_v2_backfill(text)') IS NOT NULL AS backfill_writer_restored;
