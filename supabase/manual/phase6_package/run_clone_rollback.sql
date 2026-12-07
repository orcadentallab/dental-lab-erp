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

\ir 01_runtime_v2.sql
-- Verify idempotency: second run of 01_runtime_v2.sql must be a no-op.
\ir 01_runtime_v2.sql
-- Clone-only transactional index build (production runs 02_replacement_indexes.sql CONCURRENTLY outside any transaction).
CREATE INDEX IF NOT EXISTS idx_orders_delivery_date_v2 ON public.orders (delivery_date, production_status, issue_state);
CREATE INDEX IF NOT EXISTS idx_orders_retention_lookup_v2 ON public.orders (doctor_id, created_at, production_status, issue_state)
    WHERE is_deleted = false;
CREATE INDEX IF NOT EXISTS idx_orders_v2_status_total_price ON public.orders (production_status, issue_state) INCLUDE (total_price);
CREATE INDEX IF NOT EXISTS idx_orders_v2_status_cost ON public.orders (production_status, issue_state) INCLUDE (cost);
\ir 03_private_archive_contracts.sql
CREATE TEMP VIEW phase6_legacy_parity AS SELECT * FROM phase6_audit_archive.parity;
CREATE TEMP VIEW phase6_legacy_backfill AS SELECT * FROM phase6_audit_archive.backfill;
-- Exact parity gate against the 67 frozen reviewed orders (refreshed against 2026-12-07 production snapshot, mirror off since Oct 27).
CREATE TEMP TABLE phase6_expected_parity_delta (
    order_id uuid PRIMARY KEY,
    direction integer NOT NULL,
    signed_amount numeric NOT NULL
);
INSERT INTO phase6_expected_parity_delta (order_id, direction, signed_amount) VALUES
    ('04e5d818-068d-4b66-bfbf-e31d45e8afa5'::uuid, 1, 2850.00::numeric),
    ('06a9c0f1-a834-4c65-bbbf-3c36c5fa27c2'::uuid, 1, 500.00::numeric),
    ('0c09d9c7-5322-47c7-8772-10e5881852cd'::uuid, 1, 950.00::numeric),
    ('0db1010b-6410-428e-9a6c-3831dfbf74c1'::uuid, 1, 0.00::numeric),
    ('208ab233-4009-4088-bc65-0b89382dc4f1'::uuid, 1, 1500.00::numeric),
    ('2d46b97c-f032-47d8-bfda-e1263e0f89a2'::uuid, 1, 0.00::numeric),
    ('30ef16f6-7cd3-40ac-ba68-537e2e3e3570'::uuid, 1, 750.00::numeric),
    ('3baf2b94-842e-4a35-a239-9800a13a7161'::uuid, 1, 1500.00::numeric),
    ('3ca63053-9905-40da-8d77-643177bf3c2a'::uuid, 1, 750.00::numeric),
    ('3f7484f1-4a5a-4be6-b271-581490ae63e3'::uuid, 1, 9250.00::numeric),
    ('42e67559-e18d-479f-80aa-eb18deb07538'::uuid, 1, 750.00::numeric),
    ('43157d2c-a501-4c8e-a091-43acd16493a0'::uuid, 1, 750.00::numeric),
    ('46836841-1a47-42fe-b82b-0b181009d4a2'::uuid, 1, 1250.00::numeric),
    ('54515ad3-d7cb-44f7-bd4a-87c3767d4626'::uuid, 1, 25200.00::numeric),
    ('5829596d-dc05-49ae-a4a7-6f3ffac80ac4'::uuid, 1, 1200.00::numeric),
    ('58ec4c91-7821-4f0d-8f59-b01dfbb8ad8e'::uuid, 1, 6000.00::numeric),
    ('5c07fb1f-f0be-49bc-b9e0-aed376c9ecbd'::uuid, 1, 3500.00::numeric),
    ('5f353cca-a4a7-46a1-bf33-47984f9fc350'::uuid, 1, 3500.00::numeric),
    ('5f798591-701d-4208-b100-7a5518a6bf8a'::uuid, 1, 0.00::numeric),
    ('6304d224-75f3-49a0-9164-055970233511'::uuid, 1, 750.00::numeric),
    ('654f59a1-4fcb-4542-97c4-d65682253801'::uuid, 1, 5250.00::numeric),
    ('69239774-ffe6-4305-87a9-08cde48fb775'::uuid, 1, 950.00::numeric),
    ('6bd6dd74-a7f2-4141-972a-f6f638b4d07f'::uuid, 1, 2850.00::numeric),
    ('71503ab3-1994-42e7-af81-1c74c845489a'::uuid, 1, 750.00::numeric),
    ('77345c53-f496-45f9-8b0f-b9d19626940d'::uuid, 1, 750.00::numeric),
    ('777af104-c1dc-4c45-abbe-4e94445f57a6'::uuid, 1, 0.00::numeric),
    ('7b938ad6-a938-4853-bdbb-cbffa43316c1'::uuid, 1, 2250.00::numeric),
    ('7d86a54c-8575-4595-af0d-d9f532efe5ff'::uuid, 1, 500.00::numeric),
    ('81b96115-f057-48b5-bb58-13b1f98be828'::uuid, 1, 750.00::numeric),
    ('90847f36-16ea-4ad1-9c89-f27817954948'::uuid, 1, 3000.00::numeric),
    ('9a428a62-4dd6-4939-bb3d-662d9fdb9c72'::uuid, 1, 1200.00::numeric),
    ('9b5a8925-64c6-4e3c-9524-d321c11573f4'::uuid, 1, 750.00::numeric),
    ('a1de07cf-04b3-4038-afe4-b251a82402fe'::uuid, 1, 750.00::numeric),
    ('a2a4cc00-3b00-4d07-ae23-5020c286a9a3'::uuid, 1, 750.00::numeric),
    ('a34877f4-05f9-41ce-bc6a-e21e7a4d329d'::uuid, 1, 2250.00::numeric),
    ('a70c1da2-d129-4a6a-8ca6-e23c0bf804b9'::uuid, 1, 950.00::numeric),
    ('acc4441c-ebcd-42b0-9092-81e814a7f1b3'::uuid, 1, 1350.00::numeric),
    ('b0ea5197-fd07-483a-943e-3fdd67f83815'::uuid, 1, 3500.00::numeric),
    ('b359b219-308e-49d1-be2d-3317eeb995cf'::uuid, 1, 1000.00::numeric),
    ('b73d3d5b-f500-4783-baed-76183ddc9e7f'::uuid, 1, 900.00::numeric),
    ('b741d31a-93f1-4adf-9974-e47ce91e0761'::uuid, 1, 2850.00::numeric),
    ('b9a724b1-6f09-4249-a1e5-be2c6ac1d04d'::uuid, 1, 1900.00::numeric),
    ('ba0639b7-3611-4c1e-8f66-68bdcba19eba'::uuid, 1, 750.00::numeric),
    ('bec13071-2742-4f7d-bd12-e592c06914e5'::uuid, 1, 1500.00::numeric),
    ('c5ff52ba-84e1-4d5f-b9ca-7c95fec61767'::uuid, 1, 1500.00::numeric),
    ('c7e8c6d1-9fae-4834-858f-4c81d18d770d'::uuid, 1, 1000.00::numeric),
    ('d4aa7bef-c341-4b18-aec9-a02b6cbf8083'::uuid, 1, 500.00::numeric),
    ('d6611b99-1675-4f8e-be38-9c16852ff85b'::uuid, 1, 750.00::numeric),
    ('da6e7dd9-174f-435d-8976-16b81c6c115d'::uuid, 1, 1500.00::numeric),
    ('dc7bf748-adec-4e60-885b-99b5eb674956'::uuid, 1, 22200.00::numeric),
    ('dcc95610-441f-43a3-8d01-82521e2d1399'::uuid, 1, 2250.00::numeric),
    ('e0e16200-fd54-4920-991d-69c8dd288f5f'::uuid, 1, 1000.00::numeric),
    ('e382d9b8-f1cd-4aef-a095-6376a1813319'::uuid, 1, 2250.00::numeric),
    ('e8068fd5-7970-4040-b3f2-e3fb0cb76155'::uuid, 1, 3800.00::numeric),
    ('eab0e636-bb91-42a4-8472-9253797a3286'::uuid, 1, 1200.00::numeric),
    ('eb60fa7e-03fb-463a-917a-ad6df211263a'::uuid, 1, 500.00::numeric),
    ('ecb86125-e028-4246-b81e-61941005a4ee'::uuid, 1, 750.00::numeric),
    ('eea68a58-f67e-4c6b-aecd-c9de98e1e4aa'::uuid, 1, 750.00::numeric),
    ('f8872ed9-253e-4877-8db3-cb9fa698c864'::uuid, 1, 1500.00::numeric),
    ('f92e8d4f-5813-4667-8894-21ed2ffe7834'::uuid, 1, 1200.00::numeric),
    ('fdc0a387-09fd-4998-94af-dde44a4b5ee6'::uuid, 1, 1200.00::numeric),
    ('280a64e8-31a2-4019-bb8e-8a510414e3e5'::uuid, -1, -12000.00::numeric),
    ('3af70739-8c6f-4a08-a8e5-203e4e614148'::uuid, -1, -1900.00::numeric),
    ('3f99a3e1-143b-48f6-b77b-86db9b0142de'::uuid, -1, -12000.00::numeric),
    ('9140ba82-a232-4ef9-9c38-b27dc272a36f'::uuid, -1, -3200.00::numeric),
    ('c0bf7d04-20bd-4714-bed7-2bc55c2602ea'::uuid, -1, -1500.00::numeric),
    ('f0c69d93-4de5-4c33-96d4-064b4b773c3c'::uuid, -1, -2800.00::numeric);

