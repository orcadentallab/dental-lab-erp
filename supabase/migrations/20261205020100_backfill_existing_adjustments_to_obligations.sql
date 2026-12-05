BEGIN;
SET LOCAL lock_timeout = '10s';
SET LOCAL TIME ZONE 'UTC';
SET LOCAL DateStyle = 'ISO, YMD';

LOCK TABLE public.adjustments, public.financial_obligations, public.account_credits,
    public.adjustment_obligation_applications, public.payment_allocations,
    public.allocation_events IN SHARE ROW EXCLUSIVE MODE;
LOCK TABLE public.accounting_closed_months, public.lab_month_events, public.doctors,
    public.transactions, public.orders, public.lab_claim_payment_links IN SHARE MODE;

-- The fingerprints cover every column of the 26 approved adjustment rows.
CREATE TEMP TABLE manifest_inputs (id UUID PRIMARY KEY, fingerprint TEXT NOT NULL) ON COMMIT DROP;
INSERT INTO manifest_inputs VALUES
    ('03f2e6ef-c5cd-4ba3-b429-a4341eda3b53', '99c7eddbfd6386a2f4b92bfd786e5f97'),
    ('142a5b86-1e3d-4dab-932f-31b4d5a67507', 'b49848482ecd3ad00ae4dffc5dd7afa5'),
    ('1d4ed38c-60ce-43d2-a786-5b1ba7e9295f', 'b4762fcaedc3fa54375d3bb110387c55'),
    ('233ce430-07d4-4847-8b5b-ba93417a8be7', 'ae6777ce32286667cf3616683ff0aab1'),
    ('237e8c1e-dc02-4f94-92b2-81ce163773ff', '85a32f90be0a8b718786a86a4b52195d'),
    ('2a29c7f9-3eb8-4a15-b10c-327ec7db6966', '19bd5641ba0f55c0e0b46ccd755ef07b'),
    ('30ca96b5-3f00-4bae-8671-f2cd67695d5e', '218e8fef989b6318ad6d42c168077f6a'),
    ('331f1c2d-db1d-4698-a4b3-c5f71836e5c2', 'c311f95a5c3752121e01dc6733b3a7d0'),
    ('461f8005-a039-4614-be62-4fbc6e39f65f', '7a1348e0afde22b3ce9b9acfeb464cdb'),
    ('4677655a-a69b-4dcd-ae09-1f3db7222f20', '09ba4b30c69c073ac3a2fdb7b68db522'),
    ('4bc10915-29ff-479b-8865-3194c3cf2c56', '269946db186604713101878cc1b60d1b'),
    ('5e39115e-6814-42c5-bf77-d64ed6588a0e', '60442ee03a1891b4005b56756c40b672'),
    ('658edb07-a0cd-44ac-a906-56843c8d417c', 'daf56661062c7022b8a0d8b0a4e7789e'),
    ('6d549284-9307-4d9e-96d2-434c2b6acb5e', '9aa09a6d0532956bf7db6da1ec1a0951'),
    ('87f86445-693e-4106-9fe4-48819f210ff6', 'ca44d561977b305257e25684cd57685d'),
    ('91e77d61-1635-447c-9c7e-aaa36311bd81', 'a8d15f9824f10f5659015f207af43392'),
    ('9f24847c-dfcb-466b-8d89-34ce9780a855', '0bab67f5ab8e15e81f8cdefea63205d3'),
    ('ae0f72ae-e883-4022-94ba-974691844d6f', 'fcb3a19fbfa8f6e69a0c3d7cf385dffa'),
    ('b7fa423b-739d-437e-bf34-324068adaf36', '3eb2d4f9d98703df3e675c73e72d844b'),
    ('c0220b81-0f25-41e8-9a99-03e599301ed9', 'f1f58d62522f313764d62a11e7778623'),
    ('e17412ce-8ef3-4bc9-b003-eb247832bf6d', '8f485b53651708e4e47d341268681c7a'),
    ('e7a7087f-5254-4192-ac3e-ad8b0e7311e7', '5e7b163abe12c552ea1c598f7c36881c'),
    ('e7b5b597-7f9c-480b-be0f-40046920be38', '8e88f6236ce84563e330630c8542aca0'),
    ('eb621265-20b7-428c-9b56-0b96d34620e2', 'df22897ece441cb116eb60a87bc7fcea'),
    ('fb0ac06a-e67e-4ad7-a173-e9c490b852d3', '365b4248eeca5336a62828dd44a542ad'),
    ('fcce2a7f-e647-4942-994e-12a243549733', '265def24a93cc671dd2f539cdaf50236');

