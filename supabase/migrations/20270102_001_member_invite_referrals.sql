-- Member invitation QR and approval-time referral rewards.
ALTER TABLE public.coin_rate_settings
  ADD COLUMN IF NOT EXISTS referral_inviter_reward_coins integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS referral_new_user_reward_coins integer NOT NULL DEFAULT 0;

ALTER TABLE public.coin_rate_settings
  DROP CONSTRAINT IF EXISTS coin_rate_settings_referral_inviter_reward_check,
  DROP CONSTRAINT IF EXISTS coin_rate_settings_referral_new_user_reward_check;
ALTER TABLE public.coin_rate_settings
  ADD CONSTRAINT coin_rate_settings_referral_inviter_reward_check
    CHECK (referral_inviter_reward_coins BETWEEN 0 AND 1000000),
  ADD CONSTRAINT coin_rate_settings_referral_new_user_reward_check
    CHECK (referral_new_user_reward_coins BETWEEN 0 AND 1000000);

ALTER TABLE public.users
  ADD COLUMN IF NOT EXISTS referred_by_user_id uuid;

DO $referral_fk$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'users_referred_by_user_id_fkey'
      AND conrelid = 'public.users'::regclass
  ) THEN
    ALTER TABLE public.users
      ADD CONSTRAINT users_referred_by_user_id_fkey
      FOREIGN KEY (referred_by_user_id) REFERENCES public.users(id) ON DELETE RESTRICT;
  END IF;
END;
$referral_fk$;

CREATE TABLE IF NOT EXISTS public.user_referrals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  referrer_user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  referred_user_id uuid NOT NULL UNIQUE REFERENCES public.users(id) ON DELETE RESTRICT,
  referrer_member_id text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (referrer_user_id <> referred_user_id)
);

CREATE INDEX IF NOT EXISTS user_referrals_referrer_created_idx
  ON public.user_referrals(referrer_user_id, created_at DESC);

-- Referral records are server-managed only; never expose them through client roles.
ALTER TABLE public.user_referrals ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.referral_coin_grants ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.user_referrals, public.referral_coin_grants
  FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.user_referrals, public.referral_coin_grants TO service_role;


