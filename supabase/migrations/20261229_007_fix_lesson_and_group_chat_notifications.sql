-- Correct lesson application notification predicates and cover both group chat scopes.
BEGIN;

SELECT pg_advisory_xact_lock(2147483000, 20261116);

DO $preflight$
BEGIN
  IF to_regclass('public.lesson_applications') IS NULL
     OR to_regclass('public.lesson_offers') IS NULL
     OR to_regclass('public.performers') IS NULL
     OR to_regclass('public.users') IS NULL
     OR to_regclass('public.group_chat_messages') IS NULL
     OR to_regclass('public.group_chat_rooms') IS NULL
     OR to_regclass('public.group_chat_members') IS NULL
     OR to_regclass('public.live_events') IS NULL
     OR to_regclass('public.line_notification_outbox') IS NULL THEN
    RAISE EXCEPTION 'Required notification tables are missing';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger
    WHERE tgrelid='public.lesson_applications'::regclass
      AND tgname='trg_enqueue_lesson_application_line_notification'
      AND NOT tgisinternal AND tgenabled IN ('O','A')
  ) THEN
    RAISE EXCEPTION 'Lesson application notification trigger is missing';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger
    WHERE tgrelid='public.group_chat_messages'::regclass
      AND tgname='trg_enqueue_live_event_group_chat_line_notification'
      AND NOT tgisinternal AND tgenabled IN ('O','A')
  ) THEN
    RAISE EXCEPTION 'Group chat notification trigger is missing';
  END IF;
END;
$preflight$;

CREATE OR REPLACE FUNCTION public.enqueue_lesson_application_line_notification()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  v_offer public.lesson_offers%ROWTYPE;
  v_owner_line_user_id text;
  v_applicant_name text;
  v_text text;
BEGIN
  -- apply_to_lesson_offer creates the application directly as 'matched';
  -- notify for the actual INSERT, regardless of its initial status.
  SELECT * INTO v_offer
  FROM public.lesson_offers
  WHERE id = NEW.lesson_offer_id;
  IF NOT FOUND THEN RETURN NEW; END IF;

  SELECT u.line_user_id
  INTO v_owner_line_user_id
  FROM public.performers p
  JOIN public.users u ON u.id = p.user_id
  WHERE p.id = v_offer.performer_id
    AND u.account_status = 'active'
    AND NULLIF(u.line_user_id, '') IS NOT NULL
    AND u.line_user_id NOT LIKE 'withdrawn:%';

  IF v_owner_line_user_id IS NULL THEN
    RETURN NEW;
  END IF;

  SELECT COALESCE(NULLIF(p.name, ''), NULLIF(u.display_name, ''), '演奏者')
  INTO v_applicant_name
  FROM public.performers p
  JOIN public.users u ON u.id = p.user_id
  WHERE p.id = NEW.applicant_performer_id
    AND u.account_status = 'active';

  v_text :=
    'レッスンに新しい応募がありました。募集：'
    || COALESCE(v_offer.title, '未設定')
    || '／応募者：'
    || COALESCE(v_applicant_name, '演奏者')
    || E'\nLINEミニアプリのレッスン募集詳細からご確認ください。';

  INSERT INTO public.line_notification_outbox (
    event_key, recipient_line_user_id, messages
  ) VALUES (
    'lesson_application:' || NEW.id::text || ':owner',
    v_owner_line_user_id,
    jsonb_build_array(jsonb_build_object('type', 'text', 'text', v_text))
  )
  ON CONFLICT (event_key) DO NOTHING;

  RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION public.enqueue_live_event_group_chat_line_notification()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  v_scope_type text;
  v_item_title text;
  v_sender_name text;
  v_message_preview text;
  v_scope_label text;
BEGIN
  SELECT r.scope_type,
         CASE
           WHEN r.scope_type = 'live_event' THEN le.title
           WHEN r.scope_type = 'lesson_offer' THEN lo.title
           ELSE NULL
         END
  INTO v_scope_type, v_item_title
  FROM public.group_chat_rooms r
  LEFT JOIN public.live_events le ON le.id = r.live_event_id
  LEFT JOIN public.lesson_offers lo ON lo.id = r.lesson_offer_id
  WHERE r.id = NEW.room_id;

  IF NOT FOUND OR v_scope_type NOT IN ('live_event', 'lesson_offer') THEN
    RETURN NEW;
  END IF;

  SELECT COALESCE(NULLIF(u.display_name, ''), '参加者')
  INTO v_sender_name
  FROM public.users u
  WHERE u.id = NEW.sender_user_id
    AND u.account_status = 'active';

  IF NOT FOUND THEN RETURN NEW; END IF;

  v_message_preview :=
    CASE WHEN char_length(NEW.message) > 180
      THEN left(NEW.message, 177) || '...'
      ELSE NEW.message
    END;
  v_scope_label := CASE WHEN v_scope_type = 'live_event' THEN 'ライブ' ELSE 'レッスン' END;

  INSERT INTO public.line_notification_outbox (
    event_key, recipient_line_user_id, messages
  )
  SELECT DISTINCT ON (u.id)
    v_scope_type || '_group_chat_message:' || NEW.id::text || ':' || u.id::text,
    u.line_user_id,
    jsonb_build_array(jsonb_build_object(
      'type', 'text',
      'text',
      v_scope_label || '「' || COALESCE(v_item_title, v_scope_label) ||
      '」のグループチャットに新しいメッセージがあります。' ||
      E'\n送信者：' || COALESCE(v_sender_name, '参加者') ||
      E'\n内容：' || COALESCE(v_message_preview, '')
    ))
  FROM public.group_chat_members gm
  JOIN public.users u ON u.id = gm.user_id
  WHERE gm.room_id = NEW.room_id
    AND gm.access_mode IN ('write', 'read_only')
    AND gm.user_id <> NEW.sender_user_id
    AND u.account_status = 'active'
    AND NULLIF(u.line_user_id, '') IS NOT NULL
    AND u.line_user_id NOT LIKE 'withdrawn:%'
  ORDER BY u.id
  ON CONFLICT (event_key) DO NOTHING;

  RETURN NEW;
END;
$function$;

ALTER FUNCTION public.enqueue_lesson_application_line_notification() OWNER TO postgres;
ALTER FUNCTION public.enqueue_live_event_group_chat_line_notification() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.enqueue_lesson_application_line_notification()
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.enqueue_live_event_group_chat_line_notification()
  FROM PUBLIC, anon, authenticated, service_role;

NOTIFY pgrst, 'reload schema';
COMMIT;
