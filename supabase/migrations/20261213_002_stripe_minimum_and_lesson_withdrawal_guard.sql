-- MMatch: enforce Stripe's JPY 50 minimum and prevent withdrawing lesson offers
-- that already contain one or more matched applications.
-- The configurable monthly purchase cap remains unchanged.
-- Apply through Supabase SQL Editor after reviewing the target DB state.

BEGIN;
SELECT pg_advisory_xact_lock(2147483000, 20261116);

-- Remove only the historical one-purchase ceiling from payment_orders.
-- Keep positive values valid for untouched legacy rows; the new-order RPC
-- below enforces the Stripe minimum of JPY 50 for every new purchase.
DO $drop_per_order_amount_cap$
DECLARE
  v_constraint record;
BEGIN
  IF to_regclass('public.payment_orders') IS NULL THEN
    RAISE EXCEPTION 'public.payment_orders is missing; inspect the target DB before applying.';
  END IF;

  FOR v_constraint IN
    SELECT conname
    FROM pg_constraint
    WHERE conrelid = 'public.payment_orders'::regclass
      AND contype = 'c'
      AND pg_get_constraintdef(oid) ILIKE '%amount_jpy%'
      AND pg_get_constraintdef(oid) ILIKE '%315000%'
  LOOP
    EXECUTE format(
      'ALTER TABLE public.payment_orders DROP CONSTRAINT %I',
      v_constraint.conname
    );
  END LOOP;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conrelid = 'public.payment_orders'::regclass
      AND conname = 'payment_orders_amount_jpy_positive_check'
  ) THEN
    ALTER TABLE public.payment_orders
      ADD CONSTRAINT payment_orders_amount_jpy_positive_check
      CHECK (amount_jpy >= 1);
  END IF;
END;
$drop_per_order_amount_cap$;

DO $patch_coin_purchase_minimum$
DECLARE
  v_oid oid := to_regprocedure(
    'public.create_coin_purchase_order_with_monthly_cap(uuid,integer,integer,integer,bigint,text,text,jsonb)'
  );
  v_def text;
  v_new_def text;
BEGIN
  IF v_oid IS NULL THEN
    RAISE EXCEPTION 'Monthly coin purchase RPC is missing; inspect the target DB before applying.';
  END IF;

  v_def := pg_get_functiondef(v_oid);

  IF position('p_amount_jpy < 50' IN v_def) > 0
     AND position('p_amount_jpy > 315000' IN v_def) = 0 THEN
    NULL; -- Already patched.
  ELSE
    v_new_def := regexp_replace(
      v_def,
      'p_amount_jpy[[:space:]]*<[[:space:]]*1[[:space:]]+OR[[:space:]]+p_amount_jpy[[:space:]]*>[[:space:]]*315000',
      'p_amount_jpy < 50'
    );
    IF v_new_def = v_def THEN
      RAISE EXCEPTION 'Coin purchase RPC differs from the reviewed monthly-cap definition; inspect pg_get_functiondef before applying.';
    END IF;
    EXECUTE v_new_def;
  END IF;
END;
$patch_coin_purchase_minimum$;

DO $patch_matched_lesson_withdrawal$
DECLARE
  v_oid oid := to_regprocedure('public.withdraw_lesson_offer(uuid,uuid)');
  v_def text;
  v_old_decl text := '  v_pending_count integer := 0;';
  v_new_decl text := '  v_pending_count integer := 0;
  v_matched_count integer := 0;';
  v_old_guard text := '  IF v_offer.status <> ''open'' THEN';
  v_new_guard text := '  SELECT count(*)::integer
    INTO v_matched_count
  FROM public.lesson_applications
  WHERE lesson_offer_id = p_lesson_offer_id
    AND status = ''matched'';

  IF v_matched_count > 0 THEN
    RETURN jsonb_build_object(
      ''success'', false,
      ''errorMessage'', ''マッチング済みのレッスンがあるため、この募集は取り下げできません。''
    );
  END IF;

  IF v_offer.status <> ''open'' THEN';
BEGIN
  IF v_oid IS NULL THEN
    RAISE EXCEPTION 'withdraw_lesson_offer(uuid,uuid) is missing; inspect the target DB before applying.';
  END IF;

  v_def := pg_get_functiondef(v_oid);

  IF position('v_matched_count integer := 0;' IN v_def) > 0
     AND position('マッチング済みのレッスンがあるため、この募集は取り下げできません。' IN v_def) > 0 THEN
    NULL; -- Already patched.
  ELSE
    IF position(v_old_decl IN v_def) = 0 OR position(v_old_guard IN v_def) = 0 THEN
      RAISE EXCEPTION 'withdraw_lesson_offer differs from the reviewed definition; inspect pg_get_functiondef before applying.';
    END IF;
    v_def := replace(v_def, v_old_decl, v_new_decl);
    v_def := replace(v_def, v_old_guard, v_new_guard);
    EXECUTE v_def;
  END IF;
END;
$patch_matched_lesson_withdrawal$;

NOTIFY pgrst, 'reload schema';
COMMIT;
