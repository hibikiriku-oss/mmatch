-- Profile and listing media options: schema + atomic coin billing.
-- Apply manually in Supabase only after reviewing the migration and confirming
-- the target database schema. This migration is not executed by deployment.

BEGIN;

DO $preflight$
BEGIN
  IF to_regclass('public.users') IS NULL
     OR to_regclass('public.coin_transactions') IS NULL THEN
    RAISE EXCEPTION 'Required users/coin_transactions tables are missing';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema='public' AND table_name='users' AND column_name='coin_balance'
  ) THEN
    RAISE EXCEPTION 'users.coin_balance is missing';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema='public' AND table_name='coin_transactions' AND column_name='idempotency_key'
  ) OR NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema='public' AND table_name='coin_transactions' AND column_name='source_transaction_id'
  ) THEN
    RAISE EXCEPTION 'coin_transactions does not match the current idempotent ledger contract';
  END IF;
END;
$preflight$;

DO $gate_preflight$
BEGIN
  IF to_regprocedure('public.acquire_global_mutation_gate_trigger()') IS NULL THEN
    RAISE EXCEPTION 'Required global mutation gate trigger function is missing';
  END IF;
END;
$gate_preflight$;

CREATE TABLE public.media_option_subscriptions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  option_key text NOT NULL CHECK (option_key IN ('profile_video','listing_extra_images')),
  status text NOT NULL CHECK (status IN ('active','cancel_at_period_end','suspended_insufficient_balance','cancelled')),
  started_at timestamptz NOT NULL DEFAULT now(),
  current_period_start timestamptz NOT NULL DEFAULT now(),
  current_period_end timestamptz NOT NULL,
  next_charge_at timestamptz,
  billing_anchor_day smallint NOT NULL CHECK (billing_anchor_day BETWEEN 1 AND 31),
  cancelled_at timestamptz,
  suspended_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT media_option_subscription_period_check CHECK (current_period_end > current_period_start)
);
CREATE UNIQUE INDEX media_option_one_live_subscription
  ON public.media_option_subscriptions(user_id, option_key)
  WHERE status IN ('active','cancel_at_period_end','suspended_insufficient_balance');
CREATE INDEX media_option_due_idx
  ON public.media_option_subscriptions(next_charge_at)
  WHERE status IN ('active','cancel_at_period_end') AND next_charge_at IS NOT NULL;

CREATE TABLE public.media_assets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  scope_type text NOT NULL CHECK (scope_type IN ('performer_profile','facility_profile','performance_request','lesson_offer')),
  scope_id uuid NOT NULL,
  slot_index smallint NOT NULL CHECK (slot_index BETWEEN 0 AND 4),
  storage_path text NOT NULL UNIQUE,
  mime_type text NOT NULL DEFAULT 'image/webp' CHECK (mime_type='image/webp'),
  byte_size integer NOT NULL CHECK (byte_size BETWEEN 1 AND 1048576),
  width integer NOT NULL CHECK (width BETWEEN 1 AND 1600),
  height integer NOT NULL CHECK (height BETWEEN 1 AND 1600),
  is_deleted boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(scope_type, scope_id, slot_index)
);
CREATE INDEX media_assets_owner_idx ON public.media_assets(owner_user_id, scope_type, scope_id);

-- Keep media mutations serialized with the application's global writer gate.
CREATE TRIGGER trg_global_mutation_gate
  BEFORE INSERT OR UPDATE OR DELETE ON public.media_option_subscriptions
  FOR EACH STATEMENT EXECUTE FUNCTION public.acquire_global_mutation_gate_trigger();
CREATE TRIGGER trg_global_mutation_gate
  BEFORE INSERT OR UPDATE OR DELETE ON public.media_assets
  FOR EACH STATEMENT EXECUTE FUNCTION public.acquire_global_mutation_gate_trigger();

-- The subscription RPCs write this ledger type; allow it in the existing ledger constraint.
ALTER TABLE public.coin_transactions
  DROP CONSTRAINT IF EXISTS coin_transactions_transaction_type_check;
