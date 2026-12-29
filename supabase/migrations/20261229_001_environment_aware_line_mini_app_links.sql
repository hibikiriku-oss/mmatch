-- Environment-aware LINE MINI App permanent links for application notifications.
-- Apply to Preview first. Set line_mini_app_settings.liff_id per environment
-- after applying this migration; never copy a Preview LIFF ID into Production.
BEGIN;

SELECT pg_advisory_xact_lock(2147483000, 20261116);

DO $preflight$
BEGIN
  IF to_regclass('public.application_attempts') IS NULL
     OR to_regclass('public.applications') IS NULL
     OR to_regclass('public.performance_requests') IS NULL
     OR to_regclass('public.line_notification_outbox') IS NULL
     OR to_regprocedure('public.acquire_global_mutation_gate_trigger()') IS NULL
     OR to_regprocedure('public.enqueue_application_attempt_line_notifications()') IS NULL THEN
    RAISE EXCEPTION 'Required application notification objects are missing';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger
    WHERE tgrelid='public.application_attempts'::regclass
      AND tgname='trg_enqueue_application_attempt_line_notifications'
      AND NOT tgisinternal AND tgenabled IN ('O','A')
      AND tgfoid=to_regprocedure('public.enqueue_application_attempt_line_notifications()')
  ) THEN
    RAISE EXCEPTION 'Expected application-attempt notification trigger is missing or disabled';
  END IF;
  IF to_regclass('public.line_mini_app_settings') IS NOT NULL THEN
    RAISE EXCEPTION 'line_mini_app_settings already exists; inspect before applying';
  END IF;
END;
$preflight$;

CREATE TABLE public.line_mini_app_settings (
  id smallint PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  liff_id text NULL
    CHECK (liff_id IS NULL OR liff_id ~ '^[0-9]+-[A-Za-z0-9_-]+$'),
  updated_at timestamptz NOT NULL DEFAULT now()
);

INSERT INTO public.line_mini_app_settings (id, liff_id)
VALUES (1, NULL);

ALTER TABLE public.line_mini_app_settings ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.line_mini_app_settings FROM PUBLIC, anon, authenticated, service_role;

CREATE TRIGGER trg_global_mutation_gate
BEFORE INSERT OR UPDATE OR DELETE OR TRUNCATE ON public.line_mini_app_settings
FOR EACH STATEMENT
EXECUTE FUNCTION public.acquire_global_mutation_gate_trigger();

CREATE OR REPLACE FUNCTION public.enqueue_application_attempt_line_notifications()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  v_application public.applications%ROWTYPE;
  v_request public.performance_requests%ROWTYPE;
  v_facility_name text;
  v_performer_name text;
  v_recipient_line_user_id text;
  v_event_key text;
  v_title text;
  v_subtitle text;
  v_button_label text;
  v_url text;
  v_alt_text text;
  v_liff_id text;
  v_messages jsonb;
