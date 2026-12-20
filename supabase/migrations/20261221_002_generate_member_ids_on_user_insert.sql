CREATE OR REPLACE FUNCTION public.assign_user_member_id()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  candidate text;
  candidate_length integer := 8;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('public.users.member_id'));

  LOOP
    candidate := upper(substr(replace(NEW.id::text, '-', ''), 1, candidate_length));

    IF NOT EXISTS (
      SELECT 1
      FROM public.users existing
      WHERE existing.member_id = candidate
        AND existing.id <> NEW.id
    ) THEN
      NEW.member_id := candidate;
      RETURN NEW;
    END IF;

    candidate_length := candidate_length + 1;
    IF candidate_length > 32 THEN
      RAISE EXCEPTION 'Unable to allocate unique member_id';
    END IF;
  END LOOP;
END;
$$;

CREATE TRIGGER users_assign_member_id
BEFORE INSERT OR UPDATE OF id ON public.users
FOR EACH ROW
EXECUTE FUNCTION public.assign_user_member_id();