ALTER TABLE public.coin_transactions
  ADD CONSTRAINT coin_transactions_transaction_type_check
  CHECK (transaction_type = ANY (ARRAY[
    'application_fee'::text,
    'direct_invite_fee'::text,
    'match_fee'::text,
    'review_reward'::text,
    'admin_adjustment'::text,
    'video_reward'::text,
    'purchase_credit'::text,
    'donation_credit'::text,
    'lesson_match_fee'::text,
    'performer_reward_fee'::text,
    'facility_reward_fee'::text,
    'event_participation_fee'::text,
    'rental_match_fee'::text,
    'band_transfer'::text,
    'media_option_fee'::text
  ]));

ALTER TABLE public.media_option_subscriptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.media_assets ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.media_option_subscriptions FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.media_assets FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.media_option_subscriptions TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.media_assets TO service_role;

-- Publicly readable media only; all writes are performed by the server using
-- the service role after LINE identity, ownership, dimensions and quota checks.
INSERT INTO storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
VALUES ('hakotohito-media','hakotohito-media',false,1048576,ARRAY['image/webp'])
ON CONFLICT (id) DO UPDATE SET
  public=false,
  file_size_limit=1048576,
  allowed_mime_types=ARRAY['image/webp'];

DROP POLICY IF EXISTS "Public read hakotohito media" ON storage.objects;