-- Target IDs identify either an existing order obligation or a newly represented adjustment.
CREATE TEMP TABLE manifest_applications (
    adjustment_id UUID, target_id UUID, target_is_adjustment BOOLEAN NOT NULL,
    amount NUMERIC NOT NULL, before_amount NUMERIC NOT NULL, PRIMARY KEY (adjustment_id, target_id)
) ON COMMIT DROP;
INSERT INTO manifest_applications VALUES
    ('2a29c7f9-3eb8-4a15-b10c-327ec7db6966', '03f2e6ef-c5cd-4ba3-b429-a4341eda3b53', TRUE, 850.00, 2800.00),
    ('331f1c2d-db1d-4698-a4b3-c5f71836e5c2', '03f2e6ef-c5cd-4ba3-b429-a4341eda3b53', TRUE, 950.00, 2800.00),
    ('4677655a-a69b-4dcd-ae09-1f3db7222f20', 'ad772c5d-5444-4b31-90a3-bc2e790d115f', FALSE, 1000.00, 1000.00),
    ('4bc10915-29ff-479b-8865-3194c3cf2c56', '3418b2e2-14ab-4a9f-9254-542d7f566cae', FALSE, 1900.00, 2550.00),
    ('4bc10915-29ff-479b-8865-3194c3cf2c56', '50d456d9-9a2d-4e51-abff-41f8de2840c4', FALSE, 900.00, 1000.00),
    ('5e39115e-6814-42c5-bf77-d64ed6588a0e', '2f228009-978f-4ff7-b4f8-c8413e77dbe1', FALSE, 700.00, 700.00),
    ('5e39115e-6814-42c5-bf77-d64ed6588a0e', '3c510505-0923-4783-8c06-8d1b9060119b', FALSE, 400.00, 2800.00),
    ('5e39115e-6814-42c5-bf77-d64ed6588a0e', 'a8a43a3c-4b3c-486b-9068-b277c5bcc0af', FALSE, 350.00, 350.00),
    ('91e77d61-1635-447c-9c7e-aaa36311bd81', '5844ad32-73a4-4ef5-b163-4ae960f7ae43', FALSE, 500.00, 2250.00),
    ('9f24847c-dfcb-466b-8d89-34ce9780a855', '69e5d83d-39a1-489e-9caf-32768f90cad9', FALSE, 1700.00, 1700.00),
    ('9f24847c-dfcb-466b-8d89-34ce9780a855', '6f992350-0539-4f9d-b383-b987676ea8c3', FALSE, 850.00, 850.00),
    ('e7a7087f-5254-4192-ac3e-ad8b0e7311e7', '233ce430-07d4-4847-8b5b-ba93417a8be7', TRUE, 950.00, 950.00),
    ('e7a7087f-5254-4192-ac3e-ad8b0e7311e7', '3418b2e2-14ab-4a9f-9254-542d7f566cae', FALSE, 650.00, 2550.00),
    ('e7a7087f-5254-4192-ac3e-ad8b0e7311e7', '5c2c75ae-a80a-4c36-a929-b192ae6d00f9', FALSE, 200.00, 200.00),
    ('e7a7087f-5254-4192-ac3e-ad8b0e7311e7', '8d54a5ce-fe6b-4a6f-88ef-d991ee562001', FALSE, 400.00, 400.00),
    ('e7a7087f-5254-4192-ac3e-ad8b0e7311e7', '9592b0e2-2764-4627-8c7f-af22186f277e', FALSE, 200.00, 200.00),
    ('e7a7087f-5254-4192-ac3e-ad8b0e7311e7', 'bea37100-6f7b-44d4-8143-0f64e5362826', FALSE, 1000.00, 1000.00),
    ('e7b5b597-7f9c-480b-be0f-40046920be38', 'e6fe2813-caea-4e6a-bf90-633e041b44bb', FALSE, 150.00, 2000.00),
    ('fcce2a7f-e647-4942-994e-12a243549733', '20ce86d1-f71c-4c9b-b2c3-cb0ba938f16b', FALSE, 1200.00, 1500.00);

