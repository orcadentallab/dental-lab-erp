BEGIN;

ALTER TABLE public.orders ADD COLUMN accounting_delivery_date date;
CREATE INDEX orders_supplier_accounting_delivery_date_idx
    ON public.orders (supplier_id, accounting_delivery_date)
    WHERE accounting_delivery_date IS NOT NULL AND is_deleted = false;

-- Finance closeout must record the month here, including any pre-existing closes.
CREATE TABLE public.accounting_closed_months (
    month date PRIMARY KEY CHECK (extract(day FROM month) = 1),
    closed_at timestamptz NOT NULL DEFAULT now(),
    reason text NOT NULL CHECK (btrim(reason) <> '')
);

CREATE TABLE public.order_accounting_delivery_date_audit (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    order_id uuid NOT NULL,
    changed_by uuid NOT NULL,
    changed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    old_date date,
    new_date date,
    reason text NOT NULL CHECK (btrim(reason) <> '')
);

ALTER TABLE public.accounting_closed_months ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.order_accounting_delivery_date_audit ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.accounting_closed_months, public.order_accounting_delivery_date_audit FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.order_accounting_delivery_date_audit TO authenticated;
CREATE POLICY accounting_date_audit_admin ON public.order_accounting_delivery_date_audit
    FOR SELECT TO authenticated USING ((SELECT public.get_my_role()) = 'admin');

CREATE FUNCTION public.guard_accounting_delivery_date_write()
RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
    IF (TG_OP = 'INSERT' AND NEW.accounting_delivery_date IS NOT NULL)
        OR (TG_OP = 'UPDATE' AND OLD.accounting_delivery_date IS DISTINCT FROM NEW.accounting_delivery_date) THEN
        IF current_user <> (
               SELECT pg_get_userbyid(proowner)
               FROM pg_proc
               WHERE oid = 'public.set_order_accounting_delivery_date(uuid,date,date,text)'::regprocedure
           ) OR auth.uid() IS NULL
           OR public.get_my_role() IS DISTINCT FROM 'admin' THEN
            RAISE EXCEPTION 'Use the admin accounting delivery date action' USING ERRCODE = '42501';
        END IF;
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER guard_accounting_delivery_date_write
    BEFORE INSERT OR UPDATE OF accounting_delivery_date ON public.orders
    FOR EACH ROW EXECUTE FUNCTION public.guard_accounting_delivery_date_write();

CREATE FUNCTION public.set_order_accounting_delivery_date(
    p_order_id uuid, p_date date, p_expected_date date, p_reason text
)
RETURNS date LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
    v_order public.orders%ROWTYPE;
    v_default_date date;
    v_actor uuid;
BEGIN
    IF auth.uid() IS NULL OR public.get_my_role() IS DISTINCT FROM 'admin' THEN
        RAISE EXCEPTION 'Admin access required' USING ERRCODE = '42501';
    END IF;
    SELECT id INTO STRICT v_actor FROM public.users
        WHERE auth_id = auth.uid() AND role = 'admin' AND is_active;
    SELECT * INTO STRICT v_order FROM public.orders
        WHERE id = p_order_id AND NOT coalesce(is_deleted, false) FOR UPDATE;

    IF v_order.production_status IS DISTINCT FROM 'final_delivered' THEN
        RAISE EXCEPTION 'Accounting delivery date can only be changed after final delivery';
    END IF;
    IF v_order.accounting_delivery_date IS NOT DISTINCT FROM p_date THEN RETURN p_date; END IF;
    IF v_order.accounting_delivery_date IS DISTINCT FROM p_expected_date THEN
        RAISE EXCEPTION 'The accounting delivery date changed. Reload this order.';
    END IF;
    IF nullif(btrim(p_reason), '') IS NULL THEN RAISE EXCEPTION 'A reason is required'; END IF;
    IF p_date IS NOT NULL AND NOT isfinite(p_date) THEN RAISE EXCEPTION 'A finite date is required'; END IF;

    v_default_date := coalesce(v_order.actual_delivery_date, v_order.delivery_date, v_order.created_at::date);
    LOCK TABLE public.accounting_closed_months IN SHARE MODE;
    PERFORM 1 FROM public.financial_obligations
        WHERE order_id = p_order_id AND source = 'order' AND status NOT IN ('void', 'written_off')
        ORDER BY id FOR UPDATE;
    IF EXISTS (
        SELECT 1 FROM public.accounting_closed_months c
        WHERE c.month IN (
            date_trunc('month', coalesce(v_order.accounting_delivery_date, v_default_date))::date,
            date_trunc('month', coalesce(p_date, v_default_date))::date
        ) OR c.month IN (
            SELECT date_trunc('month', f.trigger_date)::date FROM public.financial_obligations f
            WHERE f.order_id = p_order_id AND f.source = 'order' AND f.status NOT IN ('void', 'written_off')
        )
    ) THEN
        RAISE EXCEPTION 'Accounting month is closed. Reverse the close before changing this date.';
    END IF;
    IF EXISTS (
        SELECT 1 FROM public.financial_obligations
        WHERE order_id = p_order_id AND source = 'order' AND status NOT IN ('void', 'written_off')
          AND allocated_amount <> 0
    ) THEN
        RAISE EXCEPTION 'Reverse existing payment allocations before changing this date.';
    END IF;

    UPDATE public.orders SET accounting_delivery_date = p_date WHERE id = p_order_id;

    UPDATE public.financial_obligations
    SET trigger_date = coalesce(p_date, v_default_date),
        due_date = public.calculate_financial_obligation_due_date(entity_type, entity_id, coalesce(p_date, v_default_date))
    WHERE order_id = p_order_id AND source = 'order' AND status NOT IN ('void', 'written_off')
      AND trigger_date IS DISTINCT FROM coalesce(p_date, v_default_date);

    INSERT INTO public.order_accounting_delivery_date_audit (order_id, changed_by, old_date, new_date, reason)
    VALUES (p_order_id, v_actor, v_order.accounting_delivery_date, p_date, btrim(p_reason));

    RETURN p_date;
