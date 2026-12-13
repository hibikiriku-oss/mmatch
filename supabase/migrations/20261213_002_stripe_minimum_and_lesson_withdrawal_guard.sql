-- MMatch: enforce Stripe's JPY 50 minimum and prevent withdrawing lesson offers
-- that already contain one or more matched applications.
-- The configurable monthly purchase cap remains unchanged.
-- Apply through Supabase SQL Editor after reviewing the target DB state.

BEGIN;
SELECT pg_advisory_xact_lock(2147483000, 20261116);

DO $patch_coin_purchase_minimum$
DECLARE
  v_oid oid := to_regprocedure(
    'public.create_coin_purchase_order_with_monthly_cap(uuid,integer,integer,integer,bigint,text,text,jsonb)'
  );
  v_def text;
  v_old text := 'p_amount_jpy < 1 OR p_amount_jpy > 315000';
  v_new text := 'p_amount_jpy < 50';
BEGIN
  IF v_oid IS NULL THEN
    RAISE EXCEPTION 'Monthly coin purchase RPC is missing; inspect the target DB before applying.';
  END IF;

  v_def := pg_get_functiondef(v_oid);

  IF position(v_new IN v_def) > 0 AND position('p_amount_jpy > 315000' IN v_def) = 0 THEN
    NULL; -- Already patched.
  ELSE
    IF position(v_old IN v_def) = 0 THEN
      RAISE EXCEPTION 'Coin purchase RPC differs from the reviewed monthly-cap definition; inspect pg_get_functiondef before applying.';
    END IF;
    v_def := replace(v_def, v_old, v_new);
    EXECUTE v_def;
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
