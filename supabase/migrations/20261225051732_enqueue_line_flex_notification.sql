-- Allow the service-role worker path to enqueue structured LINE messages
-- without granting direct table access to the Outbox.
BEGIN;

CREATE OR REPLACE FUNCTION public.enqueue_line_messages_notification(
  p_event_key text,
  p_recipient_line_user_id text,
  p_messages jsonb
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  v_count integer;
BEGIN
  IF p_event_key IS NULL OR btrim(p_event_key) = ''
     OR p_recipient_line_user_id IS NULL OR btrim(p_recipient_line_user_id) = ''
     OR p_messages IS NULL
     OR jsonb_typeof(p_messages) <> 'array'
     OR jsonb_array_length(p_messages) < 1 THEN
    RETURN false;
  END IF;

  INSERT INTO public.line_notification_outbox (
    event_key, recipient_line_user_id, messages
  )
  VALUES (
    p_event_key,
    p_recipient_line_user_id,
    p_messages
  )
  ON CONFLICT (event_key) DO NOTHING;

  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count = 1;
END;
$function$;

ALTER FUNCTION public.enqueue_line_messages_notification(text, text, jsonb) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.enqueue_line_messages_notification(text, text, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.enqueue_line_messages_notification(text, text, jsonb) TO service_role;

COMMIT;
