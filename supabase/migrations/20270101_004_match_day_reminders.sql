-- Shared per-user settings and idempotent same-day reminder queueing.
BEGIN;
SELECT pg_advisory_xact_lock(2147483000, 20261116);

CREATE TABLE IF NOT EXISTS public.match_reminder_settings (
  user_id uuid PRIMARY KEY REFERENCES public.users(id) ON DELETE CASCADE,
  enabled boolean NOT NULL DEFAULT true,
  reminder_time time without time zone NOT NULL DEFAULT time '09:00',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.match_reminder_settings ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.match_reminder_settings FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.match_reminder_settings TO service_role;

CREATE TABLE IF NOT EXISTS public.match_reminder_deliveries (
  user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  case_type text NOT NULL CHECK (case_type IN ('match', 'lesson')),
  case_id uuid NOT NULL,
  event_date date NOT NULL,
  queued_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, case_type, case_id, event_date)
);
ALTER TABLE public.match_reminder_deliveries ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.match_reminder_deliveries FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.match_reminder_deliveries TO service_role;

CREATE OR REPLACE FUNCTION public.enqueue_due_match_reminders(
  p_now timestamptz DEFAULT now(),
  p_limit integer DEFAULT 500
)
RETURNS TABLE(queued_count integer, skipped_count integer)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  v_now_jst timestamp without time zone := timezone('Asia/Tokyo', p_now);
  v_liff_id text;
  v_queued integer := 0;
  v_skipped integer := 0;
  v_claimed integer;
  v_url text;
  v_text text;
  v_messages jsonb;
  r record;
