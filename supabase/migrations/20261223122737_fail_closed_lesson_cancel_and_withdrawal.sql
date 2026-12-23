-- Guard lesson cancellation against completion/disputes and fail closed on fee snapshots.
-- Allow withdrawal after completed lessons, while unfinished/disputed lessons remain blockers.
DO $migration$
DECLARE
  v_def text;
  v_old text;
  v_new text;
BEGIN
  SELECT pg_get_functiondef('public.cancel_lesson_application_with_refund(uuid,uuid)'::regprocedure)
    INTO v_def;
  v_def := replace(v_def, E'\\r\\n', E'\\n');
  v_old := '  v_source_id uuid;' || E'\n';
  v_new := '  v_source_id uuid;' || E'\n' || '  v_fee_amount integer;' || E'\n';
  IF position(v_old in v_def) = 0 THEN
    RAISE EXCEPTION 'cancel RPC declaration changed; manual review required';
  END IF;
  v_def := replace(v_def, v_old, v_new);

  v_old := '  IF v_app.status=''completed'' THEN' || E'\n' ||
    '    RETURN jsonb_build_object(''success'',false,''errorMessage'',''完了済みレッスンはキャンセルできません'');' || E'\n' ||
    '  END IF;';
  v_new := '  IF v_app.completed_at IS NOT NULL OR v_app.completion_disputed_at IS NOT NULL THEN' || E'\n' ||
    '    RETURN jsonb_build_object(''success'',false,''errorMessage'',''完了済み、または異議申し立て中のレッスンはキャンセルできません'');' || E'\n' ||
    '  END IF;' || E'\n' || v_old;
  IF position(v_old in v_def) = 0 THEN
    RAISE EXCEPTION 'cancel RPC completion guard anchor changed; manual review required';
  END IF;
  v_def := replace(v_def, v_old, v_new);

  v_old := '  SELECT s.coin_transaction_id INTO v_source_id' || E'\n' ||
    '  FROM public.lesson_fee_snapshots s' || E'\n' ||
    '  WHERE s.lesson_application_id=v_app.id;';
  v_new := '  SELECT s.coin_transaction_id, s.fee_amount_coins' || E'\n' ||
    '  INTO v_source_id, v_fee_amount' || E'\n' ||
    '  FROM public.lesson_fee_snapshots s' || E'\n' ||
    '  WHERE s.lesson_application_id=v_app.id;' || E'\n' ||
    '  IF NOT FOUND OR v_fee_amount IS NULL OR v_fee_amount < 0 THEN' || E'\n' ||
    '    RAISE EXCEPTION ''レッスン手数料スナップショットが不正です。キャンセルを中止しました'';' || E'\n' ||
    '  END IF;' || E'\n' ||
    '  IF v_fee_amount > 0 AND v_source_id IS NULL THEN' || E'\n' ||
    '    RAISE EXCEPTION ''返金元取引がないためキャンセルを中止しました'';' || E'\n' ||
    '  END IF;' || E'\n' ||
    '  IF v_fee_amount = 0 AND v_source_id IS NOT NULL THEN' || E'\n' ||
    '    RAISE EXCEPTION ''手数料スナップショットと返金元取引が一致しません'';' || E'\n' ||
    '  END IF;';
  IF position(v_old in v_def) = 0 THEN
    RAISE EXCEPTION 'cancel RPC fee snapshot anchor changed; manual review required';
  END IF;
  v_def := replace(v_def, v_old, v_new);
  EXECUTE v_def;

  SELECT pg_get_functiondef('public.withdraw_user_account(text)'::regprocedure)
    INTO v_def;
  v_def := replace(v_def, E'\\r\\n', E'\\n');
  v_old := '    WHERE la.status = ''matched''' || E'\n' ||
    '      AND (' || E'\n' ||
    '        teacher.user_id = v_user.id' || E'\n' ||
    '        OR applicant.user_id = v_user.id' || E'\n' ||
    '      )';
  v_new := '    WHERE la.status = ''matched''' || E'\n' ||
    '      AND (la.completed_at IS NULL OR la.completion_disputed_at IS NOT NULL)' || E'\n' ||
    '      AND (' || E'\n' ||
    '        teacher.user_id = v_user.id' || E'\n' ||
    '        OR applicant.user_id = v_user.id' || E'\n' ||
    '      )';
  IF position(v_old in v_def) = 0 THEN
    RAISE EXCEPTION 'withdraw RPC lesson guard anchor changed; manual review required';
  END IF;
  v_def := replace(v_def, v_old, v_new);
  EXECUTE v_def;
END
$migration$;
