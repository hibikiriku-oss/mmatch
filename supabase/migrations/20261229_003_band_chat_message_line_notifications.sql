-- Queue LINE notifications for active members of a band when a group-chat
-- message is inserted. The sender is excluded and each recipient is enqueued
-- once per message in the same transaction as the message insert.
BEGIN;

SELECT pg_advisory_xact_lock(2147483000, 20261116);

DO $preflight$
BEGIN
  IF to_regclass('public.band_messages') IS NULL
     OR to_regclass('public.band_members') IS NULL
     OR to_regclass('public.bands') IS NULL
     OR to_regclass('public.performers') IS NULL
     OR to_regclass('public.users') IS NULL
     OR to_regclass('public.line_notification_outbox') IS NULL
     OR to_regprocedure('public.acquire_global_mutation_gate_trigger()') IS NULL THEN
    RAISE EXCEPTION 'Required band chat notification dependencies are missing';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger
    WHERE tgrelid='public.band_messages'::regclass
      AND tgname='trg_global_mutation_gate'
      AND NOT tgisinternal AND tgenabled IN ('O','A')
      AND tgfoid=to_regprocedure('public.acquire_global_mutation_gate_trigger()')
  ) OR NOT EXISTS (
    SELECT 1 FROM pg_trigger
    WHERE tgrelid='public.line_notification_outbox'::regclass
      AND tgname='trg_global_mutation_gate'
      AND NOT tgisinternal AND tgenabled IN ('O','A')
      AND tgfoid=to_regprocedure('public.acquire_global_mutation_gate_trigger()')
  ) THEN
    RAISE EXCEPTION 'Global mutation gate triggers are required on band_messages and Outbox';
  END IF;

  IF EXISTS (
    SELECT 1 FROM pg_trigger
    WHERE tgrelid='public.band_messages'::regclass
      AND tgname='trg_enqueue_band_chat_message_line_notification'
      AND NOT tgisinternal
  ) OR to_regprocedure('public.enqueue_band_chat_message_line_notification()') IS NOT NULL THEN
    RAISE EXCEPTION 'Band chat message notification trigger already exists; inspect before applying';
  END IF;
END;
$preflight$;

CREATE FUNCTION public.enqueue_band_chat_message_line_notification()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  v_band_name text;
  v_sender_user_id uuid;
  v_sender_name text;
  v_message_preview text;
BEGIN
  SELECT b.name
  INTO v_band_name
  FROM public.bands b
  WHERE b.id = NEW.band_id
    AND b.status = 'active';

  IF NOT FOUND THEN
    RETURN NEW;
  END IF;

  SELECT p.user_id,
         COALESCE(NULLIF(p.name, ''), NULLIF(u.display_name, ''), 'メンバー')
  INTO v_sender_user_id, v_sender_name
  FROM public.performers p
  JOIN public.users u ON u.id = p.user_id
  WHERE p.id = NEW.sender_performer_id
    AND u.account_status = 'active';

  IF v_sender_user_id IS NULL THEN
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
    'band_chat_message:' || NEW.id::text || ':' || u.id::text,
    u.line_user_id,
    jsonb_build_array(
      jsonb_build_object(
        'type', 'text',
        'text',
        'バンド「' || COALESCE(v_band_name, 'バンド') ||
        '」のグループチャットに新しいメッセージがあります。' ||
        E'\n送信者：' || COALESCE(v_sender_name, 'メンバー') ||
        E'\n内容：' || COALESCE(v_message_preview, '')
      )
    )
  FROM public.band_members bm
  JOIN public.performers p ON p.id = bm.performer_id
  JOIN public.users u ON u.id = p.user_id
  WHERE bm.band_id = NEW.band_id
    AND bm.status = 'active'
    AND u.id <> v_sender_user_id
    AND u.account_status = 'active'
    AND NULLIF(u.line_user_id, '') IS NOT NULL
    AND u.line_user_id NOT LIKE 'withdrawn:%'
  ORDER BY u.id, bm.performer_id
  ON CONFLICT (event_key) DO NOTHING;

  RETURN NEW;
END;
$function$;

ALTER FUNCTION public.enqueue_band_chat_message_line_notification() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.enqueue_band_chat_message_line_notification()
  FROM PUBLIC, anon, authenticated, service_role;

CREATE TRIGGER trg_enqueue_band_chat_message_line_notification
AFTER INSERT ON public.band_messages
FOR EACH ROW
EXECUTE FUNCTION public.enqueue_band_chat_message_line_notification();

COMMIT;