BEGIN
  IF p_limit IS NULL OR p_limit < 1 OR p_limit > 2000 THEN
    RAISE EXCEPTION 'p_limit must be between 1 and 2000';
  END IF;

  SELECT s.liff_id INTO v_liff_id
  FROM public.line_mini_app_settings s WHERE s.id = 1;

  FOR r IN
    WITH recipients AS (
      -- Facility owner for each active, scheduled match.
      SELECT 'match'::text AS case_type, m.id AS case_id,
        pr.performance_date AS event_date, pr.start_time AS event_start,
        u.id AS user_id, u.line_user_id,
        COALESCE(NULLIF(pr.title, ''), 'マッチングした案件') AS title,
        'facility'::text AS role
      FROM public.matches m
      JOIN public.performance_requests pr ON pr.id = m.request_id
      JOIN public.facilities f ON f.id = pr.facility_id
      JOIN public.users u ON u.id = f.user_id
      WHERE m.status = 'active' AND m.performance_status = 'scheduled'
        AND pr.deleted_at IS NULL
        AND pr.performance_date = v_now_jst::date
        AND pr.start_time > v_now_jst::time

      UNION ALL

      -- Individual performer or the participant snapshot of a band match.
      SELECT 'match', m.id, pr.performance_date, pr.start_time,
        u.id, u.line_user_id, COALESCE(NULLIF(pr.title, ''), 'マッチングした案件'),
        'performer'
      FROM public.matches m
      JOIN public.performance_requests pr ON pr.id = m.request_id
      CROSS JOIN LATERAL unnest(
        CASE WHEN COALESCE(cardinality(m.participant_performer_ids), 0) > 0
          THEN m.participant_performer_ids ELSE ARRAY[m.performer_id] END
      ) AS participant(performer_id)
      JOIN public.performers p ON p.id = participant.performer_id
      JOIN public.users u ON u.id = p.user_id
      WHERE m.status = 'active' AND m.performance_status = 'scheduled'
        AND pr.deleted_at IS NULL
        AND pr.performance_date = v_now_jst::date
        AND pr.start_time > v_now_jst::time

      UNION ALL

      -- Lesson teacher and student are both notified.
      SELECT 'lesson', la.id, lo.lesson_date, lo.start_time,
        u.id, u.line_user_id, COALESCE(NULLIF(lo.title, ''), 'マッチングしたレッスン'),
        'performer'
      FROM public.lesson_applications la
      JOIN public.lesson_offers lo ON lo.id = la.lesson_offer_id
      JOIN public.performers p ON p.id = lo.performer_id
      JOIN public.users u ON u.id = p.user_id
      WHERE la.status = 'matched'
        AND lo.lesson_date = v_now_jst::date
        AND lo.start_time > v_now_jst::time

      UNION ALL

      SELECT 'lesson', la.id, lo.lesson_date, lo.start_time,
        u.id, u.line_user_id, COALESCE(NULLIF(lo.title, ''), 'マッチングしたレッスン'),
        'performer'
      FROM public.lesson_applications la
      JOIN public.lesson_offers lo ON lo.id = la.lesson_offer_id
      JOIN public.performers p ON p.id = la.applicant_performer_id
      JOIN public.users u ON u.id = p.user_id
      WHERE la.status = 'matched'
        AND lo.lesson_date = v_now_jst::date
        AND lo.start_time > v_now_jst::time
    )
    SELECT DISTINCT ON (c.user_id, c.case_type, c.case_id)
      c.case_type, c.case_id, c.event_date, c.event_start,
      c.user_id, c.line_user_id, c.title, c.role,
      COALESCE(s.enabled, true) AS enabled,
      COALESCE(s.reminder_time, time '09:00') AS reminder_time
    FROM recipients c
    LEFT JOIN public.match_reminder_settings s ON s.user_id = c.user_id
    JOIN public.users u ON u.id = c.user_id
    WHERE u.account_status = 'active'
      AND NULLIF(c.line_user_id, '') IS NOT NULL
      AND c.line_user_id NOT LIKE 'withdrawn:%'
      AND COALESCE(s.enabled, true)
      AND v_now_jst::time >= COALESCE(s.reminder_time, time '09:00')
    ORDER BY c.user_id, c.case_type, c.case_id
    LIMIT p_limit
  LOOP
    INSERT INTO public.match_reminder_deliveries(user_id, case_type, case_id, event_date)
    VALUES (r.user_id, r.case_type, r.case_id, r.event_date)
    ON CONFLICT DO NOTHING;
    GET DIAGNOSTICS v_claimed = ROW_COUNT;

    IF v_claimed = 0 THEN
      v_skipped := v_skipped + 1;
      CONTINUE;
    END IF;

    IF v_liff_id ~ '^[0-9]+-[A-Za-z0-9_-]+$' THEN
      v_url := 'https://miniapp.line.me/' || v_liff_id ||
        CASE WHEN r.case_type = 'lesson'
          THEN '/performer/lesson/' || (
            SELECT la.lesson_offer_id::text FROM public.lesson_applications la WHERE la.id = r.case_id
          )
          WHEN r.role = 'facility' THEN '/facility/matches/' || r.case_id::text
          ELSE '/performer/matches/' || r.case_id::text
        END;
    ELSE
      v_url := NULL;
    END IF;

    v_text := '本日、マッチングした「' || r.title || '」の予定があります。開始時刻：' ||
      to_char(r.event_start, 'HH24:MI') || '。';

    IF v_url IS NULL THEN
      v_messages := jsonb_build_array(jsonb_build_object('type','text','text',v_text));
    ELSE
      v_messages := jsonb_build_array(jsonb_build_object(
        'type','flex','altText',left(v_text, 4000),
        'contents',jsonb_build_object(
          'type','bubble','size','kilo',
          'body',jsonb_build_object('type','box','layout','vertical','spacing','md','paddingAll','16px',
            'contents',jsonb_build_array(
              jsonb_build_object('type','text','text','本日のリマインド','weight','bold','size','md','color','#51416F'),
              jsonb_build_object('type','text','text',v_text,'size','sm','wrap',true)
            )),
          'footer',jsonb_build_object('type','box','layout','vertical','paddingAll','12px',
            'contents',jsonb_build_array(jsonb_build_object(
              'type','button','style','primary','color','#51416F','height','md',
              'action',jsonb_build_object('type','uri','label','案件の詳細を開く','uri',v_url)
            )))
        )
      ));
    END IF;

    INSERT INTO public.line_notification_outbox(
      event_key, recipient_line_user_id, recipient_user_id, messages
    ) VALUES (
      'match_reminder:' || r.case_type || ':' || r.case_id::text || ':' ||
        r.event_date::text || ':' || r.user_id::text,
      r.line_user_id, r.user_id, v_messages
    ) ON CONFLICT (event_key) DO NOTHING;

    v_queued := v_queued + 1;
  END LOOP;

  RETURN QUERY SELECT v_queued, v_skipped;
END;
$function$;

ALTER FUNCTION public.enqueue_due_match_reminders(timestamptz, integer) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.enqueue_due_match_reminders(timestamptz, integer)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.enqueue_due_match_reminders(timestamptz, integer) TO service_role;

COMMIT;