DO $$
DECLARE
    v_unexpected jsonb;
    v_missing jsonb;
BEGIN
    CREATE TEMP TABLE phase6_actual_parity_delta AS
    WITH projected AS (
        SELECT id AS order_id, status AS legacy,
            public.derive_order_legacy_compat_status_v2(production_status, issue_state, intake_state) AS v2,
            coalesce(total_price, 0) AS amount
        FROM public.orders
    ), rules AS (
        SELECT ARRAY['Delivered','Completed','Ready','Try In','Try In Approved',
            'Under Production','In Progress','Under Design','Waiting Dr Approval','New Case',
            'Pending','Pending Review','Returned for Adjustments','Rejected'] AS accepted
    ), compared AS (
        SELECT order_id,
            coalesce(legacy = ANY(accepted), false) AS was_included,
            coalesce(v2 = ANY(accepted), false) AS would_be_included,
            amount
        FROM projected CROSS JOIN rules
    )
    SELECT order_id,
        (would_be_included::int - was_included::int) AS direction,
        (would_be_included::int - was_included::int) * amount AS signed_amount
    FROM compared
    WHERE was_included IS DISTINCT FROM would_be_included;

    SELECT coalesce(jsonb_agg(row_to_json(u) ORDER BY u.order_id), '[]'::jsonb) INTO v_unexpected
    FROM (
        SELECT order_id, direction, signed_amount FROM phase6_actual_parity_delta
        EXCEPT
        SELECT order_id, direction, signed_amount FROM phase6_expected_parity_delta
    ) u;

    SELECT coalesce(jsonb_agg(row_to_json(m) ORDER BY m.order_id), '[]'::jsonb) INTO v_missing
    FROM (
        SELECT order_id, direction, signed_amount FROM phase6_expected_parity_delta
        EXCEPT
        SELECT order_id, direction, signed_amount FROM phase6_actual_parity_delta
    ) m;

    IF v_unexpected <> '[]'::jsonb OR v_missing <> '[]'::jsonb THEN
        RAISE EXCEPTION 'Snapshot parity exact-set gate failed! unexpected: %, missing: %', v_unexpected, v_missing;
    END IF;
    RAISE NOTICE 'Snapshot parity exact-set gate passed: 67 reviewed orders (+108,850 net)';
