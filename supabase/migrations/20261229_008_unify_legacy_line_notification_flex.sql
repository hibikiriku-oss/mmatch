-- Upgrade legacy text-only LINE notifications to a consistent Flex card with a Mini App button.
-- Existing Flex messages are preserved. The Mini App ID is read from the environment-specific
-- database setting so Preview and Production never share a hard-coded LIFF destination.
BEGIN;

CREATE OR REPLACE FUNCTION public.upgrade_legacy_line_notification_to_flex()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  v_liff_id text;
  v_url text;
  v_message jsonb;
  v_messages jsonb := '[]'::jsonb;
  v_text text;
  v_alt_text text;
BEGIN
  SELECT s.liff_id
    INTO v_liff_id
  FROM public.line_mini_app_settings s
  WHERE s.id = 1;

  -- Do not emit a wrong-environment or malformed link if configuration is absent.
  IF v_liff_id IS NULL OR v_liff_id !~ '^[0-9]+-[A-Za-z0-9_-]+$' THEN
    RETURN NEW;
  END IF;

  v_url := 'https://miniapp.line.me/' || v_liff_id;

  FOR v_message IN
    SELECT value FROM jsonb_array_elements(NEW.messages)
  LOOP
    IF v_message->>'type' = 'text' THEN
      v_text := COALESCE(v_message->>'text', '');
      v_alt_text := left(v_text, 4000);

      v_messages := v_messages || jsonb_build_array(jsonb_build_object(
        'type', 'flex',
        'altText', CASE WHEN v_alt_text = '' THEN 'MMatchからのお知らせ' ELSE v_alt_text END,
        'contents', jsonb_build_object(
          'type', 'bubble',
          'size', 'mega',
          'header', jsonb_build_object(
            'type', 'box',
            'layout', 'vertical',
            'backgroundColor', '#51416F',
            'paddingAll', '14px',
            'contents', jsonb_build_array(jsonb_build_object(
              'type', 'text',
              'text', 'MMatch お知らせ',
              'color', '#FFFFFF',
              'weight', 'bold',
              'size', 'sm'
            ))
          ),
          'body', jsonb_build_object(
            'type', 'box',
            'layout', 'vertical',
            'paddingAll', '16px',
            'contents', jsonb_build_array(jsonb_build_object(
              'type', 'text',
              'text', left(v_text, 2000),
              'size', 'sm',
              'wrap', true,
              'color', '#29243A'
            ))
          ),
          'footer', jsonb_build_object(
            'type', 'box',
            'layout', 'vertical',
            'paddingAll', '12px',
            'contents', jsonb_build_array(jsonb_build_object(
              'type', 'button',
              'style', 'primary',
              'color', '#51416F',
              'height', 'md',
              'action', jsonb_build_object(
                'type', 'uri',
                'label', 'MMatchを開く',
                'uri', v_url
              )
            ))
          )
        )
      ));
    ELSE
      v_messages := v_messages || jsonb_build_array(v_message);
    END IF;
  END LOOP;

  NEW.messages := v_messages;
  RETURN NEW;
END;
$function$;

ALTER FUNCTION public.upgrade_legacy_line_notification_to_flex() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.upgrade_legacy_line_notification_to_flex() FROM PUBLIC, anon, authenticated, service_role;

DROP TRIGGER IF EXISTS trg_upgrade_legacy_line_notification_to_flex
  ON public.line_notification_outbox;

CREATE TRIGGER trg_upgrade_legacy_line_notification_to_flex
BEFORE INSERT ON public.line_notification_outbox
FOR EACH ROW
EXECUTE FUNCTION public.upgrade_legacy_line_notification_to_flex();

COMMIT;