END;
$$;
REVOKE ALL ON FUNCTION public.set_order_accounting_delivery_date(uuid, date, date, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.set_order_accounting_delivery_date(uuid, date, date, text) TO authenticated;

-- Keep the existing obligation writer and eligibility rules.
DO $$
DECLARE
    v_writer regprocedure;
    v_definition text;
BEGIN
    FOREACH v_writer IN ARRAY ARRAY[
        'public.sync_order_financial_obligations()'::regprocedure,
        to_regprocedure('public.sync_preserved_external_lab_price_change()')
    ] LOOP
        IF v_writer IS NULL THEN CONTINUE; END IF;
        v_definition := pg_get_functiondef(v_writer);
        IF strpos(v_definition, 'NEW.actual_delivery_date,') = 0 THEN
            RAISE EXCEPTION 'Unexpected financial obligation writer date basis in %', v_writer;
        END IF;
        EXECUTE replace(v_definition, 'NEW.actual_delivery_date,',
            'NEW.accounting_delivery_date, NEW.actual_delivery_date,');
    END LOOP;
END;
$$;

-- An override saved before delivery also has to pass the close check at accrual.
CREATE FUNCTION public.guard_closed_manual_delivery_month()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
    IF NEW.accounting_delivery_date IS NOT NULL
       AND NEW.production_status = 'final_delivered'
       AND OLD.production_status IS DISTINCT FROM NEW.production_status THEN
        LOCK TABLE public.accounting_closed_months IN SHARE MODE;
        IF EXISTS (
            SELECT 1 FROM public.accounting_closed_months
            WHERE month = date_trunc('month', NEW.accounting_delivery_date)::date
        ) THEN RAISE EXCEPTION 'Accounting month is closed'; END IF;
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER guard_closed_manual_delivery_month
    BEFORE UPDATE OF production_status ON public.orders
    FOR EACH ROW EXECUTE FUNCTION public.guard_closed_manual_delivery_month();

CREATE FUNCTION public.get_order_accounting_delivery_date_audit(p_order_id uuid)
RETURNS TABLE (
    id bigint, changed_at timestamptz, actor_name text, old_date date, new_date date, reason text
)
LANGUAGE sql STABLE SET search_path = '' AS $$
    SELECT a.id, a.changed_at, u.name::text, a.old_date, a.new_date, a.reason
    FROM public.order_accounting_delivery_date_audit a
    LEFT JOIN public.users u ON u.id = a.changed_by
    WHERE a.order_id = p_order_id
    ORDER BY a.changed_at DESC, a.id DESC;
$$;
REVOKE ALL ON FUNCTION public.get_order_accounting_delivery_date_audit(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_order_accounting_delivery_date_audit(uuid) TO authenticated;

COMMIT;
