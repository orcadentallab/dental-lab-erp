BEGIN;

ALTER TABLE public.doctor_support_posts ADD COLUMN source_key text;
CREATE UNIQUE INDEX doctor_chat_post_source ON public.doctor_support_posts(source_key) WHERE source_key IS NOT NULL;

CREATE TABLE public.doctor_chat_cleanup_claims (
    object_name text PRIMARY KEY
);
ALTER TABLE public.doctor_chat_cleanup_claims ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.doctor_chat_cleanup_claims FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.can_upload_doctor_chat_path(p_path text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
    SELECT split_part(p_path, '/', 1) = auth.uid()::text
       AND NOT EXISTS (SELECT 1 FROM public.doctor_chat_cleanup_claims WHERE object_name = p_path)
$$;

CREATE POLICY doctor_chat_cleanup_no_reupload ON storage.objects AS RESTRICTIVE
    FOR INSERT TO authenticated WITH CHECK (bucket_id <> 'doctor-chat-files' OR public.can_upload_doctor_chat_path(name));

CREATE FUNCTION public.doctor_chat_assignee(p_order uuid) RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
    SELECT u.id FROM public.orders o JOIN public.users u ON u.id = o.designer_id
    WHERE o.id = p_order AND u.is_active AND u.auth_id IS NOT NULL
      AND NOT coalesce(o.is_deleted, false) AND NOT coalesce(o.is_archived, false)
      AND (u.role = 'designer' OR (u.role IN ('representative', 'coordinator')
           AND u.custom_permissions->>'secondary_designer' = 'true'))
$$;

CREATE OR REPLACE FUNCTION public.doctor_chat_assigned_to(p_order uuid, p_user uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
    SELECT coalesce(public.doctor_chat_assignee(p_order) = p_user, false)
$$;

CREATE FUNCTION public.get_lab_case_chat_recipients(p_order uuid)
RETURNS TABLE(id uuid, name text, is_center boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
    SELECT recipient.id, recipient.name, coalesce(recipient.is_center, false)
    FROM public.orders o
    JOIN public.doctors treating ON treating.id = o.doctor_id
    JOIN public.doctors recipient ON recipient.id IN (treating.id, treating.parent_id)
    WHERE o.id = p_order
      AND (public.get_my_role() = ANY(public.doctor_chat_coordinator_roles())
           OR public.doctor_chat_assigned_to(o.id, public.get_my_user_id()))
      AND public.can_address_doctor_support(recipient.id, o.id)
    ORDER BY (recipient.id = treating.id) DESC, recipient.name, recipient.id
$$;

CREATE FUNCTION public.claim_orphan_doctor_chat_uploads()
RETURNS SETOF text LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
    candidate text;
BEGIN
    FOR candidate IN
        SELECT o.name FROM storage.objects o
        WHERE o.bucket_id = 'doctor-chat-files' AND o.created_at < statement_timestamp() - interval '48 hours'
          AND NOT EXISTS (SELECT 1 FROM public.doctor_support_posts p WHERE p.attachment_path = o.name)
        ORDER BY o.created_at, o.name LIMIT 100
    LOOP
        -- The post trigger uses this same lock before linking. Recheck after locking.
        IF NOT pg_try_advisory_xact_lock(hashtextextended('doctor-chat-file:' || candidate, 0)) THEN CONTINUE; END IF;
        IF EXISTS (SELECT 1 FROM public.doctor_support_posts p WHERE p.attachment_path = candidate)
           OR NOT EXISTS (SELECT 1 FROM storage.objects o WHERE o.bucket_id = 'doctor-chat-files'
               AND o.name = candidate AND o.created_at < statement_timestamp() - interval '48 hours') THEN CONTINUE; END IF;
        INSERT INTO public.doctor_chat_cleanup_claims(object_name) VALUES (candidate) ON CONFLICT DO NOTHING;
        RETURN NEXT candidate;
    END LOOP;
END;
$$;

CREATE OR REPLACE FUNCTION public.prepare_doctor_chat_post() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
    -- Ordinary messages are general, even when a prior post was a workflow decision.
    NEW.context := coalesce(NEW.context, 'general');
    IF NEW.attachment_path IS NOT NULL THEN
        PERFORM pg_advisory_xact_lock(hashtextextended('doctor-chat-file:' || NEW.attachment_path, 0));
        IF EXISTS (SELECT 1 FROM public.doctor_chat_cleanup_claims c WHERE c.object_name = NEW.attachment_path)
           OR NOT EXISTS (SELECT 1 FROM storage.objects o WHERE o.bucket_id = 'doctor-chat-files' AND o.name = NEW.attachment_path) THEN
            RAISE EXCEPTION 'Invalid attachment' USING ERRCODE = '22023';
        END IF;
    END IF;
    RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.notify_doctor_chat_post() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
    thread public.doctor_support_threads%ROWTYPE;
    case_number text;
    designer uuid;
    recipient record;
    destination text;
    title text;
BEGIN
    SELECT * INTO thread FROM public.doctor_support_threads WHERE id = NEW.thread_id;
    SELECT o.case_id INTO case_number FROM public.orders o WHERE o.id = thread.order_id;
    IF NEW.from_lab THEN
        PERFORM public._dispatch_doctor_push(thread.doctor_id, 'support_reply', NULL, case_number, thread.order_id, NEW.id);
        RETURN NEW;
    END IF;

    IF NEW.context IN ('design', 'try_in') THEN
        designer := public.doctor_chat_assignee(thread.order_id);
        UPDATE public.doctor_support_posts SET designer_missing = (designer IS NULL) WHERE id = NEW.id;
    END IF;
    destination := '/directory/doctor-chat?thread=' || thread.id;
    title := CASE NEW.context WHEN 'design' THEN 'رد الطبيب على التصميم'
        WHEN 'try_in' THEN 'رد الطبيب على البروفة' ELSE 'رسالة من طبيب' END;

    -- Resolve the eligible users in one query. A dual-role designer gets one alert.
    FOR recipient IN
        SELECT u.id, u.role FROM public.users u
        WHERE coalesce(u.is_active, true)
          AND (u.role = ANY(public.doctor_chat_coordinator_roles()) OR u.id = designer)
    LOOP
        PERFORM public.emit_workflow_notification(recipient.role, recipient.id, 'doctor_chat_message', 'doctor_chat',
            thread.id, NEW.id::text, title, coalesce('الحالة ' || case_number, 'محادثة عامة'), destination);
    END LOOP;
    RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.record_doctor_chat_decision() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
    thread_id uuid;
    message_context text;
    message_body text;
    decision_key text;
BEGIN
    IF public.get_my_role() IS DISTINCT FROM 'doctor' THEN RETURN NEW; END IF;
    IF TG_TABLE_NAME = 'doctor_design_reviews' THEN
        IF NEW.state NOT IN ('approved', 'changes') OR NEW.state IS NOT DISTINCT FROM OLD.state THEN RETURN NEW; END IF;
        message_context := 'design';
        decision_key := 'design:' || NEW.revision_id;
        message_body := CASE NEW.state WHEN 'approved' THEN 'تمت الموافقة على التصميم'
            ELSE 'طُلب تعديل التصميم' END;
    ELSE
        message_context := 'try_in';
        decision_key := 'try_in:' || NEW.id;
        message_body := CASE NEW.action WHEN 'approve' THEN 'تمت الموافقة على البروفة'
            ELSE 'طُلب تعديل البروفة' END;
    END IF;
    thread_id := public.find_or_start_doctor_support(public.get_my_entity_id(), NEW.order_id, NULL);
    UPDATE public.doctor_support_threads SET context = message_context WHERE id = thread_id;
    INSERT INTO public.doctor_support_posts(thread_id, sender_id, from_lab, body, context, source_key)
    VALUES (thread_id, public.get_my_user_id(), false,
        left(concat_ws(E'\n', message_body, nullif(btrim(NEW.note), '')), 4000), message_context, decision_key)
    ON CONFLICT (source_key) WHERE source_key IS NOT NULL DO NOTHING;
    RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.notify_design_qc_event()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
    o public.orders%ROWTYPE;
    r public.design_revisions%ROWTYPE;
    reviewed_bypass boolean;
    notification_title text;
BEGIN
    SELECT * INTO o FROM public.orders WHERE id = NEW.order_id;
    IF NOT FOUND OR coalesce(o.is_deleted, false) OR coalesce(o.is_archived, false) THEN RETURN NEW; END IF;
    SELECT * INTO r FROM public.design_revisions WHERE id = NEW.revision_id AND order_id = o.id;
    IF NOT FOUND THEN RETURN NEW; END IF;

    IF NEW.action = 'submitted' AND NEW.id = r.id AND r.requires_qc
       AND EXISTS (SELECT 1 FROM public.design_qc_control WHERE id AND enabled) THEN
        PERFORM public.emit_workflow_notification('admin', NULL, 'pending_design_qc', 'order', o.id,
            r.id::text, 'تصميم بانتظار المراجعة', 'الحالة ' || o.case_id, '/design-qc?order=' || o.id);
    ELSIF NEW.action = 'bypassed' THEN
        PERFORM public.emit_workflow_notification('admin', NULL, 'design_qc_bypassed', 'order', o.id,
            r.id::text, 'تم تجاوز فحص التصميم', 'الحالة ' || o.case_id, '/design-qc?order=' || o.id);
    ELSIF NEW.action = 'rejected' THEN
        SELECT EXISTS (SELECT 1 FROM public.design_qc_events e
            WHERE e.revision_id = r.id AND e.action = 'bypassed') INTO reviewed_bypass;
        PERFORM public.emit_workflow_notification('coordinator', NULL,
            CASE WHEN reviewed_bypass THEN 'admin_bypass_rejection' ELSE 'rejection_followup' END,
            'order', o.id, r.id::text, CASE WHEN reviewed_bypass THEN 'تم رفض تصميم بعد تجاوزه' ELSE 'رفض تصميم يحتاج متابعة' END,
            'الحالة ' || o.case_id, '/orders?notificationOrder=' || o.id);
    END IF;

    -- The native doctor decision and this QC event share the revision key.
    -- When the chat decision already emitted the alert, keep the QC event for history only.
    IF NEW.action = 'returned' AND o.designer_id IS NOT NULL AND (
        NEW.actor_role IS DISTINCT FROM 'doctor' OR NOT EXISTS (
            SELECT 1 FROM public.doctor_support_posts WHERE source_key = 'design:' || NEW.revision_id
        )
    ) THEN
        PERFORM public.emit_workflow_notification('designer', o.designer_id, 'design_returned_notes', 'order', o.id,
            r.id::text, 'مطلوب تعديل التصميم', 'الحالة ' || o.case_id || ' · راجع الملاحظات في الحالة', '/dashboard?order=' || o.id);
    ELSIF NEW.action IN ('approved', 'rejected', 'bypassed') AND r.submitted_by = o.designer_id THEN
        notification_title := CASE NEW.action WHEN 'approved' THEN 'تم اعتماد التصميم'
            WHEN 'rejected' THEN 'تم رفض التصميم' ELSE 'تم تجاوز فحص التصميم' END;
        PERFORM public.emit_workflow_notification('designer', o.designer_id, 'design_review_decision', 'order', o.id,
            r.id::text || ':' || NEW.action, notification_title, 'الحالة ' || o.case_id, '/dashboard?order=' || o.id);
    END IF;
    RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.can_upload_doctor_chat_path(text), public.doctor_chat_assignee(uuid), public.get_lab_case_chat_recipients(uuid),
    public.claim_orphan_doctor_chat_uploads() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.can_upload_doctor_chat_path(text), public.get_lab_case_chat_recipients(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.claim_orphan_doctor_chat_uploads() TO service_role;

NOTIFY pgrst, 'reload schema';
COMMIT;
