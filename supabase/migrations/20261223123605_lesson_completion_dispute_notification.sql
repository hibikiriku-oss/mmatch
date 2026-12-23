-- Notify the other lesson participant when a completion dispute is filed.
DO $migration$
DECLARE
  v_def text;
  v_old text;
  v_new text;
BEGIN
  SELECT pg_get_functiondef('public.report_lesson_completion_dispute(uuid,uuid,text)'::regprocedure)
    INTO v_def;
  v_old := '  v_user_id uuid;' || E'\n';
  v_new := v_old ||
    '  v_other_user_id uuid;' || E'\n' ||
    '  v_other_line_user_id text;' || E'\n' ||
    '  v_notification_text text;' || E'\n';
  IF position(v_old in v_def) = 0 THEN RAISE EXCEPTION 'dispute RPC declaration changed'; END IF;
  v_def := replace(v_def, v_old, v_new);

  v_old := '  RETURN jsonb_build_object(''success'',true,''caseId'',v_case_id);';
  v_new := '  IF p_actor_performer_id = v_offer.performer_id THEN' || E'\n' ||
    '    SELECT user_id INTO v_other_user_id FROM public.performers WHERE id = v_app.applicant_performer_id;' || E'\n' ||
    '  ELSE' || E'\n' ||
    '    SELECT user_id INTO v_other_user_id FROM public.performers WHERE id = v_offer.performer_id;' || E'\n' ||
    '  END IF;' || E'\n' ||
    '  SELECT line_user_id INTO v_other_line_user_id FROM public.users' || E'\n' ||
    '  WHERE id = v_other_user_id AND account_status = ''active''' || E'\n' ||
    '    AND NULLIF(line_user_id, '''') IS NOT NULL AND line_user_id NOT LIKE ''withdrawn:%'';' || E'\n' ||
    '  IF v_other_line_user_id IS NOT NULL THEN' || E'\n' ||
    '    v_notification_text := ''レッスンの完了について異議申し立てがありました。募集：'' || COALESCE(v_offer.title, ''レッスン'') || chr(10) || ''管理者が確認するまで完了処理は保留されます。'';' || E'\n' ||
    '    INSERT INTO public.line_notification_outbox (event_key, recipient_line_user_id, messages)' || E'\n' ||
    '    VALUES (''lesson_completion_dispute:'' || v_case_id::text || '':counterpart'',' || E'\n' ||
    '      v_other_line_user_id, jsonb_build_array(jsonb_build_object(''type'',''text'',''text'',v_notification_text)))' || E'\n' ||
    '    ON CONFLICT (event_key) DO NOTHING;' || E'\n' ||
    '  END IF;' || E'\n' ||
    v_old;
  IF position(v_old in v_def) = 0 THEN RAISE EXCEPTION 'dispute RPC notification anchor changed'; END IF;
  v_def := replace(v_def, v_old, v_new);
  EXECUTE v_def;
END
$migration$;
