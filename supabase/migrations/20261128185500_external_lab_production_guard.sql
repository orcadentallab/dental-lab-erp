-- Restore external-lab production guard: orders with supplier_id IS NOT NULL
-- (external execution mode chosen at creation) are managed only from the Orders
-- page and must not materialize or advance internal production_jobs / stage_runs.
-- Additive migration: no existing data is modified or deleted.

BEGIN;

CREATE OR REPLACE FUNCTION public.sync_production_from_order(p_order_id UUID)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth
AS $$
DECLARE
    o          public.orders;
    v_job      UUID;
    v_since    TIMESTAMPTZ;
    v_status   TEXT;
    v_target   INTEGER;
    v_now      TIMESTAMPTZ := NOW();
    v_design   INTEGER;
    v_ext1     INTEGER;
    v_ext2     INTEGER;
    v_doctor   INTEGER;
    v_ship     INTEGER;
    v_last     INTEGER;
    v_fallback UUID;
    v_jobs     UUID[] := ARRAY[]::UUID[];
    v_job_new  UUID;
    v_units    INTEGER;
    v_route    RECORD;
BEGIN
    IF EXISTS (
        SELECT 1 FROM public.orders converted_order
        JOIN public.order_events e ON e.order_id = converted_order.id
        WHERE converted_order.id = p_order_id AND converted_order.route_override_id IS NULL
          AND e.event_type = 'converted_to_external_lab'
    ) THEN
        RETURN NULL;
    END IF;
    IF EXISTS (
        SELECT 1 FROM public.orders
        WHERE id = p_order_id
          AND route_override_id IN (
              'ba100000-0000-4000-8000-000000000001',
              'ba500000-0000-4000-8000-000000000001',
              'ba500000-0000-4000-8000-000000000002'
          )
    ) THEN
        RETURN (SELECT id FROM public.production_jobs WHERE order_id = p_order_id ORDER BY created_at LIMIT 1);
    END IF;

    SELECT * INTO o FROM public.orders WHERE id = p_order_id;
    IF o.id IS NULL OR COALESCE(o.is_deleted, FALSE) THEN
        -- If deleted, close any open runs
        IF o.id IS NOT NULL THEN
            UPDATE public.production_stage_runs
               SET status = 'skipped'
             WHERE job_id IN (SELECT id FROM public.production_jobs WHERE order_id = p_order_id AND NOT is_backfilled)
               AND status IN ('pending', 'ready', 'in_progress', 'waiting_external');

            UPDATE public.production_jobs
               SET status = 'cancelled', completed_at = COALESCE(completed_at, v_now)
             WHERE order_id = p_order_id AND NOT is_backfilled AND status <> 'done';
        END IF;
        RETURN NULL;
    END IF;

    -- External-lab orders (supplier_id IS NOT NULL) stay on the Orders page only:
    -- create no production_jobs, no production_stage_runs, and do no advancement.
    IF o.supplier_id IS NOT NULL THEN
        RETURN NULL;
    END IF;

    -- Portal requests have not been accepted into production yet.
    IF o.intake_state = 'pending_review' THEN RETURN NULL; END IF;

    SELECT id INTO v_job
      FROM public.production_jobs
     WHERE order_id = p_order_id AND NOT is_backfilled
     ORDER BY round_no
     LIMIT 1;

    -- Cancelled and lab-rejected cases were never worked.
    IF COALESCE(o.issue_state, 'none') IN ('cancelled', 'lab_rejected') THEN
        IF v_job IS NOT NULL THEN
            UPDATE public.production_stage_runs
               SET status = 'skipped'
             WHERE job_id IN (SELECT id FROM public.production_jobs WHERE order_id = p_order_id AND NOT is_backfilled)
               AND status IN ('pending', 'ready', 'in_progress', 'waiting_external');

            UPDATE public.production_jobs
               SET status = 'cancelled', completed_at = COALESCE(completed_at, v_now)
             WHERE order_id = p_order_id AND NOT is_backfilled AND status <> 'done';
        END IF;
        RETURN v_job;
    END IF;

    -- Normalize status
    v_status := COALESCE(o.production_status, 'not_started');

    IF v_job IS NULL THEN
        SELECT value::timestamptz INTO v_since
          FROM public.app_settings WHERE key = 'production_autostart_since';

        IF v_since IS NULL
           OR o.created_at < v_since
           OR v_status NOT IN ('not_started', 'designing', 'in_production') THEN
            RETURN NULL;
        END IF;

        -- Phase W Layer 0 Z8: Group items by service route
        SELECT id INTO v_fallback FROM public.production_routes
         WHERE is_fallback AND is_active LIMIT 1;

        FOR v_route IN
            SELECT COALESCE(sv.route_id, v_fallback) AS route_id,
                   SUM(COALESCE(oi.count, 1))::int   AS units,
                   array_agg(oi.id)                  AS item_ids
              FROM public.order_items oi
              LEFT JOIN public.services sv ON sv.name = oi.product_type
             WHERE oi.order_id = p_order_id
             GROUP BY COALESCE(sv.route_id, v_fallback)
        LOOP
            IF v_route.route_id IS NOT NULL THEN
                v_units := GREATEST(v_route.units, 1);
                v_job_new := public.materialize_job_from_route(
                    p_order_id, v_route.route_id, v_units,
                    1 + COALESCE(array_length(v_jobs, 1), 0));

                DELETE FROM public.production_job_items
                 WHERE job_id = v_job_new AND NOT (order_item_id = ANY (v_route.item_ids));

                v_jobs := v_jobs || v_job_new;
            END IF;
        END LOOP;

        IF COALESCE(array_length(v_jobs, 1), 0) = 0 THEN
            v_job := public.materialize_job_from_route(p_order_id, NULL, NULL, 1);
        ELSE
            v_job := v_jobs[1];
        END IF;
    END IF;

    -- Where each landmark sits on this case's chain
    SELECT MIN(r.seq) FILTER (WHERE s.code = 'design'),
           MIN(r.seq) FILTER (WHERE s.code = 'external_full'),
           MAX(r.seq) FILTER (WHERE s.code = 'external_full'),
           MIN(r.seq) FILTER (WHERE s.code = 'doctor_review'),
           MIN(r.seq) FILTER (WHERE s.code = 'shipping'),
           MAX(r.seq)
      INTO v_design, v_ext1, v_ext2, v_doctor, v_ship, v_last
      FROM public.production_stage_runs r
      JOIN public.production_stages s ON s.id = r.stage_id
     WHERE r.job_id = v_job;

    v_target := CASE v_status
        WHEN 'not_started'     THEN COALESCE(v_design, v_ext1)
        WHEN 'designing'       THEN COALESCE(v_design, v_ext1)
        WHEN 'in_production'   THEN COALESCE(v_ext1, v_design)
        WHEN 'try_in_ready'    THEN COALESCE(v_doctor, v_ext1)
        WHEN 'waiting_doctor'  THEN COALESCE(v_doctor, v_ext1)
        WHEN 'finalization'    THEN COALESCE(v_ext2, v_ext1)
        WHEN 'final_ready'     THEN COALESCE(v_ship, v_last)
        WHEN 'final_delivered' THEN NULL
        ELSE COALESCE(v_ext1, v_design)
    END;

    IF v_status = 'final_delivered' THEN
        UPDATE public.production_stage_runs
           SET status = 'done', completed_at = COALESCE(completed_at, v_now)
         WHERE job_id IN (SELECT id FROM public.production_jobs WHERE order_id = p_order_id AND NOT is_backfilled)
           AND status IN ('pending', 'ready', 'in_progress', 'waiting_external');

        UPDATE public.production_jobs
           SET status = 'done', completed_at = COALESCE(completed_at, v_now)
         WHERE order_id = p_order_id AND NOT is_backfilled AND status <> 'done';
    ELSIF v_target IS NOT NULL THEN
        UPDATE public.production_stage_runs
           SET status = 'done', completed_at = COALESCE(completed_at, v_now)
         WHERE job_id = v_job AND seq < v_target
           AND status IN ('pending', 'ready', 'in_progress', 'waiting_external');

        UPDATE public.production_stage_runs
           SET status = CASE WHEN execution = 'external' THEN 'waiting_external' ELSE 'ready' END,
               queued_at = COALESCE(queued_at, v_now),
               started_at = CASE WHEN execution = 'external' THEN COALESCE(started_at, v_now) ELSE started_at END
         WHERE job_id = v_job AND seq = v_target
           AND (status IN ('pending', 'ready') OR (driven_by = 'order_status' AND NOT public.workflow_flag_enabled('production_v1') AND status <> 'skipped'));

        IF NOT public.workflow_flag_enabled('production_v1') THEN
            UPDATE public.production_stage_runs
               SET status = 'pending', queued_at = NULL, started_at = NULL, completed_at = NULL, units_passed = 0
             WHERE job_id = v_job AND seq > v_target AND status <> 'skipped';
        END IF;
    END IF;

    RETURN v_job;
