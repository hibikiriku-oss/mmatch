-- Queue the cancellation counterpart notification in the same transaction as the refund/cancel.
DO $migration$
DECLARE
  v_def text;
  v_old text;
  v_new text;
BEGIN
  SELECT pg_get_functiondef('public.cancel_lesson_application_with_refund(uuid,uuid)'::regprocedure)
    INTO v_def;
  v_def := replace(v_def, E'\\r\\n', E'\\n');
  v_old := '  v_fee_amount integer;' || E'\n';
  v_new := v_old ||
    '  v_recipient_line_user_id text;' || E'\n' ||
    '  v_notification_text text;' || E'\n';
  IF position(v_old in v_def) = 0 THEN
    RAISE EXCEPTION 'cancel RPC declaration anchor changed; manual review required';
  END IF;
  v_def := replace(v_def, v_old, v_new);

  v_old := '  UPDATE public.lesson_applications SET status=''cancelled'' WHERE id=v_app.id;';
  v_new := v_old || E'\n' ||
    '  IF p_actor_performer_id = v_offer.performer_id THEN' || E'\n' ||
    '    SELECT u.line_user_id INTO v_recipient_line_user_id' || E'\n' ||
    '    FROM public.users u WHERE u.id = v_applicant_user_id' || E'\n' ||
    '      AND u.account_status = ''active''' || E'\n' ||
    '      AND NULLIF(u.line_user_id, '''') IS NOT NULL' || E'\n' ||
    '      AND u.line_user_id NOT LIKE ''withdrawn:%'';' || E'\n' ||
    '  ELSE' || E'\n' ||
    '    SELECT u.line_user_id INTO v_recipient_line_user_id' || E'\n' ||
    '    FROM public.users u WHERE u.id = v_teacher_user_id' || E'\n' ||
    '      AND u.account_status = ''active''' || E'\n' ||
    '      AND NULLIF(u.line_user_id, '''') IS NOT NULL' || E'\n' ||
    '      AND u.line_user_id NOT LIKE ''withdrawn:%'';' || E'\n' ||
    '  END IF;' || E'\n' ||
    '  IF v_recipient_line_user_id IS NOT NULL THEN' || E'\n' ||
    '    v_notification_text := ''レッスンがキャンセルされました。募集：'' || COALESCE(v_offer.title, ''レッスン'') || E''\\n詳細はLINEミニアプリでご確認ください。'';' || E'\n' ||
    '    INSERT INTO public.line_notification_outbox (event_key, recipient_line_user_id, messages)' || E'\n' ||
    '    VALUES (' || E'\n' ||
    '      ''lesson_cancelled:'' || v_app.id::text || '':'' || p_actor_performer_id::text,' || E'\n' ||
    '      v_recipient_line_user_id,' || E'\n' ||
    '      jsonb_build_array(jsonb_build_object(''type'', ''text'', ''text'', v_notification_text))' || E'\n' ||
    '    ) ON CONFLICT (event_key) DO NOTHING;' || E'\n' ||
    '  END IF;';
  IF position(v_old in v_def) = 0 THEN
    RAISE EXCEPTION 'cancel RPC notification anchor changed; manual review required';
  END IF;
  v_def := replace(v_def, v_old, v_new);
  EXECUTE v_def;
END
$migration$;
