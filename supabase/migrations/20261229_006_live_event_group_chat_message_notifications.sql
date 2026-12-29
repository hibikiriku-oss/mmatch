-- Queue LINE notifications for live-event group chat messages.
-- Each active write-enabled member except the sender receives one Outbox item.
BEGIN;

SELECT pg_advisory_xact_lock(2147483000, 20261116);

DO $preflight$
BEGIN
  IF to_regclass('public.group_chat_messages') IS NULL
     OR to_regclass('public.group_chat_rooms') IS NULL
     OR to_regclass('public.group_chat_members') IS NULL
     OR to_regclass('public.live_events') IS NULL
     OR to_regclass('public.users') IS NULL
     OR to_regclass('public.line_notification_outbox') IS NULL THEN
    RAISE EXCEPTION 'Required live group chat notification dependencies are missing';
  END IF;

  IF EXISTS (
    SELECT 1 FROM pg_trigger
    WHERE tgrelid = 'public.group_chat_messages'::regclass
      AND tgname = 'trg_enqueue_live_event_group_chat_line_notification'
      AND NOT tgisinternal
  ) OR to_regprocedure('public.enqueue_live_event_group_chat_line_notification()') IS NOT NULL THEN
    RAISE EXCEPTION 'Live group chat notification trigger already exists; inspect before applying';
  END IF;
END;
$preflight$;

CREATE FUNCTION public.enqueue_live_event_group_chat_line_notification()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  v_scope_type text;
  v_event_title text;
  v_sender_name text;
  v_message_preview text;
BEGIN
  SELECT r.scope_type, e.title
  INTO v_scope_type, v_event_title
  FROM public.group_chat_rooms r
  LEFT JOIN public.live_events e ON e.id = r.live_event_id
  WHERE r.id = NEW.room_id;

  IF NOT FOUND OR v_scope_type <> 'live_event' THEN
    RETURN NEW;
  END IF;

  SELECT COALESCE(NULLIF(u.display_name, ''), '参加者')
  INTO v_sender_name
  FROM public.users u
  WHERE u.id = NEW.sender_user_id
    AND u.account_status = 'active';

  IF NOT FOUND THEN
    RETURN NEW;
  END IF;

  v_message_preview :=
    CASE
      WHEN char_length(NEW.message) > 180
        THEN left(NEW.message, 177) || '...'
      ELSE NEW.message
    END;

  INSERT INTO public.line_notification_outbox (
    event_key,
    recipient_line_user_id,
    messages
  )
  SELECT DISTINCT ON (u.id)
    'live_event_group_chat_message:' || NEW.id::text || ':' || u.id::text,
    u.line_user_id,
    jsonb_build_array(
      jsonb_build_object(
        'type', 'text',
        'text',
        'ライブ「' || COALESCE(v_event_title, 'ライブ') ||
        '」のグループチャットに新しいメッセージがあります。' ||
        E'\n送信者：' || COALESCE(v_sender_name, '参加者') ||
        E'\n内容：' || COALESCE(v_message_preview, '')
      )
    )
  FROM public.group_chat_members gm
  JOIN public.users u ON u.id = gm.user_id
  WHERE gm.room_id = NEW.room_id
    AND gm.access_mode = 'write'
    AND gm.user_id <> NEW.sender_user_id
    AND u.account_status = 'active'
    AND NULLIF(u.line_user_id, '') IS NOT NULL
    AND u.line_user_id NOT LIKE 'withdrawn:%'
  ORDER BY u.id
  ON CONFLICT (event_key) DO NOTHING;

  RETURN NEW;
END;
$function$;

ALTER FUNCTION public.enqueue_live_event_group_chat_line_notification() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.enqueue_live_event_group_chat_line_notification()
  FROM PUBLIC, anon, authenticated, service_role;

CREATE TRIGGER trg_enqueue_live_event_group_chat_line_notification
AFTER INSERT ON public.group_chat_messages
FOR EACH ROW
EXECUTE FUNCTION public.enqueue_live_event_group_chat_line_notification();

NOTIFY pgrst, 'reload schema';

COMMIT;