-- These payments and credits can settle only the newly represented adjustments below.
CREATE TEMP TABLE manifest_cash (
    adjustment_id UUID NOT NULL, payment_id UUID NOT NULL, amount NUMERIC NOT NULL, credit_id UUID
) ON COMMIT DROP;
INSERT INTO manifest_cash VALUES
    ('03f2e6ef-c5cd-4ba3-b429-a4341eda3b53', 'fa18da1c-1a98-47cd-a1f0-597a955fad7c', 1000.00, 'bd29f93b-55e6-44b6-8bf9-0473b3dbef36'),
    ('142a5b86-1e3d-4dab-932f-31b4d5a67507', '49524fe9-22d7-4b84-bfd0-b61c40e02696', 600.00, '62f73b0b-2ae5-434a-8260-92a052aece3b'),
    ('237e8c1e-dc02-4f94-92b2-81ce163773ff', 'f2fda090-ac3a-4151-922a-7051a7ae5524', 1000.00, 'fa4785f1-fc83-4e15-ba05-94f9fd372c27'),
    ('30ca96b5-3f00-4bae-8671-f2cd67695d5e', '0067abe7-5609-41d1-a5c2-58ee6f605499', 300.00, 'af886db0-e07b-4a68-8ced-df7c7d5c17f9'),
    ('461f8005-a039-4614-be62-4fbc6e39f65f', 'ab137e88-c842-4f36-b644-5eb187990f38', 600.00, '2db451ca-ab58-41ae-9fad-b00af72efd8b'),
    ('658edb07-a0cd-44ac-a906-56843c8d417c', '047e011f-1fe5-446a-9695-32e84fc2d22c', 600.00, '6b0a9024-1d13-474f-9faa-8907812fdfd6'),
    ('6d549284-9307-4d9e-96d2-434c2b6acb5e', 'd86e5ea0-37fe-442d-891d-afe338b5cb88', 500.00, '3ac365be-995c-43ff-bff5-4fc6407997bd'),
    ('87f86445-693e-4106-9fe4-48819f210ff6', 'd14daf96-93f2-4da1-af19-9a225347427c', 175.00, '2bb09026-8776-4826-986d-94b8d3de8907'),
    ('87f86445-693e-4106-9fe4-48819f210ff6', 'd14daf96-93f2-4da1-af19-9a225347427c', 175.00, '8a09868f-53ca-4f9c-af4c-6b216c47895e'),
    ('87f86445-693e-4106-9fe4-48819f210ff6', 'd14daf96-93f2-4da1-af19-9a225347427c', 725.00, '107e89a8-205d-4667-93e5-7a2acb917172'),
    ('87f86445-693e-4106-9fe4-48819f210ff6', 'ff0f1580-c539-4c53-8221-a74fe3afeadb', 10500.00, '9ad584b4-b072-4c2e-8748-0dfae93514df'),
    ('ae0f72ae-e883-4022-94ba-974691844d6f', 'd79feb70-a62f-487c-8573-4c487239b60a', 7390.00, NULL),
    ('b7fa423b-739d-437e-bf34-324068adaf36', 'f2fda090-ac3a-4151-922a-7051a7ae5524', 1000.00, 'fa4785f1-fc83-4e15-ba05-94f9fd372c27'),
    ('c0220b81-0f25-41e8-9a99-03e599301ed9', 'f2fda090-ac3a-4151-922a-7051a7ae5524', 1000.00, 'fa4785f1-fc83-4e15-ba05-94f9fd372c27'),
    ('eb621265-20b7-428c-9b56-0b96d34620e2', 'f5c3eb53-b04f-44ac-b0c4-3931776ac236', 750.00, 'a1d24929-097b-4dd3-9cae-f6197c933df2'),
    ('fb0ac06a-e67e-4ad7-a173-e9c490b852d3', '836adede-a827-4dab-9b55-482de9654e9f', 1000.00, 'af78c8a9-1925-4b4f-8f3b-6b59ab178803');

DO $$
DECLARE
    v_ab CONSTANT UUID := '1d4ed38c-60ce-43d2-a786-5b1ba7e9295f';
    v_ez CONSTANT UUID := 'ae0f72ae-e883-4022-94ba-974691844d6f';
    v_run CONSTANT TEXT := '20261205020100';
    v_replay BOOLEAN;
    v_adj public.adjustments%ROWTYPE;
    v_row RECORD;
    v_obl public.financial_obligations%ROWTYPE;
    v_credit public.account_credits%ROWTYPE;
    v_alloc UUID;
    v_count INTEGER;
    v_total NUMERIC;