END;
$$;

-- Guard direct callers of materialize_job_from_route as well (excluding explicit reviewed routes).
CREATE OR REPLACE FUNCTION public.materialize_job_from_route(
    p_order_id   UUID,
    p_route_id   UUID DEFAULT NULL,
    p_unit_count INTEGER DEFAULT NULL,
    p_round_no   INTEGER DEFAULT 1,
    p_context    JSONB DEFAULT NULL
)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth
AS $$
DECLARE
    v_route  UUID;
    v_order  public.orders;
    v_units  INTEGER;
    v_ctx    JSONB;
    v_job_id UUID;
    v_first  INTEGER;
    v_stages INTEGER := 0;
    r        RECORD;
BEGIN
    SELECT * INTO v_order FROM public.orders WHERE id = p_order_id;
    IF v_order.id IS NULL THEN
        RAISE EXCEPTION 'order % not found', p_order_id USING ERRCODE = '22023';
    END IF;

    IF v_order.supplier_id IS NOT NULL
       AND COALESCE(v_order.route_override_id, '00000000-0000-0000-0000-000000000000'::uuid) NOT IN (
           'ba100000-0000-4000-8000-000000000001',
           'ba500000-0000-4000-8000-000000000001',
           'ba500000-0000-4000-8000-000000000002'
       ) THEN
        RETURN NULL;
    END IF;

    v_route := COALESCE(p_route_id, public.resolve_route_for_order(p_order_id));
    IF v_route IS NULL THEN
        RAISE EXCEPTION 'no route resolved for order % and no fallback route exists', p_order_id
            USING ERRCODE = '22023';
    END IF;

    v_ctx := COALESCE(p_context, jsonb_strip_nulls(jsonb_build_object(
                 'delivery_type', v_order.delivery_type,
                 'workflow_type', v_order.workflow_type,
                 'is_redo',       v_order.is_redo,
                 'priority',      v_order.priority)));

    v_units := COALESCE(p_unit_count,
                        NULLIF((SELECT SUM(COALESCE(oi.count, 1))::int
                                  FROM public.order_items oi
                                 WHERE oi.order_id = p_order_id), 0),
                        1);

    INSERT INTO public.production_jobs
        (order_id, route_id, round_no, unit_count, status, priority, due_at)
    VALUES
        (p_order_id, v_route, p_round_no, v_units, 'queued',
         COALESCE(v_order.priority, 'Normal'),
         v_order.delivery_date::timestamp AT TIME ZONE 'Africa/Cairo')
    RETURNING id INTO v_job_id;

    INSERT INTO public.production_job_items (job_id, order_item_id, units)
    SELECT v_job_id, oi.id, GREATEST(COALESCE(oi.count, 1), 1)
      FROM public.order_items oi
     WHERE oi.order_id = p_order_id;

    FOR r IN SELECT * FROM public.get_effective_route_stages(v_route, v_ctx) ORDER BY seq
    LOOP
        IF v_first IS NULL THEN
            v_first := r.seq;
        END IF;

        INSERT INTO public.production_stage_runs (
            job_id, stage_id, seq, parallel_group, execution, advance_mode,
            on_fail_goto_stage_id, supplier_id, status, queued_at, units_in,
            variant_label, name_override, allowed_roles, driven_by)
        VALUES (
            v_job_id, r.stage_id, r.seq, r.parallel_group, r.execution,
            r.advance_mode, r.on_fail_goto_stage_id,
            CASE WHEN r.execution = 'external' THEN r.supplier_id END,
            CASE WHEN r.seq = v_first THEN 'ready' ELSE 'pending' END,
            CASE WHEN r.seq = v_first THEN NOW() END,
            v_units,
            r.variant_label, r.name_override, COALESCE(r.allowed_roles, '{}'::text[]),
            COALESCE(r.driven_by, 'my_tasks'));

        v_stages := v_stages + 1;
    END LOOP;

    IF v_stages = 0 THEN
        RAISE EXCEPTION 'route % resolved to an empty stage chain', v_route
            USING ERRCODE = '22023';
    END IF;

    RETURN v_job_id;
END;
$$;

COMMIT;
