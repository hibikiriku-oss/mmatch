-- Make the profile-video monthly price admin-configurable.
-- Existing subscriptions retain their current period; the new rate is used
-- for new starts and the next renewal after this migration.
BEGIN;

ALTER TABLE public.coin_rate_settings
  ADD COLUMN IF NOT EXISTS profile_video_monthly_fee_coins integer NOT NULL DEFAULT 50;

DO $constraints$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid='public.coin_rate_settings'::regclass
      AND conname='coin_rate_settings_profile_video_monthly_fee_coins_check'
  ) THEN
    ALTER TABLE public.coin_rate_settings
      ADD CONSTRAINT coin_rate_settings_profile_video_monthly_fee_coins_check
      CHECK (profile_video_monthly_fee_coins BETWEEN 1 AND 1000000);
  END IF;
END;
$constraints$;

CREATE OR REPLACE FUNCTION public.start_media_option_subscription(
  p_user_id uuid,
  p_option_key text
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO 'pg_catalog','public','pg_temp'
AS $function$
DECLARE
  v_balance integer;
  v_fee integer;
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
  PERFORM pg_advisory_xact_lock(2147483000, 20261116);
  PERFORM pg_advisory_xact_lock(hashtextextended(p_user_id::text || ':' || p_option_key, 20261213));
  SELECT coin_balance INTO v_balance FROM public.users
    WHERE id=p_user_id AND account_status='active' FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('success',false,'errorMessage','有効なユーザーが見つかりません'); END IF;
  SELECT CASE WHEN p_option_key='profile_video'
    THEN COALESCE((SELECT profile_video_monthly_fee_coins FROM public.coin_rate_settings WHERE id=1),50)
    ELSE 50 END INTO v_fee;
  SELECT * INTO v_existing FROM public.media_option_subscriptions
    WHERE user_id=p_user_id AND option_key=p_option_key
      AND status IN ('active','cancel_at_period_end','suspended_insufficient_balance')
    FOR UPDATE;
  IF FOUND AND v_existing.status IN ('active','cancel_at_period_end') THEN
    RETURN jsonb_build_object('success',false,'errorMessage','このオプションは既に有効です');
  END IF;
  IF v_balance < v_fee THEN
    RETURN jsonb_build_object('success',false,'errorCode','INSUFFICIENT_COINS','errorMessage','オプション開始には' || v_fee::text || 'コイン必要です');
  END IF;
  UPDATE public.users SET coin_balance=coin_balance-v_fee WHERE id=p_user_id RETURNING coin_balance INTO v_balance;
  v_key := 'media_option_start:' || p_user_id::text || ':' || p_option_key || ':' || v_now::text;
  INSERT INTO public.coin_transactions(user_id,amount,transaction_type,description,balance_after,created_by_user_id,idempotency_key)
  VALUES (p_user_id,-v_fee,'media_option_fee',
    CASE WHEN p_option_key='profile_video' THEN 'プロフィール動画オプション月額料金（初回）' ELSE 'メディアオプション月額料金（初回）' END,
    v_balance,p_user_id,v_key);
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

CREATE OR REPLACE FUNCTION public.process_due_media_option_renewals(p_limit integer DEFAULT 100)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO 'pg_catalog','public','pg_temp'
AS $function$
DECLARE
  v_sub public.media_option_subscriptions%ROWTYPE;
  v_balance integer;
  v_fee integer;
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
  PERFORM pg_advisory_xact_lock(2147483000, 20261116);
  FOR v_sub IN
    SELECT * FROM public.media_option_subscriptions
    WHERE next_charge_at <= v_now AND status IN ('active','cancel_at_period_end')
    ORDER BY next_charge_at
    LIMIT GREATEST(1,LEAST(COALESCE(p_limit,100),500))
  LOOP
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
    SELECT CASE WHEN v_sub.option_key='profile_video'
      THEN COALESCE((SELECT profile_video_monthly_fee_coins FROM public.coin_rate_settings WHERE id=1),50)
      ELSE 50 END INTO v_fee;
    SELECT coin_balance INTO v_balance FROM public.users WHERE id=v_sub.user_id AND account_status='active' FOR UPDATE;
    IF NOT FOUND OR v_balance < v_fee THEN
      UPDATE public.media_option_subscriptions SET status='suspended_insufficient_balance',next_charge_at=NULL,suspended_at=now(),updated_at=now()
        WHERE id=v_sub.id;
      v_suspended := v_suspended + 1;
      CONTINUE;
    END IF;
    v_key := 'media_option_renewal:' || v_sub.id::text || ':' || v_sub.current_period_end::text;
    IF EXISTS (SELECT 1 FROM public.coin_transactions WHERE idempotency_key=v_key) THEN
      RAISE EXCEPTION 'Duplicate renewal ledger key found for subscription %',v_sub.id;
    END IF;
    UPDATE public.users SET coin_balance=coin_balance-v_fee WHERE id=v_sub.user_id RETURNING coin_balance INTO v_balance;
    INSERT INTO public.coin_transactions(user_id,amount,transaction_type,description,balance_after,created_by_user_id,idempotency_key)
    VALUES(v_sub.user_id,-v_fee,'media_option_fee',
      CASE WHEN v_sub.option_key='profile_video' THEN 'プロフィール動画オプション月額料金（更新）' ELSE 'メディアオプション月額料金（更新）' END,
      v_balance,v_sub.user_id,v_key);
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
