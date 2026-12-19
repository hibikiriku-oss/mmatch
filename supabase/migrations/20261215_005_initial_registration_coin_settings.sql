-- Make first-time LINE registration coin grants admin-configurable.
-- Repeat registrations still receive zero coins; internal proxy accounts retain
-- their existing fixed test balances.
BEGIN;
ALTER TABLE public.coin_rate_settings
  ADD COLUMN IF NOT EXISTS performer_initial_coins integer NOT NULL DEFAULT 100,
  ADD COLUMN IF NOT EXISTS facility_initial_coins integer NOT NULL DEFAULT 300;
DO $constraints$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public.coin_rate_settings'::regclass AND conname='coin_rate_settings_performer_initial_coins_check') THEN
    ALTER TABLE public.coin_rate_settings ADD CONSTRAINT coin_rate_settings_performer_initial_coins_check CHECK (performer_initial_coins BETWEEN 0 AND 1000000);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public.coin_rate_settings'::regclass AND conname='coin_rate_settings_facility_initial_coins_check') THEN
    ALTER TABLE public.coin_rate_settings ADD CONSTRAINT coin_rate_settings_facility_initial_coins_check CHECK (facility_initial_coins BETWEEN 0 AND 1000000);
  END IF;
END;
$constraints$;
CREATE OR REPLACE FUNCTION public.set_initial_coin_balance()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  v_line_hash text;
  v_inserted_count integer;
  v_initial_balance integer;
BEGIN
  IF NEW.line_user_id IS NULL THEN
    IF NEW.proxy_role = 'performer' AND NEW.user_type = 'performer' THEN
      NEW.coin_balance := 100;
    ELSIF NEW.proxy_role = 'facility' AND NEW.user_type = 'facility' THEN
      NEW.coin_balance := 300;
    ELSE
      RAISE EXCEPTION 'Invalid proxy account identity';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.proxy_role IS NOT NULL THEN RAISE EXCEPTION 'LINE accounts cannot have proxy_role'; END IF;
  v_line_hash := encode(public.digest(NEW.line_user_id, 'sha256'), 'hex');
  INSERT INTO public.line_registration_history(line_user_id_hash,first_registered_at,last_registered_at,registration_count)
  VALUES(v_line_hash,now(),now(),1) ON CONFLICT(line_user_id_hash) DO NOTHING;
  GET DIAGNOSTICS v_inserted_count = ROW_COUNT;
  IF v_inserted_count = 1 THEN
    IF NEW.user_type = 'performer' THEN
      SELECT performer_initial_coins INTO v_initial_balance FROM public.coin_rate_settings WHERE id=1;
      NEW.coin_balance := COALESCE(v_initial_balance,100);
    ELSIF NEW.user_type = 'facility' THEN
      SELECT facility_initial_coins INTO v_initial_balance FROM public.coin_rate_settings WHERE id=1;
      NEW.coin_balance := COALESCE(v_initial_balance,300);
    ELSE
      NEW.coin_balance := 0;
    END IF;
  ELSE
    NEW.coin_balance := 0;
    UPDATE public.line_registration_history SET last_registered_at=now(),registration_count=registration_count+1,updated_at=now()
    WHERE line_user_id_hash=v_line_hash;
  END IF;
  RETURN NEW;
END;
$function$;
ALTER FUNCTION public.set_initial_coin_balance() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.set_initial_coin_balance() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.set_initial_coin_balance() TO service_role;
NOTIFY pgrst, 'reload schema';
COMMIT;
