-- Uploaded profile images can be selected as the account avatar.
-- Preserve the original LINE picture independently of the currently selected avatar.

BEGIN;

ALTER TABLE public.users
  ADD COLUMN IF NOT EXISTS line_picture_url text;

UPDATE public.users
SET line_picture_url = CASE
  WHEN account_status = 'withdrawn' THEN NULL
  WHEN line_picture_url IS NULL
       AND picture_url IS NOT NULL
       AND picture_url NOT LIKE '/api/profile-avatar/%'
    THEN picture_url
  ELSE line_picture_url
END
WHERE account_status = 'withdrawn'
   OR (
     line_picture_url IS NULL
     AND picture_url IS NOT NULL
     AND picture_url NOT LIKE '/api/profile-avatar/%'
   );

CREATE OR REPLACE FUNCTION public.preserve_line_picture_on_withdrawal()
RETURNS trigger
LANGUAGE plpgsql
AS $function$
BEGIN
  IF OLD.account_status = 'withdrawn'
     AND NEW.line_picture_url IS DISTINCT FROM OLD.line_picture_url THEN
    RAISE EXCEPTION 'Withdrawn account profile is immutable';
  END IF;

  IF NEW.account_status = 'withdrawn' THEN
    NEW.line_picture_url := NULL;
  END IF;

  RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS trg_users_line_picture_withdrawal ON public.users;
CREATE TRIGGER trg_users_line_picture_withdrawal
  BEFORE UPDATE OF account_status, line_picture_url ON public.users
  FOR EACH ROW
  EXECUTE FUNCTION public.preserve_line_picture_on_withdrawal();

COMMIT;
