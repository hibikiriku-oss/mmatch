-- Isolate pre-migration unknown Checkout attempts without mutating those orders.
-- Legacy unknown orders remain pending for operator reconciliation, but do not
-- block a separate, newly-created purchase order.
BEGIN;
SELECT pg_advisory_xact_lock(2147483000, 20261116);

DO $preflight$
DECLARE
  v_duplicates bigint;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'payment_orders'
      AND column_name = 'stripe_checkout_attempt_state'
  ) THEN
    RAISE EXCEPTION 'payment_orders.stripe_checkout_attempt_state is missing';
  END IF;

  IF to_regprocedure('public.create_coin_purchase_order_with_monthly_cap(uuid,integer,integer,integer,bigint,text,text,jsonb)') IS NULL THEN
    RAISE EXCEPTION 'create_coin_purchase_order_with_monthly_cap is missing';
  END IF;

  SELECT COUNT(*) INTO v_duplicates
  FROM (
    SELECT payer_user_id
    FROM public.payment_orders
    WHERE payment_type = 'coin_purchase'
      AND status = 'pending'
      AND stripe_checkout_attempt_state IS DISTINCT FROM 'legacy_unknown'
    GROUP BY payer_user_id
    HAVING COUNT(*) > 1
  ) AS duplicates;

  IF v_duplicates > 0 THEN
    RAISE EXCEPTION 'Cannot replace pending coin order index: % users have duplicate non-legacy pending orders', v_duplicates;
  END IF;
END;
$preflight$;

DROP INDEX IF EXISTS public.payment_orders_one_pending_coin_purchase_per_user_idx;

CREATE UNIQUE INDEX payment_orders_one_pending_coin_purchase_per_user_idx
  ON public.payment_orders (payer_user_id)
  WHERE payment_type = 'coin_purchase'
    AND status = 'pending'
    AND stripe_checkout_attempt_state IS DISTINCT FROM 'legacy_unknown';

