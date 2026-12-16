-- Add a required minimum confirmed audience size to performer-hosted live events.
-- Existing events retain their current behavior with a minimum of one participant.
BEGIN;

DO $preflight$
BEGIN
  IF to_regclass('public.live_events') IS NULL
     OR to_regclass('public.live_event_participants') IS NULL THEN
    RAISE EXCEPTION 'Live event minimum attendance migration: live event tables are missing';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema='public' AND table_name='live_events' AND column_name='capacity'
  ) OR NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema='public' AND table_name='live_events' AND column_name='application_deadline'
  ) OR NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema='public' AND table_name='live_event_participants' AND column_name='status'
  ) THEN
    RAISE EXCEPTION 'Live event minimum attendance migration: schema does not match the expected contract';
  END IF;
END;
$preflight$;

ALTER TABLE public.live_events
  ADD COLUMN IF NOT EXISTS min_participants integer NOT NULL DEFAULT 1;

DO $constraint$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid='public.live_events'::regclass
      AND conname='live_events_min_participants_within_capacity'
  ) THEN
    ALTER TABLE public.live_events
      ADD CONSTRAINT live_events_min_participants_within_capacity
      CHECK (min_participants >= 1 AND min_participants <= capacity)
      NOT VALID;
  END IF;
END;
$constraint$;

ALTER TABLE public.live_events
  VALIDATE CONSTRAINT live_events_min_participants_within_capacity;

CREATE INDEX IF NOT EXISTS live_events_open_deadline_minimum_idx
  ON public.live_events (application_deadline)
  WHERE status = 'open';

COMMENT ON COLUMN public.live_events.min_participants IS
  'Minimum number of confirmed audience participants required by the application deadline; otherwise the event is cancelled automatically.';

NOTIFY pgrst, 'reload schema';
COMMIT;