BEGIN
    IF NOT EXISTS (SELECT 1 FROM public.adjustments)
       AND NOT EXISTS (SELECT 1 FROM public.suppliers) THEN
        RETURN;
    END IF;

    IF EXISTS (
        SELECT 1 FROM manifest_inputs m
        LEFT JOIN public.adjustments a ON a.id = m.id
        WHERE a.id IS NULL OR md5(to_jsonb(a)::text) IS DISTINCT FROM m.fingerprint
    ) THEN
        RAISE EXCEPTION 'Historical adjustment input is missing or changed';
    END IF;

    SELECT EXISTS (
        SELECT 1 FROM public.payment_allocations p
        JOIN public.financial_obligations f ON f.id = p.obligation_id
        WHERE f.adjustment_id = v_ez AND p.metadata->>'migration' = v_run
    ) INTO v_replay;

    IF NOT v_replay THEN
        IF EXISTS (SELECT 1 FROM public.financial_obligations f JOIN manifest_inputs m
                   ON f.adjustment_id = m.id OR f.metadata->>'adjustmentId' = m.id::text WHERE m.id <> v_ab)
           OR EXISTS (SELECT 1 FROM public.account_credits c JOIN manifest_inputs m ON c.source_adjustment_id = m.id)
           OR EXISTS (SELECT 1 FROM public.adjustment_obligation_applications a
                      JOIN manifest_inputs m ON a.source_adjustment_id_snapshot = m.id) THEN
            RAISE EXCEPTION 'Historical adjustment backfill found pre-existing or partial effects';
        END IF;

        -- Create the normal representations. Apply only the fixed credit/target pairs below.
        PERFORM set_config('orca.applying_adjustment_credits', '1', TRUE);
        PERFORM set_config('orca.doctor_fifo_reconciling', '1', TRUE);
        FOR v_adj IN
            SELECT a.* FROM public.adjustments a JOIN manifest_inputs m ON m.id = a.id
            WHERE a.id <> v_ab ORDER BY a.date, a.created_at, a.id
        LOOP
            PERFORM public.apply_adjustment_effects(v_adj, v_adj.created_by);
        END LOOP;
        PERFORM set_config('orca.applying_adjustment_credits', '0', TRUE);

        FOR v_row IN SELECT * FROM manifest_applications ORDER BY adjustment_id, target_id
        LOOP
            SELECT * INTO STRICT v_obl FROM public.financial_obligations f
            WHERE CASE WHEN v_row.target_is_adjustment THEN f.adjustment_id ELSE f.id END = v_row.target_id;
            SELECT * INTO STRICT v_credit FROM public.account_credits c
            WHERE c.source_adjustment_id = v_row.adjustment_id;
            IF v_obl.entity_type <> 'doctor' OR v_obl.direction <> 'receivable'
               OR public.canonical_doctor_account_id(v_obl.entity_id) <> v_credit.entity_id
               OR v_obl.status NOT IN ('unpaid', 'partially_paid')
               OR NOT public.lab_month_locked(v_obl.entity_id, date_trunc('month', v_obl.trigger_date)::date)
               OR v_obl.remaining_amount < v_row.amount OR v_credit.remaining_amount < v_row.amount THEN
                RAISE EXCEPTION 'Historical credit % cannot apply to %', v_row.adjustment_id, v_row.target_id;
            END IF;

            UPDATE public.financial_obligations
            SET adjustment_amount = adjustment_amount - v_row.amount,
                net_amount = net_amount - v_row.amount,
                status = CASE WHEN net_amount - v_row.amount = allocated_amount THEN 'paid'
                              WHEN allocated_amount > 0 THEN 'partially_paid' ELSE 'unpaid' END
            WHERE id = v_obl.id;

            UPDATE public.account_credits
            SET remaining_amount = remaining_amount - v_row.amount,
                status = CASE WHEN remaining_amount = v_row.amount THEN 'used' ELSE 'active' END
            WHERE id = v_credit.id;

            INSERT INTO public.adjustment_obligation_applications (
                adjustment_id, source_adjustment_id_snapshot, obligation_id, entity_type, entity_id, applied_amount
            ) VALUES (v_row.adjustment_id, v_row.adjustment_id, v_obl.id, 'doctor', v_credit.entity_id, v_row.amount);

            INSERT INTO public.allocation_events (
                event_type, obligation_id, credit_id, entity_type, entity_id, amount, reason, metadata
            ) VALUES ('adjustment_applied', v_obl.id, v_credit.id, 'doctor', v_credit.entity_id, v_row.amount,
                      'Historical adjustment backfill', jsonb_build_object('adjustmentId', v_row.adjustment_id, 'migration', v_run));
        END LOOP;

        FOR v_row IN SELECT * FROM manifest_cash ORDER BY adjustment_id, credit_id
        LOOP
            SELECT * INTO STRICT v_obl FROM public.financial_obligations f WHERE f.adjustment_id = v_row.adjustment_id;
            IF v_obl.remaining_amount < v_row.amount OR NOT EXISTS (
                SELECT 1 FROM public.transactions t WHERE t.id = v_row.payment_id
                AND (t.status IN ('approved', 'settled') OR t.is_approved)
                AND ((v_obl.entity_type = 'doctor' AND t.entity_type = 'doctor' AND t.type = 'income'
                      AND public.canonical_doctor_account_id(t.entity_id) = v_obl.entity_id)
                     OR (v_row.adjustment_id = v_ez AND t.entity_type = 'supplier' AND t.type = 'expense'
                         AND t.category = 'supplier_payment' AND t.entity_id = v_obl.entity_id))
            ) THEN
                RAISE EXCEPTION 'Historical cash source % cannot settle %', v_row.payment_id, v_row.adjustment_id;
            END IF;

            IF v_row.credit_id IS NOT NULL THEN
                UPDATE public.account_credits
                SET remaining_amount = remaining_amount - v_row.amount,
                    status = CASE WHEN remaining_amount = v_row.amount THEN 'used' ELSE status END
                WHERE id = v_row.credit_id AND source_transaction_id = v_row.payment_id
                  AND entity_type = 'doctor' AND public.canonical_doctor_account_id(entity_id) = v_obl.entity_id
                  AND status IN ('active', 'review') AND remaining_amount >= v_row.amount;
                IF NOT FOUND THEN
                    RAISE EXCEPTION 'Historical payment credit % is missing or insufficient', v_row.credit_id;
                END IF;
            ELSE
                IF EXISTS (SELECT 1 FROM public.lab_claim_payment_links WHERE payment_id = v_row.payment_id)
                   OR v_row.amount > (
                       SELECT t.amount
                           - COALESCE((SELECT sum(p.allocated_amount) FROM public.payment_allocations p
                                       WHERE p.payment_transaction_id = t.id AND p.status = 'active'), 0)
                           - COALESCE((SELECT sum(CASE WHEN c.status = 'refunded' THEN c.amount ELSE c.remaining_amount END)
                                       FROM public.account_credits c WHERE c.source_transaction_id = t.id
                                       AND c.status IN ('active', 'review', 'refunded')), 0)
                       FROM public.transactions t WHERE t.id = v_row.payment_id
                   ) THEN
                    RAISE EXCEPTION 'EZ Lab payment is linked or has insufficient available cash';
                END IF;
            END IF;

            INSERT INTO public.payment_allocations (
                payment_transaction_id, obligation_id, entity_type, entity_id, direction,
                allocated_amount, allocation_method, status, metadata
            ) VALUES (v_row.payment_id, v_obl.id, v_obl.entity_type, v_obl.entity_id, v_obl.direction,
                      v_row.amount, CASE WHEN v_row.credit_id IS NULL THEN 'fifo' ELSE 'credit_auto_apply' END,
                      'active', jsonb_build_object('migration', v_run, 'creditId', v_row.credit_id))
            RETURNING id INTO v_alloc;

            UPDATE public.financial_obligations
            SET allocated_amount = allocated_amount + v_row.amount,
                status = CASE WHEN allocated_amount + v_row.amount = net_amount THEN 'paid' ELSE 'partially_paid' END
            WHERE id = v_obl.id;

            INSERT INTO public.allocation_events (
                event_type, allocation_id, transaction_id, obligation_id, credit_id, entity_type, entity_id, amount, reason
            ) VALUES (CASE WHEN v_row.credit_id IS NULL THEN 'allocation_created' ELSE 'credit_applied' END,
                      v_alloc, v_row.payment_id, v_obl.id, v_row.credit_id, v_obl.entity_type, v_obl.entity_id,
                      v_row.amount, 'Historical adjustment backfill');
        END LOOP;
    END IF;

    PERFORM set_config('orca.doctor_fifo_reconciling', '0', TRUE);

    -- Recheck the complete approved result, including on an immediate replay.
    IF EXISTS (
        (SELECT m.adjustment_id, m.target_id, m.amount FROM manifest_applications m
         EXCEPT ALL
         SELECT a.source_adjustment_id_snapshot, COALESCE(f.adjustment_id, f.id), a.applied_amount
         FROM public.adjustment_obligation_applications a
         JOIN manifest_inputs i ON i.id = a.source_adjustment_id_snapshot
         JOIN public.financial_obligations f ON f.id = a.obligation_id WHERE a.status = 'active')
        UNION ALL
        (SELECT a.source_adjustment_id_snapshot, COALESCE(f.adjustment_id, f.id), a.applied_amount
         FROM public.adjustment_obligation_applications a
         JOIN manifest_inputs i ON i.id = a.source_adjustment_id_snapshot
         JOIN public.financial_obligations f ON f.id = a.obligation_id WHERE a.status = 'active'
         EXCEPT ALL
         SELECT m.adjustment_id, m.target_id, m.amount FROM manifest_applications m)
    ) THEN
        RAISE EXCEPTION 'Historical adjustment applications differ from the approved manifest';
    END IF;

    SELECT count(*), sum(f.net_amount - m.before_amount) INTO v_count, v_total
    FROM (SELECT DISTINCT target_id, before_amount FROM manifest_applications WHERE NOT target_is_adjustment) m
    JOIN public.financial_obligations f ON f.id = m.target_id
    WHERE f.source = 'order' AND f.order_id IS NOT NULL AND f.net_amount < m.before_amount
      AND public.lab_month_locked(f.entity_id, date_trunc('month', f.trigger_date)::date);
    IF v_count <> 15 OR v_total IS DISTINCT FROM -12100::numeric OR EXISTS (
        SELECT 1 FROM manifest_applications m JOIN public.financial_obligations f ON f.id = m.target_id
        WHERE NOT m.target_is_adjustment GROUP BY f.id, f.net_amount, m.before_amount
        HAVING m.before_amount - f.net_amount <> sum(m.amount)
    ) THEN
        RAISE EXCEPTION 'Expected 15 closed order obligations reduced by 12100, got % and %', v_count, v_total;
    END IF;

    IF (SELECT f.gross_amount - f.net_amount FROM public.financial_obligations f
        WHERE adjustment_id = '233ce430-07d4-4847-8b5b-ba93417a8be7' AND status <> 'void') IS DISTINCT FROM 950::numeric
       OR (SELECT f.gross_amount - f.net_amount FROM public.financial_obligations f
           WHERE adjustment_id = '03f2e6ef-c5cd-4ba3-b429-a4341eda3b53' AND status <> 'void') IS DISTINCT FROM 1800::numeric THEN
        RAISE EXCEPTION 'Expected 2750 in credits on new adjustment obligations (950 Khaled, 1800 Sally)';
    END IF;

    IF (SELECT count(*) FROM public.financial_obligations f
        WHERE f.id = '45d09bdf-4219-4054-b2f2-99c87c9ae188' AND f.status = 'written_off'
          AND f.entity_id = '369483db-d8d4-4fee-9c79-bffacbbdf2b2'::uuid
          AND f.metadata->>'adjustmentId' = v_ab::text AND f.net_amount - f.allocated_amount = 465) <> 1
       OR (SELECT count(*) FROM public.financial_obligations f
           WHERE f.adjustment_id = v_ab OR f.metadata->>'adjustmentId' = v_ab::text) <> 1
       OR EXISTS (SELECT 1 FROM public.account_credits c WHERE c.source_adjustment_id = v_ab) THEN
        RAISE EXCEPTION 'AB Lab adjustment must be represented exactly once by its existing 465 write-off';
    END IF;

    IF (SELECT count(*) FROM public.financial_obligations f JOIN manifest_inputs m ON m.id = f.adjustment_id
        WHERE f.status <> 'void') <> 15 OR
       (SELECT count(*) FROM public.account_credits c JOIN manifest_inputs m ON m.id = c.source_adjustment_id
        WHERE c.status = 'used' AND c.remaining_amount = 0) <> 10 THEN
        RAISE EXCEPTION 'Expected 15 adjustment obligations and 10 fully applied credits';
    END IF;

    IF EXISTS (
        SELECT 1 FROM manifest_cash m
        WHERE (SELECT count(*) FROM public.payment_allocations p
               JOIN public.financial_obligations f ON f.id = p.obligation_id
               WHERE f.adjustment_id = m.adjustment_id AND p.status = 'active'
                 AND p.payment_transaction_id = m.payment_id AND p.allocated_amount = m.amount
                 AND p.metadata->>'migration' = v_run
                 AND (p.metadata->>'creditId')::uuid IS NOT DISTINCT FROM m.credit_id) <> 1
    ) OR (SELECT count(*) FROM public.payment_allocations p JOIN public.financial_obligations f ON f.id = p.obligation_id
          JOIN manifest_inputs m ON m.id = f.adjustment_id WHERE p.status = 'active') <> 16
      OR NOT EXISTS (SELECT 1 FROM public.financial_obligations f
                     WHERE f.adjustment_id = v_ez AND f.entity_id = 'b7de7f77-c92f-456a-b6b4-04b2910c609b'
                       AND f.net_amount = 7390 AND f.allocated_amount = 7390 AND f.status = 'paid') THEN
        RAISE EXCEPTION 'Historical payments must match the manifest, including a single EZ Lab payment of 7390';
    END IF;

    SELECT count(*), count(*) FILTER (WHERE statement_balance = ledger_balance) INTO v_count, v_total
    FROM (
        SELECT d.id,
            COALESCE((SELECT sum(CASE
                WHEN o.issue_state IN ('doctor_rejected', 'lab_rejected', 'redo')
                    THEN CASE WHEN o.rejection_doctor_decision IS NOT NULL THEN GREATEST(0, o.rejected_doctor_amount) ELSE 0 END
                WHEN o.issue_state = 'returned' OR (o.production_status = 'final_delivered'
                     AND COALESCE(o.issue_state, '') NOT IN ('cancelled', 'rejected')) THEN o.total_price
                ELSE 0 END) FROM public.orders o
                WHERE NOT COALESCE(o.is_deleted, FALSE) AND public.canonical_doctor_account_id(o.doctor_id) = d.id), 0)
            + COALESCE((SELECT sum(CASE WHEN a.type = 'charge' THEN a.amount ELSE -a.amount END)
                        FROM public.adjustments a WHERE a.entity_type = 'doctor'
                        AND public.canonical_doctor_account_id(a.entity_id) = d.id), 0)
            - COALESCE((SELECT sum(t.amount) FROM public.transactions t WHERE t.type = 'income'
                        AND (t.entity_type = 'doctor' OR t.entity_type IS NULL)
                        AND public.canonical_doctor_account_id(t.entity_id) = d.id), 0) AS statement_balance,
            COALESCE((SELECT sum(f.remaining_amount) FROM public.financial_obligations f
                      WHERE f.entity_type = 'doctor' AND f.direction = 'receivable'
                      AND f.status NOT IN ('void', 'written_off') AND public.canonical_doctor_account_id(f.entity_id) = d.id), 0)
            - COALESCE((SELECT sum(c.remaining_amount) FROM public.account_credits c WHERE c.entity_type = 'doctor'
                        AND c.status IN ('active', 'review') AND public.canonical_doctor_account_id(c.entity_id) = d.id), 0)
                AS ledger_balance
        FROM (SELECT DISTINCT public.canonical_doctor_account_id(a.entity_id) AS id
              FROM manifest_inputs m JOIN public.adjustments a ON a.id = m.id WHERE a.entity_type = 'doctor') d
    ) balances;
    IF v_count <> 17 OR v_total <> 17 THEN
        RAISE EXCEPTION 'Expected all 17 doctor statements to reconcile, got % of %', v_total, v_count;
    END IF;

    RAISE NOTICE 'Verified historical backfill (replay=%): 15 orders -12100, adjustment credits 2750, EZ Lab 7390 once, AB Lab once, 17 doctor statements', v_replay;
END $$;

COMMIT;
