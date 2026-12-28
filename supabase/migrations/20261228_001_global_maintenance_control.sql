-- Global maintenance controls for MMatch.
-- Apply only to the Preview Supabase project.
CREATE TABLE IF NOT EXISTS public.app_maintenance_settings (
  id smallint PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  is_enabled boolean NOT NULL DEFAULT false,
  message text NOT NULL DEFAULT '現在、メンテナンスを実施しています。しばらく時間をおいてから再度アクセスしてください。',
  updated_by_line_user_id text,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT app_maintenance_message_length CHECK (char_length(message) BETWEEN 1 AND 1000)
);

INSERT INTO public.app_maintenance_settings (id)
VALUES (1)
ON CONFLICT (id) DO NOTHING;

CREATE TABLE IF NOT EXISTS public.app_maintenance_audit_logs (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  admin_line_user_id text NOT NULL,
  previous_is_enabled boolean NOT NULL,
  new_is_enabled boolean NOT NULL,
  previous_message text NOT NULL,
  new_message text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.app_maintenance_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.app_maintenance_audit_logs ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.app_maintenance_settings FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.app_maintenance_audit_logs FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.app_maintenance_settings TO service_role;
GRANT SELECT, INSERT ON TABLE public.app_maintenance_audit_logs TO service_role;
GRANT USAGE, SELECT ON SEQUENCE public.app_maintenance_audit_logs_id_seq TO service_role;

CREATE OR REPLACE FUNCTION public.set_app_maintenance_settings(
  p_is_enabled boolean,
  p_message text,
  p_admin_line_user_id text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $function$
DECLARE
  v_previous public.app_maintenance_settings%ROWTYPE;
  v_updated public.app_maintenance_settings%ROWTYPE;
BEGIN
  IF p_is_enabled IS NULL
     OR p_admin_line_user_id IS NULL
     OR length(btrim(p_admin_line_user_id)) = 0
     OR p_message IS NULL
     OR length(btrim(p_message)) = 0
     OR char_length(p_message) > 1000 THEN
    RAISE EXCEPTION 'INVALID_MAINTENANCE_SETTINGS';
  END IF;

  SELECT * INTO STRICT v_previous
  FROM public.app_maintenance_settings
  WHERE id = 1
  FOR UPDATE;

  UPDATE public.app_maintenance_settings
  SET is_enabled = p_is_enabled,
      message = p_message,
      updated_by_line_user_id = p_admin_line_user_id,
      updated_at = now()
  WHERE id = 1
  RETURNING * INTO v_updated;

  INSERT INTO public.app_maintenance_audit_logs (
    admin_line_user_id,
    previous_is_enabled,
    new_is_enabled,
    previous_message,
    new_message
  )
  VALUES (
    p_admin_line_user_id,
    v_previous.is_enabled,
    v_updated.is_enabled,
    v_previous.message,
    v_updated.message
  );

  RETURN jsonb_build_object(
    'is_enabled', v_updated.is_enabled,
    'message', v_updated.message,
    'updated_by_line_user_id', v_updated.updated_by_line_user_id,
    'updated_at', v_updated.updated_at
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.set_app_maintenance_settings(boolean, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.set_app_maintenance_settings(boolean, text, text) TO service_role;

COMMENT ON TABLE public.app_maintenance_settings IS 'Singleton settings for global MMatch maintenance mode.';
COMMENT ON TABLE public.app_maintenance_audit_logs IS 'Audit trail for administrator changes to global maintenance settings.';
