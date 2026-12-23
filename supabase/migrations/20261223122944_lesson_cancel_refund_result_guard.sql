-- A failed refund must roll back cancellation. Use chr(10) for the LINE message break.
DO $migration$
DECLARE
  v_def text;
  v_pos integer;
  v_end integer;
  v_old text;
  v_new text;
BEGIN
  SELECT pg_get_functiondef('public.cancel_lesson_application_with_refund(uuid,uuid)'::regprocedure)
    INTO v_def;
  v_def := replace(v_def, E'\\r\\n', E'\\n');

  v_old := '  IF v_source_id IS NOT NULL THEN' || E'\n' ||
    '    v_refund := public.refund_coin_transaction(v_source_id,''レッスン成立後キャンセル'');' || E'\n' ||
    '  ELSE' || E'\n' ||
    '    v_refund := jsonb_build_object(''success'',true,''refundAmount'',0,''alreadyRefunded'',false);' || E'\n' ||
    '  END IF;';
  v_new := v_old || E'\n' ||
    '  IF COALESCE((v_refund->>''success'')::boolean, false) IS NOT TRUE THEN' || E'\n' ||
    '    RAISE EXCEPTION ''レッスンキャンセルの返金処理に失敗したため、キャンセルを中止しました'';' || E'\n' ||
    '  END IF;';
  IF position(v_old in v_def) = 0 THEN
    RAISE EXCEPTION 'refund result check anchor changed; manual review required';
  END IF;
  v_def := replace(v_def, v_old, v_new);

  v_pos := position('  v_notification_text :=' in v_def);
  IF v_pos = 0 THEN RAISE EXCEPTION 'notification text anchor missing'; END IF;
  v_end := v_pos + strpos(substr(v_def, v_pos), ';') - 1;
  v_old := substr(v_def, v_pos, v_end - v_pos + 1);
  v_new := '  v_notification_text := ''レッスンがキャンセルされました。募集：'' || COALESCE(v_offer.title, ''レッスン'') || chr(10) || ''詳細はLINEミニアプリでご確認ください。'';';
  v_def := replace(v_def, v_old, v_new);

  EXECUTE v_def;
END
$migration$;
