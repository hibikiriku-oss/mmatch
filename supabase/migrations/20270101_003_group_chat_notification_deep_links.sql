-- Add direct LINE Mini App deep links to live-event and lesson group chat notifications.
-- The existing outbox Flex upgrader preserves Flex messages, so these URLs remain intact.
BEGIN;

SELECT pg_advisory_xact_lock(2147483000, 20261116);

DO $preflight$
BEGIN
  IF to_regclass('public.group_chat_messages') IS NULL
     OR to_regclass('public.group_chat_rooms') IS NULL
     OR to_regclass('public.group_chat_members') IS NULL
     OR to_regclass('public.live_events') IS NULL
     OR to_regclass('public.lesson_offers') IS NULL
     OR to_regclass('public.users') IS NULL
     OR to_regclass('public.line_notification_outbox') IS NULL
     OR to_regclass('public.line_mini_app_settings') IS NULL THEN
    RAISE EXCEPTION 'Required group chat notification dependencies are missing';
  END IF;

  IF to_regprocedure('public.enqueue_live_event_group_chat_line_notification()') IS NULL
     OR NOT EXISTS (
       SELECT 1 FROM pg_trigger
       WHERE tgrelid = 'public.group_chat_messages'::regclass
         AND tgname = 'trg_enqueue_live_event_group_chat_line_notification'
         AND NOT tgisinternal AND tgenabled IN ('O','A')
     ) THEN
    RAISE EXCEPTION 'Expected group chat notification trigger is missing or disabled';
  END IF;
END;
$preflight$;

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
  v_liff_id text;
  v_url text;
  v_alt_text text;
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

  v_scope_label := CASE
    WHEN v_scope_type = 'live_event' THEN 'ライブ・イベント'
    ELSE 'レッスン'
  END;

  SELECT s.liff_id
  INTO v_liff_id
  FROM public.line_mini_app_settings s
  WHERE s.id = 1;

  IF v_liff_id IS NOT NULL
     AND v_liff_id ~ '^[0-9]+-[A-Za-z0-9_-]+$' THEN
    v_url := 'https://miniapp.line.me/' || v_liff_id ||
      CASE
        WHEN v_scope_type = 'live_event'
          THEN '/performer/live-events/' || (
            SELECT r.live_event_id::text
            FROM public.group_chat_rooms r
            WHERE r.id = NEW.room_id
          ) || '/chat'
        ELSE '/performer/lesson/' || (
            SELECT r.lesson_offer_id::text
            FROM public.group_chat_rooms r
            WHERE r.id = NEW.room_id
          ) || '/chat'
      END;
  ELSE
    v_url := NULL;
  END IF;

  v_alt_text := v_scope_label || '「' || COALESCE(v_item_title, v_scope_label) ||
    '」のグループチャットに新しいメッセージがあります。';

  INSERT INTO public.line_notification_outbox (
    event_key, recipient_line_user_id, messages
  )
  SELECT DISTINCT ON (u.id)
    v_scope_type || '_group_chat_message:' || NEW.id::text || ':' || u.id::text,
    u.line_user_id,
    CASE
      WHEN v_url IS NULL THEN
        jsonb_build_array(jsonb_build_object(
          'type', 'text',
          'text', v_alt_text ||
            E'\n送信者：' || COALESCE(v_sender_name, '参加者') ||
            E'\n内容：' || COALESCE(v_message_preview, '')
        ))
      ELSE
        jsonb_build_array(jsonb_build_object(
          'type', 'flex',
          'altText', left(v_alt_text, 4000),
          'contents', jsonb_build_object(
            'type', 'bubble',
            'size', 'kilo',
            'header', jsonb_build_object(
              'type', 'box',
              'layout', 'vertical',
              'backgroundColor', '#2563EB',
              'paddingAll', '16px',
              'contents', jsonb_build_array(jsonb_build_object(
                'type', 'text',
                'text', 'グループチャットに新着メッセージ',
                'color', '#FFFFFF',
                'weight', 'bold',
                'size', 'md',
                'wrap', true
              ))
            ),
            'body', jsonb_build_object(
              'type', 'box',
              'layout', 'vertical',
              'spacing', 'md',
              'paddingAll', '16px',
              'contents', jsonb_build_array(
                jsonb_build_object(
                  'type', 'text',
                  'text', v_scope_label || '「' || COALESCE(v_item_title, v_scope_label) || '」',
                  'size', 'md',
                  'weight', 'bold',
                  'wrap', true
                ),
                jsonb_build_object(
                  'type', 'text',
                  'text', '送信者：' || COALESCE(v_sender_name, '参加者'),
                  'size', 'sm',
                  'color', '#666666',
                  'wrap', true
                ),
                jsonb_build_object(
                  'type', 'text',
                  'text', COALESCE(v_message_preview, ''),
                  'size', 'sm',
                  'wrap', true,
                  'color', '#29243A'
                )
              )
            ),
            'footer', jsonb_build_object(
              'type', 'box',
              'layout', 'vertical',
              'paddingAll', '12px',
              'contents', jsonb_build_array(jsonb_build_object(
                'type', 'button',
                'style', 'primary',
                'color', '#2563EB',
                'height', 'md',
                'action', jsonb_build_object(
                  'type', 'uri',
                  'label', 'グループチャットを開く',
                  'uri', v_url
                )
              ))
            )
          )
        ))
    END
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

ALTER FUNCTION public.enqueue_live_event_group_chat_line_notification() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.enqueue_live_event_group_chat_line_notification()
  FROM PUBLIC, anon, authenticated, service_role;

NOTIFY pgrst, 'reload schema';
COMMIT;
