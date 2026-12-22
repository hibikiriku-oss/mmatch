BEGIN;

CREATE TABLE IF NOT EXISTS public.group_chat_rooms (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  scope_type text NOT NULL CHECK (scope_type IN ('live_event', 'lesson_offer')),
  live_event_id uuid REFERENCES public.live_events(id) ON DELETE CASCADE,
  lesson_offer_id uuid REFERENCES public.lesson_offers(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT group_chat_rooms_scope_target_check CHECK (
    (scope_type = 'live_event' AND live_event_id IS NOT NULL AND lesson_offer_id IS NULL)
    OR
    (scope_type = 'lesson_offer' AND lesson_offer_id IS NOT NULL AND live_event_id IS NULL)
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS group_chat_rooms_live_event_uidx
  ON public.group_chat_rooms (live_event_id)
  WHERE live_event_id IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS group_chat_rooms_lesson_offer_uidx
  ON public.group_chat_rooms (lesson_offer_id)
  WHERE lesson_offer_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.group_chat_members (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  room_id uuid NOT NULL REFERENCES public.group_chat_rooms(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  performer_id uuid NOT NULL REFERENCES public.performers(id) ON DELETE RESTRICT,
  member_role text NOT NULL CHECK (member_role IN ('host', 'participant', 'teacher', 'student')),
  access_mode text NOT NULL DEFAULT 'write' CHECK (access_mode IN ('write', 'read_only', 'revoked')),
  joined_at timestamptz NOT NULL DEFAULT now(),
  last_read_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (room_id, user_id)
);

CREATE INDEX IF NOT EXISTS group_chat_members_user_room_idx
  ON public.group_chat_members (user_id, room_id);

CREATE TABLE IF NOT EXISTS public.group_chat_messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  room_id uuid NOT NULL REFERENCES public.group_chat_rooms(id) ON DELETE CASCADE,
  sender_user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  message text NOT NULL CHECK (char_length(message) BETWEEN 1 AND 1000),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS group_chat_messages_room_created_idx
  ON public.group_chat_messages (room_id, created_at DESC, id DESC);

ALTER TABLE public.group_chat_rooms ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.group_chat_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.group_chat_messages ENABLE ROW LEVEL SECURITY;

REVOKE ALL PRIVILEGES ON public.group_chat_rooms FROM anon, authenticated;
REVOKE ALL PRIVILEGES ON public.group_chat_members FROM anon, authenticated;
REVOKE ALL PRIVILEGES ON public.group_chat_messages FROM anon, authenticated;

CREATE OR REPLACE FUNCTION public.snapshot_cancelled_live_event_chat_members()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $function$
DECLARE
  v_event_id uuid;
  v_room_id uuid;
  v_event_status text;
  v_host_performer_id uuid;
  v_host_user_id uuid;
BEGIN
  -- Statement-level transition tables let us distinguish every participant
  -- confirmed at the instant the event-wide cancellation runs from people
  -- who had individually cancelled earlier.
  FOR v_event_id IN
    SELECT DISTINCT n.live_event_id
    FROM new_rows n
    JOIN old_rows o ON o.id = n.id
    WHERE o.status = 'confirmed'
      AND n.status = 'cancelled'
  LOOP
    SELECT e.status, e.host_performer_id
      INTO v_event_status, v_host_performer_id
    FROM public.live_events e
    WHERE e.id = v_event_id;

    IF v_event_status IS DISTINCT FROM 'cancelled' THEN
      CONTINUE;
    END IF;

    INSERT INTO public.group_chat_rooms (scope_type, live_event_id)
    VALUES ('live_event', v_event_id)
    ON CONFLICT (live_event_id) WHERE live_event_id IS NOT NULL DO NOTHING;

    SELECT r.id INTO v_room_id
    FROM public.group_chat_rooms r
    WHERE r.live_event_id = v_event_id;

    IF v_room_id IS NULL THEN
      RAISE EXCEPTION 'Unable to create live event group chat room';
    END IF;

    -- Revoke any prior chat membership held by someone who had cancelled
    -- individually before the event-wide cancellation.
    UPDATE public.group_chat_members
    SET access_mode = 'revoked', updated_at = now()
    WHERE room_id = v_room_id;

    SELECT p.user_id INTO v_host_user_id
    FROM public.performers p
    WHERE p.id = v_host_performer_id;

    IF v_host_user_id IS NOT NULL THEN
      INSERT INTO public.group_chat_members
        (room_id, user_id, performer_id, member_role, access_mode)
      VALUES
        (v_room_id, v_host_user_id, v_host_performer_id, 'host', 'read_only')
      ON CONFLICT (room_id, user_id) DO UPDATE
        SET member_role = 'host', access_mode = 'read_only', updated_at = now();
    END IF;

    INSERT INTO public.group_chat_members
      (room_id, user_id, performer_id, member_role, access_mode)
    SELECT
      v_room_id, p.user_id, p.id, 'participant', 'read_only'
    FROM new_rows n
    JOIN old_rows o ON o.id = n.id
    JOIN public.performers p ON p.id = n.performer_id
    WHERE n.live_event_id = v_event_id
      AND o.status = 'confirmed'
      AND n.status = 'cancelled'
    ON CONFLICT (room_id, user_id) DO UPDATE
      SET member_role = 'participant', access_mode = 'read_only', updated_at = now();
  END LOOP;

  RETURN NULL;
END;
$function$;

DROP TRIGGER IF EXISTS trg_snapshot_cancelled_live_event_chat_members
  ON public.live_event_participants;

CREATE TRIGGER trg_snapshot_cancelled_live_event_chat_members
AFTER UPDATE ON public.live_event_participants
REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows
FOR EACH STATEMENT
EXECUTE FUNCTION public.snapshot_cancelled_live_event_chat_members();

-- Recheck eligibility inside the message INSERT transaction. This closes the
-- race where an event cancellation or lesson completion occurs after the API's
-- initial authorization query but before the message is written.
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

  SELECT * INTO v_room
  FROM public.group_chat_rooms
  WHERE id = NEW.room_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'group_chat_room_not_found';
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
        SELECT 1 FROM public.lesson_offers lo
        JOIN public.lesson_applications la ON la.lesson_offer_id = lo.id
        WHERE lo.id = v_room.lesson_offer_id
          AND lo.performer_id = v_member.performer_id
          AND la.status = 'matched'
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

DROP TRIGGER IF EXISTS trg_guard_group_chat_message_insert
  ON public.group_chat_messages;

CREATE TRIGGER trg_guard_group_chat_message_insert
BEFORE INSERT ON public.group_chat_messages
FOR EACH ROW
EXECUTE FUNCTION public.guard_group_chat_message_insert();

-- Trigger functions are internal implementation details, not public RPCs.
REVOKE ALL ON FUNCTION public.snapshot_cancelled_live_event_chat_members() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.guard_group_chat_message_insert() FROM PUBLIC, anon, authenticated;

COMMIT;
