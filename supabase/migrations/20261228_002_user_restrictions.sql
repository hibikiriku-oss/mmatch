-- MMatch individual user restrictions (Preview rollout).
-- Current state is separate from users.account_status (account lifecycle).
BEGIN;

CREATE TABLE IF NOT EXISTS public.user_restrictions (
  user_id uuid PRIMARY KEY REFERENCES public.users(id) ON DELETE CASCADE,
  restriction_level text NOT NULL DEFAULT 'none'
    CHECK (restriction_level IN ('none', 'warning', 'partial', 'full')),
  reason text,
  starts_at timestamptz,
  expires_at timestamptz,
  updated_by_line_user_id text,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT user_restrictions_expiry_after_start
    CHECK (expires_at IS NULL OR starts_at IS NULL OR expires_at > starts_at),
  CONSTRAINT user_restrictions_reason_required
    CHECK (
      (restriction_level = 'none' AND reason IS NULL)
      OR (restriction_level <> 'none' AND reason IS NOT NULL AND length(btrim(reason)) > 0)
    )
);

-- Keep audit history even if a user row is eventually hard-deleted.
CREATE TABLE IF NOT EXISTS public.user_restriction_audit_logs (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id uuid NOT NULL,
  previous_level text NOT NULL CHECK (previous_level IN ('none', 'warning', 'partial', 'full')),
  new_level text NOT NULL CHECK (new_level IN ('none', 'warning', 'partial', 'full')),
  reason text NOT NULL CHECK (length(btrim(reason)) > 0),
  expires_at timestamptz,
  admin_line_user_id text NOT NULL CHECK (length(btrim(admin_line_user_id)) > 0),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS user_restriction_audit_logs_user_created_idx
  ON public.user_restriction_audit_logs (user_id, created_at DESC);

ALTER TABLE public.user_restrictions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.user_restriction_audit_logs ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.user_restrictions FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.user_restriction_audit_logs FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.user_restrictions TO service_role;
GRANT SELECT, INSERT ON TABLE public.user_restriction_audit_logs TO service_role;
GRANT USAGE, SELECT ON SEQUENCE public.user_restriction_audit_logs_id_seq TO service_role;

CREATE OR REPLACE FUNCTION public.set_user_restriction(
  p_user_id uuid,
  p_restriction_level text,
  p_reason text,
  p_expires_at timestamptz,
  p_admin_line_user_id text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $function$
DECLARE
  v_previous_level text := 'none';
  v_new_level text;
  v_reason text;
  v_starts_at timestamptz;
BEGIN
  IF p_user_id IS NULL
     OR p_restriction_level IS NULL
     OR p_restriction_level NOT IN ('warning', 'partial', 'full', 'none')
     OR p_reason IS NULL
     OR length(btrim(p_reason)) = 0
     OR char_length(p_reason) > 2000
     OR p_admin_line_user_id IS NULL
     OR length(btrim(p_admin_line_user_id)) = 0
     OR (p_expires_at IS NOT NULL AND p_expires_at <= now())
     OR (p_restriction_level = 'none' AND p_expires_at IS NOT NULL) THEN
    RAISE EXCEPTION 'INVALID_USER_RESTRICTION';
  END IF;

  PERFORM 1 FROM public.users WHERE id = p_user_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'USER_NOT_FOUND';
  END IF;

  INSERT INTO public.user_restrictions (user_id)
  VALUES (p_user_id)
  ON CONFLICT (user_id) DO NOTHING;

  SELECT restriction_level INTO v_previous_level
  FROM public.user_restrictions
  WHERE user_id = p_user_id
  FOR UPDATE;

  v_new_level := p_restriction_level;
  v_reason := CASE WHEN v_new_level = 'none' THEN NULL ELSE btrim(p_reason) END;
  v_starts_at := CASE WHEN v_new_level = 'none' THEN NULL ELSE now() END;

  UPDATE public.user_restrictions
  SET restriction_level = v_new_level,
      reason = v_reason,
      starts_at = v_starts_at,
      expires_at = CASE WHEN v_new_level = 'none' THEN NULL ELSE p_expires_at END,
      updated_by_line_user_id = btrim(p_admin_line_user_id),
      updated_at = now()
  WHERE user_id = p_user_id;

  INSERT INTO public.user_restriction_audit_logs (
    user_id, previous_level, new_level, reason, expires_at, admin_line_user_id
  ) VALUES (
    p_user_id, v_previous_level, v_new_level, btrim(p_reason),
    CASE WHEN v_new_level = 'none' THEN NULL ELSE p_expires_at END,
    btrim(p_admin_line_user_id)
  );

  RETURN jsonb_build_object(
    'user_id', p_user_id,
    'previous_level', v_previous_level,
    'restriction_level', v_new_level,
    'reason', v_reason,
    'starts_at', v_starts_at,
    'expires_at', CASE WHEN v_new_level = 'none' THEN NULL ELSE p_expires_at END,
    'updated_by_line_user_id', btrim(p_admin_line_user_id),
    'updated_at', now()
  );
END;
$function$;

CREATE OR REPLACE FUNCTION public.get_user_restriction_snapshot(p_user_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $function$
DECLARE
  v_current jsonb;
  v_history jsonb;
BEGIN
  IF p_user_id IS NULL THEN
    RAISE EXCEPTION 'INVALID_USER_ID';
  END IF;

  SELECT jsonb_build_object(
    'restriction_level', restriction_level,
    'reason', reason,
    'starts_at', starts_at,
    'expires_at', expires_at,
    'updated_by_line_user_id', updated_by_line_user_id,
    'updated_at', updated_at,
    'is_active', restriction_level <> 'none'
      AND (expires_at IS NULL OR expires_at > now())
  )
  INTO v_current
  FROM public.user_restrictions
  WHERE user_id = p_user_id;

  IF v_current IS NULL THEN
    v_current := jsonb_build_object(
      'restriction_level', 'none',
      'reason', NULL,
      'starts_at', NULL,
      'expires_at', NULL,
      'updated_by_line_user_id', NULL,
      'updated_at', NULL,
      'is_active', false
    );
  END IF;

  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'id', id,
        'previous_level', previous_level,
        'new_level', new_level,
        'reason', reason,
        'expires_at', expires_at,
        'admin_line_user_id', admin_line_user_id,
        'created_at', created_at
      ) ORDER BY created_at DESC, id DESC
    ),
    '[]'::jsonb
  )
  INTO v_history
  FROM (
    SELECT *
    FROM public.user_restriction_audit_logs
    WHERE user_id = p_user_id
    ORDER BY created_at DESC, id DESC
    LIMIT 100
  ) history;

  RETURN jsonb_build_object('current', v_current, 'history', v_history);
END;
$function$;

REVOKE ALL ON FUNCTION public.set_user_restriction(uuid, text, text, timestamptz, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.set_user_restriction(uuid, text, text, timestamptz, text) TO service_role;

REVOKE ALL ON FUNCTION public.get_user_restriction_snapshot(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_user_restriction_snapshot(uuid) TO service_role;

COMMENT ON TABLE public.user_restrictions IS 'Current moderation restriction state, separate from account lifecycle status.';
COMMENT ON TABLE public.user_restriction_audit_logs IS 'Append-only audit history for administrator moderation actions.';

COMMIT;
