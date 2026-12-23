BEGIN;

-- Lesson completion state is separate from lesson application matching status.
ALTER TABLE public.lesson_applications
  ADD COLUMN IF NOT EXISTS teacher_completion_reported_at timestamptz,
  ADD COLUMN IF NOT EXISTS student_completion_reported_at timestamptz,
  ADD COLUMN IF NOT EXISTS completed_at timestamptz,
  ADD COLUMN IF NOT EXISTS completion_disputed_at timestamptz,
  ADD COLUMN IF NOT EXISTS completion_disputed_by uuid REFERENCES public.users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS completion_dispute_reason text;

CREATE INDEX IF NOT EXISTS lesson_applications_offer_completion_idx
  ON public.lesson_applications (lesson_offer_id, status, completed_at);

-- Lock lesson applications before group-chat membership rows. Completion,
-- dispute, and chat-post transactions must follow this same aggregate order.
CREATE OR REPLACE FUNCTION public.guard_group_chat_message_insert()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $function$
DECLARE
  v_member public.group_chat_members%ROWTYPE;
  v_room public.group_chat_rooms%ROWTYPE;
  v_account_status text;
  v_event_status text;
  v_host_performer_id uuid;
BEGIN
  SELECT * INTO v_room
  FROM public.group_chat_rooms
  WHERE id = NEW.room_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'group_chat_room_not_found';
  END IF;

  IF v_room.scope_type = 'lesson_offer' THEN
    -- Serialize lesson chat posting with completion/dispute transitions, then
    -- lock all matched applications in deterministic order before the member.
    PERFORM pg_advisory_xact_lock(2147483000, 20261116);

    PERFORM 1
    FROM public.lesson_applications la
    WHERE la.lesson_offer_id = v_room.lesson_offer_id
      AND la.status = 'matched'
    ORDER BY la.id
    FOR UPDATE;
  END IF;

  SELECT * INTO v_member
  FROM public.group_chat_members
  WHERE room_id = NEW.room_id AND user_id = NEW.sender_user_id
  FOR UPDATE;

  IF NOT FOUND OR v_member.access_mode <> 'write' THEN
    RAISE EXCEPTION 'group_chat_post_forbidden';
  END IF;

  SELECT u.account_status INTO v_account_status
  FROM public.users u WHERE u.id = NEW.sender_user_id;

  IF v_account_status IS DISTINCT FROM 'active' THEN
    RAISE EXCEPTION 'group_chat_user_inactive';
  END IF;

  IF v_room.scope_type = 'live_event' THEN
    SELECT e.status, e.host_performer_id
      INTO v_event_status, v_host_performer_id
    FROM public.live_events e
    WHERE e.id = v_room.live_event_id;

    IF v_event_status NOT IN ('open', 'closed') THEN
      RAISE EXCEPTION 'group_chat_post_forbidden';
    END IF;

    IF v_member.member_role = 'host' THEN
      IF v_member.performer_id IS DISTINCT FROM v_host_performer_id THEN
        RAISE EXCEPTION 'group_chat_post_forbidden';
      END IF;
    ELSE
      IF NOT EXISTS (
        SELECT 1 FROM public.live_event_participants p
        WHERE p.live_event_id = v_room.live_event_id
          AND p.performer_id = v_member.performer_id
          AND p.status = 'confirmed'
      ) THEN
        RAISE EXCEPTION 'group_chat_post_forbidden';
      END IF;
    END IF;
  ELSIF v_room.scope_type = 'lesson_offer' THEN
    IF v_member.member_role = 'teacher' THEN
      IF NOT EXISTS (
        SELECT 1
        FROM public.lesson_offers lo
        JOIN public.lesson_applications la ON la.lesson_offer_id = lo.id
        WHERE lo.id = v_room.lesson_offer_id
          AND lo.performer_id = v_member.performer_id
          AND la.status = 'matched'
          AND (la.completed_at IS NULL OR la.completion_disputed_at IS NOT NULL)
      ) THEN
        RAISE EXCEPTION 'group_chat_post_forbidden';
      END IF;
    ELSE
      IF NOT EXISTS (
        SELECT 1
        FROM public.lesson_applications la
        WHERE la.lesson_offer_id = v_room.lesson_offer_id
          AND la.applicant_performer_id = v_member.performer_id
          AND la.status = 'matched'
          AND (la.completed_at IS NULL OR la.completion_disputed_at IS NOT NULL)
      ) THEN
        RAISE EXCEPTION 'group_chat_post_forbidden';
      END IF;
    END IF;
  ELSE
    RAISE EXCEPTION 'group_chat_scope_invalid';
  END IF;

  RETURN NEW;
END;
$function$;

REVOKE ALL ON FUNCTION public.guard_group_chat_message_insert() FROM PUBLIC, anon, authenticated;

COMMIT;
