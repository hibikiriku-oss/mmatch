-- Allow facilities to hide open requests whose entire application history
-- consists only of declined/rejected records, while preserving all history.
BEGIN;

SELECT pg_advisory_xact_lock(2147483000, 20261116);

DO $preflight$
BEGIN
  IF to_regprocedure('public.delete_open_performance_request_atomic(uuid,uuid,text)') IS NULL
     OR to_regclass('public.performance_requests') IS NULL
     OR to_regclass('public.applications') IS NULL
     OR to_regclass('public.application_attempts') IS NULL
     OR NOT EXISTS (
       SELECT 1 FROM information_schema.columns
       WHERE table_schema='public' AND table_name='performance_requests'
         AND column_name='deleted_at'
     )
     OR to_regprocedure('public.acquire_global_mutation_gate_trigger()') IS NULL
     OR NOT EXISTS (
       SELECT 1 FROM information_schema.columns
       WHERE table_schema='public' AND table_name='users'
         AND column_name IN ('user_type', 'proxy_role', 'line_user_id')
       GROUP BY table_name
       HAVING count(*) = 3
     ) THEN
    RAISE EXCEPTION 'Required request deletion dependencies are missing';
  END IF;
END;
$preflight$;

CREATE OR REPLACE FUNCTION public.delete_open_performance_request_atomic(p_request_id uuid, p_facility_id uuid, p_line_user_id text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  v_request public.performance_requests%ROWTYPE;
  v_count bigint;
  v_application_count bigint := 0;
  v_attempt_count bigint := 0;
  v_deleted_id uuid;
  v_table text;
  v_only_rejected_history boolean := false;
BEGIN
  PERFORM pg_advisory_xact_lock(2147483000, 20261116);

  IF p_request_id IS NULL
     OR p_facility_id IS NULL THEN
    RETURN jsonb_build_object(
      'success', false,
      'errorCode', 'invalid_input'
    );
  END IF;

  -- Fail closed if the reviewed FK graph or DELETE-trigger
  -- configuration changes after this migration.
  IF (
    SELECT count(*)
    FROM pg_constraint
    WHERE contype = 'f'
      AND confrelid = 'public.performance_requests'::regclass
  ) <> 7 OR EXISTS (
    WITH expected(child_table, constraint_name, delete_action) AS (
      VALUES
        ('application_attempts',
         'application_attempts_request_id_fkey', 'c'::"char"),
        ('application_band_trade_history',
         'application_band_trade_history_request_id_fkey', 'r'::"char"),
        ('application_participant_claims',
         'application_participant_claims_request_id_fkey', 'r'::"char"),
        ('applications',
         'applications_request_id_fkey', 'c'::"char"),
        ('coin_transactions',
         'coin_transactions_request_id_fkey', 'n'::"char"),
        ('match_fee_snapshots',
         'match_fee_snapshots_request_id_fkey', 'r'::"char"),
        ('matches',
         'matches_request_id_fkey', 'c'::"char")
    )
    SELECT 1
    FROM expected e
    LEFT JOIN pg_class child
      ON child.relname = e.child_table
    LEFT JOIN pg_namespace child_ns
      ON child_ns.oid = child.relnamespace
     AND child_ns.nspname = 'public'
    LEFT JOIN pg_constraint c
      ON c.conrelid = child.oid
     AND c.confrelid = 'public.performance_requests'::regclass
     AND c.conname = e.constraint_name
     AND c.contype = 'f'
    WHERE child_ns.oid IS NULL
       OR c.oid IS NULL
       OR c.convalidated IS DISTINCT FROM true
       OR c.confdeltype IS DISTINCT FROM e.delete_action
       OR c.conkey IS DISTINCT FROM ARRAY[(
         SELECT a.attnum
         FROM pg_attribute a
         WHERE a.attrelid = child.oid
           AND a.attname = 'request_id'
           AND NOT a.attisdropped
       )]::smallint[]
       OR c.confkey IS DISTINCT FROM ARRAY[(
         SELECT a.attnum
         FROM pg_attribute a
         WHERE a.attrelid = 'public.performance_requests'::regclass
           AND a.attname = 'id'
           AND NOT a.attisdropped
       )]::smallint[]
  ) OR EXISTS (
    SELECT 1
    FROM pg_trigger
    WHERE tgrelid = 'public.performance_requests'::regclass
      AND NOT tgisinternal
      AND (tgtype & 8) = 8
      AND NOT (
        tgname = 'trg_global_mutation_gate'
        AND tgfoid =
          to_regprocedure('public.acquire_global_mutation_gate_trigger()')
      )
  ) THEN
    RETURN jsonb_build_object(
      'success', false,
      'errorCode', 'unreviewed_dependency'
    );
  END IF;

  -- Every participating table must retain its active global gate.
  FOREACH v_table IN ARRAY ARRAY[
    'performance_requests',
    'applications',
    'matches',
    'application_attempts',
    'application_band_trade_history',
    'application_participant_claims',
    'coin_transactions',
    'match_fee_snapshots',
    'facilities',
    'users'
  ]
  LOOP
    IF NOT EXISTS (
      SELECT 1
      FROM pg_trigger t
      WHERE t.tgrelid = to_regclass('public.' || v_table)
        AND t.tgname = 'trg_global_mutation_gate'
        AND NOT t.tgisinternal
        AND t.tgenabled IN ('O', 'A')
        AND t.tgfoid =
          to_regprocedure('public.acquire_global_mutation_gate_trigger()')
    ) THEN
      RETURN jsonb_build_object(
        'success', false,
        'errorCode', 'unreviewed_dependency'
      );
    END IF;
  END LOOP;

  -- Lock the request before checking ownership or dependencies.
  SELECT *
  INTO v_request
  FROM public.performance_requests
  WHERE id = p_request_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object(
      'success', false,
      'errorCode', 'not_found'
    );
  END IF;

  IF v_request.facility_id IS DISTINCT FROM p_facility_id THEN
    RETURN jsonb_build_object(
      'success', false,
      'errorCode', 'not_owner'
    );
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM public.facilities f
    JOIN public.users u ON u.id = f.user_id
    WHERE f.id = p_facility_id
      AND u.account_status = 'active'
      AND (
        (
          u.proxy_role = 'facility'
          AND u.user_type = 'facility'
          AND u.line_user_id IS NULL
          AND p_line_user_id IS NULL
        )
        OR
        (
          u.proxy_role IS NULL
          AND NULLIF(btrim(COALESCE(p_line_user_id, '')), '') IS NOT NULL
          AND u.line_user_id = p_line_user_id
          AND u.line_user_id NOT LIKE 'withdrawn:%'
        )
      )
  ) THEN
    RETURN jsonb_build_object(
      'success', false,
      'errorCode', 'facility_inactive'
    );
  END IF;

  IF v_request.deleted_at IS NOT NULL THEN
    RETURN jsonb_build_object(
      'success', false,
      'errorCode', 'already_deleted'
    );
  END IF;

  IF v_request.status IS DISTINCT FROM 'open' THEN
    RETURN jsonb_build_object(
      'success', false,
      'errorCode', 'not_open'
    );
  END IF;

  -- Count application and application-attempt history.
  -- These records must never be cascade-deleted by this RPC.
  SELECT count(*)
  INTO v_application_count
  FROM public.applications
  WHERE request_id = p_request_id;

  SELECT count(*)
  INTO v_attempt_count
  FROM public.application_attempts
  WHERE request_id = p_request_id;

  -- Block all other history that must prevent deletion,
  -- including matching and financial records.
  SELECT count(*)
  INTO v_count
  FROM public.matches
  WHERE request_id = p_request_id;

  IF v_count > 0 THEN
    RETURN jsonb_build_object(
      'success', false,
      'errorCode', 'has_matches',
      'count', v_count
    );
  END IF;

  SELECT count(*)
  INTO v_count
  FROM public.application_band_trade_history
  WHERE request_id = p_request_id;

  IF v_count > 0 THEN
    RETURN jsonb_build_object(
      'success', false,
      'errorCode', 'has_band_trade_history',
      'count', v_count
    );
  END IF;

  SELECT count(*)
  INTO v_count
  FROM public.application_participant_claims
  WHERE request_id = p_request_id;

  IF v_count > 0 THEN
    RETURN jsonb_build_object(
      'success', false,
      'errorCode', 'has_participant_claims',
      'count', v_count
    );
  END IF;

  SELECT count(*)
  INTO v_count
  FROM public.coin_transactions
  WHERE request_id = p_request_id;

  IF v_count > 0 THEN
    RETURN jsonb_build_object(
      'success', false,
      'errorCode', 'has_coin_transactions',
      'count', v_count
    );
  END IF;

  SELECT count(*)
  INTO v_count
  FROM public.match_fee_snapshots
  WHERE request_id = p_request_id;

  IF v_count > 0 THEN
    RETURN jsonb_build_object(
      'success', false,
      'errorCode', 'has_fee_snapshots',
      'count', v_count
    );
  END IF;

  -- Keep application and attempt history. A request with only rejected
  -- applications and terminal rejected/expired/cancelled attempts may be
  -- hidden even before its application deadline.
  IF v_application_count > 0 OR v_attempt_count > 0 THEN
    v_only_rejected_history :=
      NOT EXISTS (
        SELECT 1
        FROM public.applications
        WHERE request_id = p_request_id
          AND status IS DISTINCT FROM 'rejected'
      )
      AND NOT EXISTS (
        SELECT 1
        FROM public.application_attempts
        WHERE request_id = p_request_id
          AND status NOT IN ('rejected', 'expired', 'cancelled')
      );

    IF NOT v_only_rejected_history THEN
      IF EXISTS (
        SELECT 1 FROM public.applications
        WHERE request_id = p_request_id
          AND status IS DISTINCT FROM 'rejected'
      ) THEN
        RETURN jsonb_build_object(
          'success', false,
          'errorCode', 'has_applications',
          'count', v_application_count
        );
      END IF;

      RETURN jsonb_build_object(
        'success', false,
        'errorCode', 'has_application_attempts',
        'count', v_attempt_count
      );
    END IF;

    UPDATE public.performance_requests
    SET deleted_at = now()
    WHERE id = p_request_id
      AND facility_id = p_facility_id
      AND status = 'open'
      AND deleted_at IS NULL
    RETURNING id INTO v_deleted_id;

    IF v_deleted_id IS NULL THEN
      RETURN jsonb_build_object(
        'success', false,
        'errorCode', 'soft_delete_compare_and_set_failed'
      );
    END IF;

    RETURN jsonb_build_object(
      'success', true,
      'deletedRequestId', v_deleted_id,
      'softDeleted', true
    );
  END IF;

  -- No application or attempt history exists.
  -- All other dependency tables were already checked above.
  -- Physical deletion is therefore permitted.
  DELETE FROM public.performance_requests
  WHERE id = p_request_id
    AND facility_id = p_facility_id
    AND status = 'open'
    AND deleted_at IS NULL
  RETURNING id INTO v_deleted_id;

  IF v_deleted_id IS NULL THEN
    RETURN jsonb_build_object(
      'success', false,
      'errorCode', 'delete_compare_and_set_failed'
    );
  END IF;

  RETURN jsonb_build_object(
    'success', true,
    'deletedRequestId', v_deleted_id,
    'softDeleted', false
  );
END;
$function$;

ALTER FUNCTION public.delete_open_performance_request_atomic(uuid, uuid, text)
  OWNER TO postgres;
REVOKE ALL ON FUNCTION public.delete_open_performance_request_atomic(uuid, uuid, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.delete_open_performance_request_atomic(uuid, uuid, text)
  TO service_role;

NOTIFY pgrst, 'reload schema';

COMMIT;
