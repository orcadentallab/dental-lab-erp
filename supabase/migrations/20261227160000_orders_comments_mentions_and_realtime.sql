-- Additive migration for atomic order comments with @mentions and Realtime in-app notifications.
-- No existing tables, columns, or statuses are modified or dropped.

CREATE OR REPLACE FUNCTION public.add_order_comment(
    p_order_id uuid,
    p_text text,
    p_mentioned_user_ids uuid[] DEFAULT ARRAY[]::uuid[]
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_actor_id uuid := public.get_my_user_id();
    v_actor_role text := public.get_my_role();
    v_actor_name text;
    v_case_id text;
    v_trimmed text := trim(coalesce(p_text, ''));
    v_comment_id text := gen_random_uuid()::text;
    v_created_at text := to_char(clock_timestamp() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');
    v_mentions uuid[];
    v_comment jsonb;
    v_uid uuid;
BEGIN
    IF v_actor_id IS NULL OR v_actor_role = 'doctor' THEN
        RAISE EXCEPTION 'Unauthorized';
    END IF;

    IF v_trimmed = '' THEN
        RAISE EXCEPTION 'Comment text cannot be empty';
    END IF;

    SELECT coalesce(nullif(trim(u.name), ''), v_actor_role, 'مستخدم')
      INTO v_actor_name
      FROM public.users u
     WHERE u.id = v_actor_id
       AND coalesce(u.is_active, true);

    IF v_actor_name IS NULL THEN
        RAISE EXCEPTION 'Active user not found';
    END IF;

    SELECT o.case_id
      INTO v_case_id
      FROM public.orders o
     WHERE o.id = p_order_id
       AND coalesce(o.is_deleted, false) = false;

    IF v_case_id IS NULL THEN
        RAISE EXCEPTION 'Order not found';
    END IF;

    SELECT coalesce(array_agg(DISTINCT m), ARRAY[]::uuid[])
      INTO v_mentions
      FROM unnest(coalesce(p_mentioned_user_ids, ARRAY[]::uuid[])) AS m
     WHERE m IS NOT NULL AND m <> v_actor_id;

    v_comment := jsonb_build_object(
        'id', v_comment_id,
        'text', v_trimmed,
        'userId', v_actor_id::text,
        'userName', v_actor_name,
        'createdAt', v_created_at,
        'mentionedUserIds', to_jsonb(v_mentions)
    );

    UPDATE public.orders
       SET comments = coalesce(comments, '[]'::jsonb) || jsonb_build_array(v_comment)
     WHERE id = p_order_id;

    FOREACH v_uid IN ARRAY v_mentions LOOP
        PERFORM public.emit_workflow_notification(
            NULL,
            v_uid,
            'order_mention',
            'order',
            p_order_id,
            v_comment_id,
            v_actor_name || ' أشار إليك في تعليق',
            'الحالة #' || v_case_id || ': ' || left(v_trimmed, 120),
            '/orders?highlight=' || p_order_id::text || '&tab=comments'
        );
    END LOOP;

    RETURN v_comment;
END;
$$;

REVOKE ALL ON FUNCTION public.add_order_comment(uuid, text, uuid[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.add_order_comment(uuid, text, uuid[]) TO authenticated;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_publication_tables
        WHERE pubname = 'supabase_realtime'
          AND schemaname = 'public'
          AND tablename = 'in_app_notifications'
    ) THEN
        ALTER PUBLICATION supabase_realtime ADD TABLE public.in_app_notifications;
    END IF;
END $$;
