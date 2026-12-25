BEGIN;

DO $preflight$
BEGIN
  IF to_regclass('public.favorites') IS NULL
     OR to_regclass('public.users') IS NULL THEN
    RAISE EXCEPTION 'favorites and users tables are required';
  END IF;
  IF to_regprocedure('public.acquire_global_mutation_gate_trigger()') IS NULL THEN
    RAISE EXCEPTION 'global mutation gate is required';
  END IF;
  IF to_regprocedure('public.enqueue_line_notification(text,text,text)') IS NULL THEN
    RAISE EXCEPTION 'LINE notification enqueue RPC is required';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'favorites' AND column_name = 'user_id'
  ) OR NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'favorites' AND column_name = 'target_user_id'
  ) OR NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'users' AND column_name = 'line_user_id'
  ) OR NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'users' AND column_name = 'account_status'
  ) THEN
    RAISE EXCEPTION 'required favorites/users columns are missing';
  END IF;
END;
$preflight$;

ALTER TABLE public.favorites
  ADD COLUMN IF NOT EXISTS notification_enabled boolean NOT NULL DEFAULT true;

CREATE INDEX IF NOT EXISTS favorites_notification_target_idx
  ON public.favorites (target_user_id, user_id)
  WHERE notification_enabled = true;

CREATE TABLE IF NOT EXISTS public.favorite_notification_settings (
  user_id uuid PRIMARY KEY REFERENCES public.users(id) ON DELETE CASCADE,
  enabled boolean NOT NULL DEFAULT false,
  conditions jsonb NOT NULL DEFAULT '{}'::jsonb
    CHECK (jsonb_typeof(conditions) = 'object'),
  updated_at timestamptz NOT NULL DEFAULT now()
);

DROP TRIGGER IF EXISTS trg_global_mutation_gate
  ON public.favorite_notification_settings;
CREATE TRIGGER trg_global_mutation_gate
BEFORE INSERT OR UPDATE OR DELETE OR TRUNCATE
ON public.favorite_notification_settings
FOR EACH STATEMENT
EXECUTE FUNCTION public.acquire_global_mutation_gate_trigger();

CREATE INDEX IF NOT EXISTS favorite_notification_settings_enabled_idx
  ON public.favorite_notification_settings (user_id)
  WHERE enabled = true;

ALTER TABLE public.favorite_notification_settings ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.favorite_notification_settings FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.favorite_notification_settings TO service_role;

COMMIT;
