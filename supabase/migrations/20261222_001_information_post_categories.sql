BEGIN;
SELECT pg_advisory_xact_lock(2147483000, 20261116);

DO $preflight$
BEGIN
  IF to_regclass('public.information_posts') IS NULL THEN
    RAISE EXCEPTION 'public.information_posts is missing; apply the information posts migration first';
  END IF;
END;
$preflight$;

ALTER TABLE public.information_posts
  ADD COLUMN IF NOT EXISTS category text NOT NULL DEFAULT 'guide';

DO $constraint$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conrelid = 'public.information_posts'::regclass
      AND conname = 'information_posts_category_check'
  ) THEN
    ALTER TABLE public.information_posts
      ADD CONSTRAINT information_posts_category_check
      CHECK (category IN ('guide', 'attention', 'question'));
  END IF;
END;
$constraint$;

NOTIFY pgrst, 'reload schema';
COMMIT;
