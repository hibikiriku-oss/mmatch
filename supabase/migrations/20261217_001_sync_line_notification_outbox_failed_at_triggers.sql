-- Bring the Preview Outbox failed_at lifecycle triggers in line with Production.
-- Requires 20261118_004_harden_line_notification_outbox.sql to have been applied.
-- This migration changes trigger behavior only; it does not rewrite queue rows.
BEGIN;

-- Preserve the established global mutation-gate lock ordering.
SELECT pg_advisory_xact_lock(2147483000, 20261118);
SELECT pg_advisory_xact_lock(2147483000, 20261116);

DO $preflight$
BEGIN
  IF to_regclass('public.line_notification_outbox') IS NULL
     OR NOT EXISTS (
       SELECT 1 FROM information_schema.columns
       WHERE table_schema = 'public'
         AND table_name = 'line_notification_outbox'
         AND column_name = 'failed_at'
     )
     OR NOT EXISTS (
       SELECT 1 FROM information_schema.columns
       WHERE table_schema = 'public'
         AND table_name = 'line_notification_outbox'
         AND column_name = 'recipient_user_id'
     )
     OR NOT EXISTS (
       SELECT 1 FROM information_schema.columns
       WHERE table_schema = 'public'
         AND table_name = 'line_notification_outbox'
         AND column_name = 'lease_token'
     ) THEN
    RAISE EXCEPTION 'Apply Outbox hardening migration 20261118_004 before failed_at trigger sync';
  END IF;

  IF to_regprocedure('public.acquire_global_mutation_gate_trigger()') IS NULL
     OR NOT EXISTS (
       SELECT 1 FROM pg_trigger t
       WHERE t.tgrelid = 'public.line_notification_outbox'::regclass
         AND t.tgname = 'trg_global_mutation_gate'
         AND NOT t.tgisinternal
         AND t.tgenabled IN ('O', 'A')
         AND t.tgfoid = to_regprocedure('public.acquire_global_mutation_gate_trigger()')
     ) THEN
    RAISE EXCEPTION 'Enabled Outbox global mutation gate trigger is required';
  END IF;
END;
$preflight$;

CREATE OR REPLACE FUNCTION public.set_line_notification_outbox_failed_at()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status = 'failed' THEN
      NEW.failed_at := COALESCE(NEW.failed_at, now());
    END IF;
  ELSE
    IF NEW.status = 'failed' AND OLD.status IS DISTINCT FROM 'failed' THEN
      NEW.failed_at := COALESCE(NEW.failed_at, now());
    ELSIF NEW.status <> 'failed' THEN
      NEW.failed_at := NULL;
    END IF;
  END IF;
  RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS trg_line_notification_outbox_failed_at_insert
  ON public.line_notification_outbox;
CREATE TRIGGER trg_line_notification_outbox_failed_at_insert
BEFORE INSERT ON public.line_notification_outbox
FOR EACH ROW
EXECUTE FUNCTION public.set_line_notification_outbox_failed_at();

DROP TRIGGER IF EXISTS trg_line_notification_outbox_failed_at_update
  ON public.line_notification_outbox;
CREATE TRIGGER trg_line_notification_outbox_failed_at_update
BEFORE UPDATE OF status ON public.line_notification_outbox
FOR EACH ROW
EXECUTE FUNCTION public.set_line_notification_outbox_failed_at();

DO $postflight$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger t
    WHERE t.tgrelid = 'public.line_notification_outbox'::regclass
      AND t.tgname = 'trg_line_notification_outbox_failed_at_insert'
      AND NOT t.tgisinternal
      AND t.tgenabled IN ('O', 'A')
  ) OR NOT EXISTS (
    SELECT 1 FROM pg_trigger t
    WHERE t.tgrelid = 'public.line_notification_outbox'::regclass
      AND t.tgname = 'trg_line_notification_outbox_failed_at_update'
      AND NOT t.tgisinternal
      AND t.tgenabled IN ('O', 'A')
  ) THEN
    RAISE EXCEPTION 'Outbox failed_at trigger postflight failed';
  END IF;
END;
$postflight$;

NOTIFY pgrst, 'reload schema';
COMMIT;