CREATE OR REPLACE FUNCTION public.start_media_option_subscription(
  p_user_id uuid,
  p_option_key text
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO 'pg_catalog','public','pg_temp'
AS $function$
DECLARE
  v_balance integer;
  v_existing public.media_option_subscriptions%ROWTYPE;
  v_subscription public.media_option_subscriptions%ROWTYPE;
  v_now timestamptz := now();
  v_next timestamptz;
  v_anchor smallint;
  v_key text;
BEGIN
  IF p_user_id IS NULL OR p_option_key NOT IN ('profile_video','listing_extra_images') THEN
    RETURN jsonb_build_object('success',false,'errorMessage','オプション指定が正しくありません');
  END IF;
  -- Follow the application's global writer lock order before any row/advisory locks.
  PERFORM pg_advisory_xact_lock(2147483000, 20261116);
  PERFORM pg_advisory_xact_lock(hashtextextended(p_user_id::text || ':' || p_option_key, 20261213));
  SELECT coin_balance INTO v_balance FROM public.users
    WHERE id=p_user_id AND account_status='active' FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('success',false,'errorMessage','有効なユーザーが見つかりません'); END IF;
  SELECT * INTO v_existing FROM public.media_option_subscriptions
    WHERE user_id=p_user_id AND option_key=p_option_key
      AND status IN ('active','cancel_at_period_end','suspended_insufficient_balance')
    FOR UPDATE;
  IF FOUND AND v_existing.status IN ('active','cancel_at_period_end') THEN
    RETURN jsonb_build_object('success',false,'errorMessage','このオプションは既に有効です');
  END IF;
  IF v_balance < 50 THEN
    RETURN jsonb_build_object('success',false,'errorCode','INSUFFICIENT_COINS','errorMessage','オプション開始には50コイン必要です');
  END IF;
  UPDATE public.users SET coin_balance=coin_balance-50 WHERE id=p_user_id RETURNING coin_balance INTO v_balance;
  -- A suspended/cancelled option may be restarted more than once on the same day.
  -- Use the transaction timestamp so each legitimate restart has a distinct ledger key.
  v_key := 'media_option_start:' || p_user_id::text || ':' || p_option_key || ':' || v_now::text;
  INSERT INTO public.coin_transactions(user_id,amount,transaction_type,description,balance_after,created_by_user_id,idempotency_key)
  VALUES (p_user_id,-50,'media_option_fee','メディアオプション月額料金（初回）',v_balance,p_user_id,v_key);
  v_anchor := EXTRACT(DAY FROM (v_now AT TIME ZONE 'Asia/Tokyo'))::smallint;
  v_next := (date_trunc('month',v_now AT TIME ZONE 'Asia/Tokyo') + interval '1 month'
      + (LEAST(v_anchor, EXTRACT(DAY FROM (date_trunc('month',v_now AT TIME ZONE 'Asia/Tokyo') + interval '2 month - 1 day'))::integer)-1) * interval '1 day') AT TIME ZONE 'Asia/Tokyo';
  IF v_existing.id IS NOT NULL THEN
    UPDATE public.media_option_subscriptions SET
      status='active', started_at=v_now, current_period_start=v_now,
      current_period_end=v_next, next_charge_at=v_next, billing_anchor_day=v_anchor,
      cancelled_at=NULL, suspended_at=NULL, updated_at=v_now
    WHERE id=v_existing.id RETURNING * INTO v_subscription;
  ELSE
    INSERT INTO public.media_option_subscriptions(user_id,option_key,status,started_at,current_period_start,current_period_end,next_charge_at,billing_anchor_day)
    VALUES(p_user_id,p_option_key,'active',v_now,v_now,v_next,v_next,v_anchor)
    RETURNING * INTO v_subscription;
  END IF;
  RETURN jsonb_build_object('success',true,'subscriptionId',v_subscription.id,'nextChargeAt',v_subscription.next_charge_at,'balanceAfter',v_balance);
END;
$function$;
ALTER FUNCTION public.start_media_option_subscription(uuid,text) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.start_media_option_subscription(uuid,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.start_media_option_subscription(uuid,text) TO service_role;

CREATE OR REPLACE FUNCTION public.cancel_media_option_subscription(
  p_user_id uuid,
  p_option_key text
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO 'pg_catalog','public','pg_temp'
AS $function$
DECLARE v_subscription public.media_option_subscriptions%ROWTYPE;
BEGIN
  IF p_user_id IS NULL OR p_option_key NOT IN ('profile_video','listing_extra_images') THEN
    RETURN jsonb_build_object('success',false,'errorMessage','オプション指定が正しくありません');
  END IF;
  -- Keep the same global -> user -> subscription lock order as other writers.
  PERFORM pg_advisory_xact_lock(2147483000, 20261116);
  PERFORM pg_advisory_xact_lock(hashtextextended(p_user_id::text || ':' || p_option_key, 20261213));
  PERFORM 1 FROM public.users WHERE id=p_user_id FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('success',false,'errorMessage','有効なユーザーが見つかりません'); END IF;
  SELECT * INTO v_subscription FROM public.media_option_subscriptions
    WHERE user_id=p_user_id AND option_key=p_option_key AND status='active' FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('success',false,'errorMessage','有効な契約が見つかりません'); END IF;
  UPDATE public.media_option_subscriptions SET status='cancel_at_period_end',updated_at=now()
    WHERE id=v_subscription.id;
  RETURN jsonb_build_object('success',true,'effectiveAt',v_subscription.current_period_end);
END;
$function$;
ALTER FUNCTION public.cancel_media_option_subscription(uuid,text) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.cancel_media_option_subscription(uuid,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cancel_media_option_subscription(uuid,text) TO service_role;

CREATE OR REPLACE FUNCTION public.process_due_media_option_renewals(p_limit integer DEFAULT 100)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO 'pg_catalog','public','pg_temp'
AS $function$
DECLARE
  v_sub public.media_option_subscriptions%ROWTYPE;
  v_balance integer;
  v_next timestamptz;
  v_key text;
  v_now timestamptz := now();
  v_local_now timestamp;
  v_month_start timestamp;
  v_next_local timestamp;
  v_processed integer := 0;
  v_charged integer := 0;
  v_suspended integer := 0;
  v_cancelled integer := 0;
BEGIN
  -- Serialize with all application writers before acquiring user/subscription locks.
  PERFORM pg_advisory_xact_lock(2147483000, 20261116);
  FOR v_sub IN
    SELECT * FROM public.media_option_subscriptions
    WHERE next_charge_at <= v_now AND status IN ('active','cancel_at_period_end')
    ORDER BY next_charge_at
    LIMIT GREATEST(1,LEAST(COALESCE(p_limit,100),500))
  LOOP
    -- Lock in the same order as subscribe/cancel: per-option advisory, user row,
    -- then subscription row. Recheck due status after obtaining the locks.
    PERFORM pg_advisory_xact_lock(hashtextextended(v_sub.user_id::text || ':' || v_sub.option_key, 20261213));
    PERFORM 1 FROM public.users WHERE id=v_sub.user_id FOR UPDATE;
    SELECT * INTO v_sub FROM public.media_option_subscriptions
      WHERE id=v_sub.id FOR UPDATE;
    IF NOT FOUND OR v_sub.next_charge_at IS NULL OR v_sub.next_charge_at > v_now
       OR v_sub.status NOT IN ('active','cancel_at_period_end') THEN
      CONTINUE;
    END IF;
    v_processed := v_processed + 1;
    IF v_sub.status='cancel_at_period_end' THEN
      UPDATE public.media_option_subscriptions SET status='cancelled',next_charge_at=NULL,cancelled_at=now(),updated_at=now()
        WHERE id=v_sub.id;
      v_cancelled := v_cancelled + 1;
      CONTINUE;
    END IF;
    SELECT coin_balance INTO v_balance FROM public.users WHERE id=v_sub.user_id AND account_status='active' FOR UPDATE;
    IF NOT FOUND OR v_balance < 50 THEN
      UPDATE public.media_option_subscriptions SET status='suspended_insufficient_balance',next_charge_at=NULL,suspended_at=now(),updated_at=now()
        WHERE id=v_sub.id;
      v_suspended := v_suspended + 1;
      CONTINUE;
    END IF;
    v_key := 'media_option_renewal:' || v_sub.id::text || ':' || v_sub.current_period_end::text;
    IF EXISTS (SELECT 1 FROM public.coin_transactions WHERE idempotency_key=v_key) THEN
      RAISE EXCEPTION 'Duplicate renewal ledger key found for subscription %',v_sub.id;
    END IF;
    UPDATE public.users SET coin_balance=coin_balance-50 WHERE id=v_sub.user_id RETURNING coin_balance INTO v_balance;
    INSERT INTO public.coin_transactions(user_id,amount,transaction_type,description,balance_after,created_by_user_id,idempotency_key)
    VALUES(v_sub.user_id,-50,'media_option_fee','メディアオプション月額料金（更新）',v_balance,v_sub.user_id,v_key);
    -- Charge only once after a delayed cron run; never catch up missed months
    -- with repeated daily debits. Keep the original Japan-time billing anchor.
    -- Resume with one charge only, then choose the next original anchor date
    -- strictly after processing time. This avoids both catch-up debits and
    -- accidentally skipping an extra month after a delayed cron run.
    v_local_now := v_now AT TIME ZONE 'Asia/Tokyo';
    v_month_start := date_trunc('month', v_local_now);
    v_next_local := v_month_start +
      (LEAST(v_sub.billing_anchor_day, EXTRACT(DAY FROM (v_month_start + interval '1 month - 1 day'))::integer)-1) * interval '1 day';
    IF v_next_local <= v_local_now THEN
      v_month_start := v_month_start + interval '1 month';
      v_next_local := v_month_start +
        (LEAST(v_sub.billing_anchor_day, EXTRACT(DAY FROM (v_month_start + interval '1 month - 1 day'))::integer)-1) * interval '1 day';
    END IF;
    v_next := v_next_local AT TIME ZONE 'Asia/Tokyo';
    UPDATE public.media_option_subscriptions SET
      current_period_start=v_now,current_period_end=v_next,
      next_charge_at=v_next,updated_at=v_now
      WHERE id=v_sub.id;
    v_charged := v_charged + 1;
  END LOOP;
  RETURN jsonb_build_object('success',true,'processed',v_processed,'charged',v_charged,'suspended',v_suspended,'cancelled',v_cancelled);
END;
$function$;
ALTER FUNCTION public.process_due_media_option_renewals(integer) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.process_due_media_option_renewals(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.process_due_media_option_renewals(integer) TO service_role;

COMMIT;
