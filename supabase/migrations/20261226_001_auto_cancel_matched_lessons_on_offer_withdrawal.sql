-- Automatically cancel unfinished matched lessons when their owner withdraws an offer.
-- Uses the existing refund/cancellation RPC so fee snapshots, idempotency and counterpart
-- notifications stay in the same transaction. Completed and disputed lessons are preserved.
BEGIN;
SELECT pg_advisory_xact_lock(2147483000, 20261226);

DO $preflight$
BEGIN
  IF to_regprocedure('public.withdraw_lesson_offer(uuid,uuid)') IS NULL
     OR to_regprocedure('public.cancel_lesson_application_with_refund(uuid,uuid)') IS NULL
     OR to_regclass('public.lesson_offers') IS NULL
     OR to_regclass('public.lesson_applications') IS NULL THEN
    RAISE EXCEPTION 'Required lesson withdrawal/cancellation objects are missing';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema='public' AND table_name='lesson_applications' AND column_name='completed_at'
  ) OR NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema='public' AND table_name='lesson_applications' AND column_name='completion_disputed_at'
  ) THEN
    RAISE EXCEPTION 'Lesson completion/dispute columns are missing';
  END IF;
END;
$preflight$;

CREATE OR REPLACE FUNCTION public.withdraw_lesson_offer(
  p_lesson_offer_id uuid,
  p_performer_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  v_offer public.lesson_offers%ROWTYPE;
  v_application record;
  v_cancel_result jsonb;
  v_pending_count integer := 0;
  v_notification_count integer := 0;
  v_cancelled_count integer := 0;
  v_refund_total integer := 0;
  v_was_withdrawn boolean := false;
BEGIN
  -- Serialize with lesson application, cancellation and offer-edit mutations.
  PERFORM pg_advisory_xact_lock(2147483000, 20261116);

  IF p_lesson_offer_id IS NULL OR p_performer_id IS NULL THEN
    RAISE EXCEPTION 'Invalid lesson offer or performer';
  END IF;

  -- Check ownership without taking the offer row lock: the cancellation RPC locks
  -- application first and offer second, so this preserves its established lock order.
  SELECT * INTO v_offer
  FROM public.lesson_offers
  WHERE id = p_lesson_offer_id
    AND performer_id = p_performer_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Lesson offer not found or not owned by performer';
  END IF;

  IF v_offer.status = 'withdrawn' THEN
    v_was_withdrawn := true;
  ELSIF v_offer.status <> 'open' THEN
    RAISE EXCEPTION 'Only open lesson offers can be withdrawn';
  END IF;

  -- Cancel every still-unfinished, non-disputed match through the canonical RPC.
  -- A missing/invalid fee snapshot or failed refund aborts the entire withdrawal.
  FOR v_application IN
    SELECT la.id
    FROM public.lesson_applications la
    WHERE la.lesson_offer_id = p_lesson_offer_id
      AND la.status = 'matched'
      AND la.completed_at IS NULL
      AND la.completion_disputed_at IS NULL
    ORDER BY la.id
  LOOP
    v_cancel_result := public.cancel_lesson_application_with_refund(
      v_application.id,
      p_performer_id
    );

    IF COALESCE((v_cancel_result->>'success')::boolean, false) IS NOT TRUE THEN
      RAISE EXCEPTION 'Matched lesson cancellation failed: %',
        COALESCE(v_cancel_result->>'errorMessage', 'unknown cancellation error');
    END IF;

    IF COALESCE((v_cancel_result->>'alreadyCancelled')::boolean, false) IS NOT TRUE THEN
      v_cancelled_count := v_cancelled_count + 1;
      v_refund_total := v_refund_total
        + COALESCE((v_cancel_result->>'refundAmount')::integer, 0);
    END IF;
  END LOOP;

  -- Acquire the offer lock only after cancellation RPCs have acquired their
  -- application -> offer locks.
  SELECT * INTO v_offer
  FROM public.lesson_offers
  WHERE id = p_lesson_offer_id
    AND performer_id = p_performer_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Lesson offer ownership changed during withdrawal';
  END IF;

  IF v_was_withdrawn OR v_offer.status = 'withdrawn' THEN
    RETURN jsonb_build_object(
      'success', true,
      'already_withdrawn', true,
      'rejected_count', 0,
      'cancelled_count', v_cancelled_count,
      'refund_total', v_refund_total,
      'notifications_queued', 0
    );
  END IF;

  IF v_offer.status <> 'open' THEN
    RAISE EXCEPTION 'Lesson offer state changed during withdrawal';
  END IF;

  -- Notify active applicants whose applications are still pending.
  WITH pending_applicants AS (
    SELECT la.id AS application_id, u.line_user_id
    FROM public.lesson_applications la
    JOIN public.performers p ON p.id = la.applicant_performer_id
    JOIN public.users u ON u.id = p.user_id
    WHERE la.lesson_offer_id = p_lesson_offer_id
      AND la.status = 'pending'
      AND u.account_status = 'active'
      AND NULLIF(u.line_user_id, '') IS NOT NULL
      AND u.line_user_id NOT LIKE 'withdrawn:%'
  ),
  queued AS (
    INSERT INTO public.line_notification_outbox (
      event_key, recipient_line_user_id, messages
    )
    SELECT
      'lesson_offer_withdrawn:' || p_lesson_offer_id::text || ':' || application_id::text,
      line_user_id,
      jsonb_build_array(jsonb_build_object(
        'type', 'text',
        'text', '応募したレッスン募集が取り下げられました。募集：'
          || COALESCE(v_offer.title, 'レッスン募集')
          || chr(10) || 'LINEミニアプリから募集状況をご確認ください。'
      ))
    FROM pending_applicants
    ON CONFLICT (event_key) DO NOTHING
    RETURNING 1
  )
  SELECT count(*)::integer INTO v_notification_count FROM queued;

  UPDATE public.lesson_applications
  SET status = 'rejected'
  WHERE lesson_offer_id = p_lesson_offer_id
    AND status = 'pending';
  GET DIAGNOSTICS v_pending_count = ROW_COUNT;

  UPDATE public.lesson_offers
  SET status = 'withdrawn'
  WHERE id = p_lesson_offer_id
    AND performer_id = p_performer_id
    AND status = 'open';

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Lesson offer state changed during withdrawal';
  END IF;

  RETURN jsonb_build_object(
    'success', true,
    'already_withdrawn', false,
    'rejected_count', v_pending_count,
    'cancelled_count', v_cancelled_count,
    'refund_total', v_refund_total,
    'notifications_queued', v_notification_count
  );
END;
$function$;

ALTER FUNCTION public.withdraw_lesson_offer(uuid, uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.withdraw_lesson_offer(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.withdraw_lesson_offer(uuid, uuid) TO service_role;

NOTIFY pgrst, 'reload schema';
COMMIT;