CREATE TABLE IF NOT EXISTS public.referral_coin_grants (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  referral_id uuid NOT NULL REFERENCES public.user_referrals(id) ON DELETE RESTRICT,
  beneficiary_user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  beneficiary_role text NOT NULL CHECK (beneficiary_role IN ('referrer', 'new_user')),
  amount integer NOT NULL CHECK (amount > 0),
  coin_transaction_id uuid NOT NULL UNIQUE REFERENCES public.coin_transactions(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (referral_id, beneficiary_role)
);

CREATE OR REPLACE FUNCTION public.capture_user_referral()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $function$
DECLARE
  v_referrer public.users%ROWTYPE;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.referred_by_user_id IS DISTINCT FROM OLD.referred_by_user_id THEN
      RAISE EXCEPTION '紹介者情報は登録後に変更できません';
    END IF;
    RETURN NEW;
  END IF;

  IF NEW.referred_by_user_id IS NOT NULL THEN
    SELECT * INTO v_referrer
    FROM public.users
    WHERE id = NEW.referred_by_user_id
      AND account_status = 'active'
    FOR SHARE;

    IF NOT FOUND OR v_referrer.id = NEW.id OR v_referrer.line_user_id = NEW.line_user_id THEN
      RAISE EXCEPTION '紹介コードが無効です';
    END IF;
  END IF;

  RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION public.record_user_referral()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $function$
BEGIN
  IF NEW.referred_by_user_id IS NOT NULL THEN
    INSERT INTO public.user_referrals(
      referrer_user_id, referred_user_id, referrer_member_id
    )
    SELECT u.id, NEW.id, u.member_id
    FROM public.users u
    WHERE u.id = NEW.referred_by_user_id;
  END IF;
  RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS trg_capture_user_referral ON public.users;
CREATE TRIGGER trg_capture_user_referral
BEFORE INSERT OR UPDATE OF referred_by_user_id ON public.users
FOR EACH ROW EXECUTE FUNCTION public.capture_user_referral();

DROP TRIGGER IF EXISTS trg_record_user_referral ON public.users;
CREATE TRIGGER trg_record_user_referral
AFTER INSERT ON public.users
FOR EACH ROW EXECUTE FUNCTION public.record_user_referral();

CREATE OR REPLACE FUNCTION public.approve_user_with_referral_rewards(
  p_user_id uuid,
  p_admin_user_id uuid
)
RETURNS TABLE(
  success boolean,
  user_id uuid,
  display_name text,
  user_type text,
  line_user_id text,
  account_status text,
  approved_at timestamptz,
  referrer_reward integer,
  new_user_reward integer,
  error_message text
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $function$
DECLARE
  v_user public.users%ROWTYPE;
  v_referral public.user_referrals%ROWTYPE;
  v_referrer public.users%ROWTYPE;
  v_inviter_reward integer := 0;
  v_new_reward integer := 0;
  v_balance bigint;
  v_tx_id uuid;
BEGIN
  PERFORM pg_advisory_xact_lock(2147483000, 20261116);

  IF p_user_id IS NULL OR p_admin_user_id IS NULL THEN
    RETURN QUERY SELECT false, NULL::uuid, NULL::text, NULL::text, NULL::text,
      NULL::text, NULL::timestamptz, 0, 0, '承認情報が正しくありません'::text;
    RETURN;
  END IF;

  PERFORM 1 FROM public.users
  WHERE id = p_admin_user_id AND account_status = 'active';
  IF NOT FOUND THEN
    RETURN QUERY SELECT false, NULL::uuid, NULL::text, NULL::text, NULL::text,
      NULL::text, NULL::timestamptz, 0, 0, '管理者情報が確認できません'::text;
    RETURN;
  END IF;

  SELECT * INTO v_user
  FROM public.users
  WHERE id = p_user_id
  FOR UPDATE;

  IF NOT FOUND OR v_user.account_status <> 'pending_approval' THEN
    RETURN QUERY SELECT false, NULL::uuid, NULL::text, NULL::text, NULL::text,
      NULL::text, NULL::timestamptz, 0, 0, '承認待ちユーザーが見つからないか、既に処理されています'::text;
    RETURN;
  END IF;

  SELECT COALESCE(referral_inviter_reward_coins, 0),
         COALESCE(referral_new_user_reward_coins, 0)
    INTO v_inviter_reward, v_new_reward
  FROM public.coin_rate_settings WHERE id = 1;

  v_inviter_reward := COALESCE(v_inviter_reward, 0);
  v_new_reward := COALESCE(v_new_reward, 0);

  UPDATE public.users
  SET account_status = 'active',
      approved_at = now(),
      approved_by_user_id = p_admin_user_id
  WHERE id = p_user_id
  RETURNING * INTO v_user;

  SELECT * INTO v_referral
  FROM public.user_referrals
  WHERE referred_user_id = p_user_id;

  IF FOUND THEN
    IF v_new_reward > 0 THEN
      SELECT coin_balance::bigint INTO v_balance
      FROM public.users WHERE id = p_user_id FOR UPDATE;
      IF v_balance + v_new_reward > 2147483647 THEN
        RAISE EXCEPTION '新規登録者のコイン残高が上限を超えます';
      END IF;
      UPDATE public.users SET coin_balance = (v_balance + v_new_reward)::integer
      WHERE id = p_user_id;
      INSERT INTO public.coin_transactions(
        user_id, amount, transaction_type, description, balance_after,
        created_by_user_id, idempotency_key
      ) VALUES (
        p_user_id, v_new_reward, 'admin_adjustment', '招待登録特典',
        (v_balance + v_new_reward)::integer, p_admin_user_id,
        'referral:' || v_referral.id::text || ':new_user'
      ) RETURNING id INTO v_tx_id;
      INSERT INTO public.referral_coin_grants(
        referral_id, beneficiary_user_id, beneficiary_role, amount, coin_transaction_id
      ) VALUES (v_referral.id, p_user_id, 'new_user', v_new_reward, v_tx_id);
    END IF;

    IF v_inviter_reward > 0 THEN
      SELECT * INTO v_referrer
      FROM public.users
      WHERE id = v_referral.referrer_user_id
        AND account_status = 'active'
      FOR UPDATE;

      IF FOUND THEN
        v_balance := v_referrer.coin_balance::bigint;
        IF v_balance + v_inviter_reward > 2147483647 THEN
          RAISE EXCEPTION '紹介者のコイン残高が上限を超えます';
        END IF;
        UPDATE public.users SET coin_balance = (v_balance + v_inviter_reward)::integer
        WHERE id = v_referrer.id;
        INSERT INTO public.coin_transactions(
          user_id, amount, transaction_type, description, balance_after,
          created_by_user_id, idempotency_key
        ) VALUES (
          v_referrer.id, v_inviter_reward, 'admin_adjustment', 'メンバー紹介特典',
          (v_balance + v_inviter_reward)::integer, p_admin_user_id,
          'referral:' || v_referral.id::text || ':referrer'
        ) RETURNING id INTO v_tx_id;
        INSERT INTO public.referral_coin_grants(
          referral_id, beneficiary_user_id, beneficiary_role, amount, coin_transaction_id
        ) VALUES (v_referral.id, v_referrer.id, 'referrer', v_inviter_reward, v_tx_id);
      END IF;
    END IF;
  END IF;

  RETURN QUERY SELECT true, v_user.id, v_user.display_name, v_user.user_type,
    v_user.line_user_id, v_user.account_status, v_user.approved_at,
    CASE WHEN EXISTS (SELECT 1 FROM public.referral_coin_grants g
      WHERE g.referral_id = v_referral.id AND g.beneficiary_role = 'referrer')
      THEN v_inviter_reward ELSE 0 END,
    CASE WHEN EXISTS (SELECT 1 FROM public.referral_coin_grants g
      WHERE g.referral_id = v_referral.id AND g.beneficiary_role = 'new_user')
      THEN v_new_reward ELSE 0 END,
    NULL::text;
END;
$function$;

REVOKE ALL ON FUNCTION public.approve_user_with_referral_rewards(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.approve_user_with_referral_rewards(uuid, uuid) TO service_role;

REVOKE ALL ON FUNCTION public.capture_user_referral() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.record_user_referral() FROM PUBLIC, anon, authenticated;
