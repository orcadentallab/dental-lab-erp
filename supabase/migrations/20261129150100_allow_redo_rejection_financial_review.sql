-- Review redo settlements on the original order regardless of production status.
CREATE OR REPLACE FUNCTION public.admin_update_rejection_financials_atomic(
    p_order_id UUID,
    p_doctor_amount NUMERIC,
    p_lab_cost NUMERIC,
    p_lab_cost_status TEXT,
    p_designer_cost NUMERIC,
    p_designer_cost_status TEXT,
    p_reason TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth
AS $$
DECLARE
    v_order public.orders%ROWTYPE;
    v_result JSONB;
BEGIN
    IF public.get_my_role() IS DISTINCT FROM 'admin' THEN
        RAISE EXCEPTION 'Only admin can amend rejected-order financial decisions';
    END IF;

    IF NULLIF(btrim(p_reason), '') IS NULL THEN
        RAISE EXCEPTION 'Financial amendment reason is required';
    END IF;

    SELECT *
    INTO v_order
    FROM public.orders
    WHERE id = p_order_id
      AND (
          issue_state = 'redo'
          OR status IN ('Doctor Rejected', 'Lab Rejected', 'Rejected')
      )
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Rejected order not found';
    END IF;

    IF p_doctor_amount IS NULL
       OR p_doctor_amount < 0
       OR p_doctor_amount > COALESCE(v_order.total_price, 0) THEN
        RAISE EXCEPTION 'Doctor amount must be between zero and the order total';
    END IF;

    IF p_lab_cost_status NOT IN ('pending', 'resolved', 'not_applicable')
       OR p_designer_cost_status NOT IN ('pending', 'resolved', 'not_applicable') THEN
        RAISE EXCEPTION 'Invalid party cost review status';
    END IF;

    IF p_lab_cost_status = 'resolved' AND (p_lab_cost IS NULL OR p_lab_cost < 0) THEN
        RAISE EXCEPTION 'Resolved supplier cost must be a non-negative amount';
    END IF;

    IF p_designer_cost_status = 'resolved'
       AND (p_designer_cost IS NULL OR p_designer_cost < 0) THEN
        RAISE EXCEPTION 'Resolved designer cost must be a non-negative amount';
    END IF;

    UPDATE public.orders
    SET rejected_doctor_amount = p_doctor_amount,
        rejection_doctor_decision = CASE
            WHEN p_doctor_amount = 0 THEN 'zero'
            WHEN p_doctor_amount = total_price THEN 'full_price'
            ELSE 'custom_amount'
        END,
        rejection_financial_review_status = 'resolved',
        rejected_lab_cost = CASE
            WHEN p_lab_cost_status = 'resolved' THEN p_lab_cost
            ELSE NULL
        END,
        rejected_lab_cost_status = p_lab_cost_status,
        rejected_designer_cost = CASE
            WHEN p_designer_cost_status = 'resolved' THEN p_designer_cost
            ELSE NULL
        END,
        rejected_designer_cost_status = p_designer_cost_status,
        updated_at = timezone('utc'::text, now())
    WHERE id = p_order_id;

    INSERT INTO public.order_comments (
        order_id,
        content,
        user_id,
        user_name,
        created_at
    )
    SELECT
        p_order_id,
        '[تعديل مالي للرفض] ' || btrim(p_reason),
        u.id,
        COALESCE(u.name, u.username, 'Admin'),
        timezone('utc'::text, now())
    FROM public.users u
    WHERE u.auth_id = auth.uid()
    LIMIT 1;

    SELECT to_jsonb(o.*)
    INTO v_result
    FROM public.orders o
    WHERE o.id = p_order_id;

    RETURN v_result;
END;
$$;
REVOKE ALL ON FUNCTION public.admin_update_rejection_financials_atomic(
    UUID, NUMERIC, NUMERIC, TEXT, NUMERIC, TEXT, TEXT
) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_update_rejection_financials_atomic(
    UUID, NUMERIC, NUMERIC, TEXT, NUMERIC, TEXT, TEXT
) TO authenticated;