END $$;
\ir 04_retire_status.sql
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
      ORDER BY o.created_at DESC, o.id LIMIT 1;
    outcome := public.create_redo_order_atomic_v2(original_id,'other','Phase 6 rollback-only redo','zero',NULL,gen_random_uuid());
    IF (SELECT issue_state FROM public.orders WHERE id=original_id) IS DISTINCT FROM 'redo'
       OR NOT EXISTS(SELECT FROM public.orders WHERE id=(outcome->>'newOrderId')::uuid
           AND original_order_id=original_id AND issue_state='none')
    THEN RAISE EXCEPTION 'V2 redo did not create the expected linked replacement'; END IF;
    RAISE NOTICE 'V2 redo passed';
END $$;
ROLLBACK TO redo_smoke;
SAVEPOINT redo_failure;
DO $$
DECLARE actor uuid; original_id uuid; request_id uuid := gen_random_uuid();
BEGIN
    SELECT auth_id INTO STRICT actor FROM public.users WHERE role='admin' AND is_active AND auth_id IS NOT NULL LIMIT 1;
    PERFORM set_config('request.jwt.claim.sub',actor::text,true);
    SELECT id INTO STRICT original_id FROM public.orders WHERE production_status='not_started'
      AND first_delivered_at IS NULL AND issue_state='none' AND NOT coalesce(is_deleted,false)
      AND NOT EXISTS(SELECT FROM public.orders r WHERE r.original_order_id=orders.id)
      ORDER BY id LIMIT 1;
    BEGIN
        PERFORM public.create_redo_order_atomic_v2(original_id,'other','Phase 6 invalid redo','zero',NULL,request_id);
        RAISE EXCEPTION 'Unexpected redo success';
    EXCEPTION WHEN raise_exception THEN
        IF SQLERRM <> 'Redo requires prior delivery' THEN RAISE; END IF;
    END;
    IF to_regprocedure('public.create_redo_order_atomic(uuid,text,text,numeric,numeric)') IS NOT NULL
       OR EXISTS(SELECT FROM public.orders WHERE original_order_id=original_id)
       OR EXISTS(SELECT FROM public.order_transition_commands WHERE idempotency_key=request_id)
       OR (SELECT issue_state FROM public.orders WHERE id=original_id) IS DISTINCT FROM 'none'
    THEN RAISE EXCEPTION 'Failed redo mutated state or left the legacy RPC available'; END IF;
    RAISE NOTICE 'Invalid V2 redo rejected without a fallback or side effects';
END $$;
ROLLBACK TO redo_failure;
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
      ORDER BY o.created_at DESC, o.id LIMIT 1;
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
      ORDER BY o.created_at DESC, o.id LIMIT 1;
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
SELECT to_regprocedure('public.create_redo_order_atomic(uuid,text,text,numeric,numeric)') IS NOT NULL AS legacy_redo_restored;