CREATE OR REPLACE FUNCTION public.create_coin_purchase_order_with_monthly_cap(
  p_user_id uuid,
  p_amount_jpy integer,
  p_coin_amount integer,
  p_coin_rate_yen integer,
  p_generation bigint,
  p_request_key text,
  p_description text,
  p_metadata jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO pg_catalog, public, pg_temp
AS $function$
DECLARE
  v_limit integer;
  v_purchase_enabled boolean;
  v_current_generation bigint;
  v_month_start timestamptz;
  v_next_month_start timestamptz;
  v_month_total bigint;
  v_user_status text;
  v_current_rate integer;
  v_existing public.payment_orders%ROWTYPE;
  v_order public.payment_orders%ROWTYPE;
BEGIN
  -- Match the lock order used by existing public mutation RPCs and triggers.
  PERFORM pg_advisory_xact_lock(2147483000, 20261116);

  IF p_user_id IS NULL
     OR p_amount_jpy IS NULL OR p_amount_jpy < 1 OR p_amount_jpy > 315000
     OR p_coin_amount IS NULL OR p_coin_amount < 1
     OR p_coin_rate_yen IS NULL OR p_coin_rate_yen < 1
     OR p_generation IS NULL OR p_generation < 0
     OR p_coin_amount::bigint * p_coin_rate_yen::bigint <> p_amount_jpy::bigint
     OR NULLIF(btrim(COALESCE(p_request_key, '')), '') IS NULL
     OR NULLIF(btrim(COALESCE(p_description, '')), '') IS NULL THEN
    RETURN jsonb_build_object('success', false, 'errorCode', 'invalid_input');
  END IF;

  SELECT account_status INTO v_user_status
  FROM public.users
  WHERE id = p_user_id
  FOR UPDATE;
  IF NOT FOUND OR v_user_status IS DISTINCT FROM 'active' THEN
    RETURN jsonb_build_object('success', false, 'errorCode', 'inactive_user');
  END IF;

  SELECT coin_purchase_enabled, monthly_coin_purchase_limit_jpy, coin_purchase_generation
  INTO STRICT v_purchase_enabled, v_limit, v_current_generation
  FROM public.payment_feature_settings
  WHERE id = 1;
  IF v_purchase_enabled IS DISTINCT FROM true THEN
    RETURN jsonb_build_object('success', false, 'errorCode', 'purchase_disabled');
  END IF;
  IF v_current_generation IS DISTINCT FROM p_generation THEN
    RETURN jsonb_build_object('success', false, 'errorCode', 'generation_changed');
  END IF;

  -- Read the configured rate under the same transaction so a rate change
  -- between the API preflight and order creation cannot create a stale order.
  SELECT coin_purchase_yen_per_coin INTO v_current_rate
  FROM public.coin_rate_settings
  WHERE id = 1;
  IF v_current_rate IS NULL OR v_current_rate <> p_coin_rate_yen THEN
    RETURN jsonb_build_object('success', false, 'errorCode', 'rate_changed');
  END IF;

  -- Idempotent retry: return the exact order created by this request key.
  SELECT * INTO v_existing
  FROM public.payment_orders
  WHERE payer_user_id = p_user_id
    AND request_key = p_request_key
    AND payment_type = 'coin_purchase'
  FOR UPDATE;
  IF FOUND THEN
    IF v_existing.stripe_checkout_attempt_state = 'legacy_unknown' THEN
      RETURN jsonb_build_object('success', false, 'errorCode', 'legacy_reconciliation_required');
    END IF;
    IF v_existing.status <> 'pending' THEN
      RETURN jsonb_build_object('success', false, 'errorCode', 'request_key_conflict');
    END IF;
    RETURN jsonb_build_object('success', true, 'order', to_jsonb(v_existing), 'reused', true);
  END IF;

  -- Preserve the existing one-pending-order rule. Concurrent tabs converge on
  -- the already-created pending order instead of opening another Checkout.
  SELECT * INTO v_existing
  FROM public.payment_orders
  WHERE payer_user_id = p_user_id
    AND payment_type = 'coin_purchase'
    AND status = 'pending'
    AND stripe_checkout_attempt_state IS DISTINCT FROM 'legacy_unknown'
  ORDER BY created_at DESC
  LIMIT 1
  FOR UPDATE;
  IF FOUND THEN
    RETURN jsonb_build_object('success', true, 'order', to_jsonb(v_existing), 'reused', true);
  END IF;

  -- Calendar-month boundaries are evaluated in Japan time.
  v_month_start := date_trunc('month', now() AT TIME ZONE 'Asia/Tokyo') AT TIME ZONE 'Asia/Tokyo';
  v_next_month_start := ((v_month_start AT TIME ZONE 'Asia/Tokyo') + interval '1 month') AT TIME ZONE 'Asia/Tokyo';

  SELECT COALESCE(SUM(amount_jpy), 0)::bigint
  INTO v_month_total
  FROM public.payment_orders
  WHERE payer_user_id = p_user_id
    AND payment_type = 'coin_purchase'
    AND status IN ('pending', 'paid', 'paid_review', 'partially_refunded', 'refunded')
    AND created_at >= v_month_start
    AND created_at < v_next_month_start;

  IF v_month_total + p_amount_jpy::bigint > v_limit::bigint THEN
    RETURN jsonb_build_object(
      'success', false,
      'errorCode', 'monthly_limit_exceeded',
      'monthlyLimitYen', v_limit,
      'monthlyPurchasedYen', v_month_total,
      'monthlyRemainingYen', GREATEST(0, v_limit::bigint - v_month_total)
    );
  END IF;

  INSERT INTO public.payment_orders (
    payment_type, payer_user_id, amount_jpy, currency,
    coin_amount, coin_rate_yen, coin_purchase_generation, status, request_key,
    description, metadata
  ) VALUES (
    'coin_purchase', p_user_id, p_amount_jpy, 'jpy',
    p_coin_amount, p_coin_rate_yen, p_generation, 'pending', p_request_key,
    btrim(p_description), COALESCE(p_metadata, '{}'::jsonb)
  )
  RETURNING * INTO v_order;

  RETURN jsonb_build_object('success', true, 'order', to_jsonb(v_order), 'reused', false);
END;
$function$;

ALTER FUNCTION public.create_coin_purchase_order_with_monthly_cap(uuid,integer,integer,integer,bigint,text,text,jsonb) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.create_coin_purchase_order_with_monthly_cap(uuid,integer,integer,integer,bigint,text,text,jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_coin_purchase_order_with_monthly_cap(uuid,integer,integer,integer,bigint,text,text,jsonb) TO service_role;

NOTIFY pgrst, 'reload schema';
COMMIT;