BEGIN
  IF NEW.status <> 'pending'
     OR NEW.source NOT IN ('performer_apply', 'band_apply', 'facility_invite') THEN
    RETURN NEW;
  END IF;

  SELECT * INTO v_application
  FROM public.applications
  WHERE id = NEW.application_id;
  IF NOT FOUND OR v_application.status <> 'pending' THEN
    RETURN NEW;
  END IF;

  SELECT * INTO v_request
  FROM public.performance_requests
  WHERE id = NEW.request_id;
  IF NOT FOUND THEN
    RETURN NEW;
  END IF;

  SELECT liff_id INTO v_liff_id
  FROM public.line_mini_app_settings
  WHERE id = 1;

  SELECT COALESCE(NULLIF(f.name, ''), NULLIF(fu.display_name, ''), '施設')
  INTO v_facility_name
  FROM public.facilities f
  JOIN public.users fu ON fu.id = f.user_id
  WHERE f.id = v_request.facility_id;

  IF NEW.source = 'band_apply' THEN
    SELECT COALESCE(NULLIF(b.name, ''), 'バンド')
    INTO v_performer_name
    FROM public.bands b
    WHERE b.id = NEW.band_id;
  ELSE
    SELECT COALESCE(NULLIF(p.name, ''), NULLIF(pu.display_name, ''), '演奏者')
    INTO v_performer_name
    FROM public.performers p
    JOIN public.users pu ON pu.id = p.user_id
    WHERE p.id = NEW.performer_id;
  END IF;

  IF NEW.source = 'facility_invite' THEN
    SELECT u.line_user_id
    INTO v_recipient_line_user_id
    FROM public.performers p
    JOIN public.users u ON u.id = p.user_id
    WHERE p.id = NEW.performer_id
      AND u.account_status = 'active';

    v_event_key := 'application_attempt:' || NEW.id::text || ':performer';
    v_title := '施設からオファーが届きました';
    v_subtitle := '施設：' || COALESCE(v_facility_name, '施設');
    v_button_label := 'オファーを確認する';
    v_url := CASE
      WHEN v_liff_id IS NOT NULL
        THEN 'https://miniapp.line.me/' || v_liff_id ||
          '/performer/invitations/' || v_application.id::text
      ELSE NULL
    END;
    v_alt_text := '施設から演奏オファーが届きました';
  ELSE
    SELECT u.line_user_id
    INTO v_recipient_line_user_id
    FROM public.facilities f
    JOIN public.users u ON u.id = f.user_id
    WHERE f.id = v_request.facility_id
      AND u.account_status = 'active';

    v_event_key := 'application_attempt:' || NEW.id::text || ':facility';
    v_title := '新しい応募がありました';
    v_subtitle := '応募者：' || COALESCE(v_performer_name, '演奏者');
    v_button_label := '応募内容を確認する';
    v_url := CASE
      WHEN v_liff_id IS NOT NULL
        THEN 'https://miniapp.line.me/' || v_liff_id ||
          '/facility/requests/' || NEW.request_id::text || '/applications'
      ELSE NULL
    END;
    v_alt_text := '案件に新しい応募がありました';
  END IF;

  IF NULLIF(v_recipient_line_user_id, '') IS NOT NULL THEN
    IF v_url IS NULL THEN
      v_messages := jsonb_build_array(
        jsonb_build_object(
          'type', 'text',
          'text', CASE
            WHEN NEW.source = 'facility_invite'
              THEN '施設からオファーが届きました。MMatchを開き「受信したオファー」からご確認ください。'
            ELSE '新しい応募がありました。MMatchを開き、該当案件の応募一覧からご確認ください。'
          END
        )
      );
    ELSE
      v_messages := jsonb_build_array(
        jsonb_build_object(
          'type', 'flex',
          'altText', v_alt_text,
          'contents', jsonb_build_object(
            'type', 'bubble',
            'size', 'kilo',
            'header', jsonb_build_object(
              'type', 'box',
              'layout', 'vertical',
              'backgroundColor', '#2563EB',
              'paddingAll', '16px',
              'contents', jsonb_build_array(
                jsonb_build_object(
                  'type', 'text',
                  'text', v_title,
                  'color', '#FFFFFF',
                  'weight', 'bold',
                  'size', 'lg',
                  'wrap', true
                )
              )
            ),
            'body', jsonb_build_object(
              'type', 'box',
              'layout', 'vertical',
              'spacing', 'md',
              'paddingAll', '16px',
              'contents', jsonb_build_array(
                jsonb_build_object(
                  'type', 'text',
                  'text', v_subtitle,
                  'size', 'sm',
                  'color', '#666666',
                  'wrap', true
                ),
                jsonb_build_object(
                  'type', 'text',
                  'text', '案件：' || COALESCE(v_request.title, '案件'),
                  'size', 'md',
                  'weight', 'bold',
                  'wrap', true
                ),
                jsonb_build_object(
                  'type', 'text',
                  'text', 'LINEミニアプリから内容を確認できます。',
                  'size', 'sm',
                  'color', '#666666',
                  'wrap', true
                )
              )
            ),
            'footer', jsonb_build_object(
              'type', 'box',
              'layout', 'vertical',
              'spacing', 'sm',
              'paddingAll', '16px',
              'contents', jsonb_build_array(
                jsonb_build_object(
                  'type', 'button',
                  'style', 'primary',
                  'color', '#2563EB',
                  'action', jsonb_build_object(
                    'type', 'uri',
                    'label', v_button_label,
                    'uri', v_url
                  )
                )
              )
            )
          )
        )
      );
    END IF;

    INSERT INTO public.line_notification_outbox (
      event_key,
      recipient_line_user_id,
      messages
    )
    VALUES (
      v_event_key,
      v_recipient_line_user_id,
      v_messages
    )
    ON CONFLICT (event_key) DO NOTHING;
  END IF;

  RETURN NEW;
END;
$function$;

ALTER FUNCTION public.enqueue_application_attempt_line_notifications() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.enqueue_application_attempt_line_notifications() FROM PUBLIC, anon, authenticated, service_role;

NOTIFY pgrst, 'reload schema';

COMMIT;
